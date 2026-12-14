import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  analyzeEfficiencySnapshot,
  createDefaultBudgetsPolicy,
} from '../dist/shared/efficiency.js';
import { validateBudgetsInput, createBudgetsLoader, loadBudgetsConfig } from '../dist/server/budgets.js';
import {
  canonicalizeArgsForHash,
  createEventEfficiencyAccumulator,
  extractStatusEfficiencyMeta,
} from '../dist/server/efficiency-extractor.js';

const T0 = 1760000000000;
const iso = (ms) => new Date(ms).toISOString();

// Regression coverage for every blocking finding of the independent PCC-007 review round 1
// (`pcc-reviewer` run 6a90f49d) plus its non-blocking notes. Every value is synthetic.

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-1: budgets schema validation bypass + prototype pollution
// ---------------------------------------------------------------------------------------------------------------------

test('BLOCKER-1: validateThresholdPair validates every pair even after an earlier pair failed', () => {
  // tokensWarn > tokensSoft AND contextWarnTokens > contextHighTokens on the same rule: both must be nulled.
  const policy = validateBudgetsInput(
    {
      roles: {
        implementation: { tokensWarn: 100000, tokensSoft: 90000, contextWarnTokens: 70000, contextHighTokens: 65000 },
      },
    },
    'cli-config',
    'cli-config',
  );
  const impl = policy.roles.implementation;
  assert.equal(impl.tokensWarn, null);
  assert.equal(impl.tokensSoft, null);
  assert.equal(impl.contextWarnTokens, null);
  assert.equal(impl.contextHighTokens, null);
  // Negative / out-of-range wall-time on a rule whose token pair also failed is still validated.
  const policy2 = validateBudgetsInput(
    { roles: { qa: { tokensWarn: 5, tokensSoft: 1, wallTimeSoftMs: -50 } } },
    'cli-config',
    'cli-config',
  );
  assert.equal(policy2.roles.qa.tokensWarn, null);
  assert.equal(policy2.roles.qa.wallTimeSoftMs, null);
  assert.equal(policy2.roles.qa.wallTimeWarnMs, null);
});

test('BLOCKER-1: a partial defaults block cannot make contextWarn exceed contextHigh', () => {
  const policy = validateBudgetsInput({ defaults: { contextWarnTokens: 90000 } }, 'cli-config', 'cli-config');
  // Defaults stay at the safe advisory values (32k warn / 64k high) because 90k > 64k.
  assert.equal(policy.defaults.contextWarnTokens, 32000);
  assert.equal(policy.defaults.contextHighTokens, 64000);
  assert.ok(policy.issues.some((i) => i.code === 'invalid-schema'));
});

test('BLOCKER-1: __proto__, constructor and prototype keys are rejected and never pollute prototypes', () => {
  const raw = JSON.parse(
    '{"projects":{"__proto__":{"tokensSoft":1},"constructor":{"tokensSoft":2},"prototype":{"tokensSoft":3}},"tasks":{"__proto__":{"tokensSoft":1},"constructor":{"tokensSoft":2}}}',
  );
  const policy = validateBudgetsInput(raw, 'cli-config', 'cli-config');
  assert.equal(Object.getPrototypeOf(policy.projects), null);
  assert.equal(Object.getPrototypeOf(policy.tasks), null);
  assert.equal(Object.getPrototypeOf(policy.roles), null);
  assert.equal({}.tokensSoft, undefined, 'Object.prototype must stay clean');
  assert.equal(Object.keys(policy.projects).length, 0);
  assert.equal(Object.keys(policy.tasks).length, 0);
  const issues = policy.issues.filter((i) => ['invalid-schema', 'unsupported-field'].includes(i.code));
  assert.ok(issues.length >= 5);
  for (const i of issues) assert.ok(!i.message.includes('__proto__') && !i.message.includes('constructor'));
});

test('BLOCKER-1 NB: non-numeric threshold values emit a diagnostic instead of being silently dropped', () => {
  const policy = validateBudgetsInput({ roles: { qa: { tokensSoft: 'lots' } } }, 'cli-config', 'cli-config');
  // The rule is kept as an empty (all-null) threshold set: nothing is applied, and the owner is told.
  assert.deepEqual({ ...policy.roles.qa }, {});
  assert.ok(policy.issues.some((i) => i.code === 'invalid-schema' && i.severity === 'warning'));
});

test('BLOCKER-1 NB: createBudgetsLoader reports readPerformed honestly and stat-cache invalidates on symlink swap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pcc-eff-rev-'));
  try {
    const file = join(dir, 'budgets.json');
    await writeFile(file, JSON.stringify({ roles: { qa: { tokensSoft: 1000 } } }));
    let reads = 0;
    const realOpen = await import('node:fs/promises');
    void realOpen;
    const loader = createBudgetsLoader({ budgetsFile: file, stat: async (p) => {
      const st = await (await import('node:fs/promises')).lstat(p);
      return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
    } });
    const first = await loader.load();
    assert.equal(first.readPerformed, true);
    reads += 1;
    const second = await loader.load();
    assert.equal(second.readPerformed, false);
    assert.equal(second.policy, first.policy);
    // Modify the file: size/mtime change => reload.
    await writeFile(file, JSON.stringify({ roles: { qa: { tokensSoft: 2000 } } }));
    const third = await loader.load();
    assert.equal(third.readPerformed, true);
    assert.equal(third.policy.roles.qa.tokensSoft, 2000);
    // Swap the file for a symlink: stat returns null => fresh load => symlink-rejected fallback.
    await rm(file);
    await symlink(join(dir, 'missing-target.json'), file);
    const fourth = await loader.load();
    assert.equal(fourth.readPerformed, true);
    assert.equal(fourth.policy.mode, 'config-error-fallback');
    assert.ok(fourth.policy.issues.some((i) => i.code === 'symlink-rejected' || i.code === 'unreadable-file'));
    void reads;
    // demoMode / programmatic / no-file never read disk.
    const demo = createBudgetsLoader({ demoMode: true });
    assert.equal((await demo.load()).readPerformed, false);
    const prog = createBudgetsLoader({ budgets: { roles: { qa: { tokensSoft: 5 } } } });
    assert.equal((await prog.load()).readPerformed, false);
    const none = createBudgetsLoader({});
    assert.equal((await none.load()).readPerformed, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('BLOCKER-1 NB: section-level type errors fall back to config-error-fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pcc-eff-rev-'));
  try {
    const file = join(dir, 'budgets.json');
    await writeFile(file, JSON.stringify({ roles: 'bad', projects: [] }));
    const policy = await loadBudgetsConfig({ budgetsFile: file });
    assert.equal(policy.mode, 'config-error-fallback');
    assert.equal(policy.configLoaded, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-2: tool_execution_update concurrency, toolCallId matching, interval caps
// ---------------------------------------------------------------------------------------------------------------------

test('BLOCKER-2: tool_execution_update heartbeats never fabricate parallel tools and stay within the run interval cap', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({ type: 'tool_execution_start', toolName: 'bash', args: { command: 'PRIVATE x' }, observedAt: T0, toolCallId: 'c1' });
  for (let i = 1; i <= 3000; i += 1) {
    acc.ingest({ type: 'tool_execution_update', toolName: 'bash', observedAt: T0 + i * 1000, toolCallId: 'c1' });
  }
  const t = acc.telemetry;
  assert.equal(t.toolUpdateCount, 3000);
  assert.equal(t.toolIntervals.length, 1, 'one open-tool interval, not one per update');
  assert.equal(t.toolIntervals[0][1], T0 + 3000 * 1000, 'extends to the last heartbeat');
  assert.equal(t.intervalLimitReached, false, 'heartbeats do not consume the interval budget');
  acc.ingest({ type: 'tool_execution_end', toolName: 'bash', observedAt: T0 + 3001 * 1000, toolCallId: 'c1', durationMs: 3001000 });
  const t2 = acc.telemetry;
  assert.deepEqual(t2.toolIntervals, [[T0, T0 + 3001 * 1000]]);
  assert.equal(t2.verifiedToolCalls, 1);
  assert.equal(t2.toolExecutionSumMs, 3001000);
});

test('BLOCKER-2: parallel same-tool calls completing out of start order are attributed by toolCallId', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({ type: 'tool_execution_start', toolName: 'read', args: { path: 'PRIVATE a' }, observedAt: T0, toolCallId: 'a' });
  acc.ingest({ type: 'tool_execution_start', toolName: 'read', args: { path: 'PRIVATE b' }, observedAt: T0 + 10, toolCallId: 'b' });
  // b finishes first (short), a finishes later (long, error).
  acc.ingest({ type: 'tool_execution_end', toolName: 'read', observedAt: T0 + 110, toolCallId: 'b', durationMs: 100, isError: false });
  acc.ingest({ type: 'tool_execution_end', toolName: 'read', observedAt: T0 + 5010, toolCallId: 'a', durationMs: 5010, isError: true });
  const t = acc.telemetry;
  // Intervals are stored in completion order (b finished first); sort for a stable assertion.
  assert.deepEqual([...t.toolIntervals].sort((x, y) => x[0] - y[0]), [[T0, T0 + 5010], [T0 + 10, T0 + 110]]);
  assert.equal(t.verifiedToolCalls, 2);
  assert.equal(t.longestToolCall.durationMs, 5010);
  assert.equal(t.longestToolCall.isError, true);
  // Each fingerprint keeps its own count; the error is attributed to a's fingerprint only.
  assert.equal(t.repeatedTools.length, 2);
  const errored = t.repeatedTools.filter((f) => f.errorCount === 1);
  assert.equal(errored.length, 1);
  assert.equal(t.repeatedTools.find((f) => f.errorCount === 0).count, 1);
});

test('BLOCKER-2: every interval array and latency sample array is capped by maxIntervalsPerRun', async () => {
  const { EFFICIENCY_LIMITS } = await import('../dist/shared/constants.js');
  const cap = EFFICIENCY_LIMITS.maxIntervalsPerRun;
  const acc = createEventEfficiencyAccumulator();
  for (let i = 0; i < cap + 500; i += 1) {
    acc.ingest({ type: 'message_start', message: { role: 'assistant', timestamp: iso(T0 + i * 10) }, observedAt: T0 + i * 10 + 5 });
    acc.ingest({ type: 'message_end', message: { role: 'assistant' }, usage: { durationMs: 5, output: 1 }, observedAt: T0 + i * 10 + 10 });
  }
  const t = acc.telemetry;
  assert.equal(t.inferenceIntervals.length, cap);
  assert.ok(t.streamStartLatenciesMs.length <= cap);
  assert.equal(t.intervalLimitReached, true);
});

test('BLOCKER-2 / NB-3: an unclosed auto_retry_start contributes its delayMs as retry wait', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({ type: 'auto_retry_start', attempt: 1, delayMs: 4000, maxAttempts: 3, observedAt: T0 });
  const t = acc.telemetry;
  assert.deepEqual(t.retryWaitIntervals, [[T0, T0 + 4000]]);
  assert.equal(t.autoRetryCount, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-3: real Pi / pi-subagents event and status schema
// ---------------------------------------------------------------------------------------------------------------------

test('BLOCKER-3: polling is counted from real tool_execution_start events (bg_wait, subagent_status, subagent{action})', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({ type: 'tool_execution_start', toolName: 'bg_wait', args: { timeoutMs: 1000 }, observedAt: T0, toolCallId: 'p1' });
  acc.ingest({ type: 'tool_execution_start', toolName: 'subagent_status', args: { id: 'PRIVATE-run' }, observedAt: T0 + 1, toolCallId: 'p2' });
  acc.ingest({ type: 'tool_execution_start', toolName: 'subagent', args: { action: 'status' }, observedAt: T0 + 2, toolCallId: 'p3' });
  acc.ingest({ type: 'tool_execution_start', toolName: 'subagent', args: { action: 'STOP' }, observedAt: T0 + 3, toolCallId: 'p4' });
  acc.ingest({ type: 'tool_execution_start', toolName: 'subagent', args: { action: 'run', task: 'PRIVATE' }, observedAt: T0 + 4, toolCallId: 'p5' });
  acc.ingest({ type: 'tool_execution_start', toolName: 'read', args: { path: 'PRIVATE' }, observedAt: T0 + 5, toolCallId: 'r1' });
  const t = acc.telemetry;
  assert.equal(t.pollCallCount, 3, 'status/list/poll/wait actions only; never run/stop or ordinary tools');
  assert.ok(!JSON.stringify(t).includes('PRIVATE'));
});

test('BLOCKER-3: subagent.control event.type carries the activity state', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({
    type: 'subagent.control',
    event: { type: 'active_long_running', ts: T0, runId: 'fx', message: 'PRIVATE-NOTICE', reason: 'long' },
    channels: ['fx'],
    noticeText: 'PRIVATE-NOTICE',
  });
  assert.equal(acc.telemetry.lastControlActivityState, 'active_long_running');
  acc.ingest({ type: 'subagent.control', event: { type: 'needs_attention', ts: T0 + 1 }, noticeText: 'PRIVATE-NOTICE' });
  assert.equal(acc.telemetry.lastControlActivityState, 'needs_attention');
  acc.ingest({ type: 'subagent.control', event: { type: 'something-else', ts: T0 + 2 }, noticeText: 'PRIVATE-NOTICE' });
  assert.equal(acc.telemetry.lastControlActivityState, 'needs_attention', 'unknown control types never overwrite');
  assert.ok(!JSON.stringify(acc.telemetry).includes('PRIVATE'));
});

test('BLOCKER-3: real status.json `steering` counts are read (never `recent`)', () => {
  const meta = extractStatusEfficiencyMeta({
    runId: 'x',
    mode: 'single',
    steering: { requested: 3, scheduled: 1, pending: 0, delivered: 2, failed: 1, recovered: 0, recent: ['PRIVATE-STEER'] },
    steps: [{ agent: 'a' }],
  });
  assert.equal(meta.steeringRequested, 3);
  assert.equal(meta.steeringDelivered, 2);
  assert.equal(meta.steeringFailed, 1);
  assert.ok(!JSON.stringify(meta).includes('PRIVATE'));
});

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-4: multi-turn accumulation, usage-level provider/model/thinking, non-negative cost
// ---------------------------------------------------------------------------------------------------------------------

test('BLOCKER-4: multi-turn assistant usage is summed and never wiped by a non-cached turn', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({
    type: 'message_end',
    message: { role: 'assistant' },
    usage: { input: 1000, output: 100, cacheRead: 500, cacheWrite: 50, reasoning: 20, cost: { total: 0.01, input: 0.004, output: 0.006 }, provider: 'zai', model: 'glm-5.4', thinkingLevel: 'high', durationMs: 1000 },
    observedAt: T0 + 1000,
  });
  acc.ingest({
    type: 'message_end',
    message: { role: 'assistant' },
    usage: { input: 2000, output: 300, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: { total: 0.02 }, durationMs: 2000 },
    observedAt: T0 + 4000,
  });
  // A toolResult message carrying usage must not contribute to assistant totals.
  acc.ingest({ type: 'message_end', message: { role: 'toolResult' }, usage: { output: 9999 }, observedAt: T0 + 4001 });
  const t = acc.telemetry;
  assert.equal(t.cacheReadTokens, 500);
  assert.equal(t.cacheWriteTokens, 50);
  assert.equal(t.reasoningTokens, 20);
  assert.equal(t.verifiedAssistantOutputTokens, 400);
  assert.equal(t.verifiedAssistantTurns, 2);
  assert.equal(t.eventCost.totalUsd, 0.03);
  assert.equal(t.eventCost.inputUsd, 0.004);
  assert.equal(t.eventCost.outputUsd, 0.006);
  assert.equal(t.observedProvider, 'zai');
  assert.equal(t.observedModelId, 'glm-5.4');
  assert.equal(t.observedThinkingLevel, 'high');
});

test('BLOCKER-4: negative cost values are ignored (never signed)', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({ type: 'message_end', message: { role: 'assistant' }, usage: { cost: { total: -5, input: -1 }, durationMs: 10 }, observedAt: T0 + 10 });
  const t = acc.telemetry;
  assert.equal(t.eventCost, null);
});

test('BLOCKER-4: observed (provider, model) is resolved as one coherent pair', () => {
  const base = {
    id: 'r', sessionId: null, agent: 'pcc-backend', model: 'zai/glm-5.4', thinking: 'high', project: 'P', state: 'completed',
    startedAt: iso(T0), updatedAt: iso(T0 + 1000), endedAt: iso(T0 + 1000), durationMs: 1000, tokens: 10, toolCount: 0, turnCount: 1,
    stepCount: 1, graph: null, events: [], stale: false, parentRunId: null, workflowKey: null, missionId: null, parentPresent: null,
    children: [], childSessionParentId: null, reasons: {}, processTerminal: null, acceptance: null, exitCode: null, timedOut: null,
    tokenBreakdown: null, cost: null, eventCounts: {}, eventsIndexed: 2, invalidEvents: 0, oversizeEvents: 0, eventsTruncated: false,
    summary: { status: 'unavailable', reason: 'x', fields: {} },
  };
  // Telemetry has only a provider (no model): the pair must NOT be mixed with the status.json model.
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [base],
    statusMetaByRunId: new Map([['r', { ...extractStatusEfficiencyMeta({ steps: [{ resolvedModel: { provider: 'ollama', model: 'minimax-m3:cloud' }, requestedModel: 'zai/glm-5.4', launchModel: 'zai/glm-5.4:high' }] }) }]]),
    eventTelemetryByRunId: new Map([['r', {
      inferenceIntervals: [], toolIntervals: [], retryWaitIntervals: [], compactionIntervals: [], toolExecutionSumMs: 0, verifiedToolCalls: 0,
      longestToolCall: null, streamStartLatenciesMs: [], ttftSamplesMs: [], verifiedAssistantTurns: 0, verifiedAssistantOutputTokens: 0,
      verifiedAssistantInferenceMs: 0, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, eventCost: null,
      observedProvider: 'zai', observedModelId: null, observedThinkingLevel: null, contextGrowthSeries: [], contextGrowthTruncated: false,
      toolUpdateCount: 0, lastEventAt: null, lastToolUpdateAt: null, lastControlActivityState: null, repeatedTools: [], pollCallCount: 0,
      autoRetryCount: 0, compactionCount: 0, intervalLimitReached: false,
    }]]),
    budgetsPolicy: createDefaultBudgetsPolicy(),
    nowMs: T0 + 5000,
  });
  const mp = snap.runs[0].modelProfile;
  assert.equal(mp.observed.provider, 'ollama');
  assert.equal(mp.observed.model, 'minimax-m3:cloud');
  assert.equal(mp.observed.fullModel, 'ollama/minimax-m3:cloud');
  assert.equal(mp.observed.modelChanged, true);
});

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-5: warnRatio on configured rules + task-aggregate budgets
// ---------------------------------------------------------------------------------------------------------------------

function runFixture(over = {}) {
  return {
    id: 'run-1', sessionId: null, agent: 'pcc-backend', model: 'zai/glm-5.4', thinking: 'high', project: 'P', state: 'completed',
    startedAt: iso(T0), updatedAt: iso(T0 + 1000000), endedAt: iso(T0 + 1000000), durationMs: 1000000, tokens: 1000, toolCount: 1,
    turnCount: 1, stepCount: 1, graph: null, events: [], stale: false, parentRunId: null, workflowKey: null, missionId: null,
    parentPresent: null, children: [], childSessionParentId: null, reasons: {}, processTerminal: null, acceptance: null, exitCode: null,
    timedOut: null, tokenBreakdown: { input: 500, output: 500, window: 1000, windowPeak: 1000 }, cost: null, eventCounts: {},
    eventsIndexed: 10, invalidEvents: 0, oversizeEvents: 0, eventsTruncated: false, summary: { status: 'unavailable', reason: 'x', fields: {} },
    ...over,
  };
}

test('BLOCKER-5: configured task/role/project rules inherit warnRatio when no explicit warn is given', () => {
  const policy = createDefaultBudgetsPolicy();
  policy.source = 'cli-config';
  policy.roles.implementation = { tokensSoft: 100000, wallTimeSoftMs: 600000, contextHighTokens: 200000 };
  policy.tasks['T-1'] = { tokensSoft: 50000 };
  const taskProjects = correlatedProjects();
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [runFixture({ missionId: 'mission-1', tokens: 45000, durationMs: 540000, tokenBreakdown: { input: 22500, output: 22500, window: 100000, windowPeak: 170000 } })],
    taskProjects,
    budgetsPolicy: policy,
    nowMs: T0 + 5000000,
  });
  const byMetric = Object.fromEntries(snap.runs[0].budgets.map((b) => [b.metric, b]));
  // Task rule (tokens) and role rule (wall time, context) all get warn = round(soft * 0.8).
  assert.equal(byMetric.tokens.scope, 'task');
  assert.equal(byMetric.tokens.warnThreshold, 40000);
  assert.equal(byMetric.tokens.status, 'warn');
  assert.equal(byMetric.wallTimeMs.scope, 'role');
  assert.equal(byMetric.wallTimeMs.warnThreshold, 480000);
  assert.equal(byMetric.wallTimeMs.status, 'warn');
  assert.equal(byMetric.contextPeakTokens.scope, 'role');
  assert.equal(byMetric.contextPeakTokens.warnThreshold, 32000, 'default context warn applies when it is <= soft');
  assert.equal(byMetric.contextPeakTokens.status, 'warn', '170k is at/above the 32k warn target but within the 200k role soft limit');
  // Boundary: exactly at warn is 'warn'; exactly at soft is 'warn'; above soft is 'exceeded'.
  const b = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [runFixture({ missionId: 'mission-1', tokens: 50000 })],
    taskProjects,
    budgetsPolicy: policy,
    nowMs: T0 + 5000000,
  }).runs[0].budgets.find((x) => x.metric === 'tokens');
  assert.equal(b.status, 'warn');
  const c = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [runFixture({ missionId: 'mission-1', tokens: 50001 })],
    taskProjects,
    budgetsPolicy: policy,
    nowMs: T0 + 5000000,
  }).runs[0].budgets.find((x) => x.metric === 'tokens');
  assert.equal(c.status, 'exceeded');
});

function correlatedProjects() {
  return {
    configured: true,
    limited: false,
    projects: [{
      id: 'proj-1', name: 'P', projectRootConfigured: true, tasksDirExplicit: false, status: 'ok',
      tasks: [{
        id: 'T-1', fileName: 'T-1.json', title: 'T', priority: 'P1', status: 'in_progress', dependsOn: [], resolvedDependsOn: [],
        missingDependsOn: [], dependents: [], agents: [], acceptance: null, reviewResult: null, unsupportedFields: [],
        blocking: { isBlocked: false, reasons: [], unsatisfiedDependencyIds: [], missingDependencyIds: [], cycleDependencyIds: [] },
        correlatedMissions: [{ missionId: 'mission-1', missionStatus: 'active', liveRunCount: 2, runCount: 2, evidence: ['mission-task-id'] }],
      }],
      graph: { status: 'empty', nodes: [], edges: [] },
      issues: [],
      stats: { filesScanned: 1, tasksLoaded: 1, blockedTasks: 0, missingDependencies: 0, malformedFiles: 0, ignoredFiles: 0, issueCount: 0, bytesRead: 0, limited: false },
      missionCorrelation: { status: 'correlated', sameProjectMissionCount: 1, correlatedMissionCount: 1, correlatedTaskCount: 1, uncorrelatedMissionIds: [] },
    }],
  };
}

test('BLOCKER-5: task rollups evaluate aggregate totals against task > project > default budgets', () => {
  const policy = createDefaultBudgetsPolicy();
  policy.tasks['T-1'] = { tokensSoft: 50000 };
  const taskProjects = correlatedProjects();
  // Two leaf runs of 40k tokens each: each passes the 50k task budget individually; the 80k aggregate must not.
  const a = runFixture({ id: 'a', missionId: 'mission-1', tokens: 40000, startedAt: iso(T0), endedAt: iso(T0 + 60000), updatedAt: iso(T0 + 60000), durationMs: 60000 });
  const b = runFixture({ id: 'b', missionId: 'mission-1', tokens: 40000, startedAt: iso(T0 + 30000), endedAt: iso(T0 + 90000), updatedAt: iso(T0 + 90000), durationMs: 60000 });
  const snap = analyzeEfficiencySnapshot({ mode: 'local', runs: [a, b], taskProjects, budgetsPolicy: policy, nowMs: T0 + 5000000 });
  const rollup = snap.tasks.find((t) => t.taskId === 'T-1');
  assert.equal(rollup.rollupStatus, 'correlated');
  assert.equal(rollup.totalTokens, 80000);
  assert.equal(rollup.wallTimeUnionMs, 90000, 'overlapping runs are unioned');
  assert.equal(rollup.wallTimeSumMs, 120000);
  const tokens = rollup.budgetEvaluations.find((x) => x.metric === 'tokens');
  assert.equal(tokens.scope, 'task');
  assert.equal(tokens.observed, 80000);
  assert.equal(tokens.softThreshold, 50000);
  assert.equal(tokens.status, 'exceeded');
  assert.equal(rollup.budgetEvaluations.length, 3, 'aggregate evaluations only; per-run evaluations are not duplicated');
  assert.ok(rollup.budgetEvaluations.every((x) => x.enforced === false));
  // Uncorrelated tasks expose null wall times rather than a misleading 0.
  const empty = analyzeEfficiencySnapshot({ mode: 'local', runs: [], taskProjects, budgetsPolicy: policy, nowMs: T0 + 5000000 }).tasks[0];
  assert.equal(empty.wallTimeSumMs, null);
  assert.equal(empty.wallTimeUnionMs, null);
});

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-6: clipped intervals, freshest heartbeat, null shares
// ---------------------------------------------------------------------------------------------------------------------

test('BLOCKER-6: category intervals are clipped to the run span and shares stay null when unmeasured', () => {
  const telemetry = {
    inferenceIntervals: [[T0 - 500000, T0 + 1000000]], toolIntervals: [[T0 + 200000, T0 + 5000000]], retryWaitIntervals: [],
    compactionIntervals: [], toolExecutionSumMs: 4800000, verifiedToolCalls: 1, longestToolCall: null, streamStartLatenciesMs: [],
    ttftSamplesMs: [], verifiedAssistantTurns: 0, verifiedAssistantOutputTokens: 0, verifiedAssistantInferenceMs: 0, cacheReadTokens: null,
    cacheWriteTokens: null, reasoningTokens: null, eventCost: null, observedProvider: null, observedModelId: null, observedThinkingLevel: null,
    contextGrowthSeries: [], contextGrowthTruncated: false, toolUpdateCount: 0, lastEventAt: null, lastToolUpdateAt: null,
    lastControlActivityState: null, repeatedTools: [], pollCallCount: 0, autoRetryCount: 0, compactionCount: 0, intervalLimitReached: false,
  };
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [runFixture({ durationMs: 1000000 })],
    eventTelemetryByRunId: new Map([['run-1', telemetry]]),
    budgetsPolicy: createDefaultBudgetsPolicy(),
    nowMs: T0 + 5000000,
  });
  const t = snap.runs[0].timing;
  assert.equal(t.activeInferenceMs, 1000000, 'inference clipped to [runStart, runEnd]');
  assert.equal(t.activeToolWallMs, 800000);
  assert.ok(t.shares.toolPct !== null && t.shares.toolPct <= 100);
  assert.ok(t.shares.inferencePct <= 100);
  assert.equal(t.shares.retryWaitPct, null, 'unmeasured categories are null, never 0');
  assert.equal(t.shares.compactionPct, null);
});

test('BLOCKER-6: a heartbeating long tool is active-long-running, never a confirmed stall, even when status.json lags', () => {
  const statusMeta = extractStatusEfficiencyMeta({
    mode: 'single',
    lastActivityAt: iso(T0 + 30000),
    currentTool: 'bash',
    currentToolStartedAt: iso(T0 + 30000),
    activityState: 'active_long_running',
    deadlineAt: iso(T0 + 3600000),
    steps: [{ agent: 'pcc-backend', activityState: 'active_long_running' }],
  });
  const telemetry = {
    inferenceIntervals: [], toolIntervals: [[T0 + 30000, T0 + 200000]], retryWaitIntervals: [], compactionIntervals: [], toolExecutionSumMs: 0,
    verifiedToolCalls: 0, longestToolCall: null, streamStartLatenciesMs: [], ttftSamplesMs: [], verifiedAssistantTurns: 1,
    verifiedAssistantOutputTokens: 10, verifiedAssistantInferenceMs: 100, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
    eventCost: null, observedProvider: null, observedModelId: null, observedThinkingLevel: null, contextGrowthSeries: [], contextGrowthTruncated: false,
    toolUpdateCount: 5, lastEventAt: iso(T0 + 200000), lastToolUpdateAt: iso(T0 + 200000), lastControlActivityState: 'active_long_running',
    repeatedTools: [], pollCallCount: 0, autoRetryCount: 0, compactionCount: 0, intervalLimitReached: false,
  };
  const nowMs = T0 + 230000; // status.json says 200s quiet (>= confirmedStallMs) but the tool heartbeat is 30s old.
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [runFixture({ state: 'running', endedAt: null, durationMs: null, updatedAt: iso(T0 + 30000) })],
    statusMetaByRunId: new Map([['run-1', statusMeta]]),
    eventTelemetryByRunId: new Map([['run-1', telemetry]]),
    budgetsPolicy: createDefaultBudgetsPolicy(),
    nowMs,
  });
  const r = snap.runs[0];
  assert.equal(r.stall.status, 'active-long-running');
  assert.equal(r.stall.lastActivityAt, iso(T0 + 200000), 'freshest heartbeat wins');
  assert.equal(r.timing.wallTimeSource, 'observed-artifact-span');
  assert.equal(r.timing.wallTimeMs, 200000 - 0 + 0, 'wall time anchored to the freshest observed activity');
  assert.equal(r.anomalies.some((a) => a.kind === 'confirmed-stall'), false);
});

// ---------------------------------------------------------------------------------------------------------------------
// BLOCKER-7: the ContextMeter peak percentage is verified end-to-end in e2e/efficiency.spec.ts
// (`peak 66.4k / 200k · 33.2%` for the demo `data` run) because src/web is bundled by Vite and is not
// importable from node:test. The dark-mode axis-label contrast is covered by the same spec's screenshot.
// ---------------------------------------------------------------------------------------------------------------------

test('NB: canonicalizeArgsForHash handles circular and huge objects without throwing', () => {
  const circular = { a: 1 };
  circular.self = circular;
  const big = { blob: 'x'.repeat(200000) };
  const a = canonicalizeArgsForHash(circular);
  const b = canonicalizeArgsForHash(big);
  assert.equal(typeof a, 'string');
  assert.equal(typeof b, 'string');
  assert.ok(a.length <= 16384 + 64);
  assert.ok(b.length <= 16384 + 64);
  assert.equal(canonicalizeArgsForHash({ x: 1, y: [1, 2] }), canonicalizeArgsForHash({ y: [1, 2], x: 1 }));
});

test('NB: cacheHitRate is withheld when events are truncated', () => {
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [runFixture({ eventsTruncated: true })],
    eventTelemetryByRunId: new Map([['run-1', {
      inferenceIntervals: [], toolIntervals: [], retryWaitIntervals: [], compactionIntervals: [], toolExecutionSumMs: 0, verifiedToolCalls: 0,
      longestToolCall: null, streamStartLatenciesMs: [], ttftSamplesMs: [], verifiedAssistantTurns: 0, verifiedAssistantOutputTokens: 0,
      verifiedAssistantInferenceMs: 0, cacheReadTokens: 100, cacheWriteTokens: null, reasoningTokens: null, eventCost: null, observedProvider: null,
      observedModelId: null, observedThinkingLevel: null, contextGrowthSeries: [], contextGrowthTruncated: false, toolUpdateCount: 0,
      lastEventAt: null, lastToolUpdateAt: null, lastControlActivityState: null, repeatedTools: [], pollCallCount: 0, autoRetryCount: 0,
      compactionCount: 0, intervalLimitReached: false,
    }]]),
    budgetsPolicy: createDefaultBudgetsPolicy(),
    nowMs: T0 + 5000000,
  });
  assert.equal(snap.runs[0].tokensContext.cacheHitRate, null);
});

test('NB: runs without mission or session are never grouped into a review cycle by bare project|agent', () => {
  const qa = (id) => runFixture({ id, agent: 'pcc-qa', sessionId: null, missionId: null });
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [qa('q1'), qa('q2'), qa('q3'), qa('q4')],
    budgetsPolicy: createDefaultBudgetsPolicy(),
    nowMs: T0 + 5000000,
  });
  assert.equal(snap.summary.repeatedCycleGroups, 0);
  assert.equal(snap.recommendations.some((r) => r.category === 'bounded-fix-review-cycles'), false);
  const sameSession = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: ['q1', 'q2', 'q3', 'q4'].map((id) => runFixture({ id, agent: 'pcc-qa', sessionId: '00000000-0000-4000-8000-000000000001' })),
    budgetsPolicy: createDefaultBudgetsPolicy(),
    nowMs: T0 + 5000000,
  });
  assert.equal(sameSession.summary.repeatedCycleGroups, 1);
  assert.equal(sameSession.recommendations.some((r) => r.category === 'bounded-fix-review-cycles' && r.supportedToday === false), true);
});
