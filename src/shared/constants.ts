import type { RuntimeCapability } from './types.js';

export const CONTRACT_VERSION = 2 as const;

export const REASONS = Object.freeze({
  parent: ['no-parent-recorded', 'parent-not-in-live-set'] as const,
  mission: [
    'no-mission-pointer',
    'mission-pointer-outside-root',
    'mission-unreadable',
    'mission-invalid',
    'mission-not-found',
  ] as const,
  session: [
    'no-session-id',
    'session-id-not-uuid-form',
    'session-outside-root',
    'session-unreadable',
    'session-not-found',
    'session-link-mismatch',
  ] as const,
  childSession: [
    'no-child-session-file',
    'child-session-outside-root',
    'child-session-not-found',
    'child-session-unreadable',
    'child-header-invalid',
    'parent-session-not-uuid-form',
  ] as const,
});

export const LIMITS = Object.freeze({
  statusBytes: 1048576,
  pointerBytes: 65536,
  missionBytes: 1048576,
  headerBytes: 65536,
  eventTailBytes: 65536,
  eventChunkBytes: 1048576,
  eventLineBytes: 1048576,
  sessionChunkBytes: 262144,
  sessionLineBytes: 4194304,
  updateBytes: 4194304,
  maxRuns: 250,
  maxSessions: 250,
  maxMissions: 250,
  maxGoals: 200,
  maxMissing: 500,
  eventRing: 80,
  maxTypes: 128,
  maxModelChanges: 20,
});

// ---- PCC-008: directory-listing cap, applied AFTER the pi-subagents-* name filter. Not part of LIMITS:
// index.limits keeps its documented shape. ----

export const DIR_LISTING_CAP = 3000;

export const HISTORY_VERSION = 1 as const;

export const HISTORY_DEFAULTS = Object.freeze({
  days: 30,
  maxRecords: 20000,
  sweepEveryMs: 3600000,
  file: 'history.jsonl',
  maxBytes: 67108864,
});

export const HISTORY_FIELDS = Object.freeze([
  'v',
  'at',
  'runId',
  'artifact',
  'agent',
  'project',
  'startedAt',
  'state',
  'stale',
  'tokens',
  'toolCount',
  'turnCount',
  'durationMs',
  'endedAt',
  'model',
  'thinking',
  'stepCount',
  'acceptance',
  'parentRunId',
  'workflowKey',
  'sessionId',
  'missionId',
] as const);

export const HISTORY_TRIGGERS = Object.freeze([
  'state',
  'stale',
  'model',
  'thinking',
  'endedAt',
  'stepCount',
  'acceptance',
  'parentRunId',
  'workflowKey',
  'sessionId',
  'missionId',
  'artifact',
] as const);

export const TASK_STATUSES = Object.freeze([
  'backlog',
  'ready',
  'in_progress',
  'qa',
  'review',
  'blocked',
  'done',
] as const);

export const TASK_PRIORITIES = Object.freeze(['P0', 'P1', 'P2', 'P3'] as const);

export const TASK_LIMITS = Object.freeze({
  maxProjects: 32,
  maxEntriesPerDir: 500,
  maxTaskFilesPerProject: 250,
  maxTaskFileBytes: 262144,
  maxProjectBytes: 4194304,
  maxDepsPerTask: 64,
  maxIssuesPerProject: 200,
  maxCycleTraces: 16,
  maxAgentsPerTask: 32,
  maxAcceptancePerTask: 64,
});

// ---- PCC-007: additive efficiency/budget constants (Contract v2; do not touch LIMITS) ----

export const BUDGET_LIMITS = Object.freeze({
  maxFileBytes: 65536,
  maxProjectRules: 64,
  maxRoleRules: 32,
  maxTaskRules: 250,
  maxIssues: 64,
  maxTokensThreshold: 100_000_000,
  minWallTimeMs: 1_000,
  maxWallTimeMs: 86_400_000,
});

export const EFFICIENCY_LIMITS = Object.freeze({
  maxContextSeriesPoints: 64,
  maxRepeatedToolsPerRun: 12,
  maxAnomaliesPerRun: 16,
  maxRecommendations: 24,
  maxTrackedFingerprints: 512,
  maxIntervalsPerRun: 2048,
  maxFingerprintCanonicalBytes: 16384,
  maxFingerprintDepth: 6,
});

export const DEFAULT_SOFT_BUDGETS = Object.freeze({
  contextWarnTokens: 32_000,
  contextHighTokens: 64_000,
  warnRatio: 0.8,
  roles: Object.freeze({
    parent: Object.freeze({ tokensSoft: 15_000, wallTimeSoftMs: 300_000 }),
    planner: Object.freeze({ tokensSoft: 25_000, wallTimeSoftMs: 300_000 }),
    design: Object.freeze({ tokensSoft: 40_000, wallTimeSoftMs: 600_000 }),
    implementation: Object.freeze({ tokensSoft: 60_000, wallTimeSoftMs: 1_800_000 }),
    qa: Object.freeze({ tokensSoft: 30_000, wallTimeSoftMs: 600_000 }),
    reviewer: Object.freeze({ tokensSoft: 40_000, wallTimeSoftMs: 900_000 }),
  }),
});

// ---- PCC-005: read-only Ollama Legacy balance (advisory display only; mirrors the procedural orchestration policy) ----

export const QUOTA_LEGACY_USED_THRESHOLD_PCT = 80;

export const ANOMALY_DEFAULTS = Object.freeze({
  staleSuspectMs: 120_000,
  confirmedStallMs: 300_000,
  longRunningToolThresholdMs: 30_000,
  longRunningMaxQuietMs: 900_000,
  excessivePollingCount: 6,
  repeatedToolThreshold: 3,
  repeatedToolCriticalThreshold: 6,
  repeatedCycleLimit: 2,
  highRetryWaitSharePct: 15,
  smallSampleThreshold: 3,
});

// Static verified capability baseline anchored to Pi 1.10.0 / pi-subagents 0.90.0. Read-only
// PCC v1 exposes zero mutating controls; capabilities listed `supported: false` must never be
// claimed as available. `observedCount` starts at 0 (static catalog; Writers 3/4 may enrich it).
export const RUNTIME_CAPABILITIES_CATALOG = Object.freeze<RuntimeCapability[]>([
  {
    id: 'timeoutMs',
    label: 'Run-level wall-time deadline',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Hard run-level wall-time deadline set at launch.',
  },
  {
    id: 'toolTimeoutMs',
    label: 'Per-tool-call deadline',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Per-tool-call deadline (5m default for fast built-ins; long tools emit active_long_running).',
  },
  {
    id: 'checkpointBeforeDeadlineMs',
    label: 'Pre-deadline checkpoint steer',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Best-effort pre-deadline checkpoint steer on async single-agent runs.',
  },
  {
    id: 'toolBudget',
    label: 'Read/search tool cap',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Read/search soft/hard tool cap (avoid tight caps on mutation workers).',
  },
  {
    id: 'usageBudget-root-launch-gate',
    label: 'Root usage budget launch gate',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Root-only soft status / hard gate on subsequent child launches; does not kill active children.',
  },
  {
    id: 'context-fresh-or-fork',
    label: 'Fresh-or-fork context',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'context: fresh | fork with forkContextMode full | pruned (64 KiB pruned fork).',
  },
  {
    id: 'model-override-on-launch',
    label: 'Model/thinking override on launch',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'model / provider:id:thinking override on new launches plus agentOverrides/modelScope.',
  },
  {
    id: 'subagent-run-controls',
    label: 'Subagent run controls',
    supported: true,
    scope: 'runtime-active',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Explicit Pi-side steer / interrupt / stop / resume (not exposed in PCC v1).',
  },
  {
    id: 'event-driven-async-completion',
    label: 'Event-driven async completion',
    supported: true,
    scope: 'runtime-active',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Native async completion notices plus bg_wait({ nonBlocking: true }).',
  },
  {
    id: 'parallel-workflow-and-worktree',
    label: 'Parallel workflow and worktree',
    supported: true,
    scope: 'runtime-launch',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'workflow: parallel / runs.lanes plus worktree: true (clean git checkout required).',
  },
  {
    id: 'session-compaction',
    label: 'Session compaction',
    supported: true,
    scope: 'runtime-active',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Pi /compact and auto_compaction.',
  },
  {
    id: 'pcc-read-only-no-mutations',
    label: 'Read-only observability (no mutations)',
    supported: false,
    scope: 'unsupported-in-pcc-v1',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'PCC v1 exposes zero mutating HTTP endpoints or control actions.',
  },
  {
    id: 'mid-run-model-switch',
    label: 'Mid-run model/thinking switch',
    supported: false,
    scope: 'unsupported-in-pcc-v1',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Cannot switch model/thinking on active or resumed child (resume locks stored agent/model/tools).',
  },
  {
    id: 'mid-run-hard-token-kill',
    label: 'Mid-run hard token kill',
    supported: false,
    scope: 'unsupported-in-pcc-v1',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'usageBudget.hard gates later launches only; no automatic active-child kill.',
  },
  {
    id: 'cross-process-ollama-quota-enforcement',
    label: 'Cross-process quota enforcement',
    supported: false,
    scope: 'procedural-only',
    source: 'verified-catalog',
    observedCount: 0,
    notes:
      'Procedural via ollama-balance.mjs; PCC-005 adds a live read-only balance adapter, still no cross-process enforcement.',
  },
  {
    id: 'automatic-fix-review-cycle-cap',
    label: 'Automatic fix/review cycle cap',
    supported: false,
    scope: 'procedural-only',
    source: 'verified-catalog',
    observedCount: 0,
    notes: 'Pi auto_retry covers transient API errors only; <=2 fix/QA/review cycle cap is procedural today.',
  },
]);
