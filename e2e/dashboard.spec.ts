import { test, expect } from '@playwright/test';
import { createHistory } from '../dist/server/history.js';
import {
  assertNoHorizontalOverflow,
  attachErrorMonitors,
  createRichLocalFixtureBundle,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

test('Demo mode: Overview dark/light theme persistence & responsive Desktop/Tablet/Mobile screenshots', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startEphemeralServer({ demoMode: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });

    // Demo badge & context strip
    await expect(page.getByTestId('mode-badge')).toContainText('DEMO · SYNTHETIC');
    await expect(page.getByTestId('demo-context-strip')).toBeVisible();
    await expect(page.getByTestId('dag-acyclic')).toBeVisible();
    await expect(page.getByTestId('run-inspector')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await assertNoHorizontalOverflow(page, 'demo-dark-1440');
    await saveScreenshot(page, '01-overview-demo-dark-1440.png');

    // Toggle theme Dark -> Light and verify crisp immediate light styling & persistence across reload
    const themeToggle = page.getByTestId('theme-toggle');
    await expect(themeToggle).toHaveAttribute('aria-pressed', 'false');
    await themeToggle.click();
    await page.mouse.move(0, 0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(themeToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(themeToggle).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await saveScreenshot(page, '02-overview-demo-light-1440.png');

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByTestId('theme-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Switch back to dark for tablet & mobile shots
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Tablet 768x1024
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByTestId('view-overview')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'demo-tablet-768');
    await saveScreenshot(page, '11-overview-tablet-768.png');

    await page.getByRole('button', { name: 'Inspect selected run' }).click();
    await expect(page.getByTestId('inspector-drawer')).toBeVisible();
    await saveScreenshot(page, '11b-overview-tablet-drawer-768.png');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('inspector-drawer')).toBeHidden();

    // Mobile 390x844 across all 5 views: zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, 'demo-mobile-overview-390');
    await saveScreenshot(page, '12-overview-mobile-390.png');

    await page.getByRole('button', { name: 'Inspect selected run' }).click();
    await expect(page.getByTestId('inspector-drawer')).toBeVisible();
    await saveScreenshot(page, '12b-overview-mobile-sheet-390.png');
    await page.getByRole('button', { name: 'Close run inspector' }).click();

    for (const view of ['dependencies', 'sessions', 'usage', 'settings'] as const) {
      await page.getByTestId(`nav-tab-${view}`).click();
      await expect(page.getByTestId(`view-${view}`)).toBeVisible();
      await assertNoHorizontalOverflow(page, `demo-mobile-${view}-390`);
    }

    // Demo mode history disabled honesty check
    await page.getByTestId('nav-tab-sessions').click();
    await expect(page.getByTestId('history-demo-disabled')).toBeVisible();

    await monitor.assertZeroErrors();
  } finally {
    await server.close();
  }
});

test('Local fixture server: Sessions/Missions/Goals/History, Usage local quota honesty, Settings read-only', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const bundle = await createRichLocalFixtureBundle({ includeMissingHistoryRun: true });
  const nowMs = 1760000040000;
  const history = createHistory({ dir: bundle.historyDir, now: () => nowMs });
  await history.open();
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    sessionScan: true,
    summaries: false,
    history,
    now: () => nowMs,
  });

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });

    await expect(page.getByTestId('mode-badge')).toContainText('LOCAL · READ-ONLY');
    await expect(page.getByTestId('demo-context-strip')).toHaveCount(0);

    // View 3: Sessions, Missions, Goals, Durable History
    await page.getByTestId('nav-tab-sessions').click();
    await expect(page.getByTestId('view-sessions')).toBeVisible();
    await expect(page.getByTestId('section-sessions')).toContainText('Session scan active');
    await expect(page.getByTestId('section-missions')).toContainText('mission-fx-1');
    await expect(page.getByTestId('section-missions')).toContainText('counts only');
    await expect(page.getByTestId('section-goals')).toContainText('goal-fx-1');
    await expect(page.getByTestId('section-history')).toContainText('fx-expired-run');
    await expect(page.getByTestId('missing-artifact-badge')).toContainText('Missing artifact');
    await assertNoHorizontalOverflow(page, 'local-sessions-1440');
    await saveScreenshot(page, '08-sessions-history-v2-1440.png', true);

    // View 4: Usage & honest local Ollama quota card (PCC-005 adapter states)
    await page.getByTestId('nav-tab-usage').click();
    await expect(page.getByTestId('view-usage')).toBeVisible();
    await expect(page.getByTestId('usage-disclaimer')).toContainText('not billing data');
    const quotaCard = page.getByTestId('quota-card');
    await expect(quotaCard).toContainText('Unavailable · OLLAMA_API_KEY not set');
    await expect(quotaCard).not.toContainText('0%');
    await expect(quotaCard).not.toContainText('$0.00');
    await page.getByRole('button', { name: 'By Agent' }).click();
    await page.getByRole('button', { name: 'Per Run' }).click();
    await expect(page.getByTestId('view-usage')).toContainText('pcc-backend');
    await page.getByRole('button', { name: 'By Model' }).click();
    await saveScreenshot(page, '09-usage-local-quota-1440.png');

    // View 5: Settings strictly read-only — ZERO inputs, textareas, selects, or mutation controls
    await page.getByTestId('nav-tab-settings').click();
    const settingsView = page.getByTestId('view-settings');
    await expect(settingsView).toBeVisible();
    await expect(page.getByTestId('settings-readonly-banner')).toContainText(
      'zero mutation controls',
    );
    await expect(settingsView.locator('input, textarea, select, button')).toHaveCount(0);
    await saveScreenshot(page, '10-settings-readonly-1440.png');

    await monitor.assertZeroErrors();
  } finally {
    await server.close();
    await bundle.cleanup();
  }
});
