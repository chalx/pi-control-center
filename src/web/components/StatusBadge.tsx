import type {
  QuotaInfo,
  RunState,
  SnapshotMode,
  SummaryBlock,
} from '../../shared/types.js';
import { tokenizeRedactedText } from '../lib/format.js';

export function StatusIcon({ state }: { state: RunState }) {
  switch (state) {
    case 'running':
      return (
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          aria-hidden="true"
          className="status-icon-pulse"
        >
          <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.45" />
          <circle cx="6" cy="6" r="2.5" fill="currentColor" />
        </svg>
      );
    case 'completed':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M2.5 6.3 5 8.8 9.6 3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'failed':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M3.2 3.2 8.8 8.8M8.8 3.2 3.2 8.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'stopped':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <rect x="3" y="3" width="6" height="6" rx="1" fill="currentColor" />
        </svg>
      );
    case 'waiting':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M6 3.5v2.7l1.8 1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case 'paused':
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <rect x="3.2" y="2.8" width="2" height="6.4" rx="0.6" fill="currentColor" />
          <rect x="6.8" y="2.8" width="2" height="6.4" rx="0.6" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.5" />
          <text x="6" y="8.6" textAnchor="middle" fontSize="7" fill="currentColor" fontWeight="700">
            ?
          </text>
        </svg>
      );
  }
}

export function StaleIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M6 1.6 10.8 10H1.2L6 1.6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M6 4.7v2.3M6 8.5h.01" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function RunStateBadge({
  state,
  compact = false,
}: {
  state: RunState;
  compact?: boolean;
}) {
  return (
    <span className={`pill ${compact ? 'pill-sm' : ''} status-${state}`}>
      <StatusIcon state={state} />
      <span>{state}</span>
    </span>
  );
}

export function StaleBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      className={`pill ${compact ? 'pill-sm' : ''} status-stale`}
      title="Running artifact lastUpdate is older than 120 seconds. State is reported honestly and never turned into stopped."
    >
      <StaleIcon />
      <span>{compact ? 'Stale' : 'Stale (>2m)'}</span>
    </span>
  );
}

export function ModeBadge({ mode }: { mode: SnapshotMode }) {
  if (mode === 'demo') {
    return (
      <span className="pill mode-badge-demo" data-testid="mode-badge">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M6 5.2v3.1M6 3.5h.01" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span>DEMO · SYNTHETIC</span>
      </span>
    );
  }
  return (
    <span className="pill mode-badge-local" data-testid="mode-badge">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <rect x="2.5" y="5.5" width="7" height="4.8" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M4 5.5V4a2 2 0 1 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </svg>
      <span>LOCAL · READ-ONLY</span>
    </span>
  );
}

export function RedactedText({ text }: { text: string }) {
  const segments = tokenizeRedactedText(text);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.redacted ? (
          <span key={idx} className="redact-token">
            {seg.text}
          </span>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function SummaryBlockView({ summary }: { summary: SummaryBlock }) {
  if (summary.status === 'withheld') {
    return (
      <div className="summary-box" data-testid="summary-withheld">
        <div>
          <span className="pill pill-sm">Withheld</span>{' '}
          <span className="mono">{summary.reason ?? 'summaries-disabled'}</span>
        </div>
        <div>Launch the local CLI with <span className="mono">--summaries</span> to inspect redacted task/label metadata.</div>
      </div>
    );
  }

  if (summary.status === 'unavailable') {
    return (
      <div className="summary-box" data-testid="summary-unavailable">
        <div>
          <span className="pill pill-sm">Unavailable</span>{' '}
          {summary.reason ? <span className="mono">{summary.reason}</span> : null}
        </div>
        <div>No source summary text was recorded for this item.</div>
      </div>
    );
  }

  const entries = Object.entries(summary.fields);
  return (
    <div className="summary-box" data-testid="summary-available">
      <div>
        <span className="pill pill-sm status-stale">Opt-in · Redacted</span>
      </div>
      {entries.length === 0 ? (
        <div>No redacted fields present.</div>
      ) : (
        entries.map(([key, value]) => (
          <div key={key}>
            <div className="summary-field-label">{key}</div>
            <div className="summary-field-text">
              <RedactedText text={value} />
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export function QuotaCard({
  quota,
  mode,
}: {
  quota: QuotaInfo | null;
  mode: SnapshotMode;
}) {
  if (!quota) {
    return (
      <section className="card" aria-label="Ollama Quota" data-testid="quota-card">
        <div className="card-header">
          <h2 className="card-title">Ollama Quota</h2>
          <span className="pill pill-sm">Not connected · Pending PCC-005</span>
        </div>
        <div className="card-body">
          <p className="page-subtitle" style={{ marginTop: 0, marginBottom: '12px' }}>
            Server-side Ollama balance adapter ships in PCC-005. No quota percentages or dollar values are estimated.
          </p>
          <dl className="dl-grid">
            <dt>Session Window</dt>
            <dd className="num">—</dd>
            <dt>Weekly Window</dt>
            <dd className="num">—</dd>
            <dt>Purchased Credit</dt>
            <dd className="num">—</dd>
          </dl>
        </div>
      </section>
    );
  }

  const sessionPct = Math.max(0, Math.min(100, quota.sessionUsedPercent));
  const weeklyPct = Math.max(0, Math.min(100, quota.weeklyUsedPercent));

  return (
    <section className="card" aria-label="Ollama Quota" data-testid="quota-card">
      <div className="card-header">
        <h2 className="card-title">Ollama Quota</h2>
        <span className={`pill pill-sm ${mode === 'demo' ? 'mode-badge-demo' : 'mode-badge-local'}`}>
          {mode === 'demo' ? 'Demo quota · Synthetic' : `Source: ${quota.source}`}
        </span>
      </div>
      <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-xs)', marginBottom: '4px' }}>
            <span>Session Used</span>
            <strong className="num">{quota.sessionUsedPercent.toFixed(2)}%</strong>
          </div>
          <div className="meter-track" role="progressbar" aria-valuenow={sessionPct} aria-valuemin={0} aria-valuemax={100} aria-label="Session quota used">
            <div className="meter-fill-quota" style={{ width: `${sessionPct}%` }} />
          </div>
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-xs)', marginBottom: '4px' }}>
            <span>Weekly Used</span>
            <strong className="num">{quota.weeklyUsedPercent.toFixed(2)}%</strong>
          </div>
          <div className="meter-track" role="progressbar" aria-valuenow={weeklyPct} aria-valuemin={0} aria-valuemax={100} aria-label="Weekly quota used">
            <div className="meter-fill-quota" style={{ width: `${weeklyPct}%` }} />
          </div>
        </div>
        <dl className="dl-grid">
          <dt>Purchased Credit</dt>
          <dd className="num">${quota.purchasedCreditUsd.toFixed(2)}</dd>
        </dl>
      </div>
    </section>
  );
}

export function LoadingDashboardSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading local snapshot" data-testid="loading-skeleton">
      <div className="kpi-grid" style={{ marginBottom: '16px' }}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="kpi-card">
            <div className="skeleton" style={{ height: '12px', width: '48%' }} />
            <div className="skeleton" style={{ height: '28px', width: '36%' }} />
            <div className="skeleton" style={{ height: '12px', width: '72%' }} />
          </div>
        ))}
      </div>
      <div className="overview-workspace" style={{ padding: '16px', gap: '16px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton" style={{ height: '58px', width: '100%' }} />
          ))}
        </div>
        <div className="empty-card">
          <h3>Loading local snapshot…</h3>
          <p>Connecting to local loopback observability server on 127.0.0.1.</p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton" style={{ height: '24px', width: '100%' }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function FatalErrorView({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return (
    <div className="fatal-error-card" role="alert" data-testid="fatal-error">
      <h2>Local collector unreachable</h2>
      <p>
        Failed to fetch <span className="mono">/api/snapshot</span> from local loopback (<span className="mono">127.0.0.1</span>): <strong>{error}</strong>.
      </p>
      <p>
        Pi Control Center is a read-only local dashboard and does not connect to remote services. Confirm the local server is running and retry.
      </p>
      <div>
        <button type="button" className="btn btn-primary" onClick={onRetry}>
          Retry now
        </button>
      </div>
    </div>
  );
}
