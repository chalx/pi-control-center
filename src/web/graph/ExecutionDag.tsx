import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  layoutWorkflowGraph,
  type GraphLayoutResult,
  type LayoutDirection,
} from '../../shared/layout.js';
import type { RunState, RunV2, WorkflowGraph } from '../../shared/types.js';
import { prefersReducedMotion, shortId } from '../lib/format.js';
import { RunStateBadge, StaleIcon, StatusIcon } from '../components/StatusBadge.js';

type RunGraphNodeData = {
  nodeId: string;
  label: string;
  state: RunState;
  model: string | null;
  liveRun: boolean;
  stale: boolean;
  selected: boolean;
  direction: LayoutDirection;
  onActivate: (nodeId: string) => void;
};

type CustomGraphNode = Node<RunGraphNodeData, 'runNode'>;

function RunGraphNode({ data }: NodeProps<CustomGraphNode>) {
  const sourcePos = data.direction === 'RIGHT' ? Position.Right : Position.Bottom;
  const targetPos = data.direction === 'RIGHT' ? Position.Left : Position.Top;

  return (
    <div style={{ position: 'relative' }}>
      <Handle type="target" position={targetPos} isConnectable={false} className="dag-handle" />
      <button
        type="button"
        aria-pressed={data.selected}
        aria-label={`${data.label}, status ${data.state}, ${data.liveRun ? 'live run' : 'recorded node only'}`}
        data-selected={data.selected ? 'true' : 'false'}
        data-testid={`dag-node-${data.nodeId}`}
        className={`dag-node-card dag-node-accent-${data.state}`}
        onClick={() => data.onActivate(data.nodeId)}
      >
        <span className="dag-node-top" style={{ width: '100%' }}>
          <span className="dag-node-label" title={data.label}>
            {data.label}
          </span>
          <span className={`pill pill-sm status-${data.state}`}>
            <StatusIcon state={data.state} />
            <span>{data.state}</span>
          </span>
        </span>
        <span className="dag-node-bottom" style={{ width: '100%' }}>
          <span className="dag-node-model" title={data.model ?? 'Recorded node'}>
            {data.model ?? (data.liveRun ? 'Unreported model' : 'Recorded node')}
          </span>
          {data.stale ? (
            <span
              className="pill pill-sm status-stale"
              title="Stale running artifact (>2m)"
            >
              <StaleIcon />
            </span>
          ) : null}
        </span>
      </button>
      <Handle type="source" position={sourcePos} isConnectable={false} className="dag-handle" />
    </div>
  );
}

const NODE_TYPES = { runNode: RunGraphNode };

export interface ExecutionDagProps {
  graph: WorkflowGraph | null;
  runsById: Map<string, RunV2>;
  selectedRunId: string | null;
  selectedNodeId?: string | null;
  direction?: LayoutDirection;
  onDirectionChange?: (dir: LayoutDirection) => void;
  showMiniMap?: boolean;
  onToggleMiniMap?: () => void;
  showDirectionControl?: boolean;
  onExpand?: () => void;
  onSelectRun: (runId: string) => void;
  onSelectNode?: (nodeId: string) => void;
  alternateGraphRun?: RunV2 | null;
  onJumpToAlternateRun?: (runId: string) => void;
  tall?: boolean;
  emptyRunCount?: number;
}

interface InnerCanvasProps {
  layout: Extract<GraphLayoutResult, { status: 'acyclic' }>;
  runsById: Map<string, RunV2>;
  selectedRunId: string | null;
  selectedNodeId: string | null;
  showMiniMap: boolean;
  showDirectionControl: boolean;
  onDirectionChange?: (dir: LayoutDirection) => void;
  onToggleMiniMap?: () => void;
  onExpand?: () => void;
  onNodeActivate: (nodeId: string) => void;
  tall: boolean;
}

function AcyclicCanvas({
  layout,
  runsById,
  selectedRunId,
  selectedNodeId,
  showMiniMap,
  showDirectionControl,
  onDirectionChange,
  onToggleMiniMap,
  onExpand,
  onNodeActivate,
  tall,
}: InnerCanvasProps) {
  const rf = useReactFlow();
  const reducedMotion = prefersReducedMotion();
  const fitDuration = reducedMotion ? 0 : 180;

  const activeNodeId = useMemo(() => {
    if (selectedNodeId && layout.nodes.some((n) => n.id === selectedNodeId)) {
      return selectedNodeId;
    }
    if (selectedRunId) {
      const byRun = layout.nodes.find((n) => n.runId === selectedRunId);
      if (byRun) return byRun.id;
    }
    return null;
  }, [layout.nodes, selectedNodeId, selectedRunId]);

  const rfNodes = useMemo<CustomGraphNode[]>(() => {
    return layout.nodes.map((node) => {
      const live = node.runId ? runsById.get(node.runId) ?? null : null;
      const effectiveState: RunState = live ? live.state : node.state;
      return {
        id: node.id,
        type: 'runNode',
        position: { x: node.x, y: node.y },
        width: node.width,
        height: node.height,
        initialWidth: node.width,
        initialHeight: node.height,
        draggable: false,
        selectable: true,
        connectable: false,
        data: {
          nodeId: node.id,
          label: node.label,
          state: effectiveState,
          model: live ? live.model : null,
          liveRun: Boolean(live),
          stale: live ? live.stale : false,
          selected: activeNodeId === node.id,
          direction: layout.direction,
          onActivate: onNodeActivate,
        },
      };
    });
  }, [activeNodeId, layout.direction, layout.nodes, onNodeActivate, runsById]);

  const rfEdges = useMemo<Edge[]>(() => {
    return layout.edges.map((edge) => {
      const targetNode = layout.nodes.find((n) => n.id === edge.target);
      const targetRun = targetNode?.runId ? runsById.get(targetNode.runId) : null;
      const targetState = targetRun ? targetRun.state : targetNode?.state;
      const incident = activeNodeId !== null && (edge.source === activeNodeId || edge.target === activeNodeId);
      return {
        id: `e:${edge.source}->${edge.target}`,
        source: edge.source,
        target: edge.target,
        type: 'smoothstep',
        animated: !reducedMotion && targetState === 'running',
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: incident ? 'var(--accent)' : 'var(--border-control)',
        },
        style: {
          stroke: incident ? 'var(--accent)' : 'var(--border-control)',
          strokeWidth: incident ? 2.2 : 1.5,
        },
      };
    });
  }, [activeNodeId, layout.edges, layout.nodes, reducedMotion, runsById]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      void rf.fitView({ padding: 0.18, duration: fitDuration });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fitDuration, layout.direction, layout.nodes, rf]);

  // The canvas itself is not focusable (the toolbar owns zoom and fit); keyboard users reach
  // every graph node directly through Tab because each node is an activatable button.

  const activeNodeObj = activeNodeId
    ? layout.nodes.find((n) => n.id === activeNodeId) ?? null
    : null;
  const activeNodeUnlinked =
    activeNodeObj && (!activeNodeObj.runId || !runsById.has(activeNodeObj.runId));

  return (
    <div className="dag-shell" data-testid="dag-acyclic">
      <div className="dag-toolbar">
        <div className="dag-toolbar-left">
          <h2 className="dag-title">Execution graph</h2>
          <span className="pill pill-sm mode-badge-local">Recorded workflowGraph</span>
          <span className="pill pill-sm num">
            {layout.nodes.length} nodes · {layout.edges.length} edges
          </span>
        </div>
        <div className="dag-toolbar-right">
          {showDirectionControl && onDirectionChange ? (
            <fieldset style={{ display: 'inline-flex', gap: '4px', border: 0, margin: 0, padding: 0 }}>
              <legend className="sr-only">Graph layout direction</legend>
              <button
                type="button"
                className={`btn btn-sm ${layout.direction === 'DOWN' ? 'btn-active' : ''}`}
                aria-pressed={layout.direction === 'DOWN'}
                onClick={() => onDirectionChange('DOWN')}
              >
                Top→Down
              </button>
              <button
                type="button"
                className={`btn btn-sm ${layout.direction === 'RIGHT' ? 'btn-active' : ''}`}
                aria-pressed={layout.direction === 'RIGHT'}
                onClick={() => onDirectionChange('RIGHT')}
              >
                Left→Right
              </button>
            </fieldset>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Zoom in"
            onClick={() => void rf.zoomIn({ duration: fitDuration })}
          >
            Zoom +
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Zoom out"
            onClick={() => void rf.zoomOut({ duration: fitDuration })}
          >
            Zoom −
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Fit graph to view"
            onClick={() => void rf.fitView({ padding: 0.18, duration: fitDuration })}
          >
            Fit
          </button>
          {onToggleMiniMap ? (
            <button
              type="button"
              className={`btn btn-sm ${showMiniMap ? 'btn-active' : ''}`}
              aria-pressed={showMiniMap}
              onClick={onToggleMiniMap}
            >
              MiniMap
            </button>
          ) : null}
          {onExpand ? (
            <button type="button" className="btn btn-sm" onClick={onExpand}>
              Expand
            </button>
          ) : null}
        </div>
      </div>

      <div
        role="region"
        aria-label="Recorded execution dependency graph. Zoom and fit controls are in the toolbar above."
        className={`dag-canvas-wrap ${tall ? 'dag-canvas-tall' : ''}`}
      >
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={true}
          fitView
          fitViewOptions={{ padding: 0.18, duration: fitDuration }}
          minZoom={0.35}
          maxZoom={1.75}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
          {showMiniMap ? <MiniMap pannable zoomable nodeStrokeWidth={2} /> : null}
        </ReactFlow>

        {activeNodeUnlinked && activeNodeObj ? (
          <div className="dag-unlinked-bar" role="status">
            <span>
              Node <strong className="mono">{activeNodeObj.label}</strong> ({activeNodeObj.state}) · Run artifact not in live set
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ExecutionDag({
  graph,
  runsById,
  selectedRunId,
  selectedNodeId = null,
  direction = 'DOWN',
  onDirectionChange,
  showMiniMap = false,
  onToggleMiniMap,
  showDirectionControl = false,
  onExpand,
  onSelectRun,
  onSelectNode,
  alternateGraphRun = null,
  onJumpToAlternateRun,
  tall = false,
  emptyRunCount,
}: ExecutionDagProps) {
  const [layout, setLayout] = useState<GraphLayoutResult | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);

  const graphSig = useMemo(() => (graph ? JSON.stringify(graph) : ''), [graph]);

  useEffect(() => {
    let cancelled = false;
    setLayoutError(null);
    // Drop the previous layout immediately so a graph switch never shows stale nodes.
    setLayout(null);
    if (!graphSig) {
      setLayout({ status: 'missing', reason: 'no-graph' });
      return () => {
        cancelled = true;
      };
    }

    const parsedGraph = JSON.parse(graphSig) as WorkflowGraph;
    void layoutWorkflowGraph(parsedGraph, direction)
      .then((result) => {
        if (!cancelled) setLayout(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLayoutError(err instanceof Error ? err.message : 'Layout calculation failed');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [graphSig, direction]);

  const handleNodeActivate = useCallback(
    (nodeId: string) => {
      onSelectNode?.(nodeId);
      if (layout?.status === 'acyclic') {
        const node = layout.nodes.find((n) => n.id === nodeId);
        if (node?.runId && runsById.has(node.runId)) {
          onSelectRun(node.runId);
        }
      }
    },
    [layout, onSelectNode, onSelectRun, runsById],
  );

  if (layoutError) {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <div className="dag-toolbar-left">
            <h2 className="dag-title">Execution graph</h2>
            <span className="pill pill-sm status-failed">Layout error</span>
          </div>
        </div>
        <div className="dag-state-box">
          <div className="dag-cycle-alert" role="alert">
            <h3>Deterministic layout failed</h3>
            <p>{layoutError}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!layout) {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <div className="dag-toolbar-left">
            <h2 className="dag-title">Execution graph</h2>
            <span className="pill pill-sm">Computing ELK layout…</span>
          </div>
        </div>
        <div className="dag-state-box">
          <div className="empty-card" role="status">
            <h3>Computing deterministic layout…</h3>
            <p>Validating recorded workflowGraph nodes and edges.</p>
          </div>
        </div>
      </div>
    );
  }

  if (layout.status === 'missing') {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <div className="dag-toolbar-left">
            <h2 className="dag-title">Execution graph</h2>
            <span className="pill pill-sm status-unknown">No recorded graph</span>
          </div>
          {onExpand ? (
            <div className="dag-toolbar-right">
              <button type="button" className="btn btn-sm" onClick={onExpand}>
                Dependencies view
              </button>
            </div>
          ) : null}
        </div>
        <div className="dag-state-box" data-testid="dag-missing">
          <div className="dag-missing-card">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" style={{ color: 'var(--text-muted)' }}>
              <circle cx="5" cy="6" r="2.5" />
              <circle cx="19" cy="6" r="2.5" />
              <circle cx="12" cy="18" r="2.5" />
              <path d="M3 21 21 3" strokeDasharray="3 2" />
            </svg>
            <h3>No recorded dependency graph</h3>
            <p>
              {emptyRunCount === undefined
                ? 'This run did not record a supported workflowGraph. Independent runs, shared sessions, missions, and parent/child IDs are never turned into inferred dependency edges.'
                : `None of the ${emptyRunCount} discovered runs recorded a supported workflowGraph. Independent runs, shared sessions, missions, and parent/child IDs are never turned into inferred dependency edges.`}
            </p>
            {alternateGraphRun && onJumpToAlternateRun ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onJumpToAlternateRun(alternateGraphRun.id)}
              >
                View recorded graph on {shortId(alternateGraphRun.id, 12, 4)}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (layout.status === 'cycle') {
    const cycleSet = new Set(layout.cycleNodeIds);
    const offendingNodes = layout.nodes.filter((n) => cycleSet.has(n.id));

    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <div className="dag-toolbar-left">
            <h2 className="dag-title">Execution graph</h2>
            <span className="pill pill-sm status-failed">Cycle detected</span>
          </div>
          {onExpand ? (
            <div className="dag-toolbar-right">
              <button type="button" className="btn btn-sm" onClick={onExpand}>
                Expand
              </button>
            </div>
          ) : null}
        </div>
        <div className="dag-state-box" data-testid="dag-cycle">
          <div className="dag-cycle-alert" role="alert">
            <h3>
              <StatusIcon state="failed" />
              <span>Cycle detected in recorded workflowGraph</span>
            </h3>
            <p>
              Deterministic DAG layout refused before ELK execution because recorded edges form one or more cycles. Recorded edges are never silently dropped or rewritten.
            </p>
            <section className="cycle-chains" aria-label="Detected cycle traces">
              {layout.cycles.map((trace, i) => (
                <div key={i} className="cycle-chain-item">
                  {trace.join(' → ')}
                </div>
              ))}
            </section>
            <div className="table-wrap">
              <table className="data-table">
                <caption className="sr-only">Offending cycle nodes</caption>
                <thead>
                  <tr>
                    <th scope="col">Node ID</th>
                    <th scope="col">Label</th>
                    <th scope="col">State</th>
                    <th scope="col">Live Run</th>
                  </tr>
                </thead>
                <tbody>
                  {offendingNodes.map((node) => {
                    const live = node.runId ? runsById.get(node.runId) ?? null : null;
                    return (
                      <tr key={node.id}>
                        <td className="mono">{node.id}</td>
                        <td>{node.label}</td>
                        <td>
                          <RunStateBadge state={live ? live.state : node.state} compact />
                        </td>
                        <td>
                          {live ? (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => onSelectRun(live.id)}
                            >
                              Inspect run
                            </button>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>Not in live set</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <ReactFlowProvider>
      <AcyclicCanvas
        layout={layout}
        runsById={runsById}
        selectedRunId={selectedRunId}
        selectedNodeId={selectedNodeId}
        showMiniMap={showMiniMap}
        showDirectionControl={showDirectionControl}
        onDirectionChange={onDirectionChange}
        onToggleMiniMap={onToggleMiniMap}
        onExpand={onExpand}
        onNodeActivate={handleNodeActivate}
        tall={tall}
      />
    </ReactFlowProvider>
  );
}
