// Incremental read-only indexer over pi-subagents async-run artifacts, parent Pi sessions and
// mission records. Per-file offsets make a repeated update read only appended bytes; a file that
// shrank is re-read from its start; a large event file starts at its tail. Nothing is opened outside
// the configured roots, through a symbolic link, or beyond a size bound. Artifact content is
// untrusted: a path read from an artifact is followed only when it resolves inside its root.
// update() returns the contractVersion 2 snapshot; diagnostics keeps its v0.1 fields and adds the
// path-free discovery state and truncated-listing count (PCC-008), and index holds per-update
// counters, so an update that reads nothing equals the one before it.
import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, sep } from 'node:path';
import { discoverRootsDetailed, listDirs, safeId } from './collector.js';
import {
  CONTRACT_VERSION,
  normalizeRunV2,
  normalizeEvent,
  normalizeMission,
  normalizeSessionHeader,
  normalizeSessionEntry,
  normalizeGoal,
  sessionKey,
  type NormalizedMission,
  type NormalizedSessionHeader,
} from './contract.js';
import { LIMITS } from '../shared/constants.js';
import {
  correlateProjectMissions,
  loadTaskProjects,
  toPublicProjects,
  type MissionCorrelationSource,
  type ProjectSourceConfig,
} from './tasks.js';
import { analyzeEfficiencySnapshot } from '../shared/efficiency.js';
import { createBudgetsLoader } from './budgets.js';
import type { QuotaReader } from './ollama-quota.js';
import { createQuotaSampler } from './quota-samples.js';
import {
  createEventEfficiencyAccumulator,
  extractStatusEfficiencyMeta,
} from './efficiency-extractor.js';
import type {
  BudgetsConfigInput,
  EventMeta,
  ExtractedEventTelemetry,
  ExtractedStatusMeta,
  GoalRecord,
  IndexerLimits,
  MissingRunInfo,
  RunState,
  RunV2,
  SessionModelChange,
  SessionRecord,
  Snapshot,
  TaskProjectsSnapshot,
} from '../shared/types.js';

export { LIMITS };

const OPEN = constants.O_RDONLY | constants.O_NOFOLLOW;
const counter = (): Record<string, number> => Object.create(null);
const bump = (o: Record<string, number>, k: string, limit: number): void => {
  const key = !(k in o) && Object.keys(o).length >= limit ? '_other' : k;
  o[key] = (o[key] ?? 0) + 1;
};
const ring = <T>(list: T[], item: T, size: number): void => {
  list.push(item);
  if (list.length > size) list.shift();
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const time = (run: RunV2): number => Date.parse(run.updatedAt ?? run.startedAt ?? '0');

type LocateResult =
  | { path: string; stat: { size: number; mtimeMs: number }; reason?: undefined }
  | { path?: undefined; stat?: undefined; reason: 'outside-root' | 'not-found' | 'unreadable' };

const linkReason = (loc: LocateResult, prefix: string): string =>
  loc.reason === 'not-found'
    ? `${prefix}-not-found`
    : loc.reason === 'outside-root'
      ? `${prefix}-outside-root`
      : `${prefix}-unreadable`;

const missionReason = (loc: LocateResult): string =>
  loc.reason === 'not-found'
    ? 'mission-not-found'
    : loc.reason === 'outside-root'
      ? 'mission-pointer-outside-root'
      : 'mission-unreadable';

async function statFile(p: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const s = await lstat(p);
    return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
  } catch {
    return null;
  }
}

async function readWhole(p: string, max: number): Promise<string | null> {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    f = await open(p, OPEN);
    const s = await f.stat();
    if (!s.isFile() || s.size > max) return null;
    const b = Buffer.alloc(s.size);
    const { bytesRead } = await f.read(b, 0, s.size, 0);
    return b.toString('utf8', 0, bytesRead);
  } catch {
    return null;
  } finally {
    await f?.close();
  }
}

async function readChunk(
  p: string,
  offset: number,
  max: number,
): Promise<{ buf: Buffer; size: number } | null> {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    f = await open(p, OPEN);
    const s = await f.stat();
    if (!s.isFile()) return null;
    const start = Math.max(0, Math.min(offset, s.size));
    const length = Math.max(0, Math.min(max, s.size - start));
    const b = Buffer.alloc(length);
    const { bytesRead } = await f.read(b, 0, length, start);
    return { buf: b.subarray(0, bytesRead), size: s.size };
  } catch {
    return null;
  } finally {
    await f?.close();
  }
}

async function locateInside(
  root: string | null | undefined,
  target: string | null | undefined,
): Promise<LocateResult> {
  if (typeof root !== 'string' || !root || typeof target !== 'string' || !target) {
    return { reason: 'outside-root' };
  }
  const lexical = join(target);
  const baseLex = join(root);
  if (!(lexical === baseLex || lexical.startsWith(baseLex.endsWith(sep) ? baseLex : baseLex + sep))) {
    return { reason: 'outside-root' };
  }
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(target);
  } catch (e: unknown) {
    return { reason: (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not-found' : 'unreadable' };
  }
  if (!st.isFile()) return { reason: 'unreadable' };
  const [base, real] = await Promise.all([
    realpath(root).catch(() => null),
    realpath(target).catch(() => null),
  ]);
  if (!base || !real || !(real === base || real.startsWith(base.endsWith(sep) ? base : base + sep))) {
    return { reason: 'outside-root' };
  }
  return { path: real, stat: { size: st.size, mtimeMs: st.mtimeMs } };
}

async function readHeaderLine(path: string, max: number): Promise<unknown> {
  const chunk = await readChunk(path, 0, max);
  const end = chunk ? chunk.buf.indexOf(10) : -1;
  if (end < 0 || !chunk) return null;
  try {
    return JSON.parse(chunk.buf.subarray(0, end).toString('utf8'));
  } catch {
    return null;
  }
}

interface TailReader {
  offset: number;
  size: number | null;
  dropFirst: boolean;
  skipping: boolean;
  remainder: Buffer;
  indexed: number;
  invalid: number;
  oversize: number;
  truncated: boolean;
  ring: EventMeta[];
  counts: Record<string, number>;
  reset(): void;
  read(
    path: string,
    size: number,
    opts: { tailBytes: number; chunkBytes: number },
    budget: number,
    onLine: (line: string) => void,
  ): Promise<number>;
}

function createTail(lineBytes: number): TailReader {
  return {
    offset: 0,
    size: null,
    dropFirst: false,
    skipping: false,
    remainder: Buffer.alloc(0),
    indexed: 0,
    invalid: 0,
    oversize: 0,
    truncated: false,
    ring: [],
    counts: counter(),
    reset() {
      this.offset = 0;
      this.dropFirst = false;
      this.skipping = false;
      this.remainder = Buffer.alloc(0);
      this.indexed = 0;
      this.invalid = 0;
      this.oversize = 0;
      this.truncated = false;
      this.ring = [];
      this.counts = counter();
    },
    async read(path, size, { tailBytes, chunkBytes }, budget, onLine) {
      if (this.size === null) {
        this.offset = size > tailBytes ? size - tailBytes : 0;
        this.dropFirst = this.offset > 0;
        this.truncated = this.dropFirst;
      } else if (size < this.size) {
        this.reset();
        this.size = 0;
      }
      this.size = size;
      if (this.offset >= size || budget <= 0) return 0;
      const chunk = await readChunk(
        path,
        this.offset,
        Math.min(chunkBytes, budget, size - this.offset),
      );
      if (!chunk) return 0;
      const read = chunk.buf.length;
      this.offset += read;
      let buf = Buffer.concat([this.remainder, chunk.buf]);
      if (this.skipping) {
        const i = buf.indexOf(10);
        this.remainder = Buffer.alloc(0);
        buf = i < 0 ? Buffer.alloc(0) : buf.subarray(i + 1);
        this.skipping = false;
      }
      const end = buf.lastIndexOf(10);
      this.remainder = end >= 0 ? buf.subarray(end + 1) : buf;
      const body = end >= 0 ? buf.subarray(0, end) : Buffer.alloc(0);
      if (this.remainder.length > lineBytes) {
        this.skipping = true;
        if (!this.dropFirst) this.oversize++;
        this.dropFirst = false;
        this.remainder = Buffer.alloc(0);
      }
      let start = 0;
      while (start < body.length) {
        const nl = body.indexOf(10, start);
        const line = body.subarray(start, nl < 0 ? body.length : nl);
        start = line.length + start + 1;
        if (this.dropFirst) {
          this.dropFirst = false;
          continue;
        }
        if (line.length > lineBytes) {
          this.oversize++;
          continue;
        }
        onLine(line.toString('utf8'));
      }
      return read;
    },
  };
}

const parseLine = (line: string | null): unknown => {
  if (line === null) return undefined;
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

interface RunStateEntry {
  dir: string;
  run: RunV2;
  statusSize: number;
  statusMtime: number;
  sessionPath?: string;
  childSessionPath?: string;
  events: TailReader;
  pointer: { missionId: string; missionDir: string | null; projectRoot: string | null } | null;
  pointerStat: { size: number; mtimeMs: number } | null;
  linkMismatch?: boolean;
  statusMeta: ExtractedStatusMeta | null;
  eventAcc: ReturnType<typeof createEventEfficiencyAccumulator>;
}

interface MissionEntry {
  id: string;
  stat: { size: number; mtimeMs: number } | null;
  record: unknown;
  normalized: NormalizedMission | null;
  reason: string | null;
  liveRunIds: string[];
  projectRoots: string[];
}

interface SessionEntryState {
  key: string;
  stat: { size: number; mtimeMs: number } | null;
  header: NormalizedSessionHeader | null;
  headerSize: number | null;
  reason: string | null;
  tail: TailReader;
  entries: Record<string, number>;
  customTypes: Record<string, number>;
  roles: Record<string, number>;
  goals: Map<string, Record<string, unknown>>;
  modelChanges: SessionModelChange[];
  thinkingLevel: string | null;
  lastEntryAt: string | null;
  invalid: number;
}

export interface IndexerOptions {
  roots?: string[] | null;
  /** PCC-008 test/embedding seam: the directory default discovery lists instead of the OS temp directory. No CLI flag. */
  tempDir?: string | null;
  sessionsRoot?: string | null;
  missionsRoot?: string | null;
  summaries?: boolean;
  sessionScan?: boolean;
  limits?: Partial<IndexerLimits>;
  now?: () => number;
  projectRoots?: string[] | null;
  tasksDirs?: string[] | null;
  projects?: ProjectSourceConfig[] | null;
  budgetsFile?: string | null;
  budgets?: BudgetsConfigInput | null;
  /** Read-only balance reader. Absent/null → `Snapshot.quota` is null and no sampling happens. */
  quotaReader?: QuotaReader | null;
}

export interface Indexer {
  update(): Promise<Snapshot>;
}

export function createIndexer({
  roots = null,
  tempDir = null,
  sessionsRoot = null,
  missionsRoot = null,
  summaries = false,
  sessionScan = false,
  limits = {},
  now = Date.now,
  projectRoots = null,
  tasksDirs = null,
  projects = null,
  budgetsFile = null,
  budgets = null,
  quotaReader = null,
}: IndexerOptions = {}): Indexer {
  const L: IndexerLimits = { ...LIMITS, ...limits };
  const budgetsLoader = createBudgetsLoader({ budgetsFile, budgets, demoMode: false });
  const runs = new Map<string, RunStateEntry>();
  const missions = new Map<string, MissionEntry>();
  const sessions = new Map<string, SessionEntryState>();
  const childHeaders = new Map<
    string,
    { size: number; mtimeMs: number; value: { reason: string | null; parentId: string | null } }
  >();
  let lastSeen = new Map<string, { state: RunState; at: string }>();
  const quotaSampler = createQuotaSampler();
  const index = {
    statusReads: 0,
    pointerReads: 0,
    headerReads: 0,
    recordReads: 0,
    eventBytesRead: 0,
    sessionBytesRead: 0,
    truncations: 0,
    limited: false,
    limits: L,
  };

  async function readRun(
    dir: string,
    name: string,
    st: { size: number; mtimeMs: number },
  ): Promise<RunStateEntry | null> {
    let s = runs.get(dir);
    if (s && s.statusSize === st.size && s.statusMtime === st.mtimeMs) return s;
    const raw = parseLine(await readWhole(join(dir, 'status.json'), L.statusBytes));
    index.statusReads++;
    const run = isObject(raw) ? normalizeRunV2(raw, name, { summaries }) : null;
    if (!run || !isObject(raw)) {
      runs.delete(dir);
      return null;
    }
    const step = Array.isArray(raw.steps) && isObject(raw.steps[0]) ? raw.steps[0] : null;
    s = Object.assign(
      s ?? {
        events: createTail(L.eventLineBytes),
        pointer: null,
        pointerStat: null,
        eventAcc: createEventEfficiencyAccumulator(),
      },
      {
        dir,
        run,
        statusSize: st.size,
        statusMtime: st.mtimeMs,
        sessionPath: typeof raw.sessionId === 'string' ? raw.sessionId : undefined,
        childSessionPath: typeof step?.sessionFile === 'string' ? step.sessionFile : undefined,
        statusMeta: extractStatusEfficiencyMeta(raw),
      },
    );
    runs.set(dir, s);
    return s;
  }

  async function readPointer(s: RunStateEntry): Promise<void> {
    const stat = await statFile(join(s.dir, 'mission.json'));
    if (!stat) {
      s.pointer = null;
      s.pointerStat = null;
      return;
    }
    if (
      s.pointerStat &&
      s.pointerStat.size === stat.size &&
      s.pointerStat.mtimeMs === stat.mtimeMs &&
      s.pointer
    ) {
      return;
    }
    const p = parseLine(await readWhole(join(s.dir, 'mission.json'), L.pointerBytes));
    index.pointerReads++;
    s.pointerStat = stat;
    const missionId = isObject(p) ? safeId(p.missionId) : null;
    s.pointer =
      isObject(p) && missionId
        ? {
            missionId,
            missionDir: typeof p.missionDir === 'string' ? p.missionDir : null,
            projectRoot: typeof p.projectRoot === 'string' ? p.projectRoot : null,
          }
        : null;
  }

  async function readEvents(s: RunStateEntry, budget: number): Promise<number> {
    const stat = await statFile(join(s.dir, 'events.jsonl'));
    const t = s.events;
    if (!stat) {
      t.reset();
      s.eventAcc.reset();
      t.size = null;
      Object.assign(s.run, {
        events: [],
        eventCounts: {},
        eventsIndexed: 0,
        invalidEvents: 0,
        oversizeEvents: 0,
        eventsTruncated: false,
      });
      return 0;
    }
    if (t.size !== null && stat.size < t.size) {
      t.reset();
      s.eventAcc.reset();
      index.truncations++;
    }
    const read = await t.read(
      join(s.dir, 'events.jsonl'),
      stat.size,
      { tailBytes: L.eventTailBytes, chunkBytes: L.eventChunkBytes },
      Math.max(0, budget),
      (line) => {
        if (!line.trim()) return;
        const parsed = parseLine(line);
        const meta = normalizeEvent(parsed);
        if (!meta) {
          t.invalid++;
          return;
        }
        t.indexed++;
        bump(t.counts, meta.type, L.maxTypes);
        ring(t.ring, meta, L.eventRing);
        s.eventAcc.ingest(parsed);
      },
    );
    index.eventBytesRead += read;
    if (t.offset < stat.size) index.limited = true;
    Object.assign(s.run, {
      events: [...t.ring],
      eventCounts: { ...t.counts },
      eventsIndexed: t.indexed,
      invalidEvents: t.invalid,
      oversizeEvents: t.oversize,
      eventsTruncated: t.truncated,
    });
    return read;
  }

  async function readMission(s: RunStateEntry): Promise<MissionEntry | null> {
    const r = s.run;
    const pointer = s.pointer;
    if (!pointer) {
      r.missionId = null;
      r.reasons.mission = 'no-mission-pointer';
      return null;
    }
    let m = missions.get(pointer.missionId);
    if (!m) {
      m = {
        id: pointer.missionId,
        stat: null,
        record: undefined,
        normalized: null,
        reason: null,
        liveRunIds: [],
        projectRoots: [],
      };
      missions.set(m.id, m);
    }
    r.missionId = m.id;
    const target = pointer.missionDir ? join(pointer.missionDir, `${m.id}.json`) : null;
    const loc = await locateInside(missionsRoot, target);
    if (loc.path === undefined) {
      m.reason = missionReason(loc);
      m.stat = null;
      m.normalized = null;
    } else if (!m.stat || m.stat.size !== loc.stat.size || m.stat.mtimeMs !== loc.stat.mtimeMs) {
      m.stat = loc.stat;
      m.reason = null;
      const text = await readWhole(loc.path, L.missionBytes);
      index.recordReads++;
      if (text === null) {
        m.record = null;
        m.normalized = null;
        m.reason = 'mission-unreadable';
      } else {
        m.record = parseLine(text);
        m.normalized = normalizeMission(m.record, m.id, { summaries });
        if (!m.normalized) m.reason = 'mission-invalid';
      }
    }
    r.reasons.mission = m.reason;
    return m.reason ? null : m;
  }

  async function readChildHeader(
    path: string,
  ): Promise<{ reason: string | null; parentId: string | null }> {
    const stat = await statFile(path);
    const cached = childHeaders.get(path);
    if (stat && cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      return cached.value;
    }
    const loc = await locateInside(sessionsRoot, path);
    let value: { reason: string | null; parentId: string | null };
    if (loc.path === undefined) {
      value = { reason: linkReason(loc, 'child-session'), parentId: null };
    } else {
      const h = await readHeaderLine(loc.path, L.headerBytes);
      index.headerReads++;
      const ok = isObject(h) && h.type === 'session';
      const parentId = ok ? sessionKey(h.parentSession) : null;
      value = {
        reason: ok ? (parentId ? null : 'parent-session-not-uuid-form') : 'child-header-invalid',
        parentId,
      };
    }
    if (stat && loc.path !== undefined) {
      childHeaders.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, value });
    }
    return value;
  }

  async function readSession(
    key: string,
    list: RunStateEntry[],
    budget: number,
  ): Promise<SessionRecord> {
    let s = sessions.get(key);
    if (!s) {
      s = {
        key,
        stat: null,
        header: null,
        headerSize: null,
        reason: null,
        tail: createTail(L.sessionLineBytes),
        entries: counter(),
        customTypes: counter(),
        roles: counter(),
        goals: new Map(),
        modelChanges: [],
        thinkingLevel: null,
        lastEntryAt: null,
        invalid: 0,
      };
      sessions.set(key, s);
    }
    const loc = await locateInside(sessionsRoot, list[0].sessionPath);
    if (loc.path === undefined) {
      s.reason = linkReason(loc, 'session');
      s.stat = null;
      s.header = null;
      s.headerSize = null;
      s.tail.reset();
      s.entries = counter();
      s.customTypes = counter();
      s.roles = counter();
      s.goals = new Map();
      s.modelChanges = [];
      s.thinkingLevel = null;
      s.lastEntryAt = null;
      s.invalid = 0;
    } else {
      s.stat = loc.stat;
      if (!s.header || s.headerSize === null || loc.stat.size < s.headerSize) {
        s.headerSize = loc.stat.size;
        const h = await readHeaderLine(loc.path, L.headerBytes);
        index.headerReads++;
        s.header = normalizeSessionHeader(h);
        s.reason = s.header ? null : 'session-unreadable';
      } else {
        s.reason = s.header ? null : 'session-unreadable';
      }
      if (sessionScan && s.header) {
        if (s.tail.size !== null && loc.stat.size < s.tail.size) {
          s.tail.reset();
          s.entries = counter();
          s.customTypes = counter();
          s.roles = counter();
          s.goals = new Map();
          s.modelChanges = [];
          s.thinkingLevel = null;
          s.lastEntryAt = null;
          s.invalid = 0;
          index.truncations++;
        }
        const read = await s.tail.read(
          loc.path,
          loc.stat.size,
          { tailBytes: Number.MAX_SAFE_INTEGER, chunkBytes: L.sessionChunkBytes },
          Math.max(0, budget),
          (line) => {
            if (!line.trim()) return;
            const meta = normalizeSessionEntry(parseLine(line));
            if (!meta) {
              s!.invalid++;
              return;
            }
            bump(s!.entries, meta.type, 64);
            if (meta.role) bump(s!.roles, meta.role, 16);
            if (meta.customType) bump(s!.customTypes, meta.customType, 64);
            if (meta.model) ring(s!.modelChanges, { at: meta.at, model: meta.model }, L.maxModelChanges);
            if (meta.thinkingLevel) s!.thinkingLevel = meta.thinkingLevel;
            if (meta.at) s!.lastEntryAt = meta.at;
            const goalId = meta.goal ? safeId(meta.goal.goalId) : null;
            if (meta.goal && goalId) s!.goals.set(goalId, meta.goal);
          },
        );
        index.sessionBytesRead += read;
        if (s.tail.offset < loc.stat.size) index.limited = true;
      }
    }
    for (const item of list) {
      item.run.reasons.session = s.reason ?? (item.linkMismatch ? 'session-link-mismatch' : null);
    }
    const accessible = Boolean(s.header && s.stat);
    const scanned = sessionScan && accessible;
    return {
      id: key,
      startedAt: s.header?.startedAt ?? null,
      project: s.header?.project ?? null,
      parentSessionId: s.header?.parentSessionId ?? null,
      accessible,
      runIds: list.map((i) => i.run.id).sort(),
      runCount: list.length,
      firstRunAt:
        list
          .map((i) => i.run.startedAt)
          .filter((v): v is string => Boolean(v))
          .sort()[0] ?? null,
      lastRunAt:
        list
          .map((i) => i.run.updatedAt)
          .filter((v): v is string => Boolean(v))
          .sort()
          .at(-1) ?? null,
      entryCounts: scanned ? { ...s.entries } : null,
      customTypeCounts: scanned ? { ...s.customTypes } : null,
      messageRoles: scanned ? { ...s.roles } : null,
      modelChanges: scanned ? s.modelChanges.map((m) => ({ ...m })) : null,
      thinkingLevel: scanned ? s.thinkingLevel : null,
      lastEntryAt: scanned ? s.lastEntryAt : null,
      goalIds: scanned ? [...s.goals.keys()].sort() : null,
      scan: {
        enabled: sessionScan,
        bytesRead: scanned ? s.tail.offset : 0,
        bytesTotal: s.stat?.size ?? null,
        complete: scanned && s.stat ? s.tail.offset >= s.stat.size : null,
        skippedLines: scanned ? s.tail.oversize : 0,
        invalidLines: scanned ? s.invalid : 0,
      },
    };
  }

  async function update(): Promise<Snapshot> {
    Object.assign(index, {
      statusReads: 0,
      pointerReads: 0,
      headerReads: 0,
      recordReads: 0,
      eventBytesRead: 0,
      sessionBytesRead: 0,
      truncations: 0,
      limited: false,
    });
    let budget = L.updateBytes;
    const discovery = roots ? null : await discoverRootsDetailed(tempDir ?? undefined);
    const useRoots = roots ?? discovery?.roots ?? [];
    const candidates = new Map<string, RunStateEntry>();
    const visitedDirs = new Set<string>();
    let scanned = 0;
    let unreadable = 0;
    let statusless = 0;
    let visited = 0;
    let truncatedListings = discovery?.truncated ? 1 : 0;
    for (const root of useRoots) {
      const listing = await listDirs(root);
      if (listing?.truncated) truncatedListings++;
      for (const name of listing?.names ?? []) {
        if (++scanned > 5000) break;
        const dir = join(root, name);
        const statusPath = join(dir, 'status.json');
        let st: Awaited<ReturnType<typeof lstat>>;
        try {
          st = await lstat(statusPath);
        } catch (e: unknown) {
          if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') statusless++;
          else unreadable++;
          continue;
        }
        if (!st.isFile() || st.size > L.statusBytes) {
          unreadable++;
          continue;
        }
        const s = await readRun(dir, name, { size: st.size, mtimeMs: st.mtimeMs });
        if (!s) {
          unreadable++;
          continue;
        }
        visited++;
        visitedDirs.add(dir);
        const other = candidates.get(s.run.id);
        if (!other || time(s.run) > time(other.run)) candidates.set(s.run.id, s);
      }
      if (scanned > 5000) break;
    }
    const ordered = [...candidates.values()].sort((a, b) => time(b.run) - time(a.run));
    for (const s of ordered) {
      await readPointer(s);
      budget -= await readEvents(s, budget);
    }
    const winners = [...candidates.values()].sort((a, b) => time(b.run) - time(a.run));
    const shown = winners.slice(0, L.maxRuns);
    const collectedAt = new Date(now()).toISOString();
    const live = new Set(shown.map((s) => s.run.id));
    const capped = scanned > 5000 || winners.length > L.maxRuns;
    index.limited = index.limited || capped;
    for (const s of shown) {
      const r = s.run;
      r.stale =
        r.state === 'running' &&
        Boolean(r.updatedAt) &&
        now() - Date.parse(r.updatedAt!) > 120000;
      if (r.parentRunId) {
        r.parentPresent = live.has(r.parentRunId);
        r.reasons.parent = r.parentPresent ? null : 'parent-not-in-live-set';
      }
      for (const c of r.children) c.present = live.has(c.runId);
      if (!r.sessionId) {
        r.reasons.session =
          typeof s.sessionPath === 'string' ? 'session-id-not-uuid-form' : 'no-session-id';
      }
      s.linkMismatch = false;
      if (s.childSessionPath) {
        const child = await readChildHeader(s.childSessionPath);
        r.childSessionParentId = child.parentId;
        r.reasons.childSession = child.reason;
        if (child.parentId && r.sessionId && child.parentId !== r.sessionId) s.linkMismatch = true;
      } else {
        r.childSessionParentId = null;
        r.reasons.childSession = 'no-child-session-file';
      }
    }
    const missionList: MissionEntry[] = [];
    for (const s of shown) {
      const m = await readMission(s);
      if (m && !missionList.includes(m)) {
        m.liveRunIds = [];
        m.projectRoots = [];
        missionList.push(m);
      }
      if (m) m.liveRunIds.push(s.run.id);
      if (m && s.pointer?.projectRoot && !m.projectRoots.includes(s.pointer.projectRoot)) {
        m.projectRoots.push(s.pointer.projectRoot);
      }
    }
    for (const id of missions.keys()) {
      if (!missionList.some((m) => m.id === id)) missions.delete(id);
    }
    const groups = new Map<string, RunStateEntry[]>();
    for (const s of shown) {
      const key = s.run.sessionId;
      if (key) {
        const list = groups.get(key) ?? [];
        list.push(s);
        groups.set(key, list);
      }
    }
    for (const key of sessions.keys()) {
      if (!groups.has(key)) sessions.delete(key);
    }
    const sessionList: SessionRecord[] = [];
    const goals: GoalRecord[] = [];
    for (const [key, list] of groups) {
      const before = index.sessionBytesRead;
      const session = await readSession(key, list, budget);
      budget -= index.sessionBytesRead - before;
      sessionList.push(session);
      if (sessionScan && session.accessible) {
        const sessionState = sessions.get(key);
        if (sessionState) {
          for (const data of sessionState.goals.values()) {
            const goal = normalizeGoal(data, { summaries });
            if (goal) goals.push({ sessionId: key, ...goal });
          }
        }
      }
    }
    sessionList.sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''));
    goals.sort((a, b) => (b.timeStartedAt ?? '').localeCompare(a.timeStartedAt ?? ''));
    const missing: MissingRunInfo[] = [];
    for (const [id, seen] of lastSeen) {
      if (!candidates.has(id)) missing.push({ id, state: seen.state, lastSeenAt: seen.at });
    }
    missing.sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
    lastSeen = new Map(
      [...candidates.values()].map((s) => [s.run.id, { state: s.run.state, at: collectedAt }]),
    );
    for (const dir of runs.keys()) {
      if (!visitedDirs.has(dir)) runs.delete(dir);
    }

    // Read-only local task projects + strict same-project explicit mission correlation.
    const taskProjectsInternal = await loadTaskProjects({
      projectRoots,
      tasksDirs,
      projects,
    });
    if (taskProjectsInternal.projects.length > 0) {
      const missionSources: MissionCorrelationSource[] = missionList.slice(0, L.maxMissions).map((m) => ({
        id: m.id,
        status: m.normalized?.status ?? 'unknown',
        runCount: m.normalized?.runCount ?? 0,
        liveRunCount: new Set(m.liveRunIds).size,
        record: m.record,
        projectRoots: m.projectRoots,
      }));
      await correlateProjectMissions(taskProjectsInternal.projects, missionSources);
    }
    const taskProjects: TaskProjectsSnapshot = {
      configured: taskProjectsInternal.configured,
      projects: toPublicProjects(taskProjectsInternal.projects),
      limits: taskProjectsInternal.limits,
      limited: taskProjectsInternal.limited,
    };

    const shownRuns = shown.map((s) => structuredClone(s.run));
    const shownMissions = missionList.slice(0, L.maxMissions).map((m) => ({
      ...structuredClone(m.normalized!),
      record: 'present' as const,
      liveRunIds: [...new Set(m.liveRunIds)].sort(),
    }));
    const statusMetaByRunId = new Map<string, ExtractedStatusMeta>();
    for (const s of shown) {
      if (s.statusMeta) statusMetaByRunId.set(s.run.id, s.statusMeta);
    }
    const eventTelemetryByRunId = new Map<string, ExtractedEventTelemetry>();
    for (const s of shown) {
      eventTelemetryByRunId.set(s.run.id, s.eventAcc.telemetry);
    }
    const { policy: budgetsPolicy } = await budgetsLoader.load();
    let quota: Snapshot['quota'] = null;
    if (quotaReader) {
      try {
        quota = await quotaReader.read();
      } catch {
        quota = null;
      }
    }
    const quotaSamples = quotaSampler.observe({ quota, runs: shownRuns });
    const efficiency = analyzeEfficiencySnapshot({
      mode: 'local',
      runs: shownRuns,
      missions: shownMissions,
      taskProjects,
      quota,
      quotaSamples,
      statusMetaByRunId,
      eventTelemetryByRunId,
      budgetsPolicy,
      nowMs: now(),
    });

    return {
      mode: 'local',
      contractVersion: CONTRACT_VERSION,
      collectedAt,
      runs: shownRuns,
      sessions: sessionList.slice(0, L.maxSessions),
      missions: shownMissions,
      goals: goals.slice(0, L.maxGoals),
      diagnostics: {
        roots: useRoots.length,
        scanned,
        unreadable,
        statusless,
        limited: capped,
        discovery: discovery?.state ?? 'configured',
        truncatedListings,
      },
      index: {
        ...index,
        limits: L,
        runsLive: shown.length,
        runsDuplicated: visited - candidates.size,
        missing: missing.slice(0, L.maxMissing),
        missingCount: missing.length,
        missionRecords: missionList.length,
        sessionScan,
        summaries,
        sessionsRootConfigured: Boolean(sessionsRoot),
        missionsRootConfigured: Boolean(missionsRoot),
      },
      quota,
      taskProjects,
      efficiency,
    };
  }

  return { update };
}
