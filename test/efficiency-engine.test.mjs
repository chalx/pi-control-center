import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeIntervals,
  sumIntervals,
  maxConcurrency,
  resolveAgentRole,
  createDefaultBudgetsPolicy,
  deduplicateRuns,
  analyzeEfficiencySnapshot,
  comparableModelId,
} from '../dist/shared/efficiency.js';
import {
  canonicalizeArgsForHash,
  fingerprintToolCall,
  extractStatusEfficiencyMeta,
  createEventEfficiencyAccumulator,
} from '../dist/server/efficiency-extractor.js';

const T0 = 1760000000000;
const iso = (ms) => new Date(ms).toISOString();
const PRIVATE = ['PRIVATE-', '/sessions/', '/workspace/', '/runs/', '/example/'];
const assertNoPrivate = (value) => {
  const text = JSON.stringify(value);
  for (const marker of PRIVATE) assert.ok(!text.includes(marker), `must not contain ${marker}`);
};

function run(over = {}) {
  return {
    id: 'run-1',
    sessionId: null,
    agent: 'pcc-data',
    model: null,
    thinking: null,
    project: 'Example-Project',
    state: 'completed',
    startedAt: iso(T0),
    updatedAt: iso(T0 + 1000000),
    endedAt: iso(T0 + 1000000),
    durationMs: 1000000,
    tokens: 1000,
    toolCount: 1,
    turnCount: 1,
    stepCount: 1,
    graph: null,
    events: [],
    stale: false,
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
    processTerminal: null,
    acceptance: null,
    exitCode: null,
    timedOut: null,
    tokenBreakdown: { input: 500, output: 500, window: 1000, windowPeak: 1000 },
    cost: null,
    eventCounts: {},
    eventsIndexed: 10,
    invalidEvents: 0,
    oversizeEvents: 0,
    eventsTruncated: false,
    summary: { status: 'unavailable', reason: 'no-source-text', fields: {} },
    ...over,
  };
}

function telemetry(over = {}) {
  return {
    inferenceIntervals: [],
    toolIntervals: [],
    retryWaitIntervals: [],
    compactionIntervals: [],
    toolExecutionSumMs: 0,
    verifiedToolCalls: 0,
    longestToolCall: null,
    streamStartLatenciesMs: [],
    ttftSamplesMs: [],
    verifiedAssistantTurns: 0,
    verifiedAssistantOutputTokens: 0,
    verifiedAssistantInferenceMs: 0,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    eventCost: null,
    observedProvider: null,
    observedModelId: null,
    observedThinkingLevel: null,
    contextGrowthSeries: [],
    contextGrowthTruncated: false,
    toolUpdateCount: 0,
    lastEventAt: null,
    lastToolUpdateAt: null,
    lastControlActivityState: null,
    repeatedTools: [],
    pollCallCount: 0,
    autoRetryCount: 0,
    compactionCount: 0,
    intervalLimitReached: false,
    ...over,
  };
}

function analyze(runs, { status = {}, events = {}, nowMs = T0 + 5000000, mode = 'local', quota = null, quotaSamples = [] } = {}) {
  const statusMetaByRunId = new Map(Object.entries(status));
  const eventTelemetryByRunId = new Map(Object.entries(events));
  return analyzeEfficiencySnapshot({
    mode,
    runs,
    quota,
    quotaSamples,
    statusMetaByRunId,
    eventTelemetryByRunId,
    nowMs,
  });
}

// ---- interval math (AC-1) ----

test('mergeIntervals filters invalid, sorts, and merges overlapping/adjacent intervals', () => {
  assert.deepEqual(
    mergeIntervals([
      [10, 20],
      [5, 8],
      [0, 5],
      [30, 25],
      [NaN, 100],
    ]),
    [
      [0, 8],
      [10, 20],
    ],
  );
});

test('sumIntervals sums durations and ignores invalid intervals', () => {
  assert.equal(
    sumIntervals([
      [0, 10],
      [5, 15],
      [20, 20],
    ]),
    20,
  );
});

test('maxConcurrency computes sweep-line maximum', () => {
  assert.equal(
    maxConcurrency([
      [0, 10],
      [2, 6],
      [3, 5],
      [7, 12],
    ]),
    3,
  );
  assert.equal(maxConcurrency([]), 0);
});

// ---- role mapping ----

test('resolveAgentRole maps known names and never guesses unknowns', () => {
  assert.equal(resolveAgentRole('pcc-orchestrator'), 'parent');
  assert.equal(resolveAgentRole('main'), 'parent');
  assert.equal(resolveAgentRole('pcc-planner'), 'planner');
  assert.equal(resolveAgentRole('pcc-design'), 'design');
  assert.equal(resolveAgentRole('pcc-observability'), 'implementation');
  assert.equal(resolveAgentRole('worker'), 'implementation');
  assert.equal(resolveAgentRole('pcc-qa'), 'qa');
  assert.equal(resolveAgentRole('pcc-reviewer'), 'reviewer');
  assert.equal(resolveAgentRole('totally-unknown-agent'), 'unmapped');
});

test('createDefaultBudgetsPolicy returns advisory defaults with no overrides', () => {
  const p = createDefaultBudgetsPolicy();
  assert.equal(p.mode, 'default-advisory');
  assert.equal(p.configLoaded, false);
  // Override maps are null-prototype objects (prototype-pollution hardening); compare by content.
  assert.deepEqual({ ...p.roles }, {});
  assert.deepEqual({ ...p.projects }, {});
  assert.deepEqual({ ...p.tasks }, {});
  assert.deepEqual(p.issues, []);
  assert.equal(p.defaults.contextWarnTokens, 32000);
  assert.equal(p.defaults.contextHighTokens, 64000);
  assert.equal(p.defaults.roles.implementation.tokensSoft, 60000);
});

// ---- workflow dedup (AC-1/AC-2) ----

test('deduplicateRuns excludes a workflow aggregate when all children are live', () => {
  const parent = run({
    id: 'parent',
    agent: 'pcc-orchestrator',
    children: [{ runId: 'child-a' }, { runId: 'child-b' }],
    tokens: 3000,
  });
  const a = run({ id: 'child-a', parentRunId: 'parent', tokens: 1500 });
  const b = run({ id: 'child-b', parentRunId: 'parent', tokens: 1500 });
  const { countedRunIds, excludedAggregateRunIds, dedupNote } = deduplicateRuns([parent, a, b]);
  assert.deepEqual(countedRunIds, ['child-a', 'child-b']);
  assert.deepEqual(excludedAggregateRunIds, ['parent']);
  assert.equal(dedupNote, 'excluded-workflow-aggregates-covered-by-live-children');
});

test('deduplicateRuns keeps the aggregate with partial children only when tokens present', () => {
  const parent = run({
    id: 'parent',
    agent: 'pcc-orchestrator',
    children: [{ runId: 'child-a' }, { runId: 'child-missing' }],
    tokens: 3000,
  });
  const a = run({ id: 'child-a', parentRunId: 'parent', tokens: 1500 });
  const { countedRunIds, excludedAggregateRunIds } = deduplicateRuns([parent, a]);
  assert.deepEqual(countedRunIds, ['parent']);
  assert.deepEqual(excludedAggregateRunIds, []);
});

// ---- AC-1: interval union, parallel tools, honest TTFT / tok-per-sec ----

test('analyzeEfficiencySnapshot unions overlapping tool intervals and separates sum from wall', () => {
  const r = run({
    durationMs: 10000,
    eventsIndexed: 4,
    tokenBreakdown: { input: 100, output: 100, window: 100, windowPeak: 100 },
  });
  const snap = analyze(
    [r],
    {
      events: {
        'run-1': telemetry({
          toolIntervals: [
            [T0 + 0, T0 + 3000],
            [T0 + 1000, T0 + 4000],
          ],
          toolExecutionSumMs: 6000,
          verifiedToolCalls: 2,
        }),
      },
    },
  );
  const rec = snap.runs[0];
  assert.equal(rec.timing.activeToolWallMs, 4000);
  assert.equal(rec.timing.toolExecutionSumMs, 6000);
  assert.equal(rec.timing.maxParallelTools, 2);
  assert.equal(rec.timing.wallTimeMs, 10000);
  assert.equal(rec.timing.coverage, 'complete');
});

test('honest TTFT is null with no-first-token-event-recorded when no delta event exists', () => {
  const r = run({ durationMs: 5000, eventsIndexed: 2 });
  const snap = analyze(
    [r],
    { events: { 'run-1': telemetry({ verifiedAssistantTurns: 1, ttftSamplesMs: [] }) } },
  );
  const rec = snap.runs[0];
  assert.equal(rec.timing.ttftMs, null);
  assert.equal(rec.timing.ttftReason, 'no-first-token-event-recorded');
});

test('TTFT and output tok/s populate only from verified event telemetry', () => {
  const r = run({ durationMs: 10000, eventsIndexed: 6 });
  const snap = analyze(
    [r],
    {
      events: {
        'run-1': telemetry({
          ttftSamplesMs: [200, 300, 400],
          streamStartLatenciesMs: [120, 130, 100],
          verifiedAssistantTurns: 3,
          verifiedAssistantOutputTokens: 900,
          verifiedAssistantInferenceMs: 3000,
        }),
      },
    },
  );
  const rec = snap.runs[0];
  assert.equal(rec.timing.ttftMs, 300);
  assert.equal(rec.timing.ttftReason, null);
  assert.equal(rec.timing.streamStartLatencyMs.median, 120);
  assert.equal(rec.timing.streamStartLatencyMs.p95, 130);
  assert.equal(rec.timing.streamStartLatencyMs.sampleCount, 3);
  assert.equal(rec.timing.outputTokensPerSec, 300); // 900 / (3000/1000)
  assert.equal(rec.timing.outputTokensPerSecReason, null);
});

test('truncated events yield honest unknown coverage and null TTFT/throughput', () => {
  const r = run({ durationMs: 10000, eventsIndexed: 3, eventsTruncated: true });
  const snap = analyze(
    [r],
    { events: { 'run-1': telemetry({ ttftSamplesMs: [100], verifiedAssistantTurns: 1 }) } },
  );
  const rec = snap.runs[0];
  assert.equal(rec.timing.coverage, 'truncated-events');
  assert.equal(rec.timing.ttftMs, null);
  assert.equal(rec.timing.ttftReason, 'events-truncated');
  assert.equal(rec.timing.outputTokensPerSecReason, 'events-truncated');
});

// ---- AC-2: model/thinking separation + comparison + attribution ----

test('configured vs observed model and thinking are separated with divergence flags', () => {
  const r = run({ model: 'zai/glm-5.4', eventsIndexed: 4 });
  const snap = analyze(
    [r],
    {
      status: {
        'run-1': {
          mode: 'single',
          launchModel: 'zai/glm-5.4',
          configuredThinking: 'high',
          contextMode: 'fresh',
          timeoutMs: 600000,
        },
      },
      events: {
        'run-1': telemetry({
          observedProvider: 'zai',
          observedModelId: 'glm-5.4:max',
          observedThinkingLevel: 'max',
        }),
      },
    },
  );
  const mp = snap.runs[0].modelProfile;
  assert.equal(mp.configured.launchModel, 'zai/glm-5.4');
  assert.equal(mp.configured.thinking, 'high');
  assert.equal(mp.observed.fullModel, 'zai/glm-5.4:max');
  assert.equal(mp.observed.thinkingLevel, 'max');
  // Same base model: a different thinking level is a thinking divergence, never a model change.
  assert.equal(mp.observed.modelChanged, false);
  assert.equal(mp.observed.thinkingDiverged, true);
});

test('a launch thinking suffix or registry colon segment is not a model change; a real mismatch is', () => {
  // Real artifacts: launchModel carries `:thinking`, the resolved pair does not.
  const suffixed = analyze(
    [run({ model: 'zai/glm-5.4', eventsIndexed: 2 })],
    {
      status: {
        'run-1': { mode: 'single', launchModel: 'zai/glm-5.4:high', requestedModel: 'zai/glm-5.4', configuredThinking: 'high' },
      },
      events: { 'run-1': telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4', observedThinkingLevel: 'high' }) },
    },
  );
  assert.equal(suffixed.runs[0].modelProfile.observed.modelChanged, false);
  assert.equal(suffixed.runs[0].modelProfile.observed.thinkingDiverged, false);
  assert.equal(suffixed.models[0].escalationRate, 0);

  // Registry ids with a colon segment (Ollama cloud) must not be mistaken for a thinking suffix.
  const registry = analyze(
    [run({ model: 'ollama/deepseek-v4-pro:cloud', eventsIndexed: 2 })],
    {
      status: {
        'run-1': {
          mode: 'single',
          launchModel: 'ollama/deepseek-v4-pro:cloud',
          requestedModel: 'ollama/deepseek-v4-pro:cloud',
          configuredThinking: 'off',
        },
      },
      events: { 'run-1': telemetry({ observedProvider: 'ollama', observedModelId: 'deepseek-v4-pro:cloud', observedThinkingLevel: 'off' }) },
    },
  );
  assert.equal(registry.runs[0].modelProfile.observed.modelChanged, false);
  assert.equal(comparableModelId('ollama/deepseek-v4-pro:cloud'), 'ollama/deepseek-v4-pro:cloud');
  assert.equal(comparableModelId('zai/glm-5.4:max'), 'zai/glm-5.4');

  // A genuine fallback to another model is reported and counted as an escalation.
  const mismatch = analyze(
    [run({ model: 'zai/glm-5.4', eventsIndexed: 2 })],
    {
      status: { 'run-1': { mode: 'single', launchModel: 'zai/glm-5.4:high', configuredThinking: 'high' } },
      events: { 'run-1': telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.3', observedThinkingLevel: 'high' }) },
    },
  );
  assert.equal(mismatch.runs[0].modelProfile.observed.modelChanged, true);
  assert.equal(mismatch.models[0].escalationRate, 1);

  // When events.jsonl is truncated or omits message.provider/model, the effective pair falls
  // back to status.json steps[0].resolvedModel (never to requestedModel/launchModel).
  const fromStatus = analyze(
    [run({ model: 'zai/glm-5.4', eventsIndexed: 2, eventsTruncated: true })],
    {
      status: {
        'run-1': {
          mode: 'single',
          requestedModel: 'zai/glm-5.4',
          launchModel: 'zai/glm-5.4:high',
          configuredThinking: 'high',
          resolvedProvider: 'zai',
          resolvedModelId: 'glm-5.4',
        },
      },
      events: { 'run-1': telemetry({ observedProvider: null, observedModelId: null }) },
    },
  );
  assert.equal(fromStatus.runs[0].modelProfile.observed.provider, 'zai');
  assert.equal(fromStatus.runs[0].modelProfile.observed.model, 'glm-5.4');
  assert.equal(fromStatus.runs[0].modelProfile.observed.fullModel, 'zai/glm-5.4');
  assert.equal(fromStatus.runs[0].modelProfile.observed.modelChanged, false);
  assert.equal(fromStatus.models[0].provider, 'zai');
  assert.equal(fromStatus.models[0].model, 'glm-5.4');
});

test("thinking 'off' produces a non-applicable reasoning caveat", () => {
  const r = run({ thinking: 'off', eventsIndexed: 2 });
  const snap = analyze([r], { status: { 'run-1': { configuredThinking: 'off' } } });
  const mp = snap.runs[0].modelProfile;
  assert.ok(mp.observed.thinkingCaveat.includes('not applicable'));
});

test('model comparison groups by provider/model/role and flags attribution uncertainty', () => {
  const a = run({
    id: 'a',
    model: 'zai/glm-5.4',
    durationMs: 9000,
    tokens: 1200,
    tokenBreakdown: { input: 600, output: 600, window: 1200, windowPeak: 1200 },
  });
  const b = run({
    id: 'b',
    model: 'ollama/minimax-m3',
    durationMs: 18000,
    tokens: 2400,
    tokenBreakdown: { input: 1200, output: 1200, window: 2400, windowPeak: 2400 },
  });
  const snap = analyze([a, b], {
    events: {
      a: telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4' }),
      b: telemetry({ observedProvider: 'ollama', observedModelId: 'minimax-m3' }),
    },
  });
  assert.equal(snap.models.length, 2);
  for (const row of snap.models) {
    assert.equal(row.taskType, 'implementation');
    assert.equal(row.attributionUncertain, true);
    assert.ok(row.uncertaintyReasons.includes('quota-adapter-unavailable'));
    assert.ok(row.uncertaintyReasons.includes('small-sample-size'));
    assert.equal(row.observedQuotaDelta.available, false);
    assert.equal(row.observedQuotaDelta.reason, 'quota-adapter-unavailable');
  }
  assert.ok(snap.models.some((m) => m.provider === 'zai' && m.model === 'glm-5.4'));
  assert.ok(snap.models.some((m) => m.provider === 'ollama' && m.model === 'minimax-m3'));
});

test('observed quota deltas are available only with matching non-reset samples; shared intervals and resets flag uncertainty', () => {
  const a = run({
    id: 'a',
    model: 'zai/glm-5.4',
    durationMs: 9000,
    tokens: 1200,
    tokenBreakdown: { input: 600, output: 600, window: 1200, windowPeak: 1200 },
  });
  const b = run({
    id: 'b',
    model: 'ollama/minimax-m3',
    durationMs: 18000,
    tokens: 2400,
    tokenBreakdown: { input: 1200, output: 1200, window: 2400, windowPeak: 2400 },
  });
  const quota = {
    status: 'ok',
    source: 'ollama-com',
    reason: 'ok',
    httpStatus: null,
    checkedAt: iso(T0 + 120000),
    retryAt: null,
    sessionUsedPercent: 25,
    weeklyUsedPercent: 21,
    sessionResetsAt: null,
    weeklyResetsAt: null,
    purchasedCreditUsd: null,
  };
  const events = {
    a: telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4' }),
    b: telemetry({ observedProvider: 'ollama', observedModelId: 'minimax-m3' }),
  };

  // No samples yet → both unavailable, no `quota-adapter-unavailable`, reason = no-observed-quota-delta
  const none = analyze([a, b], { events, quota, quotaSamples: [] });
  assert.equal(none.models.length, 2);
  for (const row of none.models) {
    assert.equal(row.observedQuotaDelta.available, false);
    assert.equal(row.observedQuotaDelta.sessionPctDelta, null);
    assert.equal(row.observedQuotaDelta.weeklyPctDelta, null);
    assert.equal(row.observedQuotaDelta.reason, 'no-observed-quota-delta');
    assert.ok(!row.uncertaintyReasons.includes('quota-adapter-unavailable'));
  }

  // Sample matching only 'a' → zai row becomes available; ollama row stays unavailable
  const matchA = analyze([a, b], {
    events,
    quota,
    quotaSamples: [
      { runIds: ['a'], sessionPctDelta: 5, weeklyPctDelta: 4, intervalGroups: 1 },
    ],
  });
  const zaiA = matchA.models.find((m) => m.provider === 'zai');
  const ollamaA = matchA.models.find((m) => m.provider === 'ollama');
  assert.deepEqual(zaiA.observedQuotaDelta, {
    sessionPctDelta: 5,
    weeklyPctDelta: 4,
    available: true,
    reason: 'observed-quota-delta',
  });
  assert.equal(ollamaA.observedQuotaDelta.available, false);
  assert.equal(ollamaA.observedQuotaDelta.reason, 'no-observed-quota-delta');

  // Mixed samples for 'a': one shared interval, one reset, one fresh → zai aggregates 5+1 = 6, available,
  // reasons include overlapping-sessions and quota-reset-window; ollama has no reset window
  const mixed = analyze([a, b], {
    events,
    quota,
    quotaSamples: [
      { runIds: ['a'], sessionPctDelta: 5, weeklyPctDelta: 4, intervalGroups: 2 },
      { runIds: ['a'], sessionPctDelta: null, weeklyPctDelta: null, resetDetected: true, intervalGroups: 1 },
      { runIds: ['a'], sessionPctDelta: 1, weeklyPctDelta: 1, intervalGroups: 1 },
    ],
  });
  const zaiMixed = mixed.models.find((m) => m.provider === 'zai');
  const ollamaMixed = mixed.models.find((m) => m.provider === 'ollama');
  assert.deepEqual(zaiMixed.observedQuotaDelta, {
    sessionPctDelta: 6,
    weeklyPctDelta: 5,
    available: true,
    reason: 'observed-quota-delta',
  });
  assert.ok(zaiMixed.uncertaintyReasons.includes('overlapping-sessions'));
  assert.ok(zaiMixed.uncertaintyReasons.includes('quota-reset-window'));
  assert.ok(!ollamaMixed.uncertaintyReasons.includes('quota-reset-window'));
  assert.equal(ollamaMixed.observedQuotaDelta.available, false);

  // demo with injected samples → never available, reason demo-synthetic-quota-no-per-run-delta
  const demoSnap = analyze([a, b], {
    mode: 'demo',
    events,
    quota: { ...quota, source: 'demo', reason: 'demo-synthetic', status: 'demo' },
    quotaSamples: [
      { runIds: ['a'], sessionPctDelta: 5, weeklyPctDelta: 4, intervalGroups: 1 },
    ],
  });
  for (const row of demoSnap.models) {
    assert.equal(row.observedQuotaDelta.available, false);
    assert.equal(row.observedQuotaDelta.sessionPctDelta, null);
    assert.equal(row.observedQuotaDelta.weeklyPctDelta, null);
    assert.equal(row.observedQuotaDelta.reason, 'demo-synthetic-quota-no-per-run-delta');
  }
});

test('an observed delta is always flagged uncertain: account-level overlap attribution even for a single unshared group', () => {
  // Review regression (PCC-005): three sequential, non-overlapping runs of one reported model (n >= 3),
  // adapter ok, one matching non-reset sample with intervalGroups 1. No other uncertainty reason applies,
  // yet the delta is account-level and must never render as "No known uncertainty".
  const seq = (id, startMs) =>
    run({
      id,
      model: 'zai/glm-5.4',
      startedAt: iso(startMs),
      updatedAt: iso(startMs + 10000),
      endedAt: iso(startMs + 10000),
      durationMs: 10000,
      tokens: 1200,
      tokenBreakdown: { input: 600, output: 600, window: 1200, windowPeak: 1200 },
    });
  const r1 = seq('r1', T0);
  const r2 = seq('r2', T0 + 20000);
  const r3 = seq('r3', T0 + 40000);
  const quota = {
    status: 'ok',
    source: 'ollama-com',
    reason: 'ok',
    httpStatus: null,
    checkedAt: iso(T0 + 60000),
    retryAt: null,
    sessionUsedPercent: 25,
    weeklyUsedPercent: 21,
    sessionResetsAt: null,
    weeklyResetsAt: null,
    purchasedCreditUsd: null,
  };
  const events = {
    r1: telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4' }),
    r2: telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4' }),
    r3: telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4' }),
  };
  const snap = analyze([r1, r2, r3], {
    events,
    quota,
    quotaSamples: [{ runIds: ['r1', 'r2', 'r3'], sessionPctDelta: 2, weeklyPctDelta: 1, intervalGroups: 1 }],
  });
  assert.equal(snap.models.length, 1);
  const row = snap.models[0];
  assert.equal(row.sampleSize, 3);
  assert.deepEqual(row.observedQuotaDelta, {
    sessionPctDelta: 2,
    weeklyPctDelta: 1,
    available: true,
    reason: 'observed-quota-delta',
  });
  assert.equal(row.attributionUncertain, true, 'an observed delta is never certain');
  assert.ok(row.uncertaintyReasons.includes('account-level-quota-delta'));
  for (const absent of [
    'overlapping-sessions',
    'small-sample-size',
    'mixed-or-unreported-model',
    'quota-reset-window',
    'quota-adapter-unavailable',
    'demo-synthetic-quota',
  ]) {
    assert.ok(!row.uncertaintyReasons.includes(absent), `must not include ${absent}`);
  }

  // The same group without any sample stays unavailable and does not carry the account-level reason.
  const none = analyze([r1, r2, r3], { events, quota, quotaSamples: [] });
  assert.equal(none.models[0].observedQuotaDelta.available, false);
  assert.ok(!none.models[0].uncertaintyReasons.includes('account-level-quota-delta'));
});

// ---- AC-3: soft budget precedence ----

test('soft budget precedence is task > role > project > default', () => {
  const r = run({
    id: 'r',
    agent: 'pcc-data',
    project: 'Proj',
    tokens: 70000,
    durationMs: 5000000,
    tokenBreakdown: { input: 30000, output: 30000, window: 70000, windowPeak: 70000 },
  });
  const policy = createDefaultBudgetsPolicy('cli-config');
  policy.configLoaded = true;
  policy.source = 'cli-config';
  policy.projects.Proj = { tokensSoft: 50000, wallTimeSoftMs: 6000000 };
  policy.roles.implementation = { tokensSoft: 90000, wallTimeSoftMs: 9000000 };
  policy.tasks['task-x'] = { tokensSoft: 40000, wallTimeSoftMs: 3000000 };

  // No task correlation -> role wins (tokens 70000 < 90000 -> ok) even though project would exceed
  const noTask = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [r],
    budgetsPolicy: policy,
    nowMs: T0 + 5000000,
  });
  const tokenEval = noTask.runs[0].budgets.find((b) => b.metric === 'tokens');
  assert.equal(tokenEval.scope, 'role');
  assert.equal(tokenEval.status, 'ok');

  // Task rule present -> task wins -> exceeded (70000 > 40000)
  const withTask = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [r],
    taskProjects: {
      configured: true,
      projects: [
        {
          id: 'proj',
          name: 'Proj',
          projectRootConfigured: true,
          tasks: [
            {
              id: 'task-x',
              status: 'in_progress',
              priority: 'P0',
              correlatedMissions: [{ missionId: 'm1' }],
            },
          ],
        },
      ],
      limits: {},
      limited: false,
    },
    budgetsPolicy: policy,
    nowMs: T0 + 5000000,
  });
  const r2 = { ...r, missionId: 'm1' };
  const withTask2 = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [r2],
    taskProjects: {
      configured: true,
      projects: [
        {
          id: 'proj',
          name: 'Proj',
          projectRootConfigured: true,
          tasks: [
            {
              id: 'task-x',
              status: 'in_progress',
              priority: 'P0',
              correlatedMissions: [{ missionId: 'm1' }],
            },
          ],
        },
      ],
      limits: {},
      limited: false,
    },
    budgetsPolicy: policy,
    nowMs: T0 + 5000000,
  });
  const tokenEval2 = withTask2.runs[0].budgets.find((b) => b.metric === 'tokens');
  assert.equal(tokenEval2.scope, 'task');
  assert.equal(tokenEval2.status, 'exceeded');
  assert.equal(tokenEval2.enforced, false);
  void withTask;
});

test('budget boundary statuses: below warn, at warn, at soft, above soft', () => {
  const mk = (tokens) =>
    run({ tokens, durationMs: 100000, tokenBreakdown: { input: tokens, output: 0, window: tokens, windowPeak: tokens } });
  const policy = createDefaultBudgetsPolicy('cli-config');
  policy.configLoaded = true;
  policy.source = 'cli-config';
  policy.roles.implementation = { tokensSoft: 1000, tokensWarn: 800 };
  const evalTokens = (tokens) =>
    analyzeEfficiencySnapshot({ mode: 'local', runs: [mk(tokens)], budgetsPolicy: policy, nowMs: T0 + 1 })
      .runs[0].budgets.find((b) => b.metric === 'tokens').status;
  assert.equal(evalTokens(700), 'ok');
  assert.equal(evalTokens(800), 'warn');
  assert.equal(evalTokens(1000), 'warn'); // at soft but below-exceeded boundary
  assert.equal(evalTokens(1001), 'exceeded');
});

// ---- AC-3: stall vs long-running, polling, repeats ----

test('active_long_running with heartbeat updates is not a stall', () => {
  const r = run({ state: 'running', durationMs: null, endedAt: null });
  const snap = analyze(
    [r],
    {
      status: {
        'run-1': {
          activityState: 'active_long_running',
          currentTool: 'bash',
          lastActivityAt: iso(T0 + 5000000 - 1000),
        },
      },
      events: { 'run-1': telemetry({ toolUpdateCount: 5 }) },
      nowMs: T0 + 5000000,
    },
  );
  const stall = snap.runs[0].stall;
  assert.equal(stall.status, 'active-long-running');
  assert.ok(!snap.runs[0].anomalies.some((a) => a.kind === 'confirmed-stall'));
});

test('needs_attention with stale activity is a confirmed stall', () => {
  const r = run({ state: 'running', durationMs: null, endedAt: null });
  const snap = analyze(
    [r],
    {
      status: {
        'run-1': {
          activityState: 'needs_attention',
          lastActivityAt: iso(T0 + 5000000 - 180000),
        },
      },
      nowMs: T0 + 5000000,
    },
  );
  assert.equal(snap.runs[0].stall.status, 'confirmed-stall');
  assert.ok(snap.runs[0].anomalies.some((a) => a.kind === 'confirmed-stall'));
});

test('excessive polling (>=6) flags an anomaly and recommendation', () => {
  const r = run({ eventsIndexed: 10 });
  const snap = analyze([r], { events: { 'run-1': telemetry({ pollCallCount: 7 }) } });
  assert.ok(snap.runs[0].anomalies.some((a) => a.kind === 'excessive-polling'));
  assert.equal(snap.summary.excessivePollingRuns, 1);
  assert.ok(snap.recommendations.some((rc) => rc.category === 'event-driven-coordination'));
});

test('repeated tool fingerprints: >=3 warning, >=6 critical', () => {
  const fp = 'abcdef0123456789';
  const mkSnap = (count, errorCount) =>
    analyze(
      [run({ eventsIndexed: 10 })],
      {
        events: {
          'run-1': telemetry({
            repeatedTools: [
              { tool: 'read', argsFingerprint: fp, count, errorCount, totalDurationMs: 100, firstAt: null, lastAt: null },
            ],
          }),
        },
      },
    );
  const warn = mkSnap(3, 0);
  const warnAnom = warn.runs[0].anomalies.filter((a) => a.kind === 'repeated-tool-call');
  assert.equal(warnAnom.length, 1);
  assert.equal(warnAnom[0].severity, 'warning');

  const crit = mkSnap(6, 0);
  const critAnom = crit.runs[0].anomalies.filter((a) => a.kind === 'repeated-tool-call');
  assert.equal(critAnom[0].severity, 'critical');

  const errCrit = mkSnap(2, 3);
  assert.equal(
    errCrit.runs[0].anomalies.filter((a) => a.kind === 'repeated-tool-call')[0].severity,
    'critical',
  );
});

test('repeated fix/QA/review cycles beyond 2 trigger an anomaly', () => {
  const c1 = run({ id: 'c1', agent: 'pcc-data' });
  const c2 = run({ id: 'c2', agent: 'pcc-qa' });
  const c3 = run({ id: 'c3', agent: 'pcc-reviewer' });
  const snap = analyze([c1, c2, c3], {
    status: {
      c2: { revivedFrom: 'c1' },
      c3: { revivedFrom: 'c2' },
    },
  });
  const flagged = snap.runs.filter((r) =>
    r.anomalies.some((a) => a.kind === 'repeated-fix-review-cycle'),
  );
  assert.ok(flagged.length > 0);
  assert.ok(snap.recommendations.some((rc) => rc.category === 'bounded-fix-review-cycles'));
});

// ---- AC-4: recommendations + capabilities ----

test('all 7 recommendation categories are emitted with capability metadata', () => {
  const parentRun = run({
    id: 'parent',
    agent: 'pcc-orchestrator',
    tokenBreakdown: { input: 40000, output: 40000, window: 40000, windowPeak: 70000 },
  });
  const modelRun = run({
    id: 'model-run',
    model: 'zai/glm-5.4',
    eventsIndexed: 6,
  });
  const pollRun = run({ id: 'poll-run', eventsIndexed: 8 });
  const parallelRun = run({
    id: 'parallel-run',
    durationMs: 10000,
    eventsIndexed: 6,
  });
  const cycle1 = run({ id: 'cycle-1', agent: 'pcc-data' });
  const cycle2 = run({ id: 'cycle-2', agent: 'pcc-qa' });
  const cycle3 = run({ id: 'cycle-3', agent: 'pcc-reviewer' });

  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs: [parentRun, modelRun, pollRun, parallelRun, cycle1, cycle2, cycle3],
    statusMetaByRunId: new Map([
      ['model-run', { launchModel: 'zai/glm-5.4', configuredThinking: 'high' }],
      ['cycle-2', { revivedFrom: 'cycle-1' }],
      ['cycle-3', { revivedFrom: 'cycle-2' }],
    ]),
    eventTelemetryByRunId: new Map([
      ['model-run', telemetry({ observedProvider: 'zai', observedModelId: 'glm-5.4:max', observedThinkingLevel: 'max' })],
      ['poll-run', telemetry({ pollCallCount: 8 })],
      [
        'parallel-run',
        telemetry({
          toolIntervals: [
            [T0, T0 + 2000],
            [T0 + 500, T0 + 2500],
            [T0 + 1000, T0 + 3000],
          ],
          toolExecutionSumMs: 6000,
        }),
      ],
    ]),
    nowMs: T0 + 5000000,
  });

  const categories = snap.recommendations.map((r) => r.category);
  for (const cat of [
    'scoped-handoff',
    'fresh-session-checkpoint',
    'context-compaction',
    'role-model-thinking',
    'parallel-work',
    'bounded-fix-review-cycles',
    'event-driven-coordination',
  ]) {
    assert.ok(categories.includes(cat), `recommendation category ${cat} emitted`);
  }
  const fixCycle = snap.recommendations.find((r) => r.category === 'bounded-fix-review-cycles');
  assert.equal(fixCycle.supportedToday, false);
  assert.ok(fixCycle.runtimeLimitation);
  assert.deepEqual(fixCycle.requiredCapabilities, ['automatic-fix-review-cycle-cap']);
});

test('runtime capability catalog marks supported vs unsupported honestly', () => {
  const snap = analyze([run()]);
  const caps = snap.capabilities.items;
  const byId = (id) => caps.find((c) => c.id === id);
  assert.equal(snap.capabilities.controlPlaneMode, 'read-only-v1');
  assert.equal(snap.capabilities.mutatingActionsSupported, false);
  assert.equal(byId('timeoutMs').supported, true);
  assert.equal(byId('parallel-workflow-and-worktree').supported, true);
  assert.equal(byId('mid-run-model-switch').supported, false);
  assert.equal(byId('mid-run-hard-token-kill').supported, false);
  assert.equal(byId('automatic-fix-review-cycle-cap').supported, false);
  assert.equal(byId('pcc-read-only-no-mutations').supported, false);
});

// ---- extractor: status allowlist ----

test('extractStatusEfficiencyMeta extracts only allowlisted status fields', () => {
  const meta = extractStatusEfficiencyMeta({
    mode: 'workflow',
    revivedFrom: 'parent-run',
    timeoutMs: 120000,
    currentTool: 'bash',
    activityState: 'active_long_running',
    steeringCounts: { requested: 3, delivered: 2, failed: 1, recent: ['PRIVATE-STEER'] },
    runFanoutBudget: { total: 100 },
    steps: [
      {
        requestedModel: 'zai/glm-5.4',
        launchModel: 'zai/glm-5.4:high',
        thinking: 'high',
        thinkingCeiling: 'max',
        context: 'fresh',
        contextLimit: 64000,
        resolvedModel: { provider: 'zai', model: 'glm-5.4:high' },
      },
    ],
  });
  assert.equal(meta.mode, 'workflow');
  assert.equal(meta.revivedFrom, 'parent-run');
  assert.equal(meta.timeoutMs, 120000);
  assert.equal(meta.currentTool, 'bash');
  assert.equal(meta.activityState, 'active_long_running');
  assert.equal(meta.steeringRequested, 3);
  assert.equal(meta.steeringDelivered, 2);
  assert.equal(meta.steeringFailed, 1);
  assert.equal(meta.hasFanoutBudget, true);
  assert.equal(meta.requestedModel, 'zai/glm-5.4');
  assert.equal(meta.launchModel, 'zai/glm-5.4:high');
  assert.equal(meta.configuredThinking, 'high');
  assert.equal(meta.contextMode, 'fresh');
  assert.equal(meta.contextLimit, 64000);
  assert.equal(meta.resolvedProvider, 'zai');
  assert.equal(meta.resolvedModelId, 'glm-5.4:high');
  assertNoPrivate(meta);
});

// ---- extractor: fingerprinting + privacy ----

test('canonicalizeArgsForHash is deterministic and key-order independent', () => {
  const a = canonicalizeArgsForHash({ path: 'x', mode: 'read', nested: { b: 1, a: 2 } });
  const b = canonicalizeArgsForHash({ mode: 'read', path: 'x', nested: { a: 2, b: 1 } });
  assert.equal(a, b);
});

test('fingerprintToolCall returns a stable 16-hex prefix and differs by args', () => {
  const f1 = fingerprintToolCall('bash', { command: 'PRIVATE-SECRET-ARG ls -la' });
  const f2 = fingerprintToolCall('bash', { command: 'PRIVATE-SECRET-ARG ls -la' });
  const f3 = fingerprintToolCall('bash', { command: 'PRIVATE-SECRET-ARG pwd' });
  assert.match(f1, /^[0-9a-f]{16}$/);
  assert.equal(f1, f2);
  assert.notEqual(f1, f3);
});

test('fingerprint depth and byte bounds prevent runaway canonicalization', () => {
  const deep = { a: { b: { c: { d: { e: { f: { g: { h: 'x' } } } } } } } };
  assert.equal(typeof canonicalizeArgsForHash(deep), 'string');
  const huge = 'PRIVATE-SECRET-ARG '.repeat(5000);
  const s = canonicalizeArgsForHash({ blob: huge });
  assert.ok(s.length <= 16384 + 100);
});

test('event accumulator never retains raw args, results, or notice text', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({
    type: 'tool_execution_start',
    timestamp: iso(T0),
    toolName: 'bash',
    args: { command: 'PRIVATE-SECRET-ARG echo secret', path: '/workspace/PRIVATE' },
  });
  acc.ingest({
    type: 'tool_execution_end',
    timestamp: iso(T0 + 2000),
    toolName: 'bash',
    result: { stdout: 'PRIVATE-RESULT', stderr: 'PRIVATE-ERR' },
  });
  acc.ingest({
    type: 'subagent.control',
    event: { type: 'steer', message: 'PRIVATE-NOTICE', noticeText: 'PRIVATE-TEXT' },
  });
  const t = acc.telemetry;
  assertNoPrivate(t);
  assert.equal(t.verifiedToolCalls, 1);
  assert.equal(t.toolExecutionSumMs, 2000);
  assert.equal(t.repeatedTools.length, 1);
  assert.match(t.repeatedTools[0].argsFingerprint, /^[0-9a-f]{16}$/);
});

test('event accumulator counts polling and repeated tool fingerprints', () => {
  const acc = createEventEfficiencyAccumulator();
  for (let i = 0; i < 3; i++) {
    acc.ingest({
      type: 'tool_execution_start',
      timestamp: iso(T0 + i * 1000),
      toolName: 'read',
      args: { path: 'fixed-file', mode: 'read' },
    });
    acc.ingest({
      type: 'tool_execution_end',
      timestamp: iso(T0 + i * 1000 + 500),
      toolName: 'read',
      state: i === 2 ? 'failed' : 'completed',
    });
  }
  for (let i = 0; i < 6; i++) {
    acc.ingest({ type: 'bg_wait', timestamp: iso(T0 + 100000 + i) });
  }
  const t = acc.telemetry;
  assert.equal(t.pollCallCount, 6);
  const fp = t.repeatedTools[0];
  assert.equal(fp.count, 3);
  assert.equal(fp.errorCount, 1);
});

test('event accumulator builds TTFT and inference intervals from message events', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({
    type: 'message_start',
    timestamp: iso(T0),
    message: { role: 'assistant', timestamp: iso(T0 - 100) },
  });
  acc.ingest({
    type: 'first_token',
    timestamp: iso(T0 + 250),
  });
  acc.ingest({
    type: 'message_end',
    timestamp: iso(T0 + 3000),
    message: { role: 'assistant', model: 'zai/glm-5.4', thinkingLevel: 'high' },
    usage: {
      output: 500,
      input: 400,
      cacheRead: 200,
      cacheWrite: 50,
      reasoning: 100,
      window: 1200,
      durationMs: 3000,
    },
  });
  const t = acc.telemetry;
  assert.equal(t.verifiedAssistantTurns, 1);
  assert.equal(t.ttftSamplesMs.length, 1);
  assert.equal(t.ttftSamplesMs[0], 250);
  assert.equal(t.streamStartLatenciesMs.length, 1);
  assert.equal(t.streamStartLatenciesMs[0], 100);
  assert.equal(t.verifiedAssistantOutputTokens, 500);
  assert.equal(t.verifiedAssistantInferenceMs, 3000);
  assert.equal(t.observedProvider, null); // model was a single string, not provider/model split
  assert.equal(t.contextGrowthSeries.length, 1);
  assert.equal(t.contextGrowthSeries[0].windowTokens, 1200);
  assertNoPrivate(t);
});

test('accumulator reset clears all state on truncation', () => {
  const acc = createEventEfficiencyAccumulator();
  acc.ingest({ type: 'bg_wait', timestamp: iso(T0) });
  acc.ingest({ type: 'bg_wait', timestamp: iso(T0 + 1) });
  assert.equal(acc.telemetry.pollCallCount, 2);
  acc.reset();
  assert.equal(acc.telemetry.pollCallCount, 0);
  assert.deepEqual(acc.telemetry.repeatedTools, []);
});
