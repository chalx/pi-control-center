import type { CONTRACT_VERSION, LIMITS, TASK_LIMITS } from './constants.js';

export type SnapshotMode = 'local' | 'demo';

export type RunState =
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'paused'
  | 'unknown';

export type TerminalState = 'observed' | 'pending' | 'unknown';
export type AcceptanceStatus = 'attested' | 'verified' | 'not-required' | 'rejected';
export type SummaryStatus = 'available' | 'withheld' | 'unavailable';

export interface GraphNode {
  id: string;
  label: string;
  state: RunState;
  runId: string | null;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface EventMeta {
  type: string;
  at: string | null;
  tool: string | null;
  state: RunState | null;
}

export interface ProcessTerminal {
  state: TerminalState | null;
  exitCode: number | null;
  observedAt: string | null;
}

export interface AcceptanceInfo {
  status: AcceptanceStatus | null;
  evidenceStatus: string | null;
  criteriaCount: number | null;
  runtimeCheckCount: number | null;
  verifyRunCount: number | null;
}

export interface TokenBreakdown {
  input: number | null;
  output: number | null;
  window: number | null;
  windowPeak: number | null;
}

export interface CostInfo {
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface SummaryBlock {
  status: SummaryStatus;
  reason: string | null;
  fields: Record<string, string>;
}

export interface RunReasons {
  parent: string | null;
  mission: string | null;
  session: string | null;
  childSession: string | null;
}

export interface WorkflowChild {
  runId: string;
  agent: string;
  state: RunState | null;
  present: boolean | null;
}

export interface RunV1 {
  id: string;
  sessionId: string | null;
  agent: string;
  model: string | null;
  thinking: string | null;
  project: string;
  state: RunState;
  startedAt: string | null;
  updatedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  tokens: number | null;
  toolCount: number | null;
  turnCount: number | null;
  stepCount: number;
  graph: WorkflowGraph | null;
  events?: EventMeta[];
  stale?: boolean;
}

export interface RunV2 extends RunV1 {
  events: EventMeta[];
  stale: boolean;
  parentRunId: string | null;
  workflowKey: string | null;
  missionId: string | null;
  parentPresent: boolean | null;
  children: WorkflowChild[];
  childSessionParentId: string | null;
  reasons: RunReasons;
  processTerminal: ProcessTerminal | null;
  acceptance: AcceptanceInfo | null;
  exitCode: number | null;
  timedOut: boolean | null;
  tokenBreakdown: TokenBreakdown | null;
  cost: CostInfo | null;
  eventCounts: Record<string, number>;
  eventsIndexed: number;
  invalidEvents: number;
  oversizeEvents: number;
  eventsTruncated: boolean;
  summary: SummaryBlock;
}

export interface SessionScanInfo {
  enabled: boolean;
  bytesRead: number;
  bytesTotal: number | null;
  complete: boolean | null;
  skippedLines: number;
  invalidLines: number;
}

export interface SessionModelChange {
  at: string | null;
  model: string;
}

export interface SessionRecord {
  id: string;
  startedAt: string | null;
  project: string | null;
  parentSessionId: string | null;
  accessible: boolean;
  runIds: string[];
  runCount: number;
  firstRunAt: string | null;
  lastRunAt: string | null;
  entryCounts: Record<string, number> | null;
  customTypeCounts: Record<string, number> | null;
  messageRoles: Record<string, number> | null;
  modelChanges: SessionModelChange[] | null;
  thinkingLevel: string | null;
  lastEntryAt: string | null;
  goalIds: string[] | null;
  scan: SessionScanInfo;
}

export interface MissionRecord {
  id: string;
  status: string;
  project: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  runIds: string[];
  runCount: number;
  workflowChildCount: number | null;
  decisionCount: number | null;
  receiptCount: number | null;
  artifactCount: number | null;
  usageTokens: number | null;
  record: 'present';
  liveRunIds: string[];
  summary: SummaryBlock;
}

export interface GoalRecord {
  sessionId: string;
  goalId: string;
  slug: string | null;
  status: string | null;
  phase: string | null;
  tokensUsed: number | null;
  budget: number | null;
  timeStartedAt: string | null;
  criterionCount: number | null;
  summary: SummaryBlock;
}

/**
 * PCC-008: why `Diagnostics.roots` is what it is. Static code only: never a path, a directory
 * name or an error message.
 */
export type DiscoveryState =
  /** Roots were passed explicitly (`--root` or an embedding caller); the OS temp directory is not listed. */
  | 'configured'
  /** Default discovery listed the OS temp directory and found at least one `pi-subagents-*` directory. */
  | 'roots-found'
  /** Default discovery listed the OS temp directory completely and found no `pi-subagents-*` directory. */
  | 'no-roots'
  /** Default discovery could not list the OS temp directory (missing, not a directory or unreadable). */
  | 'temp-unreadable'
  /** Demo mode never lists or reads a local directory. */
  | 'demo';

export interface Diagnostics {
  roots: number;
  scanned: number;
  unreadable: number;
  statusless: number;
  limited: boolean;
  /** Additive (PCC-008): which path produced `roots`; see `DiscoveryState`. */
  discovery: DiscoveryState;
  /** Additive (PCC-008): directory listings cut by `DIR_LISTING_CAP` in this update (temp level and per run root). */
  truncatedListings: number;
}

export interface MissingRunInfo {
  id: string;
  state: RunState;
  lastSeenAt: string;
}

export type IndexerLimits = {
  [K in keyof typeof LIMITS]: number;
};

export interface IndexStats {
  statusReads: number;
  pointerReads: number;
  headerReads: number;
  recordReads: number;
  eventBytesRead: number;
  sessionBytesRead: number;
  truncations: number;
  limited: boolean;
  limits: IndexerLimits;
  runsLive: number;
  runsDuplicated: number;
  missing: MissingRunInfo[];
  missingCount: number;
  missionRecords: number;
  sessionScan: boolean;
  summaries: boolean;
  sessionsRootConfigured: boolean;
  missionsRootConfigured: boolean;
}

export interface RetentionPolicy {
  days: number;
  maxRecords: number;
}

export type HistorySummary =
  | {
      enabled: true;
      recordCount: number;
      runCount: number;
      missingRunCount: number;
      retained: RetentionPolicy;
    }
  | {
      enabled: false;
      error: string;
    };

// ---- PCC-005: Ollama Legacy balance (read-only, server-side adapter) ----

export type QuotaStatus = 'ok' | 'stale' | 'unavailable' | 'rate-limited' | 'demo';

export type QuotaSource = 'demo' | 'ollama-com';

/** Static reason codes only: never an HTTP body, header, URL, host or key fragment. */
export type QuotaReason =
  | 'ok'
  | 'demo-synthetic'
  | 'key-not-set'
  | 'rate-limited'
  | 'balance-request-failed'
  | 'balance-http-error'
  | 'invalid-content-type'
  | 'invalid-json'
  | 'non-legacy-or-invalid-balance';

export interface QuotaInfo {
  status: QuotaStatus;
  source: QuotaSource;
  /** Why `status` is what it is; `'ok'` only while the latest reading is fresh. */
  reason: QuotaReason;
  /** HTTP status when the latest attempt failed on a status code (429 included); else null. */
  httpStatus: number | null;
  /** ISO-8601 instant of the last good reading; null when no reading ever succeeded. */
  checkedAt: string | null;
  /** ISO-8601 instant after which the adapter contacts the endpoint again (HTTP 429 only); else null. */
  retryAt: string | null;
  /** `100 - remaining_percent` of the last good reading (percentage points); null when unknown. Never estimated. */
  sessionUsedPercent: number | null;
  weeklyUsedPercent: number | null;
  /** `included.*.resets_at` when present and parseable; null when absent or invalid. */
  sessionResetsAt: string | null;
  weeklyResetsAt: string | null;
  /** `purchased.balance_usd` exactly as reported (available purchased credit); null when absent/invalid. Never derived from tokens. */
  purchasedCreditUsd: number | null;
}

export interface Snapshot {
  mode: SnapshotMode;
  contractVersion: typeof CONTRACT_VERSION;
  collectedAt: string;
  runs: RunV2[];
  sessions: SessionRecord[];
  missions: MissionRecord[];
  goals: GoalRecord[];
  diagnostics: Diagnostics;
  index: IndexStats;
  quota: QuotaInfo | null;
  history?: HistorySummary;
  taskProjects?: TaskProjectsSnapshot;
  efficiency?: EfficiencySnapshot;
}

export interface HistoryTransition {
  at: string;
  state: RunState;
}

export interface HistoryRunRecord {
  id: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastState: RunState;
  sampleCount: number;
  artifact: 'present' | 'missing';
  transitions: HistoryTransition[];
}

export interface HistoryReport {
  mode: SnapshotMode;
  contractVersion: typeof CONTRACT_VERSION;
  generatedAt?: string;
  enabled: boolean;
  retention: RetentionPolicy | null;
  recordCount: number;
  runCount: number;
  missingRunCount: number;
  runs: HistoryRunRecord[];
  error?: string;
}

export interface SseHeartbeatEvent {
  at: string;
  mode: SnapshotMode;
}

export interface SseErrorEvent {
  error: string;
  at: string;
}

export type TaskPriority = 'P0' | 'P1' | 'P2' | 'P3';
export type TaskStatus =
  | 'backlog'
  | 'ready'
  | 'in_progress'
  | 'qa'
  | 'review'
  | 'blocked'
  | 'done'
  | 'unsupported';
export type TaskReviewResult = 'pending' | 'pass' | 'fail' | 'unsupported';
export type TaskIssueSeverity = 'error' | 'warning' | 'info';
export type TaskIssueCode =
  | 'missing-folder'
  | 'unreadable-folder'
  | 'path-traversal-rejected'
  | 'path-outside-project-root'
  | 'symlink-rejected'
  | 'unreadable-file'
  | 'file-too-large'
  | 'file-limit-exceeded'
  | 'byte-budget-exceeded'
  | 'malformed-json'
  | 'unsupported-schema'
  | 'invalid-schema'
  | 'missing-field'
  | 'unsupported-status'
  | 'unsupported-priority'
  | 'unsupported-field'
  | 'filename-id-mismatch'
  | 'duplicate-task-id'
  | 'invalid-dependency-id'
  | 'duplicate-dependency'
  | 'dependency-limit-exceeded'
  | 'missing-dependency'
  | 'dependency-cycle'
  | 'active-with-unsatisfied-dependency'
  | 'done-with-unsatisfied-dependency'
  | 'multiple-active-tasks';

export interface TaskDiagnosticIssue {
  code: TaskIssueCode;
  severity: TaskIssueSeverity;
  file: string | null;
  taskId: string | null;
  refId: string | null;
  message: string;
}

export type TaskBlockReason =
  | 'explicit-blocked-status'
  | 'unsatisfied-dependency'
  | 'missing-dependency'
  | 'dependency-cycle'
  | 'unsupported-status';

export interface TaskBlockingInfo {
  isBlocked: boolean;
  reasons: TaskBlockReason[];
  unsatisfiedDependencyIds: string[];
  missingDependencyIds: string[];
  cycleDependencyIds: string[];
}

export interface TaskAcceptanceSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  notRun: number;
  waived: number;
}

export type MissionCorrelationEvidence =
  | 'mission-task-id'
  | 'mission-task-ids'
  | 'mission-label'
  | 'task-mission-id';

export interface CorrelatedMissionLink {
  missionId: string;
  missionStatus: string;
  liveRunCount: number;
  runCount: number;
  evidence: MissionCorrelationEvidence[];
}

export interface TaskRecord {
  id: string;
  fileName: string;
  title: string | null;
  priority: TaskPriority | null;
  status: TaskStatus;
  dependsOn: string[];
  resolvedDependsOn: string[];
  missingDependsOn: string[];
  dependents: string[];
  agents: string[];
  acceptance: TaskAcceptanceSummary | null;
  reviewResult: TaskReviewResult | null;
  unsupportedFields: string[];
  blocking: TaskBlockingInfo;
  correlatedMissions: CorrelatedMissionLink[];
}

export interface ProjectGraphEdge {
  source: string;
  target: string;
}

export type ProjectGraphState =
  | { status: 'empty'; nodes: []; edges: [] }
  | { status: 'acyclic'; nodes: string[]; edges: ProjectGraphEdge[]; topologicalOrder: string[] }
  | {
      status: 'cycle';
      nodes: string[];
      edges: ProjectGraphEdge[];
      cycleNodeIds: string[];
      cycles: string[][];
    };

export type ProjectTasksStatus =
  | 'ok'
  | 'degraded'
  | 'cycle'
  | 'missing-folder'
  | 'empty'
  | 'invalid-path'
  | 'unreadable';

export type ProjectMissionCorrelationStatus =
  | 'correlated'
  | 'no-explicit-evidence'
  | 'no-project-missions'
  | 'project-root-not-configured';

export interface ProjectMissionCorrelationSummary {
  status: ProjectMissionCorrelationStatus;
  sameProjectMissionCount: number;
  correlatedMissionCount: number;
  correlatedTaskCount: number;
  uncorrelatedMissionIds: string[];
}

export interface TaskProjectStats {
  filesScanned: number;
  tasksLoaded: number;
  blockedTasks: number;
  missingDependencies: number;
  malformedFiles: number;
  ignoredFiles: number;
  issueCount: number;
  bytesRead: number;
  limited: boolean;
}

export interface TaskProjectRecord {
  id: string;
  name: string;
  projectRootConfigured: boolean;
  tasksDirExplicit: boolean;
  status: ProjectTasksStatus;
  tasks: TaskRecord[];
  graph: ProjectGraphState;
  issues: TaskDiagnosticIssue[];
  stats: TaskProjectStats;
  missionCorrelation: ProjectMissionCorrelationSummary;
}

export type TaskLimits = { [K in keyof typeof TASK_LIMITS]: number };

export interface TaskProjectsSnapshot {
  configured: boolean;
  projects: TaskProjectRecord[];
  limits: TaskLimits;
  limited: boolean;
}

// ---- PCC-007: additive efficiency/budget/observability types (Contract v2, optional) ----

export type TimingCoverage =
  | 'complete'
  | 'partial'
  | 'truncated-events'
  | 'no-events'
  | 'missing-timestamps';

export type WallTimeSource =
  | 'recorded-duration'
  | 'started-to-ended'
  | 'observed-artifact-span'
  | 'unavailable';

export type BottleneckCategory =
  | 'inference'
  | 'tool'
  | 'retry-wait'
  | 'compaction'
  | 'idle-or-coordination'
  | 'unknown'
  | 'none';

export interface RunTimingBreakdown {
  wallTimeMs: number | null;
  wallTimeSource: WallTimeSource;
  inProgress: boolean;
  activeInferenceMs: number | null;
  activeToolWallMs: number | null;
  toolExecutionSumMs: number | null;
  maxParallelTools: number;
  retryWaitMs: number | null;
  compactionMs: number | null;
  accountedMs: number | null;
  idleOrCoordinationMs: number | null;
  unknownMs: number | null;
  coverage: TimingCoverage;
  coverageReason: string | null;
  primaryBottleneck: BottleneckCategory;
  shares: {
    inferencePct: number | null;
    toolPct: number | null;
    retryWaitPct: number | null;
    compactionPct: number | null;
    idleOrCoordinationPct: number | null;
    unknownPct: number | null;
  };
  ttftMs: number | null;
  ttftReason: string | null;
  streamStartLatencyMs: {
    median: number | null;
    p95: number | null;
    sampleCount: number;
    reason: string | null;
  };
  outputTokensPerSec: number | null;
  outputTokensPerSecReason: string | null;
  verifiedAssistantTurns: number;
  verifiedToolCalls: number;
  longestToolCall: { tool: string; durationMs: number; isError: boolean } | null;
}

export type ModelTaskType =
  | 'parent'
  | 'planner'
  | 'design'
  | 'implementation'
  | 'qa'
  | 'reviewer'
  | 'unmapped';

export interface RunModelProfile {
  configured: {
    requestedModel: string | null;
    launchModel: string | null;
    thinking: string | null;
    thinkingCeiling: string | null;
    contextMode: 'fresh' | 'fork' | null;
    timeoutMs: number | null;
    deadlineAt: string | null;
    source: 'status-step' | 'inherited-or-unreported';
  };
  observed: {
    provider: string | null;
    model: string | null;
    fullModel: string | null;
    thinkingLevel: string | null;
    modelChanged: boolean | null;
    thinkingDiverged: boolean | null;
    thinkingCaveat: string | null;
  };
}

export interface ContextGrowthPoint {
  at: string | null;
  turnIndex: number;
  windowTokens: number;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
}

export interface RunTokenContextProfile {
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  cacheHitRate: number | null;
  contextWindow: number | null;
  contextWindowPeak: number | null;
  contextLimit: number | null;
  contextUtilizationPct: number | null;
  contextGrowthSeries: ContextGrowthPoint[];
  contextGrowthTruncated: boolean;
  reportedCost: {
    totalUsd: number | null;
    inputUsd: number | null;
    outputUsd: number | null;
    cacheReadUsd: number | null;
    cacheWriteUsd: number | null;
    source: 'status-totalCost' | 'events-message-usage' | 'unavailable';
    classification: 'provider-reported-estimate';
    billingDisclaimer: string;
  };
}

export type BudgetScope = 'task' | 'role' | 'project' | 'default';
export type BudgetMetric = 'tokens' | 'wallTimeMs' | 'contextPeakTokens';
export type BudgetStatus = 'ok' | 'warn' | 'exceeded' | 'unavailable';

export interface BudgetThresholdSet {
  tokensWarn?: number | null;
  tokensSoft?: number | null;
  wallTimeWarnMs?: number | null;
  wallTimeSoftMs?: number | null;
  contextWarnTokens?: number | null;
  contextHighTokens?: number | null;
}

export interface BudgetsConfigInput {
  schemaVersion?: number;
  defaults?: {
    contextWarnTokens?: number;
    contextHighTokens?: number;
    warnRatio?: number;
  };
  roles?: Partial<Record<Exclude<ModelTaskType, 'unmapped'>, BudgetThresholdSet>>;
  projects?: Record<string, BudgetThresholdSet>;
  tasks?: Record<string, BudgetThresholdSet>;
}

export interface BudgetEvaluation {
  metric: BudgetMetric;
  observed: number | null;
  warnThreshold: number | null;
  softThreshold: number | null;
  remaining: number | null;
  utilizationPct: number | null;
  status: BudgetStatus;
  scope: BudgetScope;
  source: 'cli-config' | 'programmatic-config' | 'default-advisory';
  enforced: false;
  reason: string;
}

export type StallStatus =
  | 'active'
  | 'active-long-running'
  | 'stale-suspect'
  | 'confirmed-stall'
  | 'terminal'
  | 'unknown';

export interface RunStallAssessment {
  status: StallStatus;
  activityState: 'active_long_running' | 'needs_attention' | null;
  currentTool: string | null;
  currentToolStartedAt: string | null;
  lastActivityAt: string | null;
  toolUpdateCount: number;
  thresholdMs: number;
  reason: string;
}

export interface RepeatedToolFingerprint {
  tool: string;
  argsFingerprint: string; // 16-hex SHA-256 prefix only; zero raw args
  count: number;
  errorCount: number;
  totalDurationMs: number | null;
  firstAt: string | null;
  lastAt: string | null;
}

export type AnomalyKind =
  | 'confirmed-stall'
  | 'stale-suspect'
  | 'excessive-polling'
  | 'repeated-tool-call'
  | 'repeated-fix-review-cycle'
  | 'budget-exceeded'
  | 'context-high'
  | 'high-retry-wait';

export type AnomalySeverity = 'info' | 'warning' | 'critical';

export interface EfficiencyAnomaly {
  id: string;
  kind: AnomalyKind;
  severity: AnomalySeverity;
  runId: string | null;
  taskId: string | null;
  title: string;
  detail: string;
  evidence: Record<string, string | number | boolean | null>;
}

export type AttributionUncertaintyReason =
  | 'quota-adapter-unavailable'
  | 'overlapping-sessions'
  | 'quota-reset-window'
  | 'small-sample-size'
  | 'mixed-or-unreported-model'
  | 'demo-synthetic-quota'
  /** An observed delta is always account-level, wall-clock-overlap attributed: the interval change can include usage of no indexed run. */
  | 'account-level-quota-delta';

export interface ModelComparisonRow {
  provider: string;
  model: string;
  taskType: ModelTaskType;
  sampleSize: number;
  completedCount: number;
  failedCount: number;
  stoppedCount: number;
  runningCount: number;
  successRate: number | null;
  escalationRate: number | null;
  medianWallTimeMs: number | null;
  p95WallTimeMs: number | null;
  medianTokens: number | null;
  medianOutputTokensPerSec: number | null;
  reportedCostUsd: number | null;
  observedQuotaDelta: {
    sessionPctDelta: number | null;
    weeklyPctDelta: number | null;
    available: boolean;
    reason: string;
  };
  attributionUncertain: boolean;
  uncertaintyReasons: AttributionUncertaintyReason[];
}

export type TaskRollupStatus =
  | 'correlated'
  | 'no-correlated-runs'
  | 'no-explicit-mission-evidence'
  | 'project-root-not-configured';

export interface TaskEfficiencyRollup {
  projectId: string;
  projectName: string;
  taskId: string;
  taskStatus: TaskStatus;
  taskPriority: TaskPriority | null;
  rollupStatus: TaskRollupStatus;
  missionIds: string[];
  linkedRunIds: string[];
  countedRunIds: string[];
  excludedAggregateRunIds: string[];
  dedupNote: string | null;
  wallTimeUnionMs: number | null;
  wallTimeSumMs: number | null;
  activeInferenceMs: number | null;
  activeToolWallMs: number | null;
  retryWaitMs: number | null;
  compactionMs: number | null;
  idleOrCoordinationMs: number | null;
  unknownMs: number | null;
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  reportedCostUsd: number | null;
  maxContextPeak: number | null;
  budgetEvaluations: BudgetEvaluation[];
  anomalyCount: number;
  fixReviewCycleCount: number;
}

export type RecommendationCategory =
  | 'scoped-handoff'
  | 'fresh-session-checkpoint'
  | 'context-compaction'
  | 'role-model-thinking'
  | 'parallel-work'
  | 'bounded-fix-review-cycles'
  | 'event-driven-coordination';

export interface RuntimeCapability {
  id: string;
  label: string;
  supported: boolean;
  scope: 'runtime-launch' | 'runtime-active' | 'procedural-only' | 'unsupported-in-pcc-v1';
  source: 'verified-catalog' | 'observed-artifact';
  observedCount: number;
  notes: string;
}

export interface RuntimeCapabilitiesSnapshot {
  runtimeTarget: string;
  controlPlaneMode: 'read-only-v1';
  mutatingActionsSupported: false;
  items: RuntimeCapability[];
}

export interface EfficiencyRecommendation {
  id: string;
  category: RecommendationCategory;
  priority: 'high' | 'medium' | 'low';
  runId: string | null;
  taskId: string | null;
  title: string;
  action: string;
  rationale: string;
  requiredCapabilities: string[];
  supportedToday: boolean;
  runtimeLimitation: string | null;
}

export interface RunEfficiencyRecord {
  runId: string;
  agent: string;
  role: ModelTaskType;
  project: string;
  mode: 'single' | 'workflow' | 'unknown';
  isWorkflowAggregate: boolean;
  revivedFrom: string | null;
  timing: RunTimingBreakdown;
  modelProfile: RunModelProfile;
  tokensContext: RunTokenContextProfile;
  budgets: BudgetEvaluation[];
  budgetExceeded: boolean;
  budgetWarn: boolean;
  stall: RunStallAssessment;
  repeatedTools: RepeatedToolFingerprint[];
  pollCallCount: number;
  anomalies: EfficiencyAnomaly[];
}

export interface BudgetsConfigDiagnostic {
  code:
    | 'file-not-found'
    | 'unreadable-file'
    | 'path-traversal-rejected'
    | 'symlink-rejected'
    | 'file-too-large'
    | 'malformed-json'
    | 'invalid-schema'
    | 'unsupported-field'
    | 'rule-limit-exceeded';
  severity: 'error' | 'warning';
  message: string;
}

export interface BudgetsSnapshot {
  mode:
    | 'default-advisory'
    | 'cli-config'
    | 'programmatic-config'
    | 'demo-synthetic'
    | 'config-error-fallback';
  enforced: false;
  configLoaded: boolean;
  defaults: {
    contextWarnTokens: number;
    contextHighTokens: number;
    roles: Record<Exclude<ModelTaskType, 'unmapped'>, { tokensSoft: number; wallTimeSoftMs: number }>;
  };
  overrideCounts: {
    projects: number;
    roles: number;
    tasks: number;
  };
  issues: BudgetsConfigDiagnostic[];
}

export interface EfficiencySummary {
  totalRuns: number;
  countedLeafRuns: number;
  excludedAggregateRuns: number;
  budgetExceededRuns: number;
  budgetWarnRuns: number;
  confirmedStallRuns: number;
  activeLongRunningRuns: number;
  repeatedToolRuns: number;
  excessivePollingRuns: number;
  repeatedCycleGroups: number;
  truncatedEventRuns: number;
  missingMetricsRuns: number;
  totalActiveInferenceMs: number | null;
  totalActiveToolWallMs: number | null;
  totalRetryWaitMs: number | null;
  totalUnknownMs: number | null;
  totalReportedCostUsd: number | null;
}

export interface EfficiencySnapshot {
  summary: EfficiencySummary;
  runs: RunEfficiencyRecord[];
  tasks: TaskEfficiencyRollup[];
  models: ModelComparisonRow[];
  budgets: BudgetsSnapshot;
  anomalies: EfficiencyAnomaly[];
  recommendations: EfficiencyRecommendation[];
  capabilities: RuntimeCapabilitiesSnapshot;
}

// ---- PCC-007 bridge/helper input types shared by budgets.ts, indexer.ts, demo.ts and
// efficiency-extractor.ts (exact shapes required by Writers 2/3/4) ----

export interface ExtractedStatusMeta {
  mode: 'single' | 'workflow' | 'unknown';
  revivedFrom: string | null;
  timeoutMs: number | null;
  deadlineAt: string | null;
  lastActivityAt: string | null;
  progressUpdatedAt: string | null;
  currentTool: string | null;
  currentToolStartedAt: string | null;
  activityState: 'active_long_running' | 'needs_attention' | null;
  requestedModel: string | null;
  launchModel: string | null;
  configuredThinking: string | null;
  thinkingCeiling: string | null;
  contextMode: 'fresh' | 'fork' | null;
  contextLimit: number | null;
  resolvedProvider: string | null;
  resolvedModelId: string | null;
  steeringRequested: number;
  steeringDelivered: number;
  steeringFailed: number;
  hasFanoutBudget: boolean;
}

export type TimeInterval = [number, number];

export interface ExtractedEventTelemetry {
  inferenceIntervals: TimeInterval[];
  toolIntervals: TimeInterval[];
  retryWaitIntervals: TimeInterval[];
  compactionIntervals: TimeInterval[];
  toolExecutionSumMs: number;
  verifiedToolCalls: number;
  longestToolCall: { tool: string; durationMs: number; isError: boolean } | null;
  streamStartLatenciesMs: number[];
  ttftSamplesMs: number[];
  verifiedAssistantTurns: number;
  verifiedAssistantOutputTokens: number;
  verifiedAssistantInferenceMs: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  eventCost: {
    totalUsd: number | null;
    inputUsd: number | null;
    outputUsd: number | null;
    cacheReadUsd: number | null;
    cacheWriteUsd: number | null;
  } | null;
  observedProvider: string | null;
  observedModelId: string | null;
  observedThinkingLevel: string | null;
  contextGrowthSeries: ContextGrowthPoint[];
  contextGrowthTruncated: boolean;
  toolUpdateCount: number;
  lastEventAt: string | null;
  lastToolUpdateAt: string | null;
  lastControlActivityState: 'active_long_running' | 'needs_attention' | null;
  repeatedTools: RepeatedToolFingerprint[];
  pollCallCount: number;
  autoRetryCount: number;
  compactionCount: number;
  intervalLimitReached: boolean;
}

export interface NormalizedBudgetsPolicy {
  mode: BudgetsSnapshot['mode'];
  source: BudgetEvaluation['source'];
  configLoaded: boolean;
  defaults: {
    contextWarnTokens: number;
    contextHighTokens: number;
    warnRatio: number;
    roles: Record<Exclude<ModelTaskType, 'unmapped'>, { tokensSoft: number; wallTimeSoftMs: number }>;
  };
  roles: Partial<Record<Exclude<ModelTaskType, 'unmapped'>, BudgetThresholdSet>>;
  projects: Record<string, BudgetThresholdSet>;
  tasks: Record<string, BudgetThresholdSet>;
  issues: BudgetsConfigDiagnostic[];
}

export interface QuotaDeltaSample {
  /** Legacy single-run form; prefer `runIds`. */
  runId?: string;
  /** Every run of one provider/model group that overlapped the reading interval. */
  runIds?: string[];
  provider?: string;
  model?: string;
  /** Observed change in used percentage points across the interval; null when a reset was detected. */
  sessionPctDelta: number | null;
  weeklyPctDelta: number | null;
  /** Used% decreased in either window: a delta across a reset is meaningless and is withheld. */
  resetDetected?: boolean;
  /** Distinct provider/model groups with at least one run overlapping the interval; > 1 means the delta is shared. */
  intervalGroups?: number;
  /** Reading pair that produced this sample (ISO-8601). */
  fromCheckedAt?: string;
  toCheckedAt?: string;
}
