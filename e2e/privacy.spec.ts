import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import {
  attachErrorMonitors,
  createRichLocalFixtureBundle,
  FIXTURES_DIR,
  startEphemeralServer,
} from './helpers.js';

const FORBIDDEN_MARKERS = [
  'PRIVATE-',
  'PRIVATE-PROMPT',
  'PRIVATE-SYSTEM-PROMPT',
  'PRIVATE-ARGS',
  'PRIVATE-TOOL-SECRET',
  'PRIVATE-RESULT',
  'PRIVATE-THINKING',
  'PRIVATE-OUTPUT',
  'PRIVATE-NOTICE',
  'PRIVATE-MESSAGE',
  'PRIVATE-OBJECTIVE',
  'PRIVATE-CRITERION',
  'PRIVATE-HISTORY',
  'PRIVATE-CUSTOM',
  'PRIVATE-MISSION',
  'PRIVATE-SUMMARY',
  'PRIVATE-TASK',
  'PRIVATE-SCOPE',
  'PRIVATE-NONGOALS',
  'PRIVATE-NOTE',
  'PRIVATE-EVIDENCE',
  'PRIVATE-AC-DESCRIPTION',
  'PRIVATE-AC-EVIDENCE',
  '/sessions/',
  '/workspace/',
  '/runs/',
  '/home/user/secret',
  'test/fixtures/tasks',
  'sk-1234567890abcdef1234567890',
  'sk-abcdefghijklmnop1234',
  // PCC-007 efficiency fixtures (tool args / command text that must never survive hashing)
  'PRIVATE-REPEAT-ARG-SECRET',
  'PRIVATE-CMD-SECRET',
];

function assertNoForbiddenStrings(payload: string, context: string): void {
  for (const marker of FORBIDDEN_MARKERS) {
    expect(
      payload.includes(marker),
      `Privacy violation in ${context}: found forbidden marker "${marker}"`,
    ).toBe(false);
  }
}

test('Zero sensitive prompts, tool args, outputs, or local paths reach API, SSE, network, or DOM', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const bundle = await createRichLocalFixtureBundle({ includeMissingHistoryRun: true });

  // Server 1: static sanitized v3 fixtures + PCC-007 efficiency fixtures (repeat/poll/long-tool/truncated
  // artifacts with PRIVATE-* markers in raw args) + rich session/mission/goal fixtures + local task project
  // (--session-scan, default summaries=false)
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [join(FIXTURES_DIR, 'v3'), join(FIXTURES_DIR, 'efficiency', 'runs'), bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    projectRoots: [join(FIXTURES_DIR, 'tasks', 'valid-acyclic')],
    sessionScan: true,
    summaries: false,
    now: () => 1760000040000,
  });

  const apiPayloads: Array<{ url: string; body: string }> = [];
  page.on('response', async (response) => {
    const url = response.url();
    if (url.includes('/api/snapshot') || url.includes('/api/history')) {
      try {
        const body = await response.text();
        apiPayloads.push({ url, body });
      } catch {
        // Ignore aborted bodies during teardown.
      }
    }
  });

  try {
    // 1) Directly verify /api/snapshot, /api/history, and /api/events SSE stream
    const snapRes = await fetch(`${server.url}/api/snapshot`);
    expect(snapRes.status).toBe(200);
    const snapText = await snapRes.text();
    assertNoForbiddenStrings(snapText, 'GET /api/snapshot');

    const histRes = await fetch(`${server.url}/api/history`);
    expect(histRes.status).toBe(200);
    const histText = await histRes.text();
    assertNoForbiddenStrings(histText, 'GET /api/history');

    // Read initial SSE frame from /api/events
    const ac = new AbortController();
    const sseRes = await fetch(`${server.url}/api/events`, { signal: ac.signal });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseChunk = '';
    while (!sseChunk.includes('\n\n') || !sseChunk.includes('event: snapshot')) {
      const { value, done } = await reader.read();
      if (done) break;
      sseChunk += decoder.decode(value, { stream: true });
    }
    ac.abort();
    assertNoForbiddenStrings(sseChunk, 'GET /api/events SSE stream');

    // 2) Walk all 7 views + all 3 Run Inspector tabs (Activity | Details | Efficiency) in browser and audit full DOM
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('view-overview')).toBeVisible();

    const auditDom = async (stage: string) => {
      const html = await page.content();
      const text = await page.evaluate(() => document.body.innerText);
      assertNoForbiddenStrings(html, `DOM HTML (${stage})`);
      assertNoForbiddenStrings(text, `DOM text (${stage})`);
    };

    // Every rendered fingerprint must be a 16-hex SHA-256 prefix (or explicitly withheld) — never raw args.
    const assertSafeFingerprints = async (stage: string) => {
      const cells = page.locator('[data-testid="repeated-tool-row"] td:nth-child(2)');
      const texts = await cells.allTextContents();
      for (const text of texts) {
        expect(text.trim(), `Fingerprint cell (${stage})`).toMatch(
          /^(sha256:[0-9a-f]{16}|withheld · unexpected fingerprint format)$/,
        );
      }
    };

    await auditDom('Overview - Activity');
    await page.getByRole('tab', { name: 'Details' }).click();
    await expect(page.getByTestId('inspector-details')).toBeVisible();
    await auditDom('Overview - Details');
    await page.getByTestId('inspector-tab-efficiency').click();
    await expect(page.getByTestId('inspector-efficiency')).toBeVisible();
    await auditDom('Overview - Efficiency (default run)');

    // Also inspect fx-complete from test/fixtures/v3
    await page.getByTestId('run-row-fx-complete').click();
    await auditDom('Overview - fx-complete Details');
    await page.getByRole('tab', { name: /Activity/ }).click();
    await auditDom('Overview - fx-complete Activity');
    await page.getByTestId('inspector-tab-efficiency').click();
    await expect(page.getByTestId('inspector-efficiency')).toBeVisible();
    await auditDom('Overview - fx-complete Efficiency');

    // PCC-007 efficiency fixtures: raw args hold PRIVATE-REPEAT-ARG-SECRET / PRIVATE-CMD-SECRET; only the
    // tool name + hash fingerprint may reach the Efficiency tab (the tab is sticky across run switches).
    for (const runId of ['eff-repeat-poll', 'eff-long-tool', 'eff-slow-budget', 'eff-truncated']) {
      await page.getByTestId(`run-row-${runId}`).click();
      const panel = page.getByTestId('inspector-efficiency');
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute('data-run-id', runId);
      await assertSafeFingerprints(runId);
      if (runId !== 'eff-truncated') {
        // eff-truncated tracks no fingerprints; the others must surface hashes only
        await expect(page.getByTestId('repeated-tool-fingerprints')).toContainText(/sha256:[0-9a-f]{16}/);
      }
      await auditDom(`Overview - ${runId} Efficiency`);
      await page.getByRole('tab', { name: /Activity/ }).click();
      await auditDom(`Overview - ${runId} Activity`);
      await page.getByTestId('inspector-tab-efficiency').click();
    }
    for (const view of ['dependencies', 'tasks', 'sessions', 'usage', 'efficiency', 'settings'] as const) {
      await page.getByTestId(`nav-tab-${view}`).click();
      await expect(page.getByTestId(`view-${view}`)).toBeVisible();
      if (view === 'tasks') {
        await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
        await page.getByTestId('task-node-FX-002').click();
        await expect(page.getByTestId('task-detail-sidebar')).toContainText('FX-002');
        await expect(page.getByTestId('task-efficiency-detail')).toBeVisible();
        await auditDom('View tasks - task efficiency detail');
      }
      if (view === 'efficiency') {
        // Expand the capability registry and open the repeat/poll run inspector from this view too
        await expect(page.getByTestId('run-efficiency-table')).toBeVisible();
        await page.getByTestId('efficiency-capabilities').locator('summary').click();
        await expect(page.getByTestId('capability-registry-table')).toBeVisible();
        await auditDom('View efficiency - capability registry');
        await page.getByTestId('eff-run-row-eff-repeat-poll').getByRole('button', { name: /Inspect/ }).click();
        await expect(page.getByTestId('inspector-efficiency')).toBeVisible();
        await assertSafeFingerprints('efficiency view -> eff-repeat-poll inspector');
        await auditDom('Efficiency Inspect -> eff-repeat-poll Efficiency');
        await page.getByTestId('nav-tab-efficiency').click();
        await expect(page.getByTestId('view-efficiency')).toBeVisible();
      }
      await auditDom(`View ${view}`);
    }

    expect(apiPayloads.length).toBeGreaterThan(0);
    for (const item of apiPayloads) {
      assertNoForbiddenStrings(item.body, `Network response ${item.url}`);
    }

    await monitor.assertZeroErrors();
  } finally {
    await server.close();
    await bundle.cleanup();
  }
});
