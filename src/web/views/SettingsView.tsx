import { TASK_LIMITS } from '../../shared/constants.js';
import type { HistoryReport, Snapshot } from '../../shared/types.js';
import type { TransportState } from '../api/client.js';
import { formatBytes, formatDateTime, formatInt } from '../lib/format.js';
import { ModeBadge, ProjectStatusBadge, RunStateBadge } from '../components/StatusBadge.js';

export interface SettingsViewProps {
  snapshot: Snapshot;
  history: HistoryReport | null;
  transportState: TransportState;
}

function taskConfigSummary(
  mode: Snapshot['mode'],
  configured: boolean,
  count: number,
): { badgeClass: string; badgeText: string; detail: string } {
  const plural = count === 1 ? '' : 's';
  if (mode === 'demo') {
    return {
      badgeClass: 'mode-badge-demo',
      badgeText: `${formatInt(count)} demo synthetic`,
      detail: `Demo synthetic task projects (${formatInt(count)} project${plural}, no local files read)`,
    };
  }
  if (configured) {
    return {
      badgeClass: 'mode-badge-local',
      badgeText: `${formatInt(count)} configured`,
      detail: `Explicit CLI project configuration (${formatInt(count)} project${plural})`,
    };
  }
  return {
    badgeClass: '',
    badgeText: 'Not configured',
    detail: 'Not configured — pass --project-root <dir> or --tasks-dir <dir> (zero auto-scan)',
  };
}

function TaskProjectsDiagnosticsCard({
  mode,
  taskProjects,
}: {
  mode: Snapshot['mode'];
  taskProjects: Snapshot['taskProjects'];
}) {
  const taskLimits = taskProjects?.limits ?? TASK_LIMITS;
  const configuredProjects = taskProjects?.projects ?? [];
  const cfg = taskConfigSummary(mode, Boolean(taskProjects?.configured), configuredProjects.length);

  return (
    <section
      className="card"
      aria-label="Local task projects diagnostics"
      data-testid="settings-task-projects"
    >
      <div className="card-header">
        <h2 className="card-title">Local Task Projects (Read-Only Diagnostics)</h2>
        <span className={`pill pill-sm ${cfg.badgeClass}`}>{cfg.badgeText}</span>
      </div>
      <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <dl className="dl-grid">
          <dt>Configuration</dt>
          <dd>{cfg.detail}</dd>

          <dt>Project Limit</dt>
          <dd>
            <span className={`pill pill-sm ${taskProjects?.limited ? 'status-stale' : ''}`}>
              {taskProjects?.limited ? 'Limited' : 'Within budget'}
            </span>
          </dd>

          <dt>Task Loader Caps</dt>
          <dd className="num">
            maxProjects: {taskLimits.maxProjects} · maxEntriesPerDir: {taskLimits.maxEntriesPerDir} · maxTaskFilesPerProject:{' '}
            {taskLimits.maxTaskFilesPerProject} · maxTaskFileBytes: {formatBytes(taskLimits.maxTaskFileBytes)} · maxProjectBytes:{' '}
            {formatBytes(taskLimits.maxProjectBytes)} · maxDepsPerTask: {taskLimits.maxDepsPerTask} · maxIssuesPerProject:{' '}
            {taskLimits.maxIssuesPerProject} · maxCycleTraces: {taskLimits.maxCycleTraces}
          </dd>
        </dl>

        {configuredProjects.length > 0 ? (
          <ul className="settings-project-list">
            {configuredProjects.map((proj) => (
              <li key={proj.id} className="settings-project-row">
                <div className="settings-project-head">
                  <strong className="mono">{proj.name}</strong>
                  <ProjectStatusBadge status={proj.status} compact />
                  <span className="pill pill-sm">
                    {proj.projectRootConfigured ? 'project-root' : 'no-project-root'}
                  </span>
                  <span className="pill pill-sm">
                    {proj.tasksDirExplicit ? 'explicit-tasks-dir' : 'default-tasks-dir'}
                  </span>
                </div>
                <div className="settings-project-meta num">
                  <span>Tasks: {formatInt(proj.stats.tasksLoaded)}</span>
                  <span>Blocked: {formatInt(proj.stats.blockedTasks)}</span>
                  <span>Issues: {formatInt(proj.stats.issueCount)}</span>
                  <span>Bytes read: {formatBytes(proj.stats.bytesRead)}</span>
                  {proj.stats.limited ? (
                    <span className="pill pill-sm status-stale">Limited</span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

function DurableHistoryBadge({
  mode,
  history,
}: {
  mode: Snapshot['mode'];
  history: HistoryReport | null;
}) {
  if (mode === 'demo') {
    return <span className="pill pill-sm mode-badge-demo">Disabled in demo mode</span>;
  }
  if (history?.enabled) {
    return <span className="pill pill-sm mode-badge-local">Enabled</span>;
  }
  return (
    <span className="pill pill-sm">
      {history?.error ? `Error (${history.error})` : 'Disabled'}
    </span>
  );
}

/**
 * Strictly read-only diagnostic view.
 * Hard invariant: ZERO <input>, <textarea>, <select>, or mutation/control elements.
 */
export function SettingsView({
  snapshot,
  history,
  transportState,
}: SettingsViewProps) {
  const { diagnostics, index, taskProjects } = snapshot;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-settings">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings & read-only diagnostics</h1>
          <p className="page-subtitle">
            Local loopback telemetry, collector limits, opt-in flags, and privacy boundary guarantees.
          </p>
        </div>
      </div>

      <div className="notice-banner notice-banner-info" data-testid="settings-readonly-banner">
        <span>
          <strong>Read-only diagnostics — zero mutation controls.</strong> Changing roots, retention, or opt-in flags requires restarting the local CLI with explicit flags.
        </span>
      </div>

      <div className="card-grid-2">
        {/* Card 1: Collector & Transport */}
        <section className="card" aria-label="Collector and transport diagnostics">
          <div className="card-header">
            <h2 className="card-title">Collector & Transport</h2>
            <ModeBadge mode={snapshot.mode} />
          </div>
          <div className="card-body">
            <dl className="dl-grid">
              <dt>Mode</dt>
              <dd className="mono">{snapshot.mode}</dd>

              <dt>Contract Version</dt>
              <dd className="mono">v{snapshot.contractVersion}</dd>

              <dt>Transport</dt>
              <dd className="mono">SSE (/api/events) · {transportState}</dd>

              <dt>Run Roots Discovered</dt>
              <dd className="num">{formatInt(diagnostics.roots)}</dd>

              <dt>Directories Scanned</dt>
              <dd className="num">{formatInt(diagnostics.scanned)}</dd>

              <dt>Unreadable / Invalid</dt>
              <dd>
                <span className={diagnostics.unreadable > 0 ? 'pill pill-sm status-stale num' : 'num'}>
                  {formatInt(diagnostics.unreadable)}
                </span>
              </dd>

              <dt>Statusless Directories</dt>
              <dd>
                <span className="num">{formatInt(diagnostics.statusless)}</span>
                <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                  Counted only; origin never inferred
                </span>
              </dd>

              <dt>Scan Limited</dt>
              <dd>
                <span className={`pill pill-sm ${diagnostics.limited ? 'status-stale' : ''}`}>
                  {diagnostics.limited ? 'Yes' : 'No'}
                </span>
              </dd>
            </dl>
          </div>
        </section>

        {/* Card 2: Incremental Indexer Telemetry */}
        <section className="card" aria-label="Incremental indexer telemetry">
          <div className="card-header">
            <h2 className="card-title">Incremental Indexer Telemetry</h2>
            <span className={`pill pill-sm ${index.limited ? 'status-stale' : 'mode-badge-local'}`}>
              {index.limited ? 'Budget limited (catching up)' : 'Within budget'}
            </span>
          </div>
          <div className="card-body">
            <dl className="dl-grid">
              <dt>Live Runs</dt>
              <dd className="num">
                {formatInt(index.runsLive)} · Duplicates resolved: {formatInt(index.runsDuplicated)}
              </dd>

              <dt>Missing Since Last Update</dt>
              <dd className="num">{formatInt(index.missingCount)}</dd>

              <dt>Mission Records Loaded</dt>
              <dd className="num">{formatInt(index.missionRecords)}</dd>

              <dt>Roots Configured</dt>
              <dd>
                Sessions root: <strong>{index.sessionsRootConfigured ? 'Yes' : 'No'}</strong> · Missions root:{' '}
                <strong>{index.missionsRootConfigured ? 'Yes' : 'No'}</strong>
              </dd>

              <dt>Last Update Reads</dt>
              <dd className="num">
                status: {index.statusReads} · pointers: {index.pointerReads} · headers: {index.headerReads} · records:{' '}
                {index.recordReads}
              </dd>

              <dt>Last Update Bytes</dt>
              <dd className="num">
                events: {formatBytes(index.eventBytesRead)} · sessions: {formatBytes(index.sessionBytesRead)} · truncations:{' '}
                {index.truncations}
              </dd>

              <dt>Configured Caps</dt>
              <dd className="num">
                maxRuns: {index.limits.maxRuns} · maxSessions: {index.limits.maxSessions} · eventRing:{' '}
                {index.limits.eventRing}
              </dd>
            </dl>

            {index.missing.length > 0 ? (
              <details style={{ marginTop: '12px' }}>
                <summary style={{ cursor: 'pointer', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  Vanished runs ({index.missing.length})
                </summary>
                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {index.missing.slice(0, 10).map((m) => (
                    <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: 'var(--text-xs)' }}>
                      <span className="mono">{m.id}</span>
                      <RunStateBadge state={m.state} compact />
                      <span className="num" style={{ color: 'var(--text-muted)' }}>
                        {formatDateTime(m.lastSeenAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        </section>

        {/* Card 3: Opt-In Flags & Durable History */}
        <section className="card" aria-label="Opt-in flags and durable history">
          <div className="card-header">
            <h2 className="card-title">Opt-In Flags & Durable History</h2>
          </div>
          <div className="card-body">
            <dl className="dl-grid">
              <dt className="mono">--summaries</dt>
              <dd>
                <span className={`pill pill-sm ${index.summaries ? 'status-stale' : ''}`}>
                  {index.summaries ? 'Enabled (redacted)' : 'Disabled (withheld by default)'}
                </span>
              </dd>

              <dt className="mono">--session-scan</dt>
              <dd>
                <span className={`pill pill-sm ${index.sessionScan ? 'mode-badge-local' : ''}`}>
                  {index.sessionScan ? 'Enabled (allowlisted metadata)' : 'Disabled (header only)'}
                </span>
              </dd>

              <dt>Durable History</dt>
              <dd>
                <DurableHistoryBadge mode={snapshot.mode} history={history} />
              </dd>

              <dt>Retention Policy</dt>
              <dd className="num">
                {history?.enabled && history.retention
                  ? `${history.retention.days} days · max ${formatInt(history.retention.maxRecords)} records`
                  : 'Not active'}
              </dd>

              <dt>History Totals</dt>
              <dd className="num">
                {history?.enabled
                  ? `${formatInt(history.recordCount)} samples · ${history.runCount} runs · ${history.missingRunCount} missing artifacts`
                  : '—'}
              </dd>
            </dl>
          </div>
        </section>

        {/* Card 4: Privacy, Redaction & Loopback Security */}
        <section className="card" aria-label="Privacy, redaction and loopback security">
          <div className="card-header">
            <h2 className="card-title">Privacy, Redaction & Loopback Security</h2>
            <span className="pill pill-sm mode-badge-local">127.0.0.1 only</span>
          </div>
          <div className="card-body">
            <ul className="security-list">
              <li>
                Listener bound strictly to <span className="mono">127.0.0.1</span> loopback only;{' '}
                <span className="mono">Host</span>, <span className="mono">Origin</span>, and{' '}
                <span className="mono">Sec-Fetch-Site</span> are validated on every request.
              </li>
              <li>
                Strictly <span className="mono">GET</span>-only HTTP boundary (<span className="mono">405 Read-only</span> on
                mutations), zero CORS headers, <span className="mono">Cache-Control: no-store</span>, and strict CSP.
              </li>
              <li>
                Withheld by design: raw prompts, tool arguments, tool results, output logs, raw session transcripts, full local paths, and credential files.
              </li>
              <li>
                Opt-in <span className="mono">--summaries</span> passes server-side <span className="mono">redact()</span>{' '}
                stripping URLs, filesystem paths, secret assignments, API tokens, JWTs, and email addresses (bounded to 6 lines / 280 chars).
              </li>
            </ul>
          </div>
        </section>
      </div>

      {/* Card 5: Local Task Projects Read-Only Diagnostics (ZERO interactive controls) */}
      <TaskProjectsDiagnosticsCard mode={snapshot.mode} taskProjects={taskProjects} />
    </div>
  );
}
