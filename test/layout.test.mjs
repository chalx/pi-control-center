import test from 'node:test';
import assert from 'node:assert/strict';
import {
  layoutWorkflowGraph,
  NODE_HEIGHT,
  NODE_WIDTH,
} from '../dist/shared/layout.js';
import { demo, demoCyclicSnapshot, demoMissingGraphSnapshot } from '../dist/server/demo.js';

test('layoutWorkflowGraph produces deterministic ELK coordinates across repeated calls and shuffled inputs', async () => {
  const baseGraph = demo(1760000000000).runs.find((r) => r.id === 'data').graph;
  assert.ok(baseGraph, 'demo workflow graph exists');

  const shuffledGraph = {
    nodes: [
      baseGraph.nodes[4],
      baseGraph.nodes[1],
      baseGraph.nodes[3],
      baseGraph.nodes[0],
      baseGraph.nodes[2],
    ],
    edges: [
      baseGraph.edges[4],
      baseGraph.edges[2],
      baseGraph.edges[0],
      baseGraph.edges[3],
      baseGraph.edges[1],
    ],
  };

  const first = await layoutWorkflowGraph(baseGraph, 'DOWN');
  const second = await layoutWorkflowGraph(baseGraph, 'DOWN');
  const fromShuffled = await layoutWorkflowGraph(shuffledGraph, 'DOWN');

  assert.equal(first.status, 'acyclic');
  assert.equal(first.direction, 'DOWN');
  assert.deepEqual(first, second);
  assert.deepEqual(first, fromShuffled);
  assert.equal(first.nodes.length, 5);
  assert.equal(first.edges.length, 5);
  for (const node of first.nodes) {
    assert.equal(node.width, NODE_WIDTH);
    assert.equal(node.height, NODE_HEIGHT);
    assert.equal(typeof node.x, 'number');
    assert.equal(typeof node.y, 'number');
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  }

  // Verify DOWN layering flows monotonically from upstream to downstream along Y axis.
  const byId = new Map(first.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get('planner').y < byId.get('domain').y);
  assert.ok(byId.get('planner').y < byId.get('data').y);
  assert.ok(byId.get('domain').y < byId.get('qa').y);
  assert.ok(byId.get('data').y < byId.get('qa').y);
  assert.ok(byId.get('qa').y < byId.get('review').y);
});

test('layoutWorkflowGraph supports RIGHT direction deterministically', async () => {
  const baseGraph = demo(1760000000000).runs.find((r) => r.id === 'data').graph;
  const reversed = {
    nodes: [...baseGraph.nodes].reverse(),
    edges: [...baseGraph.edges].reverse(),
  };

  const rightA = await layoutWorkflowGraph(baseGraph, 'RIGHT');
  const rightB = await layoutWorkflowGraph(reversed, 'RIGHT');

  assert.equal(rightA.status, 'acyclic');
  assert.equal(rightA.direction, 'RIGHT');
  assert.deepEqual(rightA, rightB);

  // Verify RIGHT layering flows monotonically from upstream to downstream along X axis.
  const byId = new Map(rightA.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get('planner').x < byId.get('domain').x);
  assert.ok(byId.get('planner').x < byId.get('data').x);
  assert.ok(byId.get('domain').x < byId.get('qa').x);
  assert.ok(byId.get('data').x < byId.get('qa').x);
  assert.ok(byId.get('qa').x < byId.get('review').x);
});

test('layoutWorkflowGraph refuses cycles BEFORE ELK and reports offending traces and IDs', async () => {
  const cyclicGraph = demoCyclicSnapshot(1760000000000).runs.find((r) => r.id === 'data').graph;
  const result = await layoutWorkflowGraph(cyclicGraph, 'DOWN');

  assert.equal(result.status, 'cycle');
  assert.deepEqual(result.cycleNodeIds, ['step-a', 'step-b', 'step-c']);
  assert.deepEqual(result.cycles, [['step-a', 'step-b', 'step-c', 'step-a']]);
  assert.equal(result.nodes.length, 3);
  assert.equal(result.edges.length, 3);

  const selfLoop = await layoutWorkflowGraph(
    {
      nodes: [{ id: 'solo', label: 'solo', state: 'running', runId: null }],
      edges: [{ source: 'solo', target: 'solo' }],
    },
    'RIGHT',
  );
  assert.equal(selfLoop.status, 'cycle');
  assert.deepEqual(selfLoop.cycleNodeIds, ['solo']);
  assert.deepEqual(selfLoop.cycles, [['solo', 'solo']]);
});

test('layoutWorkflowGraph handles missing, empty and invalid graphs honestly', async () => {
  assert.deepEqual(await layoutWorkflowGraph(null), { status: 'missing', reason: 'no-graph' });
  assert.deepEqual(await layoutWorkflowGraph(undefined), { status: 'missing', reason: 'no-graph' });
  assert.deepEqual(await layoutWorkflowGraph({ nodes: [], edges: [] }), {
    status: 'missing',
    reason: 'empty-graph',
  });
  assert.deepEqual(
    await layoutWorkflowGraph({
      nodes: [{ id: 'a', label: 'A', state: 'running', runId: null }],
      edges: [{ source: 'a', target: 'dangling' }],
    }),
    { status: 'missing', reason: 'invalid-graph' },
  );
  assert.deepEqual(
    await layoutWorkflowGraph({
      nodes: [
        { id: 'dup', label: 'A', state: 'running', runId: null },
        { id: 'dup', label: 'B', state: 'completed', runId: null },
      ],
      edges: [],
    }),
    { status: 'missing', reason: 'invalid-graph' },
  );

  const missingSnap = demoMissingGraphSnapshot(1760000000000);
  for (const run of missingSnap.runs) {
    assert.deepEqual(await layoutWorkflowGraph(run.graph), {
      status: 'missing',
      reason: 'no-graph',
    });
  }
});
