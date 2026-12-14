import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProjectTaskGraph } from '../dist/shared/project-graph.js';

// Pure project task-graph analysis: deterministic ordering, canonical cycle traces, honest
// blocking derivation and diagnostics. Edge orientation is dep -> task ({ source, target } means
// source is a prerequisite of target). No filesystem access; every value is synthetic.

const T = (id, status, dependsOn = [], extra = {}) => ({
  id,
  fileName: `${id}.json`,
  title: id,
  priority: 'P1',
  status,
  dependsOn,
  ...extra,
});

const statuses = (analysis) => analysis.tasks.map((t) => [t.id, t.status]);

test('acyclic graph is deterministic across shuffled and reversed input order', () => {
  // B -> A and B -> C, A -> C: B before A, A before C, B before C.
  const make = () => [
    T('A', 'ready', ['B']),
    T('B', 'done', []),
    T('C', 'backlog', ['A', 'B']),
  ];
  const base = analyzeProjectTaskGraph(make());
  assert.equal(base.graph.status, 'acyclic');
  assert.deepEqual(base.graph.nodes, ['A', 'B', 'C']);
  assert.deepEqual(base.graph.edges, [
    { source: 'A', target: 'C' },
    { source: 'B', target: 'A' },
    { source: 'B', target: 'C' },
  ]);
  const topo = base.graph.topologicalOrder;
  assert.ok(topo.indexOf('B') < topo.indexOf('A'), 'B precedes A');
  assert.ok(topo.indexOf('A') < topo.indexOf('C'), 'A precedes C');
  assert.ok(topo.indexOf('B') < topo.indexOf('C'), 'B precedes C');

  for (const shuffled of [make().reverse(), [make()[2], make()[0], make()[1]], make().sort(() => 0)] ) {
    const again = analyzeProjectTaskGraph(shuffled);
    assert.deepEqual(again.graph, base.graph, 'graph is order-independent');
    assert.deepEqual(again.issues, base.issues, 'issues are order-independent');
    assert.deepEqual(statuses(again), statuses(base), 'tasks are order-independent');
  }
});

test('3-node cycle marks cycle members and downstream dependents as blocked', () => {
  const analysis = analyzeProjectTaskGraph([
    T('CYC-001', 'ready', ['CYC-003']),
    T('CYC-002', 'ready', ['CYC-001']),
    T('CYC-003', 'ready', ['CYC-002']),
    T('CYC-004', 'ready', ['CYC-002']),
  ]);
  assert.equal(analysis.graph.status, 'cycle');
  assert.deepEqual(analysis.graph.cycleNodeIds, ['CYC-001', 'CYC-002', 'CYC-003']);
  assert.equal(analysis.graph.cycles.length, 1);
  assert.deepEqual(analysis.graph.cycles[0], ['CYC-001', 'CYC-002', 'CYC-003', 'CYC-001']);

  const byId = new Map(analysis.tasks.map((t) => [t.id, t]));
  for (const id of ['CYC-001', 'CYC-002', 'CYC-003']) {
    const t = byId.get(id);
    assert.equal(t.blocking.isBlocked, true, `${id} blocked by cycle`);
    assert.ok(t.blocking.reasons.includes('dependency-cycle'), `${id} has dependency-cycle reason`);
  }
  const downstream = byId.get('CYC-004');
  assert.equal(downstream.blocking.isBlocked, true, 'downstream of cycle is blocked');
  assert.ok(downstream.blocking.reasons.includes('dependency-cycle'));
  assert.deepEqual(downstream.blocking.cycleDependencyIds, ['CYC-001', 'CYC-002', 'CYC-003']);

  const cycleIssues = analysis.issues.filter((i) => i.code === 'dependency-cycle');
  assert.equal(cycleIssues.length, 1, 'one cycle trace yields one cycle issue');
  assert.equal(cycleIssues[0].severity, 'error');
});

test('self-cycle includes its own id in cycleDependencyIds', () => {
  const analysis = analyzeProjectTaskGraph([T('SELF-001', 'ready', ['SELF-001'])]);
  assert.equal(analysis.graph.status, 'cycle');
  assert.deepEqual(analysis.graph.cycleNodeIds, ['SELF-001']);
  const t = analysis.tasks[0];
  assert.equal(t.blocking.isBlocked, true);
  assert.deepEqual(t.blocking.cycleDependencyIds, ['SELF-001'], 'self-cycle lists its own id');
  assert.ok(t.blocking.reasons.includes('dependency-cycle'));
});

test('missing dependencies are reported but never synthesized into nodes', () => {
  const analysis = analyzeProjectTaskGraph([
    T('MISS-001', 'done', []),
    T('MISS-002', 'ready', ['MISS-001', 'MISS-999']),
  ]);
  assert.deepEqual(analysis.graph.nodes, ['MISS-001', 'MISS-002'], 'missing dep is not a node');
  const t = analysis.tasks.find((x) => x.id === 'MISS-002');
  assert.deepEqual(t.resolvedDependsOn, ['MISS-001']);
  assert.deepEqual(t.missingDependsOn, ['MISS-999']);
  assert.deepEqual(t.blocking.missingDependencyIds, ['MISS-999']);
  assert.ok(t.blocking.reasons.includes('missing-dependency'));

  const issue = analysis.issues.find((i) => i.code === 'missing-dependency');
  assert.ok(issue);
  assert.equal(issue.severity, 'error');
  assert.equal(issue.taskId, 'MISS-002');
  assert.equal(issue.refId, 'MISS-999');
});

test('blocked derivation covers all five reasons', () => {
  const analysis = analyzeProjectTaskGraph([
    T('EXPLICIT', 'blocked', []),
    T('UNSUPPORTED', 'unsupported', []),
    T('UNSAT', 'ready', ['NOT-DONE']),
    T('MISSING', 'ready', ['NO-SUCH']),
    T('CYC-A', 'done', ['CYC-B']),
    T('CYC-B', 'done', ['CYC-A']),
    T('NOT-DONE', 'in_progress', []),
  ]);
  const byId = new Map(analysis.tasks.map((t) => [t.id, t]));

  assert.deepEqual(byId.get('EXPLICIT').blocking.reasons, ['explicit-blocked-status']);
  assert.deepEqual(byId.get('UNSUPPORTED').blocking.reasons, ['unsupported-status']);
  assert.deepEqual(byId.get('UNSAT').blocking.reasons, ['unsatisfied-dependency']);
  assert.deepEqual(byId.get('MISSING').blocking.reasons, ['missing-dependency']);
  assert.deepEqual(byId.get('CYC-A').blocking.reasons, ['dependency-cycle']);
  assert.deepEqual(byId.get('CYC-B').blocking.reasons, ['dependency-cycle']);

  // A task with several simultaneous blockers reports every reason.
  const multi = analyzeProjectTaskGraph([
    T('M', 'blocked', ['NOT-DONE', 'NO-SUCH']),
    T('NOT-DONE', 'in_progress', []),
  ]).tasks.find((x) => x.id === 'M');
  assert.deepEqual(multi.blocking.reasons, [
    'explicit-blocked-status',
    'unsatisfied-dependency',
    'missing-dependency',
  ]);
});

test('done-with-unsatisfied-dependency is flagged as a warning', () => {
  const analysis = analyzeProjectTaskGraph([
    T('A', 'done', ['B']),
    T('B', 'in_progress', []),
  ]);
  const issue = analysis.issues.find((i) => i.code === 'done-with-unsatisfied-dependency');
  assert.ok(issue);
  assert.equal(issue.severity, 'warning');
  assert.equal(issue.taskId, 'A');
  // A done task is not blocked by an unsatisfied dep (honesty is a warning, not a status change).
  assert.equal(analysis.tasks.find((x) => x.id === 'A').blocking.isBlocked, false);
});

test('active-with-unsatisfied-dependency is flagged as a warning', () => {
  const analysis = analyzeProjectTaskGraph([
    T('A', 'in_progress', ['B']),
    T('B', 'backlog', []),
  ]);
  const issue = analysis.issues.find((i) => i.code === 'active-with-unsatisfied-dependency');
  assert.ok(issue);
  assert.equal(issue.severity, 'warning');
  assert.equal(issue.taskId, 'A');
});

test('multiple active tasks is reported once as info', () => {
  const single = analyzeProjectTaskGraph([T('A', 'in_progress', []), T('B', 'backlog', [])]);
  assert.equal(single.issues.filter((i) => i.code === 'multiple-active-tasks').length, 0);

  const multi = analyzeProjectTaskGraph([
    T('A', 'in_progress', []),
    T('B', 'review', []),
    T('C', 'backlog', []),
  ]);
  const issues = multi.issues.filter((i) => i.code === 'multiple-active-tasks');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'info');
});

test('empty input yields an empty graph', () => {
  const analysis = analyzeProjectTaskGraph([]);
  assert.deepEqual(analysis.graph, { status: 'empty', nodes: [], edges: [] });
  assert.deepEqual(analysis.tasks, []);
  assert.deepEqual(analysis.issues, []);
});

test('dependents are populated in sorted order', () => {
  const analysis = analyzeProjectTaskGraph([
    T('A', 'done', []),
    T('B', 'ready', ['A']),
    T('C', 'ready', ['A']),
  ]);
  const a = analysis.tasks.find((x) => x.id === 'A');
  assert.deepEqual(a.dependents, ['B', 'C']);
});
