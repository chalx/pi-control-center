import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import {
  attachErrorMonitors,
  createRichLocalFixtureBundle,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

test('Run Inspector Activity search, filters, Details v2 metadata, and keyboard focus navigation', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const demoServer = await startEphemeralServer({ demoMode: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(demoServer.url, { waitUntil: 'networkidle' });

    // Activity tab privacy banner and `/` shortcut focus
    await expect(page.getByTestId('metadata-only-banner')).toBeVisible();
    await page.keyboard.press('/');
    const searchInput = page.locator('#event-search-input');
    await expect(searchInput).toBeFocused();

    // Filter events by text
    await searchInput.fill('bash');
    await expect(page.getByTestId('event-match-count')).toContainText('Showing 1 of 5');

    // Clear with Escape
    await page.keyboard.press('Escape');
    await expect(searchInput).toHaveValue('');
    await expect(page.getByTestId('event-match-count')).toContainText('Showing 5 of 5');

    // Toggle type chip and verify aria-pressed
    const chip = page.getByRole('button', { name: /tool_execution_start/i });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('event-match-count')).toContainText('Showing 2 of 5');
    await saveScreenshot(page, '04-inspector-event-search-1440.png');

    // Reset chip and test tool select filter
    await page.getByRole('button', { name: 'All types' }).click();
    await page.getByLabel('Filter by tool').selectOption('read');
    await expect(page.getByTestId('event-match-count')).toContainText('Showing 2 of 5');

    // Keyboard navigation: primary nav ArrowRight & run list ArrowDown
    const overviewTab = page.getByTestId('nav-tab-overview');
    await overviewTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('nav-tab-dependencies')).toBeFocused();
    await expect(page.getByTestId('view-dependencies')).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('view-overview')).toBeVisible();

    const selectedRow = page.getByTestId('run-list').locator('[aria-selected="true"]');
    await selectedRow.focus();
    await saveScreenshot(page, '14-a11y-focus-visible-1440.png');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('run-list').locator('[aria-selected="true"]')).toBeFocused();

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await demoServer.close();
  }

  // Details tab with rich local v2 metadata + opt-in redacted summary pills
  const bundle = await createRichLocalFixtureBundle();
  const localServer = await startEphemeralServer({
    demoMode: false,
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    summaries: true,
    sessionScan: true,
    now: () => 1760000030000,
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(localServer.url, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Details' }).click();
    const details = page.getByTestId('inspector-details');
    await expect(details).toBeVisible();
    await expect(details).toContainText('parent-not-in-live-set');
    await expect(details).toContainText('verified');
    await expect(details).toContainText('observed');
    await expect(details).toContainText('$0.0125');
    await expect(page.getByTestId('summary-available')).toContainText('[path]');
    await expect(page.getByTestId('summary-available')).toContainText('[email]');
    await expect(page.getByTestId('summary-available')).toContainText('[token]');
    await saveScreenshot(page, '03-inspector-details-v2-1440.png');
    await monitor.assertZeroErrors();
  } finally {
    await localServer.close();
    await bundle.cleanup();
  }
});

test('Empty live root, stale running artifact, initial 503 error recovery, and SSE disconnect polling fallback', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page, { allowNetworkConsoleErrors: true });

  // 1) Empty live root
  const emptyRoot = await mkdtemp(join(tmpdir(), 'pcc-e2e-empty-'));
  const emptyServer = await startEphemeralServer({ demoMode: false, roots: [emptyRoot] });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(emptyServer.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('empty-no-runs')).toContainText('No runs found');
    await page.goto('about:blank');
  } finally {
    await emptyServer.close();
    await rm(emptyRoot, { recursive: true, force: true });
  }

  // 2) Initial 503 error state + Retry recovery
  let failCollector = true;
  const bundle = await createRichLocalFixtureBundle({ includeStaleRun: true });
  const recoveryServer = await startEphemeralServer({
    demoMode: false,
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    now: () => 1760000300000, // >120s after fx-stale-run lastUpdate -> stale=true
    collector: async () => {
      if (failCollector) throw new Error('simulated collector error');
      // Delegate to real indexer once recovered
      const { createIndexer } = await import('../dist/server/indexer.js');
      return createIndexer({
        roots: [bundle.runsRoot],
        sessionsRoot: bundle.sessionsRoot,
        missionsRoot: bundle.missionsRoot,
        now: () => 1760000300000,
      }).update();
    },
  });

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(recoveryServer.url);
    await expect(page.getByTestId('fatal-error')).toBeVisible();
    await expect(page.getByTestId('fatal-error')).toContainText('HTTP 503');

    // Recover collector and click Retry now
    failCollector = false;
    await page.getByRole('button', { name: 'Retry now' }).click();
    await expect(page.getByTestId('view-overview')).toBeVisible();

    // Verify stale badge shown alongside running state (never converted to stopped)
    const staleRow = page.getByTestId('run-row-fx-stale-run');
    await expect(staleRow).toContainText('running');
    await expect(staleRow).toContainText('Stale');

    // Intercept /api/events to simulate SSE disconnect -> polling fallback banner
    await page.route('**/api/events', (route) => route.abort('failed'));
    // Reload with SSE blocked so initial /api/snapshot succeeds while /api/events drops to polling
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('view-overview')).toBeVisible();
    await expect(page.getByTestId('connection-alert')).toBeVisible();
    await expect(page.getByTestId('sse-status-pill')).toContainText(/Reconnecting|Polling/);
    await saveScreenshot(page, '13-stale-and-offline-1440.png');

    // Restore SSE and verify clean recovery via Retry now
    await page.unroute('**/api/events');
    await page.getByTestId('connection-alert').getByRole('button', { name: 'Retry now' }).click();
    await expect(page.getByTestId('sse-status-pill')).toContainText('Live · SSE');
    await expect(page.getByTestId('connection-alert')).toHaveCount(0);

    await monitor.assertZeroErrors();
  } finally {
    await recoveryServer.close();
    await bundle.cleanup();
  }
});
