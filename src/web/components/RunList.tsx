import {
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import type { RunV2 } from '../../shared/types.js';
import {
  agentInitials,
  formatCompactNumber,
  formatDuration,
  type StateFilter,
} from '../lib/format.js';
import { RunStateBadge, StaleBadge } from './StatusBadge.js';

export interface RunListProps {
  runs: RunV2[];
  totalUnfilteredRuns: number;
  staleCount: number;
  selectedRunId: string | null;
  searchQuery: string;
  stateFilter: StateFilter;
  staleOnly: boolean;
  onSearchChange: (q: string) => void;
  onStateFilterChange: (state: StateFilter) => void;
  onStaleOnlyToggle: () => void;
  onResetFilters: () => void;
  onSelectRun: (runId: string) => void;
  onInspectRunDrawer: (runId: string, opener: HTMLElement | null) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
}

const STATE_OPTIONS: ReadonlyArray<{ id: StateFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'running', label: 'Running' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
  { id: 'other', label: 'Other' },
];

export function RunList({
  runs,
  totalUnfilteredRuns,
  staleCount,
  selectedRunId,
  searchQuery,
  stateFilter,
  staleOnly,
  onSearchChange,
  onStateFilterChange,
  onStaleOnlyToggle,
  onResetFilters,
  onSelectRun,
  onInspectRunDrawer,
  searchInputRef,
}: RunListProps) {
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const handleListKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (runs.length === 0) return;
    const currentIndex = runs.findIndex((r) => r.id === selectedRunId);
    let nextIndex = -1;
    if (e.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : Math.min(runs.length - 1, currentIndex + 1);
    } else if (e.key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = runs.length - 1;
    }
    if (nextIndex >= 0) {
      e.preventDefault();
      const targetRun = runs[nextIndex];
      onSelectRun(targetRun.id);
      const el = rowRefs.current.get(targetRun.id);
      el?.focus();
      el?.scrollIntoView({ block: 'nearest' });
    }
  };

  let listBody = (
    <div
      className="runlist-items"
      role="listbox"
      aria-label="Discovered runs"
      data-testid="run-list"
      onKeyDown={handleListKeyDown}
    >
      {runs.map((run) => {
        const selected = run.id === selectedRunId;
        return (
          <div
            key={run.id}
            ref={(node) => {
              if (node) rowRefs.current.set(run.id, node);
              else rowRefs.current.delete(run.id);
            }}
            role="option"
            tabIndex={selected ? 0 : -1}
            aria-selected={selected}
            data-testid={`run-row-${run.id}`}
            className="run-row"
            onClick={(e) => {
              if (selected) {
                onInspectRunDrawer(run.id, e.currentTarget);
              } else {
                onSelectRun(run.id);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectRun(run.id);
                onInspectRunDrawer(run.id, e.currentTarget);
              }
            }}
          >
            <div className="run-row-top">
              <span className="run-avatar" aria-hidden="true">
                {agentInitials(run.agent)}
              </span>
              <div className="run-row-ident">
                <div className="run-row-agent">
                  <span>{run.agent}</span>
                  {run.graph === null ? null : (
                    <span
                      title="Has recorded workflowGraph"
                      style={{ color: 'var(--accent)', display: 'inline-flex' }}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                        <circle cx="2.5" cy="3" r="1.5" />
                        <circle cx="9.5" cy="3" r="1.5" />
                        <circle cx="6" cy="9.5" r="1.5" />
                        <path d="M3.7 4 5.3 8.1M8.3 4 6.7 8.1" />
                      </svg>
                    </span>
                  )}
                </div>
                <div className="run-row-model" title={run.model ?? 'Unreported model'}>
                  {run.model ?? '—'}
                </div>
              </div>
            </div>

            <div className="run-row-bottom">
              <div className="run-row-pills">
                <RunStateBadge state={run.state} compact />
                {run.stale ? <StaleBadge compact /> : null}
              </div>
              <span className="run-row-stats">
                {formatDuration(run.durationMs)} · {formatCompactNumber(run.tokens)} tok
              </span>
            </div>

            <div className="run-row-mobile-inspect">
              <button
                type="button"
                className="btn btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRun(run.id);
                  onInspectRunDrawer(run.id, e.currentTarget);
                }}
              >
                Inspect run
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );

  if (totalUnfilteredRuns === 0) {
    listBody = (
      <div className="empty-card" data-testid="empty-no-runs">
        <h3>No runs found</h3>
        <p>
          Start an async Pi subagent, pass <span className="mono">--root</span>, or launch with{' '}
          <span className="mono">--demo</span> for synthetic fixtures.
        </p>
      </div>
    );
  } else if (runs.length === 0) {
    listBody = (
      <div className="empty-card" data-testid="empty-filter-miss">
        <h3>No runs match current filters</h3>
        <p>Try clearing the search text, project filter, or state chips.</p>
        <button type="button" className="btn btn-sm" onClick={onResetFilters}>
          Reset filters
        </button>
      </div>
    );
  }

  return (
    <section className="pane pane-list" aria-label="Discovered runs">
      <div className="runlist-controls">
        <div className="event-search-wrap">
          <label htmlFor="run-search-input" className="sr-only">
            Filter runs by agent, model, or ID
          </label>
          <input
            ref={searchInputRef}
            id="run-search-input"
            type="search"
            className="control-input"
            placeholder="Filter agent, model, run ID…"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault();
                onSearchChange('');
              }
            }}
          />
        </div>

        <fieldset
          className="runlist-chips"
          style={{ border: 0, margin: 0, padding: 0 }}
        >
          <legend className="sr-only">Filter runs by state</legend>
          {STATE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="chip"
              aria-pressed={stateFilter === opt.id}
              onClick={() => onStateFilterChange(opt.id)}
            >
              {opt.label}
            </button>
          ))}
          {staleCount > 0 ? (
            <button
              type="button"
              className="chip chip-stale"
              aria-pressed={staleOnly}
              onClick={onStaleOnlyToggle}
            >
              Stale ({staleCount})
            </button>
          ) : null}
        </fieldset>

        <div className="runlist-meta" role="status" aria-live="polite">
          <span className="num">
            {runs.length} of {totalUnfilteredRuns} runs
          </span>
          {searchQuery || stateFilter !== 'all' || staleOnly ? (
            <button type="button" className="link-btn" onClick={onResetFilters}>
              Reset
            </button>
          ) : null}
        </div>
      </div>

      {listBody}
    </section>
  );
}
