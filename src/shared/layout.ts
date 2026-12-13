import ELKModule from 'elkjs/lib/elk.bundled.js';
import { analyzeWorkflowGraph } from './graph.js';
import type { GraphEdge, GraphNode, WorkflowGraph } from './types.js';

export type LayoutDirection = 'DOWN' | 'RIGHT';

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 78;

export interface PositionedNode extends GraphNode {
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

function normalizeCoord(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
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
    children: analysis.nodes.map((node) => ({
      id: node.id,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    })),
    edges: analysis.edges.map((edge) => ({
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

  const positionedNodes: PositionedNode[] = analysis.nodes.map((node) => {
    const child = byId.get(node.id);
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
    width: normalizeCoord(laidOut.width),
    height: normalizeCoord(laidOut.height),
  };
}
