// PCC-005: observed per-run quota deltas. One sample is recorded per (provider/model group, reading
// interval) whenever the account-level used% changed between two consecutive good balance readings.
// Attribution is wall-clock overlap only: every group with a run overlapping the interval receives the
// full interval delta and is marked shared when more than one group was active. Deltas are percentage
// points of the provider windows — never dollars, never derived from tokens.
import type { QuotaDeltaSample, QuotaInfo } from '../shared/types.js';

export const QUOTA_SAMPLE_LIMIT = 256;

export interface QuotaSampleRun {
  id: string;
  model: string | null;
  startedAt: string | null;
  endedAt: string | null;
  updatedAt: string | null;
}

export interface QuotaSamplerOptions {
  maxSamples?: number;
}

export interface QuotaSampler {
  /** Records one balance reading against the current live runs; returns the retained samples (oldest first). */
  observe(input: { quota: QuotaInfo | null; runs: readonly QuotaSampleRun[] }): QuotaDeltaSample[];
}

export interface QuotaSamplerObserveInput {
  quota: QuotaInfo | null;
  runs: readonly QuotaSampleRun[];
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const ms = (iso: string | null): number | null => {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** `provider/model[:tag]` → provider + model; no provider separator → `unreported` provider. */
export function splitModelString(model: string | null): { provider: string; model: string } {
  const text = model?.trim() ?? '';
  const slash = text.indexOf('/');
  if (slash <= 0 || slash === text.length - 1) {
    return { provider: 'unreported', model: text || 'unreported' };
  }
  return { provider: text.slice(0, slash), model: text.slice(slash + 1) };
}

export function createQuotaSampler({ maxSamples = QUOTA_SAMPLE_LIMIT }: QuotaSamplerOptions = {}): QuotaSampler {
  const ring: QuotaDeltaSample[] = [];
  let previous: { checkedAtMs: number; sessionUsedPercent: number; weeklyUsedPercent: number } | null = null;
  const limit = Math.max(1, Math.floor(maxSamples));

  function snapshot(): QuotaDeltaSample[] {
    return ring.map((s) => ({ ...s, runIds: s.runIds ? [...s.runIds] : undefined }));
  }

  function observe({ quota, runs }: QuotaSamplerObserveInput): QuotaDeltaSample[] {
    const checkedAtMs = quota ? ms(quota.checkedAt) : null;
    const sessionUsed = quota?.sessionUsedPercent ?? null;
    const weeklyUsed = quota?.weeklyUsedPercent ?? null;
    if (checkedAtMs === null || sessionUsed === null || weeklyUsed === null) return snapshot();
    if (previous && checkedAtMs <= previous.checkedAtMs) return snapshot(); // same reading, or clock went backwards
    const before = previous;
    previous = { checkedAtMs, sessionUsedPercent: sessionUsed, weeklyUsedPercent: weeklyUsed };
    if (!before) return snapshot(); // baseline only

    const sessionDelta = round3(sessionUsed - before.sessionUsedPercent);
    const weeklyDelta = round3(weeklyUsed - before.weeklyUsedPercent);
    if (sessionDelta === 0 && weeklyDelta === 0) return snapshot();
    const resetDetected = sessionDelta < 0 || weeklyDelta < 0;

    const groups = new Map<string | null, QuotaSampleRun[]>();
    for (const run of runs) {
      const startMs = ms(run.startedAt);
      const endMs = ms(run.endedAt) ?? ms(run.updatedAt);
      if (startMs === null || endMs === null) continue;
      if (startMs > checkedAtMs || endMs <= before.checkedAtMs) continue;
      const list = groups.get(run.model) ?? [];
      list.push(run);
      groups.set(run.model, list);
    }
    const intervalGroups = groups.size;
    const emitted: QuotaDeltaSample[] = [];
    for (const [model, list] of groups) {
      if (emitted.length >= limit) break;
      const { provider, model: modelName } = splitModelString(model);
      emitted.push({
        runIds: [...new Set(list.map((r) => r.id))].sort(),
        provider,
        model: modelName,
        sessionPctDelta: resetDetected ? null : sessionDelta,
        weeklyPctDelta: resetDetected ? null : weeklyDelta,
        resetDetected,
        intervalGroups,
        fromCheckedAt: new Date(before.checkedAtMs).toISOString(),
        toCheckedAt: new Date(checkedAtMs).toISOString(),
      });
    }
    ring.push(...emitted);
    if (ring.length > limit) ring.splice(0, ring.length - limit);
    return snapshot();
  }

  return { observe };
}
