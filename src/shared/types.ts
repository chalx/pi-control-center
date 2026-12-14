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

export interface Diagnostics {
  roots: number;
  scanned: number;
  unreadable: number;
  statusless: number;
  limited: boolean;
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

export interface QuotaInfo {
  sessionUsedPercent: number;
  weeklyUsedPercent: number;
  purchasedCreditUsd: number;
  source: 'demo' | string;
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
