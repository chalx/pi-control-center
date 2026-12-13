import type { GraphEdge, GraphNode, WorkflowGraph } from './types.js';

export type GraphAnalysis =
  | {
      status: 'missing';
      reason: 'no-graph' | 'empty-graph' | 'invalid-graph';
    }
  | {
      status: 'cycle';
      nodes: GraphNode[];
      edges: GraphEdge[];
      cycleNodeIds: string[];
      cycles: string[][];
    }
  | {
      status: 'acyclic';
      nodes: GraphNode[];
      edges: GraphEdge[];
      topologicalOrder: string[];
    };

const MAX_CYCLE_TRACES = 16;

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validates a recorded workflowGraph and performs deterministic cycle detection
 * BEFORE any layout engine runs. Independent runs are never connected;
 * dangling edges or duplicate node IDs fail closed to `missing`.
 */
export function analyzeWorkflowGraph(
  graph: WorkflowGraph | null | undefined,
): GraphAnalysis {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return { status: 'missing', reason: 'no-graph' };
  }
  if (graph.nodes.length === 0) {
    return { status: 'missing', reason: 'empty-graph' };
  }

  const nodeIds = new Set<string>();
  for (const node of graph.nodes) {
    if (!node || typeof node.id !== 'string' || !node.id || nodeIds.has(node.id)) {
      return { status: 'missing', reason: 'invalid-graph' };
    }
    nodeIds.add(node.id);
  }

  const edgeKeys = new Set<string>();
  const dedupedEdges: GraphEdge[] = [];
  for (const edge of graph.edges) {
    if (
      !edge ||
      typeof edge.source !== 'string' ||
      typeof edge.target !== 'string' ||
      !nodeIds.has(edge.source) ||
      !nodeIds.has(edge.target)
    ) {
      return { status: 'missing', reason: 'invalid-graph' };
    }
    const key = `${edge.source}\0${edge.target}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      dedupedEdges.push({ source: edge.source, target: edge.target });
    }
  }

  const nodes = [...graph.nodes].sort((a, b) => compareStr(a.id, b.id));
  const edges = dedupedEdges.sort(
    (a, b) => compareStr(a.source, b.source) || compareStr(a.target, b.target),
  );

  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const node of nodes) {
    adjacency.set(node.id, []);
    inDegree.set(node.id, 0);
  }
  for (const edge of edges) {
    adjacency.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  // Deterministic Kahn's topological sort (always pick smallest lexicographical ready ID).
  const queue: string[] = [];
  for (const node of nodes) {
    if (inDegree.get(node.id) === 0) queue.push(node.id);
  }
  queue.sort(compareStr);

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        queue.push(next);
        queue.sort(compareStr);
      }
    }
  }

  if (topologicalOrder.length === nodes.length) {
    return { status: 'acyclic', nodes, edges, topologicalOrder };
  }

  // Extract bounded deterministic cycle traces and exact offending cycle node IDs.
  const cycleNodeSet = new Set<string>();
  const cycleSignatures = new Set<string>();
  const cycles: string[][] = [];

  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const stackIndex = new Map<string, number>();

  function recordCycle(rawCycle: string[]): void {
    for (const id of rawCycle) cycleNodeSet.add(id);
    if (cycles.length >= MAX_CYCLE_TRACES) return;
    // Canonicalize starting at lexicographically smallest node in the cycle.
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
  }

  function dfs(nodeId: string): void {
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
  }

  for (const node of nodes) {
    if ((color.get(node.id) ?? 0) === 0) dfs(node.id);
  }

  const cycleNodeIds = [...cycleNodeSet].sort(compareStr);
  cycles.sort((a, b) => compareStr(a.join('\0'), b.join('\0')));

  return { status: 'cycle', nodes, edges, cycleNodeIds, cycles };
}
