import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  attachErrorMonitors,
  FIXTURES_DIR,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

// PCC-007 Writer 4 — Efficiency view (7th primary tab, shortcut 6), Run Inspector `Efficiency` sub-tab,
// Project DAG rollup, Usage callout and the zero-control Settings budgets card. Every assertion is
// metadata-only: tool names, 16-hex fingerprints and aggregate numbers, never raw arguments.

const EFFICIENCY_DIR = join(FIXTURES_DIR, 'efficiency');
// Text scrapes glue adjacent elements together, so pin the explicit "sha256:" prefix instead of word boundaries.
const FINGERPRINT_16_HEX = /sha256:[0-9a-f]{16}/;

async function openEfficiencyView(page: Page): Promise<void> {
  await page.getByTestId('nav-tab-efficiency').click();
  await expect(page.getByTestId('view-efficiency')).toBeVisible();
}

/** Every visible fingerprint cell must be a 16-hex SHA-256 prefix (or explicitly withheld), never raw args. */
async function expectOnlySafeFingerprints(page: Page): Promise<void> {
  const cells = page.locator('[data-testid="repeated-tool-row"] td:nth-child(2)');
  const texts = await cells.allTextContents();
  expect(texts.length).toBeGreaterThan(0);
  for (const text of texts) {
    expect(text.trim()).toMatch(/^(sha256:[0-9a-f]{16}|withheld · unexpected fingerprint format)$/);
  }
}

async function assertNoPrivateMarkers(page: Page, stage: string): Promise<void> {
  const html = await page.content();
  const text = await page.evaluate(() => document.body.innerText);
  for (const marker of ['PRIVATE-', 'PRIVATE-REPEAT-ARG-SECRET', 'PRIVATE-CMD-SECRET']) {
    expect(html.includes(marker), `Raw private marker "${marker}" in DOM HTML (${stage})`).toBe(false);
    expect(text.includes(marker), `Raw private marker "${marker}" in DOM text (${stage})`).toBe(false);
  }
}

test('Demo: Efficiency tab (shortcut 6), KPI strip, honest stall/budget badges, fingerprints, model comparison, recommendations, inspector Efficiency tab, DAG rollup, Usage callout, Settings budgets, 1440/768/390', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startEphemeralServer({ demoMode: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('view-overview')).toBeVisible();

    // VIEW_ORDER pinned: efficiency is the 7th tab (index 5, shortcut 6) directly before settings.
    const tabIds = await page
      .locator('.nav-tablist [role="tab"]')
      .evaluateAll((els) => els.map((el) => el.id));
    expect(tabIds).toEqual([
      'tab-overview',
      'tab-dependencies',
      'tab-tasks',
      'tab-sessions',
      'tab-usage',
      'tab-efficiency',
      'tab-settings',
    ]);

    // Shortcut 6 focuses + activates Efficiency; shortcut 3 still opens Project DAG.
    await page.keyboard.press('6');
    await expect(page.getByTestId('nav-tab-efficiency')).toBeFocused();
    await expect(page.getByTestId('nav-tab-efficiency')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('view-efficiency')).toBeVisible();
    await page.keyboard.press('3');
    await expect(page.getByTestId('nav-tab-tasks')).toBeFocused();
    await expect(page.getByTestId('view-tasks')).toBeVisible();
    await page.keyboard.press('6');
    await expect(page.getByTestId('view-efficiency')).toBeVisible();

    // Primary tablist keyboard model spans all 7 tabs (Home/End).
    await page.getByTestId('nav-tab-overview').focus();
    await page.keyboard.press('End');
    await expect(page.getByTestId('nav-tab-settings')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('nav-tab-overview')).toBeFocused();

    // Tab badge counts runs carrying alerts (data + domain), never all runs (6) or anomalies (3).
    await expect(page.getByTestId('nav-tab-efficiency').locator('.nav-badge')).toHaveText('2');

    await openEfficiencyView(page);
    await expect(page.getByTestId('efficiency-advisory-banner')).toContainText(
      'Advisory only · never enforced',
    );
    await expect(page.getByTestId('efficiency-advisory-banner')).toContainText('never runtime caps');
    await expect(page.getByTestId('efficiency-advisory-banner')).toContainText('Demo synthetic');

    // KPI strip
    const kpiStrip = page.getByTestId('efficiency-kpi-strip');
    await expect(kpiStrip).toBeVisible();
    await expect(page.getByTestId('eff-kpi-bottleneck')).toContainText('counted leaf runs');
    await expect(page.getByTestId('eff-kpi-bottleneck')).toContainText('1 workflow aggregate');
    await expect(page.getByTestId('eff-kpi-budgets')).toContainText('Advisory only · never enforced');
    await expect(page.getByTestId('eff-kpi-stalls')).toContainText('confirmed stalls');
    // active_long_running is reported separately and never folded into the confirmed-stall count
    await expect(page.getByTestId('eff-kpi-stalls')).toContainText('0 confirmed stalls');
    await expect(page.getByTestId('eff-kpi-stalls')).toContainText('1 active long-running tool');
    await expect(page.getByTestId('eff-kpi-coverage')).toContainText('truncated');
    await expect(page.getByTestId('eff-kpi-coverage')).toContainText('without verified TTFT');

    // `data`: soft budget exceeded + long-running tool with heartbeats (NOT a stall)
    const dataRow = page.getByTestId('eff-run-row-data');
    await expect(dataRow).toContainText('Budget exceeded');
    await expect(dataRow).toContainText('Active long-running tool');
    await expect(dataRow).not.toContainText('Confirmed stall');
    await expect(dataRow.getByTestId('stall-badge')).toHaveAttribute(
      'data-stall-status',
      'active-long-running',
    );
    await expect(dataRow.getByTestId('eff-ttft')).toContainText('Unavailable');
    await expect(dataRow.getByTestId('eff-tokens-per-sec')).toContainText('224.7 tok/s');
    await expect(dataRow.getByTestId('coverage-pill')).toHaveText('Complete');
    await expect(dataRow.getByTestId('eff-model-cell')).toContainText('thinking diverged');

    // `domain`: repeated tool surfaced as tool name + 16-hex fingerprint only
    const domainRow = page.getByTestId('eff-run-row-domain');
    await expect(domainRow).toContainText(FINGERPRINT_16_HEX);
    await expect(domainRow).toContainText('read sha256:a1b2c3d4e5f60718');
    await expect(domainRow).toContainText('Repeated tool call');
    await expect(domainRow.getByTestId('eff-tokens-per-sec')).toContainText('299.6 tok/s');

    // `planner` is a workflow aggregate covered by its live children
    await expect(page.getByTestId('eff-run-row-planner')).toContainText('excluded from totals');

    // Missing metrics stay honest (qa / review have no events, no duration, no tokens)
    const qaRow = page.getByTestId('eff-run-row-qa');
    await expect(qaRow.getByTestId('coverage-pill')).toHaveText('Missing timestamps');
    await expect(qaRow.getByTestId('eff-ttft')).toContainText('Unavailable');
    await expect(qaRow.getByTestId('eff-tokens-per-sec')).toHaveText(/output\s*—/);

    // Alert filters: aria-pressed chips narrow the table honestly
    const filters = page.getByTestId('efficiency-filters');
    const budgetChip = filters.getByRole('button', { name: /Budget exceeded/ });
    await budgetChip.click();
    await expect(budgetChip).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('eff-run-row-data')).toBeVisible();
    await expect(page.getByTestId('eff-run-row-planner')).toHaveCount(0);
    await filters.getByRole('button', { name: /Stalled \/ Stale/ }).click();
    await expect(page.getByTestId('run-efficiency-section')).toContainText(
      'No runs match the active alert filter or search',
    );
    await filters.getByRole('button', { name: /^All/ }).click();
    const search = filters.getByLabel('Search runs by id, agent, model, tool or fingerprint');
    await search.fill('a1b2c3d4e5f60718');
    await expect(page.getByTestId('eff-run-row-domain')).toBeVisible();
    await expect(page.getByTestId('eff-run-row-data')).toHaveCount(0);
    await filters.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByTestId('eff-run-row-data')).toBeVisible();

    // Model comparison: synthetic quota honesty + explicit attribution-uncertainty reasons
    const modelTable = page.getByTestId('model-comparison-table');
    await expect(modelTable).toBeVisible();
    await expect(modelTable).toContainText('Demo synthetic');
    await expect(modelTable).not.toContainText('Pending PCC-005');
    await expect(modelTable).toContainText('Attribution uncertain');
    await expect(modelTable).toContainText('Small sample (n < 3)');
    await expect(modelTable).toContainText('Overlapping sessions');
    await expect(modelTable).toContainText('Demo synthetic quota');
    await expect(modelTable.getByTestId('uncertainty-badges').first()).toHaveAttribute(
      'data-uncertain',
      'true',
    );
    await expect(page.getByTestId('model-comparison-section')).toContainText('not billing');

    // Recommendations: capability-grounded pills + read-only capability registry
    const recs = page.getByTestId('efficiency-recommendations');
    await expect(recs).toBeVisible();
    await expect(
      recs.getByTestId('capability-pill').filter({ hasText: 'Supported today' }).first(),
    ).toBeVisible();
    await expect(
      recs
        .getByTestId('capability-pill')
        .filter({ hasText: 'Procedural / future control plane' })
        .first(),
    ).toBeVisible();
    // Every card's own pill matches the engine's supportedToday flag (demo: all supported today).
    const cardPills = recs.locator('[data-testid^="eff-rec-"] > .eff-rec-head [data-testid="capability-pill"]');
    await expect(cardPills).toHaveCount(4);
    for (const pill of await cardPills.all()) {
      await expect(pill).toHaveAttribute('data-supported', 'true');
      await expect(pill).toHaveText('Supported today');
    }
    // Mid-run model switching is never claimed: the limitation is spelled out on the card.
    const roleRec = recs.getByTestId('eff-rec-eff-rec-2');
    await expect(roleRec).toContainText('mid-run-model-switch');
    await expect(roleRec).toContainText('Procedural / future control plane');
    await expect(roleRec).toContainText('Runtime limitation');
    await expect(roleRec).toContainText('Cannot switch model/thinking on an active or resumed child');
    const caps = recs.getByTestId('efficiency-capabilities');
    await expect(caps).toContainText('read-only-v1');
    await expect(caps).toContainText('mutating actions: never');
    await caps.locator('summary').click();
    await expect(caps.getByTestId('capability-registry-table')).toBeVisible();
    await expect(caps.getByTestId('capability-registry-table')).toContainText(
      'Mid-run model/thinking switch',
    );
    // Scope to rows: each row also carries a pill with its own data-supported attribute.
    await expect(
      caps.getByTestId('capability-registry-table').locator('tbody tr[data-supported="false"]'),
    ).toHaveCount(5);
    await expect(
      caps.getByTestId('capability-registry-table').locator('tbody tr[data-supported="true"]'),
    ).toHaveCount(11);
    await expect(
      caps.getByTestId('capability-registry-table').locator('tbody tr[data-supported="false"] [data-testid="capability-pill"]'),
    ).toHaveText(Array(5).fill('Procedural / future control plane'));

    // Task rollups: DEMO-003 dedups the planner workflow parent against its live children
    const demo3 = page.getByTestId('eff-task-row-DEMO-003');
    await expect(demo3).toContainText('excluded workflow aggregate');
    await expect(demo3).toContainText('union');
    await expect(demo3).toContainText('sum');
    await expect(demo3).toContainText('exceeded');
    await expect(page.getByTestId('eff-task-row-DEMO-001')).toContainText(
      'No explicit mission evidence',
    );

    // 1440: dense tables fit their card without an inner horizontal scrollbar
    for (const wrap of await page.locator('.eff-table-wrap').all()) {
      if (!(await wrap.isVisible())) continue;
      const fits = await wrap.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(fits, `${await wrap.locator('table').getAttribute('data-testid')}: inner horizontal overflow at 1440`).toBe(true);
    }
    await assertNoHorizontalOverflow(page, 'efficiency-demo-dark-1440');
    await page.evaluate(() => window.scrollTo(0, 0));
    await saveScreenshot(page, '23-efficiency-demo-dark-1440.png', true);

    // Light theme at 1440
    await page.getByTestId('theme-toggle').click();
    await page.mouse.move(0, 0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await assertNoHorizontalOverflow(page, 'efficiency-demo-light-1440');
    await saveScreenshot(page, '24-efficiency-demo-light-1440.png', true);
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Inspect from the Efficiency view -> Overview + run selected + inspector Efficiency sub-tab
    await page.getByRole('button', { name: 'Inspect data efficiency' }).click();
    await expect(page.getByTestId('view-overview')).toBeVisible();
    const inspector = page.getByTestId('run-inspector');
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('pcc-frontend');
    await expect(page.getByTestId('run-list').locator('[aria-selected="true"]')).toHaveAttribute(
      'data-testid',
      'run-row-data',
    );
    const tabActivity = page.getByTestId('inspector-tab-activity');
    const tabDetails = page.getByTestId('inspector-tab-details');
    const tabEfficiency = page.getByTestId('inspector-tab-efficiency');
    await expect(tabEfficiency).toHaveAttribute('aria-selected', 'true');
    const effPanel = page.getByTestId('inspector-efficiency');
    await expect(effPanel).toBeVisible();
    await expect(effPanel.getByTestId('eff-ttft')).toContainText('Unavailable');
    await expect(effPanel.getByTestId('eff-ttft')).toContainText(
      'no first-token event recorded',
    );
    await expect(effPanel.getByTestId('eff-tokens-per-sec')).toHaveText('224.7 tok/s');
    // stream-start latency is a separate metric from TTFT
    await expect(effPanel.getByTestId('eff-stream-start')).toContainText('median');
    await expect(effPanel.getByTestId('thinking-caveat')).toContainText('thinking level differs');
    await expect(effPanel.getByTestId('stall-badge')).toHaveAttribute(
      'data-stall-status',
      'active-long-running',
    );
    await expect(effPanel).not.toContainText('Confirmed stall');
    await expect(effPanel.getByTestId('budget-status-list')).toContainText(
      'Advisory only · never enforced',
    );
    await expect(effPanel.getByTestId('budget-status-list')).toContainText('Exceeded');
    await expect(effPanel.getByTestId('eff-model-profile')).toContainText('Configured');
    await expect(effPanel.getByTestId('eff-model-profile')).toContainText('Observed');
    await expect(effPanel.getByTestId('context-growth-chart')).toHaveAttribute('data-points', '5');
    await expect(
      effPanel.locator('svg.eff-chart[role="img"][aria-label]'),
    ).toHaveCount(1);
    await expect(effPanel.getByTestId('context-meter')).toHaveAttribute('data-level', 'high');
    // The peak meter reports peak / limit (66.4k / 200k = 33.2%), never the current-window 32.4%.
    await expect(effPanel.getByTestId('context-meter')).toContainText('peak 66.4k / 200k · 33.2%');
    await expect(effPanel.getByTestId('context-meter')).not.toContainText('32.4%');
    // Dark-mode WCAG AA: SVG axis labels inherit an explicit readable fill (not the browser default black).
    const axisFill = await effPanel
      .locator('svg.eff-chart text')
      .first()
      .evaluate((el) => getComputedStyle(el).fill);
    expect(axisFill).not.toBe('rgb(0, 0, 0)');
    await expect(effPanel).toContainText('Provider-reported estimate · not billing');
    await saveScreenshot(page, '25-inspector-efficiency-1440.png');
    // Evidence for the CSP-safe inline SVG chart inside the scrollable inspector body
    await effPanel.getByTestId('context-growth-chart').scrollIntoViewIfNeeded();
    await saveScreenshot(page, '25b-inspector-efficiency-chart-1440.png');

    // Inspector keyboard model: Activity <-> Details <-> Efficiency, Home -> Activity, End -> Efficiency
    await tabDetails.click();
    await expect(tabDetails).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(tabEfficiency).toBeFocused();
    await expect(tabEfficiency).toHaveAttribute('aria-selected', 'true');
    await expect(effPanel).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(tabActivity).toBeFocused();
    await expect(tabActivity).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(tabEfficiency).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tabActivity).toBeFocused();
    await page.keyboard.press('End');
    await expect(tabEfficiency).toBeFocused();
    await expect(page.getByTestId('inspector-efficiency')).toBeVisible();

    // tok/s for `domain` + its fingerprint table (hash only, zero raw args)
    await page.getByTestId('run-row-domain').click();
    await expect(inspector).toContainText('pcc-backend');
    await expect(page.getByTestId('inspector-efficiency')).toBeVisible();
    await expect(page.getByTestId('inspector-efficiency').getByTestId('eff-tokens-per-sec')).toHaveText(
      '299.6 tok/s',
    );
    await expect(page.getByTestId('repeated-tool-fingerprints')).toContainText(
      'sha256:a1b2c3d4e5f60718',
    );
    await expectOnlySafeFingerprints(page);
    await assertNoPrivateMarkers(page, 'demo inspector efficiency');

    // Default inspector tab stays Activity once the one-shot Efficiency request is consumed
    await page.getByTestId('nav-tab-efficiency').click();
    await page.getByTestId('nav-tab-overview').click();
    await expect(tabActivity).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('inspector-activity')).toBeVisible();

    // Recommendation jump-to-task -> Project DAG with DEMO-003 selected and its rollup in the sidebar
    await openEfficiencyView(page);
    await page.getByRole('button', { name: 'View task DEMO-003 in Project DAG' }).first().click();
    await expect(page.getByTestId('view-tasks')).toBeVisible();
    const sidebar = page.getByTestId('task-detail-sidebar');
    await expect(sidebar).toContainText('DEMO-003');
    const taskEff = sidebar.getByTestId('task-efficiency-detail');
    await expect(taskEff).toBeVisible();
    await expect(taskEff).toContainText('union');
    await expect(taskEff).toContainText('excluded');
    await expect(taskEff).toContainText('Advisory only · never enforced');
    await page.getByTestId('task-node-DEMO-001').click();
    await expect(sidebar).toContainText('DEMO-001');
    await expect(sidebar.getByTestId('task-efficiency-detail')).toContainText(
      'No explicit mission evidence',
    );

    // Usage callout links to the Efficiency tab without disturbing existing controls
    await page.getByTestId('nav-tab-usage').click();
    await expect(page.getByTestId('usage-disclaimer')).toBeVisible();
    const callout = page.getByTestId('usage-efficiency-callout');
    await expect(callout).toBeVisible();
    await callout.getByRole('button', { name: 'Open Efficiency view' }).click();
    await expect(page.getByTestId('view-efficiency')).toBeVisible();

    // Settings card 6: budgets policy diagnostics with ZERO interactive controls
    await page.getByTestId('nav-tab-settings').click();
    const settingsView = page.getByTestId('view-settings');
    await expect(settingsView).toBeVisible();
    const budgetsCard = page.getByTestId('settings-budgets');
    await expect(budgetsCard).toBeVisible();
    await expect(budgetsCard).toContainText('Demo synthetic');
    await expect(budgetsCard).toContainText('enforced: false');
    await expect(budgetsCard).toContainText('Advisory only · never enforced');
    await expect(budgetsCard).toContainText('tokens soft 15k · wall soft 5m 0s');
    await expect(budgetsCard).toContainText('warn 32k · high 64k');
    await expect(budgetsCard).toContainText('11 supported · 5 not available');
    await expect(settingsView.locator('input, textarea, select, button')).toHaveCount(0);

    // Tablet 768: wrapped grids + card list; Inspect opens the drawer directly on the Efficiency tab
    await page.setViewportSize({ width: 768, height: 1024 });
    await openEfficiencyView(page);
    await expect(page.getByTestId('run-efficiency-cards')).toBeVisible();
    await expect(page.getByTestId('run-efficiency-table')).toBeHidden();
    await expect(page.getByTestId('eff-run-card-data')).toContainText('Budget exceeded');
    await assertNoHorizontalOverflow(page, 'efficiency-tablet-768');
    await saveScreenshot(page, '28-efficiency-tablet-768.png');
    await page.getByRole('button', { name: 'Inspect data efficiency' }).click();
    const drawer = page.getByTestId('inspector-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Close run inspector' })).toBeFocused();
    await expect(drawer.getByTestId('inspector-tab-efficiency')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(drawer.getByTestId('inspector-efficiency')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'efficiency-tablet-drawer-768');
    await saveScreenshot(page, '28b-efficiency-tablet-drawer-768.png');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();

    // Mobile 390: stacked cards, zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await openEfficiencyView(page);
    await expect(page.getByTestId('eff-run-card-domain')).toContainText(FINGERPRINT_16_HEX);
    await assertNoHorizontalOverflow(page, 'efficiency-mobile-390');
    await saveScreenshot(page, '29-efficiency-mobile-390.png');
    await page.getByRole('button', { name: 'Inspect data efficiency' }).click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('inspector-efficiency')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'efficiency-mobile-sheet-390');
    await saveScreenshot(page, '29b-efficiency-mobile-sheet-390.png');
    await drawer.getByRole('button', { name: 'Close run inspector' }).click();
    await expect(drawer).toBeHidden();
    // Focus falls back to a live control when the opener view was re-rendered
    await expect(page.getByTestId('nav-tab-overview')).toBeFocused();
    for (const view of ['tasks', 'usage', 'settings'] as const) {
      await page.getByTestId(`nav-tab-${view}`).click();
      await expect(page.getByTestId(`view-${view}`)).toBeVisible();
      await assertNoHorizontalOverflow(page, `efficiency-adjacent-${view}-390`);
    }

    await monitor.assertZeroErrors();
  } finally {
    await server.close();
  }
});

test('Local efficiency fixtures: confirmed stall, budget exceeded, repeat/poll fingerprints, missing + truncated coverage, PCC-005 quota, procedural pill, Settings budgets; long tool is not a stall before its deadline', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  // Pinned per the task. At 17:00Z the eff-long-tool deadline (13:00Z) has passed, so the engine
  // reports it as a confirmed stall ("passed its configured deadline"); the not-a-stall path for a
  // long-running tool is covered by the second server below (before the deadline) and by demo `data`.
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [join(EFFICIENCY_DIR, 'runs')],
    projectRoots: [join(EFFICIENCY_DIR, 'tasks')],
    budgetsFile: join(EFFICIENCY_DIR, 'budgets', 'valid.json'),
    missionsRoot: join(EFFICIENCY_DIR, 'missions'),
    now: () => Date.parse('2025-10-09T17:00:00.000Z'),
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('mode-badge')).toContainText('LOCAL · READ-ONLY');
    await openEfficiencyView(page);

    const banner = page.getByTestId('efficiency-advisory-banner');
    await expect(banner).toContainText('CLI config (--budgets)');
    await expect(banner).toContainText('cli-config');
    await expect(banner).not.toContainText('Demo synthetic');
    // eff-nested-root is a workflow aggregate covered by live children and excluded from totals,
    // leaving 1 counted leaf run exceeding its soft budget (eff-slow-budget).
    await expect(page.getByTestId('eff-kpi-budgets')).toContainText('1');
    await expect(page.getByTestId('eff-kpi-bottleneck')).toContainText('1 workflow aggregate excluded');
    await expect(page.getByTestId('eff-run-row-eff-nested-root')).toContainText('excluded from totals');
    await expect(page.getByTestId('eff-kpi-stalls')).toContainText('2 confirmed stalls');

    const stalled = page.getByTestId('eff-run-row-eff-stalled');
    await expect(stalled).toContainText('Confirmed stall');
    await expect(stalled.getByTestId('stall-badge')).toHaveAttribute('data-stall-status', 'confirmed-stall');
    // The stall badge represents the stall anomaly; it is never repeated as a second pill.
    await expect(stalled.getByText('Confirmed stall')).toHaveCount(1);

    const slowBudget = page.getByTestId('eff-run-row-eff-slow-budget');
    await expect(slowBudget).toContainText('Budget exceeded');
    await expect(slowBudget.getByTestId('budget-pill-exceeded')).toBeVisible();
    await expect(slowBudget.getByText('Budget exceeded')).toHaveCount(1);
    await expect(slowBudget).toContainText('Context high');

    const repeatPoll = page.getByTestId('eff-run-row-eff-repeat-poll');
    await expect(repeatPoll).toContainText('Excessive polling');
    await expect(repeatPoll).toContainText('Repeated tool call');
    await expect(repeatPoll).toContainText('sha256:39c30a1dc413d6b0');
    await expect(repeatPoll).toContainText('7 poll calls');
    await expect(repeatPoll).toContainText(FINGERPRINT_16_HEX);

    const missing = page.getByTestId('eff-run-row-eff-missing-metrics');
    await expect(missing.getByTestId('coverage-pill')).toHaveText('No events');
    await expect(missing.getByTestId('eff-ttft')).toContainText('Unavailable');
    await expect(missing.getByTestId('eff-tokens-per-sec')).toHaveText(/output\s*—/);
    await expect(missing.getByTestId('timing-breakdown')).toHaveAttribute('data-state', 'zero');

    const truncated = page.getByTestId('eff-run-row-eff-truncated');
    await expect(truncated.getByTestId('coverage-pill')).toHaveText('Truncated');
    await expect(truncated.getByTestId('eff-ttft')).toContainText('Unavailable');
    await expect(truncated.getByTestId('eff-tokens-per-sec')).toHaveText(/output\s*—/);

    const longTool = page.getByTestId('eff-run-row-eff-long-tool');
    await expect(longTool).toContainText('Confirmed stall');

    // Quota deltas stay explicitly unavailable in this pass: no balance samples exist without the adapter/without
    // two readings, while effective provider/model resolves cleanly from status.json steps[0].resolvedModel.
    const modelTable = page.getByTestId('model-comparison-table');
    await expect(modelTable).toContainText('zai/glm-5.4');
    await expect(modelTable).toContainText('ollama/deepseek-v4-pro:cloud');
    await expect(modelTable).toContainText('Unavailable · adapter not connected');
    await expect(modelTable).not.toContainText('Demo synthetic');
    await expect(modelTable).toContainText('Quota adapter unavailable');
    await expect(modelTable.getByTestId('quota-delta').first()).toHaveText('Unavailable · adapter not connected');

    // Procedural recommendation: never claimed as available today
    const cycleRec = page.getByTestId('eff-rec-eff-rec-1');
    await expect(cycleRec).toHaveAttribute('data-supported-today', 'false');
    await expect(cycleRec).toContainText('Procedural / future control plane');
    await expect(cycleRec).toContainText('Runtime limitation');
    await expect(cycleRec).not.toContainText('Supported today');

    // Task rollups without explicit mission evidence say so (nothing is inferred)
    await expect(page.getByTestId('eff-task-row-EFF-001')).toContainText('No explicit mission evidence');

    await expect(page.getByTestId('run-efficiency-table')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'efficiency-local-alerts-1440');
    await page.getByTestId('run-efficiency-section').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await saveScreenshot(page, '26-efficiency-local-alerts-1440.png');
    await page
      .getByTestId('model-comparison-section')
      .evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await saveScreenshot(page, '27-efficiency-models-recs-1440.png');

    // Inspector: fingerprint table shows hashes only; poll count; budgets advisory
    await page.getByRole('button', { name: 'Inspect eff-repeat-poll efficiency' }).click();
    await expect(page.getByTestId('view-overview')).toBeVisible();
    const panel = page.getByTestId('inspector-efficiency');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('eff-poll-count')).toContainText('7');
    await expect(panel.getByTestId('repeated-tool-fingerprints')).toContainText('sha256:39c30a1dc413d6b0');
    await expectOnlySafeFingerprints(page);
    await expect(panel.getByTestId('budget-status-list')).toContainText('Advisory only · never enforced');
    await assertNoPrivateMarkers(page, 'local inspector efficiency (eff-repeat-poll)');

    await page.getByTestId('run-row-eff-long-tool').click();
    await expect(page.getByTestId('inspector-efficiency')).toBeVisible();
    await expectOnlySafeFingerprints(page);
    await assertNoPrivateMarkers(page, 'local inspector efficiency (eff-long-tool)');

    await page.getByTestId('run-row-eff-truncated').click();
    const truncatedPanel = page.getByTestId('inspector-efficiency');
    await expect(truncatedPanel.getByTestId('eff-coverage-notice')).toHaveAttribute('data-coverage', 'truncated-events');
    await expect(truncatedPanel.getByTestId('eff-coverage-notice')).toContainText('Truncated');
    await expect(truncatedPanel.getByTestId('eff-tokens-per-sec')).toHaveText('—');
    await expect(truncatedPanel.getByTestId('context-growth-chart')).toHaveAttribute('data-points', '64');
    await assertNoPrivateMarkers(page, 'local inspector efficiency (eff-truncated)');

    // Settings: budgets card is pure diagnostics — zero inputs/textarea/select/button
    await page.getByTestId('nav-tab-settings').click();
    const settingsView = page.getByTestId('view-settings');
    const budgetsCard = page.getByTestId('settings-budgets');
    await expect(budgetsCard).toContainText('CLI config (--budgets)');
    await expect(budgetsCard).toContainText('enforced: false');
    await expect(budgetsCard).toContainText('projects: 1 · roles: 6 · tasks: 2');
    await expect(budgetsCard).toContainText('No budget configuration issues detected');
    await expect(settingsView.locator('input, textarea, select, button')).toHaveCount(0);
    await assertNoPrivateMarkers(page, 'local settings');

    // Project DAG sidebar carries the honest rollup state
    await page.getByTestId('nav-tab-tasks').click();
    await expect(page.getByTestId('view-tasks')).toBeVisible();
    await expect(page.getByTestId('task-efficiency-detail')).toContainText('No explicit mission evidence');

    // Drop the live SSE connection before the first server is closed (no reconnect console errors).
    await page.goto('about:blank');
  } finally {
    await server.close();
  }

  // Same fixtures, earlier clock: the long-running bash tool is inside its deadline and had recent
  // heartbeat updates, so it is reported as an active long-running tool — explicitly not a stall.
  const earlyServer = await startEphemeralServer({
    demoMode: false,
    roots: [join(EFFICIENCY_DIR, 'runs')],
    projectRoots: [join(EFFICIENCY_DIR, 'tasks')],
    budgetsFile: join(EFFICIENCY_DIR, 'budgets', 'valid.json'),
    missionsRoot: join(EFFICIENCY_DIR, 'missions'),
    now: () => Date.parse('2025-10-09T12:15:00.000Z'),
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(earlyServer.url, { waitUntil: 'networkidle' });
    await openEfficiencyView(page);
    const longToolEarly = page.getByTestId('eff-run-row-eff-long-tool');
    await expect(longToolEarly).toContainText('Active long-running tool');
    await expect(longToolEarly).not.toContainText('Confirmed stall');
    await expect(longToolEarly.getByTestId('stall-badge')).toHaveAttribute(
      'data-stall-status',
      'active-long-running',
    );
    await expect(page.getByTestId('eff-kpi-stalls')).toContainText('0 confirmed stalls');
    await expect(page.getByTestId('eff-kpi-stalls')).toContainText('1 active long-running tool');
    await monitor.assertZeroErrors();
  } finally {
    await earlyServer.close();
  }
});
