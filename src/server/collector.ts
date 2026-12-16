import { readdir, lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { DIR_LISTING_CAP } from '../shared/constants.js';
import type {
  Diagnostics,
  DiscoveryState,
  EventMeta,
  GraphEdge,
  GraphNode,
  RunState,
  RunV1,
  WorkflowGraph,
} from '../shared/types.js';

export const MAX = 1024 * 1024;

export const safeId = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w.:-]{1,160}$/.test(v) && v !== '..' ? v : null;

export const safeLabel = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w./:@+ -]{1,180}$/.test(v) ? v : null;

export const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

export const tok = (v: unknown): number | null =>
  typeof v === 'number'
    ? v
    : v && typeof v === 'object'
      ? num((v as Record<string, unknown>).total)
      : null;

const resolved = (s: Record<string, unknown> | undefined): string | null => {
  const rm = s?.resolvedModel as Record<string, unknown> | undefined;
  return typeof rm?.provider === 'string' &&
    rm.provider &&
    typeof rm?.model === 'string' &&
    rm.model
    ? `${rm.provider}/${rm.model}`
    : null;
};

export async function kind(p: string): Promise<'file' | 'missing' | 'other'> {
  try {
    return (await lstat(p)).isFile() ? 'file' : 'other';
  } catch (e: unknown) {
    return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'other';
  }
}

export const date = (v: unknown): string | null =>
  typeof v === 'string' && Number.isFinite(Date.parse(v))
    ? new Date(v).toISOString()
    : typeof v === 'number' && v > 0 && v < 8.64e15
      ? new Date(v).toISOString()
      : null;

const STATE_MAP: Record<string, RunState> = {
  running: 'running',
  queued: 'waiting',
  pending: 'waiting',
  waiting: 'waiting',
  completed: 'completed',
  complete: 'completed',
  success: 'completed',
  succeeded: 'completed',
  failed: 'failed',
  error: 'failed',
  stopped: 'stopped',
  cancelled: 'stopped',
  canceled: 'stopped',
  paused: 'paused',
  blocked: 'paused',
};

export const state = (v: unknown): RunState =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(STATE_MAP, v)
    ? STATE_MAP[v]
    : 'unknown';

export async function readBounded(
  path: string,
  tail = false,
): Promise<{ text: string; truncated: boolean } | null> {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const s = await f.stat();
    if (!s.isFile() || (!tail && s.size > MAX)) return null;
    const length = Math.min(s.size, tail ? 65536 : MAX);
    const b = Buffer.alloc(length);
    const { bytesRead } = await f.read(b, 0, length, tail ? s.size - length : 0);
    return { text: b.subarray(0, bytesRead).toString('utf8'), truncated: s.size > length };
  } catch {
    return null;
  } finally {
    await f?.close();
  }
}

const ROOT_NAME = /^pi-subagents-[\w.-]+$/;

export interface DirListing {
  /** Real directory names directly below the root, matching `match` (all when omitted), sorted, cut to `cap`. */
  names: string[];
  /** The directory held more matching entries than `cap`; the rest were never examined. */
  truncated: boolean;
}

/**
 * Lists the real directories directly below `root` (symbolic links are never followed). The `match`
 * filter is applied BEFORE the cap, so unrelated entries in a crowded directory cannot hide a match.
 * Returns null when `root` is missing, is not a directory or cannot be read; the error is never exposed.
 */
export async function listDirs(
  root: string,
  match?: RegExp,
  cap = DIR_LISTING_CAP,
): Promise<DirListing | null> {
  try {
    if (!(await lstat(root)).isDirectory()) return null;
    const names = (await readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && !d.isSymbolicLink())
      .map((d) => d.name)
      .filter((name) => !match || match.test(name))
      .sort();
    return { names: names.slice(0, cap), truncated: names.length > cap };
  } catch {
    return null;
  }
}

/** Names only, for callers that do not need the truncation signal. */
export async function dirs(root: string): Promise<string[]> {
  return (await listDirs(root))?.names ?? [];
}

/** Result of default discovery plus the path-free reason for its outcome. */
export interface RootDiscovery {
  roots: string[];
  state: DiscoveryState;
  /** The temp-level listing itself was cut by `DIR_LISTING_CAP` (only possible with that many matching directories). */
  truncated: boolean;
}

export async function discoverRootsDetailed(temp = tmpdir()): Promise<RootDiscovery> {
  const listing = await listDirs(temp, ROOT_NAME);
  if (!listing) return { roots: [], state: 'temp-unreadable', truncated: false };
  const roots = listing.names.map((name) => join(temp, name, 'async-subagent-runs'));
  return { roots, state: roots.length ? 'roots-found' : 'no-roots', truncated: listing.truncated };
}

export async function discoverRoots(temp = tmpdir()): Promise<string[]> {
  return (await discoverRootsDetailed(temp)).roots;
}

export function normalizeGraph(g: unknown): WorkflowGraph | null {
  if (!g || typeof g !== 'object') return null;
  const raw = g as Record<string, unknown>;
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return null;
  const nodes: GraphNode[] = raw.nodes.slice(0, 100).flatMap((n: unknown) => {
    const item = n && typeof n === 'object' ? (n as Record<string, unknown>) : null;
    const id = safeId(item?.id ?? item?.key);
    if (!id) return [];
    return [
      {
        id,
        label: safeLabel(item?.agent ?? item?.label ?? item?.key) ?? id,
        state: state(item?.state ?? item?.status),
        runId: safeId(item?.runId),
      },
    ];
  });
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length || !nodes.length) return null;
  const edges: GraphEdge[] = raw.edges.slice(0, 300).flatMap((e: unknown) => {
    const item = e && typeof e === 'object' ? (e as Record<string, unknown>) : null;
    const source = safeId(item?.source ?? item?.from);
    const target = safeId(item?.target ?? item?.to);
    return source && target && ids.has(source) && ids.has(target)
      ? [{ source, target }]
      : [];
  });
  if (raw.edges.length && edges.length === 0) return null;
  return { nodes, edges };
}

export function normalizeRun(raw: unknown, fallbackId?: string): RunV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = safeId(obj.runId ?? obj.id ?? fallbackId);
  if (!id) return null;
  const steps = Array.isArray(obj.steps) ? obj.steps : [];
  const first =
    steps[0] && typeof steps[0] === 'object'
      ? (steps[0] as Record<string, unknown>)
      : {};
  const cwd = typeof obj.cwd === 'string' ? basename(obj.cwd) : null;
  const status = state(obj.state ?? obj.status);
  const usage =
    obj.usage && typeof obj.usage === 'object'
      ? (obj.usage as Record<string, unknown>)
      : undefined;
  return {
    id,
    sessionId: safeId(obj.sessionId),
    agent: safeLabel(obj.agent ?? first.agent) ?? 'Unknown agent',
    model:
      safeLabel(resolved(first) ?? obj.model ?? first.model ?? first.launchModel) ??
      null,
    thinking: safeLabel(obj.thinking ?? first.thinking ?? obj.thinkingLevel),
    project: safeLabel(cwd) ?? 'Unknown project',
    state: status,
    startedAt: date(obj.startedAt),
    updatedAt: date(obj.lastUpdate ?? obj.updatedAt),
    endedAt: date(obj.endedAt),
    durationMs: num(obj.durationMs ?? first.durationMs),
    tokens: num(tok(obj.totalTokens) ?? tok(usage?.totalTokens) ?? tok(first.tokens)),
    toolCount: num(obj.toolCount),
    turnCount: num(obj.turnCount),
    stepCount: steps.length,
    graph: normalizeGraph(obj.workflowGraph),
  };
}

export function parseEvents(text: string, truncated = false): EventMeta[] {
  const lines = text.split('\n');
  if (truncated) lines.shift();
  return lines
    .slice(-400)
    .flatMap((line): EventMeta[] => {
      try {
        const e = JSON.parse(line) as Record<string, unknown>;
        const type = safeId(e.type ?? e.event ?? e.eventType);
        if (!type) return [];
        const toolObj =
          e.tool && typeof e.tool === 'object'
            ? (e.tool as Record<string, unknown>)
            : undefined;
        return [
          {
            type,
            at: date(e.timestamp ?? e.at ?? e.time ?? e.ts ?? e.observedAt),
            tool: safeId(e.toolName ?? toolObj?.name),
            state: e.state
              ? state(e.state)
              : type === 'subagent.run.completed' && e.status
                ? state(e.status)
                : null,
          },
        ];
      } catch {
        return [];
      }
    })
    .slice(-80);
}

export interface ScanResult {
  mode: 'local';
  collectedAt: string;
  runs: RunV1[];
  diagnostics: Diagnostics;
  quota: null;
}

export async function scan({
  roots,
  now = Date.now(),
  temp,
}: { roots?: string[]; now?: number; temp?: string } = {}): Promise<ScanResult> {
  const discovery = roots ? null : await discoverRootsDetailed(temp);
  const useRoots = roots ?? discovery?.roots ?? [];
  const found = new Map<string, RunV1>();
  let scanned = 0;
  let unreadable = 0;
  let statusless = 0;
  let truncatedListings = discovery?.truncated ? 1 : 0;
  for (const root of useRoots) {
    const listing = await listDirs(root);
    if (listing?.truncated) truncatedListings++;
    for (const name of listing?.names ?? []) {
      if (++scanned > 5000) break;
      const dir = join(root, name);
      const statusPath = join(dir, 'status.json');
      const kindOf = await kind(statusPath);
      if (kindOf === 'missing') {
        statusless++;
        continue;
      }
      if (kindOf !== 'file') {
        unreadable++;
        continue;
      }
      const content = await readBounded(statusPath);
      if (!content) {
        unreadable++;
        continue;
      }
      let run: RunV1 | null;
      try {
        run = normalizeRun(JSON.parse(content.text), name);
      } catch {
        unreadable++;
        continue;
      }
      if (!run) {
        unreadable++;
        continue;
      }
      const old = found.get(run.id);
      if (
        old &&
        Date.parse(old.updatedAt ?? old.startedAt ?? '0') >
          Date.parse(run.updatedAt ?? run.startedAt ?? '0')
      ) {
        continue;
      }
      const eventFile = await readBounded(join(dir, 'events.jsonl'), true);
      run.events = eventFile ? parseEvents(eventFile.text, eventFile.truncated) : [];
      run.stale =
        run.state === 'running' &&
        Boolean(run.updatedAt) &&
        now - Date.parse(run.updatedAt!) > 120000;
      found.set(run.id, run);
    }
    if (scanned > 5000) break;
  }
  const runs = [...found.values()]
    .sort(
      (a, b) =>
        Date.parse(b.updatedAt ?? b.startedAt ?? '1970-01-01') -
        Date.parse(a.updatedAt ?? a.startedAt ?? '1970-01-01'),
    )
    .slice(0, 250);
  return {
    mode: 'local',
    collectedAt: new Date(now).toISOString(),
    runs,
    diagnostics: {
      roots: useRoots.length,
      scanned,
      unreadable,
      statusless,
      limited: scanned > 5000 || found.size > 250,
      discovery: discovery?.state ?? 'configured',
      truncatedListings,
    },
    quota: null,
  };
}
