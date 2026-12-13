import type { CONTRACT_VERSION, LIMITS } from './constants.js';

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
