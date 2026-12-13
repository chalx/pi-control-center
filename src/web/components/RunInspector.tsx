import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import type { RunV2 } from '../../shared/types.js';
import {
  formatCost,
  formatDateTime,
  formatDuration,
  formatEventClock,
  formatInt,
  shortId,
} from '../lib/format.js';
import { RunStateBadge, StaleBadge, SummaryBlockView } from './StatusBadge.js';

export type InspectorTab = 'activity' | 'details';

export interface RunInspectorProps {
  run: RunV2 | null;
  runsById: Map<string, RunV2>;
  onJumpToRun: (runId: string) => void;
  eventSearchRef: RefObject<HTMLInputElement | null>;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
}

function EventActivityTab({
  run,
  eventSearchRef,
}: {
  run: RunV2;
  eventSearchRef: RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState('');
  const [activeType, setActiveType] = useState<string>('all');
  const [toolFilter, setToolFilter] = useState<string>('all');
  const [newestFirst, setNewestFirst] = useState(false);

  // Reset per-run filters when switching run so chips match new run's types/tools.
  useEffect(() => {
    setActiveType('all');
    setToolFilter('all');
  }, [run.id]);

  const distinctTools = useMemo(() => {
    const set = new Set<string>();
    for (const ev of run.events) {
      if (ev.tool) set.add(ev.tool);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [run.events]);

  const countEntries = useMemo(() => {
    return Object.entries(run.eventCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [run.eventCounts]);

  const filteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = run.events.filter((ev) => {
      if (activeType !== 'all' && ev.type !== activeType) return false;
      if (toolFilter !== 'all' && ev.tool !== toolFilter) return false;
      if (!q) return true;
      const clock = formatEventClock(ev.at).toLowerCase();
      return (
        ev.type.toLowerCase().includes(q) ||
        (ev.tool ?? '').toLowerCase().includes(q) ||
        (ev.state ?? '').toLowerCase().includes(q) ||
        clock.includes(q)
      );
    });
    return newestFirst ? [...list].reverse() : list;
  }, [activeType, newestFirst, query, run.events, toolFilter]);

  const hasFilters = Boolean(query.trim()) || activeType !== 'all' || toolFilter !== 'all';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }} data-testid="inspector-activity">
      <div className="notice-banner notice-banner-info notice-banner-compact" data-testid="metadata-only-banner">
        <span>
          <strong>Metadata only</strong> — timestamps, event types, tool names, and states. Prompts, tool arguments, outputs, and raw transcripts are withheld.
        </span>
      </div>

      <div className="event-controls">
        <div className="event-search-row">
          <div className="event-search-wrap">
            <label htmlFor="event-search-input" className="sr-only">
              Search lifecycle events
            </label>
            <input
              ref={eventSearchRef}
              id="event-search-input"
              type="search"
              className="control-input"
              placeholder="Search type, tool, state… (/)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery('');
                }
              }}
            />
            {query ? (
              <button
                type="button"
                className="event-search-clear"
                aria-label="Clear event search"
                onClick={() => setQuery('')}
              >
                ×
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className={`btn btn-sm ${newestFirst ? 'btn-active' : ''}`}
            aria-pressed={newestFirst}
            onClick={() => setNewestFirst((v) => !v)}
          >
            {newestFirst ? 'Newest first' : 'Chronological'}
          </button>
        </div>

        <div className="event-filter-row">
          {distinctTools.length > 0 ? (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
              <span>Tool:</span>
              <select
                aria-label="Filter by tool"
                className="control-select"
                style={{ height: '26px', fontSize: 'var(--text-2xs)' }}
                value={toolFilter}
                onChange={(e) => setToolFilter(e.target.value)}
              >
                <option value="all">All tools ({distinctTools.length})</option>
                {distinctTools.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="event-meta-status" role="status" aria-live="polite" data-testid="event-match-count">
            Showing {filteredEvents.length} of {run.events.length} buffered events
            {run.eventsIndexed > run.events.length ? ` · ${formatInt(run.eventsIndexed)} indexed total` : ''}
          </div>
        </div>

        {countEntries.length > 0 ? (
          <div className="chip-list" role="group" aria-label="Filter events by type">
            <button
              type="button"
              className="chip"
              aria-pressed={activeType === 'all'}
              onClick={() => setActiveType('all')}
            >
              All types
            </button>
            {countEntries.map(([type, count]) => (
              <button
                key={type}
                type="button"
                className="chip mono"
                aria-pressed={activeType === type}
                onClick={() => setActiveType((prev) => (prev === type ? 'all' : type))}
              >
                <span>{type}</span>
                <span className="num">{count}</span>
              </button>
            ))}
          </div>
        ) : null}

        {run.eventsTruncated || run.invalidEvents > 0 || run.oversizeEvents > 0 ? (
          <div className="chip-list">
            {run.eventsTruncated ? (
              <span className="pill pill-sm status-stale" data-testid="events-truncated-badge">
                Truncated tail (last 64 KiB indexed)
              </span>
            ) : null}
            {run.invalidEvents > 0 || run.oversizeEvents > 0 ? (
              <span className="pill pill-sm">
                {run.invalidEvents} invalid · {run.oversizeEvents} oversize skipped
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {run.events.length === 0 ? (
        <div className="empty-card">
          <p>No readable lifecycle events recorded.</p>
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="empty-card">
          <p>No events match the active search or filters.</p>
          {hasFilters ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuery('');
                setActiveType('all');
                setToolFilter('all');
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      ) : (
        <div className="event-well" role="log" aria-label="Lifecycle event stream" data-testid="event-stream">
          {filteredEvents.map((ev, idx) => {
            const isErrorType = /failed|stopped|timed_out|error/i.test(ev.type);
            const isSubagent = ev.type.startsWith('subagent.');
            return (
              <div key={`${ev.type}-${ev.at ?? 'na'}-${idx}`} className="event-row" data-testid="event-row">
                <time className="event-time" dateTime={ev.at ?? undefined} title={ev.at ?? 'No timestamp'}>
                  {formatEventClock(ev.at)}
                </time>
                <span
                  className={`event-type ${
                    isErrorType ? 'event-type-error' : isSubagent ? 'event-type-subagent' : ''
                  }`}
                >
                  {ev.type}
                </span>
                {ev.tool ? <span className="event-tool-badge">{ev.tool}</span> : null}
                {ev.state ? <RunStateBadge state={ev.state} compact /> : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RunDetailsTab({
  run,
  runsById,
  onJumpToRun,
}: {
  run: RunV2;
  runsById: Map<string, RunV2>;
  onJumpToRun: (runId: string) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="inspector-details">
      <section className="detail-section" aria-label="Identity and correlation">
        <h3 className="detail-section-title">Identity & Correlation</h3>
        <dl className="dl-grid">
          <dt>Run ID</dt>
          <dd className="mono">{run.id}</dd>

          <dt>Project</dt>
          <dd>{run.project}</dd>

          <dt>Session UUID</dt>
          <dd>
            <span className="mono" title={run.sessionId ?? undefined}>
              {run.sessionId ? shortId(run.sessionId, 8, 6) : '—'}
            </span>
            {run.reasons.session ? (
              <span className="pill pill-sm mono">{run.reasons.session}</span>
            ) : null}
          </dd>

          <dt>Child Session</dt>
          <dd>
            <span className="mono" title={run.childSessionParentId ?? undefined}>
              {run.childSessionParentId ? shortId(run.childSessionParentId, 8, 6) : '—'}
            </span>
            {run.reasons.childSession ? (
              <span className="pill pill-sm mono">{run.reasons.childSession}</span>
            ) : null}
          </dd>

          <dt>Parent Run</dt>
          <dd>
            {run.parentRunId ? (
              run.parentPresent && runsById.has(run.parentRunId) ? (
                <>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => onJumpToRun(run.parentRunId!)}
                  >
                    {run.parentRunId}
                  </button>
                  <span className="pill pill-sm mode-badge-local">Live</span>
                </>
              ) : (
                <>
                  <span className="mono">{run.parentRunId}</span>
                  <span className="pill pill-sm status-stale">Not in live set</span>
                  {run.reasons.parent ? (
                    <span className="pill pill-sm mono">{run.reasons.parent}</span>
                  ) : null}
                </>
              )
            ) : (
              <>
                <span>—</span>
                {run.reasons.parent ? (
                  <span className="pill pill-sm mono">{run.reasons.parent}</span>
                ) : null}
              </>
            )}
          </dd>

          <dt>Workflow Key</dt>
          <dd className="mono">{run.workflowKey ?? '—'}</dd>

          <dt>Mission</dt>
          <dd>
            <span className="mono">{run.missionId ?? '—'}</span>
            {run.reasons.mission ? (
              <span className="pill pill-sm mono">{run.reasons.mission}</span>
            ) : null}
          </dd>

          <dt>Children ({run.children.length})</dt>
          <dd>
            {run.children.length === 0 ? (
              <span>—</span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', width: '100%' }}>
                {run.children.map((child) => (
                  <div key={child.runId} style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    {child.present && runsById.has(child.runId) ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => onJumpToRun(child.runId)}
                      >
                        {child.runId}
                      </button>
                    ) : (
                      <span className="mono">{child.runId}</span>
                    )}
                    <span>({child.agent})</span>
                    {child.state ? <RunStateBadge state={child.state} compact /> : null}
                    {!child.present ? (
                      <span className="pill pill-sm status-unknown">Not in live set</span>
                    ) : null}
                  </div>
                ))}
                <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                  Explicit workflowChildren IDs only — not inferred DAG edges.
                </span>
              </div>
            )}
          </dd>
        </dl>
      </section>

      <section className="detail-section" aria-label="Execution and model">
        <h3 className="detail-section-title">Execution & Model</h3>
        <dl className="dl-grid">
          <dt>Agent</dt>
          <dd>{run.agent}</dd>
          <dt>Model</dt>
          <dd className="mono">{run.model ?? '—'}</dd>
          <dt>Thinking</dt>
          <dd className="mono">{run.thinking ?? '—'}</dd>
          <dt>State</dt>
          <dd>
            <RunStateBadge state={run.state} compact />
            {run.stale ? <StaleBadge compact /> : null}
          </dd>
          <dt>Steps / Turns / Tools</dt>
          <dd className="num">
            {run.stepCount} steps · {run.turnCount ?? '—'} turns · {run.toolCount ?? '—'} tools
          </dd>
          <dt>Duration</dt>
          <dd className="num">{formatDuration(run.durationMs)}</dd>
          <dt>Started</dt>
          <dd className="num">{formatDateTime(run.startedAt)}</dd>
          <dt>Updated</dt>
          <dd className="num">{formatDateTime(run.updatedAt)}</dd>
          <dt>Ended</dt>
          <dd className="num">{formatDateTime(run.endedAt)}</dd>
          <dt>Exit Code</dt>
          <dd className="num">{run.exitCode ?? '—'}</dd>
          <dt>Timed Out</dt>
          <dd>{run.timedOut === null ? '—' : run.timedOut ? 'Yes' : 'No'}</dd>
        </dl>
      </section>

      <section className="detail-section" aria-label="Tokens and reported cost">
        <h3 className="detail-section-title">Tokens & Reported Cost</h3>
        <dl className="dl-grid">
          <dt>Total Tokens</dt>
          <dd className="num">{formatInt(run.tokens)}</dd>
          <dt>Input Tokens</dt>
          <dd className="num">{formatInt(run.tokenBreakdown?.input)}</dd>
          <dt>Output Tokens</dt>
          <dd className="num">{formatInt(run.tokenBreakdown?.output)}</dd>
          <dt>Context Window</dt>
          <dd className="num">{formatInt(run.tokenBreakdown?.window)}</dd>
          <dt>Window Peak</dt>
          <dd className="num">{formatInt(run.tokenBreakdown?.windowPeak)}</dd>
          <dt>Reported Cost</dt>
          <dd className="num">
            <span>{formatCost(run.cost?.costUsd)}</span>
            <span style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
              Provider-reported; not billing
            </span>
          </dd>
        </dl>
      </section>

      <section className="detail-section" aria-label="Acceptance and terminal proof">
        <h3 className="detail-section-title">Acceptance & Terminal Proof</h3>
        <dl className="dl-grid">
          <dt>Process Terminal</dt>
          <dd>
            {run.processTerminal ? (
              <>
                <span className="pill pill-sm mono">{run.processTerminal.state ?? 'unknown'}</span>
                <span className="num">exit: {run.processTerminal.exitCode ?? '—'}</span>
                {run.processTerminal.observedAt ? (
                  <span className="num">{formatDateTime(run.processTerminal.observedAt)}</span>
                ) : null}
              </>
            ) : (
              <span>Not recorded</span>
            )}
          </dd>

          <dt>Acceptance</dt>
          <dd>
            {run.acceptance ? (
              <>
                <span className="pill pill-sm mono">{run.acceptance.status ?? 'unknown'}</span>
                {run.acceptance.evidenceStatus ? (
                  <span className="pill pill-sm mono">evidence: {run.acceptance.evidenceStatus}</span>
                ) : null}
                <span className="num">
                  criteria: {run.acceptance.criteriaCount ?? '—'} · checks:{' '}
                  {run.acceptance.runtimeCheckCount ?? '—'} · verify:{' '}
                  {run.acceptance.verifyRunCount ?? '—'}
                </span>
              </>
            ) : (
              <span>Not recorded</span>
            )}
          </dd>
        </dl>
      </section>

      <section className="detail-section" aria-label="Opt-in redacted summary">
        <h3 className="detail-section-title">Opt-In Redacted Summary</h3>
        <SummaryBlockView summary={run.summary} />
      </section>
    </div>
  );
}

export function RunInspector({
  run,
  runsById,
  onJumpToRun,
  eventSearchRef,
  isDrawer = false,
  onCloseDrawer,
}: RunInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('activity');
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const tabActivityRef = useRef<HTMLButtonElement | null>(null);
  const tabDetailsRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (isDrawer) {
      closeBtnRef.current?.focus();
    }
  }, [isDrawer]);

  const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const next: InspectorTab =
        e.key === 'Home'
          ? 'activity'
          : e.key === 'End'
            ? 'details'
            : tab === 'activity'
              ? 'details'
              : 'activity';
      setTab(next);
      if (next === 'activity') tabActivityRef.current?.focus();
      else tabDetailsRef.current?.focus();
    }
  };

  const handleDrawerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isDrawer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onCloseDrawer?.();
      return;
    }
    if (e.key === 'Tab' && drawerPanelRef.current) {
      const focusables = drawerPanelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]',
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const innerContent = !run ? (
    <div className="empty-card" style={{ height: '100%' }}>
      <h3>No run selected</h3>
      <p>Select a run from the list or execution graph to inspect its lifecycle events and Contract v2 metadata.</p>
    </div>
  ) : (
    <div className="inspector-root" data-testid="run-inspector">
      <div className="inspector-header">
        <div className="inspector-header-row">
          <div style={{ minWidth: 0 }}>
            <h2 className="inspector-title" id="inspector-title">
              {run.agent}
            </h2>
            <div className="inspector-sub">
              {run.model ?? 'Unreported model'} · thinking: {run.thinking ?? '—'}
            </div>
          </div>
          {isDrawer && onCloseDrawer ? (
            <button
              ref={closeBtnRef}
              type="button"
              className="btn btn-sm"
              aria-label="Close run inspector"
              onClick={onCloseDrawer}
            >
              Close
            </button>
          ) : null}
        </div>
        <div className="inspector-badges">
          <RunStateBadge state={run.state} compact />
          {run.stale ? <StaleBadge compact /> : null}
          <span className="pill pill-sm">{run.project}</span>
        </div>
      </div>

      <div
        className="sub-tablist"
        role="tablist"
        aria-label="Run inspector sections"
        onKeyDown={handleTabKeyDown}
      >
        <button
          ref={tabActivityRef}
          id="inspector-tab-activity"
          type="button"
          role="tab"
          aria-selected={tab === 'activity'}
          aria-controls="inspector-panel-activity"
          tabIndex={tab === 'activity' ? 0 : -1}
          className="sub-tab"
          onClick={() => setTab('activity')}
        >
          <span>Activity</span>
          <span className="nav-badge">{run.events.length}</span>
        </button>
        <button
          ref={tabDetailsRef}
          id="inspector-tab-details"
          type="button"
          role="tab"
          aria-selected={tab === 'details'}
          aria-controls="inspector-panel-details"
          tabIndex={tab === 'details' ? 0 : -1}
          className="sub-tab"
          onClick={() => setTab('details')}
        >
          <span>Details</span>
        </button>
      </div>

      <div
        className="inspector-body"
        id={tab === 'activity' ? 'inspector-panel-activity' : 'inspector-panel-details'}
        role="tabpanel"
        aria-labelledby={tab === 'activity' ? 'inspector-tab-activity' : 'inspector-tab-details'}
      >
        {tab === 'activity' ? (
          <EventActivityTab run={run} eventSearchRef={eventSearchRef} />
        ) : (
          <RunDetailsTab run={run} runsById={runsById} onJumpToRun={onJumpToRun} />
        )}
      </div>
    </div>
  );

  if (isDrawer) {
    return (
      <div
        className="drawer-scrim"
        role="presentation"
        onClick={(e) => {
          if (e.target === e.currentTarget) onCloseDrawer?.();
        }}
      >
        <div
          ref={drawerPanelRef}
          className="drawer-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspector-title"
          data-testid="inspector-drawer"
          onKeyDown={handleDrawerKeyDown}
        >
          {innerContent}
        </div>
      </div>
    );
  }

  return <aside className="pane pane-inspector pane-inspector-desktop">{innerContent}</aside>;
}
