// PCC-007: bounded, read-only soft-budgets loader for the read-only observability surface.
// Reads only via O_RDONLY | O_NOFOLLOW with strict path-safety, size cap, and (mtime, size)
// stat-caching so quiet indexer.update() calls do NOT re-read unchanged budget files. Never
// touches disk in demoMode; programmatic config takes precedence over file; on any failure
// returns a `config-error-fallback` snapshot with safe advisory defaults. ALL diagnostic
// messages are static — the raw budgetsFile path, raw key names, and raw unknown field names
// are NEVER echoed back to callers.
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { BUDGET_LIMITS } from '../shared/constants.js';
import type {
  BudgetEvaluation,
  BudgetsConfigDiagnostic,
  BudgetsConfigInput,
  BudgetsSnapshot,
  BudgetThresholdSet,
  ModelTaskType,
  NormalizedBudgetsPolicy,
} from '../shared/types.js';
import { createDefaultBudgetsPolicy } from '../shared/efficiency.js';

const TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const PROJECT_KEY_RE = /^[A-Za-z0-9._ -]{1,80}$/;
const TASK_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ROLE_KEYS: ReadonlyArray<Exclude<ModelTaskType, 'unmapped'>> = [
  'parent',
  'planner',
  'design',
  'implementation',
  'qa',
  'reviewer',
];

const ROLE_KEY_SET = new Set<string>(ROLE_KEYS);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0);

// Allowed top-level keys; anything else -> `unsupported-field` warning.
const ALLOWED_TOP_KEYS = new Set([
  'schemaVersion',
  'defaults',
  'roles',
  'projects',
  'tasks',
]);

const ALLOWED_DEFAULTS_KEYS = new Set(['contextWarnTokens', 'contextHighTokens', 'warnRatio']);

const ALLOWED_THRESHOLD_KEYS = new Set([
  'tokensWarn',
  'tokensSoft',
  'wallTimeWarnMs',
  'wallTimeSoftMs',
  'contextWarnTokens',
  'contextHighTokens',
]);

// Strict diagnostic messages — NEVER include the raw budgetsFile path or any raw key name.
const MSG = Object.freeze({
  pathTraversal: 'Budgets file path contains a traversal segment or NUL byte.',
  fileNotFound: 'Budgets file does not exist.',
  symlinkRejected: 'Budgets file must be a regular file (symlinks rejected).',
  unreadableFile: 'Budgets file is not a regular file (directory, FIFO, or socket).',
  fileTooLarge: 'Budgets file exceeds the configured size limit.',
  malformedJson: 'Budgets file is not valid JSON.',
  invalidSchemaRoot: 'Budgets root must be a JSON object.',
  invalidSchemaVersion: 'Budgets schemaVersion is unsupported (expected undefined or 1).',
  unsupportedField: 'Budgets file contains an unsupported field.',
  unknownRole: 'Budgets file references an unknown role.',
  invalidDefaults: 'Budgets defaults block failed validation.',
  invalidThresholds: 'Budgets threshold set failed validation.',
  invalidProjectKey: 'Budgets file contains an unsafe project key.',
  invalidTaskKey: 'Budgets file contains an unsafe task key.',
  ruleLimitExceeded: 'Budgets file exceeded the rule count cap for a section.',
  programmaticOk: 'Programmatic budgets config accepted.',
  cliOk: 'CLI budgets config loaded.',
});

const validRawPath = (s: unknown): s is string =>
  typeof s === 'string' && s.trim().length > 0 && !s.includes('\0') && !TRAVERSAL_RE.test(s);

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const inRangeInt = (v: unknown, lo: number, hi: number): v is number =>
  finite(v) && Number.isInteger(v) && v >= lo && v <= hi;

const policyForMode = (mode: BudgetsSnapshot['mode']): NormalizedBudgetsPolicy => {
  if (mode === 'demo-synthetic') return createDefaultBudgetsPolicy('demo-synthetic');
  return createDefaultBudgetsPolicy(mode);
};

const makeError = (
  code: BudgetsConfigDiagnostic['code'],
  severity: BudgetsConfigDiagnostic['severity'],
  message: string,
): BudgetsConfigDiagnostic => ({ code, severity, message });

const cappedPush = (
  issues: BudgetsConfigDiagnostic[],
  diag: BudgetsConfigDiagnostic,
): void => {
  if (issues.length >= BUDGET_LIMITS.maxIssues) return;
  issues.push(diag);
};

// Build a fallback policy carrying a single diagnostic; `configLoaded=false`, advisory defaults.
const fallbackPolicy = (
  mode: BudgetsSnapshot['mode'],
  diag: BudgetsConfigDiagnostic,
): NormalizedBudgetsPolicy => {
  const p = createDefaultBudgetsPolicy(mode);
  p.mode = mode;
  p.configLoaded = false;
  cappedPush(p.issues, diag);
  return p;
};

const validateThresholdPair = (
  set: BudgetThresholdSet,
  issues: BudgetsConfigDiagnostic[],
): BudgetThresholdSet => {
  const out: BudgetThresholdSet = { ...set };
  // tokensWarn <= tokensSoft (both finite ints in [1, maxTokensThreshold])
  if (
    (out.tokensWarn !== undefined && out.tokensWarn !== null) ||
    (out.tokensSoft !== undefined && out.tokensSoft !== null)
  ) {
    const wOk = out.tokensWarn === null || out.tokensWarn === undefined || inRangeInt(out.tokensWarn, 1, BUDGET_LIMITS.maxTokensThreshold);
    const sOk = out.tokensSoft === null || out.tokensSoft === undefined || inRangeInt(out.tokensSoft, 1, BUDGET_LIMITS.maxTokensThreshold);
    const orderOk =
      out.tokensWarn === null ||
      out.tokensWarn === undefined ||
      out.tokensSoft === null ||
      out.tokensSoft === undefined ||
      (finite(out.tokensWarn) && finite(out.tokensSoft) && out.tokensWarn <= out.tokensSoft);
    if (!(wOk && sOk && orderOk)) {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.invalidThresholds));
      out.tokensWarn = null;
      out.tokensSoft = null;
    }
  }
  // wallTimeWarnMs <= wallTimeSoftMs
  if (
    (out.wallTimeWarnMs !== undefined && out.wallTimeWarnMs !== null) ||
    (out.wallTimeSoftMs !== undefined && out.wallTimeSoftMs !== null)
  ) {
    const wOk = out.wallTimeWarnMs === null || out.wallTimeWarnMs === undefined || inRangeInt(out.wallTimeWarnMs, BUDGET_LIMITS.minWallTimeMs, BUDGET_LIMITS.maxWallTimeMs);
    const sOk = out.wallTimeSoftMs === null || out.wallTimeSoftMs === undefined || inRangeInt(out.wallTimeSoftMs, BUDGET_LIMITS.minWallTimeMs, BUDGET_LIMITS.maxWallTimeMs);
    const orderOk =
      out.wallTimeWarnMs === null ||
      out.wallTimeWarnMs === undefined ||
      out.wallTimeSoftMs === null ||
      out.wallTimeSoftMs === undefined ||
      (finite(out.wallTimeWarnMs) && finite(out.wallTimeSoftMs) && out.wallTimeWarnMs <= out.wallTimeSoftMs);
    if (!(wOk && sOk && orderOk)) {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.invalidThresholds));
      out.wallTimeWarnMs = null;
      out.wallTimeSoftMs = null;
    }
  }
  // contextWarnTokens <= contextHighTokens
  if (
    (out.contextWarnTokens !== undefined && out.contextWarnTokens !== null) ||
    (out.contextHighTokens !== undefined && out.contextHighTokens !== null)
  ) {
    const wOk = out.contextWarnTokens === null || out.contextWarnTokens === undefined || inRangeInt(out.contextWarnTokens, 1, BUDGET_LIMITS.maxTokensThreshold);
    const sOk = out.contextHighTokens === null || out.contextHighTokens === undefined || inRangeInt(out.contextHighTokens, 1, BUDGET_LIMITS.maxTokensThreshold);
    const orderOk =
      out.contextWarnTokens === null ||
      out.contextWarnTokens === undefined ||
      out.contextHighTokens === null ||
      out.contextHighTokens === undefined ||
      (finite(out.contextWarnTokens) && finite(out.contextHighTokens) && out.contextWarnTokens <= out.contextHighTokens);
    if (!(wOk && sOk && orderOk)) {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.invalidThresholds));
      out.contextWarnTokens = null;
      out.contextHighTokens = null;
    }
  }
  return out;
};

const parseThresholdSet = (
  raw: unknown,
  issues: BudgetsConfigDiagnostic[],
): BudgetThresholdSet | null => {
  if (!isObject(raw)) return null;
  const out: BudgetThresholdSet = {};
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_THRESHOLD_KEYS.has(k)) {
      // Unknown threshold key: warn without echoing the key name.
      cappedPush(issues, makeError('unsupported-field', 'warning', MSG.unsupportedField));
      continue;
    }
    const v = (raw as Record<string, unknown>)[k];
    if (v === null || v === undefined) {
      (out as Record<string, unknown>)[k] = null;
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      cappedPush(issues, makeError('invalid-schema', 'warning', MSG.invalidThresholds));
      continue;
    }
    (out as Record<string, unknown>)[k] = v;
  }
  return validateThresholdPair(out, issues);
};

/**
 * Pure schema validator. Given `raw` parsed JSON, `source` and `mode`, returns a normalized
 * policy. Always includes the safe advisory defaults; populates `issues[]` with diagnostics
 * but never echoes unknown key names. Pure function — does no I/O. Safe to call from tests.
 */
export function validateBudgetsInput(
  raw: unknown,
  source: BudgetEvaluation['source'],
  mode: BudgetsSnapshot['mode'],
): NormalizedBudgetsPolicy {
  const policy = policyForMode(mode);
  policy.source = source;
  const issues: BudgetsConfigDiagnostic[] = [];
  // A whole section of the wrong type means the file cannot be trusted as written: fall back to
  // advisory defaults rather than silently ignoring the owner's intended rules.
  let sectionError = false;

  if (!isObject(raw)) {
    cappedPush(issues, makeError('invalid-schema', 'error', MSG.invalidSchemaRoot));
    policy.issues = issues;
    policy.mode = 'config-error-fallback';
    policy.configLoaded = false;
    return policy;
  }

  // schemaVersion
  const schemaVersion = raw.schemaVersion;
  if (schemaVersion !== undefined && schemaVersion !== 1) {
    cappedPush(issues, makeError('invalid-schema', 'error', MSG.invalidSchemaVersion));
    policy.issues = issues;
    policy.mode = 'config-error-fallback';
    policy.configLoaded = false;
    return policy;
  }

  // Top-level unknown keys (warn, never echo key)
  for (const k of Object.keys(raw)) {
    if (!ALLOWED_TOP_KEYS.has(k)) {
      cappedPush(issues, makeError('unsupported-field', 'warning', MSG.unsupportedField));
    }
  }

  // defaults
  if (raw.defaults !== undefined) {
    if (isObject(raw.defaults)) {
      for (const k of Object.keys(raw.defaults)) {
        if (!ALLOWED_DEFAULTS_KEYS.has(k)) {
          cappedPush(issues, makeError('unsupported-field', 'warning', MSG.unsupportedField));
          continue;
        }
      }
      const ctxWarn = (raw.defaults as Record<string, unknown>).contextWarnTokens;
      const ctxHigh = (raw.defaults as Record<string, unknown>).contextHighTokens;
      const warnRatio = (raw.defaults as Record<string, unknown>).warnRatio;
      let bad = false;
      let nextWarn = policy.defaults.contextWarnTokens;
      let nextHigh = policy.defaults.contextHighTokens;
      let nextRatio = policy.defaults.warnRatio;
      if (ctxWarn !== undefined) {
        if (inRangeInt(ctxWarn, 1, BUDGET_LIMITS.maxTokensThreshold)) nextWarn = ctxWarn;
        else bad = true;
      }
      if (ctxHigh !== undefined) {
        if (inRangeInt(ctxHigh, 1, BUDGET_LIMITS.maxTokensThreshold)) nextHigh = ctxHigh;
        else bad = true;
      }
      if (nextWarn > nextHigh) {
        bad = true;
      }
      if (warnRatio !== undefined) {
        if (typeof warnRatio === 'number' && Number.isFinite(warnRatio) && warnRatio > 0 && warnRatio <= 1) {
          nextRatio = warnRatio;
        } else {
          bad = true;
        }
      }
      if (bad) {
        cappedPush(issues, makeError('invalid-schema', 'warning', MSG.invalidDefaults));
      } else {
        policy.defaults.contextWarnTokens = nextWarn;
        policy.defaults.contextHighTokens = nextHigh;
        policy.defaults.warnRatio = nextRatio;
      }
    } else {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.invalidDefaults));
      sectionError = true;
    }
  }

  // roles
  if (raw.roles !== undefined) {
    if (isObject(raw.roles)) {
      const seen = new Set<string>();
      for (const k of Object.keys(raw.roles)) {
        if (FORBIDDEN_KEYS.has(k) || !ROLE_KEY_SET.has(k)) {
          cappedPush(issues, makeError('unsupported-field', 'warning', MSG.unknownRole));
          continue;
        }
        if (seen.size >= BUDGET_LIMITS.maxRoleRules) {
          cappedPush(issues, makeError('rule-limit-exceeded', 'warning', MSG.ruleLimitExceeded));
          continue;
        }
        seen.add(k);
        const parsed = parseThresholdSet((raw.roles as Record<string, unknown>)[k], issues);
        if (parsed) {
          policy.roles[k as Exclude<ModelTaskType, 'unmapped'>] = parsed;
        }
      }
    } else {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.unsupportedField));
      sectionError = true;
    }
  }

  // projects
  if (raw.projects !== undefined) {
    if (isObject(raw.projects)) {
      let kept = 0;
      for (const k of Object.keys(raw.projects)) {
        if (FORBIDDEN_KEYS.has(k) || !PROJECT_KEY_RE.test(k)) {
          cappedPush(issues, makeError('invalid-schema', 'warning', MSG.invalidProjectKey));
          continue;
        }
        if (kept >= BUDGET_LIMITS.maxProjectRules) {
          cappedPush(issues, makeError('rule-limit-exceeded', 'warning', MSG.ruleLimitExceeded));
          continue;
        }
        const parsed = parseThresholdSet((raw.projects as Record<string, unknown>)[k], issues);
        if (parsed) {
          policy.projects[k] = parsed;
          kept += 1;
        }
      }
    } else {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.unsupportedField));
      sectionError = true;
    }
  }

  // tasks
  if (raw.tasks !== undefined) {
    if (isObject(raw.tasks)) {
      let kept = 0;
      for (const k of Object.keys(raw.tasks)) {
        if (FORBIDDEN_KEYS.has(k) || !TASK_KEY_RE.test(k)) {
          cappedPush(issues, makeError('invalid-schema', 'warning', MSG.invalidTaskKey));
          continue;
        }
        if (kept >= BUDGET_LIMITS.maxTaskRules) {
          cappedPush(issues, makeError('rule-limit-exceeded', 'warning', MSG.ruleLimitExceeded));
          continue;
        }
        const parsed = parseThresholdSet((raw.tasks as Record<string, unknown>)[k], issues);
        if (parsed) {
          policy.tasks[k] = parsed;
          kept += 1;
        }
      }
    } else {
      cappedPush(issues, makeError('invalid-schema', 'error', MSG.unsupportedField));
      sectionError = true;
    }
  }

  policy.issues = issues.slice(0, BUDGET_LIMITS.maxIssues);
  if (sectionError) {
    policy.mode = 'config-error-fallback';
    policy.configLoaded = false;
    const safe = policyForMode('config-error-fallback');
    policy.roles = safe.roles;
    policy.projects = safe.projects;
    policy.tasks = safe.tasks;
    policy.defaults = safe.defaults;
    return policy;
  }
  // Mode precedence: programmatic vs CLI
  if (source === 'programmatic-config') policy.mode = 'programmatic-config';
  else if (source === 'cli-config') policy.mode = 'cli-config';
  policy.configLoaded = true;
  return policy;
}

const readBudgetsText = async (filePath: string): Promise<string | null> => {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    f = await open(filePath, OPEN_FLAGS);
    const s = await f.stat();
    if (!s.isFile() || s.size > BUDGET_LIMITS.maxFileBytes) return null;
    const b = Buffer.alloc(s.size);
    const { bytesRead } = await f.read(b, 0, s.size, 0);
    return b.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    await f?.close();
  }
};

export interface LoadBudgetsOptions {
  budgetsFile?: string | null;
  budgets?: BudgetsConfigInput | null;
  demoMode?: boolean;
}

const resolveFromFile = async (
  budgetsFile: string,
): Promise<{ raw: unknown; issues: BudgetsConfigDiagnostic[] }> => {
  // 1) NUL & traversal rejection BEFORE resolve()
  if (!validRawPath(budgetsFile)) {
    return { raw: null, issues: [makeError('path-traversal-rejected', 'error', MSG.pathTraversal)] };
  }
  const abs = resolve(budgetsFile);
  // 2) lstat checks
  let st: Awaited<ReturnType<typeof lstat>> | null;
  try {
    st = await lstat(abs);
  } catch (e: unknown) {
    const code = (e as { code?: string } | null)?.code;
    if (code === 'ENOENT') {
      return { raw: null, issues: [makeError('file-not-found', 'error', MSG.fileNotFound)] };
    }
    return { raw: null, issues: [makeError('unreadable-file', 'error', MSG.unreadableFile)] };
  }
  if (st.isSymbolicLink()) {
    return { raw: null, issues: [makeError('symlink-rejected', 'error', MSG.symlinkRejected)] };
  }
  if (!st.isFile()) {
    return { raw: null, issues: [makeError('unreadable-file', 'error', MSG.unreadableFile)] };
  }
  if (st.size > BUDGET_LIMITS.maxFileBytes) {
    return { raw: null, issues: [makeError('file-too-large', 'error', MSG.fileTooLarge)] };
  }
  // 3) Strict open + bounded read
  const text = await readBudgetsText(abs);
  if (text === null) {
    return { raw: null, issues: [makeError('unreadable-file', 'error', MSG.unreadableFile)] };
  }
  // 4) Parse JSON
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { raw: null, issues: [makeError('malformed-json', 'error', MSG.malformedJson)] };
  }
  return { raw: parsed, issues: [] };
};

/**
 * Async loader: programmatic config wins, then a file is loaded only when explicitly
 * supplied and the file is reachable + valid. `demoMode === true` short-circuits to
 * safe demo defaults with ZERO disk access. Any failure returns a `config-error-fallback`
 * policy carrying safe advisory defaults + the failing diagnostic.
 */
export async function loadBudgetsConfig(opts?: LoadBudgetsOptions): Promise<NormalizedBudgetsPolicy> {
  const o = opts ?? {};
  if (o.demoMode === true) {
    return createDefaultBudgetsPolicy('demo-synthetic');
  }
  // Programmatic config wins outright.
  if (o.budgets && typeof o.budgets === 'object') {
    return validateBudgetsInput(o.budgets, 'programmatic-config', 'programmatic-config');
  }
  if (typeof o.budgetsFile === 'string' && o.budgetsFile.length > 0) {
    const { raw, issues } = await resolveFromFile(o.budgetsFile);
    if (raw === null) {
      const diag = issues[0] ?? makeError('unreadable-file', 'error', MSG.unreadableFile);
      return fallbackPolicy('config-error-fallback', diag);
    }
    const policy = validateBudgetsInput(raw, 'cli-config', 'cli-config');
    if (policy.issues.length === 0 && issues.length > 0) {
      // Edge case — JSON parsed but validation produced no own issues while pre-validation
      // flagged something (e.g. the schemaVersion path). Surface the upstream error.
      return fallbackPolicy('config-error-fallback', issues[0]);
    }
    return policy;
  }
  return createDefaultBudgetsPolicy('default-advisory');
}

interface StatCache {
  size: number;
  mtimeMs: number;
}

interface LoaderOptions extends LoadBudgetsOptions {
  now?: () => number;
  stat?: (filePath: string) => Promise<{ size: number; mtimeMs: number } | null>;
}

interface LoaderHandle {
  load(): Promise<{ policy: NormalizedBudgetsPolicy; readPerformed: boolean }>;
}

const defaultStat = async (filePath: string): Promise<{ size: number; mtimeMs: number } | null> => {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
};

/**
 * Factory for a budgets loader with `{ size, mtimeMs }` stat caching keyed on the
 * *resolved* (and path-validated) absolute file path. A quiet `update()` whose `budgetsFile`
 * is unchanged will return `readPerformed: false` and the SAME policy object as the prior
 * call. Mutations to size/mtime or removal of the file force a fresh load.
 */
export function createBudgetsLoader(opts?: LoaderOptions): LoaderHandle {
  const o = opts ?? {};
  const statFn = o.stat ?? defaultStat;
  let lastPolicy: NormalizedBudgetsPolicy | null = null;
  let lastStat: StatCache | null = null;
  let lastAbsPath: string | null = null;

  return {
    async load(): Promise<{ policy: NormalizedBudgetsPolicy; readPerformed: boolean }> {
      // demoMode / programmatic / missing file => no file I/O at all
      if (o.demoMode === true) {
        const next = createDefaultBudgetsPolicy('demo-synthetic');
        lastPolicy = next;
        lastStat = null;
        lastAbsPath = null;
        return { policy: next, readPerformed: false };
      }
      if (o.budgets && typeof o.budgets === 'object') {
        const next = validateBudgetsInput(o.budgets, 'programmatic-config', 'programmatic-config');
        lastPolicy = next;
        lastStat = null;
        lastAbsPath = null;
        return { policy: next, readPerformed: false };
      }
      const file = typeof o.budgetsFile === 'string' && o.budgetsFile.length > 0 ? o.budgetsFile : null;
      if (file === null) {
        const next = createDefaultBudgetsPolicy('default-advisory');
        lastPolicy = next;
        lastStat = null;
        lastAbsPath = null;
        return { policy: next, readPerformed: false };
      }
      if (!validRawPath(file)) {
        const next = fallbackPolicy('config-error-fallback', makeError('path-traversal-rejected', 'error', MSG.pathTraversal));
        lastPolicy = next;
        lastStat = null;
        lastAbsPath = null;
        return { policy: next, readPerformed: false };
      }
      const abs = resolve(file);
      const freshStat = await statFn(abs);
      if (
        freshStat !== null &&
        lastStat !== null &&
        lastAbsPath === abs &&
        freshStat.size === lastStat.size &&
        freshStat.mtimeMs === lastStat.mtimeMs &&
        lastPolicy !== null
      ) {
        return { policy: lastPolicy, readPerformed: false };
      }
      // Cache miss: actually load + parse.
      const next = await loadBudgetsConfig({ ...o, budgetsFile: abs });
      lastPolicy = next;
      lastStat = freshStat;
      lastAbsPath = abs;
      return { policy: next, readPerformed: true };
    },
  };
}
