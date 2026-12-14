import { useMemo, useState } from 'react';
import type { RunV2, Snapshot } from '../../shared/types.js';
import {
  formatCompactNumber,
  formatCost,
  formatDuration,
  formatInt,
} from '../lib/format.js';
import { QuotaCard, RunStateBadge } from '../components/StatusBadge.js';

export interface UsageViewProps {
  snapshot: Snapshot;
  runs: RunV2[];
  onInspectRunInOverview: (runId: string) => void;
  /** Opens the read-only Efficiency view (shortcut 6). */
  onOpenEfficiencyView?: () => void;
}

type GroupBy = 'model' | 'agent' | 'thinking' | 'run';

interface AggRow {
  key: string;
  runs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  maxWindowPeak: number | null;
  costUsd: number | null;
  durationMs: number | null;
}

function addNullable(a: number | null, b: number | null | undefined): number | null {
  if (b == null) return a;
  return (a ?? 0) + b;
}

function maxNullable(a: number | null, b: number | null | undefined): number | null {
  if (b == null) return a;
  return a == null ? b : Math.max(a, b);
}

export function UsageView({
  snapshot,
  runs,
  onInspectRunInOverview,
  onOpenEfficiencyView,
}: UsageViewProps) {
  const [groupBy, setGroupBy] = useState<GroupBy>('model');

  const breakdown = useMemo(() => {
    let inputSum = 0;
    let outputSum = 0;
    let hasBreakdown = false;
    let totalReported = 0;
    let hasTotal = false;
    let maxPeak: number | null = null;

    for (const run of runs) {
      if (run.tokens !== null) {
        totalReported += run.tokens;
        hasTotal = true;
      }
      if (run.tokenBreakdown) {
        if (run.tokenBreakdown.input !== null) {
          inputSum += run.tokenBreakdown.input;
          hasBreakdown = true;
        }
        if (run.tokenBreakdown.output !== null) {
          outputSum += run.tokenBreakdown.output;
          hasBreakdown = true;
        }
        maxPeak = maxNullable(maxPeak, run.tokenBreakdown.windowPeak);
      }
    }

    const ioTotal = inputSum + outputSum;
    const inputPct = ioTotal > 0 ? Math.round((inputSum / ioTotal) * 100) : 0;
    const outputPct = ioTotal > 0 ? 100 - inputPct : 0;

    return {
      inputSum,
      outputSum,
      hasBreakdown,
      totalReported,
      hasTotal,
      maxPeak,
      inputPct,
      outputPct,
    };
  }, [runs]);

  const groupedRows = useMemo<AggRow[]>(() => {
    if (groupBy === 'run') return [];
    const map = new Map<string, AggRow>();
    for (const run of runs) {
      const key =
        groupBy === 'model'
          ? run.model ?? 'Unreported'
          : groupBy === 'agent'
            ? run.agent || 'Unknown agent'
            : run.thinking ?? 'Unreported';
      const cur = map.get(key) ?? {
        key,
        runs: 0,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        maxWindowPeak: null,
        costUsd: null,
        durationMs: null,
      };
      cur.runs += 1;
      cur.inputTokens = addNullable(cur.inputTokens, run.tokenBreakdown?.input);
      cur.outputTokens = addNullable(cur.outputTokens, run.tokenBreakdown?.output);
      cur.totalTokens = addNullable(cur.totalTokens, run.tokens);
      cur.maxWindowPeak = maxNullable(cur.maxWindowPeak, run.tokenBreakdown?.windowPeak);
      cur.costUsd = addNullable(cur.costUsd, run.cost?.costUsd);
      cur.durationMs = addNullable(cur.durationMs, run.durationMs);
      map.set(key, cur);
    }
    return [...map.values()].sort(
      (a, b) => (b.totalTokens ?? -1) - (a.totalTokens ?? -1) || a.key.localeCompare(b.key),
    );
  }, [groupBy, runs]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="view-usage">
      <div className="page-header">
        <div>
          <h1 className="page-title">Token usage & reported cost</h1>
          <p className="page-subtitle">
            Aggregated provider-reported token and cost metadata across {runs.length} filtered runs.
          </p>
        </div>
      </div>

      <div className="notice-banner notice-banner-info" data-testid="usage-disclaimer">
        <span>
          <strong>Provider-reported metadata only — not billing data.</strong> Missing token or cost fields remain unknown (—). Nested or aggregate runs may overlap and double-count totals.
        </span>
      </div>

      {snapshot.efficiency && onOpenEfficiencyView ? (
        <div className="notice-banner notice-banner-info eff-callout" data-testid="usage-efficiency-callout">
          <span>
            <strong>Where did the time and tokens go?</strong> The Efficiency view adds workflow-deduplicated model
            outcomes, attribution-uncertainty flags (overlapping sessions, quota resets, small samples), soft budget
            alerts and bottleneck attribution for the same runs.
          </span>
          <button type="button" className="btn btn-sm" onClick={onOpenEfficiencyView}>
            Open Efficiency view
          </button>
        </div>
      ) : null}

      <div className="usage-top-grid">
        <section className="card" aria-label="Token breakdown summary">
          <div className="card-header">
            <h2 className="card-title">Token Breakdown</h2>
            <span className="pill pill-sm num">
              Peak context: {formatCompactNumber(breakdown.maxPeak)}
            </span>
          </div>
          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {breakdown.hasBreakdown ? (
              <>
                <div className="meter-track" aria-label={`Input ${breakdown.inputPct} percent, output ${breakdown.outputPct} percent`}>
                  <div className="meter-fill-input" style={{ width: `${breakdown.inputPct}%` }} />
                  <div className="meter-fill-output" style={{ width: `${breakdown.outputPct}%` }} />
                </div>
                <div className="meter-legend">
                  <span>
                    <span className="swatch" style={{ background: 'var(--status-running-border)' }} />
                    Input: <strong className="num">{formatInt(breakdown.inputSum)}</strong> ({breakdown.inputPct}%)
                  </span>
                  <span>
                    <span className="swatch" style={{ background: 'var(--status-completed-border)' }} />
                    Output: <strong className="num">{formatInt(breakdown.outputSum)}</strong> ({breakdown.outputPct}%)
                  </span>
                  <span>
                    Reported Total:{' '}
                    <strong className="num">
                      {breakdown.hasTotal ? formatInt(breakdown.totalReported) : '—'}
                    </strong>
                  </span>
                </div>
              </>
            ) : (
              <div className="empty-card" style={{ padding: '20px' }}>
                <p>No token breakdown reported in current runs.</p>
              </div>
            )}
          </div>
        </section>

        <QuotaCard quota={snapshot.quota} mode={snapshot.mode} />
      </div>

      <section className="card" aria-label="Usage breakdown table">
        <div className="card-header">
          <h2 className="card-title">Usage Breakdown</h2>
          <div className="chip-list" role="group" aria-label="Group usage by">
            {(
              [
                ['model', 'By Model'],
                ['agent', 'By Agent'],
                ['thinking', 'By Thinking'],
                ['run', 'Per Run'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`btn btn-sm ${groupBy === key ? 'btn-active' : ''}`}
                aria-pressed={groupBy === key}
                onClick={() => setGroupBy(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="card-body" style={{ padding: 0 }}>
          {runs.length === 0 ? (
            <div className="empty-card">
              <h3>No runs in current filter</h3>
              <p>Usage metrics will appear once runs are discovered.</p>
            </div>
          ) : groupBy === 'run' ? (
            <>
              <div className="table-wrap desktop-table-only">
                <table className="data-table">
                  <caption className="sr-only">Per-run token and cost usage</caption>
                  <thead>
                    <tr>
                      <th scope="col">Run / Agent</th>
                      <th scope="col">State</th>
                      <th scope="col">Model / Thinking</th>
                      <th scope="col" className="col-num">Input</th>
                      <th scope="col" className="col-num">Output</th>
                      <th scope="col" className="col-num">Total</th>
                      <th scope="col" className="col-num">Window Peak</th>
                      <th scope="col" className="col-num">Reported Cost</th>
                      <th scope="col" className="col-num">Duration</th>
                      <th scope="col">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((run) => (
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
                        <td className="mono">
                          <div>{run.model ?? '—'}</div>
                          <div style={{ fontSize: 'var(--text-2xs)', color: 'var(--text-muted)' }}>
                            thinking: {run.thinking ?? '—'}
                          </div>
                        </td>
                        <td className="col-num">{formatInt(run.tokenBreakdown?.input)}</td>
                        <td className="col-num">{formatInt(run.tokenBreakdown?.output)}</td>
                        <td className="col-num">{formatInt(run.tokens)}</td>
                        <td className="col-num">{formatInt(run.tokenBreakdown?.windowPeak)}</td>
                        <td className="col-num">{formatCost(run.cost?.costUsd)}</td>
                        <td className="col-num">{formatDuration(run.durationMs)}</td>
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

              <div className="mobile-cards" style={{ padding: '12px' }}>
                {runs.map((run) => (
                  <article key={run.id} className="mobile-def-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <strong>{run.agent}</strong>
                      <RunStateBadge state={run.state} compact />
                    </div>
                    <dl className="dl-grid">
                      <dt>Model</dt>
                      <dd className="mono">{run.model ?? '—'}</dd>
                      <dt>Total Tokens</dt>
                      <dd className="num">{formatInt(run.tokens)}</dd>
                      <dt>Reported Cost</dt>
                      <dd className="num">{formatCost(run.cost?.costUsd)}</dd>
                    </dl>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onInspectRunInOverview(run.id)}
                    >
                      Inspect
                    </button>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="table-wrap desktop-table-only">
                <table className="data-table">
                  <caption className="sr-only">Grouped usage summary</caption>
                  <thead>
                    <tr>
                      <th scope="col">Group ({groupBy})</th>
                      <th scope="col" className="col-num">Runs</th>
                      <th scope="col" className="col-num">Input Tokens</th>
                      <th scope="col" className="col-num">Output Tokens</th>
                      <th scope="col" className="col-num">Total Tokens</th>
                      <th scope="col" className="col-num">Max Window Peak</th>
                      <th scope="col" className="col-num">Reported Cost</th>
                      <th scope="col" className="col-num">Total Duration</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupedRows.map((row) => (
                      <tr key={row.key}>
                        <td className={groupBy === 'agent' ? '' : 'mono'} style={{ fontWeight: 600 }}>
                          {row.key}
                        </td>
                        <td className="col-num">{row.runs}</td>
                        <td className="col-num">{formatInt(row.inputTokens)}</td>
                        <td className="col-num">{formatInt(row.outputTokens)}</td>
                        <td className="col-num">{formatInt(row.totalTokens)}</td>
                        <td className="col-num">{formatInt(row.maxWindowPeak)}</td>
                        <td className="col-num">{formatCost(row.costUsd)}</td>
                        <td className="col-num">{formatDuration(row.durationMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mobile-cards" style={{ padding: '12px' }}>
                {groupedRows.map((row) => (
                  <article key={row.key} className="mobile-def-card">
                    <strong className={groupBy === 'agent' ? '' : 'mono'}>{row.key}</strong>
                    <dl className="dl-grid">
                      <dt>Runs</dt>
                      <dd className="num">{row.runs}</dd>
                      <dt>Total Tokens</dt>
                      <dd className="num">{formatInt(row.totalTokens)}</dd>
                      <dt>Reported Cost</dt>
                      <dd className="num">{formatCost(row.costUsd)}</dd>
                      <dt>Duration</dt>
                      <dd className="num">{formatDuration(row.durationMs)}</dd>
                    </dl>
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
