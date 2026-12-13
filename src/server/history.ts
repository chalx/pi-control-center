// Durable local history of observed runs (contractVersion 2). An append-only JSONL file under the
// data directory holds one record per observed change: only the fixed HISTORY_FIELDS, never an
// event, a path or any text. Retention is by the age of a run's newest sample and by record count;
// it is applied with an atomic rewrite when the file is opened, at least every sweep interval
// while recording, and whenever the record cap is passed. A missing artifact is recorded as such;
// no state is ever invented.
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CONTRACT_VERSION,
  HISTORY_DEFAULTS,
  HISTORY_FIELDS,
  HISTORY_TRIGGERS,
  HISTORY_VERSION,
} from '../shared/constants.js';
import type {
  HistoryReport,
  HistoryRunRecord,
  HistorySummary,
  MissingRunInfo,
  RunState,
  RunV2,
} from '../shared/types.js';

export { HISTORY_VERSION, HISTORY_DEFAULTS, HISTORY_FIELDS, HISTORY_TRIGGERS };

const DAY = 86400000;
const iso = (ms: number): string => new Date(ms).toISOString();

interface HistorySample {
  v: typeof HISTORY_VERSION;
  at: string;
  runId: string;
  artifact: 'present' | 'missing';
  agent: string | null;
  project: string | null;
  startedAt: string | null;
  state: RunState;
  stale: boolean;
  tokens: number | null;
  toolCount: number | null;
  turnCount: number | null;
  durationMs: number | null;
  endedAt: string | null;
  model: string | null;
  thinking: string | null;
  stepCount: number | null;
  acceptance: string | null;
  parentRunId: string | null;
  workflowKey: string | null;
  sessionId: string | null;
  missionId: string | null;
}

const recordOf = (
  run: Partial<RunV2> & { id: string },
  at: number,
  artifact: 'present' | 'missing',
): HistorySample => ({
  v: HISTORY_VERSION,
  at: iso(at),
  runId: run.id,
  artifact,
  agent: run.agent ?? null,
  project: run.project ?? null,
  startedAt: run.startedAt ?? null,
  state: run.state ?? 'unknown',
  stale: Boolean(run.stale),
  tokens: run.tokens ?? null,
  toolCount: run.toolCount ?? null,
  turnCount: run.turnCount ?? null,
  durationMs: run.durationMs ?? null,
  endedAt: run.endedAt ?? null,
  model: run.model ?? null,
  thinking: run.thinking ?? null,
  stepCount: run.stepCount ?? null,
  acceptance: run.acceptance?.status ?? null,
  parentRunId: run.parentRunId ?? null,
  workflowKey: run.workflowKey ?? null,
  sessionId: run.sessionId ?? null,
  missionId: run.missionId ?? null,
});

export interface HistoryOptions {
  dir?: string;
  days?: number;
  maxRecords?: number;
  sweepEveryMs?: number;
  now?: () => number;
}

export interface HistoryStore {
  readonly count: number;
  readonly file: string;
  open(): Promise<{ loaded: number; corrupt: number; torn: number }>;
  record(arg?: {
    runs?: Array<Partial<RunV2> & { id: string }>;
    missing?: Array<string | MissingRunInfo | { id?: string }>;
  }): Promise<number>;
  retain(): Promise<{ kept: number; removed: number }>;
  summary(): Extract<HistorySummary, { enabled: true }>;
  report(opts?: { limit?: number }): HistoryReport;
  close(): Promise<void>;
}

export function createHistory({
  dir,
  days = HISTORY_DEFAULTS.days,
  maxRecords = HISTORY_DEFAULTS.maxRecords,
  sweepEveryMs = HISTORY_DEFAULTS.sweepEveryMs,
  now = Date.now,
}: HistoryOptions = {}): HistoryStore {
  if (typeof dir !== 'string' || !dir) throw Error('history directory required');
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw Error('Invalid history retention days');
  }
  if (!Number.isInteger(maxRecords) || maxRecords < 100 || maxRecords > 1000000) {
    throw Error('Invalid history max records');
  }
  if (!Number.isInteger(sweepEveryMs) || sweepEveryMs < 0) {
    throw Error('Invalid history sweep interval');
  }

  const file = join(dir, HISTORY_DEFAULTS.file);
  const records: HistorySample[] = [];
  const last = new Map<string, HistorySample>();
  const runs = new Map<string, HistoryRunRecord>();
  let pending: HistorySample[] = [];
  let corrupt = 0;
  let torn = 0;
  let lastSweep = 0;

  const line = (r: HistorySample): string => JSON.stringify(r) + '\n';

  function index(r: HistorySample): void {
    records.push(r);
    last.set(r.runId, r);
    let x = runs.get(r.runId);
    if (!x) {
      x = {
        id: r.runId,
        firstSeenAt: r.at,
        lastSeenAt: r.at,
        lastState: r.state,
        sampleCount: 0,
        artifact: r.artifact,
        transitions: [],
      };
      runs.set(r.runId, x);
    }
    x.lastSeenAt = r.at;
    x.lastState = r.state;
    x.sampleCount++;
    x.artifact = r.artifact;
    if (x.transitions.at(-1)?.state !== r.state) {
      x.transitions.push({ at: r.at, state: r.state });
    }
  }

  async function rewrite(kept: HistorySample[]): Promise<void> {
    await mkdir(dir!, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    const f = await open(tmp, 'w', 0o600);
    try {
      await f.writeFile(kept.map(line).join(''));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(tmp, file);
  }

  async function flush(): Promise<void> {
    if (!pending.length) return;
    await mkdir(dir!, { recursive: true, mode: 0o700 });
    const f = await open(file, 'a', 0o600);
    try {
      await f.writeFile(pending.map(line).join(''));
      await f.sync();
    } finally {
      await f.close();
    }
    pending = [];
  }

  async function retain(): Promise<{ kept: number; removed: number }> {
    const cutoff = iso(now() - days * DAY);
    const newest = new Map<string, string>();
    for (const r of records) {
      const existing = newest.get(r.runId);
      if (!existing || r.at > existing) newest.set(r.runId, r.at);
    }
    const kept = records.filter((r) => (newest.get(r.runId) ?? '') >= cutoff).slice(-maxRecords);
    const removed = records.length - kept.length;
    if (removed > 0) {
      await rewrite(kept);
      records.length = 0;
      last.clear();
      runs.clear();
      for (const r of kept) index(r);
    } else {
      await flush();
    }
    pending = [];
    return { kept: kept.length, removed };
  }

  return {
    get count() {
      return records.length;
    },
    get file() {
      return file;
    },
    async open() {
      await mkdir(dir!, { recursive: true, mode: 0o700 });
      let text = '';
      try {
        const s = await stat(file);
        if (s.size > HISTORY_DEFAULTS.maxBytes) {
          const f = await open(file, 'r');
          try {
            const b = Buffer.alloc(HISTORY_DEFAULTS.maxBytes);
            const { bytesRead } = await f.read(b, 0, b.length, s.size - b.length);
            text = b.toString('utf8', 0, bytesRead);
            text = text.slice(text.indexOf('\n') + 1);
            torn++;
          } finally {
            await f.close();
          }
        } else {
          text = await readFile(file, 'utf8');
        }
      } catch (e: unknown) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
      }
      const end = text.lastIndexOf('\n');
      if (end < 0) {
        if (text) torn++;
        text = '';
      } else if (end !== text.length - 1) {
        torn++;
        text = text.slice(0, end + 1);
      }
      for (const l of text.split('\n')) {
        if (!l) continue;
        let r: unknown;
        try {
          r = JSON.parse(l);
        } catch {
          corrupt++;
          continue;
        }
        if (
          !r ||
          typeof r !== 'object' ||
          typeof (r as HistorySample).runId !== 'string' ||
          typeof (r as HistorySample).at !== 'string'
        ) {
          corrupt++;
          continue;
        }
        index(r as HistorySample);
      }
      if (torn) await rewrite(records);
      lastSweep = now();
      await retain();
      return { loaded: records.length, corrupt, torn };
    },
    async record({ runs: live = [], missing = [] } = {}) {
      const at = now();
      let added = 0;
      for (const run of live) {
        if (!run || typeof run.id !== 'string') continue;
        const s = recordOf(run, at, 'present');
        const prev = last.get(run.id);
        if (!prev || HISTORY_TRIGGERS.some((k) => prev[k] !== s[k])) {
          pending.push(s);
          index(s);
          added++;
        }
      }
      for (const m of missing) {
        const id = typeof m === 'string' ? m : m?.id;
        const prev = id ? last.get(id) : undefined;
        if (prev && prev.artifact !== 'missing') {
          const s: HistorySample = { ...prev, at: iso(at), artifact: 'missing' };
          pending.push(s);
          index(s);
          added++;
        }
      }
      if (records.length > maxRecords || now() - lastSweep >= sweepEveryMs) {
        await retain();
        lastSweep = now();
      } else {
        await flush();
      }
      return added;
    },
    retain,
    summary() {
      let missing = 0;
      for (const x of runs.values()) if (x.artifact === 'missing') missing++;
      return {
        enabled: true,
        recordCount: records.length,
        runCount: runs.size,
        missingRunCount: missing,
        retained: { days, maxRecords },
      };
    },
    report({ limit = 250 } = {}) {
      const list = [...runs.values()]
        .map((x) => ({ ...x, transitions: x.transitions.slice(-20) }))
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
        .slice(0, limit);
      return {
        mode: 'local',
        contractVersion: CONTRACT_VERSION,
        generatedAt: iso(now()),
        enabled: true,
        retention: { days, maxRecords },
        recordCount: records.length,
        runCount: runs.size,
        missingRunCount: [...runs.values()].filter((x) => x.artifact === 'missing').length,
        runs: list,
      };
    },
    async close() {
      await flush();
      await unlink(`${file}.tmp`).catch(() => {});
    },
  };
}
