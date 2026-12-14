import type { RunState, RunV2, Snapshot, TaskPriority } from '../../shared/types.js';

export type ViewId = 'overview' | 'dependencies' | 'tasks' | 'sessions' | 'usage' | 'settings';
export type ThemeMode = 'dark' | 'light';
export type StateFilter = 'all' | 'running' | 'completed' | 'failed' | 'other';

export const VIEW_ORDER: readonly ViewId[] = [
  'overview',
  'dependencies',
  'tasks',
  'sessions',
  'usage',
  'settings',
] as const;

export function taskPriorityRank(priority: TaskPriority | null): number {
  switch (priority) {
    case 'P0':
      return 0;
    case 'P1':
      return 1;
    case 'P2':
      return 2;
    case 'P3':
      return 3;
    default:
      return 4;
  }
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return '<1s';
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatCompactNumber(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

export function formatInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

export function formatCost(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return '—';
  return `$${usd.toFixed(4)}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatEventClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function shortId(id: string | null | undefined, head = 8, tail = 4): string {
  if (!id) return '—';
  if (id.length <= head + tail + 3) return id;
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

export function agentInitials(agent: string): string {
  const cleaned = agent.replace(/^pcc[-_]/i, '').trim();
  const parts = cleaned.split(/[-_\s/]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return (cleaned.slice(0, 2) || 'PI').toUpperCase();
}

export interface RedactedSegment {
  text: string;
  redacted: boolean;
}

const REDACT_TOKEN_RE = /(\[(?:path|url|token|email|redacted)\])/g;

export function tokenizeRedactedText(text: string): RedactedSegment[] {
  const parts = text.split(REDACT_TOKEN_RE);
  return parts
    .filter((part) => part.length > 0)
    .map((part) => ({
      text: part,
      redacted: /^\[(?:path|url|token|email|redacted)\]$/.test(part),
    }));
}

export function collectProjects(snapshot: Snapshot | null): string[] {
  if (!snapshot) return [];
  const set = new Set<string>();
  for (const r of snapshot.runs) {
    if (r.project) set.add(r.project);
  }
  for (const s of snapshot.sessions) {
    if (s.project) set.add(s.project);
  }
  for (const m of snapshot.missions) {
    if (m.project) set.add(m.project);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function matchesStateFilter(state: RunState, filter: StateFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'running') return state === 'running';
  if (filter === 'completed') return state === 'completed';
  if (filter === 'failed') return state === 'failed';
  return state !== 'running' && state !== 'completed' && state !== 'failed';
}

export function filterRuns(
  runs: RunV2[],
  opts: {
    project: string;
    query: string;
    stateFilter: StateFilter;
    staleOnly: boolean;
  },
): RunV2[] {
  const q = opts.query.trim().toLowerCase();
  return runs.filter((run) => {
    if (opts.project !== 'all' && run.project !== opts.project) return false;
    if (!matchesStateFilter(run.state, opts.stateFilter)) return false;
    if (opts.staleOnly && !run.stale) return false;
    if (!q) return true;
    return (
      run.agent.toLowerCase().includes(q) ||
      run.id.toLowerCase().includes(q) ||
      (run.model ?? '').toLowerCase().includes(q) ||
      run.project.toLowerCase().includes(q) ||
      (run.workflowKey ?? '').toLowerCase().includes(q)
    );
  });
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function readStoredTheme(): ThemeMode {
  try {
    const raw = window.localStorage.getItem('pcc.theme');
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  return 'dark';
}

export function persistTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem('pcc.theme', theme);
  } catch {
    // Ignore storage failures.
  }
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
