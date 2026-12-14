import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import type {
  BudgetsSnapshot,
  EfficiencyRecommendation,
  RepeatedToolFingerprint,
  RunEfficiencyRecord,
  RunV2,
  RuntimeCapability,
  SnapshotMode,
} from '../../shared/types.js';
import {
  bottleneckClass,
  budgetModeLabel,
  COST_ESTIMATE_LABEL,
  coverageDetail,
  coverageLabel,
  formatCost,
  formatDateTime,
  formatDuration,
  formatEventClock,
  formatInt,
  formatMsCompact,
  formatPct,
  formatReason,
  formatTokensPerSec,
  primaryBottleneckLabel,
  shortId,
  wallTimeSourceLabel,
} from '../lib/format.js';
import { RunStateBadge, StaleBadge, SummaryBlockView } from './StatusBadge.js';
import {
  BudgetStatusList,
  ContextGrowthChart,
  ContextMeter,
  Na,
  RecommendationCard,
  safeFingerprint,
  safeToolName,
  StallIndicatorBadge,
  TimingBreakdownBar,
} from './EfficiencyWidgets.js';

export type InspectorTab = 'activity' | 'details' | 'efficiency';

const INSPECTOR_TABS: readonly InspectorTab[] = ['activity', 'details', 'efficiency'];

/** Read-only PCC-007 efficiency context for the inspected run (metadata only, never raw args or prompts). */
export interface EfficiencyInspectorContext {
  /** False when the collector snapshot carries no `efficiency` section. */
  available: boolean;
  mode: SnapshotMode;
  record: RunEfficiencyRecord | null;
  recommendations: EfficiencyRecommendation[];
  capabilities: RuntimeCapability[];
  budgetsMode: BudgetsSnapshot['mode'] | null;
  contextWarnTokens: number | null;
  contextHighTokens: number | null;
}

const UNAVAILABLE_EFFICIENCY: EfficiencyInspectorContext = {
  available: false,
  mode: 'local',
  record: null,
  recommendations: [],
  capabilities: [],
  budgetsMode: null,
  contextWarnTokens: null,
  contextHighTokens: null,
};

export interface RunInspectorProps {
  run: RunV2 | null;
  runsById: Map<string, RunV2>;
  onJumpToRun: (runId: string) => void;
  eventSearchRef: RefObject<HTMLInputElement | null>;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
  /** Tab shown on mount. Defaults to `activity`; the default is never changed implicitly. */
  initialTab?: InspectorTab | null;
  efficiency?: EfficiencyInspectorContext;
}

function yesNoUnknown(value: boolean | null): string {
  if (value === null) return 'not comparable';
  return value ? 'yes' : 'no';
}

interface EfficiencySectionProps {
  rec: RunEfficiencyRecord;
  efficiency: EfficiencyInspectorContext;
}

function EfficiencyUnavailable({ efficiency }: { efficiency: EfficiencyInspectorContext }) {
  return (
    <div className="eff-inspector" data-testid="inspector-efficiency" data-state={efficiency.available ? 'missing' : 'unavailable'}>
      <div className="empty-card">
        <h3>{efficiency.available ? 'No efficiency record for this run' : 'Efficiency telemetry unavailable'}</h3>
        <p>
          {efficiency.available
            ? 'The snapshot lists no efficiency telemetry for this run. Nothing is inferred from other runs.'
            : 'The collector snapshot has no efficiency section. Timing, token throughput, context growth and soft budgets need a Contract v2 collector with efficiency analysis.'}
        </p>
      </div>
    </div>
  );
}

function TimingSection({ rec }: { rec: RunEfficiencyRecord }) {
  const t = rec.timing;
  const stream = t.streamStartLatencyMs;
  const coverageComplete = t.coverage === 'complete';
  return (
    <section className="detail-section" aria-label="Timing and bottleneck breakdown">
      <h3 className="detail-section-title">Timing &amp; Bottleneck Breakdown</h3>
      <div
        className={`notice-banner notice-banner-compact ${coverageComplete ? 'notice-banner-info' : 'notice-banner-warn'}`}
        data-testid="eff-coverage-notice"
        data-coverage={t.coverage}
      >
        <span>
          <strong>Coverage: {coverageLabel(t.coverage)}.</strong> {coverageDetail(t.coverage)}
          {t.coverageReason ? (
            <>
              {' '}Reason: <span className="mono">{t.coverageReason}</span>.
            </>
          ) : null}
        </span>
      </div>

      <TimingBreakdownBar timing={t} size="lg" legend="full" />

      <dl className="dl-grid">
        <dt>Wall time</dt>
        <dd className="num">
          <span data-testid="eff-wall-time">{formatMsCompact(t.wallTimeMs)}</span>
          {t.inProgress ? <span className="pill pill-sm status-running">in progress</span> : null}
          <span className="eff-dim">anchored to {wallTimeSourceLabel(t.wallTimeSource)}</span>
        </dd>

        <dt>Primary bottleneck</dt>
        <dd>
          <span className={`eff-bn ${bottleneckClass(t.primaryBottleneck)}`}>{primaryBottleneckLabel(t.primaryBottleneck)}</span>
        </dd>

        <dt>Tool exec sum</dt>
        <dd className="num">
          {formatMsCompact(t.toolExecutionSumMs)} · up to {t.maxParallelTools} parallel
        </dd>

        <dt>TTFT</dt>
        <dd className="num" data-testid="eff-ttft">
          {t.ttftMs === null ? (
            <span title={`Time to first token is unavailable: ${formatReason(t.ttftReason)}. It is never estimated.`}>
              Unavailable · {formatReason(t.ttftReason)}
            </span>
          ) : (
            formatMsCompact(t.ttftMs)
          )}
        </dd>

        <dt>Stream-start latency</dt>
        <dd className="num" data-testid="eff-stream-start">
          {stream.median === null ? (
            <Na title={`Stream-start latency unavailable: ${formatReason(stream.reason)}. Separate from TTFT.`}>
              Unavailable · {formatReason(stream.reason)}
            </Na>
          ) : (
            <>
              median {formatMsCompact(stream.median)} · p95 {formatMsCompact(stream.p95)} · n={stream.sampleCount}
            </>
          )}
        </dd>

        <dt>Output rate</dt>
        <dd className="num" data-testid="eff-tokens-per-sec">
          {t.outputTokensPerSec === null ? (
            <Na
              title={`Output tokens per second unavailable: ${formatReason(t.outputTokensPerSecReason)}. Computed only from verified, non-truncated assistant turns.`}
            >
              —
            </Na>
          ) : (
            formatTokensPerSec(t.outputTokensPerSec)
          )}
        </dd>

        <dt>Longest tool call</dt>
        <dd className="num">
          {t.longestToolCall ? (
            <>
              <span className="mono">{safeToolName(t.longestToolCall.tool)}</span>
              {' · '}
              {formatMsCompact(t.longestToolCall.durationMs)}
              {t.longestToolCall.isError ? <span className="pill pill-sm status-failed">error</span> : null}
            </>
          ) : (
            '—'
          )}
        </dd>

        <dt>Verified turns / tools</dt>
        <dd className="num">
          {t.verifiedAssistantTurns} assistant turns · {t.verifiedToolCalls} tool calls
        </dd>
      </dl>
    </section>
  );
}

function ModelSection({ rec }: { rec: RunEfficiencyRecord }) {
  const mp = rec.modelProfile;
  const cfg = mp.configured;
  const obs = mp.observed;
  return (
    <section className="detail-section" aria-label="Requested versus effective model and thinking">
      <h3 className="detail-section-title">Requested vs Effective Model &amp; Thinking</h3>
      <div className="eff-model-pair-wrap" data-testid="eff-model-profile">
        <div className="eff-model-pair">
          <div className="eff-model-col">
            <div className="eff-model-col-title">
              Configured
              <span
                className="pill pill-sm mono"
                title={cfg.source === 'status-step' ? 'Read from the recorded status step.' : 'Inherited from the run record or not reported; no launch-time value was recorded.'}
              >
                {cfg.source}
              </span>
            </div>
            <dl className="dl-grid">
              <dt>Requested</dt>
              <dd className="mono">{cfg.requestedModel ?? '—'}</dd>
              <dt>Launch</dt>
              <dd className="mono">{cfg.launchModel ?? '—'}</dd>
              <dt>Thinking</dt>
              <dd className="mono">
                {cfg.thinking ?? '—'}
                {cfg.thinkingCeiling ? <span className="eff-dim">ceiling {cfg.thinkingCeiling}</span> : null}
              </dd>
              <dt>Context</dt>
              <dd className="mono">{cfg.contextMode ?? '—'}</dd>
              <dt>Timeout</dt>
              <dd className="num">{cfg.timeoutMs !== null ? formatMsCompact(cfg.timeoutMs) : '—'}</dd>
              <dt>Deadline</dt>
              <dd className="num">{formatDateTime(cfg.deadlineAt)}</dd>
            </dl>
          </div>

          <div className="eff-model-col">
            <div className="eff-model-col-title">Observed</div>
            <dl className="dl-grid">
              <dt>Provider</dt>
              <dd className="mono">{obs.provider ?? 'unreported'}</dd>
              <dt>Model</dt>
              <dd className="mono">{obs.model ?? 'unreported'}</dd>
              <dt>Thinking</dt>
              <dd className="mono">{obs.thinkingLevel ?? 'unreported'}</dd>
              <dt>Model changed</dt>
              <dd className="num">{yesNoUnknown(obs.modelChanged)}</dd>
              <dt>Thinking diverged</dt>
              <dd className="num">{yesNoUnknown(obs.thinkingDiverged)}</dd>
            </dl>
          </div>
        </div>
      </div>
      {obs.thinkingCaveat ? (
        <div className="notice-banner notice-banner-warn notice-banner-compact" data-testid="thinking-caveat">
          <span>
            <strong>Thinking caveat:</strong> {obs.thinkingCaveat}
          </span>
        </div>
      ) : null}
      <p className="eff-note">
        Configured and observed values are reported separately. <span className="mono">off</span> is the requested
        thinking level, never proof that the provider skipped reasoning.
      </p>
    </section>
  );
}

function TokenMetrics({ tokens }: { tokens: RunEfficiencyRecord['tokensContext'] }) {
  return (
    <dl className="dl-grid">
      <dt>Input</dt>
      <dd className="num">{formatInt(tokens.inputTokens)}</dd>
      <dt>Output</dt>
      <dd className="num">{formatInt(tokens.outputTokens)}</dd>
      <dt>Cache read</dt>
      <dd className="num">{formatInt(tokens.cacheReadTokens)}</dd>
      <dt>Cache write</dt>
      <dd className="num">{formatInt(tokens.cacheWriteTokens)}</dd>
      <dt>Reasoning</dt>
      <dd className="num">
        {tokens.reasoningTokens === null ? <Na title="No reasoning-token usage was reported.">—</Na> : formatInt(tokens.reasoningTokens)}
      </dd>
      <dt>Cache hit rate</dt>
      <dd className="num">
        {tokens.cacheHitRate === null ? (
          <Na title="Cache hit rate needs both cache-read and input tokens; it is never estimated.">—</Na>
        ) : (
          formatPct(tokens.cacheHitRate)
        )}
      </dd>
      <dt>Reported total</dt>
      <dd className="num">{formatInt(tokens.totalTokens)}</dd>
      <dt>Reported cost</dt>
      <dd className="num">
        <span>{formatCost(tokens.reportedCost.totalUsd)}</span>
        <span className="eff-dim">{COST_ESTIMATE_LABEL} · source: {tokens.reportedCost.source}</span>
      </dd>
    </dl>
  );
}

function TokensSection({ rec, efficiency }: EfficiencySectionProps) {
  const tc = rec.tokensContext;
  return (
    <section className="detail-section" aria-label="Token throughput and context growth">
      <h3 className="detail-section-title">Token Throughput &amp; Context Growth</h3>
      <TokenMetrics tokens={tc} />
      <div>
        <div className="eff-sub-title">Context peak vs limit</div>
        <ContextMeter
          peakTokens={tc.contextWindowPeak}
          limitTokens={tc.contextLimit}
          warnTokens={efficiency.contextWarnTokens}
          highTokens={efficiency.contextHighTokens}
          utilizationPct={tc.contextUtilizationPct}
        />
      </div>
      <div>
        <div className="eff-sub-title">Context growth by turn</div>
        <ContextGrowthChart
          series={tc.contextGrowthSeries}
          warnTokens={efficiency.contextWarnTokens}
          highTokens={efficiency.contextHighTokens}
          truncated={tc.contextGrowthTruncated}
        />
      </div>
    </section>
  );
}

function BudgetsSection({ rec, efficiency }: EfficiencySectionProps) {
  const exceeded = rec.budgets.filter((b) => b.status === 'exceeded');
  return (
    <section className="detail-section" aria-label="Soft budgets">
      <h3 className="detail-section-title">Soft Budgets</h3>
      <div className="chip-list">
        <span className="pill pill-sm">{efficiency.budgetsMode ? budgetModeLabel(efficiency.budgetsMode) : 'Budget mode unreported'}</span>
        {exceeded.length > 0 ? (
          <span className="pill pill-sm status-failed">Exceeded: {exceeded.map((b) => b.metric).join(', ')}</span>
        ) : (
          <span className="pill pill-sm status-completed">No soft budget exceeded</span>
        )}
      </div>
      <BudgetStatusList budgets={rec.budgets} />
    </section>
  );
}

function fingerprintRepeatLabel(fp: RepeatedToolFingerprint): { text: string; className: string } {
  if (fp.count >= 6 || fp.errorCount >= 3) return { text: 'critical', className: 'status-failed' };
  if (fp.count >= 3) return { text: 'repeated', className: 'status-stale' };
  return { text: 'tracked', className: '' };
}

/** Tool name + 16-hex SHA-256 fingerprint only. Raw arguments never reach this table (see safeFingerprint). */
function FingerprintTable({ tools }: { tools: RepeatedToolFingerprint[] }) {
  if (tools.length === 0) {
    return (
      <p className="eff-na" style={{ margin: 0 }}>
        No tool call fingerprints tracked for this run.
      </p>
    );
  }
  const ordered = [...tools].sort((a, b) => b.count - a.count || a.argsFingerprint.localeCompare(b.argsFingerprint));
  return (
    <div className="table-wrap">
      <table className="data-table eff-fp-table" data-testid="repeated-tool-fingerprints">
        <caption className="sr-only">
          Tool call fingerprints: SHA-256 prefix of the tool name and canonical arguments. Raw arguments are
          discarded server-side and never leave the collector.
        </caption>
        <thead>
          <tr>
            <th scope="col">Tool</th>
            <th scope="col">Args fingerprint</th>
            <th scope="col" className="col-num">Count</th>
            <th scope="col" className="col-num">Errors</th>
            <th scope="col" className="col-num">Duration</th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((fp) => {
            const fingerprint = safeFingerprint(fp.argsFingerprint);
            const repeat = fingerprintRepeatLabel(fp);
            return (
              <tr key={`${fp.tool}:${fp.argsFingerprint}`} data-testid="repeated-tool-row" data-count={fp.count}>
                <td>
                  <span className="mono">{safeToolName(fp.tool)}</span>{' '}
                  <span className={`pill pill-sm ${repeat.className}`}>{repeat.text}</span>
                </td>
                <td
                  className={`mono num ${fingerprint.safe ? '' : 'eff-withheld'}`}
                  title="16-hex SHA-256 prefix of tool name + canonical arguments. Raw arguments are never stored or served."
                >
                  {fingerprint.text}
                </td>
                <td className="col-num">{fp.count}</td>
                <td className="col-num">{fp.errorCount}</td>
                <td className="col-num">{formatMsCompact(fp.totalDurationMs)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function StallSection({ rec, efficiency }: EfficiencySectionProps) {
  const stall = rec.stall;
  return (
    <section className="detail-section" aria-label="Stall, repeat and polling indicators">
      <h3 className="detail-section-title">Stall, Repeat &amp; Polling</h3>
      <div className="chip-list">
        <StallIndicatorBadge stall={stall} showHint />
        {stall.activityState ? <span className="pill pill-sm mono">activity: {stall.activityState}</span> : null}
      </div>
      <dl className="dl-grid">
        <dt>Assessment</dt>
        <dd>{stall.reason}</dd>
        <dt>Current tool</dt>
        <dd className="mono">{safeToolName(stall.currentTool)}</dd>
        <dt>Tool started</dt>
        <dd className="num">{formatDateTime(stall.currentToolStartedAt)}</dd>
        <dt>Last activity</dt>
        <dd className="num">{formatDateTime(stall.lastActivityAt)}</dd>
        <dt>Tool updates</dt>
        <dd className="num">{stall.toolUpdateCount}</dd>
        <dt>Stall threshold</dt>
        <dd className="num">{stall.thresholdMs > 0 ? formatMsCompact(stall.thresholdMs) : '—'}</dd>
        <dt>Poll calls</dt>
        <dd className="num" data-testid="eff-poll-count">
          {rec.pollCallCount}
          {rec.pollCallCount >= 6 ? <span className="pill pill-sm status-stale">Excessive polling</span> : null}
        </dd>
      </dl>

      <FingerprintTable tools={rec.repeatedTools} />

      {efficiency.recommendations.length > 0 ? (
        <div>
          <div className="eff-sub-title">Recommendations for this run ({efficiency.recommendations.length})</div>
          <div className="eff-rec-grid eff-rec-grid-inspector">
            {efficiency.recommendations.map((item) => (
              <RecommendationCard
                key={item.id}
                recommendation={item}
                capabilities={efficiency.capabilities}
                showRationale={false}
              />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function RunEfficiencyTab({ run, efficiency }: { run: RunV2; efficiency: EfficiencyInspectorContext }) {
  const rec = efficiency.record;
  if (!efficiency.available || !rec) return <EfficiencyUnavailable efficiency={efficiency} />;
  return (
    <div className="eff-inspector" data-testid="inspector-efficiency" data-run-id={run.id}>
      <div className="notice-banner notice-banner-info notice-banner-compact" data-testid="efficiency-privacy-banner">
        <span>
          <strong>Metadata only.</strong> Timing, token, context and budget telemetry derived from artifact
          timestamps and allowlisted fields. Tool arguments, command text, prompts and outputs are never read.
        </span>
      </div>
      <TimingSection rec={rec} />
      <ModelSection rec={rec} />
      <TokensSection rec={rec} efficiency={efficiency} />
      <BudgetsSection rec={rec} efficiency={efficiency} />
      <StallSection rec={rec} efficiency={efficiency} />
    </div>
  );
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

/** WAI-ARIA tabs: arrow keys move from the focused tab (falling back to the selected one); selection follows. */
function nextInspectorTab(key: string, selected: InspectorTab, focused: InspectorTab | undefined): InspectorTab | null {
  if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return null;
  const count = INSPECTOR_TABS.length;
  const from = focused && INSPECTOR_TABS.includes(focused) ? focused : selected;
  const idx = Math.max(0, INSPECTOR_TABS.indexOf(from));
  if (key === 'Home') return INSPECTOR_TABS[0];
  if (key === 'End') return INSPECTOR_TABS[count - 1];
  if (key === 'ArrowRight') return INSPECTOR_TABS[(idx + 1) % count];
  return INSPECTOR_TABS[(idx - 1 + count) % count];
}

function focusedInspectorTab(target: EventTarget | null): InspectorTab | undefined {
  const id = (target as HTMLElement | null)?.closest?.('[role="tab"]')?.id ?? '';
  return id.replace(/^inspector-tab-/, '') as InspectorTab | undefined;
}

interface InspectorTabBarProps {
  tab: InspectorTab;
  onSelect: (tab: InspectorTab) => void;
  tabRefs: RefObject<Map<InspectorTab, HTMLButtonElement>>;
  eventCount: number;
  efficiencyAlertCount: number;
}

const INSPECTOR_TAB_LABELS: Record<InspectorTab, string> = {
  activity: 'Activity',
  details: 'Details',
  efficiency: 'Efficiency',
};

function InspectorTabBar({ tab, onSelect, tabRefs, eventCount, efficiencyAlertCount }: InspectorTabBarProps) {
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = nextInspectorTab(e.key, tab, focusedInspectorTab(e.target));
    if (!next) return;
    e.preventDefault();
    onSelect(next);
    tabRefs.current.get(next)?.focus();
  };

  const badge = (id: InspectorTab): ReactNode => {
    if (id === 'activity') return <span className="nav-badge">{eventCount}</span>;
    if (id === 'efficiency' && efficiencyAlertCount > 0) {
      return (
        <span
          className="nav-badge"
          aria-label={`${efficiencyAlertCount} efficiency alert${efficiencyAlertCount === 1 ? '' : 's'}`}
        >
          {efficiencyAlertCount}
        </span>
      );
    }
    return null;
  };

  return (
    <div className="sub-tablist" role="tablist" aria-label="Run inspector sections" onKeyDown={handleKeyDown}>
      {INSPECTOR_TABS.map((id) => {
        const selected = tab === id;
        return (
          <button
            key={id}
            ref={(el) => {
              if (el) tabRefs.current.set(id, el);
              else tabRefs.current.delete(id);
            }}
            id={`inspector-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`inspector-panel-${id}`}
            tabIndex={selected ? 0 : -1}
            className="sub-tab"
            data-testid={`inspector-tab-${id}`}
            onClick={() => onSelect(id)}
          >
            <span>{INSPECTOR_TAB_LABELS[id]}</span>
            {badge(id)}
          </button>
        );
      })}
    </div>
  );
}

/** `onCloseDrawer` is only passed for the drawer instance, so the Close button exists there alone. */
function InspectorHeader({
  run,
  closeBtnRef,
  onCloseDrawer,
}: {
  run: RunV2;
  closeBtnRef: RefObject<HTMLButtonElement | null>;
  onCloseDrawer?: () => void;
}) {
  return (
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
        {onCloseDrawer ? (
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
  );
}

/** Keeps Tab/Shift+Tab inside the drawer panel; the close button stays the first focusable control. */
function trapDrawerFocus(e: ReactKeyboardEvent<HTMLDivElement>, panel: HTMLDivElement | null): void {
  if (!panel) return;
  const focusables = panel.querySelectorAll<HTMLElement>(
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

export function RunInspector({
  run,
  runsById,
  onJumpToRun,
  eventSearchRef,
  isDrawer = false,
  onCloseDrawer,
  initialTab = null,
  efficiency,
}: RunInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>(() => initialTab ?? 'activity');
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerPanelRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Map<InspectorTab, HTMLButtonElement>>(new Map());
  const efficiencyContext = efficiency ?? UNAVAILABLE_EFFICIENCY;

  useEffect(() => {
    if (isDrawer) closeBtnRef.current?.focus();
  }, [isDrawer]);

  const handleDrawerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isDrawer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onCloseDrawer?.();
      return;
    }
    if (e.key === 'Tab') trapDrawerFocus(e, drawerPanelRef.current);
  };

  const efficiencyAlertCount = useMemo(() => efficiencyContext.record?.anomalies.length ?? 0, [efficiencyContext]);

  const renderPanel = () => {
    if (!run) return null;
    if (tab === 'activity') return <EventActivityTab run={run} eventSearchRef={eventSearchRef} />;
    if (tab === 'details') return <RunDetailsTab run={run} runsById={runsById} onJumpToRun={onJumpToRun} />;
    return <RunEfficiencyTab run={run} efficiency={efficiencyContext} />;
  };

  const innerContent = !run ? (
    <div className="empty-card" style={{ height: '100%' }}>
      <h3>No run selected</h3>
      <p>Select a run from the list or execution graph to inspect its lifecycle events and Contract v2 metadata.</p>
    </div>
  ) : (
    <div className="inspector-root" data-testid="run-inspector">
      <InspectorHeader
        run={run}
        closeBtnRef={closeBtnRef}
        onCloseDrawer={isDrawer ? onCloseDrawer : undefined}
      />
      <InspectorTabBar
        tab={tab}
        onSelect={setTab}
        tabRefs={tabRefs}
        eventCount={run.events.length}
        efficiencyAlertCount={efficiencyAlertCount}
      />
      <div className="inspector-body" id={`inspector-panel-${tab}`} role="tabpanel" aria-labelledby={`inspector-tab-${tab}`}>
        {renderPanel()}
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
