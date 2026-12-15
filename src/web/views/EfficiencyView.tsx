import { useMemo, useState } from 'react';
import { deduplicateRuns } from '../../shared/efficiency.js';
import type {
  BudgetsSnapshot,
  EfficiencyRecommendation,
  EfficiencySummary,
  ModelComparisonRow,
  RunEfficiencyRecord,
  RunV2,
  RuntimeCapabilitiesSnapshot,
  Snapshot,
  TaskEfficiencyRollup,
} from '../../shared/types.js';
import {
  ADVISORY_ONLY_LABEL,
  anomalyKindLabel,
  budgetModeLabel,
  compareRunEfficiencyRecords,
  COST_ESTIMATE_LABEL,
  coverageDetail,
  coverageLabel,
  formatCompactNumber,
  formatCost,
  formatDuration,
  formatKilo,
  formatMsCompact,
  formatPct,
  formatReason,
  formatTokensPerSec,
  primaryBottleneckLabel,
  capabilityScopeLabel,
  quotaDeltaLabel,
  rollupStatusDetail,
  rollupStatusLabel,
  stallIsAlert,
  uncertaintyReasonLabel,
  wallTimeSourceLabel,
} from '../lib/format.js';
import { PriorityBadge, RunStateBadge, TaskStatusBadge } from '../components/StatusBadge.js';
import {
  AnomalyPill,
  BudgetPills,
  CapabilityPill,
  ContextMeter,
  Na,
  RecommendationCard,
  safeFingerprint,
  safeToolName,
  StallIndicatorBadge,
  TaskRollupFacts,
  TimingBreakdownBar,
  capabilityList,
  capabilityRegistrySummary,
  type TimingInput,
} from '../components/EfficiencyWidgets.js';

export interface EfficiencyViewProps {
  snapshot: Snapshot;
  projectFilter: string;
  /** Switches to Overview, selects the run and opens the Run Inspector on the `Efficiency` sub-tab. */
  onInspectRun: (runId: string, opener: HTMLElement | null) => void;
  /** Switches to the Project DAG with the task's project and task selected. */
  onJumpToTask: (taskId: string, opener: HTMLElement | null) => void;
}

type AlertFilter = 'all' | 'budget' | 'stalled' | 'repeat' | 'missing';

const ALERT_FILTERS: ReadonlyArray<{ id: AlertFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'budget', label: 'Budget exceeded' },
  { id: 'stalled', label: 'Stalled / Stale' },
  { id: 'repeat', label: 'Repeat / Poll' },
  { id: 'missing', label: 'Missing / Truncated' },
];

export function matchesAlertFilter(record: RunEfficiencyRecord, filter: AlertFilter): boolean {
  switch (filter) {
    case 'budget':
      return record.budgetExceeded;
    case 'stalled':
      return stallIsAlert(record.stall.status);
    case 'repeat':
      return (
        record.repeatedTools.some((f) => f.count >= 3) ||
        record.pollCallCount >= 6 ||
        record.anomalies.some((a) => a.kind === 'repeated-fix-review-cycle')
      );
    case 'missing':
      return record.timing.coverage !== 'complete';
    default:
      return true;
  }
}

function matchesSearch(record: RunEfficiencyRecord, query: string, run: RunV2 | undefined): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = [
    record.runId,
    record.agent,
    record.project,
    record.role,
    record.modelProfile.configured.launchModel ?? '',
    record.modelProfile.configured.requestedModel ?? '',
    record.modelProfile.observed.fullModel ?? '',
    record.modelProfile.observed.thinkingLevel ?? '',
    record.stall.currentTool ?? '',
    run?.model ?? '',
    run?.state ?? '',
    ...record.anomalies.map((a) => `${a.title} ${a.kind}`),
    ...record.repeatedTools.map((f) => `${f.tool} ${f.argsFingerprint}`),
  ]
    .join(' ')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

function aggregateTiming(records: RunEfficiencyRecord[], countedIds: Set<string>): TimingInput {
  let wall = 0;
  let inference = 0;
  let tool = 0;
  let retry = 0;
  let compaction = 0;
  let accounted = 0;
  let idle = 0;
  let unknown = 0;
  let any = false;
  for (const r of records) {
    if (!countedIds.has(r.runId)) continue;
    const t = r.timing;
    if (t.wallTimeMs == null) continue;
    any = true;
    wall += t.wallTimeMs;
    inference += t.activeInferenceMs ?? 0;
    tool += t.activeToolWallMs ?? 0;
    retry += t.retryWaitMs ?? 0;
    compaction += t.compactionMs ?? 0;
    accounted += t.accountedMs ?? 0;
    idle += t.idleOrCoordinationMs ?? 0;
    unknown += t.unknownMs ?? 0;
  }
  const share = (ms: number): number | null => (any && wall > 0 ? round1((ms / wall) * 100) : null);
  return {
    wallTimeMs: any ? wall : null,
    activeInferenceMs: any ? inference : null,
    activeToolWallMs: any ? tool : null,
    retryWaitMs: any ? retry : null,
    compactionMs: any ? compaction : null,
    accountedMs: any ? accounted : null,
    idleOrCoordinationMs: any ? idle : null,
    unknownMs: any ? unknown : null,
    shares: {
      inferencePct: share(inference),
      toolPct: share(tool),
      retryWaitPct: share(retry),
      compactionPct: share(compaction),
      idleOrCoordinationPct: share(idle),
      unknownPct: share(unknown),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared cells
// ---------------------------------------------------------------------------------------------------------------------

function RunAlerts({ record }: { record: RunEfficiencyRecord }) {
  // The stall badge and budget pills already represent these anomaly kinds: never repeat them as pills.
  const represented = new Set<string>();
  if (record.stall.status !== 'terminal') {
    represented.add('confirmed-stall');
    represented.add('stale-suspect');
  }
  if (record.budgetExceeded) represented.add('budget-exceeded');
  const seen = new Set<string>();
  const anomalies = record.anomalies.filter((a) => {
    if (represented.has(a.kind) || seen.has(a.kind)) return false;
    seen.add(a.kind);
    return true;
  });
  const shown = anomalies.slice(0, 4);
  const hidden = anomalies.length - shown.length;
  return (
    <div className="chip-list" data-testid="eff-run-alerts">
      <BudgetPills record={record} />{' '}
      {record.stall.status !== 'terminal' ? <StallIndicatorBadge stall={record.stall} /> : null}{' '}
      {shown.map((a) => (
        <AnomalyPill key={a.id} anomaly={a} />
      ))}{' '}
      {hidden > 0 ? (
        <span
          className="pill pill-sm"
          title={anomalies
            .slice(4)
            .map((a) => `${anomalyKindLabel(a.kind)} (${a.severity})`)
            .join('; ')}
        >
          +{hidden} more
        </span>
      ) : null}{' '}
      {record.repeatedTools.some((f) => f.count >= 3) ? (
        <span className="pill pill-sm mono" data-testid="fingerprint-pill" title="Tool name + 16-hex SHA-256 argument fingerprint. Raw arguments are never stored or served.">
          {record.repeatedTools
            .filter((f) => f.count >= 3)
            .map((f) => `${safeToolName(f.tool)} ${safeFingerprint(f.argsFingerprint).text}`)
            .join(' · ')}
        </span>
      ) : null}{' '}
      {record.pollCallCount > 0 ? (
        <span className="pill pill-sm num" title="Polling tool calls (bg_wait / status / list / poll / wait)">
          {record.pollCallCount} poll call{record.pollCallCount === 1 ? '' : 's'}
        </span>
      ) : null}{' '}
      {!record.budgetExceeded && !record.budgetWarn && anomalies.length === 0 && record.stall.status === 'terminal' ? (
        <span className="eff-dim">no alerts</span>
      ) : null}
    </div>
  );
}

function RunModelCell({ record }: { record: RunEfficiencyRecord }) {
  const cfg = record.modelProfile.configured;
  const obs = record.modelProfile.observed;
  const launch = cfg.launchModel ?? cfg.requestedModel;
  const thinkingEmbedded = Boolean(launch && cfg.thinking && launch.toLowerCase().endsWith(`:${cfg.thinking.toLowerCase()}`));
  return (
    <div className="eff-model-cell" data-testid="eff-model-cell">
      <div>
        <span className="eff-dim">configured </span>
        <span className="mono">{launch ?? '—'}</span>
        {cfg.thinking && !thinkingEmbedded ? <span className="eff-dim"> · {cfg.thinking}</span> : null}
      </div>
      <div>
        <span className="eff-dim">observed </span>
        <span className="mono">{obs.fullModel ?? 'unreported'}</span>
        <span className="eff-dim"> · thinking {obs.thinkingLevel ?? 'unreported'}</span>
      </div>
      <div className="chip-list">
        {obs.modelChanged === true ? (
          <span className="pill pill-sm status-failed" title={obs.fullModel ?? 'Observed model differs from the launch model'}>
            model changed
          </span>
        ) : null}
        {obs.thinkingDiverged === true ? (
          <span className="pill pill-sm status-stale" title={obs.thinkingCaveat ?? 'Observed thinking level differs from the configured level'}>
            thinking diverged
          </span>
        ) : null}
        {cfg.source === 'inherited-or-unreported' ? (
          <span className="pill pill-sm status-unknown" title="No launch-time model/thinking/context/timeout was recorded on the status step.">
            inherited / unreported
          </span>
        ) : null}
      </div>
    </div>
  );
}

function RunThroughput({ record, layout }: { record: RunEfficiencyRecord; layout: 'table' | 'card' }) {
  const t = record.timing;
  return (
    <div className={`eff-throughput ${layout === 'card' ? 'eff-throughput-card' : ''}`}>
      {layout === 'card' ? <span className="eff-label">Throughput</span> : null}
      <div className="num" data-testid="eff-tokens-per-sec">
        <span className="eff-dim">output </span>
        {t.outputTokensPerSec === null ? (
          <Na title={`Output tokens per second unavailable: ${formatReason(t.outputTokensPerSecReason)}`}>—</Na>
        ) : (
          <strong>{formatTokensPerSec(t.outputTokensPerSec)}</strong>
        )}
      </div>
      <div className="num" data-testid="eff-ttft">
        <span className="eff-dim">TTFT </span>
        {t.ttftMs === null ? (
          <span className="eff-reason" title="Time to first token is never estimated without a verified first-token event.">
            Unavailable · {formatReason(t.ttftReason)}
          </span>
        ) : (
          <strong>{formatMsCompact(t.ttftMs)}</strong>
        )}
      </div>
    </div>
  );
}

function RunTimingCell({ record, layout }: { record: RunEfficiencyRecord; layout: 'table' | 'card' }) {
  const t = record.timing;
  return (
    <div className={`eff-timing-cell ${layout === 'card' ? 'eff-timing-cell-card' : ''}`}>
      <div className="num eff-wall-line">
        {layout === 'card' ? <span className="eff-label">Wall time</span> : <span className="eff-dim">wall </span>}
        <strong data-testid="eff-wall-time">{formatMsCompact(t.wallTimeMs)}</strong>
        <span className="eff-dim" title={`Wall time is anchored to ${wallTimeSourceLabel(t.wallTimeSource)}; no ticking "now" is used.`}>
          {' '}
          · {wallTimeSourceLabel(t.wallTimeSource)}
        </span>
        {t.inProgress ? <span className="pill pill-sm status-running">in progress</span> : null}
      </div>
      <TimingBreakdownBar timing={t} size="sm" legend="none" />
      <div className="chip-list">
        <span
          className={`pill pill-sm ${t.coverage === 'complete' ? 'status-completed' : t.coverage === 'missing-timestamps' ? 'status-unknown' : 'status-stale'}`}
          title={`${coverageDetail(t.coverage)}${t.coverageReason ? ` Reason: ${t.coverageReason}` : ''}`}
          data-testid="coverage-pill"
          data-coverage={t.coverage}
        >
          {coverageLabel(t.coverage)}
        </span>
        <span className="pill pill-sm" title="Largest attributed time category for this run.">
          bottleneck: {primaryBottleneckLabel(t.primaryBottleneck)}
        </span>
        {t.maxParallelTools > 1 ? (
          <span className="pill pill-sm num" title="Peak number of tool calls running concurrently; their wall time is merged, never summed.">
            {t.maxParallelTools} parallel tools
          </span>
        ) : null}
      </div>
    </div>
  );
}

function RunIdentity({ record, run, excludedNote }: { record: RunEfficiencyRecord; run: RunV2 | undefined; excludedNote: string | null }) {
  return (
    <div className="eff-run-ident">
      <div style={{ fontWeight: 600 }}>
        {record.agent}
        {run ? <RunStateBadge state={run.state} compact /> : null}
      </div>
      <div className="mono eff-dim">{record.runId}</div>
      <div className="chip-list">
        <span className="pill pill-sm">{record.role}</span>
        {record.mode === 'workflow' || record.isWorkflowAggregate ? (
          <span
            className={`pill pill-sm ${excludedNote ? 'status-unknown' : 'mode-badge-local'}`}
            title={excludedNote ?? 'Workflow aggregate with no live children in the set; counted as a leaf.'}
            data-testid="workflow-aggregate-pill"
          >
            workflow aggregate{excludedNote ? ' · excluded from totals' : ' · counted'}
          </span>
        ) : null}
        {record.revivedFrom ? (
          <span className="pill pill-sm status-stale" title="This run revives an earlier run; the chain counts toward the fix/review cycle check.">
            revived from <span className="mono">{record.revivedFrom}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------------------------------
// Sections (each one is a pure function of its props; the view only derives data)
// ---------------------------------------------------------------------------------------------------------------------

interface KpiStripProps {
  summary: EfficiencySummary;
  budgets: BudgetsSnapshot;
  aggregate: TimingInput;
  ttftUnavailable: number;
  tokPerSecUnavailable: number;
}

function EfficiencyKpiStrip({ summary, budgets, aggregate, ttftUnavailable, tokPerSecUnavailable }: KpiStripProps) {
  return (
<section className="kpi-grid" aria-label="Efficiency key metrics" data-testid="efficiency-kpi-strip">
  <article className="kpi-card" data-testid="eff-kpi-bottleneck">
    <span className="kpi-label">Bottleneck Split</span>{' '}
    <span className="kpi-value num">{summary.countedLeafRuns}</span>{' '}
    <span className="kpi-sub num">
      counted leaf runs · {summary.excludedAggregateRuns} workflow aggregate{summary.excludedAggregateRuns === 1 ? '' : 's'} excluded ·{' '}
      {summary.totalRuns} total
    </span>
    <TimingBreakdownBar timing={aggregate} size="sm" legend="present" />
  </article>

  <article className="kpi-card" data-testid="eff-kpi-budgets">
    <span className="kpi-label">Soft Budget Alerts</span>{' '}
    <span className={`kpi-value num ${summary.budgetExceededRuns > 0 ? 'eff-kpi-alert' : ''}`}>
      {summary.budgetExceededRuns}
    </span>{' '}
    <span className="kpi-sub num">
      exceeded · {summary.budgetWarnRuns} at warning · source {budgetModeLabel(budgets.mode)}
    </span>
    <span className="kpi-sub">{ADVISORY_ONLY_LABEL}</span>
  </article>

  <article className="kpi-card" data-testid="eff-kpi-stalls">
    <span className="kpi-label">Stall &amp; Repeat Signals</span>{' '}
    <span className={`kpi-value num ${summary.confirmedStallRuns > 0 ? 'eff-kpi-alert' : ''}`}>
      {summary.confirmedStallRuns}
    </span>{' '}
    <span className="kpi-sub num">
      confirmed stalls · {summary.activeLongRunningRuns} active long-running tool{summary.activeLongRunningRuns === 1 ? '' : 's'}{' '}
      (not stalls) · {summary.repeatedToolRuns} repeated tool · {summary.excessivePollingRuns} excessive polling ·{' '}
      {summary.repeatedCycleGroups} cycle group{summary.repeatedCycleGroups === 1 ? '' : 's'}
    </span>
  </article>

  <article className="kpi-card" data-testid="eff-kpi-coverage">
    <span className="kpi-label">Coverage &amp; Honesty</span>{' '}
    <span className="kpi-value kpi-value-compact num">
      {summary.truncatedEventRuns} truncated · {summary.missingMetricsRuns} missing
    </span>{' '}
    <span className="kpi-sub num">
      {ttftUnavailable} run{ttftUnavailable === 1 ? '' : 's'} without verified TTFT · {tokPerSecUnavailable} without
      verified tok/s · unknown time shown explicitly
    </span>
  </article>
</section>
  );
}

interface RunSectionProps {
  projectRecords: RunEfficiencyRecord[];
  visibleRecords: RunEfficiencyRecord[];
  excludedIds: Set<string>;
  runsById: Map<string, RunV2>;
  budgets: BudgetsSnapshot;
  alertFilter: AlertFilter;
  filterCounts: Record<AlertFilter, number>;
  query: string;
  onAlertFilterChange: (filter: AlertFilter) => void;
  onQueryChange: (query: string) => void;
  onInspect: (runId: string, opener: HTMLElement | null) => void;
}

function RunEfficiencySection({
  projectRecords,
  visibleRecords,
  excludedIds,
  runsById,
  budgets,
  alertFilter,
  filterCounts,
  query,
  onAlertFilterChange,
  onQueryChange,
  onInspect,
}: RunSectionProps) {
  const hasFilters = alertFilter !== 'all' || query.trim().length > 0;
  const inspect = (runId: string) => (e: React.MouseEvent<HTMLButtonElement>) => onInspect(runId, e.currentTarget);
  return (
<section className="card" aria-label="Run efficiency" data-testid="run-efficiency-section">
  <div className="card-header">
    <h2 className="card-title">Run Efficiency</h2>
    <span className="pill pill-sm num" data-testid="efficiency-run-count">
      {visibleRecords.length} of {projectRecords.length} runs shown
    </span>
  </div>

  <div className="eff-filters" data-testid="efficiency-filters">
    <div className="chip-list" role="group" aria-label="Filter runs by alert type">
      {ALERT_FILTERS.map((f) => (
        <button
          key={f.id}
          type="button"
          className={`chip ${alertFilter === f.id && f.id !== 'all' ? 'chip-stale' : ''}`}
          aria-pressed={alertFilter === f.id}
          onClick={() => onAlertFilterChange(f.id)}
        >
          <span>{f.label}</span>
          <span className="num">({filterCounts[f.id]})</span>
        </button>
      ))}
    </div>
    <div className="eff-filter-row">
      <div className="event-search-wrap">
        <label htmlFor="efficiency-run-search" className="sr-only">
          Search runs by id, agent, model, tool or fingerprint
        </label>
        <input
          id="efficiency-run-search"
          type="search"
          className="control-input"
          placeholder="Search run, agent, model, tool, fingerprint…"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
        />
      </div>
      {hasFilters ? (
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            onAlertFilterChange('all');
            onQueryChange('');
          }}
        >
          Clear filters
        </button>
      ) : null}
    </div>
  </div>

  <div className="card-body" style={{ padding: 0 }}>
    {projectRecords.length === 0 ? (
      <div className="empty-card">
        <h3>No runs in the current filter</h3>
        <p>Efficiency records appear once runs are discovered for the selected project.</p>
      </div>
    ) : visibleRecords.length === 0 ? (
      <div className="empty-card">
        <h3>No runs match the active alert filter or search</h3>
        <p>Clear the filters to see every efficiency record.</p>
      </div>
    ) : (
      <>
        <div className="table-wrap eff-table-wrap">
          <table className="data-table eff-run-table" data-testid="run-efficiency-table">
            <caption className="sr-only">
              Run efficiency: timing breakdown, throughput, context peak, configured versus observed model, and
              advisory alerts per run
            </caption>
            <thead>
              <tr>
                <th scope="col">Run</th>
                <th scope="col">Timing</th>
                <th scope="col">Throughput</th>
                <th scope="col">Context peak</th>
                <th scope="col">Model &amp; thinking</th>
                <th scope="col">Alerts</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleRecords.map((record) => {
                const run = runsById.get(record.runId);
                const excluded = excludedIds.has(record.runId);
                return (
                  <tr key={record.runId} data-testid={`eff-run-row-${record.runId}`} data-run-id={record.runId}>
                    <td className="eff-col-run">
                      <RunIdentity record={record} run={run} excludedNote={excluded ? 'covered by live children' : null} />
                    </td>
                    <td className="eff-col-timing">
                      <RunTimingCell record={record} layout="table" />
                    </td>
                    <td>
                      <RunThroughput record={record} layout="table" />
                    </td>
                    <td className="eff-col-context">
                      <ContextMeter
                        compact
                        peakTokens={record.tokensContext.contextWindowPeak}
                        limitTokens={record.tokensContext.contextLimit}
                        warnTokens={budgets.defaults.contextWarnTokens}
                        highTokens={budgets.defaults.contextHighTokens}
                        utilizationPct={record.tokensContext.contextUtilizationPct}
                      />
                    </td>
                    <td className="eff-col-model">
                      <RunModelCell record={record} />
                    </td>
                    <td className="eff-col-alerts">
                      <RunAlerts record={record} />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`Inspect ${record.runId} efficiency`}
                        onClick={inspect(record.runId)}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="eff-card-list" style={{ padding: 'var(--sp-3)' }} data-testid="run-efficiency-cards">
          {visibleRecords.map((record) => {
            const run = runsById.get(record.runId);
            const excluded = excludedIds.has(record.runId);
            return (
              <article
                key={record.runId}
                className="mobile-def-card"
                data-testid={`eff-run-card-${record.runId}`}
                data-run-id={record.runId}
              >
                <RunIdentity record={record} run={run} excludedNote={excluded ? 'covered by live children' : null} />
                <RunTimingCell record={record} layout="card" />
                <RunThroughput record={record} layout="card" />
                <div>
                  <span className="eff-label">Context peak</span>
                  <ContextMeter
                    peakTokens={record.tokensContext.contextWindowPeak}
                    limitTokens={record.tokensContext.contextLimit}
                    warnTokens={budgets.defaults.contextWarnTokens}
                    highTokens={budgets.defaults.contextHighTokens}
                    utilizationPct={record.tokensContext.contextUtilizationPct}
                  />
                </div>
                <div>
                  <span className="eff-label">Model &amp; thinking</span>
                  <RunModelCell record={record} />
                </div>
                <RunAlerts record={record} />
                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Inspect ${record.runId} efficiency`}
                    onClick={inspect(record.runId)}
                  >
                    Inspect
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </>
    )}
  </div>
</section>
  );
}

function ModelComparisonSection({ models, mode }: { models: ModelComparisonRow[]; mode: Snapshot['mode'] }) {
  return (
<section className="card" aria-label="Model comparison" data-testid="model-comparison-section">
  <div className="card-header">
    <h2 className="card-title">Model Comparison</h2>
    <span className="pill pill-sm num">
      deduplicated leaf runs · grouped by provider + model + task type
    </span>
  </div>
  <div className="card-body" style={{ padding: 0 }}>
    <div className="notice-banner notice-banner-compact" style={{ margin: 'var(--sp-3)' }} data-testid="model-comparison-notes">
      <span>
        <strong>Attribution is uncertain by default.</strong> Observed quota deltas come from server-side balance
        readings sampled while a run of the group was active; every group active in the same interval receives the
        full interval delta and is flagged as shared. Costs are <span className="mono">{COST_ESTIMATE_LABEL.toLowerCase()}</span>.
        Nothing is estimated from tokens (demo mode is synthetic).
        Overlapping sessions, quota reset windows, small samples and unreported models are flagged per group.
      </span>
    </div>
    {models.length === 0 ? (
      <div className="empty-card">
        <h3>No deduplicated leaf runs to compare</h3>
        <p>Model groups appear once runs with provider/model telemetry are discovered.</p>
      </div>
    ) : (
      <>
        <div className="table-wrap eff-table-wrap">
          <table className="data-table eff-model-table" data-testid="model-comparison-table">
            <caption className="sr-only">
              Model outcomes by provider, model and task type with success, escalation, duration, tokens, cost,
              observed quota delta and attribution uncertainty
            </caption>
            <thead>
              <tr>
                <th scope="col">Provider / Model / Task type</th>
                <th scope="col" className="col-num">n</th>
                <th scope="col" className="col-num">Success</th>
                <th scope="col" className="col-num">Escalation</th>
                <th scope="col" className="col-num">Median / P95 duration</th>
                <th scope="col" className="col-num">Median tokens</th>
                <th scope="col" className="col-num">Median tok/s</th>
                <th scope="col" className="col-num">Reported cost</th>
                <th scope="col">Observed quota delta</th>
                <th scope="col">Attribution uncertainty</th>
              </tr>
            </thead>
            <tbody>
              {models.map((row) => (
                <ModelRow key={`${row.provider}|${row.model}|${row.taskType}`} row={row} mode={mode} />
              ))}
            </tbody>
          </table>
        </div>
        <div className="eff-card-list" style={{ padding: 'var(--sp-3)' }} data-testid="model-comparison-cards">
          {models.map((row) => (
            <ModelRowCard key={`${row.provider}|${row.model}|${row.taskType}`} row={row} mode={mode} />
          ))}
        </div>
      </>
    )}
  </div>
</section>
  );
}

interface RecommendationsProps {
  recommendations: EfficiencyRecommendation[];
  capabilities: RuntimeCapabilitiesSnapshot;
  onInspectRun: (runId: string, opener: HTMLElement | null) => void;
  onJumpToTask: (taskId: string, opener: HTMLElement | null) => void;
}

function RecommendationsSection({ recommendations, capabilities, onInspectRun, onJumpToTask }: RecommendationsProps) {
  const capSummary = capabilityRegistrySummary(capabilities.items);
  const inspect = (runId: string, opener: HTMLElement | null) => onInspectRun(runId, opener);
  const jump = (taskId: string, opener: HTMLElement | null) => onJumpToTask(taskId, opener);
  return (
<section
  className="card"
  aria-label="Recommendations and runtime capabilities"
  data-testid="efficiency-recommendations"
>
  <div className="card-header">
    <h2 className="card-title">Recommendations &amp; Runtime Capabilities</h2>
    <span className={`pill pill-sm ${recommendations.some((r) => !r.supportedToday) ? 'status-stale' : 'mode-badge-local'}`}>
      {recommendations.length} advisory · {recommendations.filter((r) => !r.supportedToday).length} need a future control plane
    </span>
  </div>
  <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' }}>
    <div className="eff-pill-legend" data-testid="capability-pill-legend">
      <span>
        <CapabilityPill supportedToday /> verified runtime capability for the anchored Pi / pi-subagents version.
      </span>
      <span>
        <CapabilityPill supportedToday={false} /> not a runtime control today: procedural, or needs the separately
        approved control plane.
      </span>
    </div>

    {recommendations.length === 0 ? (
      <div className="empty-card">
        <h3>No advisory recommendation triggered</h3>
        <p>Recommendations are derived from observed telemetry only; none is invented for quiet runs.</p>
      </div>
    ) : (
      <div className="eff-rec-grid">
        {recommendations.map((rec) => (
          <RecommendationCard
            key={rec.id}
            recommendation={rec}
            capabilities={capabilities.items}
            onJumpToRun={inspect}
            onJumpToTask={jump}
          />
        ))}
      </div>
    )}

    <details className="eff-caps" data-testid="efficiency-capabilities">
      <summary>
        Runtime Capability Registry · {capSummary.supported} supported · {capSummary.unsupported} not available as
        runtime controls · <span className="mono">{capabilities.controlPlaneMode}</span> · mutating actions:{' '}
        {capabilities.mutatingActionsSupported ? 'supported' : 'never'}
      </summary>
      <div className="eff-caps-body">
        <p className="eff-note" style={{ marginTop: 0 }}>
          Static verified catalog for <span className="mono">{capabilities.runtimeTarget}</span>. Read-only v1 exposes
          zero mutating endpoints: <span className="mono">mutatingActionsSupported: {String(capabilities.mutatingActionsSupported)}</span>.
          Recommendations never claim an unsupported control exists; unverified capabilities fail closed.
        </p>
        <div className="table-wrap eff-table-wrap">
          <table className="data-table eff-cap-table" data-testid="capability-registry-table">
            <caption className="sr-only">Runtime capability registry: supported and unsupported controls</caption>
            <thead>
              <tr>
                <th scope="col">Capability</th>
                <th scope="col">Scope</th>
                <th scope="col">Status</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {capabilityList(capabilities.items).map((cap) => (
                <tr key={cap.id} data-supported={cap.supported}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{cap.label}</div>
                    <div className="mono eff-dim">{cap.id}</div>
                  </td>
                  <td>{capabilityScopeLabel(cap.scope)}</td>
                  <td>
                    <CapabilityPill supportedToday={cap.supported} id={cap.id} />
                    <div className="eff-dim num">
                      {cap.source}
                      {cap.observedCount > 0 ? ` · observed ${cap.observedCount}` : ''}
                    </div>
                  </td>
                  <td>{cap.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="eff-cap-mobile eff-card-list">
          {capabilityList(capabilities.items).map((cap) => (
            <li key={cap.id} className="mobile-def-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <strong>{cap.label}</strong>
                <CapabilityPill supportedToday={cap.supported} id={cap.id} />
              </div>
              <div className="mono eff-dim">{cap.id}</div>
              <div className="eff-dim">{capabilityScopeLabel(cap.scope)} · {cap.source}</div>
              <div>{cap.notes}</div>
            </li>
          ))}
        </ul>
      </div>
    </details>
  </div>
</section>
  );
}

function TaskRollupsSection({
  tasks,
  onJumpToTask,
}: {
  tasks: TaskEfficiencyRollup[];
  onJumpToTask: (taskId: string, opener: HTMLElement | null) => void;
}) {
  const makeJump = (taskId: string) => (e: React.MouseEvent<HTMLButtonElement>) => onJumpToTask(taskId, e.currentTarget);
  return (
<section className="card" aria-label="Task efficiency rollups" data-testid="task-efficiency-rollups">
  <div className="card-header">
    <h2 className="card-title">Task Efficiency Rollups</h2>
    <span className="pill pill-sm num">
      {tasks.length} task{tasks.length === 1 ? '' : 's'} · {tasks.filter((t) => t.rollupStatus === 'correlated').length} correlated
    </span>
  </div>
  <div className="card-body" style={{ padding: 0 }}>
    {tasks.length === 0 ? (
      <div className="empty-card">
        <h3>No task rollups</h3>
        <p>
          Rollups need local task projects. Start the server with <span className="mono">--project-root</span> or{' '}
          <span className="mono">--tasks-dir</span>; demo mode ships synthetic tasks.
        </p>
      </div>
    ) : (
      <>
        <div className="table-wrap eff-table-wrap">
          <table className="data-table eff-task-table" data-testid="task-rollup-table">
            <caption className="sr-only">
              Per-task efficiency rollups with deduplicated wall time, tokens, context peak, budget alerts and anomalies
            </caption>
            <thead>
              <tr>
                <th scope="col">Task</th>
                <th scope="col">Rollup</th>
                <th scope="col" className="col-num">Wall time · union vs sum</th>
                <th scope="col" className="col-num">Tokens · deduped</th>
                <th scope="col" className="col-num">Max context</th>
                <th scope="col">Budget alerts</th>
                <th scope="col" className="col-num">Anomalies</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <TaskRow key={`${t.projectId}:${t.taskId}`} rollup={t} onJump={makeJump(t.taskId)} />
              ))}
            </tbody>
          </table>
        </div>
        <div className="eff-card-list" style={{ padding: 'var(--sp-3)' }} data-testid="task-rollup-cards">
          {tasks.map((t) => (
            <article
              key={`${t.projectId}:${t.taskId}`}
              className="mobile-def-card"
              data-testid={`eff-task-card-${t.taskId}`}
            >
              <TaskRollupFacts rollup={t} />
              <div>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`View task ${t.taskId} in Project DAG`}
                  onClick={makeJump(t.taskId)}
                >
                  View task <span className="mono">{t.taskId}</span>
                </button>
              </div>
            </article>
          ))}
        </div>
      </>
    )}
  </div>
</section>
  );
}

export function EfficiencyView({ snapshot, projectFilter, onInspectRun, onJumpToTask }: EfficiencyViewProps) {
  const eff = snapshot.efficiency;
  const [alertFilter, setAlertFilter] = useState<AlertFilter>('all');
  const [query, setQuery] = useState('');

  const runsById = useMemo(() => new Map(snapshot.runs.map((r) => [r.id, r] as const)), [snapshot.runs]);

  // Same pure dedup the engine applies (workflow aggregates covered by live children are excluded from totals).
  const excludedIds = useMemo(() => {
    if (!eff) return new Set<string>();
    const counted = new Set(deduplicateRuns(snapshot.runs).countedRunIds);
    return new Set(eff.runs.map((r) => r.runId).filter((id) => !counted.has(id)));
  }, [eff, snapshot.runs]);

  const projectRecords = useMemo(() => {
    if (!eff) return [];
    return eff.runs.filter((r) => projectFilter === 'all' || r.project === projectFilter);
  }, [eff, projectFilter]);

  const filterCounts = useMemo(() => {
    const counts: Record<AlertFilter, number> = { all: projectRecords.length, budget: 0, stalled: 0, repeat: 0, missing: 0 };
    for (const r of projectRecords) {
      for (const f of ALERT_FILTERS) {
        if (f.id !== 'all' && matchesAlertFilter(r, f.id)) counts[f.id]++;
      }
    }
    return counts;
  }, [projectRecords]);

  const visibleRecords = useMemo(
    () =>
      projectRecords
        .filter((r) => matchesAlertFilter(r, alertFilter))
        .filter((r) => matchesSearch(r, query, runsById.get(r.runId)))
        .sort(compareRunEfficiencyRecords),
    [projectRecords, alertFilter, query, runsById],
  );

  const countedIds = useMemo(
    () => new Set((eff?.runs ?? []).map((r) => r.runId).filter((id) => !excludedIds.has(id))),
    [eff, excludedIds],
  );
  const aggregate = useMemo(() => aggregateTiming(eff?.runs ?? [], countedIds), [eff, countedIds]);

  if (!eff) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-efficiency">
        <div className="page-header">
          <div>
            <h1 className="page-title">Execution efficiency</h1>
            <p className="page-subtitle">Read-only timing, budgets, bottlenecks and capability-grounded recommendations.</p>
          </div>
        </div>
        <section className="card" data-testid="efficiency-unavailable">
          <div className="empty-card">
            <h3>Efficiency telemetry unavailable</h3>
            <p>
              This snapshot has no <span className="mono">efficiency</span> section. Timing breakdowns, soft budgets,
              model comparison and recommendations need a Contract v2 collector with efficiency analysis enabled.
              Nothing is estimated from other fields.
            </p>
          </div>
        </section>
      </div>
    );
  }

  const { summary, budgets, capabilities } = eff;
  const filteredByProject = projectFilter !== 'all';
  const subtitle =
    snapshot.mode === 'demo'
      ? 'Synthetic demo efficiency telemetry · not connected to local Pi processes or history'
      : 'Read-only efficiency telemetry from local artifact metadata · zero raw prompts, arguments or paths';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-efficiency">
      <div className="page-header">
        <div>
          <h1 className="page-title">Execution efficiency</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
      </div>

      <div
        className={`notice-banner notice-banner-info ${snapshot.mode === 'demo' ? 'eff-banner-demo' : ''}`}
        data-testid="efficiency-advisory-banner"
      >
        <span>
          <strong>{ADVISORY_ONLY_LABEL}.</strong> Soft budgets are advisory checkpoints, never runtime caps.{' '}
          {COST_ESTIMATE_LABEL}. No kills, steering, model switches or context resets are available or implied.
          {snapshot.mode === 'demo' ? ' Demo mode shows synthetic telemetry.' : ' Local mode reads allowlisted artifact metadata only.'}{' '}
          Budget thresholds: <span className="mono">{budgetModeLabel(budgets.mode)}</span> ({budgets.mode}) · context
          targets {formatKilo(budgets.defaults.contextWarnTokens)} warn / {formatKilo(budgets.defaults.contextHighTokens)} high.
        </span>
      </div>

      {filteredByProject ? (
        <div className="notice-banner notice-banner-compact" data-testid="efficiency-project-filter-notice">
          <span>
            Run table filtered to project <strong className="mono">{projectFilter}</strong> ({projectRecords.length} of{' '}
            {eff.runs.length} runs). The KPI strip, model comparison, recommendations and task rollups stay snapshot-wide.
          </span>
        </div>
      ) : null}

      <EfficiencyKpiStrip
        summary={summary}
        budgets={budgets}
        aggregate={aggregate}
        ttftUnavailable={eff.runs.filter((r) => r.timing.ttftMs === null).length}
        tokPerSecUnavailable={eff.runs.filter((r) => r.timing.outputTokensPerSec === null).length}
      />

      <RunEfficiencySection
        projectRecords={projectRecords}
        visibleRecords={visibleRecords}
        excludedIds={excludedIds}
        runsById={runsById}
        budgets={budgets}
        alertFilter={alertFilter}
        filterCounts={filterCounts}
        query={query}
        onAlertFilterChange={setAlertFilter}
        onQueryChange={setQuery}
        onInspect={onInspectRun}
      />

      <ModelComparisonSection models={eff.models} mode={snapshot.mode} />

      <RecommendationsSection
        recommendations={eff.recommendations}
        capabilities={capabilities}
        onInspectRun={onInspectRun}
        onJumpToTask={onJumpToTask}
      />

      <TaskRollupsSection tasks={eff.tasks} onJumpToTask={onJumpToTask} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Model comparison rows
// ---------------------------------------------------------------------------------------------------------------------

const UNCERTAINTY_CLASS = 'status-stale';

function UncertaintyBadges({ row }: { row: ModelComparisonRow }) {
  if (!row.attributionUncertain) {
    return <span className="pill pill-sm status-completed" data-testid="uncertainty-badges">No known uncertainty</span>;
  }
  return (
    <div className="chip-list" data-testid="uncertainty-badges" data-uncertain="true">
      <span className={`pill pill-sm ${UNCERTAINTY_CLASS}`}>Attribution uncertain</span>
      {row.uncertaintyReasons.map((reason) => (
        <span key={reason} className="pill pill-sm" title={reason} data-uncertainty-reason={reason}>
          {uncertaintyReasonLabel(reason)}
        </span>
      ))}
    </div>
  );
}

function ModelRow({ row, mode }: { row: ModelComparisonRow; mode: Snapshot['mode'] }) {
  const quota = quotaDeltaLabel(row.observedQuotaDelta, mode);
  const terminal = row.completedCount + row.failedCount + row.stoppedCount;
  return (
    <tr data-testid="model-comparison-row" data-provider={row.provider} data-model={row.model} data-task-type={row.taskType}>
      <td>
        <div className="mono" style={{ fontWeight: 600 }}>
          {row.provider}/{row.model}
        </div>
        <div className="eff-dim">task type: {row.taskType}</div>
      </td>
      <td className="col-num" title={`${row.runningCount} still running`}>
        {row.sampleSize}
        <div className="eff-dim">
          {row.completedCount} done · {row.failedCount} failed · {row.stoppedCount} stopped
        </div>
      </td>
      <td className="col-num">
        {row.successRate === null ? (
          <Na title="No terminal runs in this group yet.">—</Na>
        ) : (
          <span title={`${row.completedCount} of ${terminal} terminal runs completed`}>{formatPct(row.successRate)}</span>
        )}
      </td>
      <td className="col-num" title="Share of runs revived, auto-retried, rejected at acceptance, or observed on a different model.">
        {row.escalationRate === null ? <Na>—</Na> : formatPct(row.escalationRate)}
      </td>
      <td className="col-num">
        {row.medianWallTimeMs === null ? (
          <Na title="No wall time recorded in this group.">—</Na>
        ) : (
          <>
            {formatDuration(row.medianWallTimeMs)}
            <div className="eff-dim">p95 {formatDuration(row.p95WallTimeMs)}</div>
          </>
        )}
      </td>
      <td className="col-num">
        {row.medianTokens === null ? <Na title="No token totals reported in this group.">—</Na> : formatCompactNumber(row.medianTokens)}
      </td>
      <td className="col-num">
        {row.medianOutputTokensPerSec === null ? (
          <Na title="No verified, non-truncated throughput samples in this group.">—</Na>
        ) : (
          formatTokensPerSec(row.medianOutputTokensPerSec)
        )}
      </td>
      <td className="col-num">
        {row.reportedCostUsd === null ? (
          <Na title="No provider-reported cost in this group.">—</Na>
        ) : (
          <>
            {formatCost(row.reportedCostUsd)}
            <div className="eff-dim">estimate</div>
          </>
        )}
      </td>
      <td>
        <span className={`num eff-nowrap ${quota.unavailable ? 'eff-na-text' : ''}`} title={quota.title} data-testid="quota-delta">
          {quota.text}
        </span>
      </td>
      <td className="eff-col-uncertainty">
        <UncertaintyBadges row={row} />
      </td>
    </tr>
  );
}

function ModelRowCard({ row, mode }: { row: ModelComparisonRow; mode: Snapshot['mode'] }) {
  const quota = quotaDeltaLabel(row.observedQuotaDelta, mode);
  return (
    <article className="mobile-def-card" data-testid="model-comparison-card" data-provider={row.provider} data-model={row.model} data-task-type={row.taskType}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
        <strong className="mono">{row.provider}/{row.model}</strong>
        <span className="pill pill-sm">{row.taskType}</span>
      </div>
      <dl className="dl-grid">
        <dt>Sample n</dt>
        <dd className="num">
          {row.sampleSize} · {row.completedCount} done · {row.failedCount} failed · {row.stoppedCount} stopped · {row.runningCount} running
        </dd>
        <dt>Success</dt>
        <dd className="num">{row.successRate === null ? <Na title="No terminal runs in this group yet.">—</Na> : formatPct(row.successRate)}</dd>
        <dt>Escalation</dt>
        <dd className="num">{row.escalationRate === null ? '—' : formatPct(row.escalationRate)}</dd>
        <dt>Median / P95 duration</dt>
        <dd className="num">
          {row.medianWallTimeMs === null ? '—' : `${formatDuration(row.medianWallTimeMs)} · p95 ${formatDuration(row.p95WallTimeMs)}`}
        </dd>
        <dt>Median tokens</dt>
        <dd className="num">{row.medianTokens === null ? '—' : formatCompactNumber(row.medianTokens)}</dd>
        <dt>Median tok/s</dt>
        <dd className="num">{row.medianOutputTokensPerSec === null ? '—' : formatTokensPerSec(row.medianOutputTokensPerSec)}</dd>
        <dt>Reported cost</dt>
        <dd className="num">
          {row.reportedCostUsd === null ? '—' : formatCost(row.reportedCostUsd)} <span className="eff-dim">{COST_ESTIMATE_LABEL}</span>
        </dd>
        <dt>Observed quota delta</dt>
        <dd>
          <span className="num" title={quota.title}>{quota.text}</span>
        </dd>
      </dl>
      <UncertaintyBadges row={row} />
    </article>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Task rollup rows
// ---------------------------------------------------------------------------------------------------------------------

function TaskRow({ rollup, onJump }: { rollup: TaskEfficiencyRollup; onJump: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  const correlated = rollup.rollupStatus === 'correlated';
  const excluded = rollup.excludedAggregateRunIds.length;
  const exceeded = rollup.budgetEvaluations.filter((b) => b.status === 'exceeded').length;
  const warn = rollup.budgetEvaluations.filter((b) => b.status === 'warn').length;
  const statusClass =
    rollup.rollupStatus === 'correlated'
      ? 'mode-badge-local'
      : rollup.rollupStatus === 'project-root-not-configured'
        ? 'status-unknown'
        : 'status-stale';
  return (
    <tr
      data-testid={`eff-task-row-${rollup.taskId}`}
      data-project-id={rollup.projectId}
      data-status={rollup.rollupStatus}
    >
      <td>
        <div style={{ fontWeight: 600 }}>
          <span className="mono">{rollup.taskId}</span> <TaskStatusBadge status={rollup.taskStatus} compact />{' '}
          {rollup.taskPriority ? <PriorityBadge priority={rollup.taskPriority} compact /> : null}
        </div>
        <div className="eff-dim">{rollup.projectName}</div>
      </td>
      <td>
        <span className={`pill pill-sm ${statusClass}`}>{rollupStatusLabel(rollup.rollupStatus)}</span>
        <div className="eff-dim" title={rollupStatusDetail(rollup.rollupStatus)}>
          <span className="mono">{rollup.rollupStatus}</span>
        </div>
      </td>
      <td className="col-num">
        {correlated ? (
          <>
            <span title="Merged wall-clock intervals of the counted runs (overlaps counted once).">
              union {formatDuration(rollup.wallTimeUnionMs)}
            </span>
            <div className="eff-dim" title="Sum of individual wall times.">
              sum {formatDuration(rollup.wallTimeSumMs)}
            </div>
          </>
        ) : (
          '—'
        )}
      </td>
      <td className="col-num">
        {correlated ? (
          <>
            {formatCompactNumber(rollup.totalTokens)} total
            <div className="eff-dim">
              {rollup.countedRunIds.length} of {rollup.linkedRunIds.length} runs counted
            </div>
            {excluded > 0 ? (
              <div
                className="eff-excluded-note"
                data-testid="task-rollup-excluded-note"
                title={rollup.dedupNote ? formatReason(rollup.dedupNote) : undefined}
              >
                <span className="pill pill-sm status-stale">excluded workflow aggregate</span>:{' '}
                <span className="mono">{rollup.excludedAggregateRunIds.join(', ')}</span>
              </div>
            ) : null}
          </>
        ) : (
          '—'
        )}
      </td>
      <td className="col-num">
        {correlated ? formatKilo(rollup.maxContextPeak) : '—'}
        {correlated ? <div className="eff-dim">peak tokens</div> : null}
      </td>
      <td>
        {correlated ? (
          <div className="chip-list">
            {exceeded > 0 ? <span className="pill pill-sm status-failed">{exceeded} exceeded</span> : null}
            {warn > 0 ? <span className="pill pill-sm status-stale">{warn} warning</span> : null}
            {exceeded === 0 && warn === 0 ? <span>none</span> : null}
            <span className="eff-dim">{ADVISORY_ONLY_LABEL}</span>
          </div>
        ) : (
          '—'
        )}
      </td>
      <td className="col-num">
        {correlated ? (
          <>
            {rollup.anomalyCount} anomal{rollup.anomalyCount === 1 ? 'y' : 'ies'}
            {rollup.fixReviewCycleCount > 0 ? (
              <div className="eff-dim">{rollup.fixReviewCycleCount} fix/review cycle run{rollup.fixReviewCycleCount === 1 ? '' : 's'}</div>
            ) : null}
          </>
        ) : (
          '—'
        )}
      </td>
      <td>
        <button type="button" className="btn btn-sm" aria-label={`View task ${rollup.taskId} in Project DAG`} onClick={onJump}>
          View task
        </button>
      </td>
    </tr>
  );
}
