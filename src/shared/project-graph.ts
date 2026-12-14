// Pure, deterministic project task-graph analysis. Task files are parsed and normalized by the
// server loader; this module derives resolved/missing dependencies, canonical cycle traces, and
// honest blocking/diagnostic information without touching disk or exposing raw paths.
import { TASK_LIMITS } from './constants.js';
import type {
  ProjectGraphEdge,
  ProjectGraphState,
  TaskBlockReason,
  TaskBlockingInfo,
  TaskDiagnosticIssue,
  TaskRecord,
  TaskStatus,
} from './types.js';

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const emptyBlocking = (): TaskBlockingInfo => ({
  isBlocked: false,
  reasons: [],
  unsatisfiedDependencyIds: [],
  missingDependencyIds: [],
  cycleDependencyIds: [],
});

const ACTIVE_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'in_progress',
  'qa',
  'review',
  'blocked',
]);

const ACTIVE_UNSATISFIED_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  'in_progress',
  'qa',
  'review',
]);

export interface ProjectGraphAnalysis {
  tasks: TaskRecord[];
  graph: ProjectGraphState;
  issues: TaskDiagnosticIssue[];
}

/**
 * Edge orientation is `dep -> task`: an edge { source, target } means `source` is a prerequisite of
 * `target`. Resolved dependencies exist only between tasks in the same project; missing deps are
 * never synthesized into nodes.
 */
export function analyzeProjectTaskGraph(tasks: TaskRecord[]): ProjectGraphAnalysis {
  const ids = new Set(tasks.map((t) => t.id));
  const byId = new Map(tasks.map((t) => [t.id, t]));

  const nodes = [...ids].sort(compareStr);

  const baseTasks = nodes.map((id) => {
    const t = byId.get(id)!;
    const seen = new Set<string>();
    const resolvedDependsOn: string[] = [];
    const missingDependsOn: string[] = [];
    for (const dep of t.dependsOn) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      if (ids.has(dep)) resolvedDependsOn.push(dep);
      else missingDependsOn.push(dep);
    }
    resolvedDependsOn.sort(compareStr);
    missingDependsOn.sort(compareStr);
    return {
      ...t,
      dependsOn: [...resolvedDependsOn, ...missingDependsOn].sort(compareStr),
      resolvedDependsOn,
      missingDependsOn,
      dependents: [],
      blocking: emptyBlocking(),
    };
  });

  const edgeKeys = new Set<string>();
  const edges: ProjectGraphEdge[] = [];
  for (const t of baseTasks) {
    for (const dep of t.resolvedDependsOn) {
      const key = `${dep}\0${t.id}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ source: dep, target: t.id });
    }
  }
  edges.sort((a, b) => compareStr(a.source, b.source) || compareStr(a.target, b.target));

  // Reverse adjacency: target -> sources (prerequisites), for dependents and cycle ancestors.
  const reverseAdj = new Map<string, string[]>();
  for (const id of nodes) reverseAdj.set(id, []);
  for (const e of edges) reverseAdj.get(e.target)!.push(e.source);
  for (const list of reverseAdj.values()) list.sort(compareStr);

  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const id of nodes) {
    adjacency.set(id, []);
    inDegree.set(id, 0);
  }
  for (const e of edges) {
    adjacency.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }
  for (const list of adjacency.values()) list.sort(compareStr);

  // Deterministic Kahn's topological sort.
  const queue = nodes.filter((id) => inDegree.get(id) === 0).sort(compareStr);
  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
    queue.sort(compareStr);
  }

  const topoSet = new Set(topologicalOrder);
  const hasCycle = topologicalOrder.length !== nodes.length;

  let cycleNodeIds: string[] = [];
  let cycles: string[][] = [];

  if (hasCycle) {
    const cycleNodeSet = new Set<string>();
    const cycleSignatures = new Set<string>();
    const color = new Map<string, 0 | 1 | 2>();
    const stack: string[] = [];
    const stackIndex = new Map<string, number>();

    const recordCycle = (rawCycle: string[]): void => {
      for (const id of rawCycle) cycleNodeSet.add(id);
      if (cycles.length >= TASK_LIMITS.maxCycleTraces) return;
      let minIdx = 0;
      for (let i = 1; i < rawCycle.length; i++) {
        if (compareStr(rawCycle[i], rawCycle[minIdx]) < 0) minIdx = i;
      }
      const rotated = [...rawCycle.slice(minIdx), ...rawCycle.slice(0, minIdx)];
      const trace = [...rotated, rotated[0]];
      const sig = trace.join('\0');
      if (!cycleSignatures.has(sig)) {
        cycleSignatures.add(sig);
        cycles.push(trace);
      }
    };

    const dfs = (nodeId: string): void => {
      color.set(nodeId, 1);
      stackIndex.set(nodeId, stack.length);
      stack.push(nodeId);
      for (const next of adjacency.get(nodeId) ?? []) {
        const state = color.get(next) ?? 0;
        if (state === 1) {
          const start = stackIndex.get(next)!;
          recordCycle(stack.slice(start));
        } else if (state === 0) {
          dfs(next);
        }
      }
      stack.pop();
      stackIndex.delete(nodeId);
      color.set(nodeId, 2);
    };

    for (const id of nodes) if ((color.get(id) ?? 0) === 0) dfs(id);

    cycleNodeIds = [...cycleNodeSet].sort(compareStr);
    cycles.sort((a, b) => compareStr(a.join('\0'), b.join('\0')));
  }

  const cycleNodeSet = new Set(cycleNodeIds);

  // Collect transitive prerequisites (ancestors following edges backwards).
  const ancestorsOf = (start: string): string[] => {
    const seen = new Set<string>();
    const work: string[] = [start];
    while (work.length) {
      const cur = work.pop()!;
      for (const src of reverseAdj.get(cur) ?? []) {
        if (!seen.has(src)) {
          seen.add(src);
          work.push(src);
        }
      }
    }
    return [...seen].sort(compareStr);
  };

  // Dependents: reverse of resolvedDependsOn.
  const dependentsMap = new Map<string, string[]>(nodes.map((id) => [id, []]));
  for (const t of baseTasks) {
    for (const dep of t.resolvedDependsOn) dependentsMap.get(dep)!.push(t.id);
  }
  for (const list of dependentsMap.values()) list.sort(compareStr);

  const issues: TaskDiagnosticIssue[] = [];
  const analyzed = baseTasks.map((t): TaskRecord => {
    const inCycle = cycleNodeSet.has(t.id);
    const unpopped = hasCycle && !topoSet.has(t.id);
    const reasons: TaskBlockReason[] = [];
    const unsatisfiedDependencyIds = t.resolvedDependsOn
      .filter((d) => byId.get(d)!.status !== 'done')
      .sort(compareStr);
    const missingDependencyIds = [...t.missingDependsOn];
    const cycleAncestors = inCycle || unpopped ? ancestorsOf(t.id) : [];
    const selfCycle = t.resolvedDependsOn.includes(t.id);
    const cycleDependencyIds = [
      ...(selfCycle ? [t.id] : []),
      ...cycleAncestors.filter((a) => cycleNodeSet.has(a) && a !== t.id),
    ].sort(compareStr);

    if (t.status === 'done') {
      if (inCycle) {
        reasons.push('dependency-cycle');
      }
    } else {
      if (t.status === 'blocked') reasons.push('explicit-blocked-status');
      if (t.status === 'unsupported') reasons.push('unsupported-status');
      if (unsatisfiedDependencyIds.length) reasons.push('unsatisfied-dependency');
      if (missingDependencyIds.length) reasons.push('missing-dependency');
      if (inCycle || unpopped) reasons.push('dependency-cycle');
    }

    return {
      ...t,
      dependents: dependentsMap.get(t.id) ?? [],
      blocking: {
        isBlocked: reasons.length > 0,
        reasons,
        unsatisfiedDependencyIds,
        missingDependencyIds,
        cycleDependencyIds,
      },
    };
  });

  // Honesty diagnostics that never mutate status.
  for (const t of analyzed) {
    for (const depId of t.missingDependsOn) {
      issues.push({
        code: 'missing-dependency',
        severity: 'error',
        file: t.fileName,
        taskId: t.id,
        refId: depId,
        message: 'Referenced dependency does not exist in this project',
      });
    }
  }

  for (const t of analyzed) {
    const unsatisfied =
      t.resolvedDependsOn.some((d) => byId.get(d)!.status !== 'done') ||
      t.missingDependsOn.length > 0;
    if (t.status === 'done' && unsatisfied) {
      issues.push({
        code: 'done-with-unsatisfied-dependency',
        severity: 'warning',
        file: t.fileName,
        taskId: t.id,
        refId: null,
        message: 'Completed task has an unsatisfied or missing dependency',
      });
    } else if (ACTIVE_UNSATISFIED_STATUSES.has(t.status) && unsatisfied) {
      issues.push({
        code: 'active-with-unsatisfied-dependency',
        severity: 'warning',
        file: t.fileName,
        taskId: t.id,
        refId: null,
        message: 'Active task has an unsatisfied or missing dependency',
      });
    }
  }

  const activeCount = analyzed.filter((t) => ACTIVE_STATUSES.has(t.status)).length;
  if (activeCount > 1) {
    issues.push({
      code: 'multiple-active-tasks',
      severity: 'info',
      file: null,
      taskId: null,
      refId: null,
      message: 'Multiple active tasks in project',
    });
  }

  for (let i = 0; i < cycles.length; i++) {
    issues.push({
      code: 'dependency-cycle',
      severity: 'error',
      file: null,
      taskId: null,
      refId: null,
      message: 'Dependency cycle detected',
    });
  }

  let graph: ProjectGraphState;
  if (nodes.length === 0) {
    graph = { status: 'empty', nodes: [], edges: [] };
  } else if (hasCycle) {
    graph = { status: 'cycle', nodes, edges, cycleNodeIds, cycles };
  } else {
    graph = { status: 'acyclic', nodes, edges, topologicalOrder };
  }

  return { tasks: analyzed, graph, issues };
}
