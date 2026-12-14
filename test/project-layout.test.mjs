import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  layoutProjectGraph,
  PROJECT_NODE_HEIGHT,
  PROJECT_NODE_WIDTH,
} from '../dist/shared/layout.js';
import { loadTaskProjects, toPublicProjects } from '../dist/server/tasks.js';
import { demo } from '../dist/server/demo.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TASK_FIXTURES = join(REPO_ROOT, 'test', 'fixtures', 'tasks');

async function loadFixtureProject(scenario) {
  const loaded = await loadTaskProjects({ projectRoots: [join(TASK_FIXTURES, scenario)] });
  const projects = toPublicProjects(loaded.projects);
  assert.equal(projects.length, 1, `expected single project for fixture ${scenario}`);
  return projects[0];
}

test('layoutProjectGraph produces deterministic DOWN coordinates across repeated and shuffled inputs', async () => {
  const project = await loadFixtureProject('valid-acyclic');
  assert.equal(project.graph.status, 'acyclic');

  const shuffled = {
    ...project,
    tasks: [project.tasks[3], project.tasks[1], project.tasks[0], project.tasks[2]],
    graph: {
      ...project.graph,
      nodes: [...project.graph.nodes].reverse(),
      edges: [...project.graph.edges].reverse(),
    },
  };

  const first = await layoutProjectGraph(project, 'DOWN');
  const second = await layoutProjectGraph(project, 'DOWN');
  const fromShuffled = await layoutProjectGraph(shuffled, 'DOWN');

  assert.equal(first.status, 'acyclic');
  assert.equal(first.direction, 'DOWN');
  assert.deepEqual(first, second);
  assert.deepEqual(first, fromShuffled);
  assert.equal(first.nodes.length, 4);
  assert.equal(first.edges.length, 4);

  for (const node of first.nodes) {
    assert.equal(node.width, PROJECT_NODE_WIDTH);
    assert.equal(node.height, PROJECT_NODE_HEIGHT);
    assert.equal(typeof node.x, 'number');
    assert.equal(typeof node.y, 'number');
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  }

  // Monotonic Y layering along dependency chain FX-001 -> FX-002 -> FX-003 -> FX-004.
  const byId = new Map(first.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get('FX-001').y < byId.get('FX-002').y);
  assert.ok(byId.get('FX-002').y < byId.get('FX-003').y);
  assert.ok(byId.get('FX-002').y < byId.get('FX-004').y);
  assert.ok(byId.get('FX-003').y < byId.get('FX-004').y);

  // Also verify deterministic layout on demo project with explicit mission correlation preserved.
  const demoProject = demo(1760000000000).taskProjects.projects[0];
  const demoA = await layoutProjectGraph(demoProject, 'DOWN');
  const demoB = await layoutProjectGraph(demoProject, 'DOWN');
  assert.equal(demoA.status, 'acyclic');
  assert.deepEqual(demoA, demoB);
  const demoById = new Map(demoA.nodes.map((n) => [n.id, n]));
  assert.ok(demoById.get('DEMO-001').y < demoById.get('DEMO-002').y);
  assert.ok(demoById.get('DEMO-002').y < demoById.get('DEMO-003').y);
  assert.ok(demoById.get('DEMO-003').y < demoById.get('DEMO-004').y);
  assert.ok(demoById.get('DEMO-004').y < demoById.get('DEMO-005').y);
  assert.equal(demoById.get('DEMO-003').correlatedMissions.length, 1);
});

test('layoutProjectGraph supports RIGHT direction deterministically with monotonic X layering', async () => {
  const project = await loadFixtureProject('valid-acyclic');
  const reversed = {
    ...project,
    tasks: [...project.tasks].reverse(),
    graph: {
      ...project.graph,
      nodes: [...project.graph.nodes].reverse(),
      edges: [...project.graph.edges].reverse(),
    },
  };

  const rightA = await layoutProjectGraph(project, 'RIGHT');
  const rightB = await layoutProjectGraph(reversed, 'RIGHT');

  assert.equal(rightA.status, 'acyclic');
  assert.equal(rightA.direction, 'RIGHT');
  assert.deepEqual(rightA, rightB);

  const byId = new Map(rightA.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get('FX-001').x < byId.get('FX-002').x);
  assert.ok(byId.get('FX-002').x < byId.get('FX-003').x);
  assert.ok(byId.get('FX-002').x < byId.get('FX-004').x);
  assert.ok(byId.get('FX-003').x < byId.get('FX-004').x);
});

test('layoutProjectGraph refuses cyclic and self-cyclic task graphs BEFORE ELK', async () => {
  const cyclic = await loadFixtureProject('cyclic');
  const result = await layoutProjectGraph(cyclic, 'DOWN');

  assert.equal(result.status, 'cycle');
  assert.deepEqual(result.cycleNodeIds, ['CYC-001', 'CYC-002', 'CYC-003']);
  assert.deepEqual(result.cycles, [['CYC-001', 'CYC-002', 'CYC-003', 'CYC-001']]);
  assert.equal(result.tasks.length, 4);
  assert.equal(result.edges.length, 4);

  const selfCycle = await loadFixtureProject('self-cycle');
  const selfResult = await layoutProjectGraph(selfCycle, 'RIGHT');
  assert.equal(selfResult.status, 'cycle');
  assert.deepEqual(selfResult.cycleNodeIds, ['SELF-001']);
  assert.deepEqual(selfResult.cycles, [['SELF-001', 'SELF-001']]);

  // Defensive check: manually constructed cyclic project mislabelled as acyclic is still refused before ELK.
  const mislabelled = {
    ...cyclic,
    status: 'ok',
    graph: {
      status: 'acyclic',
      nodes: ['CYC-001', 'CYC-002', 'CYC-003', 'CYC-004'],
      edges: [
        { source: 'CYC-001', target: 'CYC-002' },
        { source: 'CYC-002', target: 'CYC-003' },
        { source: 'CYC-003', target: 'CYC-001' },
      ],
      topologicalOrder: ['CYC-001', 'CYC-002', 'CYC-003', 'CYC-004'],
    },
  };
  const guarded = await layoutProjectGraph(mislabelled, 'DOWN');
  assert.equal(guarded.status, 'cycle');
  assert.deepEqual(guarded.cycleNodeIds, ['CYC-001', 'CYC-002', 'CYC-003']);
  assert.deepEqual(guarded.cycles, [['CYC-001', 'CYC-002', 'CYC-003', 'CYC-001']]);
});

test('layoutProjectGraph handles empty and degraded missing-dependency graphs honestly', async () => {
  const emptyProj = await loadFixtureProject('empty');
  assert.deepEqual(await layoutProjectGraph(emptyProj, 'DOWN'), { status: 'empty' });
  assert.deepEqual(
    await layoutProjectGraph({ ...emptyProj, tasks: [] }, 'RIGHT'),
    { status: 'empty' },
  );

  // Degraded graph with missing dependency MISS-999: renders only existing tasks and resolved edges.
  const missingDeps = await loadFixtureProject('missing-deps');
  assert.equal(missingDeps.status, 'degraded');
  const layout = await layoutProjectGraph(missingDeps, 'DOWN');
  assert.equal(layout.status, 'acyclic');
  assert.deepEqual(
    layout.nodes.map((n) => n.id),
    ['MISS-001', 'MISS-002'],
  );
  assert.deepEqual(layout.edges, [{ source: 'MISS-001', target: 'MISS-002' }]);
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get('MISS-001').y < byId.get('MISS-002').y);
  assert.deepEqual(byId.get('MISS-002').missingDependsOn, ['MISS-999']);

  // Demo degraded project (Demo-Issues-Showcase) lays out cleanly without synthesizing SHOW-999.
  const demoDegraded = demo(1760000000000).taskProjects.projects[1];
  const demoLayout = await layoutProjectGraph(demoDegraded, 'RIGHT');
  assert.equal(demoLayout.status, 'acyclic');
  assert.deepEqual(
    demoLayout.nodes.map((n) => n.id),
    ['SHOW-001', 'SHOW-002'],
  );
  const showById = new Map(demoLayout.nodes.map((n) => [n.id, n]));
  assert.ok(showById.get('SHOW-001').x < showById.get('SHOW-002').x);
});
