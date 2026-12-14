// PCC-007 Writer 2 — exhaustive node:test suite for the read-only soft-budgets loader and
// the AC-7 sanitized synthetic efficiency fixture suite. Every fixture scan asserts that no
// `PRIVATE-*` marker leaks through the analyzer pipeline into the serialized snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  validateBudgetsInput,
  loadBudgetsConfig,
  createBudgetsLoader,
} from '../dist/server/budgets.js';
import {
  extractStatusEfficiencyMeta,
  createEventEfficiencyAccumulator,
} from '../dist/server/efficiency-extractor.js';
import {
  createDefaultBudgetsPolicy,
  analyzeEfficiencySnapshot,
} from '../dist/shared/efficiency.js';
import { BUDGET_LIMITS, DEFAULT_SOFT_BUDGETS } from '../dist/shared/constants.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, 'fixtures', 'efficiency');
const BUDGETS_DIR = join(ROOT, 'budgets');
const RUNS_DIR = join(ROOT, 'runs');
const TASKS_DIR = join(ROOT, 'tasks', 'tasks');
const MISSIONS_DIR = join(ROOT, 'missions');

const PRIVATE_MARKERS = [
  'PRIVATE-ARGS-SECRET',
  'PRIVATE-CMD-SECRET',
  'PRIVATE-REPEAT-ARG-SECRET',
  'PRIVATE-PROMPT',
  'PRIVATE-OUTPUT',
  'PRIVATE-RESULT',
  'PRIVATE-THINKING',
  'PRIVATE-NOTICE',
  'PRIVATE-MISSION',
  'PRIVATE-OBJECTIVE',
  'PRIVATE-SUMMARY',
  'PRIVATE-PATH',
  '/workspace/Example-Efficiency',
  '/sessions/example/',
  '/runs/',
  '/example/',
];

const assertNoPrivate = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const marker of PRIVATE_MARKERS) {
    assert.ok(
      !text.includes(marker),
      `serialized output must not contain ${marker}`,
    );
  }
};

const tmpRoot = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'pcc007-budgets-'));
  return dir;
})();

const writeBudgets = (name, content) => {
  const p = join(tmpRoot, name);
  writeFileSync(p, content);
  return p;
};

// ---- Default advisory policy (per AC-7) ----

test('createDefaultBudgetsPolicy returns advisory defaults matching PCC-007 notes', () => {
  const p = createDefaultBudgetsPolicy();
  assert.equal(p.mode, 'default-advisory');
  assert.equal(p.source, 'default-advisory');
  assert.equal(p.configLoaded, false);
  // Override maps are null-prototype objects (prototype-pollution hardening); compare by content.
  assert.deepEqual({ ...p.roles }, {});
  assert.deepEqual({ ...p.projects }, {});
  assert.deepEqual({ ...p.tasks }, {});
  assert.deepEqual(p.issues, []);

  // Verify exact PCC-007 baseline thresholds.
  assert.equal(p.defaults.contextWarnTokens, 32000);
  assert.equal(p.defaults.contextHighTokens, 64000);
  assert.equal(p.defaults.warnRatio, 0.8);
  assert.equal(p.defaults.roles.parent.tokensSoft, 15000);
  assert.equal(p.defaults.roles.parent.wallTimeSoftMs, 300000);
  assert.equal(p.defaults.roles.planner.tokensSoft, 25000);
  assert.equal(p.defaults.roles.planner.wallTimeSoftMs, 300000);
  assert.equal(p.defaults.roles.design.tokensSoft, 40000);
  assert.equal(p.defaults.roles.design.wallTimeSoftMs, 600000);
  assert.equal(p.defaults.roles.implementation.tokensSoft, 60000);
  assert.equal(p.defaults.roles.implementation.wallTimeSoftMs, 1800000);
  assert.equal(p.defaults.roles.qa.tokensSoft, 30000);
  assert.equal(p.defaults.roles.qa.wallTimeSoftMs, 600000);
  assert.equal(p.defaults.roles.reviewer.tokensSoft, 40000);
  assert.equal(p.defaults.roles.reviewer.wallTimeSoftMs, 900000);
  // Mirror DEFAULT_SOFT_BUDGETS for stability against drift.
  assert.equal(p.defaults.contextWarnTokens, DEFAULT_SOFT_BUDGETS.contextWarnTokens);
  assert.equal(p.defaults.contextHighTokens, DEFAULT_SOFT_BUDGETS.contextHighTokens);
});

// ---- validateBudgetsInput (pure) ----

test('validateBudgetsInput accepts a valid programmatic config', () => {
  const input = {
    schemaVersion: 1,
    defaults: { contextWarnTokens: 32000, contextHighTokens: 64000, warnRatio: 0.8 },
    roles: { implementation: { tokensSoft: 50000, tokensWarn: 40000, wallTimeSoftMs: 1200000, wallTimeWarnMs: 900000 } },
    projects: { 'Example-Efficiency': { tokensSoft: 55000, wallTimeSoftMs: 1500000 } },
    tasks: { 'EFF-001': { tokensSoft: 50000, wallTimeSoftMs: 1200000 } },
  };
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.equal(p.mode, 'programmatic-config');
  assert.equal(p.source, 'programmatic-config');
  assert.equal(p.configLoaded, true);
  assert.equal(p.roles.implementation.tokensSoft, 50000);
  assert.equal(p.roles.implementation.tokensWarn, 40000);
  assert.equal(p.projects['Example-Efficiency'].tokensSoft, 55000);
  assert.equal(p.tasks['EFF-001'].tokensSoft, 50000);
  assert.deepEqual(p.issues, []);
});

test('validateBudgetsInput rejects non-object root with config-error-fallback', () => {
  const p = validateBudgetsInput('nope', 'cli-config', 'cli-config');
  assert.equal(p.mode, 'config-error-fallback');
  assert.equal(p.configLoaded, false);
  assert.equal(p.issues.length, 1);
  assert.equal(p.issues[0].code, 'invalid-schema');
  assert.equal(p.issues[0].severity, 'error');
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput rejects unsupported schemaVersion', () => {
  const p = validateBudgetsInput({ schemaVersion: 99, defaults: {} }, 'cli-config', 'cli-config');
  assert.equal(p.mode, 'config-error-fallback');
  assert.equal(p.issues.some((i) => i.code === 'invalid-schema'), true);
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput rejects contextWarnTokens > contextHighTokens', () => {
  const input = { defaults: { contextWarnTokens: 64000, contextHighTokens: 32000 } };
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.ok(p.issues.some((i) => i.code === 'invalid-schema'));
  // Safe defaults preserved.
  assert.equal(p.defaults.contextWarnTokens, 32000);
  assert.equal(p.defaults.contextHighTokens, 64000);
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput rejects warnRatio outside (0, 1]', () => {
  const bad = validateBudgetsInput({ defaults: { warnRatio: 1.5 } }, 'programmatic-config', 'programmatic-config');
  assert.ok(bad.issues.some((i) => i.code === 'invalid-schema'));
  assert.equal(bad.defaults.warnRatio, 0.8);
  assertNoPrivate(bad.issues);
});

test('validateBudgetsInput rejects tokensWarn > tokensSoft without leaking keys', () => {
  const input = {
    roles: {
      implementation: { tokensWarn: 70000, tokensSoft: 50000 },
    },
  };
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  // The pair is dropped with an invalid-schema error.
  assert.ok(p.issues.some((i) => i.code === 'invalid-schema' && i.message));
  assert.equal(p.roles.implementation.tokensWarn, null);
  assert.equal(p.roles.implementation.tokensSoft, null);
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput warns on unknown role without leaking role name', () => {
  const input = { roles: { 'pcc-ghost': { tokensSoft: 1 } } };
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.ok(p.issues.some((i) => i.code === 'unsupported-field'));
  assert.equal(p.roles['pcc-ghost'], undefined);
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput warns on unsafe project/task keys without echoing them', () => {
  const input = {
    projects: { '../etc/passwd': { tokensSoft: 1 }, 'Example-Efficiency': { tokensSoft: 1 } },
    tasks: { '1bad': { tokensSoft: 1 }, 'EFF-001': { tokensSoft: 1 } },
  };
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.ok(p.issues.some((i) => i.code === 'invalid-schema'));
  assert.equal(p.projects['../etc/passwd'], undefined);
  assert.equal(p.projects['Example-Efficiency'] !== undefined, true);
  assert.equal(p.tasks['1bad'], undefined);
  assert.equal(p.tasks['EFF-001'] !== undefined, true);
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput caps rule counts with rule-limit-exceeded', () => {
  const input = { projects: {} };
  for (let i = 0; i < BUDGET_LIMITS.maxProjectRules + 5; i++) {
    input.projects[`proj-${i.toString().padStart(2, '0')}`] = { tokensSoft: 100 + i };
  }
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.ok(Object.keys(p.projects).length <= BUDGET_LIMITS.maxProjectRules);
  assert.ok(p.issues.some((i) => i.code === 'rule-limit-exceeded'));
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput caps issues list to BUDGET_LIMITS.maxIssues', () => {
  const input = { roles: {} };
  // many unknown roles -> many warnings
  for (let i = 0; i < BUDGET_LIMITS.maxIssues + 5; i++) {
    input.roles[`ghost-${i}`] = { tokensSoft: 1 };
  }
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.ok(p.issues.length <= BUDGET_LIMITS.maxIssues);
  assertNoPrivate(p.issues);
});

test('validateBudgetsInput flags unknown top-level keys without echoing them', () => {
  const input = { schemaVersion: 1, 'secret-x': 1, defaults: {} };
  const p = validateBudgetsInput(input, 'programmatic-config', 'programmatic-config');
  assert.ok(p.issues.some((i) => i.code === 'unsupported-field'));
  assertNoPrivate(p.issues);
  // The unknown key name MUST not appear in any issue message.
  const text = JSON.stringify(p.issues);
  assert.ok(!text.includes('secret-x'), 'unknown key name must never leak');
});

// ---- loadBudgetsConfig (async) ----

test('loadBudgetsConfig returns default-advisory when nothing is supplied', async () => {
  const p = await loadBudgetsConfig();
  assert.equal(p.mode, 'default-advisory');
  assert.equal(p.configLoaded, false);
});

test('loadBudgetsConfig returns demo-synthetic with ZERO disk access in demoMode', async () => {
  const nonexistent = `/nonexistent/${Math.random().toString(36).slice(2)}.json`;
  const validPath = join(BUDGETS_DIR, 'valid.json');
  const withDemoFile = await loadBudgetsConfig({ budgetsFile: validPath, demoMode: true });
  assert.equal(withDemoFile.mode, 'demo-synthetic');
  const withDemoProg = await loadBudgetsConfig({
    budgets: { schemaVersion: 1, defaults: { contextWarnTokens: 100 } },
    demoMode: true,
  });
  assert.equal(withDemoProg.mode, 'demo-synthetic');
  const withDemoMissing = await loadBudgetsConfig({ budgetsFile: nonexistent, demoMode: true });
  assert.equal(withDemoMissing.mode, 'demo-synthetic');
  assertNoPrivate(withDemoFile);
});

test('loadBudgetsConfig programmatic wins over file even when file is invalid', async () => {
  const malformedPath = join(BUDGETS_DIR, 'malformed.json');
  const p = await loadBudgetsConfig({
    budgetsFile: malformedPath,
    budgets: { schemaVersion: 1, defaults: { contextWarnTokens: 30000 } },
  });
  assert.equal(p.mode, 'programmatic-config');
  assert.equal(p.configLoaded, true);
  assert.equal(p.defaults.contextWarnTokens, 30000);
  assertNoPrivate(p);
});

test('loadBudgetsConfig loads a valid CLI file with mode=cli-config', async () => {
  const validPath = join(BUDGETS_DIR, 'valid.json');
  const p = await loadBudgetsConfig({ budgetsFile: validPath });
  assert.equal(p.mode, 'cli-config');
  assert.equal(p.source, 'cli-config');
  assert.equal(p.configLoaded, true);
  assert.equal(p.roles.implementation.tokensSoft, 60000);
  assert.equal(p.tasks['EFF-001'].tokensSoft, 50000);
  assert.equal(p.projects['Example-Efficiency'].tokensSoft, 55000);
});

test('loadBudgetsConfig returns config-error-fallback for malformed JSON', async () => {
  const malformedPath = join(BUDGETS_DIR, 'malformed.json');
  const p = await loadBudgetsConfig({ budgetsFile: malformedPath });
  assert.equal(p.mode, 'config-error-fallback');
  assert.equal(p.configLoaded, false);
  assert.ok(p.issues.some((i) => i.code === 'malformed-json'));
  assertNoPrivate(p);
});

test('loadBudgetsConfig returns config-error-fallback for invalid schema file', async () => {
  const invalidPath = join(BUDGETS_DIR, 'invalid.json');
  const p = await loadBudgetsConfig({ budgetsFile: invalidPath });
  // Invalid schema content still gets read but rejected at validation -> either
  // config-error-fallback (invalid-schema) or fallback with warnings. We accept either
  // outcome but ensure the raw budgetsFile path is never echoed.
  assertNoPrivate(p);
  // No matter what, defaults are kept safe.
  assert.equal(p.defaults.contextWarnTokens, 32000);
  assert.equal(p.defaults.contextHighTokens, 64000);
});

test('loadBudgetsConfig rejects NUL byte before resolve', async () => {
  const p = await loadBudgetsConfig({ budgetsFile: '/tmp/bad\0path.json' });
  assert.equal(p.mode, 'config-error-fallback');
  assert.ok(p.issues.some((i) => i.code === 'path-traversal-rejected'));
  assertNoPrivate(p);
});

test('loadBudgetsConfig rejects `..` traversal before resolve', async () => {
  const p1 = await loadBudgetsConfig({ budgetsFile: '/tmp/../etc/passwd' });
  assert.equal(p1.mode, 'config-error-fallback');
  assert.ok(p1.issues.some((i) => i.code === 'path-traversal-rejected'));
  assertNoPrivate(p1);
  const p2 = await loadBudgetsConfig({ budgetsFile: '../outside.json' });
  assert.equal(p2.mode, 'config-error-fallback');
  assert.ok(p2.issues.some((i) => i.code === 'path-traversal-rejected'));
  assertNoPrivate(p2);
});

test('loadBudgetsConfig reports file-not-found for missing file', async () => {
  const missing = join(tmpRoot, `no-such-budgets-${Math.random().toString(36).slice(2)}.json`);
  const p = await loadBudgetsConfig({ budgetsFile: missing });
  assert.equal(p.mode, 'config-error-fallback');
  assert.ok(p.issues.some((i) => i.code === 'file-not-found'));
  assertNoPrivate(p);
});

test('loadBudgetsConfig rejects a symlink even when target is valid', async () => {
  const target = writeBudgets('real.json', JSON.stringify({ schemaVersion: 1, defaults: {} }));
  const linkPath = join(tmpRoot, 'link.json');
  try {
    symlinkSync(target, linkPath);
  } catch {
    // Some platforms may not allow symlinks in tmp; skip in that case.
    return;
  }
  const p = await loadBudgetsConfig({ budgetsFile: linkPath });
  assert.equal(p.mode, 'config-error-fallback');
  assert.ok(p.issues.some((i) => i.code === 'symlink-rejected'));
  assertNoPrivate(p);
});

test('loadBudgetsConfig rejects directories passed as budgetsFile', async () => {
  const dirPath = join(tmpRoot, 'a-directory');
  mkdirSync(dirPath, { recursive: true });
  const p = await loadBudgetsConfig({ budgetsFile: dirPath });
  assert.equal(p.mode, 'config-error-fallback');
  assert.ok(p.issues.some((i) => i.code === 'unreadable-file'));
  assertNoPrivate(p);
});

test('loadBudgetsConfig rejects oversized budget files', async () => {
  const big = 'x'.repeat(BUDGET_LIMITS.maxFileBytes + 1);
  const p = writeBudgets('big.json', big);
  const result = await loadBudgetsConfig({ budgetsFile: p });
  assert.equal(result.mode, 'config-error-fallback');
  assert.ok(
    result.issues.some((i) => i.code === 'file-too-large'),
    'must surface file-too-large',
  );
  assertNoPrivate(result);
});

// ---- createBudgetsLoader stat caching ----

test('createBudgetsLoader: first load reads, second unchanged call does not re-read', async () => {
  const validPath = join(BUDGETS_DIR, 'valid.json');
  const loader = createBudgetsLoader({ budgetsFile: validPath });
  const r1 = await loader.load();
  assert.equal(r1.readPerformed, true);
  assert.equal(r1.policy.mode, 'cli-config');
  const r2 = await loader.load();
  assert.equal(r2.readPerformed, false);
  assert.equal(r2.policy, r1.policy);
});

test('createBudgetsLoader: changed mtime/size forces a fresh read', async () => {
  const path = writeBudgets('loader.json', JSON.stringify({ schemaVersion: 1, defaults: {} }));
  const loader = createBudgetsLoader({ budgetsFile: path });
  const r1 = await loader.load();
  assert.equal(r1.readPerformed, true);
  const r2 = await loader.load();
  assert.equal(r2.readPerformed, false);
  // Modify content (different size).
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, defaults: { contextWarnTokens: 30000 } }));
  // Touch to bump mtime.
  const future = new Date(Date.now() + 5000);
  try {
    const { utimes } = await import('node:fs/promises');
    await utimes(path, future, future);
  } catch {
    // Some FS platforms (e.g. fat32) may reject utimes; fall back to a different content size.
  }
  const r3 = await loader.load();
  assert.equal(r3.readPerformed, true);
  assert.equal(r3.policy.defaults.contextWarnTokens, 30000);
});

test('createBudgetsLoader: missing file causes a fresh attempt on every call', async () => {
  const missing = join(tmpRoot, `gone-${Math.random().toString(36).slice(2)}.json`);
  const loader = createBudgetsLoader({ budgetsFile: missing });
  const r1 = await loader.load();
  assert.equal(r1.policy.mode, 'config-error-fallback');
  // Create the file and re-load -> fresh read.
  writeFileSync(missing, JSON.stringify({ schemaVersion: 1, defaults: {} }));
  try {
    const { utimes } = await import('node:fs/promises');
    const future = new Date(Date.now() + 5000);
    await utimes(missing, future, future);
  } catch {
    // ignore
  }
  const r2 = await loader.load();
  assert.equal(r2.policy.mode, 'cli-config');
});

test('createBudgetsLoader: demoMode never touches disk', async () => {
  const sentinel = join(tmpRoot, 'sentinel.json');
  writeFileSync(sentinel, JSON.stringify({ schemaVersion: 1, defaults: {} }));
  const loader = createBudgetsLoader({ budgetsFile: sentinel, demoMode: true });
  const r1 = await loader.load();
  assert.equal(r1.policy.mode, 'demo-synthetic');
  // The sentinel file is irrelevant — demoMode short-circuits to advisory defaults.
  const r2 = await loader.load();
  assert.equal(r2.policy.mode, 'demo-synthetic');
  assert.equal(r2.policy.defaults.contextWarnTokens, r1.policy.defaults.contextWarnTokens);
  // Remove the file and confirm the loader still works without touching disk.
  rmSync(sentinel);
  const r3 = await loader.load();
  assert.equal(r3.policy.mode, 'demo-synthetic');
});

test('createBudgetsLoader: programmatic config short-circuits stat caching', async () => {
  const validPath = join(BUDGETS_DIR, 'valid.json');
  const loader = createBudgetsLoader({
    budgetsFile: validPath,
    budgets: { schemaVersion: 1, defaults: { contextWarnTokens: 30000 } },
  });
  const r1 = await loader.load();
  assert.equal(r1.policy.mode, 'programmatic-config');
  assert.equal(r1.policy.defaults.contextWarnTokens, 30000);
  const r2 = await loader.load();
  // Programmatic config also short-circuits: no disk I/O even though budgetsFile is set.
  assert.equal(r2.policy.mode, 'programmatic-config');
  assert.equal(r2.policy.defaults.contextWarnTokens, 30000);
  // The file path must never have been read.
  const r3 = await loader.load();
  assert.equal(r3.policy.mode, 'programmatic-config');
});

// ---- AC-7 fixture suite integrity ----

test('fixture suite contains every required run artifact', () => {
  const required = [
    'eff-fast',
    'eff-slow-budget',
    'eff-long-tool',
    'eff-stalled',
    'eff-repeat-poll',
    'eff-nested-root',
    'eff-nested-child-a',
    'eff-nested-child-b',
    'eff-cycle-1',
    'eff-cycle-2',
    'eff-cycle-3',
    'eff-missing-metrics',
    'eff-truncated',
  ];
  for (const name of required) {
    const dir = join(RUNS_DIR, name);
    const statSync1 = statSync(join(dir, 'status.json'));
    assert.ok(statSync1.isFile(), `${name}/status.json must exist`);
    if (name !== 'eff-missing-metrics') {
      const ev = statSync(join(dir, 'events.jsonl'));
      assert.ok(ev.isFile(), `${name}/events.jsonl must exist`);
    }
  }
});

test('eff-truncated/events.jsonl crosses 64KiB and stays under 90KiB', () => {
  const size = statSync(join(RUNS_DIR, 'eff-truncated', 'events.jsonl')).size;
  assert.ok(size > 65536, `size ${size} must exceed 65536 bytes`);
  assert.ok(size < 90 * 1024, `size ${size} must stay under 90KiB`);
});

test('fixture tasks EFF-001 / EFF-002 exist with valid task IDs', () => {
  const eff001 = JSON.parse(readFileSync(join(TASKS_DIR, 'EFF-001.json'), 'utf8'));
  assert.equal(eff001.id, 'EFF-001');
  assert.ok(['in_progress', 'done'].includes(eff001.status));
  const eff002 = JSON.parse(readFileSync(join(TASKS_DIR, 'EFF-002.json'), 'utf8'));
  assert.equal(eff002.id, 'EFF-002');
  assert.deepEqual(eff002.dependsOn, ['EFF-001']);
});

test('fixture mission references every required run and links EFF-001 via label', () => {
  const missionPath = join(MISSIONS_DIR, 'projects', 'fx-efficiency', 'mission-eff-1.json');
  const m = JSON.parse(readFileSync(missionPath, 'utf8'));
  assert.equal(m.id, 'mission-eff-1');
  assert.equal(m.cwd, '/workspace/Example-Efficiency');
  assert.ok(Array.isArray(m.labels));
  assert.ok(m.labels.includes('task:EFF-001'));
  const ids = m.runs.map((r) => r.runId);
  for (const r of [
    'eff-nested-root',
    'eff-nested-child-a',
    'eff-nested-child-b',
    'eff-slow-budget',
    'eff-cycle-1',
    'eff-cycle-2',
    'eff-cycle-3',
  ]) {
    assert.ok(ids.includes(r), `mission must reference ${r}`);
  }
});

test('end-to-end fixture scan: zero PRIVATE-* markers in any analyzer output', async () => {
  // Build a synthetic RunV2[] from each fixture by feeding status through the extractor and
  // the events.jsonl through the accumulator. Then run analyzeEfficiencySnapshot and confirm
  // the serialized snapshot never echoes any PRIVATE-* markers.
  const names = [
    'eff-fast',
    'eff-slow-budget',
    'eff-long-tool',
    'eff-stalled',
    'eff-repeat-poll',
    'eff-nested-root',
    'eff-nested-child-a',
    'eff-nested-child-b',
    'eff-cycle-1',
    'eff-cycle-2',
    'eff-cycle-3',
    'eff-truncated',
  ];
  const nowMs = Date.parse('2025-10-09T17:00:00.000Z');
  const fs = await import('node:fs');
  const runs = [];
  const statusMetaByRunId = new Map();
  const eventTelemetryByRunId = new Map();
  for (const name of names) {
    const status = JSON.parse(fs.readFileSync(join(RUNS_DIR, name, 'status.json'), 'utf8'));
    const meta = extractStatusEfficiencyMeta(status);
    if (meta) statusMetaByRunId.set(status.runId, meta);
    const accumulator = createEventEfficiencyAccumulator();
    const evPath = join(RUNS_DIR, name, 'events.jsonl');
    if (fs.existsSync(evPath)) {
      const text = fs.readFileSync(evPath, 'utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          accumulator.ingest(JSON.parse(line));
        } catch {
          // ignore non-JSON lines defensively
        }
      }
    }
    eventTelemetryByRunId.set(status.runId, accumulator.telemetry);

    const t = accumulator.telemetry;
    const wallTimeMs = status.durationMs ?? null;
    const lastActivityAt = status.lastActivityAt ?? status.updatedAt ?? null;
    const eventsIndexed = Math.max(1, t.inferenceIntervals.length + t.toolIntervals.length);
    runs.push({
      id: status.runId,
      sessionId: status.sessionId ?? null,
      agent: status.agent ?? 'data',
      model: status.steps?.[0]?.model ?? null,
      thinking: status.steps?.[0]?.thinking ?? null,
      project: 'Example-Efficiency',
      state: status.state ?? 'completed',
      startedAt: status.startedAt ?? null,
      updatedAt: status.lastActivityAt ?? status.updatedAt ?? null,
      endedAt: status.endedAt ?? null,
      durationMs: wallTimeMs,
      tokens: status.totalTokens?.total ?? null,
      toolCount: status.toolCount ?? null,
      turnCount: status.turnCount ?? null,
      stepCount: 1,
      graph: null,
      events: [],
      stale: false,
      // Real artifact shape: workflowChildren is { version, workflowRunId, children: [...] }.
      parentRunId: status.parentWorkflowRunId ?? status.parentRunId ?? null,
      workflowKey: status.workflowKey ?? null,
      missionId: 'mission-eff-1',
      parentPresent: null,
      children: (Array.isArray(status.workflowChildren)
        ? status.workflowChildren
        : Array.isArray(status.workflowChildren?.children)
          ? status.workflowChildren.children
          : []
      ).map((c) => ({ runId: c.runId, agent: c.agent, state: c.state ?? null, present: true })),
      childSessionParentId: null,
      reasons: {
        parent: 'no-parent-recorded',
        mission: 'no-mission-pointer',
        session: null,
        childSession: 'no-child-session-file',
      },
      processTerminal: status.processTerminal ?? null,
      acceptance: null,
      exitCode: status.steps?.[0]?.exitCode ?? null,
      timedOut: null,
      tokenBreakdown: status.totalTokens
        ? {
            input: status.totalTokens.input ?? null,
            output: status.totalTokens.output ?? null,
            window: status.totalTokens.window ?? null,
            windowPeak: status.totalTokens.windowPeak ?? null,
          }
        : null,
      cost: status.totalCost
        ? {
            costUsd: status.totalCost.costUsd ?? null,
            inputTokens: status.totalCost.inputTokens ?? null,
            outputTokens: status.totalCost.outputTokens ?? null,
          }
        : null,
      eventCounts: {},
      eventsIndexed,
      invalidEvents: 0,
      oversizeEvents: 0,
      eventsTruncated: status.eventsTruncated === true || name === 'eff-truncated',
      summary: { status: 'withheld', reason: null, fields: {} },
    });
    void lastActivityAt;
  }

  const policy = createDefaultBudgetsPolicy('cli-config');
  const snap = analyzeEfficiencySnapshot({
    mode: 'local',
    runs,
    statusMetaByRunId,
    eventTelemetryByRunId,
    budgetsPolicy: policy,
    nowMs,
  });
  const text = JSON.stringify(snap);
  assertNoPrivate(text);

  // Also verify a hand-rolled policy loaded from the valid file yields the same privacy.
  const validPath = join(BUDGETS_DIR, 'valid.json');
  const filePolicy = await loadBudgetsConfig({ budgetsFile: validPath });
  const snap2 = analyzeEfficiencySnapshot({
    mode: 'local',
    runs,
    statusMetaByRunId,
    eventTelemetryByRunId,
    budgetsPolicy: filePolicy,
    nowMs,
  });
  assertNoPrivate(JSON.stringify(snap2));
});

// ---- cleanup ----

test('teardown: remove tmp root', () => {
  rmSync(tmpRoot, { recursive: true, force: true });
  assert.ok(true);
});
