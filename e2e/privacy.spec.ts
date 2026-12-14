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

  // Server 1: static sanitized v3 fixtures + rich session/mission/goal fixtures + local task project (--session-scan, default summaries=false)
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [join(FIXTURES_DIR, 'v3'), bundle.runsRoot],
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

    // 2) Walk all 6 views + Run Inspector Activity & Details tabs in browser and audit full DOM
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('view-overview')).toBeVisible();

    const auditDom = async (stage: string) => {
      const html = await page.content();
      const text = await page.evaluate(() => document.body.innerText);
      assertNoForbiddenStrings(html, `DOM HTML (${stage})`);
      assertNoForbiddenStrings(text, `DOM text (${stage})`);
    };

    await auditDom('Overview - Activity');
    await page.getByRole('tab', { name: 'Details' }).click();
    await expect(page.getByTestId('inspector-details')).toBeVisible();
    await auditDom('Overview - Details');

    // Also inspect fx-complete from test/fixtures/v3
    await page.getByTestId('run-row-fx-complete').click();
    await auditDom('Overview - fx-complete Details');
    await page.getByRole('tab', { name: /Activity/ }).click();
    await auditDom('Overview - fx-complete Activity');

    for (const view of ['dependencies', 'tasks', 'sessions', 'usage', 'settings'] as const) {
      await page.getByTestId(`nav-tab-${view}`).click();
      await expect(page.getByTestId(`view-${view}`)).toBeVisible();
      if (view === 'tasks') {
        await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
        await page.getByTestId('task-node-FX-002').click();
        await expect(page.getByTestId('task-detail-sidebar')).toContainText('FX-002');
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
