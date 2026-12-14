import { useMemo, type RefObject } from 'react';
import type { RunV2, Snapshot } from '../../shared/types.js';
import { formatCompactNumber, type StateFilter } from '../lib/format.js';
import { ExecutionDag } from '../graph/ExecutionDag.js';
import { RunList } from '../components/RunList.js';
import {
  RunInspector,
  type EfficiencyInspectorContext,
  type InspectorTab,
} from '../components/RunInspector.js';

export interface OverviewViewProps {
  snapshot: Snapshot;
  projectRuns: RunV2[];
  filteredRuns: RunV2[];
  runsById: Map<string, RunV2>;
  selectedRun: RunV2 | null;
  searchQuery: string;
  stateFilter: StateFilter;
  staleOnly: boolean;
  onSearchChange: (q: string) => void;
  onStateFilterChange: (state: StateFilter) => void;
  onStaleOnlyToggle: () => void;
  onResetFilters: () => void;
  onSelectRun: (runId: string) => void;
  onExpandDependencies: (runId: string | null) => void;
  inspectorDrawerOpen: boolean;
  onOpenInspectorDrawer: (runId: string, opener: HTMLElement | null) => void;
  onCloseInspectorDrawer: () => void;
  runSearchRef: RefObject<HTMLInputElement | null>;
  eventSearchRef: RefObject<HTMLInputElement | null>;
  /** Inspector sub-tab to open on mount (`null` keeps the default `Activity` tab). */
  inspectorTab: InspectorTab | null;
}

export function OverviewView({
  snapshot,
  projectRuns,
  filteredRuns,
  runsById,
  selectedRun,
  searchQuery,
  stateFilter,
  staleOnly,
  onSearchChange,
  onStateFilterChange,
  onStaleOnlyToggle,
  onResetFilters,
  onSelectRun,
  onExpandDependencies,
  inspectorDrawerOpen,
  onOpenInspectorDrawer,
  onCloseInspectorDrawer,
  runSearchRef,
  eventSearchRef,
  inspectorTab,
}: OverviewViewProps) {
  const selectedRunId = selectedRun?.id ?? null;
  const efficiencyContext = useMemo<EfficiencyInspectorContext>(() => {
    const eff = snapshot.efficiency;
    return {
      available: Boolean(eff),
      mode: snapshot.mode,
      record: eff && selectedRunId ? (eff.runs.find((r) => r.runId === selectedRunId) ?? null) : null,
      recommendations: eff && selectedRunId ? eff.recommendations.filter((r) => r.runId === selectedRunId) : [],
      capabilities: eff?.capabilities.items ?? [],
      budgetsMode: eff?.budgets.mode ?? null,
      contextWarnTokens: eff?.budgets.defaults.contextWarnTokens ?? null,
      contextHighTokens: eff?.budgets.defaults.contextHighTokens ?? null,
    };
  }, [selectedRunId, snapshot.efficiency, snapshot.mode]);

  const stats = useMemo(() => {
    let running = 0;
    let completed = 0;
    let failed = 0;
    let stopped = 0;
    let staleCount = 0;
    let tokenSum = 0;
    let hasTokens = false;

    for (const run of projectRuns) {
      if (run.state === 'running') running++;
      else if (run.state === 'completed') completed++;
      else if (run.state === 'failed') failed++;
      else if (run.state === 'stopped') stopped++;
      if (run.stale) staleCount++;
      if (run.tokens !== null) {
        tokenSum += run.tokens;
        hasTokens = true;
      }
    }
    return { running, completed, failed, stopped, staleCount, tokenSum, hasTokens };
  }, [projectRuns]);

  // Honesty rule: render ONLY selectedRun.graph. If null and another run in the filtered set
  // has a recorded workflowGraph, offer an explicit jump button instead of substituting silently.
  const alternateGraphRun = useMemo(() => {
    if (!selectedRun || selectedRun.graph !== null) return null;
    return (
      filteredRuns.find((r) => r.id !== selectedRun.id && r.graph !== null) ??
      projectRuns.find((r) => r.id !== selectedRun.id && r.graph !== null) ??
      null
    );
  }, [filteredRuns, projectRuns, selectedRun]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-overview">
      <div className="page-header">
        <div>
          <h1 className="page-title">Agent overview</h1>
          <p className="page-subtitle">
            {snapshot.mode === 'demo'
              ? `Synthetic demo fixture (${filteredRuns.length} runs) · no connection to real Pi processes`
              : `${filteredRuns.length} discovered runs · read-only local artifact metadata`}
          </p>
        </div>
        {selectedRun ? (
          <button
            type="button"
            className="btn run-row-mobile-inspect"
            onClick={(e) => onOpenInspectorDrawer(selectedRun.id, e.currentTarget)}
          >
            Inspect selected run
          </button>
        ) : null}
      </div>

      <section className="kpi-grid" aria-label="Key telemetry metrics">
        <article className="kpi-card">
          <span className="kpi-label">Running</span>
          <span className="kpi-value">{stats.running}</span>
          <span className={`kpi-sub ${stats.staleCount > 0 ? 'kpi-sub-warn' : ''}`}>
            {stats.staleCount > 0
              ? `${stats.staleCount} stale artifact (>2m)`
              : 'Reported by Pi artifacts'}
          </span>
        </article>

        <article className="kpi-card">
          <span className="kpi-label">Completed</span>
          <span className="kpi-value">{stats.completed}</span>
          <span className="kpi-sub">
            {stats.failed} failed · {stats.stopped} stopped
          </span>
        </article>

        <article className="kpi-card">
          <span className="kpi-label">Reported Tokens</span>
          <span className="kpi-value">
            {stats.hasTokens ? formatCompactNumber(stats.tokenSum) : '—'}
          </span>
          <span className="kpi-sub">Sum of available totals · may overlap</span>
        </article>

        <article className="kpi-card">
          <span className="kpi-label">Sessions & Quota</span>
          <span className="kpi-value kpi-value-compact">
            {snapshot.sessions.length}{' '}
            {snapshot.sessions.length === 1 ? 'session' : 'sessions'} ·{' '}
            {snapshot.missions.length}{' '}
            {snapshot.missions.length === 1 ? 'mission' : 'missions'}
          </span>
          <span className="kpi-sub">
            {snapshot.quota
              ? `Demo quota: ${snapshot.quota.sessionUsedPercent.toFixed(1)}%`
              : 'Ollama quota: pending PCC-005'}
          </span>
        </article>
      </section>

      <div className="overview-workspace">
        <RunList
          runs={filteredRuns}
          totalUnfilteredRuns={projectRuns.length}
          staleCount={stats.staleCount}
          selectedRunId={selectedRun?.id ?? null}
          searchQuery={searchQuery}
          stateFilter={stateFilter}
          staleOnly={staleOnly}
          onSearchChange={onSearchChange}
          onStateFilterChange={onStateFilterChange}
          onStaleOnlyToggle={onStaleOnlyToggle}
          onResetFilters={onResetFilters}
          onSelectRun={onSelectRun}
          onInspectRunDrawer={onOpenInspectorDrawer}
          searchInputRef={runSearchRef}
        />

        <div className="pane pane-dag">
          <ExecutionDag
            graph={selectedRun?.graph ?? null}
            runsById={runsById}
            selectedRunId={selectedRun?.id ?? null}
            onSelectRun={onSelectRun}
            onExpand={() => onExpandDependencies(selectedRun?.id ?? null)}
            alternateGraphRun={alternateGraphRun}
            onJumpToAlternateRun={(runId) => onSelectRun(runId)}
          />
        </div>

        <RunInspector
          run={selectedRun}
          runsById={runsById}
          onJumpToRun={onSelectRun}
          eventSearchRef={eventSearchRef}
          initialTab={inspectorTab}
          efficiency={efficiencyContext}
        />
      </div>

      {inspectorDrawerOpen ? (
        <RunInspector
          run={selectedRun}
          runsById={runsById}
          onJumpToRun={onSelectRun}
          eventSearchRef={eventSearchRef}
          isDrawer
          onCloseDrawer={onCloseInspectorDrawer}
          initialTab={inspectorTab}
          efficiency={efficiencyContext}
        />
      ) : null}
    </div>
  );
}
