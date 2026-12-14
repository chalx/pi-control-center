// Node-only status/event efficiency extractor. This is the ONLY file that touches raw tool
// arguments; it computes a 16-hex-char SHA-256 fingerprint of (toolName, canonicalized args) and
// immediately discards raw args, results, message content, notice text and paths. It never returns
// any of those. Everything downstream (efficiency.ts) receives only sanitized telemetry.
import { createHash } from 'node:crypto';
import { EFFICIENCY_LIMITS } from '../shared/constants.js';
import type {
  ContextGrowthPoint,
  ExtractedEventTelemetry,
  ExtractedStatusMeta,
  RepeatedToolFingerprint,
  TimeInterval,
} from '../shared/types.js';

const safeId = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w.:-]{1,160}$/.test(v) && v !== '..' ? v : null;

const safeLabel = (v: unknown): string | null =>
  typeof v === 'string' && /^[\w./:@+ -]{1,180}$/.test(v) ? v : null;

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

const toMs = (v: unknown): number | null => {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  if (typeof v === 'number' && v > 0 && v < 8.64e15) return v;
  return null;
};

const object = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const eventTs = (e: Record<string, unknown>): number | null =>
  toMs(e.timestamp ?? e.at ?? e.time ?? e.ts ?? e.observedAt) ?? toMs(e.timestampMs);

const eventType = (e: Record<string, unknown>): string | null =>
  safeId(e.type ?? e.event ?? e.eventType);

const toolNameOf = (e: Record<string, unknown>): string | null => {
  const toolObj = object(e.tool);
  return safeId(e.toolName) ?? safeId(toolObj?.name);
};

// ----- SHA-256 fingerprinting (16-hex prefix) -----

function canonicalizeValue(
  v: unknown,
  depth: number,
  state: { bytes: number; truncated: boolean },
): string {
  if (depth > EFFICIENCY_LIMITS.maxFingerprintDepth) return '';
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string': {
      const s = v.length > 4096 ? v.slice(0, 4096) : v;
      return JSON.stringify(s);
    }
    case 'number':
      return Number.isFinite(v) ? String(v) : 'null';
    case 'boolean':
      return String(v);
    case 'undefined':
    case 'function':
    case 'symbol':
      return 'null';
    case 'object': {
      if (Array.isArray(v)) {
        const parts: string[] = [];
        for (const item of v) {
          if (state.bytes >= EFFICIENCY_LIMITS.maxFingerprintCanonicalBytes) {
            state.truncated = true;
            break;
          }
          const s = canonicalizeValue(item, depth + 1, state);
          parts.push(s);
          state.bytes += s.length;
        }
        return `[${parts.join(',')}]`;
      }
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      const parts: string[] = [];
      for (const k of keys) {
        if (state.bytes >= EFFICIENCY_LIMITS.maxFingerprintCanonicalBytes) {
          state.truncated = true;
          break;
        }
        const sv = canonicalizeValue(obj[k], depth + 1, state);
        parts.push(`${JSON.stringify(k)}:${sv}`);
        state.bytes += k.length + sv.length;
      }
      return `{${parts.join(',')}}`;
    }
    default:
      return 'null';
  }
}

/** Depth- and byte-bounded deterministic canonicalization of raw tool args (used only for hashing). */
export function canonicalizeArgsForHash(args: unknown): string {
  if (args === undefined || args === null) return '';
  const state = { bytes: 0, truncated: false };
  const s = canonicalizeValue(args, 0, state);
  if (s.length > EFFICIENCY_LIMITS.maxFingerprintCanonicalBytes) {
    return s.slice(0, EFFICIENCY_LIMITS.maxFingerprintCanonicalBytes);
  }
  return s;
}

/** 16-hex-char SHA-256 prefix of `toolName + '\0' + canonicalArgsJson`. Zero raw args retained. */
export function fingerprintToolCall(toolName: string, args: unknown): string {
  const canonical = canonicalizeArgsForHash(args);
  return createHash('sha256')
    .update(`${toolName}\u0000${canonical}`)
    .digest('hex')
    .slice(0, 16);
}

// ----- status metadata extraction -----

const MODE_ENUM = new Set(['single', 'workflow']);
const ACTIVITY_ENUM = new Set(['active_long_running', 'needs_attention']);
const CONTEXT_ENUM = new Set(['fresh', 'fork']);

export function extractStatusEfficiencyMeta(raw: unknown): ExtractedStatusMeta | null {
  const obj = object(raw);
  if (!obj) return null;
  const steps = Array.isArray(obj.steps) ? obj.steps : [];
  const first = object(steps[0]) ?? {};
  // Real pi-subagents 0.90.0 writes `steering: { requested, delivered, failed, recent }`;
  // never read `recent` (private text).
  const steering = object(obj.steeringCounts) ?? object(obj.steering) ?? {};
  const steeringRequested =
    num(steering.requested) ?? num(steering.steered) ?? num(steering.total) ?? 0;
  const steeringDelivered = num(steering.delivered) ?? num(steering.succeeded) ?? 0;
  const steeringFailed = num(steering.failed) ?? 0;
  const fanout = object(obj.runFanoutBudget);
  const resolved = object(first.resolvedModel);
  const modeRaw = typeof obj.mode === 'string' && MODE_ENUM.has(obj.mode) ? obj.mode : null;
  const contextModeRaw =
    typeof first.context === 'string' && CONTEXT_ENUM.has(first.context)
      ? (first.context as 'fresh' | 'fork')
      : null;
  let activityStateRaw: 'active_long_running' | 'needs_attention' | null = null;
  if (typeof obj.activityState === 'string' && ACTIVITY_ENUM.has(obj.activityState)) {
    activityStateRaw = obj.activityState as 'active_long_running' | 'needs_attention';
  } else if (typeof first.activityState === 'string' && ACTIVITY_ENUM.has(first.activityState)) {
    activityStateRaw = first.activityState as 'active_long_running' | 'needs_attention';
  }

  const context = object(first.context);
  const contextLimitRaw = num(first.contextLimit) ?? num(context?.limit) ?? num(context?.limitTokens);

  return {
    mode: (modeRaw ?? (typeof obj.workflowKey === 'string' || Array.isArray(obj.workflowChildren) ? 'workflow' : 'unknown')) as ExtractedStatusMeta['mode'],
    revivedFrom: safeId(obj.revivedFrom ?? first.revivedFrom),
    timeoutMs: num(obj.timeoutMs ?? first.timeoutMs),
    deadlineAt: toMs(obj.deadlineAt ?? first.deadlineAt)
      ? new Date(toMs(obj.deadlineAt ?? first.deadlineAt) as number).toISOString()
      : null,
    lastActivityAt: toMs(obj.lastActivityAt ?? obj.lastUpdate ?? obj.updatedAt)
      ? new Date(toMs(obj.lastActivityAt ?? obj.lastUpdate ?? obj.updatedAt) as number).toISOString()
      : null,
    progressUpdatedAt: toMs(obj.progressUpdatedAt ?? first.progressUpdatedAt)
      ? new Date(toMs(obj.progressUpdatedAt ?? first.progressUpdatedAt) as number).toISOString()
      : null,
    currentTool: safeId(obj.currentTool ?? first.currentTool),
    currentToolStartedAt: toMs(obj.currentToolStartedAt ?? first.currentToolStartedAt)
      ? new Date(toMs(obj.currentToolStartedAt ?? first.currentToolStartedAt) as number).toISOString()
      : null,
    activityState: activityStateRaw,
    requestedModel: safeLabel(first.requestedModel),
    launchModel: safeLabel(first.launchModel),
    configuredThinking: safeLabel(first.thinking),
    thinkingCeiling: safeLabel(first.thinkingCeiling),
    contextMode: contextModeRaw,
    contextLimit: contextLimitRaw,
    resolvedProvider:
      resolved && typeof resolved.provider === 'string' && resolved.provider
        ? safeLabel(resolved.provider)
        : null,
    resolvedModelId:
      resolved && typeof resolved.model === 'string' && resolved.model
        ? safeLabel(resolved.model)
        : null,
    steeringRequested,
    steeringDelivered,
    steeringFailed,
    hasFanoutBudget: Boolean(fanout),
  };
}

// ----- incremental event accumulator -----

interface OpenTool {
  tool: string;
  toolCallId: string | null;
  startMs: number;
  lastUpdateMs: number | null;
  fingerprint: string;
  error: boolean;
}

interface OpenRetry {
  startMs: number;
  delayMs: number | null;
}

interface OpenCompaction {
  startMs: number;
}

const POLL_ACTIONS = new Set(['status', 'list', 'poll', 'wait']);

interface AccumulatorState {
  inferenceIntervals: TimeInterval[];
  toolIntervals: TimeInterval[];
  retryWaitIntervals: TimeInterval[];
  compactionIntervals: TimeInterval[];
  toolExecutionSumMs: number;
  verifiedToolCalls: number;
  longestToolCall: { tool: string; durationMs: number; isError: boolean } | null;
  streamStartLatenciesMs: number[];
  ttftSamplesMs: number[];
  verifiedAssistantTurns: number;
  verifiedAssistantOutputTokens: number;
  verifiedAssistantInferenceMs: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  eventCost: {
    totalUsd: number | null;
    inputUsd: number | null;
    outputUsd: number | null;
    cacheReadUsd: number | null;
    cacheWriteUsd: number | null;
  } | null;
  observedProvider: string | null;
  observedModelId: string | null;
  observedThinkingLevel: string | null;
  contextGrowthSeries: ContextGrowthPoint[];
  contextGrowthTruncated: boolean;
  toolUpdateCount: number;
  lastEventAt: string | null;
  lastToolUpdateAt: string | null;
  lastControlActivityState: 'active_long_running' | 'needs_attention' | null;
  repeatedTools: Map<string, RepeatedToolFingerprint>;
  pollCallCount: number;
  autoRetryCount: number;
  compactionCount: number;
  intervalLimitReached: boolean;
  openTools: OpenTool[];
  openRetries: OpenRetry[];
  openCompactions: OpenCompaction[];
  turnIndex: number;
  pendingMessageStart: { observedAtMs: number; messageTsMs: number } | null;
  currentAssistantStartMs: number | null;
  ttftAnchorMs: number | null;
  ttftSeenThisTurn: boolean;
}

const newState = (): AccumulatorState => ({
  inferenceIntervals: [],
  toolIntervals: [],
  retryWaitIntervals: [],
  compactionIntervals: [],
  toolExecutionSumMs: 0,
  verifiedToolCalls: 0,
  longestToolCall: null,
  streamStartLatenciesMs: [],
  ttftSamplesMs: [],
  verifiedAssistantTurns: 0,
  verifiedAssistantOutputTokens: 0,
  verifiedAssistantInferenceMs: 0,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  reasoningTokens: null,
  eventCost: null,
  observedProvider: null,
  observedModelId: null,
  observedThinkingLevel: null,
  contextGrowthSeries: [],
  contextGrowthTruncated: false,
  toolUpdateCount: 0,
  lastEventAt: null,
  lastToolUpdateAt: null,
  lastControlActivityState: null,
  repeatedTools: new Map(),
  pollCallCount: 0,
  autoRetryCount: 0,
  compactionCount: 0,
  intervalLimitReached: false,
  openTools: [],
  openRetries: [],
  openCompactions: [],
  turnIndex: 0,
  pendingMessageStart: null,
  currentAssistantStartMs: null,
  ttftAnchorMs: null,
  ttftSeenThisTurn: false,
});

const pushInterval = (list: TimeInterval[], iv: TimeInterval, state: AccumulatorState): void => {
  if (list.length >= EFFICIENCY_LIMITS.maxIntervalsPerRun) {
    state.intervalLimitReached = true;
    return;
  }
  list.push(iv);
};

const pushSample = (list: number[], value: number): void => {
  if (list.length >= EFFICIENCY_LIMITS.maxIntervalsPerRun) return;
  list.push(value);
};

const addNullable = (prev: number | null, next: number | null): number | null =>
  next === null ? prev : (prev ?? 0) + next;

function findOpenToolIndex(
  openTools: readonly OpenTool[],
  toolCallId: string | null,
  tool: string,
): number {
  if (toolCallId !== null) {
    const byId = openTools.findIndex((t) => t.toolCallId === toolCallId);
    if (byId >= 0) return byId;
  }
  return openTools.findIndex((t) => t.tool === tool);
}

function recordRepeatedStart(
  state: AccumulatorState,
  tool: string,
  fingerprint: string,
  at: string | null,
): void {
  if (
    state.repeatedTools.size >= EFFICIENCY_LIMITS.maxTrackedFingerprints &&
    !state.repeatedTools.has(fingerprint)
  ) {
    return;
  }
  const existing = state.repeatedTools.get(fingerprint);
  if (existing) {
    existing.count += 1;
    if (at) existing.lastAt = at;
  } else {
    state.repeatedTools.set(fingerprint, {
      tool,
      argsFingerprint: fingerprint,
      count: 1,
      errorCount: 0,
      totalDurationMs: null,
      firstAt: at,
      lastAt: at,
    });
  }
}

function recordRepeatedEnd(
  state: AccumulatorState,
  fingerprint: string,
  at: string | null,
  error: boolean,
  durationMs: number | null,
): void {
  const existing = state.repeatedTools.get(fingerprint);
  if (!existing) return;
  if (error) existing.errorCount += 1;
  if (durationMs !== null) existing.totalDurationMs = (existing.totalDurationMs ?? 0) + durationMs;
  if (at) existing.lastAt = at;
}

function toIso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Incremental, privacy-safe event accumulator. Call `ingest(rawEvent)` once per raw JSON line,
 * `reset()` on truncation/shrink, and read `telemetry` for the current `ExtractedEventTelemetry`.
 */
export function createEventEfficiencyAccumulator(): {
  ingest: (rawEvent: unknown) => void;
  reset: () => void;
  telemetry: ExtractedEventTelemetry;
} {
  let state = newState();

  const ingest = (rawEvent: unknown): void => {
    const e = object(rawEvent);
    if (!e) return;
    const type = eventType(e);
    if (!type) return;
    const ts = eventTs(e);
    const iso = toIso(ts);
    if (iso) state.lastEventAt = iso;

    // ---- tool execution ----
    if (type === 'tool_execution_start') {
      const tool = toolNameOf(e);
      if (tool && ts !== null) {
        const toolCallId = safeId(e.toolCallId);
        const fingerprint = fingerprintToolCall(tool, e.args);
        // Count real Pi / pi-subagents polling calls (allowlisted tool/action check only; raw args discarded).
        if (tool === 'bg_wait' || tool === 'subagent_status') {
          state.pollCallCount += 1;
        } else if (tool === 'subagent') {
          const argsObj = object(e.args);
          const action = typeof argsObj?.action === 'string' ? argsObj.action.toLowerCase() : null;
          if (action && POLL_ACTIONS.has(action)) state.pollCallCount += 1;
        }
        state.openTools.push({ tool, toolCallId, startMs: ts, lastUpdateMs: null, fingerprint, error: false });
        recordRepeatedStart(state, tool, fingerprint, iso);
      }
      return;
    }
    if (type === 'tool_execution_update') {
      const tool = toolNameOf(e);
      if (tool && ts !== null) {
        state.toolUpdateCount += 1;
        state.lastToolUpdateAt = iso;
        // Extend the open tool's lastUpdateMs in place without duplicating intervals.
        const idx = findOpenToolIndex(state.openTools, safeId(e.toolCallId), tool);
        if (idx >= 0) {
          const open = state.openTools[idx];
          if (ts >= open.startMs) {
            open.lastUpdateMs = open.lastUpdateMs === null ? ts : Math.max(open.lastUpdateMs, ts);
          }
        }
      }
      return;
    }
    if (type === 'tool_execution_end') {
      const tool = toolNameOf(e);
      const isError = e.state === 'failed' || e.state === 'error' || e.isError === true;
      if (tool && ts !== null) {
        const idx = findOpenToolIndex(state.openTools, safeId(e.toolCallId), tool);
        const open = idx >= 0 ? state.openTools.splice(idx, 1)[0] : null;
        const startMs = open?.startMs ?? null;
        const durationMs = startMs === null ? null : Math.max(0, ts - startMs);
        if (durationMs !== null) {
          pushInterval(state.toolIntervals, [startMs as number, ts], state);
          state.toolExecutionSumMs += durationMs;
          state.verifiedToolCalls += 1;
          if (!state.longestToolCall || durationMs > state.longestToolCall.durationMs) {
            state.longestToolCall = { tool, durationMs, isError };
          }
          if (open) recordRepeatedEnd(state, open.fingerprint, iso, isError, durationMs);
        }
      }
      return;
    }

    // ---- assistant messages / inference ----
    const message = object(e.message) ?? (type.startsWith('message') ? e : null);
    if (type === 'message_start') {
      const role = typeof message?.role === 'string' ? message.role : null;
      if (role === 'assistant') {
        const messageTs = toMs(message?.timestamp);
        const observedAt = ts;
        state.pendingMessageStart = { observedAtMs: observedAt ?? 0, messageTsMs: messageTs ?? (observedAt ?? 0) };
        state.currentAssistantStartMs = messageTs ?? observedAt;
        state.ttftAnchorMs = observedAt;
        state.ttftSeenThisTurn = false;
        // stream-start latency: observedAt - message.timestamp (clamped >= 0)
        if (observedAt !== null && messageTs !== null && observedAt >= messageTs) {
          pushSample(state.streamStartLatenciesMs, observedAt - messageTs);
        }
      }
      return;
    }
    if (type === 'message_end') {
      const role = typeof message?.role === 'string' ? message.role : null;
      const usage = object(e.usage) ?? object(message?.usage);
      const providerRaw = message?.provider ?? usage?.provider;
      const modelRaw = message?.model ?? usage?.model;
      const thinkingRaw = message?.thinkingLevel ?? usage?.thinkingLevel;
      const provider = typeof providerRaw === 'string' ? safeLabel(providerRaw) : null;
      const modelId = typeof modelRaw === 'string' ? safeLabel(modelRaw) : null;
      const thinkingLevel = typeof thinkingRaw === 'string' ? safeLabel(thinkingRaw) : null;
      const durationMs = num(usage?.durationMs) ?? num(message?.durationMs);
      const endTs = ts;

      if (provider) state.observedProvider = provider;
      if (modelId) state.observedModelId = modelId;
      if (thinkingLevel) state.observedThinkingLevel = thinkingLevel;

      if (role !== 'assistant') return;

      // When a verified duration is present, anchor to observedAt - durationMs (plan §3.1);
      // otherwise fall back to the message-start timestamp.
      const startMs =
        durationMs !== null && durationMs > 0 && endTs !== null
          ? endTs - durationMs
          : state.currentAssistantStartMs;
      const inferenceEnd =
        endTs ??
        (durationMs !== null && startMs !== null ? startMs + durationMs : null);
      if (startMs !== null && inferenceEnd !== null && inferenceEnd >= startMs) {
        pushInterval(state.inferenceIntervals, [startMs, inferenceEnd], state);
        state.verifiedAssistantInferenceMs += inferenceEnd - startMs;
      }
      state.verifiedAssistantTurns += 1;
      state.currentAssistantStartMs = null;
      state.ttftAnchorMs = null;
      state.ttftSeenThisTurn = false;

      // Per-turn assistant token accumulation (sum across turns; never wipe cacheRead with null).
      const input = num(usage?.input) ?? num(usage?.inputTokens) ?? num(usage?.promptTokens);
      const output = num(usage?.output) ?? num(usage?.outputTokens) ?? num(usage?.completionTokens);
      const cacheRead = num(usage?.cacheRead) ?? num(usage?.cacheReadTokens) ?? num(usage?.cachedInputTokens);
      const cacheWrite = num(usage?.cacheWrite) ?? num(usage?.cacheWriteTokens) ?? num(usage?.cacheCreationTokens);
      const reasoning = num(usage?.reasoning) ?? num(usage?.reasoningTokens);
      const window = num(usage?.window) ?? num(usage?.contextWindow);

      state.cacheReadTokens = addNullable(state.cacheReadTokens, cacheRead);
      state.cacheWriteTokens = addNullable(state.cacheWriteTokens, cacheWrite);
      state.reasoningTokens = addNullable(state.reasoningTokens, reasoning);
      if (output !== null) state.verifiedAssistantOutputTokens += output;

      // context growth series
      if (window !== null) {
        if (state.contextGrowthSeries.length >= EFFICIENCY_LIMITS.maxContextSeriesPoints) {
          state.contextGrowthTruncated = true;
        } else {
          state.contextGrowthSeries.push({
            at: iso,
            turnIndex: state.turnIndex,
            windowTokens: window,
            inputTokens: input,
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheWrite,
            outputTokens: output,
          });
          state.turnIndex += 1;
        }
      }

      // Per-turn provider-reported cost accumulation (non-negative only).
      const costObj = object(usage?.cost) ?? object(e.cost);
      const totalCost = num(costObj?.totalUsd) ?? num(costObj?.totalCost) ?? num(costObj?.total);
      const inputCost = num(costObj?.inputUsd) ?? num(costObj?.input);
      const outputCost = num(costObj?.outputUsd) ?? num(costObj?.output);
      const cacheReadCost = num(costObj?.cacheReadUsd) ?? num(costObj?.cacheRead);
      const cacheWriteCost = num(costObj?.cacheWriteUsd) ?? num(costObj?.cacheWrite);
      if (
        totalCost !== null ||
        inputCost !== null ||
        outputCost !== null ||
        cacheReadCost !== null ||
        cacheWriteCost !== null
      ) {
        state.eventCost = {
          totalUsd: addNullable(state.eventCost?.totalUsd ?? null, totalCost),
          inputUsd: addNullable(state.eventCost?.inputUsd ?? null, inputCost),
          outputUsd: addNullable(state.eventCost?.outputUsd ?? null, outputCost),
          cacheReadUsd: addNullable(state.eventCost?.cacheReadUsd ?? null, cacheReadCost),
          cacheWriteUsd: addNullable(state.eventCost?.cacheWriteUsd ?? null, cacheWriteCost),
        };
      }
      return;
    }

    // first-token / delta events (TTFT samples, strictly optional)
    if (
      type === 'first_token' ||
      type === 'message_update' ||
      type === 'text_delta' ||
      type === 'thinking_delta'
    ) {
      if (ts !== null && !state.ttftSeenThisTurn && state.ttftAnchorMs !== null) {
        pushSample(state.ttftSamplesMs, Math.max(0, ts - state.ttftAnchorMs));
        state.ttftSeenThisTurn = true;
      }
      return;
    }

    // ---- retry ----
    if (type === 'auto_retry_start') {
      if (ts !== null) {
        const delay = num(e.delayMs) ?? num(e.delay) ?? null;
        state.openRetries.push({ startMs: ts, delayMs: delay });
        state.autoRetryCount += 1;
      }
      return;
    }
    if (type === 'auto_retry_end') {
      if (ts !== null) {
        const open = state.openRetries.shift();
        if (open) {
          pushInterval(state.retryWaitIntervals, [open.startMs, ts], state);
        }
      }
      return;
    }

    // ---- compaction ----
    if (type === 'compaction_start') {
      if (ts !== null) {
        state.openCompactions.push({ startMs: ts });
      }
      return;
    }
    if (type === 'compaction_end') {
      if (ts !== null) {
        const open = state.openCompactions.shift();
        if (open) {
          pushInterval(state.compactionIntervals, [open.startMs, ts], state);
          state.compactionCount += 1;
        }
      }
      return;
    }

    // ---- subagent control (allowlisted event.type / activityState only, zero message/noticeText) ----
    if (type === 'subagent.control') {
      const inner = object(e.event) ?? {};
      const innerType = safeId(inner.type);
      const rawActivity =
        typeof inner.activityState === 'string'
          ? inner.activityState
          : innerType;
      const activityState =
        typeof rawActivity === 'string' && ACTIVITY_ENUM.has(rawActivity)
          ? (rawActivity as 'active_long_running' | 'needs_attention')
          : null;
      if (activityState) state.lastControlActivityState = activityState;
      return;
    }

    // ---- polling detection (raw args discarded after allowlisted action check) ----
    if (type === 'bg_wait' || type === 'subagent_status') {
      state.pollCallCount += 1;
      return;
    }
    if (type === 'subagent' || type === 'subagent.run' || type === 'subagent.run.status') {
      const args = object(e.args) ?? object(e.data);
      const action = typeof args?.action === 'string' ? args.action : null;
      if (action && POLL_ACTIONS.has(action)) {
        state.pollCallCount += 1;
      }
      return;
    }
  };

  return {
    ingest,
    reset: () => {
      state = newState();
    },
    get telemetry(): ExtractedEventTelemetry {
      const toolIntervals = state.toolIntervals.slice();
      for (const open of state.openTools) {
        if (
          open.lastUpdateMs !== null &&
          open.lastUpdateMs >= open.startMs &&
          toolIntervals.length < EFFICIENCY_LIMITS.maxIntervalsPerRun
        ) {
          toolIntervals.push([open.startMs, open.lastUpdateMs]);
        }
      }
      const retryWaitIntervals = state.retryWaitIntervals.slice();
      for (const retry of state.openRetries) {
        if (
          retry.delayMs !== null &&
          retry.delayMs > 0 &&
          retryWaitIntervals.length < EFFICIENCY_LIMITS.maxIntervalsPerRun
        ) {
          retryWaitIntervals.push([retry.startMs, retry.startMs + retry.delayMs]);
        }
      }
      return {
        inferenceIntervals: state.inferenceIntervals.slice(),
        toolIntervals,
        retryWaitIntervals,
        compactionIntervals: state.compactionIntervals.slice(),
        toolExecutionSumMs: state.toolExecutionSumMs,
        verifiedToolCalls: state.verifiedToolCalls,
        longestToolCall: state.longestToolCall,
        streamStartLatenciesMs: state.streamStartLatenciesMs.slice(),
        ttftSamplesMs: state.ttftSamplesMs.slice(),
        verifiedAssistantTurns: state.verifiedAssistantTurns,
        verifiedAssistantOutputTokens: state.verifiedAssistantOutputTokens,
        verifiedAssistantInferenceMs: state.verifiedAssistantInferenceMs,
        cacheReadTokens: state.cacheReadTokens,
        cacheWriteTokens: state.cacheWriteTokens,
        reasoningTokens: state.reasoningTokens,
        eventCost: state.eventCost,
        observedProvider: state.observedProvider,
        observedModelId: state.observedModelId,
        observedThinkingLevel: state.observedThinkingLevel,
        contextGrowthSeries: state.contextGrowthSeries.slice(),
        contextGrowthTruncated: state.contextGrowthTruncated,
        toolUpdateCount: state.toolUpdateCount,
        lastEventAt: state.lastEventAt,
        lastToolUpdateAt: state.lastToolUpdateAt,
        lastControlActivityState: state.lastControlActivityState,
        repeatedTools: [...state.repeatedTools.values()],
        pollCallCount: state.pollCallCount,
        autoRetryCount: state.autoRetryCount,
        compactionCount: state.compactionCount,
        intervalLimitReached: state.intervalLimitReached,
      };
    },
  };
}
