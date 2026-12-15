import type {
  AnomalyKind,
  AnomalySeverity,
  AttributionUncertaintyReason,
  BottleneckCategory,
  BudgetEvaluation,
  BudgetMetric,
  BudgetsSnapshot,
  BudgetStatus,
  ModelComparisonRow,
  ModelTaskType,
  QuotaInfo,
  QuotaReason,
  QuotaStatus,
  RecommendationCategory,
  RunEfficiencyRecord,
  RunState,
  RunV2,
  RuntimeCapability,
  Snapshot,
  SnapshotMode,
  StallStatus,
  TaskPriority,
  TaskRollupStatus,
  TimingCoverage,
  WallTimeSource,
} from '../../shared/types.js';

export type ViewId =
  | 'overview'
  | 'dependencies'
  | 'tasks'
  | 'sessions'
  | 'usage'
  | 'efficiency'
  | 'settings';
export type ThemeMode = 'dark' | 'light';
export type StateFilter = 'all' | 'running' | 'completed' | 'failed' | 'other';

// Pinned order: shortcuts are the 1-based index (3 -> tasks). `efficiency` mounts at shortcut 6,
// immediately before `settings` (7), without moving any existing tab.
export const VIEW_ORDER: readonly ViewId[] = [
  'overview',
  'dependencies',
  'tasks',
  'sessions',
  'usage',
  'efficiency',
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

// ---------------------------------------------------------------------------
// PCC-007 efficiency formatting helpers (additive — every export above is unchanged)
// ---------------------------------------------------------------------------

export function formatPct(ratio: number | null | undefined, digits = 0): string {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}

/** Values that are already expressed in percent units (0..100), e.g. budget utilization. */
export function formatPctPoints(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatTokensPerSec(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)} tok/s`;
}

/** Compact duration that keeps sub-minute precision: 0ms, 820ms, 24.7s, 1m 59s, 1.5h. */
export function formatMsCompact(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) {
    const mins = Math.floor(ms / 60_000);
    const secs = Math.round((ms % 60_000) / 1000);
    return `${mins}m ${secs}s`;
  }
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

/** Token-scale label: 950 -> "950", 32000 -> "32k", 66400 -> "66.4k", 1200000 -> "1.2M". */
export function formatKilo(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(n));
}

export function formatSignedCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const body = abs >= 10_000 ? `${(abs / 1000).toFixed(1)}k` : Math.round(abs).toLocaleString('en-US');
  if (Math.round(abs) === 0) return '0';
  return n < 0 ? `−${body}` : `+${body}`;
}

// ---------------------------------------------------------------------------
// PCC-005 Ollama Legacy quota formatting (read-only; every unknown renders as —)
// ---------------------------------------------------------------------------

/** Signed percentage-point delta, e.g. `+5.00 pp` / `−1.25 pp` / `0.00 pp`; unknown renders as `—`. */
export function formatSignedPctPoints(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const rounded = Number(n.toFixed(digits));
  let sign = '';
  if (rounded > 0) sign = '+';
  else if (rounded < 0) sign = '−';
  return `${sign}${Math.abs(rounded).toFixed(digits)} pp`;
}

/** Coarse relative age for a pinned ISO instant: `42s ago`, `1m 5s ago`, `2h 3m ago`; unknown renders as `—`. */
export function formatRelativeAge(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const s = Math.max(0, Math.round((nowMs - t) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s ago`;
  return `${Math.floor(m / 60)}h ${m % 60}m ago`;
}

/** Provider prefix of `provider/model[:thinking]`; runs without a slash are reported as `Unreported`. */
export function runProvider(run: { model: string | null }): string {
  const text = run.model ?? '';
  const slash = text.indexOf('/');
  return slash > 0 ? text.slice(0, slash) : 'Unreported';
}

export function quotaDeltaUnavailableText(reason: string): string {
  if (reason.startsWith('demo-synthetic')) return QUOTA_UNAVAILABLE_DEMO;
  if (reason === 'no-observed-quota-delta') return 'No observed delta yet';
  return 'Unavailable · adapter not connected';
}

export const QUOTA_NULL_PILL = 'Not connected · no quota adapter';

/** Effective card status: demo wins (never a live number), `null` means no quota adapter/reader. */
export function quotaStatusOf(quota: QuotaInfo | null | undefined, mode: SnapshotMode): QuotaStatus | null {
  if (!quota) return null;
  if (mode === 'demo' || quota.status === 'demo' || quota.source === 'demo') return 'demo';
  return quota.status;
}

export function quotaStatusPillLabel(status: QuotaStatus): string {
  switch (status) {
    case 'ok': return 'Connected · Live';
    case 'stale': return 'Stale · last good reading';
    case 'rate-limited': return 'Rate limited · retry scheduled';
    case 'unavailable': return 'Unavailable';
    case 'demo': return 'Demo quota · Synthetic';
    default: return String(status);
  }
}

export function quotaReasonLabel(reason: QuotaReason | null | undefined): string {
  switch (reason) {
    case null: case undefined: return '—';
    case 'ok': return 'OK';
    case 'demo-synthetic': return 'Synthetic demo data';
    case 'key-not-set': return 'OLLAMA_API_KEY not set';
    case 'rate-limited': return 'Ollama rate limit';
    case 'balance-request-failed': return 'Balance request failed or timed out';
    case 'balance-http-error': return 'Balance endpoint returned an HTTP error';
    case 'invalid-content-type': return 'Balance response was not JSON';
    case 'invalid-json': return 'Balance response was not valid JSON';
    case 'non-legacy-or-invalid-balance': return 'Not a Legacy balance response';
    default: return String(reason);
  }
}

export function quotaStatusPillText(quota: QuotaInfo | null, status: QuotaStatus | null): string {
  if (!quota || status === null) return QUOTA_NULL_PILL;
  if (status === 'unavailable') return `Unavailable · ${quotaReasonLabel(quota.reason)}`;
  return quotaStatusPillLabel(status);
}
export function quotaStatusDetail(quota: QuotaInfo | null, status: QuotaStatus | null): string | null {
  if (!quota || status === null) {
    return 'No quota adapter is configured for this snapshot. No quota percentages or dollar values are estimated.';
  }
  if (status === 'demo' || status === 'ok') return null;
  const http = quota.httpStatus === null ? '' : ` (HTTP ${quota.httpStatus})`;
  const hasReading = quota.sessionUsedPercent !== null;
  if (status === 'unavailable') {
    return quota.reason === 'key-not-set'
      ? 'Set OLLAMA_API_KEY in the environment of the server process to read the Ollama Legacy balance server-side. The key never reaches the browser. No quota percentages or dollar values are estimated.'
      : `Balance unavailable: ${quotaReasonLabel(quota.reason)}${http}. No quota percentages or dollar values are estimated.`;
  }
  if (status === 'stale') {
    return `Last balance request failed: ${quotaReasonLabel(quota.reason)}${http}. Showing the last good reading with its original check time; nothing is estimated.`;
  }
  return `Ollama asked for a pause (HTTP 429). ${quota.retryAt ? `Retries after ${formatDateTime(quota.retryAt)}.` : 'Retry time not provided.'} ${
    hasReading
      ? 'Showing the last good reading with its original check time; nothing is estimated.'
      : 'No reading yet; nothing is estimated.'
  }`;
}

export function quotaKpiSub(quota: QuotaInfo | null, mode: SnapshotMode): string {
  if (!quota) return 'Ollama quota: unavailable';
  const status = quotaStatusOf(quota, mode);
  if (quota.sessionUsedPercent === null) {
    let label = 'unavailable';
    if (status === 'rate-limited') label = 'rate limited';
    else if (status === 'stale') label = 'stale';
    return `Ollama quota: ${label}`;
  }
  const prefix = status === 'demo' ? 'Demo quota' : 'Ollama quota';
  // A stale or rate-limited reading is a genuine past reading, never a fresh one: name the state next to the number.
  let qualifier = '';
  if (status === 'stale') qualifier = ' (stale)';
  else if (status === 'rate-limited') qualifier = ' (rate limited)';
  return `${prefix}: ${quota.sessionUsedPercent.toFixed(1)}% session used${qualifier}`;
}

const REASON_LABELS: Readonly<Record<string, string>> = {
  'no-first-token-event-recorded': 'no first-token event recorded',
  'events-truncated': 'events truncated',
  'no-assistant-messages': 'no assistant messages recorded',
  'no-verified-output-tokens': 'no verified output tokens',
  'no-verified-inference-time': 'no verified inference time',
  'no-message-start-recorded': 'no message_start recorded',
  'no-usable-wall-time-anchors': 'no usable wall-time anchors',
  'no-indexed-events': 'no indexed events',
  'event-file-truncated': 'event file truncated',
  'invalid-oversize-or-interval-limit': 'invalid or oversize events, or interval limit reached',
  'no-observed-value': 'no observed value',
  'no-role-budget-configured': 'no role budget configured',
  'no-threshold-configured': 'no threshold configured',
  'quota-adapter-unavailable-pending-pcc-005': 'Quota adapter unavailable',
  'quota-adapter-unavailable': 'Quota adapter unavailable',
  'no-observed-quota-delta': 'No observed quota delta yet',
  'observed-quota-delta': 'Observed provider quota window delta',
  'demo-synthetic-quota-no-per-run-delta': 'Demo synthetic quota · no per-run delta',
  'excluded-workflow-aggregates-covered-by-live-children':
    'Excluded workflow aggregate(s) already covered by live children',
  'partial-children-live-used-workflow-aggregate':
    'Partial children live — workflow aggregate counted instead of the present children',
  'partial-children-live-aggregate-missing-tokens':
    'Partial children live, aggregate missing tokens — present children counted',
};

/** Human label for engine reason/dedup codes; unknown codes are surfaced verbatim (never invented). */
export function formatReason(reason: string | null | undefined): string {
  if (!reason) return 'reason not recorded';
  const known = REASON_LABELS[reason];
  if (known) return known;
  if (/[\s]/.test(reason)) return reason; // already a sentence
  return reason.replace(/[-_]+/g, ' ');
}

export const ADVISORY_ONLY_LABEL = 'Advisory only · never enforced';
export const COST_ESTIMATE_LABEL = 'Provider-reported estimate · not billing';
export const QUOTA_UNAVAILABLE_DEMO = 'Demo synthetic';
export const SUPPORTED_TODAY_LABEL = 'Supported today';
export const PROCEDURAL_FUTURE_LABEL = 'Procedural / future control plane';

export function stallStatusLabel(status: StallStatus): string {
  switch (status) {
    case 'active':
      return 'Recently active';
    case 'active-long-running':
      return 'Active long-running tool';
    case 'stale-suspect':
      return 'Stale suspect';
    case 'confirmed-stall':
      return 'Confirmed stall';
    case 'terminal':
      return 'Terminal · not assessed';
    default:
      return 'Stall status unknown';
  }
}

/** True for statuses that represent an actual stall risk (long-running tools are never stalls by themselves). */
export function stallIsAlert(status: StallStatus): boolean {
  return status === 'stale-suspect' || status === 'confirmed-stall';
}

export function stallBadgeClass(status: StallStatus): string {
  switch (status) {
    case 'active-long-running':
      return 'status-running';
    case 'stale-suspect':
      return 'status-stale';
    case 'confirmed-stall':
      return 'status-failed';
    case 'active':
      return ''; // neutral: "recently active" is a normal state, not an alert
    case 'terminal':
      return 'status-unknown';
    default:
      return 'status-unknown';
  }
}

export function anomalyKindLabel(kind: AnomalyKind): string {
  switch (kind) {
    case 'confirmed-stall':
      return 'Confirmed stall';
    case 'stale-suspect':
      return 'Stale suspect';
    case 'excessive-polling':
      return 'Excessive polling';
    case 'repeated-tool-call':
      return 'Repeated tool call';
    case 'repeated-fix-review-cycle':
      return 'Repeated fix/QA/review cycle';
    case 'budget-exceeded':
      return 'Budget exceeded';
    case 'context-high':
      return 'Context high';
    default:
      return 'High retry-wait';
  }
}

export function anomalySeverityClass(severity: AnomalySeverity): string {
  if (severity === 'critical') return 'status-failed';
  if (severity === 'warning') return 'status-stale';
  return 'status-running';
}

export function coverageLabel(coverage: TimingCoverage): string {
  switch (coverage) {
    case 'complete':
      return 'Complete';
    case 'partial':
      return 'Partial';
    case 'truncated-events':
      return 'Truncated';
    case 'no-events':
      return 'No events';
    default:
      return 'Missing timestamps';
  }
}

export function coverageDetail(coverage: TimingCoverage): string {
  switch (coverage) {
    case 'complete':
      return 'Every wall-time millisecond is attributed to inference, tool, retry-wait, compaction or idle/coordination.';
    case 'partial':
      return 'Invalid, oversize or capped events: unattributed time is reported as unknown, never as idle.';
    case 'truncated-events':
      return 'Only the trailing 64 KiB of the event file was indexed: unattributed time is unknown and TTFT/tok-per-sec are withheld.';
    case 'no-events':
      return 'No lifecycle events were indexed for this run; the whole wall time is unknown.';
    default:
      return 'No usable start/end anchors: wall time and every timing split are unavailable.';
  }
}

export function wallTimeSourceLabel(source: WallTimeSource): string {
  switch (source) {
    case 'recorded-duration':
      return 'recorded durationMs';
    case 'started-to-ended':
      return 'startedAt → endedAt';
    case 'observed-artifact-span':
      return 'startedAt → last observed artifact timestamp';
    default:
      return 'unavailable';
  }
}

export function primaryBottleneckLabel(category: BottleneckCategory): string {
  switch (category) {
    case 'inference':
      return 'Inference';
    case 'tool':
      return 'Tool execution';
    case 'retry-wait':
      return 'Retry wait';
    case 'compaction':
      return 'Compaction';
    case 'idle-or-coordination':
      return 'Idle / coordination';
    case 'unknown':
      return 'Unknown';
    default:
      return 'None';
  }
}

/** Swatch tone class matching the timing-bar segment for the same category (text label always accompanies it). */
export function bottleneckClass(category: BottleneckCategory): string {
  switch (category) {
    case 'inference':
      return 'eff-tone-inference';
    case 'tool':
      return 'eff-tone-tool';
    case 'retry-wait':
      return 'eff-tone-retry';
    case 'compaction':
      return 'eff-tone-compaction';
    case 'idle-or-coordination':
      return 'eff-tone-idle';
    case 'unknown':
      return 'eff-tone-unknown';
    default:
      return 'eff-tone-none';
  }
}

export function roleLabel(role: ModelTaskType): string {
  return role === 'unmapped' ? 'unmapped role' : role;
}

export function budgetMetricLabel(metric: BudgetMetric): string {
  switch (metric) {
    case 'tokens':
      return 'Tokens';
    case 'wallTimeMs':
      return 'Wall time';
    default:
      return 'Context peak';
  }
}

export function budgetStatusLabel(status: BudgetStatus): string {
  switch (status) {
    case 'ok':
      return 'Within budget';
    case 'warn':
      return 'Warning';
    case 'exceeded':
      return 'Exceeded';
    default:
      return 'Unavailable';
  }
}

export function budgetStatusClass(status: BudgetStatus): string {
  switch (status) {
    case 'ok':
      return 'status-completed';
    case 'warn':
      return 'status-stale';
    case 'exceeded':
      return 'status-failed';
    default:
      return 'status-unknown';
  }
}

export function budgetModeLabel(mode: BudgetsSnapshot['mode'] | null | undefined): string {
  switch (mode) {
    case 'demo-synthetic':
      return 'Demo synthetic';
    case 'cli-config':
      return 'CLI config (--budgets)';
    case 'programmatic-config':
      return 'Programmatic config';
    case 'config-error-fallback':
      return 'Config error → advisory defaults';
    case 'default-advisory':
      return 'Default advisory';
    default:
      return 'Unavailable';
  }
}

export function budgetSourceLabel(source: BudgetEvaluation['source']): string {
  switch (source) {
    case 'cli-config':
      return 'cli-config';
    case 'programmatic-config':
      return 'programmatic-config';
    default:
      return 'default-advisory';
  }
}

export function uncertaintyReasonLabel(reason: AttributionUncertaintyReason): string {
  switch (reason) {
    case 'quota-adapter-unavailable':
      return 'Quota adapter unavailable';
    case 'overlapping-sessions':
      return 'Overlapping sessions';
    case 'quota-reset-window':
      return 'Quota reset window';
    case 'small-sample-size':
      return 'Small sample (n < 3)';
    case 'mixed-or-unreported-model':
      return 'Mixed or unreported model';
    case 'demo-synthetic-quota':
      return 'Demo synthetic quota';
    case 'account-level-quota-delta':
      return 'Account-level delta · overlap-attributed';
    default:
      return reason;
  }
}

export interface QuotaDeltaText {
  text: string;
  title: string;
  unavailable: boolean;
}

/** Honesty rule: quota deltas are only shown when `available === true`; otherwise an explicit label with reason.
 *  `mode` is kept for call-site compatibility; the unavailable wording is driven by the engine reason code. */
export function quotaDeltaLabel(
  delta: ModelComparisonRow['observedQuotaDelta'] | null | undefined,
  mode: SnapshotMode,
): QuotaDeltaText {
  void mode;
  if (!delta) {
    return { text: '—', title: 'No quota delta recorded', unavailable: true };
  }
  if (!delta.available) {
    return {
      text: quotaDeltaUnavailableText(delta.reason),
      title: formatReason(delta.reason),
      unavailable: true,
    };
  }
  return {
    text: `session ${formatSignedPctPoints(delta.sessionPctDelta)} · weekly ${formatSignedPctPoints(delta.weeklyPctDelta)}`,
    title:
      'Observed provider quota window delta (percentage points) summed over balance-reading intervals in which a run of this group was active. Account-level and overlap-attributed: the interval change can include usage of no indexed run and is shared with every other group active in the same interval',
    unavailable: false,
  };
}

export function rollupStatusLabel(status: TaskRollupStatus): string {
  switch (status) {
    case 'correlated':
      return 'Correlated';
    case 'no-correlated-runs':
      return 'No correlated runs';
    case 'no-explicit-mission-evidence':
      return 'No explicit mission evidence';
    default:
      return 'Project root not configured';
  }
}

export function rollupStatusDetail(status: TaskRollupStatus): string {
  switch (status) {
    case 'correlated':
      return 'Rollup covers the live runs of explicitly correlated missions.';
    case 'no-correlated-runs':
      return 'A mission is explicitly correlated, but none of its runs are in the live set.';
    case 'no-explicit-mission-evidence':
      return 'No mission carries allowlisted structured evidence for this task; nothing is inferred from titles or paths.';
    default:
      return 'Configured via standalone --tasks-dir; mission correlation is disabled without --project-root.';
  }
}

export function recommendationCategoryLabel(category: RecommendationCategory): string {
  switch (category) {
    case 'scoped-handoff':
      return 'Scoped handoff';
    case 'fresh-session-checkpoint':
      return 'Fresh session checkpoint';
    case 'context-compaction':
      return 'Context compaction';
    case 'role-model-thinking':
      return 'Role model & thinking';
    case 'parallel-work':
      return 'Parallel work';
    case 'bounded-fix-review-cycles':
      return 'Bounded fix/review cycles';
    default:
      return 'Event-driven coordination';
  }
}

export function capabilityScopeLabel(scope: RuntimeCapability['scope']): string {
  switch (scope) {
    case 'runtime-launch':
      return 'Launch-time runtime control';
    case 'runtime-active':
      return 'Active-run runtime control';
    case 'procedural-only':
      return 'Procedural only';
    default:
      return 'Unsupported in PCC v1';
  }
}

/** Deterministic display order: alert severity first, then longest wall time, then run id. */
export function compareRunEfficiencyRecords(a: RunEfficiencyRecord, b: RunEfficiencyRecord): number {
  const rank = (r: RunEfficiencyRecord): number => {
    if (r.stall.status === 'confirmed-stall' || r.anomalies.some((x) => x.severity === 'critical')) return 0;
    if (r.budgetExceeded || r.stall.status === 'stale-suspect' || r.anomalies.length > 0) return 1;
    if (r.budgetWarn) return 2;
    return 3;
  };
  const diff = rank(a) - rank(b);
  if (diff !== 0) return diff;
  const wallDiff = (b.timing.wallTimeMs ?? -1) - (a.timing.wallTimeMs ?? -1);
  if (wallDiff !== 0) return wallDiff;
  return a.runId.localeCompare(b.runId);
}
