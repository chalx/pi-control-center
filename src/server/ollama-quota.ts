// PCC-005: read-only Ollama Legacy balance adapter. Server-side only: the API key is injected by
// cli.ts from the environment and leaves this process exclusively as the Authorization header of
// one fixed HTTPS endpoint. Output is a static enum-coded QuotaInfo: never a body, header, URL,
// host, stack or message. Nothing here is imported from .pi/scripts/ollama-balance.mjs.
import type { QuotaInfo, QuotaReason } from '../shared/types.js';

export const OLLAMA_BALANCE_URL = 'https://ollama.com/api/balance';

export const QUOTA_DEFAULTS = Object.freeze({
  ttlMs: 60_000,
  timeoutMs: 8_000,
  retryAfterUnknownMs: 60_000,
  retryAfterMaxMs: 7 * 24 * 60 * 60 * 1000,
});

export interface QuotaHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export interface QuotaRequestInit {
  method: 'GET';
  headers: { Authorization: string; Accept: 'application/json' };
  redirect: 'error';
  signal: AbortSignal;
}

export type QuotaRequest = (url: string, init: QuotaRequestInit) => Promise<QuotaHttpResponse>;

export interface QuotaReader {
  read(): Promise<QuotaInfo>;
}

export interface QuotaAdapterOptions {
  key?: string | null;
  request?: QuotaRequest | null;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
}

export interface ValidatedBalance {
  sessionRemainingPercent: number;
  weeklyRemainingPercent: number;
  sessionResetsAt: string | null;
  weeklyResetsAt: string | null;
  purchasedCreditUsd: number | null;
}

export type BalanceValidation =
  | { ok: true; value: ValidatedBalance }
  | { ok: false; reason: QuotaReason };

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const percent = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const nonNegative = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** Fail-closed validation of the Legacy balance body; anything unexpected is non-legacy-or-invalid. */
export function validateBalanceBody(body: unknown): BalanceValidation {
  const included = isObject(body) && isObject(body.included) ? body.included : null;
  const session = included && isObject(included.session) ? included.session : null;
  const weekly = included && isObject(included.weekly) ? included.weekly : null;
  if (!session || !weekly) return { ok: false, reason: 'non-legacy-or-invalid-balance' };
  const sessionRemaining = session.remaining_percent;
  const weeklyRemaining = weekly.remaining_percent;
  if (!percent(sessionRemaining) || !percent(weeklyRemaining)) {
    return { ok: false, reason: 'non-legacy-or-invalid-balance' };
  }
  const purchased = isObject(body) && isObject(body.purchased) ? body.purchased : null;
  return {
    ok: true,
    value: {
      sessionRemainingPercent: sessionRemaining,
      weeklyRemainingPercent: weeklyRemaining,
      sessionResetsAt: isoOrNull(session.resets_at),
      weeklyResetsAt: isoOrNull(weekly.resets_at),
      purchasedCreditUsd:
        purchased && nonNegative(purchased.balance_usd) ? purchased.balance_usd : null,
    },
  };
}

/** Integer seconds only (`Retry-After: 120`). HTTP-dates and anything else are unknown (null). */
export function parseRetryAfterSeconds(value: string | null): number | null {
  if (value === null) return null;
  const text = value.trim();
  return /^\d{1,9}$/.test(text) ? Number(text) : null;
}

const defaultRequest: QuotaRequest = (url, init) => globalThis.fetch(url, init);

export function createOllamaQuotaAdapter(options: QuotaAdapterOptions = {}): QuotaReader {
  const key = typeof options.key === 'string' ? options.key.trim() : '';
  const request = options.request ?? defaultRequest;
  const now = options.now ?? Date.now;
  const ttlMs =
    typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs >= 0
      ? options.ttlMs
      : QUOTA_DEFAULTS.ttlMs;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : QUOTA_DEFAULTS.timeoutMs;
  const hasKey = key !== '';

  let good: { value: ValidatedBalance; checkedAtMs: number } | null = null;
  let failure: { reason: QuotaReason; httpStatus: number | null } | null = null;
  let lastAttemptMs: number | null = null;
  let retryAtMs: number | null = null;
  let inflight: Promise<void> | null = null;

  function view(): QuotaInfo {
    const t = now();
    const info: QuotaInfo = {
      status: 'unavailable',
      source: 'ollama-com',
      reason: 'key-not-set',
      httpStatus: failure?.httpStatus ?? null,
      checkedAt: good ? new Date(good.checkedAtMs).toISOString() : null,
      retryAt: null,
      sessionUsedPercent: good ? round3(100 - good.value.sessionRemainingPercent) : null,
      weeklyUsedPercent: good ? round3(100 - good.value.weeklyRemainingPercent) : null,
      sessionResetsAt: good?.value.sessionResetsAt ?? null,
      weeklyResetsAt: good?.value.weeklyResetsAt ?? null,
      purchasedCreditUsd: good?.value.purchasedCreditUsd ?? null,
    };
    if (!hasKey) return info;
    if (retryAtMs !== null && t < retryAtMs) {
      return { ...info, status: 'rate-limited', reason: 'rate-limited', retryAt: new Date(retryAtMs).toISOString() };
    }
    if (good) {
      return failure
        ? { ...info, status: 'stale', reason: failure.reason }
        : { ...info, status: 'ok', reason: 'ok' };
    }
    return { ...info, status: 'unavailable', reason: failure?.reason ?? 'balance-request-failed' };
  }

  async function attempt(): Promise<void> {
    const startedMs = now();
    lastAttemptMs = startedMs;
    try {
      const response = await request(OLLAMA_BALANCE_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 429) {
        const seconds = parseRetryAfterSeconds(response.headers.get('retry-after'));
        const waitMs = Math.min(
          seconds === null ? QUOTA_DEFAULTS.retryAfterUnknownMs : seconds * 1000,
          QUOTA_DEFAULTS.retryAfterMaxMs,
        );
        // The adapter re-requests only once the TTL has also expired, so never advertise an earlier retry.
        retryAtMs = startedMs + Math.min(Math.max(waitMs, ttlMs), QUOTA_DEFAULTS.retryAfterMaxMs);
        failure = { reason: 'rate-limited', httpStatus: 429 };
        return;
      }
      retryAtMs = null;
      if (!response.ok) {
        failure = { reason: 'balance-http-error', httpStatus: response.status };
        return;
      }
      const contentType = (response.headers.get('content-type') ?? '').trim().toLowerCase();
      if (!/^application\/json\s*(;|$)/.test(contentType)) {
        failure = { reason: 'invalid-content-type', httpStatus: response.status };
        return;
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        failure = { reason: 'invalid-json', httpStatus: response.status };
        return;
      }
      const validated = validateBalanceBody(body);
      if (!validated.ok) {
        failure = { reason: validated.reason, httpStatus: response.status };
        return;
      }
      good = { value: validated.value, checkedAtMs: now() };
      failure = null;
    } catch {
      retryAtMs = null;
      failure = { reason: 'balance-request-failed', httpStatus: null };
    }
  }

  async function read(): Promise<QuotaInfo> {
    if (!hasKey) return view();
    if (inflight) {
      await inflight;
      return view();
    }
    const t = now();
    const rateLimited = retryAtMs !== null && t < retryAtMs;
    const fresh = lastAttemptMs !== null && t - lastAttemptMs < ttlMs;
    if (!rateLimited && !fresh) {
      const running = attempt().finally(() => {
        inflight = null;
      });
      inflight = running;
      await running;
    }
    return view();
  }

  return { read };
}
