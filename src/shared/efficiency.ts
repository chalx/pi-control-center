// Pure browser-safe efficiency engine (Contract v2, additive). ZERO `node:*` imports — this file
// is compiled by BOTH tsconfig.server.json and tsconfig.web.json. It turns normalized run/status/
// event telemetry into the read-only EfficiencySnapshot: interval math, anti-double-counting
// dedup, model comparison with attribution uncertainty, soft budgets, stall/repeat/poll detectors
// and capability-grounded recommendations. Never emits continuously ticking `now - startedAt` ms
// values: wall time anchors to artifact timestamps and `nowMs` is used only for discrete
// stall-status classification. Never emits raw tool args, prompts, results, paths or notice text.
import {
  ANOMALY_DEFAULTS,
  DEFAULT_SOFT_BUDGETS,
  EFFICIENCY_LIMITS,
  RUNTIME_CAPABILITIES_CATALOG,
} from './constants.js';
import type {
  AnomalyKind,
  AnomalySeverity,
  AttributionUncertaintyReason,
  BottleneckCategory,
  BudgetEvaluation,
  BudgetMetric,
  BudgetScope,
  BudgetsSnapshot,
  BudgetStatus,
  BudgetThresholdSet,
  ContextGrowthPoint,
  EfficiencyAnomaly,
  EfficiencyRecommendation,
  EfficiencySnapshot,
  EfficiencySummary,
  ExtractedEventTelemetry,
  ExtractedStatusMeta,
  MissionRecord,
  ModelComparisonRow,
  ModelTaskType,
  NormalizedBudgetsPolicy,
  QuotaDeltaSample,
  QuotaInfo,
  RecommendationCategory,
  RepeatedToolFingerprint,
  RunEfficiencyRecord,
  RunModelProfile,
  RunStallAssessment,
  RunTimingBreakdown,
  RunTokenContextProfile,
  RunV2,
  SnapshotMode,
  TaskEfficiencyRollup,
  TaskProjectsSnapshot,
  TaskRollupStatus,
  TimeInterval,
  TimingCoverage,
  WallTimeSource,
} from './types.js';

const BILLING_DISCLAIMER =
  'Provider-reported cost is an estimate only and is not a billing statement.';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;

function sortedNums(values: number[]): number[] {
  return values.filter(finite).sort((a, b) => a - b);
}
function median(values: number[]): number | null {
  const v = sortedNums(values);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
function p95(values: number[]): number | null {
  const v = sortedNums(values);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.floor(v.length * 0.95))];
}

/** Deterministic role mapping; unknown agent names map to 'unmapped' (never guessed). */
export function resolveAgentRole(agent: string): ModelTaskType {
  const a = (agent ?? '').toLowerCase();
  if (a === 'parent' || a === 'orchestrator' || a === 'pcc-orchestrator' || a === 'main') {
    return 'parent';
  }
  if (a === 'pcc-planner' || a === 'planner') return 'planner';
  if (a === 'pcc-design' || a === 'design' || a === 'designer') return 'design';
  if (
    a === 'pcc-backend' ||
    a === 'pcc-frontend' ||
    a === 'pcc-data' ||
    a === 'pcc-observability' ||
    a === 'domain' ||
    a === 'data' ||
    a === 'impl' ||
    a === 'implementation' ||
    a === 'worker'
  ) {
    return 'implementation';
  }
  if (a === 'pcc-qa' || a === 'qa') return 'qa';
  if (a === 'pcc-reviewer' || a === 'reviewer' || a === 'review') return 'reviewer';
  return 'unmapped';
}

/** Filter invalid intervals, sort by start/end, merge overlapping and adjacent intervals. */
export function mergeIntervals(intervals: readonly TimeInterval[]): TimeInterval[] {
  const valid = intervals
    .filter(([s, e]) => finite(s) && finite(e) && e >= s)
    .map(([s, e]) => [s, e] as TimeInterval)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: TimeInterval[] = [];
  for (const [s, e] of valid) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Sum of interval durations (caller should merge first when overlap must not double-count). */
export function sumIntervals(intervals: readonly TimeInterval[]): number {
  let total = 0;
  for (const [s, e] of intervals) {
    if (finite(s) && finite(e) && e >= s) total += e - s;
  }
  return total;
}

/** Sweep-line maximum concurrent interval count. */
export function maxConcurrency(intervals: readonly TimeInterval[]): number {
  const events: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    if (!finite(s) || !finite(e) || e < s) continue;
    events.push([s, 1], [e, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of events) {
    cur += d;
    if (cur > max) max = cur;
  }
  return max;
}

export function createDefaultBudgetsPolicy(
  mode?: BudgetsSnapshot['mode'],
): NormalizedBudgetsPolicy {
  return {
    mode: mode ?? 'default-advisory',
    source: 'default-advisory',
    configLoaded: false,
    defaults: {
      contextWarnTokens: DEFAULT_SOFT_BUDGETS.contextWarnTokens,
      contextHighTokens: DEFAULT_SOFT_BUDGETS.contextHighTokens,
      warnRatio: DEFAULT_SOFT_BUDGETS.warnRatio,
      roles: DEFAULT_SOFT_BUDGETS.roles,
    },
    roles: Object.create(null),
    projects: Object.create(null),
    tasks: Object.create(null),
    issues: [],
  };
}

const isWorkflowAggregate = (
  run: RunV2,
  statusMeta?: ReadonlyMap<string, ExtractedStatusMeta>,
): boolean => run.children.length > 0 || statusMeta?.get(run.id)?.mode === 'workflow';

/**
 * Anti-double-counting dedup for workflow aggregates vs live children. Returns the counted leaf
 * run ids, the excluded aggregate run ids and a human-readable dedup note.
 */
export function deduplicateRuns(
  runs: readonly RunV2[],
  statusMetaByRunId?: ReadonlyMap<string, ExtractedStatusMeta>,
): { countedRunIds: string[]; excludedAggregateRunIds: string[]; dedupNote: string | null } {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const counted = new Set(runs.map((r) => r.id));
  const excluded: string[] = [];
  const notes: string[] = [];

  for (const r of runs) {
    if (!isWorkflowAggregate(r, statusMetaByRunId) || r.children.length === 0) continue;
    const childIds = r.children.map((c) => c.runId).filter((id) => byId.has(id));
    if (childIds.length === 0) continue; // zero live children -> keep aggregate
    if (childIds.length === r.children.length) {
      // all children live -> exclude the aggregate
      counted.delete(r.id);
      excluded.push(r.id);
      notes.push('excluded-workflow-aggregates-covered-by-live-children');
    } else if (r.tokens === null) {
      // partial children live, aggregate missing tokens -> keep children, drop aggregate
      counted.delete(r.id);
      excluded.push(r.id);
      notes.push('partial-children-live-aggregate-missing-tokens');
    } else {
      // partial children live, aggregate has tokens -> keep aggregate, drop present children
      for (const id of childIds) counted.delete(id);
      notes.push('partial-children-live-used-workflow-aggregate');
    }
  }

  return {
    countedRunIds: runs.map((r) => r.id).filter((id) => counted.has(id)),
    excludedAggregateRunIds: excluded,
    dedupNote: [...new Set(notes)].join('; ') || null,
  };
}

interface WallTimeResult {
  ms: number | null;
  source: WallTimeSource;
}

function latestActivityIso(
  run: RunV2,
  meta?: ExtractedStatusMeta,
  telemetry?: ExtractedEventTelemetry,
): string | null {
  const candidates = [
    meta?.lastActivityAt,
    meta?.progressUpdatedAt,
    telemetry?.lastToolUpdateAt,
    telemetry?.lastEventAt,
    run.updatedAt,
  ];
  let bestMs = -Infinity;
  let bestIso: string | null = null;
  for (const c of candidates) {
    if (!c) continue;
    const ms = Date.parse(c);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = new Date(ms).toISOString();
    }
  }
  return bestIso;
}

function computeWallTime(
  run: RunV2,
  meta?: ExtractedStatusMeta,
  telemetry?: ExtractedEventTelemetry,
): WallTimeResult {
  if (finite(run.durationMs)) {
    return { ms: Math.max(0, run.durationMs), source: 'recorded-duration' };
  }
  const start = Date.parse(run.startedAt ?? '');
  const end = Date.parse(run.endedAt ?? '');
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
    return { ms: end - start, source: 'started-to-ended' };
  }
  if (Number.isFinite(start)) {
    const last = Date.parse(latestActivityIso(run, meta, telemetry) ?? '');
    if (Number.isFinite(last) && last >= start) {
      return { ms: last - start, source: 'observed-artifact-span' };
    }
  }
  return { ms: null, source: 'unavailable' };
}

const TERMINAL_STATES = new Set<string>(['completed', 'failed', 'stopped']);

function computeCoverage(
  run: RunV2,
  wallTimeMs: number | null,
  unaccountedMs: number | null,
  telemetry: ExtractedEventTelemetry | undefined,
): { coverage: TimingCoverage; reason: string | null; unknownMs: number | null; idleMs: number | null } {
  if (wallTimeMs === null) {
    return { coverage: 'missing-timestamps', reason: 'no-usable-wall-time-anchors', unknownMs: null, idleMs: null };
  }
  if (run.eventsIndexed === 0) {
    return { coverage: 'no-events', reason: 'no-indexed-events', unknownMs: wallTimeMs, idleMs: null };
  }
  if (run.eventsTruncated) {
    return { coverage: 'truncated-events', reason: 'event-file-truncated', unknownMs: unaccountedMs, idleMs: null };
  }
  if (
    run.invalidEvents > 0 ||
    run.oversizeEvents > 0 ||
    (telemetry?.intervalLimitReached ?? false)
  ) {
    return { coverage: 'partial', reason: 'invalid-oversize-or-interval-limit', unknownMs: unaccountedMs, idleMs: null };
  }
  return { coverage: 'complete', reason: null, unknownMs: 0, idleMs: unaccountedMs };
}

function primaryBottleneck(
  timing: {
    activeInferenceMs: number | null;
    activeToolWallMs: number | null;
    retryWaitMs: number | null;
    compactionMs: number | null;
    idleOrCoordinationMs: number | null;
    unknownMs: number | null;
  },
  wallTimeMs: number | null,
): BottleneckCategory {
  if (wallTimeMs === null || wallTimeMs <= 0) return 'none';
  const parts: Array<[BottleneckCategory, number]> = [
    ['inference', timing.activeInferenceMs ?? 0],
    ['tool', timing.activeToolWallMs ?? 0],
    ['retry-wait', timing.retryWaitMs ?? 0],
    ['compaction', timing.compactionMs ?? 0],
    ['idle-or-coordination', timing.idleOrCoordinationMs ?? 0],
    ['unknown', timing.unknownMs ?? 0],
  ];
  let best: BottleneckCategory = 'none';
  let bestVal = 0;
  for (const [cat, val] of parts) {
    if (val > bestVal) {
      bestVal = val;
      best = cat;
    }
  }
  return bestVal > 0 ? best : 'none';
}

function clipToRun(
  intervals: TimeInterval[],
  runStartMs: number | null,
  runEndMs: number | null,
): TimeInterval[] {
  if (!Number.isFinite(runStartMs) || !Number.isFinite(runEndMs)) return intervals;
  const s = runStartMs as number;
  const e = runEndMs as number;
  const out: TimeInterval[] = [];
  for (const [a, b] of intervals) {
    const lo = Math.max(a, s);
    const hi = Math.min(b, e);
    if (hi >= lo) out.push([lo, hi]);
  }
  return out;
}

// A launch model carries the thinking level pi-subagents appends (`provider/model:thinking`), while
// the resolved pair recorded on the child's reply never does. Only a known thinking level is
// stripped, so registry ids that contain a colon (for example `deepseek-v4-pro:cloud`) stay intact.
const THINKING_SUFFIX_RE = /:(off|minimal|low|medium|high|xhigh|max)$/;

export function comparableModelId(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().toLowerCase().replace(THINKING_SUFFIX_RE, '');
}

// True only when the base provider/model differs. A different thinking level on the same model is
// reported separately as `thinkingDiverged` and never counted as a model change.
function modelChangedValue(
  configured: string | null,
  observedFull: string | null,
): boolean | null {
  const a = comparableModelId(configured);
  const b = comparableModelId(observedFull);
  if (a === null || b === null) return null;
  return a !== b;
}

function computeThinking(
  meta: ExtractedStatusMeta | undefined,
  telemetry: ExtractedEventTelemetry | undefined,
  run: RunV2,
): { thinkingDiverged: boolean | null; thinkingCaveat: string | null } {
  const configured = meta?.configuredThinking ?? run.thinking ?? null;
  const observed = telemetry?.observedThinkingLevel ?? null;
  let diverged: boolean | null = null;
  if (configured && observed) {
    diverged = configured.trim().toLowerCase() !== observed.trim().toLowerCase();
  }
  let caveat: string | null = null;
  if (configured && configured.trim().toLowerCase() === 'off') {
    caveat = "thinking configured 'off' — reasoning-token metrics are not applicable";
  } else if (diverged) {
    caveat = 'observed thinking level differs from configured thinking level';
  }
  return { thinkingDiverged: diverged, thinkingCaveat: caveat };
}

interface PerRunContext {
  record: RunEfficiencyRecord;
  wallInterval: TimeInterval | null;
  taskId: string | null;
  cycleDepth: number;
}

export interface EfficiencyAnalysisInput {
  mode: SnapshotMode;
  runs: readonly RunV2[];
  missions?: readonly MissionRecord[];
  taskProjects?: TaskProjectsSnapshot;
  quota?: QuotaInfo | null;
  statusMetaByRunId?: ReadonlyMap<string, ExtractedStatusMeta>;
  eventTelemetryByRunId?: ReadonlyMap<string, ExtractedEventTelemetry>;
  budgetsPolicy?: NormalizedBudgetsPolicy;
  quotaSamples?: readonly QuotaDeltaSample[];
  nowMs: number;
}

function resolveThresholdSet(
  metric: BudgetMetric,
  role: ModelTaskType,
  project: string,
  taskId: string | null,
  policy: NormalizedBudgetsPolicy,
): { scope: BudgetScope; warn: number | null; soft: number | null; source: BudgetEvaluation['source'] } {
  const has = (set: BudgetThresholdSet | undefined): boolean => {
    if (!set) return false;
    if (metric === 'tokens') return finite(set.tokensSoft) || finite(set.tokensWarn);
    if (metric === 'wallTimeMs') return finite(set.wallTimeSoftMs) || finite(set.wallTimeWarnMs);
    return finite(set.contextHighTokens) || finite(set.contextWarnTokens);
  };
  const pick = (set: BudgetThresholdSet): { warn: number | null; soft: number | null } => {
    const warnRatio = policy.defaults.warnRatio;
    if (metric === 'tokens') {
      const soft = finite(set.tokensSoft) ? set.tokensSoft! : null;
      const explicitWarn = finite(set.tokensWarn) ? set.tokensWarn! : null;
      const warn = explicitWarn ?? (soft !== null ? Math.round(soft * warnRatio) : null);
      return { warn, soft };
    }
    if (metric === 'wallTimeMs') {
      const soft = finite(set.wallTimeSoftMs) ? set.wallTimeSoftMs! : null;
      const explicitWarn = finite(set.wallTimeWarnMs) ? set.wallTimeWarnMs! : null;
      const warn = explicitWarn ?? (soft !== null ? Math.round(soft * warnRatio) : null);
      return { warn, soft };
    }
    const soft = finite(set.contextHighTokens) ? set.contextHighTokens! : null;
    const explicitWarn = finite(set.contextWarnTokens) ? set.contextWarnTokens! : null;
    let warn = explicitWarn;
    if (warn === null && soft !== null) {
      warn =
        policy.defaults.contextWarnTokens <= soft
          ? policy.defaults.contextWarnTokens
          : Math.round(soft * warnRatio);
    }
    return { warn, soft };
  };

  if (taskId) {
    const set = policy.tasks[taskId];
    if (has(set)) return { scope: 'task', ...pick(set!), source: policy.source };
  }
  const roleSet = role === 'unmapped' ? undefined : policy.roles[role];
  if (has(roleSet)) return { scope: 'role', ...pick(roleSet!), source: policy.source };
  const projSet = policy.projects[project];
  if (has(projSet)) return { scope: 'project', ...pick(projSet!), source: policy.source };

  // default advisory
  if (metric === 'contextPeakTokens') {
    return {
      scope: 'default',
      warn: policy.defaults.contextWarnTokens,
      soft: policy.defaults.contextHighTokens,
      source: 'default-advisory',
    };
  }
  if (role === 'unmapped') {
    return { scope: 'default', warn: null, soft: null, source: 'default-advisory' };
  }
  const roleDefaults = policy.defaults.roles[role];
  if (!roleDefaults) {
    return { scope: 'default', warn: null, soft: null, source: 'default-advisory' };
  }
  const warnRatio = policy.defaults.warnRatio;
  if (metric === 'tokens') {
    return {
      scope: 'default',
      warn: Math.round(roleDefaults.tokensSoft * warnRatio),
      soft: roleDefaults.tokensSoft,
      source: 'default-advisory',
    };
  }
  return {
    scope: 'default',
    warn: Math.round(roleDefaults.wallTimeSoftMs * warnRatio),
    soft: roleDefaults.wallTimeSoftMs,
    source: 'default-advisory',
  };
}

function evaluateBudget(
  metric: BudgetMetric,
  observed: number | null,
  role: ModelTaskType,
  project: string,
  taskId: string | null,
  policy: NormalizedBudgetsPolicy,
): BudgetEvaluation {
  const { scope, warn, soft, source } = resolveThresholdSet(metric, role, project, taskId, policy);
  let status: BudgetStatus;
  let reason: string;
  if (observed === null || soft === null) {
    status = 'unavailable';
    if (observed === null) {
      reason = 'no-observed-value';
    } else if (role === 'unmapped' && metric !== 'contextPeakTokens') {
      reason = 'no-role-budget-configured';
    } else {
      reason = 'no-threshold-configured';
    }
  } else if (observed > soft) {
    status = 'exceeded';
    reason = 'observed exceeds soft threshold';
  } else if (warn !== null && observed >= warn) {
    status = 'warn';
    reason = 'observed at or above warn threshold';
  } else {
    status = 'ok';
    reason = 'within soft budget';
  }
  const remaining = observed !== null && soft !== null ? soft - observed : null;
  const utilizationPct =
    observed !== null && soft !== null && soft > 0 ? round1((observed / soft) * 100) : null;
  return {
    metric,
    observed,
    warnThreshold: warn,
    softThreshold: soft,
    remaining,
    utilizationPct,
    status,
    scope,
    source,
    enforced: false,
    reason,
  };
}

function assessStall(
  run: RunV2,
  meta: ExtractedStatusMeta | undefined,
  telemetry: ExtractedEventTelemetry | undefined,
  nowMs: number,
): RunStallAssessment {
  const activityState = meta?.activityState ?? telemetry?.lastControlActivityState ?? null;
  const currentTool = meta?.currentTool ?? null;
  const currentToolStartedAt = meta?.currentToolStartedAt ?? null;
  const lastActivityAt = latestActivityIso(run, meta, telemetry);
  const toolUpdateCount = telemetry?.toolUpdateCount ?? 0;

  const terminal = TERMINAL_STATES.has(run.state);
  if (terminal) {
    return {
      status: 'terminal',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: 0,
      reason: 'run reached a terminal state',
    };
  }
  if (!lastActivityAt) {
    return {
      status: 'unknown',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: 0,
      reason: 'no last-activity timestamp recorded',
    };
  }
  const lastMs = Date.parse(lastActivityAt);
  if (!Number.isFinite(lastMs)) {
    return {
      status: 'unknown',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: 0,
      reason: 'unparseable last-activity timestamp',
    };
  }
  // `nowMs` used only for discrete threshold classification, never emitted as a ticking value.
  const quietMs = Math.max(0, nowMs - lastMs);
  const activeLongRunning = activityState === 'active_long_running' && toolUpdateCount > 0;
  if (activeLongRunning) {
    if (meta?.deadlineAt && nowMs > Date.parse(meta.deadlineAt)) {
      return {
        status: 'confirmed-stall',
        activityState,
        currentTool,
        currentToolStartedAt,
        lastActivityAt,
        toolUpdateCount,
        thresholdMs: ANOMALY_DEFAULTS.longRunningMaxQuietMs,
        reason: 'active-long-running tool passed its configured deadline',
      };
    }
    if (quietMs > ANOMALY_DEFAULTS.longRunningMaxQuietMs) {
      return {
        status: 'confirmed-stall',
        activityState,
        currentTool,
        currentToolStartedAt,
        lastActivityAt,
        toolUpdateCount,
        thresholdMs: ANOMALY_DEFAULTS.longRunningMaxQuietMs,
        reason: 'active-long-running tool went quiet beyond 15m',
      };
    }
    return {
      status: 'active-long-running',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: ANOMALY_DEFAULTS.longRunningMaxQuietMs,
      reason: 'legitimate long-running tool with heartbeat updates',
    };
  }
  if (activityState === 'needs_attention' && quietMs >= ANOMALY_DEFAULTS.staleSuspectMs) {
    return {
      status: 'confirmed-stall',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: ANOMALY_DEFAULTS.confirmedStallMs,
      reason: 'needs_attention with no recent activity',
    };
  }
  if (quietMs >= ANOMALY_DEFAULTS.confirmedStallMs) {
    return {
      status: 'confirmed-stall',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: ANOMALY_DEFAULTS.confirmedStallMs,
      reason: 'no activity beyond confirmed-stall threshold',
    };
  }
  if (quietMs >= ANOMALY_DEFAULTS.staleSuspectMs) {
    return {
      status: 'stale-suspect',
      activityState,
      currentTool,
      currentToolStartedAt,
      lastActivityAt,
      toolUpdateCount,
      thresholdMs: ANOMALY_DEFAULTS.staleSuspectMs,
      reason: 'no activity beyond stale-suspect threshold',
    };
  }
  return {
    status: 'active',
    activityState,
    currentTool,
    currentToolStartedAt,
    lastActivityAt,
    toolUpdateCount,
    thresholdMs: ANOMALY_DEFAULTS.staleSuspectMs,
    reason: 'recently active',
  };
}

function makeAnomaly(
  seq: number,
  kind: AnomalyKind,
  severity: AnomalySeverity,
  runId: string | null,
  taskId: string | null,
  title: string,
  detail: string,
  evidence: Record<string, string | number | boolean | null>,
): EfficiencyAnomaly {
  return { id: `eff-anomaly-${seq}`, kind, severity, runId, taskId, title, detail, evidence };
}

const RECOMMENDATION_TITLES: Record<RecommendationCategory, string> = {
  'scoped-handoff': 'Scope a focused child handoff',
  'fresh-session-checkpoint': 'Checkpoint into a fresh or forked session',
  'context-compaction': 'Compact context before it crosses the high target',
  'role-model-thinking': 'Align role model and thinking level',
  'parallel-work': 'Parallelize independent work',
  'bounded-fix-review-cycles': 'Bound fix/QA/review cycles',
  'event-driven-coordination': 'Replace polling with event-driven coordination',
};

const RECOMMENDATION_ACTIONS: Record<RecommendationCategory, string> = {
  'scoped-handoff': 'Split remaining work into a scoped child run with an explicit deliverable.',
  'fresh-session-checkpoint': 'Checkpoint progress and resume in a fresh or pruned fork.',
  'context-compaction': 'Run /compact or hand off to a pruned fork before the 64k high target.',
  'role-model-thinking': 'Launch the role with its advised model/thinking level (override at launch only).',
  'parallel-work': 'Fan independent lanes out across parallel workflow children.',
  'bounded-fix-review-cycles': 'Escalate to the owner after two fix/QA/review cycles instead of looping.',
  'event-driven-coordination': 'Await async completion notices instead of polling status.',
};

const RECOMMENDATION_CAPABILITIES: Record<RecommendationCategory, string[]> = {
  'scoped-handoff': ['parallel-workflow-and-worktree', 'context-fresh-or-fork'],
  'fresh-session-checkpoint': ['context-fresh-or-fork', 'checkpointBeforeDeadlineMs'],
  'context-compaction': ['session-compaction'],
  'role-model-thinking': ['model-override-on-launch', 'mid-run-model-switch'],
  'parallel-work': ['parallel-workflow-and-worktree'],
  'bounded-fix-review-cycles': ['automatic-fix-review-cycle-cap'],
  'event-driven-coordination': ['event-driven-async-completion'],
};

const RECOMMENDATION_LIMITATIONS: Partial<Record<RecommendationCategory, string>> = {
  'role-model-thinking':
    'Cannot switch model/thinking on an active or resumed child (resume locks stored agent/model/tools).',
  'bounded-fix-review-cycles':
    'Pi auto_retry covers transient API errors only; the <=2 cycle cap is procedural today.',
};

const RECOMMENDATION_SUPPORTED: Record<RecommendationCategory, boolean> = {
  'scoped-handoff': true,
  'fresh-session-checkpoint': true,
  'context-compaction': true,
  'role-model-thinking': true,
  'parallel-work': true,
  'bounded-fix-review-cycles': false,
  'event-driven-coordination': true,
};

// Advisory priority per category (identical to the former nested ternary).
function recommendationPriority(category: RecommendationCategory): EfficiencyRecommendation['priority'] {
  if (category === 'bounded-fix-review-cycles' || category === 'context-compaction') return 'high';
  if (category === 'role-model-thinking') return 'medium';
  return 'low';
}

const RECOMMENDATION_ORDER: RecommendationCategory[] = [
  'bounded-fix-review-cycles',
  'context-compaction',
  'role-model-thinking',
  'event-driven-coordination',
  'scoped-handoff',
  'fresh-session-checkpoint',
  'parallel-work',
];

export function analyzeEfficiencySnapshot(input: EfficiencyAnalysisInput): EfficiencySnapshot {
  const {
    mode,
    runs,
    missions: _missions = [],
    taskProjects,
    quota = null,
    statusMetaByRunId,
    eventTelemetryByRunId,
    budgetsPolicy,
    quotaSamples = [],
    nowMs,
  } = input;

  const policy: NormalizedBudgetsPolicy = budgetsPolicy ?? createDefaultBudgetsPolicy();

  // ---- task -> run correlation helpers ----
  const taskByMission = new Map<string, { taskId: string; taskStatus: string; taskPriority: string | null }>();
  if (taskProjects) {
    for (const proj of taskProjects.projects) {
      for (const t of proj.tasks) {
        for (const cm of t.correlatedMissions) taskByMission.set(cm.missionId, {
          taskId: t.id,
          taskStatus: t.status,
          taskPriority: t.priority,
        });
      }
    }
  }
  const runTaskId = (run: RunV2): string | null =>
    (run.missionId && taskByMission.get(run.missionId)?.taskId) || null;

  // ---- revival chains for repeated fix/QA/review cycle detection ----
  const revivalParent = new Map<string, string>();
  for (const r of runs) {
    const meta = statusMetaByRunId?.get(r.id);
    if (meta?.revivedFrom) revivalParent.set(r.id, meta.revivedFrom);
  }
  const chainLenCache = new Map<string, number>();
  const chainLen = (id: string, seen: Set<string> = new Set()): number => {
    const cached = chainLenCache.get(id);
    if (cached !== undefined) return cached;
    if (seen.has(id)) return 1;
    seen.add(id);
    const parent = revivalParent.get(id);
    const len = parent ? 1 + chainLen(parent, seen) : 1;
    chainLenCache.set(id, len);
    return len;
  };
  // same-scope (mission > session+project) qa/reviewer run counts, for cycle detection without revivedFrom.
  // Runs lacking both missionId and sessionId are never grouped across unrelated history by bare project|agent.
  const reviewCountByScope = new Map<string, number>();
  const scopeKey = (run: RunV2): string | null =>
    run.missionId ?? (run.sessionId ? `${run.sessionId}|${run.project}` : null);
  for (const r of runs) {
    const role = resolveAgentRole(r.agent);
    if (role === 'qa' || role === 'reviewer') {
      const k = scopeKey(r);
      if (k) reviewCountByScope.set(k, (reviewCountByScope.get(k) ?? 0) + 1);
    }
  }

  // ---- build per-run records ----
  let anomalySeq = 0;
  const perRun = new Map<string, PerRunContext>();

  for (const run of runs) {
    const meta = statusMetaByRunId?.get(run.id);
    const telemetry = eventTelemetryByRunId?.get(run.id);
    const role = resolveAgentRole(run.agent);
    const taskId = runTaskId(run);

    // ----- timing -----
    const wall = computeWallTime(run, meta, telemetry);
    const wallTimeMs = wall.ms;
    const inProgress = !TERMINAL_STATES.has(run.state);
    const startMs = Date.parse(run.startedAt ?? '');
    const runStartMs = Number.isFinite(startMs) ? startMs : null;
    const runEndMs =
      wallTimeMs !== null && runStartMs !== null ? runStartMs + wallTimeMs : null;

    const inferenceIntervals = clipToRun(telemetry?.inferenceIntervals ?? [], runStartMs, runEndMs);
    const toolIntervals = clipToRun(telemetry?.toolIntervals ?? [], runStartMs, runEndMs);
    const retryIntervals = clipToRun(telemetry?.retryWaitIntervals ?? [], runStartMs, runEndMs);
    const compactionIntervals = clipToRun(telemetry?.compactionIntervals ?? [], runStartMs, runEndMs);

    const hasEvents = run.eventsIndexed > 0;
    const activeInferenceMs = hasEvents ? sumIntervals(mergeIntervals(inferenceIntervals)) : null;
    const activeToolWallMs = hasEvents ? sumIntervals(mergeIntervals(toolIntervals)) : null;
    const toolExecutionSumMs = hasEvents ? (telemetry?.toolExecutionSumMs ?? 0) : null;
    const maxParallelTools = hasEvents ? maxConcurrency(toolIntervals) : 0;
    const retryWaitMs = hasEvents && retryIntervals.length ? sumIntervals(mergeIntervals(retryIntervals)) : null;
    const compactionMs =
      hasEvents && (telemetry?.compactionCount ?? 0) > 0
        ? sumIntervals(mergeIntervals(compactionIntervals))
        : null;

    const allIntervals = mergeIntervals([
      ...inferenceIntervals,
      ...toolIntervals,
      ...retryIntervals,
      ...compactionIntervals,
    ]);
    const accountedMs = hasEvents ? sumIntervals(allIntervals) : null;
    const unaccountedMs =
      wallTimeMs !== null && accountedMs !== null ? Math.max(0, wallTimeMs - accountedMs) : null;

    const { coverage, reason: coverageReason, unknownMs, idleMs } = computeCoverage(
      run,
      wallTimeMs,
      unaccountedMs,
      telemetry,
    );
    const idleOrCoordinationMs = idleMs;

    // TTFT honesty
    let ttftMs: number | null = null;
    let ttftReason: string | null = null;
    if (run.eventsTruncated) {
      ttftReason = 'events-truncated';
    } else if (telemetry?.ttftSamplesMs.length) {
      ttftMs = round1(median(telemetry.ttftSamplesMs) ?? 0);
    } else if ((telemetry?.verifiedAssistantTurns ?? 0) === 0) {
      ttftReason = 'no-assistant-messages';
    } else {
      ttftReason = 'no-first-token-event-recorded';
    }

    const streamLatencies = telemetry?.streamStartLatenciesMs ?? [];
    const streamStartLatencyMs = {
      median: streamLatencies.length ? round1(median(streamLatencies) ?? 0) : null,
      p95: streamLatencies.length ? round1(p95(streamLatencies) ?? 0) : null,
      sampleCount: streamLatencies.length,
      reason: streamLatencies.length ? null : 'no-message-start-recorded',
    };

    // output tok/s only on verified non-truncated assistant turns
    const verifiedOut = telemetry?.verifiedAssistantOutputTokens ?? 0;
    const verifiedInference = telemetry?.verifiedAssistantInferenceMs ?? 0;
    let outputTokensPerSec: number | null = null;
    let outputTokensPerSecReason: string | null = null;
    if (run.eventsTruncated) {
      outputTokensPerSecReason = 'events-truncated';
    } else if ((telemetry?.verifiedAssistantTurns ?? 0) === 0) {
      outputTokensPerSecReason = 'no-assistant-messages';
    } else if (verifiedOut <= 0) {
      outputTokensPerSecReason = 'no-verified-output-tokens';
    } else if (verifiedInference <= 0) {
      outputTokensPerSecReason = 'no-verified-inference-time';
    } else {
      outputTokensPerSec = round1(verifiedOut / (verifiedInference / 1000));
    }

    const shareOf = (part: number | null): number | null =>
      wallTimeMs && part !== null ? round1((part / wallTimeMs) * 100) : null;
    const shares = {
      inferencePct: shareOf(activeInferenceMs),
      toolPct: shareOf(activeToolWallMs),
      retryWaitPct: shareOf(retryWaitMs),
      compactionPct: shareOf(compactionMs),
      idleOrCoordinationPct: shareOf(idleOrCoordinationMs),
      unknownPct: shareOf(unknownMs),
    };

    const timing: RunTimingBreakdown = {
      wallTimeMs,
      wallTimeSource: wall.source,
      inProgress,
      activeInferenceMs,
      activeToolWallMs,
      toolExecutionSumMs,
      maxParallelTools,
      retryWaitMs,
      compactionMs,
      accountedMs,
      idleOrCoordinationMs,
      unknownMs,
      coverage,
      coverageReason,
      primaryBottleneck: primaryBottleneck(
        { activeInferenceMs, activeToolWallMs, retryWaitMs, compactionMs, idleOrCoordinationMs, unknownMs },
        wallTimeMs,
      ),
      shares,
      ttftMs,
      ttftReason,
      streamStartLatencyMs,
      outputTokensPerSec,
      outputTokensPerSecReason,
      verifiedAssistantTurns: telemetry?.verifiedAssistantTurns ?? 0,
      verifiedToolCalls: telemetry?.verifiedToolCalls ?? 0,
      longestToolCall: telemetry?.longestToolCall ?? null,
    };

    // ----- model profile -----
    const configuredSource: RunModelProfile['configured']['source'] =
      meta && (meta.requestedModel || meta.launchModel || meta.configuredThinking || meta.thinkingCeiling || meta.contextMode || meta.timeoutMs || meta.deadlineAt)
        ? 'status-step'
        : 'inherited-or-unreported';
    // Resolve (provider, model) as a coherent pair from telemetry first, then status.json resolvedModel
    // — never mix provider from one source with modelId from another, and never fall back to requestedModel.
    let observedProvider: string | null = null;
    let observedModelId: string | null = null;
    if (telemetry?.observedProvider && telemetry?.observedModelId) {
      observedProvider = telemetry.observedProvider;
      observedModelId = telemetry.observedModelId;
    } else if (meta?.resolvedProvider && meta?.resolvedModelId) {
      observedProvider = meta.resolvedProvider;
      observedModelId = meta.resolvedModelId;
    }
    const observedFull =
      observedProvider && observedModelId
        ? `${observedProvider}/${observedModelId}`
        : null;
    const configuredModel = meta?.launchModel ?? meta?.requestedModel ?? run.model ?? null;
    const { thinkingDiverged, thinkingCaveat } = computeThinking(meta, telemetry, run);
    const modelProfile: RunModelProfile = {
      configured: {
        requestedModel: meta?.requestedModel ?? null,
        launchModel: meta?.launchModel ?? null,
        thinking: meta?.configuredThinking ?? run.thinking ?? null,
        thinkingCeiling: meta?.thinkingCeiling ?? null,
        contextMode: meta?.contextMode ?? null,
        timeoutMs: meta?.timeoutMs ?? null,
        deadlineAt: meta?.deadlineAt ?? null,
        source: configuredSource,
      },
      observed: {
        provider: observedProvider,
        model: observedModelId,
        fullModel: observedFull,
        thinkingLevel: telemetry?.observedThinkingLevel ?? null,
        modelChanged: modelChangedValue(configuredModel, observedFull),
        thinkingDiverged,
        thinkingCaveat,
      },
    };

    // ----- tokens/context -----
    const contextSeries: ContextGrowthPoint[] = telemetry?.contextGrowthSeries ?? [];
    const contextWindow = run.tokenBreakdown?.window ?? null;
    const windowFromSeries = contextSeries.length
      ? contextSeries[contextSeries.length - 1].windowTokens
      : null;
    const seriesPeak = contextSeries.length
      ? contextSeries.reduce((m, p) => Math.max(m, p.windowTokens), 0)
      : null;
    const contextWindowValue = contextWindow ?? windowFromSeries ?? null;
    const contextWindowPeak =
      run.tokenBreakdown?.windowPeak ?? seriesPeak ?? contextWindowValue;
    const contextLimit = meta?.contextLimit ?? null;
    const cacheRead = telemetry?.cacheReadTokens ?? null;
    const inputTokens = run.tokenBreakdown?.input ?? null;
    // Withhold cacheHitRate under truncated events (avoid dividing tail cacheRead by full-run input).
    const cacheHitRate =
      !run.eventsTruncated && cacheRead !== null && inputTokens !== null && cacheRead + inputTokens > 0
        ? round2(cacheRead / (cacheRead + inputTokens))
        : null;

    const statusCost = run.cost?.costUsd ?? null;
    const eventCost = telemetry?.eventCost ?? null;
    let reportedCostSource: RunTokenContextProfile['reportedCost']['source'] = 'unavailable';
    if (statusCost === null) {
      if (eventCost && eventCost.totalUsd !== null) reportedCostSource = 'events-message-usage';
    } else {
      reportedCostSource = 'status-totalCost';
    }
    const tokensContext: RunTokenContextProfile = {
      totalTokens: run.tokens ?? null,
      inputTokens,
      outputTokens: run.tokenBreakdown?.output ?? null,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: telemetry?.cacheWriteTokens ?? null,
      reasoningTokens: telemetry?.reasoningTokens ?? null,
      cacheHitRate,
      contextWindow: contextWindowValue,
      contextWindowPeak,
      contextLimit,
      contextUtilizationPct:
        contextWindowValue !== null && contextLimit !== null && contextLimit > 0
          ? round1((contextWindowValue / contextLimit) * 100)
          : null,
      contextGrowthSeries: contextSeries,
      contextGrowthTruncated: telemetry?.contextGrowthTruncated ?? false,
      reportedCost: {
        totalUsd: statusCost ?? eventCost?.totalUsd ?? null,
        inputUsd: eventCost?.inputUsd ?? null,
        outputUsd: eventCost?.outputUsd ?? null,
        cacheReadUsd: eventCost?.cacheReadUsd ?? null,
        cacheWriteUsd: eventCost?.cacheWriteUsd ?? null,
        source: reportedCostSource,
        classification: 'provider-reported-estimate',
        billingDisclaimer: BILLING_DISCLAIMER,
      },
    };

    // ----- budgets -----
    const budgets: BudgetEvaluation[] = [
      evaluateBudget('tokens', run.tokens ?? null, role, run.project, taskId, policy),
      evaluateBudget('wallTimeMs', wallTimeMs, role, run.project, taskId, policy),
      evaluateBudget('contextPeakTokens', contextWindowPeak, role, run.project, taskId, policy),
    ];
    const budgetExceeded = budgets.some((b) => b.status === 'exceeded');
    const budgetWarn = budgets.some((b) => b.status === 'warn');

    // ----- stall -----
    const stall = assessStall(run, meta, telemetry, nowMs);

    // ----- repeated tools -----
    const repeatedTools: RepeatedToolFingerprint[] = (
      telemetry?.repeatedTools ?? []
    ).slice(0, EFFICIENCY_LIMITS.maxRepeatedToolsPerRun);
    const pollCallCount = telemetry?.pollCallCount ?? 0;

    // ----- anomalies -----
    const anomalies: EfficiencyAnomaly[] = [];
    if (stall.status === 'confirmed-stall') {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'confirmed-stall', 'critical', run.id, taskId, 'Confirmed stall', stall.reason, {
          lastActivityAt: stall.lastActivityAt,
          currentTool: stall.currentTool,
        }),
      );
    } else if (stall.status === 'stale-suspect') {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'stale-suspect', 'warning', run.id, taskId, 'Stale suspect', stall.reason, {
          lastActivityAt: stall.lastActivityAt,
          currentTool: stall.currentTool,
        }),
      );
    }
    if (pollCallCount >= ANOMALY_DEFAULTS.excessivePollingCount) {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'excessive-polling', 'warning', run.id, taskId, 'Excessive polling', `observed ${pollCallCount} polling tool calls`, {
          pollCallCount,
        }),
      );
    }
    for (const fp of repeatedTools) {
      if (fp.errorCount >= ANOMALY_DEFAULTS.repeatedToolThreshold) {
        anomalies.push(
          makeAnomaly(++anomalySeq, 'repeated-tool-call', 'critical', run.id, taskId, 'Repeated tool call with errors', `${fp.tool} repeated ${fp.count} times with ${fp.errorCount} errors`, {
            tool: fp.tool,
            argsFingerprint: fp.argsFingerprint,
            count: fp.count,
            errorCount: fp.errorCount,
          }),
        );
      } else if (fp.count >= ANOMALY_DEFAULTS.repeatedToolCriticalThreshold) {
        anomalies.push(
          makeAnomaly(++anomalySeq, 'repeated-tool-call', 'critical', run.id, taskId, 'Critically repeated tool call', `${fp.tool} repeated ${fp.count} times`, {
            tool: fp.tool,
            argsFingerprint: fp.argsFingerprint,
            count: fp.count,
            errorCount: fp.errorCount,
          }),
        );
      } else if (fp.count >= ANOMALY_DEFAULTS.repeatedToolThreshold) {
        anomalies.push(
          makeAnomaly(++anomalySeq, 'repeated-tool-call', 'warning', run.id, taskId, 'Repeated tool call', `${fp.tool} repeated ${fp.count} times`, {
            tool: fp.tool,
            argsFingerprint: fp.argsFingerprint,
            count: fp.count,
            errorCount: fp.errorCount,
          }),
        );
      }
    }
    const cycleDepth = chainLen(run.id);
    const runScope = scopeKey(run);
    const scopeReview = runScope ? (reviewCountByScope.get(runScope) ?? 0) : 0;
    const cycleTriggered =
      cycleDepth > ANOMALY_DEFAULTS.repeatedCycleLimit ||
      ((role === 'qa' || role === 'reviewer') && scopeReview > ANOMALY_DEFAULTS.repeatedCycleLimit);
    if (cycleTriggered) {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'repeated-fix-review-cycle', 'warning', run.id, taskId, 'Repeated fix/QA/review cycle', `observed revival depth ${cycleDepth} / ${scopeReview} review runs in scope`, {
          cycleDepth,
          scopeReviewCount: scopeReview,
        }),
      );
    }
    if (budgetExceeded) {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'budget-exceeded', 'warning', run.id, taskId, 'Soft budget exceeded', 'a soft budget threshold was exceeded (advisory only)', {
          budgets: budgets.filter((b) => b.status === 'exceeded').length,
        }),
      );
    }
    const resolvedCtxHigh =
      budgets.find((b) => b.metric === 'contextPeakTokens')?.softThreshold ??
      policy.defaults.contextHighTokens;
    if (
      contextWindowPeak !== null &&
      resolvedCtxHigh &&
      contextWindowPeak > resolvedCtxHigh
    ) {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'context-high', 'warning', run.id, taskId, 'Context high target crossed', `context peak ${contextWindowPeak} tokens exceeds ${resolvedCtxHigh}`, {
          contextWindowPeak,
          contextHighTokens: resolvedCtxHigh,
        }),
      );
    }
    if (
      wallTimeMs !== null &&
      retryWaitMs !== null &&
      wallTimeMs > 0 &&
      (retryWaitMs / wallTimeMs) * 100 > ANOMALY_DEFAULTS.highRetryWaitSharePct
    ) {
      anomalies.push(
        makeAnomaly(++anomalySeq, 'high-retry-wait', 'info', run.id, taskId, 'High retry-wait share', 'retry wait exceeds 15% of wall time', {
          retryWaitPct: round1((retryWaitMs / wallTimeMs) * 100),
        }),
      );
    }

    const record: RunEfficiencyRecord = {
      runId: run.id,
      agent: run.agent,
      role,
      project: run.project,
      mode: meta?.mode ?? (run.children.length > 0 ? 'workflow' : 'unknown'),
      isWorkflowAggregate: isWorkflowAggregate(run, statusMetaByRunId),
      revivedFrom: meta?.revivedFrom ?? null,
      timing,
      modelProfile,
      tokensContext,
      budgets,
      budgetExceeded,
      budgetWarn,
      stall,
      repeatedTools,
      pollCallCount,
      anomalies: anomalies.slice(0, EFFICIENCY_LIMITS.maxAnomaliesPerRun),
    };

    const wallInterval: TimeInterval | null =
      runStartMs !== null && wallTimeMs !== null ? [runStartMs, runStartMs + wallTimeMs] : null;

    perRun.set(run.id, { record, wallInterval, taskId, cycleDepth });
  }

  const runList = runs.map((r) => perRun.get(r.id)!.record);

  // ----- dedup -----
  const { countedRunIds, excludedAggregateRunIds } = deduplicateRuns(runs, statusMetaByRunId);
  const countedSet = new Set(countedRunIds);
  const countedRecords = runList.filter((r) => countedSet.has(r.runId));

  // ----- model comparison -----
  const overlapPairs: Set<string> = (() => {
    const pairs = new Set<string>();
    const intervals: Array<{ id: string; key: string; iv: TimeInterval }> = [];
    for (const r of countedRecords) {
      const ctx = perRun.get(r.runId)!;
      if (!ctx.wallInterval) continue;
      const provider = r.modelProfile.observed.provider ?? 'unreported';
      const model = r.modelProfile.observed.model ?? 'unreported';
      intervals.push({ id: r.runId, key: `${provider}|${model}`, iv: ctx.wallInterval });
    }
    for (let i = 0; i < intervals.length; i++) {
      for (let j = i + 1; j < intervals.length; j++) {
        const a = intervals[i];
        const b = intervals[j];
        if (a.key !== b.key && a.iv[0] <= b.iv[1] && b.iv[0] <= a.iv[1]) {
          pairs.add(a.key);
          pairs.add(b.key);
        }
      }
    }
    return pairs;
  })();

  const quotaIsDemo = mode === 'demo' || quota?.source === 'demo';
  // PCC-005: the adapter is "down" only when there is no quota object or it reports `unavailable`
  // (e.g. key-not-set). A stale or rate-limited adapter still carries genuine past readings.
  const quotaAdapterDown = !quotaIsDemo && (quota === null || quota.status === 'unavailable');

  const groups = new Map<string, RunEfficiencyRecord[]>();
  for (const r of countedRecords) {
    const provider = r.modelProfile.observed.provider ?? 'unreported';
    const model = r.modelProfile.observed.model ?? 'unreported';
    const key = `${provider}\u0000${model}\u0000${r.role}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }

  const models: ModelComparisonRow[] = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list]) => {
      const [provider, model, taskType] = key.split('\u0000') as [string, string, ModelTaskType];
      const sampleSize = list.length;
      const completedCount = list.filter((r) => perRun.get(r.runId) && runs.find((x) => x.id === r.runId)?.state === 'completed').length;
      const failedCount = list.filter((r) => runs.find((x) => x.id === r.runId)?.state === 'failed').length;
      const stoppedCount = list.filter((r) => runs.find((x) => x.id === r.runId)?.state === 'stopped').length;
      const runningCount = sampleSize - completedCount - failedCount - stoppedCount;
      const terminalCount = completedCount + failedCount + stoppedCount;
      const wallVals = list.map((r) => r.timing.wallTimeMs).filter((v): v is number => v !== null);
      const tokenVals = list.map((r) => r.tokensContext.totalTokens).filter((v): v is number => v !== null);
      const tokPerSecVals = list.map((r) => r.timing.outputTokensPerSec).filter((v): v is number => v !== null);
      const escalated = list.filter(
        (r) =>
          r.revivedFrom !== null ||
          (eventTelemetryByRunId?.get(r.runId)?.autoRetryCount ?? 0) > 0 ||
          runs.find((x) => x.id === r.runId)?.acceptance?.status === 'rejected' ||
          r.modelProfile.observed.modelChanged === true,
      ).length;
      const costVals = list.map((r) => r.tokensContext.reportedCost.totalUsd).filter((v): v is number => v !== null);

      const uncertaintyReasons: AttributionUncertaintyReason[] = [];
      if (quotaIsDemo) uncertaintyReasons.push('demo-synthetic-quota');
      if (quotaAdapterDown) uncertaintyReasons.push('quota-adapter-unavailable');
      if (provider === 'unreported' || model === 'unreported') uncertaintyReasons.push('mixed-or-unreported-model');
      if (sampleSize < ANOMALY_DEFAULTS.smallSampleThreshold) uncertaintyReasons.push('small-sample-size');

      // PCC-005: a sample belongs to this group when any of its run ids is one of this group's runs;
      // the optional provider/model pair is the fallback for samples produced without run ids.
      const groupRunIds = new Set(list.map((r) => r.runId));
      const matchingSamples = quotaSamples.filter((s) =>
        s.runId !== undefined || (s.runIds !== undefined && s.runIds.length > 0)
          ? (s.runId !== undefined && groupRunIds.has(s.runId)) ||
            (s.runIds ?? []).some((id) => groupRunIds.has(id))
          : (s.provider === undefined || s.provider === provider) &&
            (s.model === undefined || s.model === model),
      );
      const countedSamples = matchingSamples.filter(
        (s): s is QuotaDeltaSample & { sessionPctDelta: number; weeklyPctDelta: number } =>
          s.resetDetected !== true &&
          typeof s.sessionPctDelta === 'number' &&
          typeof s.weeklyPctDelta === 'number',
      );
      const usableSamples = quotaIsDemo ? [] : countedSamples;
      if (
        overlapPairs.has(`${provider}|${model}`) ||
        matchingSamples.some((s) => (s.intervalGroups ?? 1) > 1)
      ) {
        uncertaintyReasons.push('overlapping-sessions');
      }
      if (matchingSamples.some((s) => s.resetDetected === true)) uncertaintyReasons.push('quota-reset-window');
      // PCC-005 review: every shown delta is account-level and overlap-attributed, so it is never certain.
      if (usableSamples.length > 0) uncertaintyReasons.push('account-level-quota-delta');

      return {
        provider,
        model,
        taskType,
        sampleSize,
        completedCount,
        failedCount,
        stoppedCount,
        runningCount,
        successRate: terminalCount > 0 ? round2(completedCount / terminalCount) : null,
        escalationRate: sampleSize > 0 ? round2(escalated / sampleSize) : null,
        medianWallTimeMs: wallVals.length ? round1(median(wallVals) ?? 0) : null,
        p95WallTimeMs: wallVals.length ? round1(p95(wallVals) ?? 0) : null,
        medianTokens: tokenVals.length ? round1(median(tokenVals) ?? 0) : null,
        medianOutputTokensPerSec: tokPerSecVals.length ? round1(median(tokPerSecVals) ?? 0) : null,
        reportedCostUsd: costVals.length ? round4(costVals.reduce((a, b) => a + b, 0)) : null,
        observedQuotaDelta: {
          sessionPctDelta: usableSamples.length
            ? round2(usableSamples.reduce((a, s) => a + s.sessionPctDelta, 0))
            : null,
          weeklyPctDelta: usableSamples.length
            ? round2(usableSamples.reduce((a, s) => a + s.weeklyPctDelta, 0))
            : null,
          // Honest by construction: numbers only when a non-reset observed sample matched this group; never in demo.
          available: usableSamples.length > 0,
          reason: quotaIsDemo
            ? 'demo-synthetic-quota-no-per-run-delta'
            : usableSamples.length > 0
              ? 'observed-quota-delta'
              : quotaAdapterDown
                ? 'quota-adapter-unavailable'
                : 'no-observed-quota-delta',
        },
        attributionUncertain: uncertaintyReasons.length > 0,
        uncertaintyReasons,
      };
    });

  // ----- task rollups -----
  const tasks: TaskEfficiencyRollup[] = [];
  if (taskProjects) {
    for (const proj of taskProjects.projects) {
      for (const t of proj.tasks) {
        const missionIds = t.correlatedMissions.map((cm) => cm.missionId);
        const linkedRuns = runs.filter((r) => r.missionId !== null && missionIds.includes(r.missionId));
        const linkedRunIds = linkedRuns.map((r) => r.id);
        let rollupStatus: TaskRollupStatus;
        if (!proj.projectRootConfigured) rollupStatus = 'project-root-not-configured';
        else if (missionIds.length === 0) rollupStatus = 'no-explicit-mission-evidence';
        else if (linkedRuns.length === 0) rollupStatus = 'no-correlated-runs';
        else rollupStatus = 'correlated';

        const dedup = deduplicateRuns(linkedRuns, statusMetaByRunId);
        const countedTaskRuns = linkedRuns.filter((r) => dedup.countedRunIds.includes(r.id));
        const wallIntervals = countedTaskRuns
          .map((r) => perRun.get(r.id)?.wallInterval ?? null)
          .filter((v): v is TimeInterval => v !== null);
        const wallTimeUnionMs = wallIntervals.length ? sumIntervals(mergeIntervals(wallIntervals)) : null;
        const wallVals = countedTaskRuns
          .map((r) => perRun.get(r.id)?.record.timing.wallTimeMs ?? null)
          .filter((v): v is number => v !== null);
        const wallTimeSumMs = wallVals.length ? wallVals.reduce((a, b) => a + b, 0) : null;

        const sumField = (fn: (r: RunEfficiencyRecord) => number | null): number | null => {
          const vals = countedTaskRuns.map((r) => fn(perRun.get(r.id)!.record)).filter((v): v is number => v !== null);
          return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
        };
        const maxField = (fn: (r: RunEfficiencyRecord) => number | null): number | null => {
          const vals = countedTaskRuns.map((r) => fn(perRun.get(r.id)!.record)).filter((v): v is number => v !== null);
          return vals.length ? Math.max(...vals) : null;
        };

        const taskTotalTokens = sumField((r) => r.tokensContext.totalTokens);
        const taskMaxContextPeak = maxField((r) => r.tokensContext.contextWindowPeak);
        // Evaluate task-aggregate metrics against task > project > default budgets (never duplicating per-run rows).
        const budgetEvaluations: BudgetEvaluation[] =
          countedTaskRuns.length > 0
            ? [
                evaluateBudget('tokens', taskTotalTokens, 'unmapped', proj.name, t.id, policy),
                evaluateBudget('wallTimeMs', wallTimeUnionMs, 'unmapped', proj.name, t.id, policy),
                evaluateBudget('contextPeakTokens', taskMaxContextPeak, 'unmapped', proj.name, t.id, policy),
              ]
            : [];
        const anomalyCount = countedTaskRuns.reduce((acc, r) => acc + perRun.get(r.id)!.record.anomalies.length, 0);
        const fixReviewCycleCount = countedTaskRuns.filter((r) => {
          const ctx = perRun.get(r.id)!;
          return (
            ctx.cycleDepth > ANOMALY_DEFAULTS.repeatedCycleLimit ||
            ctx.record.anomalies.some((a) => a.kind === 'repeated-fix-review-cycle')
          );
        }).length;

        tasks.push({
          projectId: proj.id,
          projectName: proj.name,
          taskId: t.id,
          taskStatus: t.status,
          taskPriority: t.priority,
          rollupStatus,
          missionIds,
          linkedRunIds,
          countedRunIds: dedup.countedRunIds,
          excludedAggregateRunIds: dedup.excludedAggregateRunIds,
          dedupNote: dedup.dedupNote,
          wallTimeUnionMs,
          wallTimeSumMs,
          activeInferenceMs: sumField((r) => r.timing.activeInferenceMs),
          activeToolWallMs: sumField((r) => r.timing.activeToolWallMs),
          retryWaitMs: sumField((r) => r.timing.retryWaitMs),
          compactionMs: sumField((r) => r.timing.compactionMs),
          idleOrCoordinationMs: sumField((r) => r.timing.idleOrCoordinationMs),
          unknownMs: sumField((r) => r.timing.unknownMs),
          totalTokens: taskTotalTokens,
          inputTokens: sumField((r) => r.tokensContext.inputTokens),
          outputTokens: sumField((r) => r.tokensContext.outputTokens),
          cacheReadTokens: sumField((r) => r.tokensContext.cacheReadTokens),
          cacheWriteTokens: sumField((r) => r.tokensContext.cacheWriteTokens),
          reasoningTokens: sumField((r) => r.tokensContext.reasoningTokens),
          reportedCostUsd: sumField((r) => r.tokensContext.reportedCost.totalUsd),
          maxContextPeak: taskMaxContextPeak,
          budgetEvaluations,
          anomalyCount,
          fixReviewCycleCount,
        });
      }
    }
  }

  // ----- recommendations -----
  const recommendations: EfficiencyRecommendation[] = [];
  let recSeq = 0;
  const ctxWarnFor = (r: RunEfficiencyRecord): number =>
    r.budgets.find((b) => b.metric === 'contextPeakTokens')?.warnThreshold ??
    policy.defaults.contextWarnTokens;
  const hasCycleIssue = (r: RunEfficiencyRecord): boolean =>
    (perRun.get(r.runId)!.cycleDepth ?? 0) > ANOMALY_DEFAULTS.repeatedCycleLimit ||
    r.anomalies.some((a) => a.kind === 'repeated-fix-review-cycle');
  const recConditions: Array<[RecommendationCategory, boolean]> = [
    ['bounded-fix-review-cycles', countedRecords.some(hasCycleIssue)],
    [
      'context-compaction',
      countedRecords.some((r) => {
        const c = r.tokensContext.contextWindowPeak;
        return c !== null && c > ctxWarnFor(r);
      }),
    ],
    [
      'role-model-thinking',
      countedRecords.some(
        (r) => r.modelProfile.observed.modelChanged === true || r.modelProfile.observed.thinkingDiverged === true || r.role === 'unmapped',
      ),
    ],
    ['event-driven-coordination', countedRecords.some((r) => r.pollCallCount >= ANOMALY_DEFAULTS.excessivePollingCount)],
    [
      'scoped-handoff',
      countedRecords.some(
        (r) =>
          r.role === 'parent' ||
          (r.tokensContext.contextUtilizationPct !== null && r.tokensContext.contextUtilizationPct > 80),
      ),
    ],
    [
      'fresh-session-checkpoint',
      countedRecords.some((r) => {
        const c = r.tokensContext.contextWindow;
        return c !== null && c > ctxWarnFor(r);
      }),
    ],
    [
      'parallel-work',
      countedRecords.some(
        (r) =>
          r.timing.maxParallelTools > 1 ||
          (r.timing.toolExecutionSumMs !== null && r.timing.activeToolWallMs !== null && r.timing.toolExecutionSumMs > r.timing.activeToolWallMs),
      ),
    ],
  ];
  for (const [category, active] of recConditions) {
    if (!active) continue;
    const target = countedRecords.find((r) => {
      switch (category) {
        case 'bounded-fix-review-cycles':
          return hasCycleIssue(r);
        case 'context-compaction':
          return (r.tokensContext.contextWindowPeak ?? 0) > ctxWarnFor(r);
        case 'role-model-thinking':
          return r.modelProfile.observed.modelChanged === true || r.modelProfile.observed.thinkingDiverged === true || r.role === 'unmapped';
        case 'event-driven-coordination':
          return r.pollCallCount >= ANOMALY_DEFAULTS.excessivePollingCount;
        case 'scoped-handoff':
          return r.role === 'parent' || (r.tokensContext.contextUtilizationPct ?? 0) > 80;
        case 'fresh-session-checkpoint':
          return (r.tokensContext.contextWindow ?? 0) > ctxWarnFor(r);
        case 'parallel-work':
          return (
            r.timing.maxParallelTools > 1 ||
            (r.timing.toolExecutionSumMs !== null && r.timing.activeToolWallMs !== null && r.timing.toolExecutionSumMs > r.timing.activeToolWallMs)
          );
        default:
          return false;
      }
    });
    recommendations.push({
      id: `eff-rec-${++recSeq}`,
      category,
      priority: recommendationPriority(category),
      runId: target?.runId ?? null,
      taskId: target ? perRun.get(target.runId)?.taskId ?? null : null,
      title: RECOMMENDATION_TITLES[category],
      action: RECOMMENDATION_ACTIONS[category],
      rationale: 'Advisory checkpoint derived from observed run telemetry (never an enforced control).',
      requiredCapabilities: RECOMMENDATION_CAPABILITIES[category],
      supportedToday: RECOMMENDATION_SUPPORTED[category],
      runtimeLimitation: RECOMMENDATION_LIMITATIONS[category] ?? null,
    });
  }
  recommendations.sort(
    (a, b) => RECOMMENDATION_ORDER.indexOf(a.category) - RECOMMENDATION_ORDER.indexOf(b.category),
  );
  const cappedRecommendations = recommendations.slice(0, EFFICIENCY_LIMITS.maxRecommendations);

  // ----- capabilities snapshot -----
  const capabilities = {
    runtimeTarget: 'Pi 1.10.0 / pi-subagents 0.90.0',
    controlPlaneMode: 'read-only-v1' as const,
    mutatingActionsSupported: false as const,
    items: RUNTIME_CAPABILITIES_CATALOG.map((c) => ({ ...c })),
  };

  // ----- summary -----
  const allAnomalies = runList.flatMap((r) => r.anomalies);
  const repeatedCycleGroupCount = (() => {
    const scopes = new Set<string>();
    for (const r of countedRecords) {
      const runObj = runs.find((x) => x.id === r.runId)!;
      const sk = scopeKey(runObj) ?? `run:${r.runId}`;
      if ((perRun.get(r.runId)!.cycleDepth ?? 0) > ANOMALY_DEFAULTS.repeatedCycleLimit) scopes.add(sk);
      const role = r.role;
      const runScope = scopeKey(runObj);
      if (runScope && (role === 'qa' || role === 'reviewer') && (reviewCountByScope.get(runScope) ?? 0) > ANOMALY_DEFAULTS.repeatedCycleLimit) {
        scopes.add(runScope);
      }
    }
    return scopes.size;
  })();

  const summary: EfficiencySummary = {
    totalRuns: runs.length,
    countedLeafRuns: countedRunIds.length,
    excludedAggregateRuns: excludedAggregateRunIds.length,
    budgetExceededRuns: countedRecords.filter((r) => r.budgetExceeded).length,
    budgetWarnRuns: countedRecords.filter((r) => r.budgetWarn).length,
    confirmedStallRuns: countedRecords.filter((r) => r.stall.status === 'confirmed-stall').length,
    activeLongRunningRuns: countedRecords.filter((r) => r.stall.status === 'active-long-running').length,
    repeatedToolRuns: countedRecords.filter((r) => r.repeatedTools.some((f) => f.count >= ANOMALY_DEFAULTS.repeatedToolThreshold)).length,
    excessivePollingRuns: countedRecords.filter((r) => r.pollCallCount >= ANOMALY_DEFAULTS.excessivePollingCount).length,
    repeatedCycleGroups: repeatedCycleGroupCount,
    truncatedEventRuns: runs.filter((r) => r.eventsTruncated).length,
    missingMetricsRuns: runs.filter((r) => r.eventsIndexed === 0 || perRun.get(r.id)!.record.timing.wallTimeMs === null).length,
    totalActiveInferenceMs: sumNullable(countedRecords.map((r) => r.timing.activeInferenceMs)),
    totalActiveToolWallMs: sumNullable(countedRecords.map((r) => r.timing.activeToolWallMs)),
    totalRetryWaitMs: sumNullable(countedRecords.map((r) => r.timing.retryWaitMs)),
    totalUnknownMs: sumNullable(countedRecords.map((r) => r.timing.unknownMs)),
    totalReportedCostUsd: sumNullable(countedRecords.map((r) => r.tokensContext.reportedCost.totalUsd)),
  };

  return {
    summary,
    runs: runList,
    tasks,
    models,
    budgets: {
      mode: policy.mode,
      enforced: false,
      configLoaded: policy.configLoaded,
      defaults: {
        contextWarnTokens: policy.defaults.contextWarnTokens,
        contextHighTokens: policy.defaults.contextHighTokens,
        roles: policy.defaults.roles,
      },
      overrideCounts: {
        projects: Object.keys(policy.projects).length,
        roles: Object.keys(policy.roles).length,
        tasks: Object.keys(policy.tasks).length,
      },
      issues: policy.issues,
    },
    anomalies: allAnomalies,
    recommendations: cappedRecommendations,
    capabilities,
  };
}

function sumNullable(values: Array<number | null>): number | null {
  const vals = values.filter((v): v is number => v !== null);
  return vals.length ? round1(vals.reduce((a, b) => a + b, 0)) : null;
}
