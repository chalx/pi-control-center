import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  layoutProjectGraph,
  type LayoutDirection,
  type ProjectGraphLayoutResult,
} from '../../shared/layout.js';
import type {
  SnapshotMode,
  TaskProjectRecord,
  TaskRecord,
} from '../../shared/types.js';
import { prefersReducedMotion } from '../lib/format.js';
import {
  PriorityBadge,
  ProjectStatusBadge,
  RedactedText,
  StatusIcon,
  TaskStatusBadge,
} from '../components/StatusBadge.js';

type TaskGraphNodeData = {
  task: TaskRecord;
  selected: boolean;
  direction: LayoutDirection;
  onActivate: (taskId: string) => void;
};

type CustomTaskNode = Node<TaskGraphNodeData, 'taskNode'>;

function buildNodeAriaLabel(task: TaskRecord): string {
  const parts = [
    task.id,
    task.priority ? `priority ${task.priority}` : 'priority unset',
    `status ${task.status}`,
  ];
  if (task.title) parts.push(task.title);
  if (task.blocking.isBlocked) parts.push('blocked');
  if (task.missingDependsOn.length > 0) {
    parts.push(`${task.missingDependsOn.length} missing dependencies`);
  }
  if (task.correlatedMissions.length > 0) {
    parts.push(`${task.correlatedMissions.length} correlated missions`);
  }
  return parts.join(', ');
}

function TaskGraphNode({ data }: NodeProps<CustomTaskNode>) {
  const { task } = data;
  const sourcePos = data.direction === 'RIGHT' ? Position.Right : Position.Bottom;
  const targetPos = data.direction === 'RIGHT' ? Position.Left : Position.Top;
  const hasIndicators =
    task.blocking.isBlocked ||
    task.missingDependsOn.length > 0 ||
    task.correlatedMissions.length > 0;

  return (
    <div style={{ position: 'relative' }}>
      <Handle type="target" position={targetPos} isConnectable={false} className="dag-handle" />
      <button
        type="button"
        aria-pressed={data.selected}
        aria-label={buildNodeAriaLabel(task)}
        data-selected={data.selected ? 'true' : 'false'}
        data-testid={`task-node-${task.id}`}
        className={`task-node-card task-node-accent-${task.status}${task.blocking.isBlocked ? ' task-node-blocked' : ''}`}
        onClick={() => data.onActivate(task.id)}
      >
        <span className="task-node-top">
          <span className="task-node-ident">
            <span className="task-node-id mono">{task.id}</span>
            {task.priority ? <PriorityBadge priority={task.priority} compact /> : null}
          </span>
          <TaskStatusBadge status={task.status} compact />
        </span>

        <span
          className={`task-node-title${task.title ? '' : ' task-node-title-missing'}`}
          title={task.title ?? 'Missing title'}
        >
          {task.title ? <RedactedText text={task.title} /> : 'Missing title'}
        </span>

        <span className="task-node-bottom">
          {hasIndicators ? (
            <span className="task-node-pills">
              {task.blocking.isBlocked ? (
                <span className="pill pill-2xs status-failed">Blocked</span>
              ) : null}
              {task.missingDependsOn.length > 0 ? (
                <span className="pill pill-2xs status-stale">
                  Missing dep ({task.missingDependsOn.length})
                </span>
              ) : null}
              {task.correlatedMissions.length > 0 ? (
                <span className="pill pill-2xs mode-badge-local">
                  Missions: {task.correlatedMissions.length}
                </span>
              ) : null}
            </span>
          ) : (
            <span className="task-node-meta num">
              {task.resolvedDependsOn.length} deps · {task.dependents.length} downstream
            </span>
          )}
        </span>
      </button>
      <Handle type="source" position={sourcePos} isConnectable={false} className="dag-handle" />
    </div>
  );
}

const TASK_NODE_TYPES = { taskNode: TaskGraphNode };

export interface ProjectDagProps {
  project: TaskProjectRecord;
  mode: SnapshotMode;
  selectedTaskId: string | null;
  direction?: LayoutDirection;
  onDirectionChange?: (dir: LayoutDirection) => void;
  showMiniMap?: boolean;
  onToggleMiniMap?: () => void;
  onSelectTask: (taskId: string) => void;
  tall?: boolean;
}

function ToolbarBadges({
  mode,
  extra,
}: {
  mode: SnapshotMode;
  extra?: React.ReactNode;
}) {
  return (
    <div className="dag-toolbar-left">
      <h2 className="dag-title">Project task DAG</h2>
      <span className="pill pill-sm mode-badge-local">
        Local task JSON · Separate from execution DAG
      </span>
      {mode === 'demo' ? (
        <span className="pill pill-sm mode-badge-demo">Demo · Synthetic</span>
      ) : null}
      {extra}
    </div>
  );
}

interface AcyclicProjectCanvasProps {
  project: TaskProjectRecord;
  mode: SnapshotMode;
  layout: Extract<ProjectGraphLayoutResult, { status: 'acyclic' }>;
  taskById: Map<string, TaskRecord>;
  selectedTaskId: string | null;
  showMiniMap: boolean;
  onDirectionChange?: (dir: LayoutDirection) => void;
  onToggleMiniMap?: () => void;
  onSelectTask: (taskId: string) => void;
  tall: boolean;
}

function AcyclicProjectCanvas({
  project,
  mode,
  layout,
  taskById,
  selectedTaskId,
  showMiniMap,
  onDirectionChange,
  onToggleMiniMap,
  onSelectTask,
  tall,
}: AcyclicProjectCanvasProps) {
  const rf = useReactFlow();
  const reducedMotion = prefersReducedMotion();
  const fitDuration = reducedMotion ? 0 : 180;

  const activeTaskId = useMemo(() => {
    if (selectedTaskId && layout.nodes.some((n) => n.id === selectedTaskId)) {
      return selectedTaskId;
    }
    return null;
  }, [layout.nodes, selectedTaskId]);

  const rfNodes = useMemo<CustomTaskNode[]>(() => {
    return layout.nodes.map((node) => {
      const liveTask = taskById.get(node.id) ?? node;
      return {
        id: node.id,
        type: 'taskNode',
        position: { x: node.x, y: node.y },
        width: node.width,
        height: node.height,
        initialWidth: node.width,
        initialHeight: node.height,
        draggable: false,
        selectable: true,
        connectable: false,
        data: {
          task: liveTask,
          selected: activeTaskId === node.id,
          direction: layout.direction,
          onActivate: onSelectTask,
        },
      };
    });
  }, [activeTaskId, layout.direction, layout.nodes, onSelectTask, taskById]);

  const rfEdges = useMemo<Edge[]>(() => {
    return layout.edges.map((edge) => {
      const incident =
        activeTaskId !== null && (edge.source === activeTaskId || edge.target === activeTaskId);
      const targetTask = taskById.get(edge.target);
      const targetBlocked = Boolean(targetTask?.blocking.isBlocked);
      let strokeColor = 'var(--border-control)';
      if (incident) strokeColor = 'var(--accent)';
      else if (targetBlocked) strokeColor = 'var(--status-failed-border)';
      return {
        id: `te:${edge.source}->${edge.target}`,
        source: edge.source,
        target: edge.target,
        type: 'smoothstep',
        animated: false,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: strokeColor,
        },
        style: {
          stroke: strokeColor,
          strokeWidth: incident ? 2.2 : 1.5,
        },
      };
    });
  }, [activeTaskId, layout.edges, taskById]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      void rf.fitView({ padding: 0.22, maxZoom: 1.15, duration: fitDuration });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fitDuration, layout.direction, layout.nodes, project.id, rf]);

  return (
    <div className="dag-shell" data-testid="project-dag-acyclic">
      <div className="dag-toolbar">
        <ToolbarBadges
          mode={mode}
          extra={
            <span className="pill pill-sm num">
              {layout.nodes.length} tasks · {layout.edges.length} edges
            </span>
          }
        />
        <div className="dag-toolbar-right">
          {onDirectionChange ? (
            <fieldset style={{ display: 'inline-flex', gap: '4px', border: 0, margin: 0, padding: 0 }}>
              <legend className="sr-only">Project graph layout direction</legend>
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
            aria-label="Fit project task graph to view"
            onClick={() => void rf.fitView({ padding: 0.22, maxZoom: 1.15, duration: fitDuration })}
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
        </div>
      </div>

      {project.status === 'degraded' ? (
        <div
          className="notice-banner notice-banner-warn notice-banner-compact project-degraded-strip"
          data-testid="project-dag-degraded-notice"
        >
          <span>
            <strong>Degraded task graph:</strong>{' '}
            {project.stats.missingDependencies > 0
              ? `${project.stats.missingDependencies} missing dependency reference${project.stats.missingDependencies === 1 ? '' : 's'} (never synthesized into fake nodes). `
              : ''}
            {project.stats.malformedFiles > 0
              ? `${project.stats.malformedFiles} malformed or invalid task file${project.stats.malformedFiles === 1 ? '' : 's'} excluded. `
              : ''}
            Review Diagnostics & Issues below for exact details.
          </span>
        </div>
      ) : null}

      <section
        aria-label="Local project task dependency graph. Zoom and fit controls are in the toolbar above."
        className={`dag-canvas-wrap ${tall ? 'dag-canvas-tall' : ''}`}
      >
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={TASK_NODE_TYPES}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={true}
          fitView
          fitViewOptions={{ padding: 0.22, maxZoom: 1.15, duration: fitDuration }}
          minZoom={0.35}
          maxZoom={1.75}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
          {showMiniMap ? <MiniMap pannable zoomable nodeStrokeWidth={2} /> : null}
        </ReactFlow>
      </section>
    </div>
  );
}

function CycleStateView({
  project,
  mode,
  cycles,
  cycleNodeIds,
  onSelectTask,
}: {
  project: TaskProjectRecord;
  mode: SnapshotMode;
  cycles: string[][];
  cycleNodeIds: string[];
  onSelectTask: (taskId: string) => void;
}) {
  const cycleSet = new Set(cycleNodeIds);
  const offendingTasks = project.tasks.filter((t) => cycleSet.has(t.id));

  return (
    <div className="dag-shell">
      <div className="dag-toolbar">
        <ToolbarBadges mode={mode} extra={<ProjectStatusBadge status="cycle" compact />} />
      </div>
      <div className="dag-state-box" data-testid="project-dag-cycle">
        <div className="dag-cycle-alert" role="alert">
          <h3>
            <StatusIcon state="failed" />
            <span>Dependency cycle detected in local task files</span>
          </h3>
          <p>
            Deterministic DAG layout refused before ELK execution because explicit task dependencies form one or more cycles. Task dependencies are never silently dropped or rewritten.
          </p>
          <section className="cycle-chains" aria-label="Detected task dependency cycle traces">
            {cycles.map((trace, i) => (
              <div key={i} className="cycle-chain-item">
                {trace.join(' → ')}
              </div>
            ))}
          </section>
          <div className="table-wrap desktop-table-only">
            <table className="data-table">
              <caption className="sr-only">Tasks participating in dependency cycle</caption>
              <thead>
                <tr>
                  <th scope="col">Task ID</th>
                  <th scope="col">Priority</th>
                  <th scope="col">Status</th>
                  <th scope="col">Depends On</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {offendingTasks.map((task) => (
                  <tr key={task.id}>
                    <td className="mono">{task.id}</td>
                    <td>
                      <PriorityBadge priority={task.priority} compact />
                    </td>
                    <td>
                      <TaskStatusBadge status={task.status} compact />
                    </td>
                    <td className="mono">{task.dependsOn.join(', ') || '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onSelectTask(task.id)}
                      >
                        Select
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mobile-cards">
            {offendingTasks.map((task) => (
              <div key={task.id} className="mobile-def-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <strong className="mono">{task.id}</strong>
                  <TaskStatusBadge status={task.status} compact />
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  Depends on: <span className="mono">{task.dependsOn.join(', ') || '—'}</span>
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onSelectTask(task.id)}
                  >
                    Select
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function NonAcyclicProjectState({
  project,
  mode,
}: {
  project: TaskProjectRecord;
  mode: SnapshotMode;
}) {
  if (project.status === 'invalid-path') {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <ToolbarBadges mode={mode} extra={<ProjectStatusBadge status="invalid-path" compact />} />
        </div>
        <div className="dag-state-box" data-testid="project-dag-invalid-path">
          <div className="dag-cycle-alert" role="alert">
            <h3>
              <StatusIcon state="failed" />
              <span>Configured project path rejected</span>
            </h3>
            <p>
              Path traversal, escape outside the configured project root, or symbolic links are rejected before reading any file on disk. Raw filesystem paths are never exposed in API responses or the UI.
            </p>
            {project.issues.length > 0 ? (
              <div className="cycle-chains">
                {project.issues.map((iss, idx) => (
                  <div key={idx} className="cycle-chain-item">
                    {iss.code}: {iss.message}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (project.status === 'missing-folder') {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <ToolbarBadges mode={mode} extra={<ProjectStatusBadge status="missing-folder" compact />} />
        </div>
        <div className="dag-state-box" data-testid="project-dag-missing-folder">
          <div className="dag-missing-card">
            <h3>Configured tasks directory not found</h3>
            <p>
              The configured project root or its tasks folder does not exist on disk. Pi Control Center never creates folders or falls back to scanning other directories.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (project.status === 'unreadable') {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <ToolbarBadges mode={mode} extra={<ProjectStatusBadge status="unreadable" compact />} />
        </div>
        <div className="dag-state-box" data-testid="project-dag-unreadable">
          <div className="dag-missing-card">
            <h3>Tasks directory is unreadable</h3>
            <p>
              The configured tasks location is not a readable regular directory. Check filesystem permissions and confirm the configured path points to a directory.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dag-shell">
      <div className="dag-toolbar">
        <ToolbarBadges mode={mode} extra={<ProjectStatusBadge status={project.status} compact />} />
      </div>
      <div className="dag-state-box" data-testid="project-dag-empty">
        <div className="dag-missing-card">
          <h3>No valid tasks loaded</h3>
          <p>
            {project.stats.malformedFiles > 0
              ? `No valid task records could be loaded (${project.stats.malformedFiles} malformed or invalid JSON file${project.stats.malformedFiles === 1 ? '' : 's'} reported in Diagnostics & Issues below).`
              : 'The configured tasks directory contains zero task JSON files. Non-JSON files are ignored cleanly.'}
          </p>
        </div>
      </div>
    </div>
  );
}

export function ProjectDag({
  project,
  mode,
  selectedTaskId,
  direction = 'DOWN',
  onDirectionChange,
  showMiniMap = false,
  onToggleMiniMap,
  onSelectTask,
  tall = false,
}: ProjectDagProps) {
  const [layout, setLayout] = useState<ProjectGraphLayoutResult | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;

  const taskById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const task of project.tasks) map.set(task.id, task);
    return map;
  }, [project.tasks]);

  const isTerminalNonAcyclic =
    project.status === 'invalid-path' ||
    project.status === 'missing-folder' ||
    project.status === 'unreadable' ||
    project.status === 'cycle' ||
    project.graph.status === 'cycle' ||
    project.graph.status === 'empty' ||
    project.tasks.length === 0;

  // Topology signature excludes live task status/title mutations so SSE updates over the same
  // graph structure keep coordinates smooth without flashing a loading state.
  const topologySig = useMemo(() => {
    if (isTerminalNonAcyclic || project.graph.status !== 'acyclic') return '';
    return JSON.stringify({
      projectId: project.id,
      nodes: [...project.graph.nodes].sort(),
      edges: project.graph.edges
        .map((e) => `${e.source}->${e.target}`)
        .sort(),
    });
  }, [isTerminalNonAcyclic, project.graph, project.id]);

  useEffect(() => {
    if (!topologySig) {
      setLayout(null);
      setLayoutError(null);
      return;
    }
    let cancelled = false;
    setLayoutError(null);
    setLayout(null);
    void layoutProjectGraph(projectRef.current, direction)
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
  }, [topologySig, direction]);

  const handleSelectTask = useCallback(
    (taskId: string) => {
      onSelectTask(taskId);
    },
    [onSelectTask],
  );

  if (
    project.status === 'invalid-path' ||
    project.status === 'missing-folder' ||
    project.status === 'unreadable'
  ) {
    return <NonAcyclicProjectState project={project} mode={mode} />;
  }

  if (project.status === 'cycle' || project.graph.status === 'cycle') {
    const cycles = project.graph.status === 'cycle' ? project.graph.cycles : [];
    const cycleNodeIds = project.graph.status === 'cycle' ? project.graph.cycleNodeIds : [];
    return (
      <CycleStateView
        project={project}
        mode={mode}
        cycles={cycles}
        cycleNodeIds={cycleNodeIds}
        onSelectTask={handleSelectTask}
      />
    );
  }

  if (project.graph.status === 'empty' || project.tasks.length === 0) {
    return <NonAcyclicProjectState project={project} mode={mode} />;
  }

  if (layoutError) {
    return (
      <div className="dag-shell">
        <div className="dag-toolbar">
          <ToolbarBadges mode={mode} extra={<span className="pill pill-sm status-failed">Layout error</span>} />
        </div>
        <div className="dag-state-box">
          <div className="dag-cycle-alert" role="alert">
            <h3>Deterministic project layout failed</h3>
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
          <ToolbarBadges mode={mode} extra={<span className="pill pill-sm">Computing ELK layout…</span>} />
        </div>
        <div className="dag-state-box">
          <div className="empty-card" role="status">
            <h3>Computing deterministic layout…</h3>
            <p>Validating explicit local task dependencies.</p>
          </div>
        </div>
      </div>
    );
  }

  if (layout.status === 'cycle') {
    return (
      <CycleStateView
        project={project}
        mode={mode}
        cycles={layout.cycles}
        cycleNodeIds={layout.cycleNodeIds}
        onSelectTask={handleSelectTask}
      />
    );
  }

  if (layout.status === 'empty') {
    return <NonAcyclicProjectState project={project} mode={mode} />;
  }

  return (
    <ReactFlowProvider>
      <AcyclicProjectCanvas
        project={project}
        mode={mode}
        layout={layout}
        taskById={taskById}
        selectedTaskId={selectedTaskId}
        showMiniMap={showMiniMap}
        onDirectionChange={onDirectionChange}
        onToggleMiniMap={onToggleMiniMap}
        onSelectTask={handleSelectTask}
        tall={tall}
      />
    </ReactFlowProvider>
  );
}
