// Versioned normalized contracts (contractVersion 2) for Pi Control Center.
// Pure functions: artifact JSON in, allowlisted normalized metadata out. Nothing here reads a file,
// returns a path, or returns text from a prompt, tool payload or transcript. Sources, null rules and
// what is withheld are documented in docs/ARTIFACTS.md. A missing or malformed value becomes null
// with a reason from REASONS, never a guess; state is never derived from text.
import { basename } from 'node:path';
import { normalizeRun, safeId, safeLabel, num, tok, date, state } from './collector.js';
import { CONTRACT_VERSION, REASONS } from '../shared/constants.js';
import type {
  AcceptanceInfo,
  AcceptanceStatus,
  CostInfo,
  EventMeta,
  GoalRecord,
  MissionRecord,
  ProcessTerminal,
  RunV2,
  SummaryBlock,
  TerminalState,
  WorkflowChild,
} from '../shared/types.js';

export { CONTRACT_VERSION, REASONS };

// Pi names a session file `<timestamp>_<uuid>.jsonl`; only the uuid is ever kept, never the path.
const UUID_TAIL = /^.+_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
// Enum-shaped values accept identifiers only: no separator, space or long phrase can pass as a label.
const SAFE_ENUM = /^[\w.:-]{1,64}$/;
// A goal slug is an identifier only in strict kebab-case; any other shape could be free text.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ACCEPTANCE = new Set<string>(['attested', 'verified', 'not-required', 'rejected']);
const TERMINAL = new Set<string>(['observed', 'pending', 'unknown']);

const enumLabel = (v: unknown): string | null =>
  typeof v === 'string' && SAFE_ENUM.test(v) ? v : null;
const int = (v: unknown): number | null => (Number.isInteger(v) ? (v as number) : null);
const len = (a: unknown): number | null => (Array.isArray(a) ? a.length : null);
const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v : undefined;
const object = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export const sessionKey = (p: unknown): string | null =>
  typeof p === 'string' ? (UUID_TAIL.exec(basename(p))?.[1] ?? null) : null;

// Removes material that could identify a machine, account or credential before text is shown.
// Order matters: control characters, URLs, paths, secret assignments, token shapes, e-mail
// addresses, long mixed tokens, then whitespace and a length bound.
export function redact(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  let t = v
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(
      /\b(?:https?|file|sftp|ssh|ws|wss):\/\/[^\s"'`<>|)\]]+|\bgit@[^\s:]+:[^\s]+/gi,
      '[url]',
    )
    .replace(
      /(?:\/(?:Users|home|private|var|etc|opt|tmp|srv|mnt|data|Volumes|workspace|runs|sessions)\/|~\/)[^\s"'`<>|)\]]*|[A-Za-z]:\\[^\s"'`<>|)\]]*|\b[\w.-]+(?:\/[\w.-]+){2,}\/?/g,
      '[path]',
    )
    .replace(
      /(\b(?:api[_-]?key|token|secret|password|passwd|pwd|authorization|credential|private[_-]?key|access[_-]?key|client[_-]?secret)\b["']?\s*[:=]\s*)("[^"\n]*"?|'[^'\n]*'?|[^\s,;)]+)/gi,
      '$1[redacted]',
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
      '[token]',
    )
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    .replace(/\b[A-Za-z0-9+/_\-=]{32,}\b/g, (m) =>
      /[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[token]' : m,
    );
  t = t
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 6)
    .join('\n');
  if (!t) return '';
  return t.length > 280 ? t.slice(0, 280).replace(/\s+\S*$/, '') + '…' : t;
}

// sources: {name: text|undefined}. Text is returned only when opted in, and only redacted.
export function summarize(
  { summaries = false }: { summaries?: boolean } = {},
  sources: Record<string, string | undefined> = {},
): SummaryBlock {
  const defined = Object.entries(sources).filter(
    ([, v]) => typeof v === 'string' && v.trim(),
  );
  if (!defined.length) {
    return { status: 'unavailable', reason: 'no-source-text', fields: {} };
  }
  if (!summaries) {
    return { status: 'withheld', reason: 'summaries-disabled', fields: {} };
  }
  const fields: Record<string, string> = {};
  for (const [name, source] of defined) {
    const r = redact(source);
    if (r) fields[name] = r;
  }
  return Object.keys(fields).length
    ? { status: 'available', reason: null, fields }
    : { status: 'unavailable', reason: 'redacted-empty', fields: {} };
}

// Event metadata: the same four fields and the same precedence as the v0.1 tail parser.
export const normalizeEvent = (e: unknown): EventMeta | null => {
  const obj = object(e);
  if (!obj) return null;
  const type = safeId(obj.type ?? obj.event ?? obj.eventType);
  if (!type) return null;
  const toolObj = object(obj.tool);
  return {
    type,
    at: date(obj.timestamp ?? obj.at ?? obj.time ?? obj.ts ?? obj.observedAt),
    tool: safeId(obj.toolName ?? toolObj?.name),
    state: obj.state
      ? state(obj.state)
      : type === 'subagent.run.completed' && obj.status
        ? state(obj.status)
        : null,
  };
};

const normalizeProcessTerminal = (
  raw: Record<string, unknown>,
): ProcessTerminal | null => {
  const p = object(raw.processTerminal);
  if (!p) return null;
  const runner = Array.isArray(p.instances)
    ? (p.instances.find(
        (i: unknown) => object(i)?.kind === 'runner',
      ) as Record<string, unknown> | undefined)
    : undefined;
  return {
    state: typeof p.state === 'string' && TERMINAL.has(p.state) ? (p.state as TerminalState) : null,
    exitCode: int(runner?.exitCode),
    observedAt: date(p.observedAt),
  };
};

const normalizeAcceptance = (a: unknown): AcceptanceInfo | null => {
  const obj = object(a);
  if (!obj) return null;
  return {
    status:
      typeof obj.status === 'string' && ACCEPTANCE.has(obj.status)
        ? (obj.status as AcceptanceStatus)
        : null,
    evidenceStatus: enumLabel(obj.evidenceStatus),
    criteriaCount: len(obj.criteria),
    runtimeCheckCount: len(obj.runtimeChecks),
    verifyRunCount: len(obj.verifyRuns),
  };
};

const normalizeCost = (c: unknown): CostInfo | null => {
  const obj = object(c);
  return obj
    ? {
        costUsd: num(obj.costUsd),
        inputTokens: num(obj.inputTokens),
        outputTokens: num(obj.outputTokens),
      }
    : null;
};

const normalizeChildren = (w: unknown): WorkflowChild[] => {
  const obj = object(w);
  const children = Array.isArray(obj?.children) ? obj.children : [];
  return children.slice(0, 100).flatMap((c: unknown): WorkflowChild[] => {
    const item = object(c);
    const runId = safeId(item?.runId);
    if (!runId || !item) return [];
    return [
      {
        runId,
        agent: safeLabel(item.agent) ?? 'Unknown agent',
        state: item.state ?? item.status ? state(item.state ?? item.status) : null,
        present: null,
      },
    ];
  });
};

// Run contract v2: every v0.1 field keeps its name and meaning; sessionId additionally accepts the
// uuid of a Pi session file name. The indexer fills parentPresent, children[].present, missionId,
// childSessionParentId and reasons once it knows the live set.
export function normalizeRunV2(
  raw: unknown,
  fallbackId?: string,
  { summaries = false }: { summaries?: boolean } = {},
): RunV2 | null {
  const base = normalizeRun(raw, fallbackId);
  if (!base) return null;
  const obj = raw as Record<string, unknown>;
  const steps = Array.isArray(obj.steps) ? obj.steps : [];
  const f = object(steps[0]) ?? {};
  const parentRunId = safeId(obj.parentWorkflowRunId ?? f.parentWorkflowRunId);
  const sessionId = base.sessionId ?? sessionKey(obj.sessionId);
  const totalTokens = object(obj.totalTokens);
  return {
    ...base,
    sessionId,
    stale: false,
    parentRunId,
    workflowKey: safeLabel(obj.workflowKey ?? f.workflowKey),
    missionId: null,
    parentPresent: null,
    children: normalizeChildren(obj.workflowChildren),
    childSessionParentId: null,
    // The indexer replaces these reasons once it knows the live set, the roots and the child header.
    reasons: {
      parent: parentRunId ? 'parent-not-in-live-set' : 'no-parent-recorded',
      mission: 'no-mission-pointer',
      session: sessionId
        ? null
        : typeof obj.sessionId === 'string'
          ? 'session-id-not-uuid-form'
          : 'no-session-id',
      childSession: 'no-child-session-file',
    },
    processTerminal: normalizeProcessTerminal(obj),
    acceptance: normalizeAcceptance(f.acceptance),
    exitCode: int(f.exitCode),
    timedOut:
      typeof obj.timedOut === 'boolean'
        ? obj.timedOut
        : typeof f.timedOut === 'boolean'
          ? f.timedOut
          : null,
    tokenBreakdown: totalTokens
      ? {
          input: num(totalTokens.input),
          output: num(totalTokens.output),
          window: num(totalTokens.window),
          windowPeak: num(totalTokens.windowPeak),
        }
      : null,
    cost: normalizeCost(obj.totalCost),
    events: [],
    eventCounts: {},
    eventsIndexed: 0,
    invalidEvents: 0,
    oversizeEvents: 0,
    eventsTruncated: false,
    summary: summarize({ summaries }, { task: text(f.description), label: text(f.label) }),
  };
}

export type NormalizedMission = Omit<MissionRecord, 'record' | 'liveRunIds'>;

// Mission record as pi-subagents writes it. Paths (cwd beyond its basename, asyncDir, artifact
// paths, ownerSessionId) and text (title, objective, summary unless opted in) are withheld.
export function normalizeMission(
  record: unknown,
  pointerId: string | null = null,
  { summaries = false }: { summaries?: boolean } = {},
): NormalizedMission | null {
  const obj = object(record);
  const id = safeId(obj?.id) ?? safeId(pointerId);
  if (!id || !obj) return null;
  // One entry per distinct run id: a repeated id is counted once, so totals never double-count it.
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of Array.isArray(obj.runs) ? obj.runs : []) {
    const item = object(r);
    const runId = safeId(item?.runId);
    if (runId && item && !byId.has(runId)) byId.set(runId, item);
  }
  const runIds = [...byId.keys()].slice(0, 500);
  const numeric = [...byId.values()]
    .slice(0, 500)
    .map((r) => tok(object(r.usage)?.tokens))
    .filter((t): t is number => t !== null);
  return {
    id,
    status: enumLabel(obj.status) ?? 'unknown',
    project:
      typeof obj.cwd === 'string'
        ? (safeLabel(basename(obj.cwd)) ?? 'Unknown project')
        : null,
    createdAt: date(obj.createdAt),
    updatedAt: date(obj.updatedAt),
    runIds,
    runCount: runIds.length,
    workflowChildCount: len(obj.workflowChildren),
    decisionCount: len(obj.decisions),
    receiptCount: len(obj.receipts),
    artifactCount: len(obj.artifacts),
    usageTokens: numeric.length ? numeric.reduce((a, b) => a + b, 0) : null,
    summary: summarize(
      { summaries },
      {
        title: text(obj.title),
        objective: text(obj.objective),
        summary: text(obj.summary),
      },
    ),
  };
}

export interface NormalizedSessionHeader {
  id: string | null;
  version: number | null;
  startedAt: string | null;
  project: string | null;
  parentSessionId: string | null;
}

export function normalizeSessionHeader(h: unknown): NormalizedSessionHeader | null {
  const obj = object(h);
  if (!obj || obj.type !== 'session') return null;
  return {
    id: safeId(obj.id),
    version: int(obj.version),
    startedAt: date(obj.timestamp),
    project:
      typeof obj.cwd === 'string'
        ? (safeLabel(basename(obj.cwd)) ?? 'Unknown project')
        : null,
    parentSessionId: sessionKey(obj.parentSession),
  };
}

export interface NormalizedSessionEntry {
  type: string;
  at: string | null;
  role: string | null;
  customType: string | null;
  model: string | null;
  thinkingLevel: string | null;
  goal: Record<string, unknown> | null;
}

// Session entry metadata: type, time, message role and the allowlisted model, thinking-level and
// goal-state fields. The content of any message, tool call or custom entry is never returned.
export function normalizeSessionEntry(e: unknown): NormalizedSessionEntry | null {
  const obj = object(e);
  if (!obj) return null;
  const type = enumLabel(obj.type);
  if (!type) return null;
  const message = type === 'message' ? object(obj.message) : null;
  return {
    type,
    at: date(obj.timestamp),
    role: message ? enumLabel(message.role) : null,
    customType: type === 'custom' ? enumLabel(obj.customType) : null,
    model:
      type === 'model_change' &&
      typeof obj.provider === 'string' &&
      typeof obj.modelId === 'string'
        ? safeLabel(`${obj.provider}/${obj.modelId}`)
        : null,
    thinkingLevel:
      type === 'thinking_level_change' ? enumLabel(obj.thinkingLevel) : null,
    goal: type === 'custom' && obj.customType === 'goal-state' ? object(obj.data) : null,
  };
}

export type NormalizedGoal = Omit<GoalRecord, 'sessionId'>;

// Agent goal as Pi persists it in a goal-state custom entry. Objective and criteria text is opt-in.
export function normalizeGoal(
  data: unknown,
  { summaries = false }: { summaries?: boolean } = {},
): NormalizedGoal | null {
  const obj = object(data);
  const goalId = safeId(obj?.goalId);
  if (!goalId || !obj) return null;
  const criteria = Array.isArray(obj.successCriteria)
    ? obj.successCriteria.filter(
        (s): s is string => typeof s === 'string' && Boolean(s.trim()),
      )
    : null;
  const budgetObj = object(obj.budget);
  return {
    goalId,
    slug:
      typeof obj.slug === 'string' && obj.slug.length <= 64 && SLUG.test(obj.slug)
        ? obj.slug
        : null,
    status: enumLabel(obj.status),
    phase: enumLabel(obj.phase),
    tokensUsed: num(obj.tokensUsed),
    budget: num(budgetObj?.tokens) ?? num(obj.budget),
    timeStartedAt: date(obj.timeStartedAt),
    criterionCount: len(obj.successCriteria),
    summary: summarize(
      { summaries },
      {
        objective: text(obj.objective),
        criteria: criteria?.length ? criteria.join('\n') : undefined,
      },
    ),
  };
}
