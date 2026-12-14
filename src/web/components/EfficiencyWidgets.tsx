import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type {
  BudgetEvaluation,
  BudgetMetric,
  ContextGrowthPoint,
  EfficiencyAnomaly,
  EfficiencyRecommendation,
  RunEfficiencyRecord,
  RunStallAssessment,
  RunTimingBreakdown,
  RuntimeCapability,
  TaskEfficiencyRollup,
} from '../../shared/types.js';
import {
  ADVISORY_ONLY_LABEL,
  anomalyKindLabel,
  anomalySeverityClass,
  budgetMetricLabel,
  budgetSourceLabel,
  budgetStatusClass,
  budgetStatusLabel,
  COST_ESTIMATE_LABEL,
  formatCompactNumber,
  formatCost,
  formatKilo,
  formatMsCompact,
  formatPctPoints,
  formatReason,
  PROCEDURAL_FUTURE_LABEL,
  recommendationCategoryLabel,
  rollupStatusDetail,
  rollupStatusLabel,
  stallBadgeClass,
  stallStatusLabel,
  SUPPORTED_TODAY_LABEL,
} from '../lib/format.js';
import { PriorityBadge, TaskStatusBadge } from './StatusBadge.js';

// ---------------------------------------------------------------------------------------------------------------------
// PCC-007 reusable, strictly read-only efficiency widgets. Metadata only: tool names, counts, fingerprints,
// timestamps and aggregates. Raw arguments, command text, prompts and paths never reach these components.
// ---------------------------------------------------------------------------------------------------------------------

/** Privacy defence in depth: only a 16-hex SHA-256 prefix is ever rendered as a fingerprint. */
export const FINGERPRINT_RE = /^[0-9a-f]{16}$/;

export function safeFingerprint(value: string): { text: string; safe: boolean } {
  return FINGERPRINT_RE.test(value)
    ? { text: `sha256:${value}`, safe: true }
    : { text: 'withheld · unexpected fingerprint format', safe: false };
}

/** Tool identifiers are short names; anything longer is truncated rather than dumped. */
export function safeToolName(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length > 64 ? `${value.slice(0, 64)}…` : value;
}

function useMeasuredWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const next = el.getBoundingClientRect().width;
      setWidth((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export function Na({ title, children }: { title?: string | null; children?: ReactNode }) {
  return (
    <span className="eff-na" title={title ?? undefined}>{children ?? '—'}</span>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Timing breakdown (stacked proportion bar)
// ---------------------------------------------------------------------------------------------------------------------

export type TimingSegmentKey = 'inference' | 'tool' | 'retry-wait' | 'compaction' | 'idle' | 'unknown';

export interface TimingSegment {
  key: TimingSegmentKey;
  label: string;
  /** Width drawn in the stacked bar. Overlaps are clipped so the layers always sum to the wall time. */
  ms: number;
  /** Drawn share of wall time (0..100). */
  pct: number;
  /** Engine-measured active time for this category (it may overlap other categories). */
  rawMs: number | null;
  /** Engine share of wall time for this category, or null when it was not measured. */
  rawPct: number | null;
  clipped: boolean;
}

export interface TimingBreakdownModel {
  wallTimeMs: number | null;
  segments: TimingSegment[];
  /** True when active categories overlapped (or ran past the anchored span) and layers were clipped. */
  clipped: boolean;
}

export type TimingInput = Pick<
  RunTimingBreakdown,
  | 'wallTimeMs'
  | 'activeInferenceMs'
  | 'activeToolWallMs'
  | 'retryWaitMs'
  | 'compactionMs'
  | 'accountedMs'
  | 'idleOrCoordinationMs'
  | 'unknownMs'
  | 'shares'
> &
  Partial<Pick<RunTimingBreakdown, 'coverage' | 'coverageReason'>>;

const SEGMENT_ORDER: readonly TimingSegmentKey[] = [
  'inference',
  'tool',
  'retry-wait',
  'compaction',
  'idle',
  'unknown',
];

export const TIMING_SEGMENT_LABELS: Record<TimingSegmentKey, string> = {
  inference: 'Inference',
  tool: 'Tool execution',
  'retry-wait': 'Retry wait',
  compaction: 'Compaction',
  idle: 'Idle / coordination',
  unknown: 'Unknown',
};

type ActiveKey = 'tool' | 'inference' | 'retry-wait' | 'compaction';
const ACTIVE_KEYS: readonly ActiveKey[] = ['tool', 'inference', 'retry-wait', 'compaction'];
const isActiveKey = (key: TimingSegmentKey): key is ActiveKey =>
  (ACTIVE_KEYS as readonly string[]).includes(key);

const round1 = (n: number): number => Math.round(n * 10) / 10;

interface LayerAllocation {
  /** Drawn width per active category (ms). */
  drawn: Map<ActiveKey, number>;
  clipped: boolean;
  /** Accounted time left after allocation (defensive: a union never exceeds the sum of its parts). */
  residual: number;
}

/**
 * Distributes the accounted active union over the active categories, largest first so the primary category
 * is never clipped. Reports whether any category had to be clipped (overlap, or time past the anchored span).
 */
function allocateActiveLayers(rawActive: Record<ActiveKey, number | null>, activeTotal: number): LayerAllocation {
  let used = 0;
  let clipped = false;
  const drawn = new Map<ActiveKey, number>();
  const order = [...ACTIVE_KEYS].sort((x, y) => (rawActive[y] ?? 0) - (rawActive[x] ?? 0));
  for (const key of order) {
    const want = rawActive[key] ?? 0;
    const take = Math.min(want, Math.max(0, activeTotal - used));
    if (want - take > 0.5) clipped = true;
    drawn.set(key, take);
    used += take;
  }
  return { drawn, clipped, residual: Math.max(0, activeTotal - used) };
}

function clampToRoom(value: number, room: number): number {
  return Math.min(Math.max(value, 0), Math.max(room, 0));
}

/**
 * Partitions the wall time into drawable layers. The engine measures each category independently, so active
 * categories can overlap (e.g. a tool running inside an open assistant-message interval). The accounted union
 * (`accountedMs`) is the only exact total, so it is distributed over the active categories — largest first, so
 * the primary category is never clipped — and the clipping is disclosed instead of silently inflating the bar.
 */
export function buildTimingBreakdown(timing: TimingInput): TimingBreakdownModel {
  const wall = timing.wallTimeMs;
  if (wall == null || !Number.isFinite(wall) || wall <= 0) {
    return { wallTimeMs: wall, segments: [], clipped: false };
  }
  const rawOf: Record<TimingSegmentKey, number | null> = {
    inference: timing.activeInferenceMs,
    tool: timing.activeToolWallMs,
    'retry-wait': timing.retryWaitMs,
    compaction: timing.compactionMs,
    idle: timing.idleOrCoordinationMs,
    unknown: timing.unknownMs,
  };
  const rawPctOf: Record<TimingSegmentKey, number | null> = {
    inference: timing.shares.inferencePct,
    tool: timing.shares.toolPct,
    'retry-wait': timing.shares.retryWaitPct,
    compaction: timing.shares.compactionPct,
    idle: timing.shares.idleOrCoordinationPct,
    unknown: timing.shares.unknownPct,
  };
  const partsSum = ACTIVE_KEYS.reduce((acc, key) => acc + (rawOf[key] ?? 0), 0);
  const activeTotal = Math.min(wall, timing.accountedMs ?? partsSum);
  const { drawn, clipped, residual } = allocateActiveLayers(
    {
      tool: rawOf.tool,
      inference: rawOf.inference,
      'retry-wait': rawOf['retry-wait'],
      compaction: rawOf.compaction,
    },
    activeTotal,
  );
  const activeDrawn = ACTIVE_KEYS.reduce((acc, key) => acc + (drawn.get(key) ?? 0), 0);
  const idle = clampToRoom(rawOf.idle ?? 0, wall - activeDrawn);
  const unknown = clampToRoom((rawOf.unknown ?? 0) + residual, wall - activeDrawn - idle);
  const msOf: Record<TimingSegmentKey, number> = {
    inference: drawn.get('inference') ?? 0,
    tool: drawn.get('tool') ?? 0,
    'retry-wait': drawn.get('retry-wait') ?? 0,
    compaction: drawn.get('compaction') ?? 0,
    idle,
    unknown,
  };

  const segments: TimingSegment[] = SEGMENT_ORDER.map((key) => {
    const raw = rawOf[key];
    return {
      key,
      label: TIMING_SEGMENT_LABELS[key],
      ms: msOf[key],
      pct: round1((msOf[key] / wall) * 100),
      rawMs: raw,
      rawPct: rawPctOf[key],
      clipped: isActiveKey(key) && raw != null && msOf[key] + 0.5 < raw,
    };
  });
  return { wallTimeMs: wall, segments, clipped };
}

export interface TimingBreakdownBarProps {
  timing: TimingInput;
  size?: 'sm' | 'lg';
  legend?: 'present' | 'full' | 'none';
  className?: string;
}

export function TimingBreakdownBar({ timing, size = 'sm', legend = 'present', className }: TimingBreakdownBarProps) {
  const model = useMemo(() => buildTimingBreakdown(timing), [timing]);

  if (timing.wallTimeMs == null) {
    return (
      <div className={`eff-timing ${className ?? ''}`} data-testid="timing-breakdown" data-state="unavailable">
        <span className="eff-na" title={formatReason(('coverageReason' in timing ? timing.coverageReason : null))}>
          Timing unavailable · {formatReason('coverageReason' in timing ? timing.coverageReason : null)}
        </span>
      </div>
    );
  }
  if (model.segments.length === 0) {
    return (
      <div className={`eff-timing ${className ?? ''}`} data-testid="timing-breakdown" data-state="zero">
        <span className="eff-na" title="The anchored wall time is zero, so there is nothing to split.">
          Wall time 0ms · nothing to split
        </span>
      </div>
    );
  }

  const drawn = model.segments.filter((s) => s.ms > 0);
  const ariaLabel = [
    `Timing breakdown over ${formatMsCompact(model.wallTimeMs)} wall time:`,
    ...drawn.map((s) => `${s.label.toLowerCase()} ${formatPctPoints(s.pct, 1)}`),
    model.clipped ? 'Overlapping active categories were clipped to fit the wall time.' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const legendItems =
    legend === 'full'
      ? model.segments
      : model.segments.filter((s) => s.rawMs !== null || s.ms > 0);

  return (
    <div className={`eff-timing ${className ?? ''}`} data-testid="timing-breakdown" data-clipped={model.clipped}>
      <div
        className={`eff-timing-bar ${size === 'lg' ? 'eff-timing-bar-lg' : ''}`}
        role="img"
        aria-label={ariaLabel}
      >
        {drawn.map((seg) => (
          <span
            key={seg.key}
            className={`eff-seg eff-tone-${seg.key}`}
            style={{ width: `${seg.pct}%` }}
            title={`${seg.label}: ${formatMsCompact(seg.ms)} drawn (${formatPctPoints(seg.pct, 1)} of wall)`}
          />
        ))}
      </div>
      {legend === 'none' ? null : (
        <ul className="eff-legend" aria-label="Timing legend">
          {legendItems.map((seg) => (
            <li key={seg.key} className="eff-legend-item">
              <span className={`eff-swatch eff-tone-${seg.key}`} aria-hidden="true" />
              <span>
                {seg.label}{' '}
                <span className="num">
                  {seg.rawMs === null
                    ? 'not attributed'
                    : `${formatMsCompact(seg.rawMs)} · ${formatPctPoints(seg.rawPct, 1)}`}
                </span>
                {seg.clipped ? (
                  <span
                    className="eff-clip-mark"
                    title="This category overlapped another active category: the bar shows a clipped layer, the value is its own active time."
                  >
                    <span className="sr-only">(clipped in bar)</span>
                    ▼
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {model.clipped ? (
        <p
          className="eff-note eff-clip-note"
          data-testid="timing-clip-note"
          title="Active categories overlapped or ran past the anchored wall-time span; stacked layers are clipped to fit, the legend lists each category’s own active time."
        >
          {legend === 'none'
            ? '▼ overlapping active categories clipped to fit'
            : 'Active categories overlapped or ran past the anchored wall-time span; stacked layers are clipped to fit, the legend lists each category’s own active time.'}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Context meter (peak vs limit with 32k / 64k target markers)
// ---------------------------------------------------------------------------------------------------------------------

export interface ContextMeterProps {
  peakTokens: number | null;
  limitTokens?: number | null;
  warnTokens?: number | null;
  highTokens?: number | null;
  utilizationPct?: number | null;
  compact?: boolean;
}

export function contextLevel(
  peak: number,
  warnTokens: number | null | undefined,
  highTokens: number | null | undefined,
): 'ok' | 'warn' | 'high' {
  if (highTokens != null && highTokens > 0 && peak > highTokens) return 'high';
  if (warnTokens != null && warnTokens > 0 && peak >= warnTokens) return 'warn';
  return 'ok';
}

export function ContextMeter({
  peakTokens,
  limitTokens,
  warnTokens,
  highTokens,
  utilizationPct,
  compact = false,
}: ContextMeterProps) {
  if (peakTokens == null || !Number.isFinite(peakTokens) || peakTokens < 0) {
    return (
      <span className="eff-na" title="No context window peak was recorded for this run.">
        Context peak unavailable
      </span>
    );
  }
  const hasLimit = limitTokens != null && limitTokens > 0;
  const scale = hasLimit
    ? Math.max(limitTokens as number, peakTokens)
    : Math.max(peakTokens, (highTokens ?? 64_000) * 1.25);
  const fillPct = scale > 0 ? Math.min(100, (peakTokens / scale) * 100) : 0;
  const level = contextLevel(peakTokens, warnTokens, highTokens);
  let levelText: string;
  if (level === 'high') {
    levelText = `above the ${formatKilo(highTokens)} high target`;
  } else if (level === 'warn') {
    levelText = `at or above the ${formatKilo(warnTokens)} warn target`;
  } else if (warnTokens != null && warnTokens > 0) {
    levelText = `below the ${formatKilo(warnTokens)} warn target`;
  } else {
    levelText = 'no context targets configured';
  }
  // Peak meter percentage is always derived from peakTokens / limitTokens (never current-window utilization).
  void utilizationPct;
  const util = hasLimit && limitTokens ? round1((peakTokens / limitTokens) * 100) : null;

  const markers = [
    { key: 'warn', tokens: warnTokens, label: 'warn' },
    { key: 'high', tokens: highTokens, label: 'high' },
  ].filter(
    (m): m is { key: 'warn' | 'high'; tokens: number; label: string } =>
      m.tokens != null && m.tokens > 0 && m.tokens < scale * 0.985,
  );

  const ariaLabel = [
    `Context window peak ${formatKilo(peakTokens)} tokens`,
    hasLimit ? `of a ${formatKilo(limitTokens)} limit (${formatPctPoints(util, 1)})` : 'limit unreported',
    `${levelText}.`,
    ...markers.map((m) => `${formatKilo(m.tokens)} ${m.label} target marked at ${formatPctPoints((m.tokens / scale) * 100, 0)}.`),
  ].join(' ');

  return (
    <div className={`eff-ctx ${compact ? 'eff-ctx-compact' : ''}`} data-testid="context-meter" data-level={level}>
      <div className="eff-ctx-track" role="img" aria-label={ariaLabel}>
        <div className={`eff-ctx-fill eff-ctx-fill-${level}`} style={{ width: `${fillPct}%` }} />
        {markers.map((m) => (
          <span
            key={m.key}
            className={`eff-ctx-marker eff-ctx-marker-${m.key}`}
            style={{ left: `${(m.tokens / scale) * 100}%` }}
            aria-hidden="true"
          />
        ))}
      </div>
      <div className="eff-ctx-scale num" aria-hidden="true">
        <span className="eff-ctx-scale-start">0</span>
        {markers.map((m) => (
          <span key={m.key} className={`eff-ctx-scale-mid eff-ctx-marker-${m.key}-text`} style={{ left: `${(m.tokens / scale) * 100}%` }}>
            {formatKilo(m.tokens)}
          </span>
        ))}
        <span className="eff-ctx-scale-end">{hasLimit ? formatKilo(limitTokens) : formatKilo(scale)}</span>
      </div>
      <div className="eff-ctx-text num">
        peak {formatKilo(peakTokens)}
        {hasLimit ? ` / ${formatKilo(limitTokens)}` : ' · limit unreported'}
        {util === null ? '' : ` · ${formatPctPoints(util, 1)}`} · {levelText}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Context growth chart (inline SVG, CSP-safe: presentation attributes only, zero inline <style>/<script>)
// ---------------------------------------------------------------------------------------------------------------------

export interface ContextGrowthChartProps {
  series: ContextGrowthPoint[];
  warnTokens?: number | null;
  highTokens?: number | null;
  truncated?: boolean;
}

interface GrowthReference {
  key: 'warn' | 'high';
  tokens: number;
  label: string;
}

interface GrowthGeometry {
  W: number;
  H: number;
  PAD: { top: number; right: number; bottom: number; left: number };
  yMax: number;
  xAt: (index: number) => number;
  yAt: (value: number) => number;
  points: string[];
  areaPath: string;
  yTicks: number[];
  refs: GrowthReference[];
  peakIdx: number;
  crossWarn: number;
  crossHigh: number;
  lastIdx: number;
  showDots: boolean;
}

function niceCeil(value: number): number {
  if (!(value > 0)) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = 10 ** exp;
  const f = value / base;
  const NICE_STEPS: ReadonlyArray<readonly [number, number]> = [
    [1, 1],
    [2, 2],
    [2.5, 2.5],
    [5, 5],
  ];
  const step = NICE_STEPS.find(([max]) => f <= max);
  const nice = step ? step[1] : 10;
  return nice * base;
}

function hasTarget(value: number | null | undefined): value is number {
  return value != null && value > 0;
}

function firstIndexAt(series: ContextGrowthPoint[], predicate: (p: ContextGrowthPoint) => boolean): number {
  return series.findIndex(predicate);
}

/** Pixel geometry for the growth chart: x by turn index, y by context-window tokens, nice rounded y-max. */
function computeGrowthGeometry(
  series: ContextGrowthPoint[],
  measuredWidth: number,
  warnTokens: number | null | undefined,
  highTokens: number | null | undefined,
): GrowthGeometry {
  const W = measuredWidth > 0 ? Math.round(measuredWidth) : 600;
  const H = series.length > 24 ? 176 : 156;
  const PAD = { top: 16, right: 14, bottom: 24, left: 48 };
  const innerW = Math.max(10, W - PAD.left - PAD.right);
  const innerH = H - PAD.top - PAD.bottom;
  const lastIdx = series.length - 1;
  const firstTurn = series[0].turnIndex;
  const lastTurn = series[lastIdx].turnIndex;
  const span = lastTurn - firstTurn;
  const xAt = (i: number): number => {
    if (series.length <= 1) return PAD.left + innerW / 2;
    const ratio = span > 0 ? (series[i].turnIndex - firstTurn) / span : i / lastIdx;
    return PAD.left + ratio * innerW;
  };
  const maxWindow = series.reduce((m, p) => Math.max(m, p.windowTokens), 0);
  const yMax = niceCeil(Math.max(maxWindow, highTokens ?? 0, warnTokens ?? 0) * 1.06);
  const yAt = (value: number): number =>
    PAD.top + innerH - (Math.min(Math.max(value, 0), yMax) / yMax) * innerH;

  const points = series.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.windowTokens).toFixed(1)}`);
  const baseline = yAt(0);
  const areaPath = [
    `M ${xAt(0).toFixed(1)} ${baseline.toFixed(1)}`,
    ...points.map((pt) => `L ${pt}`),
    `L ${xAt(lastIdx).toFixed(1)} ${baseline.toFixed(1)}`,
    'Z',
  ].join(' ');

  let peakIdx = 0;
  series.forEach((p, i) => {
    if (p.windowTokens > series[peakIdx].windowTokens) peakIdx = i;
  });
  const candidates: Array<{ key: 'warn' | 'high'; tokens: number | null | undefined; label: string }> = [
    { key: 'warn', tokens: warnTokens, label: 'warn' },
    { key: 'high', tokens: highTokens, label: 'high' },
  ];
  const refs = candidates
    .filter((c) => hasTarget(c.tokens) && c.tokens < yMax)
    .map((c) => ({ key: c.key, tokens: c.tokens as number, label: c.label }));

  return {
    W,
    H,
    PAD,
    yMax,
    xAt,
    yAt,
    points,
    areaPath,
    yTicks: [0, yMax / 2, yMax],
    refs,
    peakIdx,
    crossWarn: hasTarget(warnTokens) ? firstIndexAt(series, (p) => p.windowTokens >= warnTokens) : -1,
    crossHigh: hasTarget(highTokens) ? firstIndexAt(series, (p) => p.windowTokens > highTokens) : -1,
    lastIdx,
    showDots: series.length <= 24,
  };
}

function crossingText(target: number | null | undefined, crossIdx: number, series: ContextGrowthPoint[], kind: string, verb: string): string {
  if (!hasTarget(target)) return '';
  return crossIdx >= 0
    ? `${verb} the ${formatKilo(target)} ${kind} target at turn ${series[crossIdx].turnIndex}`
    : `${verb === 'reaches' ? 'never reaches' : 'stays below'} the ${formatKilo(target)} ${kind} target`;
}

/** Visible + accessible numeric summary that never relies on the drawing alone. */
function growthSummary(
  series: ContextGrowthPoint[],
  geo: GrowthGeometry,
  warnTokens: number | null | undefined,
  highTokens: number | null | undefined,
  truncated: boolean,
): string {
  const last = series[geo.lastIdx];
  const peak = series[geo.peakIdx];
  return [
    `${series.length} point${series.length === 1 ? '' : 's'}`,
    `turn ${series[0].turnIndex} at ${formatKilo(series[0].windowTokens)} tokens → turn ${last.turnIndex} at ${formatKilo(last.windowTokens)} tokens`,
    `peak ${formatKilo(peak.windowTokens)} at turn ${peak.turnIndex}`,
    crossingText(warnTokens, geo.crossWarn, series, 'warn', 'reaches'),
    crossingText(highTokens, geo.crossHigh, series, 'high', 'crosses'),
    truncated ? 'series truncated to the most recent points' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function ContextGrowthChart({ series, warnTokens, highTokens, truncated = false }: ContextGrowthChartProps) {
  const [ref, measured] = useMeasuredWidth();

  if (series.length === 0) {
    return (
      <div ref={ref} className="eff-chart-wrap" data-testid="context-growth-chart" data-state="empty" data-points={0}>
        <p className="eff-na" style={{ margin: 0 }}>
          No context growth series recorded — no verified message-usage events with window tokens.
        </p>
      </div>
    );
  }

  const geo = computeGrowthGeometry(series, measured, warnTokens, highTokens);
  const { W, H, PAD, xAt, yAt, lastIdx } = geo;
  const summary = growthSummary(series, geo, warnTokens, highTokens, truncated);
  const refColor = (key: 'warn' | 'high'): string =>
    key === 'warn' ? 'var(--eff-retry)' : 'var(--eff-unknown)';

  return (
    <div className="eff-chart-wrap" data-testid="context-growth-chart" data-state="chart" data-points={series.length}>
      <div ref={ref} className="eff-chart-measure">
        <svg
          className="eff-chart"
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Context growth line chart. ${summary}.`}
        >
          {geo.yTicks.map((t) => (
            <g key={`y-${t}`}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={yAt(t)}
                y2={yAt(t)}
                stroke="var(--border-control)"
                strokeWidth={t === 0 ? 1.25 : 0.75}
              />
              <text x={PAD.left - 7} y={yAt(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--text-secondary)">
                {formatKilo(t)}
              </text>
            </g>
          ))}
          {geo.refs.map((r) => (
            <g key={`ref-${r.key}`}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={yAt(r.tokens)}
                y2={yAt(r.tokens)}
                stroke={refColor(r.key)}
                strokeWidth={1.25}
                strokeDasharray="5 3"
              />
              <text
                x={W - PAD.right - 2}
                y={yAt(r.tokens) + (r.key === 'warn' ? -4 : 11)}
                textAnchor="end"
                fontSize={10}
                fontWeight={600}
                fill={refColor(r.key)}
              >
                {formatKilo(r.tokens)} {r.label}
              </text>
            </g>
          ))}
          <path d={geo.areaPath} fill="var(--accent)" fillOpacity={0.14} />
          <polyline
            points={geo.points.join(' ')}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {geo.showDots
            ? series.map((p, i) => (
                <circle key={`dot-${i}`} cx={xAt(i)} cy={yAt(p.windowTokens)} r={2.4} fill="var(--accent)" />
              ))
            : null}
          <circle
            cx={xAt(lastIdx)}
            cy={yAt(series[lastIdx].windowTokens)}
            r={3.5}
            fill="var(--accent)"
            stroke="var(--bg-surface)"
            strokeWidth={1.5}
          />
          <text
            x={Math.min(xAt(lastIdx), W - PAD.right) - 7}
            y={Math.max(PAD.top + 10, yAt(series[lastIdx].windowTokens) - 7)}
            textAnchor="end"
            fontSize={10.5}
            fontWeight={700}
            fill="var(--text-primary)"
          >
            {formatKilo(series[lastIdx].windowTokens)}
          </text>
          <text x={PAD.left} y={H - 6} textAnchor="start" fontSize={10} fill="var(--text-secondary)">
            Turn {series[0].turnIndex}
          </text>
          {series.length > 1 ? (
            <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize={10} fill="var(--text-secondary)">
              Turn {series[lastIdx].turnIndex}
            </text>
          ) : null}
        </svg>
      </div>
      <p className="eff-chart-summary num">{summary}</p>
      <ul className="sr-only" aria-label="Context window tokens per turn">
        {series.map((p, i) => (
          <li key={`${p.turnIndex}-${i}`}>
            Turn {p.turnIndex}: {formatKilo(p.windowTokens)} tokens
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Soft budgets
// ---------------------------------------------------------------------------------------------------------------------

function formatBudgetValue(metric: BudgetMetric, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (metric === 'wallTimeMs') {
    if (Math.abs(value) < 1000) return `${Math.round(value)}ms`;
    return formatMsCompact(Math.abs(value));
  }
  return `${formatKilo(Math.abs(value))} tok`;
}

function formatBudgetRemaining(metric: BudgetMetric, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (Math.abs(value) < 1) return '0';
  const sign = value < 0 ? '−' : '+';
  if (metric === 'wallTimeMs') return `${sign}${formatMsCompact(Math.abs(value))}`;
  return `${sign}${formatKilo(Math.abs(value))} tok`;
}

export function BudgetStatusList({ budgets }: { budgets: BudgetEvaluation[] }) {
  if (budgets.length === 0) {
    return <p className="eff-na" style={{ margin: 0 }}>No soft budgets were evaluated for this scope.</p>;
  }
  const severityRank = { exceeded: 0, warn: 1, unavailable: 2, ok: 3 } as const;
  const ordered = [...budgets].sort((a, b) => severityRank[a.status] - severityRank[b.status]);
  return (
    <div className="eff-budgets" data-testid="budget-status-list">
      {ordered.map((b) => (
        <div key={`${b.scope}-${b.metric}`} className={`eff-budget eff-budget-${b.status}`} data-metric={b.metric}>
          <div className="eff-budget-head">
            <strong>{budgetMetricLabel(b.metric)}</strong>
            <span className={`pill pill-sm ${budgetStatusClass(b.status)}`}>{budgetStatusLabel(b.status)}</span>
            <span className="pill pill-sm">{b.enforced === false ? ADVISORY_ONLY_LABEL : 'Enforced'}</span>
          </div>
          <dl className="dl-grid eff-budget-dl">
            <dt>Observed</dt>
            <dd className="num">{formatBudgetValue(b.metric, b.observed)}</dd>
            <dt>Warn / soft</dt>
            <dd className="num">
              {formatBudgetValue(b.metric, b.warnThreshold)} / {formatBudgetValue(b.metric, b.softThreshold)}
            </dd>
            <dt>Remaining</dt>
            <dd className="num">
              {b.status === 'unavailable' ? '—' : formatBudgetRemaining(b.metric, b.remaining)}
            </dd>
            <dt>Utilization</dt>
            <dd className="num">{formatPctPoints(b.utilizationPct, 0)}</dd>
            <dt>Scope · source</dt>
            <dd>
              <span className="pill pill-sm">{b.scope}</span>
              <span className="pill pill-sm mono">{budgetSourceLabel(b.source)}</span>
            </dd>
            <dt>Reason</dt>
            <dd>{b.reason}</dd>
          </dl>
        </div>
      ))}
      <p className="eff-note">
        <strong>{ADVISORY_ONLY_LABEL}.</strong> Thresholds come from task &gt; role &gt; project &gt; default
        advisory rules and never gate, kill, steer or switch a run.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Stall, anomaly and capability badges
// ---------------------------------------------------------------------------------------------------------------------

export function StallIndicatorBadge({ stall, showHint = false }: { stall: RunStallAssessment; showHint?: boolean }) {
  const label = stallStatusLabel(stall.status);
  const hint =
    stall.status === 'active-long-running'
      ? 'Legitimate long-running tool with heartbeat updates — not a stall.'
      : stallIsAlertText(stall.status);
  return (
    <span
      className={`pill stall-badge ${stallBadgeClass(stall.status)}`}
      title={`${hint} ${stall.reason}`}
      data-testid="stall-badge"
      data-stall-status={stall.status}
    >
      {label}
      {showHint && stall.status === 'active-long-running' ? <span className="stall-badge-hint">· not a stall</span> : null}
    </span>
  );
}

function stallIsAlertText(status: RunStallAssessment['status']): string {
  switch (status) {
    case 'confirmed-stall':
      return 'Confirmed stall.';
    case 'stale-suspect':
      return 'Suspected stall: no recent activity beyond the stale threshold.';
    case 'terminal':
      return 'Run already reached a terminal state; no stall assessment applies.';
    case 'active':
      return 'Activity recorded within the stale threshold.';
    default:
      return 'No last-activity timestamp was recorded.';
  }
}

export function AnomalyPill({ anomaly }: { anomaly: EfficiencyAnomaly }) {
  return (
    <span
      className={`pill pill-sm ${anomalySeverityClass(anomaly.severity)}`}
      title={`${anomaly.detail} (severity: ${anomaly.severity})`}
      data-testid="anomaly-pill"
      data-kind={anomaly.kind}
    >
      {anomalyKindLabel(anomaly.kind)}
    </span>
  );
}

export function BudgetPills({ record, compact = true }: { record: RunEfficiencyRecord; compact?: boolean }) {
  const exceeded = record.budgets.filter((b) => b.status === 'exceeded');
  const warn = record.budgets.filter((b) => b.status === 'warn');
  const cls = compact ? 'pill-sm' : '';
  return (
    <>
      {exceeded.length > 0 ? (
        <span
          className={`pill ${cls} status-failed`}
          title={`Soft ${exceeded.map((b) => budgetMetricLabel(b.metric).toLowerCase()).join(', ')} budget exceeded. Advisory only · never enforced.`}
          data-testid="budget-pill-exceeded"
        >
          Budget exceeded
        </span>
      ) : null}
      {warn.length > 0 ? (
        <span
          className={`pill ${cls} status-stale`}
          title={`Soft ${warn.map((b) => budgetMetricLabel(b.metric).toLowerCase()).join(', ')} budget at or above the warn threshold. Advisory only · never enforced.`}
          data-testid="budget-pill-warn"
        >
          Budget warning
        </span>
      ) : null}
    </>
  );
}

export function CapabilityPill({ supportedToday, id }: { supportedToday: boolean; id?: string }) {
  return (
    <span
      className={`pill pill-sm ${supportedToday ? 'pill-accent' : 'status-stale'}`}
      title={
        supportedToday
          ? 'Verified in the runtime capability catalog for the anchored Pi / pi-subagents version.'
          : 'Not available as a runtime control today: procedural, or requires the separately approved control plane.'
      }
      data-testid="capability-pill"
      data-supported={supportedToday}
      data-capability-id={id}
    >
      {supportedToday ? SUPPORTED_TODAY_LABEL : PROCEDURAL_FUTURE_LABEL}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Recommendation card
// ---------------------------------------------------------------------------------------------------------------------

export interface RecommendationCardProps {
  recommendation: EfficiencyRecommendation;
  capabilities: RuntimeCapability[];
  onJumpToRun?: (runId: string, opener: HTMLElement | null) => void;
  onJumpToTask?: (taskId: string, opener: HTMLElement | null) => void;
  showRationale?: boolean;
}

export function RecommendationCard({
  recommendation,
  capabilities,
  onJumpToRun,
  onJumpToTask,
  showRationale = true,
}: RecommendationCardProps) {
  const capById = useMemo(() => new Map(capabilities.map((c) => [c.id, c])), [capabilities]);
  const runId = recommendation.runId;
  const taskId = recommendation.taskId;
  return (
    <article
      className="eff-rec-card"
      data-testid={`eff-rec-${recommendation.id}`}
      data-category={recommendation.category}
      data-priority={recommendation.priority}
      data-supported-today={recommendation.supportedToday}
    >
      <div className="eff-rec-head">
        <span className="pill pill-sm">{recommendationCategoryLabel(recommendation.category)}</span>
        <span
          className={`pill pill-sm ${
            recommendation.priority === 'high'
              ? 'status-failed'
              : recommendation.priority === 'medium'
                ? 'status-stale'
                : ''
          }`}
        >
          {recommendation.priority} priority
        </span>
        <CapabilityPill supportedToday={recommendation.supportedToday} />
      </div>
      <h3 className="eff-rec-title">{recommendation.title}</h3>
      <p className="eff-rec-action">{recommendation.action}</p>
      {showRationale ? <p className="eff-rec-rationale">{recommendation.rationale}</p> : null}
      <div>
        <div className="detail-section-title" style={{ marginBottom: '4px' }}>
          Requires ({recommendation.requiredCapabilities.length})
        </div>
        <ul className="eff-cap-list">
          {recommendation.requiredCapabilities.map((id) => {
            const cap = capById.get(id);
            return (
              <li key={id}>
                <span className="pill pill-sm mono">{id}</span>
                {cap ? (
                  <CapabilityPill supportedToday={cap.supported} id={id} />
                ) : (
                  <span className="pill pill-sm status-unknown" title="Not present in the verified runtime capability catalog.">
                    not in verified catalog
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {recommendation.runtimeLimitation ? (
        <p className="eff-limitation">
          <strong>Runtime limitation:</strong> {recommendation.runtimeLimitation}
        </p>
      ) : null}
      {onJumpToRun && runId ? (
        <div className="eff-rec-actions">
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Inspect run ${runId} efficiency`}
            onClick={(e) => onJumpToRun(runId, e.currentTarget)}
          >
            Inspect run <span className="mono">{runId}</span>
          </button>
          {onJumpToTask && taskId ? (
            <button
              type="button"
              className="btn btn-sm"
              aria-label={`View task ${taskId} in Project DAG`}
              onClick={(e) => onJumpToTask(taskId, e.currentTarget)}
            >
              View task <span className="mono">{taskId}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function capabilityRegistrySummary(capabilities: RuntimeCapability[]): {
  supported: number;
  unsupported: number;
} {
  let supported = 0;
  for (const c of capabilities) if (c.supported) supported++;
  return { supported, unsupported: capabilities.length - supported };
}

export function capabilityList(capabilities: RuntimeCapability[]): RuntimeCapability[] {
  const rank = { 'runtime-launch': 0, 'runtime-active': 1, 'procedural-only': 2, 'unsupported-in-pcc-v1': 3 } as const;
  return [...capabilities].sort(
    (a, b) => rank[a.scope] - rank[b.scope] || a.label.localeCompare(b.label),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Task efficiency rollup facts (shared by the Efficiency view cards and the Project DAG task sidebar)
// ---------------------------------------------------------------------------------------------------------------------

export function TaskRollupFacts({ rollup, compact = false }: { rollup: TaskEfficiencyRollup; compact?: boolean }) {
  const correlated = rollup.rollupStatus === 'correlated';
  const excludedCount = rollup.excludedAggregateRunIds.length;
  const exceeded = rollup.budgetEvaluations.filter((b) => b.status === 'exceeded').length;
  const warn = rollup.budgetEvaluations.filter((b) => b.status === 'warn').length;

  if (!correlated) {
    return (
      <div className="eff-rollup-state" data-testid="task-rollup-state" data-status={rollup.rollupStatus}>
        <span className={`pill pill-sm ${rollup.rollupStatus === 'project-root-not-configured' ? 'status-unknown' : 'status-stale'}`}>
          {rollupStatusLabel(rollup.rollupStatus)}
        </span>
        <p className="eff-note" style={{ margin: 0 }}>{rollupStatusDetail(rollup.rollupStatus)}</p>
      </div>
    );
  }

  return (
    <div className={`eff-rollup-facts ${compact ? 'eff-rollup-facts-compact' : ''}`} data-testid="task-rollup-facts" data-status={rollup.rollupStatus}>
      <dl className="dl-grid">
        {!compact ? (
          <>
            <dt>Task</dt>
            <dd>
              <span className="mono" style={{ fontWeight: 600 }}>{rollup.taskId}</span>
              <TaskStatusBadge status={rollup.taskStatus} compact />
              {rollup.taskPriority ? <PriorityBadge priority={rollup.taskPriority} compact /> : null}
            </dd>
            <dt>Project</dt>
            <dd>{rollup.projectName}</dd>
            <dt>Missions</dt>
            <dd className="mono">{rollup.missionIds.length > 0 ? rollup.missionIds.join(', ') : '—'}</dd>
          </>
        ) : null}

        <dt>Wall time · union vs sum</dt>
        <dd className="num" data-testid="task-rollup-wall">
          {rollup.wallTimeUnionMs === null ? (
            '—'
          ) : (
            <>
              <span title="Merged wall-clock intervals of the counted runs (overlaps counted once).">
                union {formatMsCompact(rollup.wallTimeUnionMs)}
              </span>
              {' · '}
              <span title="Sum of individual wall times; overlaps are counted per run.">
                sum {formatMsCompact(rollup.wallTimeSumMs)}
              </span>
            </>
          )}
        </dd>

        <dt>Runs counted</dt>
        <dd className="num">
          {rollup.countedRunIds.length} of {rollup.linkedRunIds.length} linked
          {excludedCount > 0 ? (
            <span
              className="pill pill-sm status-stale"
              data-testid="task-rollup-excluded"
              title={rollup.dedupNote ? formatReason(rollup.dedupNote) : undefined}
            >
              {excludedCount} excluded aggregate{excludedCount === 1 ? '' : 's'}
            </span>
          ) : null}
        </dd>

        {excludedCount > 0 ? (
          <>
            <dt>Excluded aggregate</dt>
            <dd>
              <span className="mono">{rollup.excludedAggregateRunIds.join(', ')}</span>
              <span className="eff-dim">{rollup.dedupNote ? formatReason(rollup.dedupNote) : 'covered by live children'}</span>
            </dd>
          </>
        ) : null}

        {!compact ? (
          <>
            <dt>Active split</dt>
            <dd className="num">
              inference {formatMsCompact(rollup.activeInferenceMs)} · tool {formatMsCompact(rollup.activeToolWallMs)} · retry{' '}
              {formatMsCompact(rollup.retryWaitMs)} · idle {formatMsCompact(rollup.idleOrCoordinationMs)} · unknown{' '}
              {formatMsCompact(rollup.unknownMs)}
            </dd>
            <dt>Tokens · deduped</dt>
            <dd className="num">
              total {formatCompactNumber(rollup.totalTokens)} · input {formatCompactNumber(rollup.inputTokens)} · output{' '}
              {formatCompactNumber(rollup.outputTokens)} · cache read {formatCompactNumber(rollup.cacheReadTokens)}
            </dd>
            <dt>Reported cost</dt>
            <dd className="num">
              {formatCost(rollup.reportedCostUsd)} <span className="eff-dim">{COST_ESTIMATE_LABEL}</span>
            </dd>
          </>
        ) : (
          <>
            <dt>Tokens · deduped</dt>
            <dd className="num">{formatCompactNumber(rollup.totalTokens)}</dd>
          </>
        )}

        <dt>Max context peak</dt>
        <dd className="num">{formatKilo(rollup.maxContextPeak)}</dd>

        <dt>Budget alerts</dt>
        <dd className="num">
          {exceeded > 0 ? <span className="pill pill-sm status-failed">{exceeded} exceeded</span> : null}
          {warn > 0 ? <span className="pill pill-sm status-stale">{warn} warning</span> : null}
          {exceeded === 0 && warn === 0 ? <span>none</span> : null}
          <span className="eff-dim">{ADVISORY_ONLY_LABEL}</span>
        </dd>

        <dt>Anomalies</dt>
        <dd className="num">
          {rollup.anomalyCount}
          {rollup.fixReviewCycleCount > 0 ? (
            <span className="pill pill-sm status-stale">{rollup.fixReviewCycleCount} fix/review cycle run{rollup.fixReviewCycleCount === 1 ? '' : 's'}</span>
          ) : null}
        </dd>
      </dl>
    </div>
  );
}
