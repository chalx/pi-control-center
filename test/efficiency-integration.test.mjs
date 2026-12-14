import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createIndexer, LIMITS } from '../dist/server/indexer.js';
import { parseArgs, serverOptions, createApp } from '../dist/server/server.js';
import { snapshotDigest } from '../dist/server/sse.js';
import { demo } from '../dist/server/demo.js';

// PCC-007 Writer 3 integration coverage: budgets CLI flag, indexer -> efficiency wiring, quiet
// update determinism, event-shrink telemetry reset, workflow-aggregate dedup, Fastify HTTP/SSE
// boundaries and demo isolation. Every value is synthetic; PRIVATE-* markers and raw commands/paths
// must never reach a serialized snapshot or digest.
const HERE = fileURLToPath(new URL('.', import.meta.url));
const FX = join(HERE, 'fixtures', 'efficiency');
const RUNS = join(FX, 'runs');
const NOW = Date.parse('2025-10-09T17:00:00.000Z');
const NO_LEAK = ['PRIVATE-', '/sessions/', '/workspace/', '/runs/', '/Users/', '/home/', '/etc/', '~/fx', '@example', 'sk-'];
const assertNoPrivate = (value, markers = NO_LEAK) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const m of markers) assert.ok(!text.includes(m), `serialized output must not contain ${m}`);
};
async function tmp() {
  return mkdtemp(join(tmpdir(), 'pcc-eff-int-'));
}

// ---------------------------------------------------------------------------
// CLI --budgets flag + serverOptions compatibility
// ---------------------------------------------------------------------------

test('--budgets parses a value, rejects a missing value and NUL, and defaults to null', () => {
  const opts = parseArgs(['--budgets', '/tmp/budgets.json']);
  assert.equal(opts.budgetsFile, '/tmp/budgets.json');
  assert.equal(parseArgs([]).budgetsFile, null);
  assert.throws(() => parseArgs(['--budgets']), /--budgets requires a value$/);
  assert.throws(() => parseArgs(['--budgets', 'a\0b']), /Invalid --budgets$/);
});

test('serverOptions stays 6-key without --budgets and spreads budgetsFile only when present', () => {
  const empty = serverOptions(parseArgs([]));
  assert.deepEqual(Object.keys(empty).sort(), [
    'demoMode',
    'missionsRoot',
    'roots',
    'sessionScan',
    'sessionsRoot',
    'summaries',
  ]);
  assert.equal('budgetsFile' in empty, false);
  const withBudgets = serverOptions(parseArgs(['--budgets', '/tmp/budgets.json']));
  assert.equal(withBudgets.budgetsFile, '/tmp/budgets.json');
});

// ---------------------------------------------------------------------------
// Committed fixture indexing -> efficiency wiring
// ---------------------------------------------------------------------------

test('indexing the efficiency fixtures wires analyzeEfficiencySnapshot into the snapshot', async () => {
  const snapshot = await createIndexer({
    roots: [RUNS],
    missionsRoot: join(FX, 'missions'),
    projectRoots: [join(FX, 'tasks')],
    budgetsFile: join(FX, 'budgets', 'valid.json'),
    now: () => NOW,
  }).update();

  assert.equal(snapshot.runs.length, 13);
  assert.ok(snapshot.efficiency, 'snapshot.efficiency is present');
  assert.deepEqual(Object.keys(snapshot.efficiency).sort(), [
    'anomalies',
    'budgets',
    'capabilities',
    'models',
    'recommendations',
    'runs',
    'summary',
    'tasks',
  ]);

  const s = snapshot.efficiency.summary;
  assert.equal(s.totalRuns, 13);
  assert.equal(s.truncatedEventRuns, 1);
  assert.equal(s.missingMetricsRuns, 1);
  assert.ok(s.confirmedStallRuns >= 1, 'eff-stalled is a confirmed stall');
  assert.ok(s.excessivePollingRuns >= 1, 'eff-repeat-poll polls excessively');
  assert.ok(s.repeatedToolRuns >= 1, 'eff-repeat-poll repeats tools');
  assert.ok(s.repeatedCycleGroups >= 1, 'eff-cycle-* forms a fix/review cycle');
  assert.ok(s.budgetExceededRuns >= 1, 'eff-slow-budget exceeds soft budget');

  // Budgets loaded from the valid CLI config file, never enforced.
  assert.equal(snapshot.efficiency.budgets.mode, 'cli-config');
  assert.equal(snapshot.efficiency.budgets.enforced, false);

  // Task rollup entries are keyed by the configured task projects (correlation depth is the
  // efficiency engine's concern; wiring only requires the rollup array to be populated).
  assert.deepEqual(snapshot.efficiency.tasks.map((t) => t.taskId).sort(), ['EFF-001', 'EFF-002']);

  // Anomalies carry the expected kinds from the fixture set.
  const kinds = new Set(snapshot.efficiency.anomalies.map((a) => a.kind));
  assert.ok(kinds.has('confirmed-stall'));
  assert.ok(kinds.has('repeated-tool-call'));
  assert.ok(kinds.has('excessive-polling'));
  assert.ok(kinds.has('budget-exceeded'));
  assert.ok(kinds.has('repeated-fix-review-cycle'));

  assertNoPrivate(snapshot);
});

// ---------------------------------------------------------------------------
// Quiet update determinism
// ---------------------------------------------------------------------------

test('an unchanged update reads nothing and returns a deep-equal efficiency snapshot', async () => {
  const base = await tmp();
  try {
    await cp(RUNS, join(base, 'runs'), { recursive: true });
    const ix = createIndexer({
      roots: [join(base, 'runs')],
      missionsRoot: join(FX, 'missions'),
      projectRoots: [join(FX, 'tasks')],
      budgetsFile: join(FX, 'budgets', 'valid.json'),
      now: () => NOW,
    });
    const first = await ix.update();
    assert.ok(first.index.statusReads > 0);
    const second = await ix.update();
    assert.deepEqual(
      {
        statusReads: second.index.statusReads,
        pointerReads: second.index.pointerReads,
        headerReads: second.index.headerReads,
        recordReads: second.index.recordReads,
        eventBytesRead: second.index.eventBytesRead,
        sessionBytesRead: second.index.sessionBytesRead,
        truncations: second.index.truncations,
      },
      { statusReads: 0, pointerReads: 0, headerReads: 0, recordReads: 0, eventBytesRead: 0, sessionBytesRead: 0, truncations: 0 },
    );
    assert.deepEqual(second.efficiency, first.efficiency);
    assert.deepEqual(second.index.limits, { ...LIMITS });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Event shrink -> telemetry reset
// ---------------------------------------------------------------------------

test('shrinking events.jsonl resets the event accumulator and drops stale telemetry', async () => {
  const base = await tmp();
  try {
    await cp(RUNS, join(base, 'runs'), { recursive: true });
    const root = join(base, 'runs');
    const ix = createIndexer({
      roots: [root],
      budgetsFile: join(FX, 'budgets', 'valid.json'),
      now: () => NOW,
    });
    const before = await ix.update();
    assert.equal(before.efficiency.summary.excessivePollingRuns, 1, 'eff-repeat-poll present before shrink');
    assert.equal(before.efficiency.summary.repeatedToolRuns, 1);

    // Replace eff-repeat-poll/events.jsonl with only its first line (subagent.run.started).
    const eventsPath = join(root, 'eff-repeat-poll', 'events.jsonl');
    const firstLine = (await readFile(eventsPath, 'utf8')).split('\n').find((l) => l.trim()) ?? '';
    await writeFile(eventsPath, firstLine + '\n');

    const after = await ix.update();
    assert.ok(after.index.truncations >= 1, 'shrink is reported as a truncation');
    assert.equal(after.efficiency.summary.excessivePollingRuns, 0, 'poll telemetry reset on shrink');
    assert.equal(after.efficiency.summary.repeatedToolRuns, 0, 'repeated-tool telemetry reset on shrink');
    assertNoPrivate(after);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Workflow-aggregate dedup wiring
// ---------------------------------------------------------------------------

test('a workflow aggregate with live children is excluded from counted leaf runs', async () => {
  const base = await tmp();
  try {
    const root = join(base, 'runs');
    const iso = (ms) => new Date(ms).toISOString();
    const T0 = Date.parse('2025-10-09T10:00:00.000Z');
    const writeRun = async (id, extra) => {
      const dir = join(root, id);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'status.json'),
        JSON.stringify({
          lifecycleArtifactVersion: 3,
          runId: id,
          sessionId: '00000000-0000-4000-8000-000000000200',
          mode: 'single',
          state: 'complete',
          agent: 'pcc-backend',
          cwd: '/workspace/Example-Efficiency',
          startedAt: iso(T0),
          endedAt: iso(T0 + 5000),
          durationMs: 5000,
          lastActivityAt: iso(T0 + 5000),
          totalTokens: { input: 1000, output: 500, total: 1500, window: 1500, windowPeak: 1500 },
          ...extra,
        }),
      );
    };
    await writeRun('agg', {
      mode: 'workflow',
      workflowChildren: {
        version: 1,
        workflowRunId: 'agg',
        children: [
          { runId: 'child-a', agent: 'pcc-backend', state: 'complete' },
          { runId: 'child-b', agent: 'pcc-backend', state: 'complete' },
        ],
      },
    });
    await writeRun('child-a', { parentWorkflowRunId: 'agg' });
    await writeRun('child-b', { parentWorkflowRunId: 'agg' });

    const snapshot = await createIndexer({ roots: [root], now: () => NOW }).update();
    assert.equal(snapshot.runs.length, 3);
    assert.equal(snapshot.efficiency.summary.countedLeafRuns, 2);
    assert.equal(snapshot.efficiency.summary.excludedAggregateRuns, 1);
    assert.deepEqual(
      snapshot.efficiency.runs.find((r) => r.runId === 'agg').isWorkflowAggregate,
      true,
    );
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Demo isolation + synthetic efficiency
// ---------------------------------------------------------------------------

test('demo(now) preserves 6 runs, 5 data events, the 5-node graph and adds efficiency', () => {
  const d = demo(NOW);
  assert.equal(d.runs.length, 6);
  const data = d.runs.find((r) => r.id === 'data');
  assert.equal(data.events.length, 5);
  assert.deepEqual(data.tokenBreakdown, { input: 46224, output: 17976, window: 64800, windowPeak: 66400 });
  assert.equal(d.missions[0].usageTokens, 125200);
  assert.equal(d.goals[0].tokensUsed, 125200);

  const graph = d.taskProjects.projects[0].graph;
  assert.deepEqual(graph.nodes, ['DEMO-001', 'DEMO-002', 'DEMO-003', 'DEMO-004', 'DEMO-005']);
  // The demo TASK DAG is a 5-node chain (DEMO-001 -> 005) with 4 edges; the 5-edge graph is
  // the `data` workflowGraph asserted by e2e/inspector-and-states.spec.ts.
  assert.equal(graph.edges.length, 4);
  assert.equal(graph.status, 'acyclic');

  // Planner is an aggregate covered by live children -> excluded from the DEMO-003 rollup.
  assert.equal(d.efficiency.summary.totalRuns, 6);
  assert.equal(d.efficiency.summary.countedLeafRuns, 5);
  assert.equal(d.efficiency.summary.excludedAggregateRuns, 1);
  const demo3 = d.efficiency.tasks.find((t) => t.taskId === 'DEMO-003');
  assert.deepEqual(demo3.excludedAggregateRunIds, ['planner']);
  assert.equal(d.efficiency.budgets.mode, 'demo-synthetic');

  assertNoPrivate(d);
});

test('demo mode ignores a budgetsFile and never touches the filesystem', async () => {
  const missing = join(await tmp(), 'does-not-exist', 'budgets.json');
  const app = createApp({ demoMode: true, budgetsFile: missing, now: () => NOW });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const res = await fetch(`${base}/api/snapshot`);
    assert.equal(res.status, 200);
    const snapshot = await res.json();
    assert.equal(snapshot.mode, 'demo');
    assert.equal(snapshot.efficiency.budgets.mode, 'demo-synthetic');
    assert.equal(snapshot.efficiency.budgets.enforced, false);
    // The configured budgets file was never created or read.
    await assert.rejects(readFile(missing));
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Fastify HTTP guard + SSE digest
// ---------------------------------------------------------------------------

test('the local HTTP boundary is GET-only and serves efficiency in the snapshot', async () => {
  const app = createApp({ demoMode: true, now: () => NOW });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const ok = await fetch(`${base}/api/snapshot`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.ok(body.efficiency, 'GET snapshot carries efficiency');
    assert.equal(body.efficiency.budgets.mode, 'demo-synthetic');

    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      const res = await fetch(`${base}/api/snapshot`, { method });
      assert.equal(res.status, 405, method);
      // HEAD responses never carry a body; every other method gets the exact read-only text.
      if (method !== 'HEAD') assert.equal(await res.text(), 'Read-only');
    }
    // No new routes exist for PCC-007: unknown paths and query strings stay 404.
    for (const path of ['/api/efficiency', '/api/control/stop', '/api/snapshot?x=1', '//api/snapshot']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 404, path);
    }
  } finally {
    await app.close();
  }
});

test('snapshotDigest includes efficiency and is stable for a pinned demo timestamp', () => {
  const a = snapshotDigest(demo(NOW));
  const b = snapshotDigest(demo(NOW));
  assert.equal(a, b);
  assert.ok(a.includes('"efficiency"'));
  const parsed = JSON.parse(a);
  assert.ok(parsed.efficiency, 'digest payload carries efficiency');
  assert.equal(parsed.efficiency.budgets.mode, 'demo-synthetic');
  assertNoPrivate(a);
});

test('the SSE stream emits a snapshot frame carrying efficiency', async () => {
  const app = createApp({ demoMode: true, now: () => NOW });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = app.server.address().port;
  try {
    const frame = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events' });
      req.on('error', reject);
      req.on('response', (res) => {
        let buffer = '';
        res.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          // Consume every complete frame: the first frame is "retry: 3000" with no data line.
          for (let idx = buffer.indexOf('\n\n'); idx >= 0; idx = buffer.indexOf('\n\n')) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLines = block.split('\n').filter((l) => l.startsWith('data:'));
            if (dataLines.length) {
              resolve(dataLines.map((l) => l.slice(5).trim()).join(''));
              req.destroy();
              return;
            }
          }
        });
      });
      req.end();
    });
    const snapshot = JSON.parse(frame);
    assert.ok(snapshot.efficiency, 'SSE snapshot frame carries efficiency');
    assertNoPrivate(frame);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Privacy regression across every serialized surface
// ---------------------------------------------------------------------------

test('no PRIVATE- marker, raw command or local path survives any serialized efficiency surface', async () => {
  const snapshot = await createIndexer({
    roots: [RUNS],
    missionsRoot: join(FX, 'missions'),
    projectRoots: [join(FX, 'tasks')],
    budgetsFile: join(FX, 'budgets', 'valid.json'),
    now: () => NOW,
  }).update();

  assertNoPrivate(snapshot);
  assertNoPrivate(snapshot.efficiency);
  assertNoPrivate(snapshotDigest(demo(NOW)));
  assertNoPrivate(demo(NOW).efficiency);

  // The recomputed per-run records and rollups carry no fingerprint of the fixtures' secret args.
  const text = JSON.stringify(snapshot.efficiency);
  for (const marker of ['PRIVATE-ARGS-SECRET', 'PRIVATE-CMD-SECRET', 'PRIVATE-PROMPT', 'PRIVATE-OUTPUT', 'PRIVATE-RESULT', 'PRIVATE-THINKING', 'PRIVATE-MISSION']) {
    assert.ok(!text.includes(marker), `efficiency output must not contain ${marker}`);
  }
});
