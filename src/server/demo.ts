import { CONTRACT_VERSION, LIMITS, TASK_LIMITS } from '../shared/constants.js';
import { analyzeProjectTaskGraph } from '../shared/project-graph.js';
import type {
  EventMeta,
  RunState,
  RunV2,
  Snapshot,
  WorkflowGraph,
  TaskAcceptanceSummary,
  TaskDiagnosticIssue,
  TaskPriority,
  TaskProjectRecord,
  TaskProjectsSnapshot,
  TaskProjectStats,
  TaskRecord,
  TaskStatus,
} from '../shared/types.js';

const DEMO_SESSION_ID = '00000000-0000-4000-8000-0000000000d1';
const DEMO_MISSION_ID = 'mission-demo-1';

const DEMO_TASK_ACCEPTANCE: TaskAcceptanceSummary = {
  total: 3,
  passed: 3,
  failed: 0,
  pending: 0,
  notRun: 0,
  waived: 0,
};

function demoTask(
  id: string,
  title: string,
  priority: TaskPriority,
  status: TaskStatus,
  dependsOn: string[] = [],
  extra: Partial<TaskRecord> = {},
): TaskRecord {
  return {
    id,
    fileName: `${id}.json`,
    title,
    priority,
    status,
    dependsOn,
    resolvedDependsOn: [],
    missingDependsOn: [],
    dependents: [],
    agents: [],
    acceptance: status === 'done' ? DEMO_TASK_ACCEPTANCE : null,
    reviewResult: status === 'done' ? 'pass' : null,
    unsupportedFields: [],
    blocking: {
      isBlocked: false,
      reasons: [],
      unsatisfiedDependencyIds: [],
      missingDependencyIds: [],
      cycleDependencyIds: [],
    },
    correlatedMissions: [],
    ...extra,
  };
}

function demoProjectStats(tasks: TaskRecord[], issues: TaskDiagnosticIssue[]): TaskProjectStats {
  return {
    filesScanned: tasks.length,
    tasksLoaded: tasks.length,
    blockedTasks: tasks.filter((t) => t.blocking.isBlocked).length,
    missingDependencies: tasks.reduce((n, t) => n + t.missingDependsOn.length, 0),
    malformedFiles: 0,
    ignoredFiles: 0,
    issueCount: issues.length,
    bytesRead: 0,
    limited: false,
  };
}

/** Deterministic, timestamp-free synthetic taskProjects for demo mode (never touches disk). */
function demoTaskProjects(): TaskProjectsSnapshot {
  const proj1Raw = [
    demoTask('DEMO-001', 'Plan project task DAG', 'P0', 'done'),
    demoTask('DEMO-002', 'Implement read-only task loader', 'P1', 'done', ['DEMO-001']),
    demoTask('DEMO-003', 'Wire same-project mission correlation', 'P1', 'in_progress', ['DEMO-002']),
    demoTask('DEMO-004', 'Add dependency cycle detection', 'P2', 'blocked', ['DEMO-003']),
    demoTask('DEMO-005', 'Publish project dashboard', 'P2', 'backlog', ['DEMO-004']),
  ];
  const a1 = analyzeProjectTaskGraph(proj1Raw);
  const demo3 = a1.tasks.find((t) => t.id === 'DEMO-003');
  if (demo3) {
    demo3.correlatedMissions = [
      {
        missionId: DEMO_MISSION_ID,
        missionStatus: 'active',
        liveRunCount: 5,
        runCount: 5,
        evidence: ['mission-label'],
      },
    ];
  }
  const proj1: TaskProjectRecord = {
    id: 'demo-proj-1',
    name: 'Example-Project',
    projectRootConfigured: true,
    tasksDirExplicit: false,
    status: 'ok',
    tasks: a1.tasks,
    graph: a1.graph,
    issues: a1.issues,
    stats: demoProjectStats(a1.tasks, a1.issues),
    missionCorrelation: {
      status: 'correlated',
      sameProjectMissionCount: 1,
      correlatedMissionCount: 1,
      correlatedTaskCount: 1,
      uncorrelatedMissionIds: [],
    },
  };

  const proj2Raw = [
    demoTask('SHOW-001', 'Baseline showcase task', 'P1', 'done'),
    demoTask('SHOW-002', 'Demonstrate missing dependency', 'P2', 'ready', ['SHOW-001', 'SHOW-999'], {
      unsupportedFields: ['githubIssue'],
    }),
  ];
  const a2 = analyzeProjectTaskGraph(proj2Raw);
  const issues2: TaskDiagnosticIssue[] = [
    ...a2.issues,
    {
      code: 'unsupported-field',
      severity: 'warning',
      file: 'SHOW-002.json',
      taskId: 'SHOW-002',
      refId: null,
      message: 'Unrecognized task fields present',
    },
  ];
  const proj2: TaskProjectRecord = {
    id: 'demo-proj-2',
    name: 'Demo-Issues-Showcase',
    projectRootConfigured: true,
    tasksDirExplicit: false,
    status: 'degraded',
    tasks: a2.tasks,
    graph: a2.graph,
    issues: issues2,
    stats: demoProjectStats(a2.tasks, issues2),
    missionCorrelation: {
      status: 'no-project-missions',
      sameProjectMissionCount: 0,
      correlatedMissionCount: 0,
      correlatedTaskCount: 0,
      uncorrelatedMissionIds: [],
    },
  };

  return {
    configured: true,
    projects: [proj1, proj2],
    limits: { ...TASK_LIMITS },
    limited: false,
  };
}

type DemoSpec = [
  id: string,
  agent: string,
  model: string,
  thinking: string,
  state: RunState,
  durationMs: number | null,
  tokens: number | null,
  toolCount: number | null,
  turnCount: number | null,
  costUsd: number | null,
];

function countEvents(events: EventMeta[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of events) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return counts;
}

export function demo(now = Date.now()): Snapshot {
  const iso = (n: number): string => new Date(now - n).toISOString();

  const specs: DemoSpec[] = [
    ['planner', 'pcc-planner', 'zai/glm-5.4', 'max', 'completed', 84000, 18200, 6, 4, 0.042],
    [
      'domain',
      'pcc-backend',
      'ollama/deepseek-v4-pro:cloud',
      'off',
      'completed',
      222000,
      42800,
      14,
      8,
      null,
    ],
    [
      'data',
      'pcc-frontend',
      'zai/glm-5.4',
      'high',
      'running',
      258000,
      36400,
      22,
      11,
      0.088,
    ],
    ['qa', 'pcc-qa', 'zai/glm-5.3-flash', 'high', 'waiting', null, null, null, null, null],
    ['review', 'pcc-reviewer', 'zai/glm-5.4', 'max', 'waiting', null, null, null, null, null],
  ];

  const graph: WorkflowGraph = {
    nodes: specs.map(([id, agent, , , runState]) => ({
      id,
      label: agent,
      state: runState,
      runId: id,
    })),
    edges: [
      { source: 'planner', target: 'domain' },
      { source: 'planner', target: 'data' },
      { source: 'domain', target: 'qa' },
      { source: 'data', target: 'qa' },
      { source: 'qa', target: 'review' },
    ],
  };

  const workflowRuns: RunV2[] = specs.map(
    ([id, agent, model, thinking, runState, durationMs, tokens, toolCount, turnCount, costUsd]) => {
      const events: EventMeta[] = durationMs
        ? [
            { type: 'subagent.run.started', at: iso(durationMs + 2500), tool: null, state: null },
            { type: 'subagent.step.started', at: iso(durationMs + 2200), tool: null, state: null },
            { type: 'tool_execution_start', tool: 'read', at: iso(durationMs - 1000), state: null },
            { type: 'tool_execution_end', tool: 'read', at: iso(durationMs - 1500), state: null },
            {
              type: runState === 'completed' ? 'subagent.run.completed' : 'tool_execution_start',
              tool: runState === 'running' ? 'bash' : null,
              state: runState === 'completed' ? 'completed' : null,
              at: iso(1000),
            },
          ]
        : [];
      const inputTokens = tokens !== null ? Math.round(tokens * 0.72) : null;
      const outputTokens = tokens !== null && inputTokens !== null ? tokens - inputTokens : null;
      const isChild = id === 'domain' || id === 'data';
      return {
        id,
        sessionId: DEMO_SESSION_ID,
        agent,
        model,
        thinking,
        project: 'Example-Project',
        state: runState,
        startedAt: durationMs ? iso(durationMs + 3000) : null,
        updatedAt: iso(1000),
        endedAt: runState === 'completed' ? iso(3000) : null,
        durationMs,
        tokens,
        toolCount,
        turnCount,
        stepCount: 1,
        stale: false,
        graph: id === 'data' ? graph : null,
        parentRunId: isChild ? 'planner' : null,
        workflowKey: id,
        missionId: DEMO_MISSION_ID,
        parentPresent: isChild ? true : null,
        children:
          id === 'planner'
            ? [
                { runId: 'domain', agent: 'pcc-backend', state: 'completed', present: true },
                { runId: 'data', agent: 'pcc-frontend', state: 'running', present: true },
              ]
            : [],
        childSessionParentId: DEMO_SESSION_ID,
        reasons: {
          parent: isChild ? null : 'no-parent-recorded',
          mission: null,
          session: null,
          childSession: null,
        },
        processTerminal:
          runState === 'completed'
            ? { state: 'observed', exitCode: 0, observedAt: iso(2500) }
            : runState === 'running'
              ? { state: 'pending', exitCode: null, observedAt: null }
              : null,
        acceptance:
          runState === 'completed'
            ? {
                status: 'verified',
                evidenceStatus: 'verified',
                criteriaCount: 2,
                runtimeCheckCount: 2,
                verifyRunCount: 1,
              }
            : null,
        exitCode: runState === 'completed' ? 0 : null,
        timedOut: false,
        tokenBreakdown:
          tokens !== null
            ? {
                input: inputTokens,
                output: outputTokens,
                window: Math.round(tokens * 0.6),
                windowPeak: Math.round(tokens * 0.65),
              }
            : null,
        cost:
          costUsd !== null
            ? { costUsd, inputTokens, outputTokens }
            : null,
        events,
        eventCounts: countEvents(events),
        eventsIndexed: events.length,
        invalidEvents: 0,
        oversizeEvents: 0,
        eventsTruncated: false,
        summary: { status: 'withheld', reason: 'summaries-disabled', fields: {} },
      };
    },
  );

  // Standalone run with no recorded workflowGraph to demonstrate honest missing-data state.
  const soloEvents: EventMeta[] = [
    { type: 'subagent.run.started', at: iso(45000), tool: null, state: null },
    { type: 'tool_execution_start', at: iso(42000), tool: 'grep', state: null },
    { type: 'tool_execution_end', at: iso(41000), tool: 'grep', state: null },
    { type: 'subagent.run.completed', at: iso(35000), tool: null, state: 'completed' },
  ];
  const soloRun: RunV2 = {
    id: 'audit-solo',
    sessionId: DEMO_SESSION_ID,
    agent: 'pcc-observability',
    model: 'ollama/deepseek-v4-pro:cloud',
    thinking: 'off',
    project: 'Example-Project',
    state: 'completed',
    startedAt: iso(46000),
    updatedAt: iso(35000),
    endedAt: iso(35000),
    durationMs: 11000,
    tokens: 4100,
    toolCount: 1,
    turnCount: 2,
    stepCount: 1,
    stale: false,
    graph: null,
    parentRunId: null,
    workflowKey: null,
    missionId: null,
    parentPresent: null,
    children: [],
    childSessionParentId: null,
    reasons: {
      parent: 'no-parent-recorded',
      mission: 'no-mission-pointer',
      session: null,
      childSession: 'no-child-session-file',
    },
    processTerminal: { state: 'observed', exitCode: 0, observedAt: iso(34800) },
    acceptance: {
      status: 'attested',
      evidenceStatus: 'attested',
      criteriaCount: 1,
      runtimeCheckCount: 0,
      verifyRunCount: 0,
    },
    exitCode: 0,
    timedOut: false,
    tokenBreakdown: { input: 3100, output: 1000, window: 2800, windowPeak: 3200 },
    cost: null,
    events: soloEvents,
    eventCounts: countEvents(soloEvents),
    eventsIndexed: soloEvents.length,
    invalidEvents: 0,
    oversizeEvents: 0,
    eventsTruncated: false,
    summary: { status: 'withheld', reason: 'summaries-disabled', fields: {} },
  };

  const runs = [...workflowRuns, soloRun];
  const workflowRunIds = workflowRuns.map((r) => r.id).sort();

  return {
    mode: 'demo',
    contractVersion: CONTRACT_VERSION,
    collectedAt: iso(0),
    runs,
    sessions: [
      {
        id: DEMO_SESSION_ID,
        startedAt: iso(300000),
        project: 'Example-Project',
        parentSessionId: null,
        accessible: true,
        runIds: runs.map((r) => r.id).sort(),
        runCount: runs.length,
        firstRunAt: iso(261000),
        lastRunAt: iso(1000),
        entryCounts: null,
        customTypeCounts: null,
        messageRoles: null,
        modelChanges: null,
        thinkingLevel: null,
        lastEntryAt: null,
        goalIds: null,
        scan: {
          enabled: false,
          bytesRead: 0,
          bytesTotal: 4096,
          complete: null,
          skippedLines: 0,
          invalidLines: 0,
        },
      },
    ],
    missions: [
      {
        id: DEMO_MISSION_ID,
        status: 'active',
        project: 'Example-Project',
        createdAt: iso(295000),
        updatedAt: iso(1000),
        runIds: workflowRunIds,
        runCount: workflowRunIds.length,
        workflowChildCount: 2,
        decisionCount: 1,
        receiptCount: 2,
        artifactCount: 4,
        usageTokens: 97400,
        record: 'present',
        liveRunIds: workflowRunIds,
        summary: { status: 'withheld', reason: 'summaries-disabled', fields: {} },
      },
    ],
    goals: [
      {
        sessionId: DEMO_SESSION_ID,
        goalId: 'goal-demo-1',
        slug: 'dashboard-execution-dag',
        status: 'active',
        phase: 'implement',
        tokensUsed: 97400,
        budget: null,
        timeStartedAt: iso(290000),
        criterionCount: 5,
        summary: { status: 'withheld', reason: 'summaries-disabled', fields: {} },
      },
    ],
    diagnostics: { roots: 0, scanned: runs.length, unreadable: 0, statusless: 0, limited: false },
    index: {
      statusReads: 0,
      pointerReads: 0,
      headerReads: 0,
      recordReads: 0,
      eventBytesRead: 0,
      sessionBytesRead: 0,
      truncations: 0,
      limited: false,
      limits: { ...LIMITS },
      runsLive: runs.length,
      runsDuplicated: 0,
      missing: [],
      missingCount: 0,
      missionRecords: 1,
      sessionScan: false,
      summaries: false,
      sessionsRootConfigured: false,
      missionsRootConfigured: false,
    },
    quota: {
      sessionUsedPercent: 12.5,
      weeklyUsedPercent: 4.2,
      purchasedCreditUsd: 5.0,
      source: 'demo',
    },
    taskProjects: demoTaskProjects(),
  };
}

/** Deterministic synthetic snapshot with a cyclic workflowGraph for unit and E2E tests. */
export function demoCyclicSnapshot(now = Date.now()): Snapshot {
  const snap = demo(now);
  const cyclicGraph: WorkflowGraph = {
    nodes: [
      { id: 'step-a', label: 'pcc-backend', state: 'running', runId: 'domain' },
      { id: 'step-b', label: 'pcc-frontend', state: 'waiting', runId: 'data' },
      { id: 'step-c', label: 'pcc-qa', state: 'waiting', runId: 'qa' },
    ],
    edges: [
      { source: 'step-a', target: 'step-b' },
      { source: 'step-b', target: 'step-c' },
      { source: 'step-c', target: 'step-a' },
    ],
  };
  const target = snap.runs.find((r) => r.id === 'data');
  if (target) target.graph = cyclicGraph;
  return snap;
}

/** Deterministic synthetic snapshot with zero recorded workflowGraphs for unit and E2E tests. */
export function demoMissingGraphSnapshot(now = Date.now()): Snapshot {
  const snap = demo(now);
  for (const run of snap.runs) run.graph = null;
  return snap;
}
