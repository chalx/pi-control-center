import { useEffect, useMemo, useState } from 'react';
import type { LayoutDirection } from '../../shared/layout.js';
import type {
  ProjectMissionCorrelationStatus,
  Snapshot,
  TaskBlockReason,
  TaskDiagnosticIssue,
  TaskEfficiencyRollup,
  TaskProjectRecord,
  TaskRecord,
} from '../../shared/types.js';
import { formatBytes, formatInt, taskPriorityRank } from '../lib/format.js';
import {
  PriorityBadge,
  ProjectStatusBadge,
  RedactedText,
  TaskStatusBadge,
} from '../components/StatusBadge.js';
import { ProjectDag } from '../graph/ProjectDag.js';
import { TaskRollupFacts } from '../components/EfficiencyWidgets.js';

export interface TaskFocusRequest {
  projectId: string;
  taskId: string;
}

export interface ProjectDagViewProps {
  snapshot: Snapshot;
  onJumpToSessions: () => void;
  /** One-shot request to open a specific task (e.g. from an Efficiency recommendation). */
  taskFocus?: TaskFocusRequest | null;
  /** Called once the focus request has been applied so later snapshots never re-select the task. */
  onTaskFocusConsumed?: () => void;
}

const BLOCK_REASON_LABELS: Record<TaskBlockReason, string> = {
  'explicit-blocked-status': 'Blocked status',
  'unsatisfied-dependency': 'Unsatisfied dep',
  'missing-dependency': 'Missing dep',
  'dependency-cycle': 'Dependency cycle',
  'unsupported-status': 'Unsupported status',
};

const CORRELATION_STATUS_META: Record<
  ProjectMissionCorrelationStatus,
  { label: string; className: string; detail: string }
> = {
  correlated: {
    label: 'Correlated (explicit)',
    className: 'mode-badge-local',
    detail: 'Same-project live missions matched via allowlisted structured task identifiers.',
  },
  'no-explicit-evidence': {
    label: 'no-explicit-evidence',
    className: 'status-stale',
    detail:
      'Live missions matched this project root, but none carried explicit structured task IDs or allowlisted task labels.',
  },
  'no-project-missions': {
    label: 'no-project-missions',
    className: 'status-unknown',
    detail: 'Zero live missions matched this project’s canonical root directory.',
  },
  'project-root-not-configured': {
    label: 'project-root-not-configured',
    className: 'status-unknown',
    detail:
      'Configured via standalone --tasks-dir without --project-root. Parent roots are never inferred, so mission correlation stays disabled.',
  },
};

function issueSeverityClass(severity: TaskDiagnosticIssue['severity']): string {
  if (severity === 'error') return 'status-failed';
  if (severity === 'warning') return 'status-stale';
  return 'status-running';
}

function compareBlockedTasks(a: TaskRecord, b: TaskRecord): number {
  const rankDiff = taskPriorityRank(a.priority) - taskPriorityRank(b.priority);
  if (rankDiff !== 0) return rankDiff;
  if (a.id < b.id) return -1;
  return a.id > b.id ? 1 : 0;
}

function ProjectSummaryStrip({ project }: { project: TaskProjectRecord }) {
  const errorCount = project.issues.filter((i) => i.severity === 'error').length;
  const warnCount = project.issues.filter((i) => i.severity === 'warning').length;
  const corr = project.missionCorrelation;
  const corrMeta = CORRELATION_STATUS_META[corr.status];
  let blockedSub = 'No blocked tasks';
  if (project.stats.missingDependencies > 0) {
    const plural = project.stats.missingDependencies === 1 ? '' : 's';
    blockedSub = `${formatInt(project.stats.missingDependencies)} missing dependency ref${plural}`;
  } else if (project.stats.blockedTasks > 0) {
    blockedSub = 'Blocked by status, deps, or cycle';
  }

  return (
    <section className="kpi-grid" aria-label="Project task summary">
      <div className="kpi-card">
        <span className="kpi-label">Tasks Loaded</span>
        <span className="kpi-value num">{formatInt(project.stats.tasksLoaded)}</span>
        <span className="kpi-sub num">
          {formatInt(project.stats.filesScanned)} JSON scanned · {formatInt(project.stats.ignoredFiles)} ignored
          {project.stats.malformedFiles > 0 ? ` · ${project.stats.malformedFiles} malformed` : ''}
        </span>
      </div>

      <div className="kpi-card">
        <span className="kpi-label">Blocked Tasks</span>
        <span className="kpi-value num">{formatInt(project.stats.blockedTasks)}</span>
        <span className={`kpi-sub num${project.stats.blockedTasks > 0 ? ' kpi-sub-warn' : ''}`}>
          {blockedSub}
        </span>
      </div>

      <div className="kpi-card">
        <span className="kpi-label">Correlated Missions</span>
        <span className="kpi-value num">{formatInt(corr.correlatedMissionCount)}</span>
        <span className="kpi-sub">
          {corr.status === 'correlated'
            ? `${formatInt(corr.correlatedTaskCount)} task${corr.correlatedTaskCount === 1 ? '' : 's'} · ${formatInt(corr.sameProjectMissionCount)} same-project`
            : corrMeta.label}
        </span>
      </div>

      <div className="kpi-card">
        <span className="kpi-label">Diagnostics & Integrity</span>
        <span className="kpi-value num">{formatInt(project.stats.issueCount)}</span>
        <span className="kpi-sub num">
          {formatInt(errorCount)} error{errorCount === 1 ? '' : 's'} · {formatInt(warnCount)} warning
          {warnCount === 1 ? '' : 's'} · {formatBytes(project.stats.bytesRead)}
          {project.stats.limited ? ' · Limited' : ''}
        </span>
      </div>
    </section>
  );
}

function TaskBlockingDetail({
  task,
  onSelectTask,
}: {
  task: TaskRecord;
  onSelectTask: (taskId: string) => void;
}) {
  if (!task.blocking.isBlocked) return null;

  return (
    <div className="detail-section">
      <h3 className="detail-section-title">Blocking Details</h3>
      <div className="chip-list">
        {task.blocking.reasons.map((reason) => (
          <span key={reason} className="pill pill-sm status-failed" title={reason}>
            {BLOCK_REASON_LABELS[reason] ?? reason}
          </span>
        ))}
      </div>
      {task.blocking.unsatisfiedDependencyIds.length > 0 ? (
        <div className="task-blocking-group">
          <span className="task-blocking-label">Unsatisfied:</span>
          <div className="chip-list">
            {task.blocking.unsatisfiedDependencyIds.map((id) => (
              <button
                key={id}
                type="button"
                className="chip mono"
                onClick={() => onSelectTask(id)}
              >
                {id}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {task.blocking.missingDependencyIds.length > 0 ? (
        <div className="task-blocking-group">
          <span className="task-blocking-label">Missing:</span>
          <div className="chip-list">
            {task.blocking.missingDependencyIds.map((id) => (
              <span key={id} className="pill pill-sm status-failed mono">
                {id} (missing)
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {task.blocking.cycleDependencyIds.length > 0 ? (
        <div className="task-blocking-group">
          <span className="task-blocking-label">Cycle:</span>
          <div className="chip-list">
            {task.blocking.cycleDependencyIds.map((id) => (
              <button
                key={id}
                type="button"
                className="chip mono"
                onClick={() => onSelectTask(id)}
              >
                {id}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Compact read-only efficiency rollup. `rollup === null` means the efficiency section exists but no
 * rollup matches this task; `undefined` means the snapshot carries no efficiency telemetry at all.
 */
function TaskEfficiencyDetail({
  rollup,
  efficiencyAvailable,
  taskId,
}: {
  rollup: TaskEfficiencyRollup | null | undefined;
  efficiencyAvailable: boolean;
  taskId: string;
}) {
  return (
    <div className="detail-section" aria-label="Task efficiency rollup" data-testid="task-efficiency-detail">
      <h3 className="detail-section-title">Task Efficiency Rollup</h3>
      {!efficiencyAvailable ? (
        <p className="eff-note" style={{ margin: 0 }}>
          Efficiency telemetry unavailable: this snapshot has no efficiency section. Nothing is inferred.
        </p>
      ) : rollup ? (
        <TaskRollupFacts rollup={rollup} compact />
      ) : (
        <p className="eff-note" style={{ margin: 0 }}>
          No efficiency rollup recorded for <span className="mono">{taskId}</span>.
        </p>
      )}
      <span className="eff-dim">Read-only · advisory · union wall time counts overlapping runs once</span>
    </div>
  );
}

function TaskDetailSidebar({
  task,
  rollup,
  efficiencyAvailable,
  onClose,
  onSelectTask,
  onJumpToSessions,
}: {
  task: TaskRecord;
  rollup: TaskEfficiencyRollup | null | undefined;
  efficiencyAvailable: boolean;
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onJumpToSessions: () => void;
}) {
  const acc = task.acceptance;

  return (
    <aside
      className="card node-sidebar"
      aria-label="Selected task details"
      data-testid="task-detail-sidebar"
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <h2 className="card-title">Task detail</h2>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          aria-label="Close task detail"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      <dl className="dl-grid">
        <dt>Task ID</dt>
        <dd className="mono">{task.id}</dd>

        <dt>File</dt>
        <dd className="mono">{task.fileName}</dd>

        <dt>Title</dt>
        <dd>
          {task.title ? (
            <RedactedText text={task.title} />
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>Missing title</span>
          )}
        </dd>

        <dt>Priority</dt>
        <dd>
          <PriorityBadge priority={task.priority} compact />
        </dd>

        <dt>Status</dt>
        <dd>
          <TaskStatusBadge status={task.status} compact />
        </dd>

        <dt>Acceptance</dt>
        <dd className="num">
          {acc ? (
            <span>
              {acc.passed}/{acc.total} passed
              {acc.failed > 0 ? ` · ${acc.failed} failed` : ''}
              {acc.pending > 0 ? ` · ${acc.pending} pending` : ''}
              {acc.notRun > 0 ? ` · ${acc.notRun} not run` : ''}
              {acc.waived > 0 ? ` · ${acc.waived} waived` : ''}
            </span>
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>Not recorded</span>
          )}
        </dd>

        <dt>Review</dt>
        <dd className="mono">{task.reviewResult ?? '—'}</dd>

        <dt>Agents</dt>
        <dd>
          {task.agents.length === 0 ? (
            <span style={{ color: 'var(--text-muted)' }}>None recorded</span>
          ) : (
            <div className="chip-list">
              {task.agents.map((agent) => (
                <span key={agent} className="pill pill-sm mono">
                  {agent}
                </span>
              ))}
            </div>
          )}
        </dd>
      </dl>

      <TaskBlockingDetail task={task} onSelectTask={onSelectTask} />

      <div>
        <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
          Upstream dependsOn ({task.dependsOn.length})
        </h3>
        {task.dependsOn.length === 0 ? (
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            None (root task)
          </span>
        ) : (
          <div className="chip-list">
            {task.resolvedDependsOn.map((depId) => (
              <button
                key={depId}
                type="button"
                className="chip mono"
                onClick={() => onSelectTask(depId)}
              >
                {depId}
              </button>
            ))}
            {task.missingDependsOn.map((depId) => (
              <span key={depId} className="pill pill-sm status-failed mono">
                {depId} · missing
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
          Downstream dependents ({task.dependents.length})
        </h3>
        {task.dependents.length === 0 ? (
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            None (terminal task)
          </span>
        ) : (
          <div className="chip-list">
            {task.dependents.map((depId) => (
              <button
                key={depId}
                type="button"
                className="chip mono"
                onClick={() => onSelectTask(depId)}
              >
                {depId}
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
          Correlated Missions ({task.correlatedMissions.length})
        </h3>
        {task.correlatedMissions.length === 0 ? (
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
            No explicitly correlated same-project missions.
          </span>
        ) : (
          <div className="task-mission-list">
            {task.correlatedMissions.map((link) => (
              <div key={link.missionId} className="detail-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <strong className="mono">{link.missionId}</strong>
                  <span className="pill pill-sm">{link.missionStatus}</span>
                </div>
                <div className="num" style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-secondary)' }}>
                  {link.liveRunCount} live / {link.runCount} total runs
                </div>
                <div className="chip-list">
                  {link.evidence.map((ev) => (
                    <span key={ev} className="pill pill-sm mode-badge-local mono">
                      {ev}
                    </span>
                  ))}
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onJumpToSessions}
                  >
                    View in Sessions
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <TaskEfficiencyDetail rollup={rollup} efficiencyAvailable={efficiencyAvailable} taskId={task.id} />

      {task.unsupportedFields.length > 0 ? (
        <div>
          <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
            Unsupported Fields ({task.unsupportedFields.length})
          </h3>
          <div className="chip-list">
            {task.unsupportedFields.map((field) => (
              <span key={field} className="pill pill-sm status-stale mono">
                {field}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </aside>
  );
}

function BlockingIdsSummary({ task }: { task: TaskRecord }) {
  const { unsatisfiedDependencyIds, missingDependencyIds, cycleDependencyIds } = task.blocking;
  const hasAny =
    unsatisfiedDependencyIds.length > 0 ||
    missingDependencyIds.length > 0 ||
    cycleDependencyIds.length > 0;

  if (!hasAny) {
    return <span style={{ color: 'var(--text-muted)' }}>—</span>;
  }

  return (
    <div className="chip-list">
      {unsatisfiedDependencyIds.map((id) => (
        <span key={`u:${id}`} className="pill pill-sm mono">
          {id}
        </span>
      ))}
      {missingDependencyIds.map((id) => (
        <span key={`m:${id}`} className="pill pill-sm status-failed mono">
          {id} (missing)
        </span>
      ))}
      {cycleDependencyIds.map((id) => (
        <span key={`c:${id}`} className="pill pill-sm status-stale mono">
          {id} (cycle)
        </span>
      ))}
    </div>
  );
}

function BlockedTasksPanel({
  tasks,
  onSelectTask,
}: {
  tasks: TaskRecord[];
  onSelectTask: (taskId: string) => void;
}) {
  const blocked = useMemo(
    () => tasks.filter((t) => t.blocking.isBlocked).sort(compareBlockedTasks),
    [tasks],
  );

  return (
    <section className="card" aria-label="Blocked tasks" data-testid="blocked-tasks-panel">
      <div className="card-header">
        <h2 className="card-title">Blocked Tasks</h2>
        <span className={`pill pill-sm num ${blocked.length > 0 ? 'status-failed' : 'mode-badge-local'}`}>
          {formatInt(blocked.length)} blocked
        </span>
      </div>
      <div className="card-body" style={{ padding: blocked.length === 0 ? undefined : 0 }}>
        {blocked.length === 0 ? (
          <div className="empty-card">
            <p>No blocked tasks in this project.</p>
          </div>
        ) : (
          <>
            <div className="table-wrap desktop-table-only">
              <table className="data-table">
                <caption className="sr-only">
                  Blocked tasks sorted by priority and task ID
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Priority</th>
                    <th scope="col">Status</th>
                    <th scope="col">Reasons</th>
                    <th scope="col">Blocking IDs</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {blocked.map((task) => (
                    <tr key={task.id}>
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>
                          {task.id}
                        </div>
                        <div style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-secondary)' }}>
                          {task.title ? <RedactedText text={task.title} /> : 'Missing title'}
                        </div>
                      </td>
                      <td>
                        <PriorityBadge priority={task.priority} compact />
                      </td>
                      <td>
                        <TaskStatusBadge status={task.status} compact />
                      </td>
                      <td>
                        <div className="chip-list">
                          {task.blocking.reasons.map((r) => (
                            <span key={r} className="pill pill-sm status-failed" title={r}>
                              {BLOCK_REASON_LABELS[r] ?? r}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <BlockingIdsSummary task={task} />
                      </td>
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

            <div className="mobile-cards" style={{ padding: 'var(--sp-3)' }}>
              {blocked.map((task) => (
                <div key={task.id} className="mobile-def-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <strong className="mono">{task.id}</strong>
                      <PriorityBadge priority={task.priority} compact />
                    </span>
                    <TaskStatusBadge status={task.status} compact />
                  </div>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                    {task.title ? <RedactedText text={task.title} /> : 'Missing title'}
                  </div>
                  <div className="chip-list">
                    {task.blocking.reasons.map((r) => (
                      <span key={r} className="pill pill-sm status-failed">
                        {BLOCK_REASON_LABELS[r] ?? r}
                      </span>
                    ))}
                  </div>
                  <BlockingIdsSummary task={task} />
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
          </>
        )}
      </div>
    </section>
  );
}

function MissionCorrelationPanel({
  project,
  onSelectTask,
  onJumpToSessions,
}: {
  project: TaskProjectRecord;
  onSelectTask: (taskId: string) => void;
  onJumpToSessions: () => void;
}) {
  const corr = project.missionCorrelation;
  const meta = CORRELATION_STATUS_META[corr.status];

  const linkedRows = useMemo(() => {
    const rows: Array<{ taskId: string; link: TaskRecord['correlatedMissions'][number] }> = [];
    for (const task of project.tasks) {
      for (const link of task.correlatedMissions) {
        rows.push({ taskId: task.id, link });
      }
    }
    return rows;
  }, [project.tasks]);

  return (
    <section
      className="card"
      aria-label="Mission correlation honesty"
      data-testid="project-mission-correlation"
    >
      <div className="card-header">
        <h2 className="card-title">Mission-to-Task Correlation</h2>
        <span className={`pill pill-sm mono ${meta.className}`}>{meta.label}</span>
      </div>
      <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div className="notice-banner notice-banner-info notice-banner-compact">
          <span>
            <strong>Explicit same-project evidence only.</strong> Links require allowlisted structured fields (
            <span className="mono">mission.taskId</span>, <span className="mono">mission.taskIds</span>,{' '}
            <span className="mono">mission.labels</span> (<span className="mono">task:&lt;ID&gt;</span> or exact ticket ID), or{' '}
            <span className="mono">task.missionId</span>) within the same canonical{' '}
            <span className="mono">--project-root</span>. Free-form titles, objectives, summaries, timestamps, and matching directory basenames are never matched.
          </span>
        </div>

        <dl className="dl-grid">
          <dt>Status</dt>
          <dd>
            <span className="mono">{corr.status}</span> — {meta.detail}
          </dd>
          <dt>Same-Project Missions</dt>
          <dd className="num">
            {formatInt(corr.sameProjectMissionCount)} total · {formatInt(corr.correlatedMissionCount)} correlated ·{' '}
            {formatInt(corr.correlatedTaskCount)} linked task{corr.correlatedTaskCount === 1 ? '' : 's'}
          </dd>
        </dl>

        {linkedRows.length > 0 ? (
          <div>
            <h3 className="detail-section-title" style={{ marginBottom: '8px' }}>
              Explicit Links ({linkedRows.length})
            </h3>
            <div className="table-wrap desktop-table-only">
              <table className="data-table">
                <caption className="sr-only">Explicit task to mission correlations</caption>
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Mission</th>
                    <th scope="col">Status</th>
                    <th scope="col">Runs</th>
                    <th scope="col">Evidence</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {linkedRows.map(({ taskId, link }) => (
                    <tr key={`${taskId}:${link.missionId}`}>
                      <td>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onSelectTask(taskId)}
                        >
                          {taskId}
                        </button>
                      </td>
                      <td className="mono">{link.missionId}</td>
                      <td>
                        <span className="pill pill-sm">{link.missionStatus}</span>
                      </td>
                      <td className="num">
                        {link.liveRunCount}/{link.runCount}
                      </td>
                      <td>
                        <div className="chip-list">
                          {link.evidence.map((ev) => (
                            <span key={ev} className="pill pill-sm mode-badge-local mono">
                              {ev}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={onJumpToSessions}
                        >
                          View in Sessions
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mobile-cards">
              {linkedRows.map(({ taskId, link }) => (
                <div key={`${taskId}:${link.missionId}`} className="mobile-def-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => onSelectTask(taskId)}
                    >
                      {taskId}
                    </button>
                    <span className="mono" style={{ fontSize: 'var(--text-xs)' }}>
                      {link.missionId}
                    </span>
                  </div>
                  <div className="chip-list">
                    {link.evidence.map((ev) => (
                      <span key={ev} className="pill pill-sm mode-badge-local mono">
                        {ev}
                      </span>
                    ))}
                  </div>
                  <div>
                    <button type="button" className="btn btn-sm" onClick={onJumpToSessions}>
                      View in Sessions
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {corr.uncorrelatedMissionIds.length > 0 ? (
          <div>
            <h3 className="detail-section-title" style={{ marginBottom: '6px' }}>
              Uncorrelated Same-Project Missions ({corr.uncorrelatedMissionIds.length})
            </h3>
            <p style={{ margin: '0 0 8px', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              These live missions belong to this project root but have no explicit structured task evidence and are intentionally unlinked:
            </p>
            <div className="chip-list">
              {corr.uncorrelatedMissionIds.map((missionId) => (
                <span key={missionId} className="pill pill-sm status-unknown mono">
                  {missionId}
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ProjectIssuesPanel({ project }: { project: TaskProjectRecord }) {
  return (
    <section
      className="card"
      aria-label="Project diagnostics and issues"
      data-testid="project-issues-panel"
    >
      <div className="card-header">
        <h2 className="card-title">Diagnostics & Issues</h2>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <span className={`pill pill-sm num ${project.issues.length > 0 ? 'status-stale' : 'mode-badge-local'}`}>
            {formatInt(project.issues.length)} issue{project.issues.length === 1 ? '' : 's'}
          </span>
          {project.stats.limited ? (
            <span className="pill pill-sm status-stale">Bounded limit reached</span>
          ) : null}
        </div>
      </div>
      <div className="card-body" style={{ padding: project.issues.length === 0 ? undefined : 0 }}>
        {project.issues.length === 0 ? (
          <div className="empty-card">
            <p>No schema, dependency, or path issues detected in this project.</p>
          </div>
        ) : (
          <>
            <div className="table-wrap desktop-table-only">
              <table className="data-table">
                <caption className="sr-only">Project task diagnostic issues</caption>
                <thead>
                  <tr>
                    <th scope="col">Severity</th>
                    <th scope="col">Code</th>
                    <th scope="col">File</th>
                    <th scope="col">Task ID</th>
                    <th scope="col">Ref ID</th>
                    <th scope="col">Message</th>
                  </tr>
                </thead>
                <tbody>
                  {project.issues.map((iss, idx) => (
                    <tr key={`${iss.code}-${iss.file ?? ''}-${iss.taskId ?? ''}-${iss.refId ?? ''}-${idx}`}>
                      <td>
                        <span className={`pill pill-sm ${issueSeverityClass(iss.severity)}`}>
                          {iss.severity}
                        </span>
                      </td>
                      <td className="mono">{iss.code}</td>
                      <td className="mono">{iss.file ?? '—'}</td>
                      <td className="mono">{iss.taskId ?? '—'}</td>
                      <td className="mono">{iss.refId ?? '—'}</td>
                      <td>{iss.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mobile-cards" style={{ padding: 'var(--sp-3)' }}>
              {project.issues.map((iss, idx) => (
                <div
                  key={`${iss.code}-${iss.file ?? ''}-${iss.taskId ?? ''}-${iss.refId ?? ''}-${idx}`}
                  className="mobile-def-card"
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span className={`pill pill-sm ${issueSeverityClass(iss.severity)}`}>
                      {iss.severity}
                    </span>
                    <span className="mono" style={{ fontSize: 'var(--text-2xs)', fontWeight: 600 }}>
                      {iss.code}
                    </span>
                  </div>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-primary)' }}>
                    {iss.message}
                  </div>
                  <dl className="dl-grid">
                    <dt>File</dt>
                    <dd className="mono">{iss.file ?? '—'}</dd>
                    <dt>Task ID</dt>
                    <dd className="mono">{iss.taskId ?? '—'}</dd>
                    <dt>Ref ID</dt>
                    <dd className="mono">{iss.refId ?? '—'}</dd>
                  </dl>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

export function ProjectDagView({
  snapshot,
  onJumpToSessions,
  taskFocus = null,
  onTaskFocusConsumed,
}: ProjectDagViewProps) {
  const taskProjects = snapshot.taskProjects;
  const projects = useMemo(() => taskProjects?.projects ?? [], [taskProjects]);
  const efficiency = snapshot.efficiency;

  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    () => (taskFocus && projects.some((p) => p.id === taskFocus.projectId) ? taskFocus.projectId : projects[0]?.id ?? ''),
  );
  const [direction, setDirection] = useState<LayoutDirection>('DOWN');
  const [showMiniMap, setShowMiniMap] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.innerWidth >= 1280;
  });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  useEffect(() => {
    if (projects.length === 0) {
      if (selectedProjectId !== '') setSelectedProjectId('');
      return;
    }
    if (!projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  const activeProject = useMemo(() => {
    if (projects.length === 0) return null;
    return projects.find((p) => p.id === selectedProjectId) ?? projects[0];
  }, [projects, selectedProjectId]);

  const selectedTaskRollup = useMemo(() => {
    if (!efficiency || !activeProject || !selectedTaskId) return null;
    return efficiency.tasks.find((t) => t.projectId === activeProject.id && t.taskId === selectedTaskId) ?? null;
  }, [efficiency, activeProject, selectedTaskId]);

  // Apply a one-shot focus request (declared before the topology effect so its selection wins on mount),
  // then hand it back so live SSE updates never re-select the task or reopen a closed sidebar.
  useEffect(() => {
    if (!taskFocus || !activeProject || activeProject.id !== taskFocus.projectId) return;
    if (activeProject.tasks.some((t) => t.id === taskFocus.taskId)) {
      setSelectedTaskId(taskFocus.taskId);
    }
    onTaskFocusConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per focus request
  }, [taskFocus]);

  // Keyed strictly on (project.id, nodeIds, edgeKeys) so live SSE updates to task status/title
  // never reopen an explicitly closed task detail sidebar.
  const activeTopologySig = useMemo(() => {
    if (!activeProject) return '';
    const nodeIds = activeProject.tasks.map((t) => t.id).sort();
    const edgeKeys =
      activeProject.graph.status === 'empty'
        ? []
        : activeProject.graph.edges.map((e) => `${e.source}->${e.target}`).sort();
    return JSON.stringify({
      projectId: activeProject.id,
      nodeIds,
      edgeKeys,
    });
  }, [activeProject]);

  useEffect(() => {
    if (!activeProject || activeProject.tasks.length === 0) {
      setSelectedTaskId(null);
      return;
    }
    setSelectedTaskId((prev) => {
      if (prev && activeProject.tasks.some((t) => t.id === prev)) return prev;
      return activeProject.tasks[0].id;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed strictly on topology signature
  }, [activeTopologySig]);

  const selectedTask = useMemo(() => {
    if (!activeProject || !selectedTaskId) return null;
    return activeProject.tasks.find((t) => t.id === selectedTaskId) ?? null;
  }, [activeProject, selectedTaskId]);

  if (!taskProjects || !taskProjects.configured || projects.length === 0 || !activeProject) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-tasks">
        <div className="page-header">
          <div>
            <h1 className="page-title">Project task DAG</h1>
            <p className="page-subtitle">
              Read-only local task dependencies. Separate from recorded execution DAG.
            </p>
          </div>
        </div>

        <section className="card" data-testid="project-dag-unconfigured">
          <div className="empty-card">
            <h3>No local task projects configured</h3>
            <p>
              Pi Control Center never auto-scans unconfigured directories on disk and never infers task dependencies from run artifacts.
            </p>
            <p>
              Start the local server with <span className="mono">--project-root &lt;dir&gt;</span> (reads{' '}
              <span className="mono">&lt;dir&gt;/tasks/*.json</span> and enables same-project explicit mission correlation) or{' '}
              <span className="mono">--tasks-dir &lt;dir&gt;</span> (reads task JSON files only).
            </p>
          </div>
        </section>
      </div>
    );
  }

  const showSidebar = Boolean(selectedTask);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-tasks">
      <div className="page-header">
        <div>
          <h1 className="page-title">Project task DAG</h1>
          <p className="page-subtitle">
            Read-only local JSON task dependencies, blocked task analysis, and explicit same-project mission correlation.
          </p>
        </div>

        <div className="project-dag-controls">
          <ProjectStatusBadge status={activeProject.status} />
          <span className="pill pill-sm">
            {activeProject.projectRootConfigured ? 'Project root configured' : 'Standalone tasks dir'}
          </span>
          <label className="project-switcher-label">
            <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Project:</span>
            <select
              aria-label="Select task project"
              className="control-select project-switcher-select"
              data-testid="project-switcher"
              value={activeProject.id}
              onChange={(e) => setSelectedProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.status} · {p.stats.tasksLoaded} tasks
                  {p.stats.blockedTasks > 0 ? ` (${p.stats.blockedTasks} blocked)` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <ProjectSummaryStrip project={activeProject} />

      <div className={`dependencies-split ${showSidebar ? '' : 'dependencies-split-full'}`}>
        <div className="card" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <ProjectDag
            project={activeProject}
            mode={snapshot.mode}
            selectedTaskId={selectedTaskId}
            direction={direction}
            onDirectionChange={setDirection}
            showMiniMap={showMiniMap}
            onToggleMiniMap={() => setShowMiniMap((v) => !v)}
            onSelectTask={(taskId) => setSelectedTaskId(taskId)}
            tall
          />
          <section className="legend-strip" aria-label="Task status legend">
            <TaskStatusBadge status="done" compact />
            <TaskStatusBadge status="in_progress" compact />
            <TaskStatusBadge status="qa" compact />
            <TaskStatusBadge status="review" compact />
            <TaskStatusBadge status="ready" compact />
            <TaskStatusBadge status="blocked" compact />
            <TaskStatusBadge status="backlog" compact />
            <TaskStatusBadge status="unsupported" compact />
            <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>
              Explicit dependsOn edges only · Read-only canvas
            </span>
          </section>
        </div>

        {showSidebar && selectedTask ? (
          <TaskDetailSidebar
            task={selectedTask}
            rollup={selectedTaskRollup}
            efficiencyAvailable={Boolean(efficiency)}
            onClose={() => setSelectedTaskId(null)}
            onSelectTask={(taskId) => setSelectedTaskId(taskId)}
            onJumpToSessions={onJumpToSessions}
          />
        ) : null}
      </div>

      <BlockedTasksPanel
        tasks={activeProject.tasks}
        onSelectTask={(taskId) => setSelectedTaskId(taskId)}
      />

      <MissionCorrelationPanel
        project={activeProject}
        onSelectTask={(taskId) => setSelectedTaskId(taskId)}
        onJumpToSessions={onJumpToSessions}
      />

      <ProjectIssuesPanel project={activeProject} />
    </div>
  );
}
