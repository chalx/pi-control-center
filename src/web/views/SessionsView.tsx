import { useState } from 'react';
import type { HistoryReport, Snapshot } from '../../shared/types.js';
import {
  formatBytes,
  formatDateTime,
  formatInt,
  shortId,
} from '../lib/format.js';
import { RunStateBadge, SummaryBlockView } from '../components/StatusBadge.js';

export interface SessionsViewProps {
  snapshot: Snapshot;
  history: HistoryReport | null;
  projectFilter: string;
  onInspectRunInOverview: (runId: string) => void;
}

type SectionKey = 'sessions' | 'missions' | 'goals' | 'history';

export function SessionsView({
  snapshot,
  history,
  projectFilter,
  onInspectRunInOverview,
}: SessionsViewProps) {
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [activeAnchor, setActiveAnchor] = useState<SectionKey>('sessions');

  const sessions = snapshot.sessions.filter(
    (s) => projectFilter === 'all' || s.project === projectFilter,
  );
  const missions = snapshot.missions.filter(
    (m) => projectFilter === 'all' || m.project === projectFilter,
  );
  const sessionIdSet = new Set(sessions.map((s) => s.id));
  const goals = snapshot.goals.filter(
    (g) => projectFilter === 'all' || sessionIdSet.has(g.sessionId),
  );
  const historyRuns = history?.runs ?? [];

  const jumpTo = (key: SectionKey) => {
    setActiveAnchor(key);
    const el = document.getElementById(`section-${key}`);
    el?.scrollIntoView({ behavior: 'auto', block: 'start' });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-sessions">
      <div className="page-header">
        <div>
          <h1 className="page-title">Sessions, missions, goals & durable history</h1>
          <p className="page-subtitle">
            Contract v2 correlated session metadata, mission counts, goal states, and local JSONL history.
          </p>
        </div>
      </div>

      <div className="anchor-bar" role="navigation" aria-label="Sessions view sections">
        {(
          [
            ['sessions', `Sessions (${sessions.length})`],
            ['missions', `Missions (${missions.length})`],
            ['goals', `Goals (${goals.length})`],
            ['history', `Durable History (${historyRuns.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`btn btn-sm ${activeAnchor === key ? 'btn-active' : ''}`}
            aria-current={activeAnchor === key ? 'location' : undefined}
            onClick={() => jumpTo(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Section A: Parent Sessions */}
      <section id="section-sessions" className="card" aria-label="Parent sessions" data-testid="section-sessions">
        <div className="card-header">
          <h2 className="card-title">Parent Sessions ({sessions.length})</h2>
          <span className={`pill pill-sm ${snapshot.index.sessionScan ? 'mode-badge-local' : ''}`}>
            {snapshot.index.sessionScan
              ? 'Session scan active (--session-scan)'
              : 'Header only (metadata scan off)'}
          </span>
        </div>
        <div className="card-body" style={{ padding: sessions.length > 0 ? 0 : undefined }}>
          {sessions.length === 0 ? (
            <div className="empty-card">
              <h3>No correlated sessions</h3>
              <p>Discovered runs have no accessible parent session UUID.</p>
            </div>
          ) : (
            <>
              <div className="table-wrap desktop-table-only">
                <table className="data-table">
                  <caption className="sr-only">Correlated parent sessions</caption>
                  <thead>
                    <tr>
                      <th scope="col">Session UUID</th>
                      <th scope="col">Project</th>
                      <th scope="col">Header Access</th>
                      <th scope="col">Runs</th>
                      <th scope="col">Activity Window</th>
                      <th scope="col">Scan & Thinking</th>
                      <th scope="col">Model Changes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((session) => {
                      const expanded = expandedSessionId === session.id;
                      const changes = session.modelChanges ?? [];
                      return (
                        <tr key={session.id}>
                          <td>
                            <div className="mono" title={session.id}>
                              {shortId(session.id, 8, 6)}
                            </div>
                            {session.parentSessionId ? (
                              <div className="mono" style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                                parent: {shortId(session.parentSessionId, 8, 4)}
                              </div>
                            ) : null}
                          </td>
                          <td>{session.project ?? '—'}</td>
                          <td>
                            <span
                              className={`pill pill-sm ${
                                session.accessible ? 'mode-badge-local' : 'status-stale'
                              }`}
                            >
                              {session.accessible ? 'Accessible' : 'Unreadable'}
                            </span>
                          </td>
                          <td>
                            <div className="chip-list">
                              <span className="pill pill-sm num">{session.runCount} runs</span>
                              {session.runIds.slice(0, 3).map((rid) => (
                                <button
                                  key={rid}
                                  type="button"
                                  className="link-btn"
                                  onClick={() => onInspectRunInOverview(rid)}
                                >
                                  {shortId(rid, 10, 4)}
                                </button>
                              ))}
                              {session.runIds.length > 3 ? (
                                <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                                  +{session.runIds.length - 3} more
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="num">
                            <div>{formatDateTime(session.firstRunAt)}</div>
                            <div style={{ color: 'var(--text-muted)' }}>→ {formatDateTime(session.lastRunAt)}</div>
                          </td>
                          <td>
                            {session.scan.enabled ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                <div className="chip-list">
                                  <span className="pill pill-sm num">
                                    {formatBytes(session.scan.bytesRead)} / {formatBytes(session.scan.bytesTotal)}
                                  </span>
                                  <span className="pill pill-sm">
                                    {session.scan.complete === null
                                      ? 'Unknown'
                                      : session.scan.complete
                                        ? 'Complete'
                                        : 'Partial'}
                                  </span>
                                  {session.thinkingLevel ? (
                                    <span className="pill pill-sm mono">thinking: {session.thinkingLevel}</span>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  className="link-btn"
                                  style={{ textAlign: 'left' }}
                                  onClick={() =>
                                    setExpandedSessionId((prev) => (prev === session.id ? null : session.id))
                                  }
                                >
                                  {expanded ? 'Hide scan counters' : 'Show scan counters'}
                                </button>
                                {expanded ? (
                                  <div className="summary-box" style={{ marginTop: '4px' }}>
                                    <div>
                                      <strong>Entry counts:</strong>{' '}
                                      {session.entryCounts
                                        ? Object.entries(session.entryCounts)
                                            .map(([k, v]) => `${k}: ${v}`)
                                            .join(', ')
                                        : '—'}
                                    </div>
                                    <div>
                                      <strong>Message roles:</strong>{' '}
                                      {session.messageRoles
                                        ? Object.entries(session.messageRoles)
                                            .map(([k, v]) => `${k}: ${v}`)
                                            .join(', ')
                                        : '—'}
                                    </div>
                                    {session.scan.skippedLines > 0 || session.scan.invalidLines > 0 ? (
                                      <div className="kpi-sub-warn">
                                        {session.scan.skippedLines} skipped · {session.scan.invalidLines} invalid lines
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            ) : (
                              <span style={{ color: 'var(--text-muted)' }}>Metadata scan off</span>
                            )}
                          </td>
                          <td>
                            {session.scan.enabled ? (
                              session.modelChanges === null ? (
                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                              ) : changes.length === 0 ? (
                                <span>0</span>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                  <span className="num">{changes.length} changes</span>
                                  {changes.slice(-3).map((ch, idx) => (
                                    <span key={idx} className="mono" style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-secondary)' }}>
                                      {ch.model}
                                    </span>
                                  ))}
                                </div>
                              )
                            ) : (
                              <span>—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="mobile-cards" style={{ padding: '12px' }}>
                {sessions.map((session) => (
                  <article key={session.id} className="mobile-def-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                      <strong className="mono">{shortId(session.id, 8, 6)}</strong>
                      <span className={`pill pill-sm ${session.accessible ? 'mode-badge-local' : 'status-stale'}`}>
                        {session.accessible ? 'Accessible' : 'Unreadable'}
                      </span>
                    </div>
                    <dl className="dl-grid">
                      <dt>Project</dt>
                      <dd>{session.project ?? '—'}</dd>
                      <dt>Runs</dt>
                      <dd className="num">{session.runCount}</dd>
                      <dt>Scan</dt>
                      <dd>
                        {session.scan.enabled
                          ? `${formatBytes(session.scan.bytesRead)} · thinking: ${session.thinkingLevel ?? '—'}`
                          : 'Metadata scan off'}
                      </dd>
                    </dl>
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      {/* Section B: Missions */}
      <section id="section-missions" className="card" aria-label="Missions" data-testid="section-missions">
        <div className="card-header">
          <h2 className="card-title">Missions ({missions.length})</h2>
          <span className="pill pill-sm">Counts only — payloads never read</span>
        </div>
        <div className="card-body">
          {missions.length === 0 ? (
            <div className="empty-card">
              <h3>No mission records linked to live runs</h3>
              <p>Missions appear when live runs carry a valid mission.json pointer inside the configured missions root.</p>
            </div>
          ) : (
            <div className="card-grid-auto">
              {missions.map((mission) => (
                <article key={mission.id} className="detail-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <strong className="mono">{mission.id}</strong>
                    <div className="chip-list">
                      <span className="pill pill-sm pill-accent">{mission.status}</span>
                      {mission.project ? <span className="pill pill-sm">{mission.project}</span> : null}
                    </div>
                  </div>
                  <dl className="dl-grid">
                    <dt>Runs (Live / Total)</dt>
                    <dd className="num">
                      {mission.liveRunIds.length} live / {mission.runCount} total
                    </dd>
                    <dt>Usage Tokens</dt>
                    <dd className="num">{formatInt(mission.usageTokens)}</dd>
                    <dt>Workflow Children</dt>
                    <dd className="num">{mission.workflowChildCount ?? '—'}</dd>
                    <dt>Decisions / Receipts / Artifacts</dt>
                    <dd className="num">
                      {mission.decisionCount ?? '—'} / {mission.receiptCount ?? '—'} / {mission.artifactCount ?? '—'}
                    </dd>
                  </dl>
                  <div style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                    Decision, receipt, and artifact payloads are never read; counts only.
                  </div>
                  <SummaryBlockView summary={mission.summary} />
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section C: Goals */}
      <section id="section-goals" className="card" aria-label="Goals" data-testid="section-goals">
        <div className="card-header">
          <h2 className="card-title">Goals ({goals.length})</h2>
          <span className="pill pill-sm">goal-state custom entries</span>
        </div>
        <div className="card-body">
          {!snapshot.index.sessionScan && goals.length === 0 ? (
            <div className="notice-banner notice-banner-info">
              <span>
                Goal tracking requires <span className="mono">--session-scan</span>. Parent session entries are not scanned by default.
              </span>
            </div>
          ) : goals.length === 0 ? (
            <div className="empty-card">
              <h3>No goal-state entries observed</h3>
              <p>No goal-state custom entries were found in accessible parent sessions.</p>
            </div>
          ) : (
            <div className="card-grid-auto">
              {goals.map((goal) => {
                const hasBudget = goal.budget !== null && goal.budget > 0;
                const pct =
                  hasBudget && goal.tokensUsed !== null
                    ? Math.min(100, Math.round((goal.tokensUsed / goal.budget!) * 100))
                    : 0;
                return (
                  <article key={`${goal.sessionId}:${goal.goalId}`} className="detail-section">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <strong className="mono">{goal.goalId}</strong>
                      <div className="chip-list">
                        {goal.status ? <span className="pill pill-sm pill-accent">{goal.status}</span> : null}
                        {goal.phase ? <span className="pill pill-sm mono">{goal.phase}</span> : null}
                      </div>
                    </div>
                    <dl className="dl-grid">
                      <dt>Slug</dt>
                      <dd className="mono">{goal.slug ?? '—'}</dd>
                      <dt>Session</dt>
                      <dd className="mono">{shortId(goal.sessionId, 8, 6)}</dd>
                      <dt>Tokens & Budget</dt>
                      <dd className="num">
                        {hasBudget ? (
                          <div style={{ width: '100%' }}>
                            <div>
                              {formatInt(goal.tokensUsed)} / {formatInt(goal.budget)} tokens ({pct}%)
                            </div>
                            <div className="meter-track" style={{ marginTop: '4px' }}>
                              <div className="meter-fill-quota" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        ) : (
                          <span>{formatInt(goal.tokensUsed)} tokens · Budget not recorded</span>
                        )}
                      </dd>
                      <dt>Criteria</dt>
                      <dd className="num">{goal.criterionCount ?? '—'}</dd>
                      <dt>Started</dt>
                      <dd className="num">{formatDateTime(goal.timeStartedAt)}</dd>
                    </dl>
                    <SummaryBlockView summary={goal.summary} />
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Section D: Durable History */}
      <section id="section-history" className="card" aria-label="Durable history" data-testid="section-history">
        <div className="card-header">
          <h2 className="card-title">Durable History ({historyRuns.length})</h2>
          <div className="chip-list">
            {snapshot.mode === 'demo' ? (
              <span className="pill pill-sm mode-badge-demo">Disabled in demo</span>
            ) : history?.enabled ? (
              <>
                <span className="pill pill-sm mode-badge-local">Enabled</span>
                {history.retention ? (
                  <span className="pill pill-sm num">
                    {history.retention.days}d · max {formatInt(history.retention.maxRecords)} records
                  </span>
                ) : null}
                <span className="pill pill-sm num">
                  {formatInt(history.recordCount)} samples · {history.runCount} runs · {history.missingRunCount} missing artifacts
                </span>
              </>
            ) : (
              <span className="pill pill-sm">Disabled</span>
            )}
          </div>
        </div>
        <div className="card-body" style={{ padding: history?.enabled && historyRuns.length > 0 ? 0 : undefined }}>
          {snapshot.mode === 'demo' ? (
            <div className="notice-banner notice-banner-info" data-testid="history-demo-disabled">
              <span>
                History disabled in demo mode — demo mode never reads or writes local history files.
              </span>
            </div>
          ) : !history || !history.enabled ? (
            <div className="notice-banner notice-banner-info">
              <span>
                Durable history is not enabled on this server instance
                {history?.error ? ` (${history.error})` : ''}.
              </span>
            </div>
          ) : historyRuns.length === 0 ? (
            <div className="empty-card">
              <h3>No history samples recorded yet</h3>
              <p>Normalized metadata transitions are appended to local history.jsonl as runs appear and change state.</p>
            </div>
          ) : (
            <>
              <div className="table-wrap desktop-table-only">
                <table className="data-table">
                  <caption className="sr-only">Durable run history and state transitions</caption>
                  <thead>
                    <tr>
                      <th scope="col">Run ID</th>
                      <th scope="col">Last State</th>
                      <th scope="col">Artifact</th>
                      <th scope="col" className="col-num">
                        Samples
                      </th>
                      <th scope="col">First → Last Seen</th>
                      <th scope="col">State Transitions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyRuns.map((entry) => {
                      const shown = entry.transitions.slice(-4);
                      const hiddenCount = entry.transitions.length - shown.length;
                      return (
                        <tr key={entry.id}>
                          <td className="mono">{entry.id}</td>
                          <td>
                            <RunStateBadge state={entry.lastState} compact />
                          </td>
                          <td>
                            {entry.artifact === 'present' ? (
                              <span className="pill pill-sm mode-badge-local">Present</span>
                            ) : (
                              <span className="pill pill-sm status-stale" data-testid="missing-artifact-badge">
                                Missing artifact
                              </span>
                            )}
                          </td>
                          <td className="col-num">{entry.sampleCount}</td>
                          <td className="num">
                            <div>{formatDateTime(entry.firstSeenAt)}</div>
                            <div style={{ color: 'var(--text-muted)' }}>→ {formatDateTime(entry.lastSeenAt)}</div>
                          </td>
                          <td>
                            <div className="transition-chain">
                              {hiddenCount > 0 ? (
                                <span className="pill pill-sm num">+{hiddenCount} earlier</span>
                              ) : null}
                              {shown.map((t, idx) => (
                                <span key={`${t.at}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                  {idx > 0 ? <span className="transition-arrow">→</span> : null}
                                  <span title={t.at}>
                                    <RunStateBadge state={t.state} compact />
                                  </span>
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="mobile-cards" style={{ padding: '12px' }}>
                {historyRuns.map((entry) => (
                  <article key={entry.id} className="mobile-def-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <strong className="mono">{entry.id}</strong>
                      {entry.artifact === 'present' ? (
                        <span className="pill pill-sm mode-badge-local">Present</span>
                      ) : (
                        <span className="pill pill-sm status-stale">Missing artifact</span>
                      )}
                    </div>
                    <div className="transition-chain">
                      {entry.transitions.slice(-4).map((t, idx) => (
                        <span key={`${t.at}-${idx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          {idx > 0 ? <span className="transition-arrow">→</span> : null}
                          <RunStateBadge state={t.state} compact />
                        </span>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
              <div style={{ padding: '10px 16px', fontSize: 'var(--text-2xs)', color: 'var(--text-muted)', borderTop: '1px solid var(--border-subtle)' }}>
                History stores normalized metadata changes only; events, paths, and text summaries are never persisted.
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
