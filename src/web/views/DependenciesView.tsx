import { useEffect, useMemo, useState } from 'react';
import { analyzeWorkflowGraph } from '../../shared/graph.js';
import type { LayoutDirection } from '../../shared/layout.js';
import type { RunV2 } from '../../shared/types.js';
import { shortId } from '../lib/format.js';
import { ExecutionDag } from '../graph/ExecutionDag.js';
import { RunStateBadge } from '../components/StatusBadge.js';

export interface DependenciesViewProps {
  runs: RunV2[];
  runsById: Map<string, RunV2>;
  preferredRunId: string | null;
  onInspectRunInOverview: (runId: string) => void;
}

export function DependenciesView({
  runs,
  runsById,
  preferredRunId,
  onInspectRunInOverview,
}: DependenciesViewProps) {
  const graphRuns = useMemo(() => {
    return runs
      .filter((r) => r.graph !== null)
      .map((run) => ({
        run,
        analysis: analyzeWorkflowGraph(run.graph),
      }));
  }, [runs]);

  const [selectedGraphRunId, setSelectedGraphRunId] = useState<string | null>(() => {
    if (preferredRunId && graphRuns.some((g) => g.run.id === preferredRunId)) {
      return preferredRunId;
    }
    return graphRuns[0]?.run.id ?? null;
  });

  const [direction, setDirection] = useState<LayoutDirection>('DOWN');
  const [showMiniMap, setShowMiniMap] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.innerWidth >= 1280;
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  useEffect(() => {
    if (preferredRunId && graphRuns.some((g) => g.run.id === preferredRunId)) {
      setSelectedGraphRunId(preferredRunId);
    } else if (
      selectedGraphRunId &&
      !graphRuns.some((g) => g.run.id === selectedGraphRunId)
    ) {
      setSelectedGraphRunId(graphRuns[0]?.run.id ?? null);
    } else if (!selectedGraphRunId && graphRuns.length > 0) {
      setSelectedGraphRunId(graphRuns[0].run.id);
    }
  }, [graphRuns, preferredRunId, selectedGraphRunId]);

  const activeEntry = useMemo(() => {
    return graphRuns.find((g) => g.run.id === selectedGraphRunId) ?? graphRuns[0] ?? null;
  }, [graphRuns, selectedGraphRunId]);

  const activeGraph = activeEntry?.run.graph ?? null;
  // Keyed on graph topology (node IDs and edges) so neither new snapshot frames nor live
  // node.state transitions re-open an explicitly closed node sidebar.
  const activeGraphSig = useMemo(
    () =>
      activeGraph
        ? JSON.stringify({
            nodes: activeGraph.nodes.map((n) => n.id),
            edges: activeGraph.edges.map((e) => `${e.source}->${e.target}`),
          })
        : '',
    [activeGraph],
  );

  useEffect(() => {
    if (!activeGraph || activeGraph.nodes.length === 0) {
      setSelectedNodeId(null);
      return;
    }
    setSelectedNodeId((prev) => {
      if (prev && activeGraph.nodes.some((n) => n.id === prev)) return prev;
      return activeGraph.nodes[0].id;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the stable signature
  }, [activeGraphSig]);

  const selectedNode = useMemo(() => {
    if (!activeGraph || !selectedNodeId) return null;
    return activeGraph.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [activeGraph, selectedNodeId]);

  const upstreamNodes = useMemo(() => {
    if (!activeGraph || !selectedNode) return [];
    const ids = activeGraph.edges
      .filter((e) => e.target === selectedNode.id)
      .map((e) => e.source);
    return activeGraph.nodes.filter((n) => ids.includes(n.id));
  }, [activeGraph, selectedNode]);

  const downstreamNodes = useMemo(() => {
    if (!activeGraph || !selectedNode) return [];
    const ids = activeGraph.edges
      .filter((e) => e.source === selectedNode.id)
      .map((e) => e.target);
    return activeGraph.nodes.filter((n) => ids.includes(n.id));
  }, [activeGraph, selectedNode]);

  const correlationRuns = useMemo(() => {
    return runs.filter(
      (r) => r.parentRunId !== null || r.children.length > 0 || r.reasons.parent !== null,
    );
  }, [runs]);

  const showNodeSidebar = Boolean(
    activeEntry && activeEntry.analysis.status === 'acyclic' && selectedNode,
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-dependencies">
      <div className="page-header">
        <div>
          <h1 className="page-title">Recorded execution dependencies</h1>
          <p className="page-subtitle">
            Deterministic ELK layout over recorded workflowGraph objects only. No inferred edges. Local task-file dependencies live separately under Project DAG.
          </p>
        </div>

        {graphRuns.length > 0 ? (
          <div className="dependencies-controls">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: 'var(--text-xs)' }}>
              <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Recorded graph:</span>
              <select
                aria-label="Select recorded workflow graph"
                className="control-select"
                value={activeEntry?.run.id ?? ''}
                onChange={(e) => setSelectedGraphRunId(e.target.value)}
              >
                {graphRuns.map(({ run, analysis }) => (
                  <option key={run.id} value={run.id}>
                    {run.agent} · {shortId(run.id, 12, 4)} · {run.graph?.nodes.length ?? 0} nodes /{' '}
                    {run.graph?.edges.length ?? 0} edges
                    {analysis.status === 'cycle' ? ' [CYCLE]' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </div>

      <div className={`dependencies-split ${showNodeSidebar ? '' : 'dependencies-split-full'}`}>
        <div className="card" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <ExecutionDag
            graph={activeGraph}
            runsById={runsById}
            selectedRunId={selectedNode?.runId ?? null}
            selectedNodeId={selectedNodeId}
            direction={direction}
            onDirectionChange={setDirection}
            showDirectionControl
            showMiniMap={showMiniMap}
            onToggleMiniMap={() => setShowMiniMap((v) => !v)}
            onSelectRun={() => {
              // Keep Dependencies view active while selecting node; sidebar offers Inspect button.
            }}
            onSelectNode={(nodeId) => setSelectedNodeId(nodeId)}
            tall
            emptyRunCount={runs.length}
          />
          <div className="legend-strip" aria-label="Dependency graph legend">
            <RunStateBadge state="running" compact />
            <RunStateBadge state="completed" compact />
            <RunStateBadge state="waiting" compact />
            <RunStateBadge state="failed" compact />
            <RunStateBadge state="stopped" compact />
            <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>
              Recorded edges only · Read-only canvas
            </span>
          </div>
        </div>

        {showNodeSidebar && selectedNode ? (
          <aside className="card node-sidebar" aria-label="Selected graph node details" data-testid="dag-node-sidebar">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <h2 className="card-title">Node detail</h2>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label="Close node detail"
                onClick={() => setSelectedNodeId(null)}
              >
                Close
              </button>
            </div>
            <dl className="dl-grid">
              <dt>Node ID</dt>
              <dd className="mono">{selectedNode.id}</dd>
              <dt>Label</dt>
              <dd>{selectedNode.label}</dd>
              <dt>State</dt>
              <dd>
                <RunStateBadge
                  state={
                    selectedNode.runId && runsById.has(selectedNode.runId)
                      ? runsById.get(selectedNode.runId)!.state
                      : selectedNode.state
                  }
                  compact
                />
              </dd>
              <dt>Linked Run ID</dt>
              <dd className="mono">{selectedNode.runId ?? 'Not linked'}</dd>
            </dl>

            <div>
              <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
                Recorded Upstream ({upstreamNodes.length})
              </h3>
              {upstreamNodes.length === 0 ? (
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>None (entry node)</span>
              ) : (
                <div className="chip-list">
                  {upstreamNodes.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className="chip mono"
                      onClick={() => setSelectedNodeId(n.id)}
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
                Recorded Downstream ({downstreamNodes.length})
              </h3>
              {downstreamNodes.length === 0 ? (
                <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>None (terminal node)</span>
              ) : (
                <div className="chip-list">
                  {downstreamNodes.map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      className="chip mono"
                      onClick={() => setSelectedNodeId(n.id)}
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {selectedNode.runId && runsById.has(selectedNode.runId) ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onInspectRunInOverview(selectedNode.runId!)}
              >
                Inspect run in Overview
              </button>
            ) : null}
          </aside>
        ) : null}
      </div>

      <section className="card" aria-label="Explicit parent and child correlations" data-testid="explicit-correlations">
        <div className="card-header">
          <h2 className="card-title">Explicit Parent/Child Correlations</h2>
          <span className="pill pill-sm">Explicit identifiers only — no dependency edges inferred</span>
        </div>
        <div className="card-body" style={{ padding: 0 }}>
          {correlationRuns.length === 0 ? (
            <div className="empty-card">
              <p>No runs with parent/child correlation metadata in the current filter.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <caption className="sr-only">
                  Explicit parent and child run identifiers without inferred edges
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Run</th>
                    <th scope="col">State</th>
                    <th scope="col">Parent Run ID</th>
                    <th scope="col">Parent Status / Reason</th>
                    <th scope="col">Explicit Children</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {correlationRuns.map((run) => (
                    <tr key={run.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{run.agent}</div>
                        <div className="mono" style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                          {run.id}
                        </div>
                      </td>
                      <td>
                        <RunStateBadge state={run.state} compact />
                      </td>
                      <td className="mono">{run.parentRunId ?? '—'}</td>
                      <td>
                        {run.parentRunId ? (
                          run.parentPresent ? (
                            <span className="pill pill-sm mode-badge-local">Present in live set</span>
                          ) : (
                            <span className="pill pill-sm status-stale mono">
                              {run.reasons.parent ?? 'parent-not-in-live-set'}
                            </span>
                          )
                        ) : (
                          <span className="pill pill-sm mono">
                            {run.reasons.parent ?? 'no-parent-recorded'}
                          </span>
                        )}
                      </td>
                      <td>
                        {run.children.length === 0 ? (
                          <span>—</span>
                        ) : (
                          <div className="chip-list">
                            {run.children.map((c) => (
                              <span key={c.runId} className="pill pill-sm mono">
                                {c.runId} ({c.present ? 'live' : 'missing'})
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onInspectRunInOverview(run.id)}
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
