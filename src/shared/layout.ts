import ELKModule from 'elkjs/lib/elk.bundled.js';
import { analyzeWorkflowGraph } from './graph.js';
import type {
  GraphEdge,
  GraphNode,
  ProjectGraphEdge,
  TaskProjectRecord,
  TaskRecord,
  WorkflowGraph,
} from './types.js';

export type LayoutDirection = 'DOWN' | 'RIGHT';

// Node boxes mirror `.dag-node-card` / `.task-node-card` in app.css. Widths grew +40px with
// the +2px type scale (now resolved at the true root size) so a full model id and a task id plus
// its badges still fit without ellipsis.
export const NODE_WIDTH = 260;
export const NODE_HEIGHT = 78;

export const PROJECT_NODE_WIDTH = 288;
export const PROJECT_NODE_HEIGHT = 96;

export interface PositionedNode extends GraphNode {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedTaskNode extends TaskRecord {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GraphLayoutResult =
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
      direction: LayoutDirection;
      nodes: PositionedNode[];
      edges: GraphEdge[];
      topologicalOrder: string[];
      width: number;
      height: number;
    };

export type ProjectGraphLayoutResult =
  | {
      status: 'empty';
    }
  | {
      status: 'cycle';
      tasks: TaskRecord[];
      edges: ProjectGraphEdge[];
      cycleNodeIds: string[];
      cycles: string[][];
    }
  | {
      status: 'acyclic';
      direction: LayoutDirection;
      nodes: PositionedTaskNode[];
      edges: ProjectGraphEdge[];
      topologicalOrder: string[];
      width: number;
      height: number;
    };

interface ElkChildOut {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

interface ElkGraphOut {
  width?: number;
  height?: number;
  children?: ElkChildOut[];
}

interface ElkLike {
  layout(graph: unknown): Promise<ElkGraphOut>;
}

type ElkConstructorLike = new () => ElkLike;

function isElkConstructor(value: unknown): value is ElkConstructorLike {
  return typeof value === 'function';
}

function resolveElkConstructor(): ElkConstructorLike {
  const mod: unknown = ELKModule;
  const firstDefault: unknown =
    (typeof mod === 'object' && mod !== null) || typeof mod === 'function'
      ? Reflect.get(mod, 'default')
      : undefined;
  const nestedDefault: unknown =
    (typeof firstDefault === 'object' && firstDefault !== null) ||
    typeof firstDefault === 'function'
      ? Reflect.get(firstDefault, 'default')
      : undefined;
  if (isElkConstructor(nestedDefault)) return nestedDefault;
  if (isElkConstructor(firstDefault)) return firstDefault;
  if (isElkConstructor(mod)) return mod;
  throw new Error('Failed to resolve ELK constructor');
}

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizeCoord(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

async function runDeterministicElkLayout(
  nodes: ReadonlyArray<{ id: string; width: number; height: number }>,
  edges: ReadonlyArray<{ source: string; target: string }>,
  direction: LayoutDirection,
): Promise<{
  width: number;
  height: number;
  byId: Map<string, ElkChildOut>;
}> {
  const ElkCtor = resolveElkConstructor();
  const elk = new ElkCtor();

  const elkInput = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.spacing.nodeNode': '36',
      'elk.layered.spacing.nodeNodeBetweenLayers': '64',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.randomSeed': '1',
    },
    children: nodes.map((node) => ({
      id: node.id,
      width: node.width,
      height: node.height,
    })),
    edges: edges.map((edge) => ({
      id: `e:${edge.source}->${edge.target}`,
      sources: [edge.source],
      targets: [edge.target],
    })),
  };

  const laidOut = await elk.layout(elkInput);
  const byId = new Map<string, ElkChildOut>();
  for (const child of laidOut.children ?? []) {
    byId.set(child.id, child);
  }

  return {
    width: normalizeCoord(laidOut.width),
    height: normalizeCoord(laidOut.height),
    byId,
  };
}

/**
 * Deterministic ELK layered layout over a recorded workflowGraph.
 * Runs `analyzeWorkflowGraph(graph)` FIRST and immediately returns `missing` or `cycle`
 * without invoking ELK on invalid or cyclic graphs.
 */
export async function layoutWorkflowGraph(
  graph: WorkflowGraph | null | undefined,
  direction: LayoutDirection = 'DOWN',
): Promise<GraphLayoutResult> {
  const analysis = analyzeWorkflowGraph(graph);
  if (analysis.status === 'missing') {
    return { status: 'missing', reason: analysis.reason };
  }
  if (analysis.status === 'cycle') {
    return {
      status: 'cycle',
      nodes: analysis.nodes,
      edges: analysis.edges,
      cycleNodeIds: analysis.cycleNodeIds,
      cycles: analysis.cycles,
    };
  }

  const laidOut = await runDeterministicElkLayout(
    analysis.nodes.map((node) => ({
      id: node.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    })),
    analysis.edges,
    direction,
  );

  const positionedNodes: PositionedNode[] = analysis.nodes.map((node) => {
    const child = laidOut.byId.get(node.id);
    return {
      ...node,
      x: normalizeCoord(child?.x),
      y: normalizeCoord(child?.y),
      width: normalizeCoord(child?.width ?? NODE_WIDTH) || NODE_WIDTH,
      height: normalizeCoord(child?.height ?? NODE_HEIGHT) || NODE_HEIGHT,
    };
  });

  return {
    status: 'acyclic',
    direction,
    nodes: positionedNodes,
    edges: analysis.edges,
    topologicalOrder: analysis.topologicalOrder,
    width: laidOut.width,
    height: laidOut.height,
  };
}

function dedupeProjectEdges(
  rawEdges: readonly ProjectGraphEdge[],
  taskIds: ReadonlySet<string>,
): ProjectGraphEdge[] {
  const seen = new Set<string>();
  const out: ProjectGraphEdge[] = [];
  for (const edge of rawEdges) {
    if (!taskIds.has(edge.source) || !taskIds.has(edge.target)) continue;
    const key = `${edge.source}\0${edge.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ source: edge.source, target: edge.target });
  }
  out.sort((a, b) => compareStr(a.source, b.source) || compareStr(a.target, b.target));
  return out;
}

/**
 * Deterministic ELK layered layout over a local task project DAG.
 * Refuses cyclic graphs BEFORE invoking ELK and returns empty without invoking ELK when there
 * are no valid tasks.
 */
export async function layoutProjectGraph(
  project: TaskProjectRecord,
  direction: LayoutDirection = 'DOWN',
): Promise<ProjectGraphLayoutResult> {
  const sortedTasks = [...project.tasks].sort((a, b) => compareStr(a.id, b.id));
  const taskIds = new Set(sortedTasks.map((t) => t.id));

  if (project.graph.status === 'cycle') {
    return {
      status: 'cycle',
      tasks: sortedTasks,
      edges: dedupeProjectEdges(project.graph.edges, taskIds),
      cycleNodeIds: [...project.graph.cycleNodeIds].sort(compareStr),
      cycles: project.graph.cycles
        .map((trace) => [...trace])
        .sort((a, b) => compareStr(a.join('\0'), b.join('\0'))),
    };
  }

  if (project.graph.status === 'empty' || sortedTasks.length === 0) {
    return { status: 'empty' };
  }

  const sortedEdges = dedupeProjectEdges(project.graph.edges, taskIds);

  // Defensive acyclicity check before invoking ELK, even on manually constructed inputs.
  const verification = analyzeWorkflowGraph({
    nodes: sortedTasks.map((t) => ({ id: t.id, label: t.id, state: 'unknown', runId: null })),
    edges: sortedEdges,
  });
  if (verification.status === 'missing') {
    return { status: 'empty' };
  }
  if (verification.status === 'cycle') {
    return {
      status: 'cycle',
      tasks: sortedTasks,
      edges: sortedEdges,
      cycleNodeIds: verification.cycleNodeIds,
      cycles: verification.cycles,
    };
  }

  const laidOut = await runDeterministicElkLayout(
    sortedTasks.map((task) => ({
      id: task.id,
      width: PROJECT_NODE_WIDTH,
      height: PROJECT_NODE_HEIGHT,
    })),
    sortedEdges,
    direction,
  );

  const positionedNodes: PositionedTaskNode[] = sortedTasks.map((task) => {
    const child = laidOut.byId.get(task.id);
    return {
      ...task,
      x: normalizeCoord(child?.x),
      y: normalizeCoord(child?.y),
      width: normalizeCoord(child?.width ?? PROJECT_NODE_WIDTH) || PROJECT_NODE_WIDTH,
      height: normalizeCoord(child?.height ?? PROJECT_NODE_HEIGHT) || PROJECT_NODE_HEIGHT,
    };
  });

  return {
    status: 'acyclic',
    direction,
    nodes: positionedNodes,
    edges: sortedEdges,
    topologicalOrder: verification.topologicalOrder,
    width: laidOut.width,
    height: laidOut.height,
  };
}
