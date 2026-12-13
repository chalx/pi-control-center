import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeWorkflowGraph } from '../dist/shared/graph.js';
import { demo, demoCyclicSnapshot, demoMissingGraphSnapshot } from '../dist/server/demo.js';

test('analyzeWorkflowGraph handles missing, empty and invalid graphs without inventing edges', () => {
  assert.deepEqual(analyzeWorkflowGraph(null), { status: 'missing', reason: 'no-graph' });
  assert.deepEqual(analyzeWorkflowGraph(undefined), { status: 'missing', reason: 'no-graph' });
  assert.deepEqual(analyzeWorkflowGraph({ nodes: [], edges: [] }), {
    status: 'missing',
    reason: 'empty-graph',
  });
  assert.deepEqual(
    analyzeWorkflowGraph({
      nodes: [{ id: 'a', label: 'A', state: 'running', runId: null }],
      edges: [{ source: 'a', target: 'missing' }],
    }),
    { status: 'missing', reason: 'invalid-graph' },
  );
  assert.deepEqual(
    analyzeWorkflowGraph({
      nodes: [
        { id: 'a', label: 'A', state: 'running', runId: null },
        { id: 'a', label: 'A2', state: 'running', runId: null },
      ],
      edges: [],
    }),
    { status: 'missing', reason: 'invalid-graph' },
  );
});

test('analyzeWorkflowGraph is deterministic regardless of input node and edge ordering', () => {
  const g1 = {
    nodes: [
      { id: 'review', label: 'reviewer', state: 'waiting', runId: 'review' },
      { id: 'planner', label: 'planner', state: 'completed', runId: 'planner' },
      { id: 'data', label: 'frontend', state: 'running', runId: 'data' },
      { id: 'domain', label: 'backend', state: 'completed', runId: 'domain' },
      { id: 'qa', label: 'qa', state: 'waiting', runId: 'qa' },
    ],
    edges: [
      { source: 'qa', target: 'review' },
      { source: 'domain', target: 'qa' },
      { source: 'planner', target: 'domain' },
      { source: 'data', target: 'qa' },
      { source: 'planner', target: 'data' },
    ],
  };
  const g2 = {
    nodes: [...g1.nodes].reverse(),
    edges: [...g1.edges].reverse(),
  };

  const a1 = analyzeWorkflowGraph(g1);
  const a2 = analyzeWorkflowGraph(g2);
  assert.equal(a1.status, 'acyclic');
  assert.deepEqual(a1, a2);
  assert.deepEqual(a1.topologicalOrder, ['planner', 'data', 'domain', 'qa', 'review']);
});

test('analyzeWorkflowGraph detects self-loops and multi-node cycles before layout', () => {
  const selfLoop = analyzeWorkflowGraph({
    nodes: [{ id: 'a', label: 'A', state: 'running', runId: null }],
    edges: [{ source: 'a', target: 'a' }],
  });
  assert.equal(selfLoop.status, 'cycle');
  assert.deepEqual(selfLoop.cycleNodeIds, ['a']);
  assert.deepEqual(selfLoop.cycles, [['a', 'a']]);

  const multi = analyzeWorkflowGraph(demoCyclicSnapshot().runs.find((r) => r.id === 'data').graph);
  assert.equal(multi.status, 'cycle');
  assert.deepEqual(multi.cycleNodeIds, ['step-a', 'step-b', 'step-c']);
  assert.deepEqual(multi.cycles, [['step-a', 'step-b', 'step-c', 'step-a']]);
});

test('demo fixtures conform to contractVersion 2 and preserve demo/live separation', () => {
  const snap = demo(1760000000000);
  assert.equal(snap.mode, 'demo');
  assert.equal(snap.contractVersion, 2);
  assert.equal('history' in snap, false);
  assert.equal(snap.runs.length, 6);
  assert.equal(snap.sessions.length, 1);
  assert.equal(snap.missions.length, 1);
  assert.equal(snap.goals.length, 1);
  assert.equal(snap.quota.source, 'demo');

  const dagRun = snap.runs.find((r) => r.id === 'data');
  assert.equal(analyzeWorkflowGraph(dagRun.graph).status, 'acyclic');
  const soloRun = snap.runs.find((r) => r.id === 'audit-solo');
  assert.equal(soloRun.graph, null);

  const missing = demoMissingGraphSnapshot(1760000000000);
  assert.ok(missing.runs.every((r) => r.graph === null));
});
