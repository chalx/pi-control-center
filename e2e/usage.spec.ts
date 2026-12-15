import { test, expect, type Page } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  attachErrorMonitors,
  createRichLocalFixtureBundle,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

// PCC-005: Usage provider grouping + provider chip filter. Fixtures: fx-child-a runs `zai/glm-5.4`
// and fx-stale-run runs `ollama/deepseek-v4-pro:cloud`, so the provider set is exactly {zai, ollama}.
const NOW = () => 1760000300000;

async function openUsage(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByTestId('nav-tab-usage').click();
  await expect(page.getByTestId('view-usage')).toBeVisible();
}

test('Usage view: provider grouping and provider filter narrow every aggregation without touching App-level filters', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const bundle = await createRichLocalFixtureBundle({ includeStaleRun: true });
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    sessionScan: true,
    now: NOW,
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, server.url);
    const view = page.getByTestId('view-usage');
    const breakdown = page.locator('section[aria-label="Token breakdown summary"]');
    const filter = page.getByTestId('usage-provider-filter');
    const all = page.getByTestId('usage-provider-all');
    const zai = page.getByTestId('usage-provider-zai');
    const ollama = page.getByTestId('usage-provider-ollama');
    const groupTable = page.getByTestId('usage-group-table');
    const runTable = page.getByTestId('usage-run-table');

    // Provider chips derive from run.model prefixes; "All providers" is the default (nothing narrowed).
    await expect(filter).toBeVisible();
    await expect(filter).toHaveAttribute('aria-label', 'Filter by provider');
    await expect(filter.getByRole('button')).toHaveCount(3);
    await expect(all).toHaveText('All providers');
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(zai).toHaveText('zai');
    await expect(ollama).toHaveText('ollama');
    await expect(zai).toHaveAttribute('aria-pressed', 'false');
    await expect(ollama).toHaveAttribute('aria-pressed', 'false');
    await expect(view).toContainText('across 2 filtered runs');
    await expect(view).not.toContainText('provider filter active');
    await expect(page.getByTestId('usage-provider-empty')).toHaveCount(0);
    const groupChips = page.getByRole('group', { name: 'Group usage by' }).getByRole('button');
    await expect(groupChips).toHaveText(['By Provider', 'By Model', 'By Agent', 'By Thinking', 'Per Run']);

    // Unfiltered "By Provider" groups both providers
    await page.getByRole('button', { name: 'By Provider' }).click();
    await expect(groupTable).toBeVisible();
    await expect(groupTable.locator('th').first()).toHaveText('Group (provider)');
    await expect(groupTable).toContainText('zai');
    await expect(groupTable).toContainText('ollama');
    await expect(groupTable.locator('tbody tr')).toHaveCount(2);

    // zai only: grouped rows, token breakdown and the subtitle all narrow
    await zai.click();
    await expect(zai).toHaveAttribute('aria-pressed', 'true');
    await expect(all).toHaveAttribute('aria-pressed', 'false');
    await expect(ollama).toHaveAttribute('aria-pressed', 'false');
    await expect(groupTable).toContainText('zai');
    await expect(groupTable).not.toContainText('ollama');
    await expect(groupTable.locator('tbody tr')).toHaveCount(1);
    await expect(view).toContainText('across 1 of 2 filtered runs');
    await expect(breakdown).toContainText('Peak context: 3,000');

    // The per-run table narrows too
    await page.getByRole('button', { name: 'Per Run' }).click();
    await expect(runTable).toBeVisible();
    await expect(runTable).toContainText('fx-child-a');
    await expect(runTable).not.toContainText('fx-stale-run');
    await expect(runTable.locator('tbody tr')).toHaveCount(1);

    // The other provider is the exact inverse
    await ollama.click();
    await expect(ollama).toHaveAttribute('aria-pressed', 'true');
    await expect(zai).toHaveAttribute('aria-pressed', 'false');
    await expect(runTable).toContainText('fx-stale-run');
    await expect(runTable).not.toContainText('fx-child-a');
    await expect(breakdown).toContainText('Peak context: 620');

    // "All providers" restores everything
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(runTable).toContainText('fx-child-a');
    await expect(runTable).toContainText('fx-stale-run');
    await expect(runTable.locator('tbody tr')).toHaveCount(2);
    await expect(view).toContainText('across 2 filtered runs');
    await assertNoHorizontalOverflow(page, 'usage-provider-filter-1440');
    await saveScreenshot(page, '32-usage-provider-filter-1440.png');

    // Mobile 375px: cards replace the tables and narrow the same way, without horizontal overflow
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: 'By Provider' }).click();
    const groupCards = page.getByTestId('usage-group-card');
    await expect(groupCards).toHaveCount(2);
    await zai.click();
    await expect(groupCards).toHaveCount(1);
    await expect(groupCards).toContainText('zai');
    await expect(groupCards).not.toContainText('ollama');
    await assertNoHorizontalOverflow(page, 'usage-provider-grouped-375');
    await page.getByRole('button', { name: 'Per Run' }).click();
    const runCards = page.getByTestId('usage-run-card');
    await expect(runCards).toHaveCount(1);
    await expect(runCards).toContainText('fx-child-a');
    await expect(runCards).not.toContainText('fx-stale-run');
    await ollama.click();
    await expect(runCards).toHaveCount(1);
    await expect(runCards).toContainText('fx-stale-run');
    await expect(runCards).not.toContainText('fx-child-a');
    await expect(runCards.first()).toContainText('ollama/deepseek-v4-pro:cloud');
    await assertNoHorizontalOverflow(page, 'usage-provider-per-run-375');
    await saveScreenshot(page, '33-usage-provider-filter-375.png', true);

    // App-level filters are untouched by the provider filter: Overview still lists both runs with
    // its default state filter and an empty search, and the provider filter resets with the view.
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.getByTestId('run-row-fx-child-a')).toBeVisible();
    await expect(page.getByTestId('run-row-fx-stale-run')).toBeVisible();
    await expect(page.locator('input[placeholder^="Filter agent"]')).toHaveValue('');
    await page.getByTestId('nav-tab-usage').click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(view).toContainText('across 2 filtered runs');
    await expect(page.getByTestId('usage-provider-ollama')).toHaveAttribute('aria-pressed', 'false');

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
    await bundle.cleanup();
  }
});

test('Usage view: a provider filter that loses its last run shows an explicit empty state and recovers', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const bundle = await createRichLocalFixtureBundle({ includeStaleRun: true });
  const { createIndexer } = await import('../dist/server/indexer.js');
  const indexer = createIndexer({
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    now: NOW,
  });
  let dropOllama = false;
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    now: NOW,
    collector: async () => {
      const snap = await indexer.update();
      // Live snapshot change: the only ollama run disappears while the view stays mounted.
      return dropOllama ? { ...snap, runs: snap.runs.filter((r) => r.id !== 'fx-stale-run') } : snap;
    },
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, server.url);
    await page.getByRole('button', { name: 'Per Run' }).click();
    await page.getByTestId('usage-provider-ollama').click();
    await expect(page.getByTestId('usage-run-table')).toContainText('fx-stale-run');

    dropOllama = true;
    const view = page.getByTestId('view-usage');
    await expect(page.getByTestId('usage-provider-empty')).toContainText('No runs for provider ollama');
    await expect(page.getByTestId('usage-run-table')).toHaveCount(0);
    await expect(page.getByTestId('usage-provider-ollama')).toHaveCount(0);
    await expect(page.getByTestId('usage-provider-zai')).toHaveAttribute('aria-pressed', 'false');
    await expect(view).toContainText('across 0 of 1 filtered runs');

    await page.getByTestId('usage-provider-all').click();
    await expect(page.getByTestId('usage-provider-empty')).toHaveCount(0);
    await expect(page.getByTestId('usage-run-table')).toContainText('fx-child-a');
    await expect(page.getByTestId('usage-run-table')).not.toContainText('fx-stale-run');
    await expect(view).toContainText('across 1 filtered runs');

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
    await bundle.cleanup();
  }
});
