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
