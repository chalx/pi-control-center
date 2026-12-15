import { test, expect, type Page } from '@playwright/test';
import { demo } from '../dist/server/demo.js';
import {
  assertNoHorizontalOverflow,
  attachErrorMonitors,
  createRichLocalFixtureBundle,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

// Each test here runs an in-process Fastify server that rebuilds a full demo snapshot (plus efficiency
// analysis) on every 300 ms SSE poll; seven of those in parallel starve the 16-page-load 375 px test
// (observed as pure test timeouts with zero assertion failures). One worker, declaration order.
test.describe.configure({ mode: 'serial' });

// PCC-005 pass 1: the local server still emits `quota: null`, so every card state is exercised
// through the existing `collector` hook (demo(NOW) pinned, mode forced to 'local', custom quota).
const NOW = Date.parse('2026-12-15T10:00:00.000Z');
const CHECKED = '2026-12-15T09:58:30.000Z';
const RETRY_AT = '2026-12-15T10:01:00.000Z';
const RESETS = {
  sessionResetsAt: '2026-12-15T18:00:00.000Z',
  weeklyResetsAt: '2026-12-21T00:00:00.000Z',
};
const OK = {
  status: 'ok',
  source: 'ollama-com',
  reason: 'ok',
  httpStatus: null,
  checkedAt: CHECKED,
  retryAt: null,
  sessionUsedPercent: 13.6,
  weeklyUsedPercent: 27.25,
  ...RESETS,
  purchasedCreditUsd: 2.5,
};
const NO_NUMBERS = {
  checkedAt: null,
  retryAt: null,
  sessionUsedPercent: null,
  weeklyUsedPercent: null,
  sessionResetsAt: null,
  weeklyResetsAt: null,
  purchasedCreditUsd: null,
};
const NO_KEY = {
  status: 'unavailable',
  source: 'ollama-com',
  reason: 'key-not-set',
  httpStatus: null,
  ...NO_NUMBERS,
};
const HTTP_ERROR = {
  status: 'unavailable',
  source: 'ollama-com',
  reason: 'balance-http-error',
  httpStatus: 503,
  ...NO_NUMBERS,
};
const NON_LEGACY = {
  status: 'unavailable',
  source: 'ollama-com',
  reason: 'non-legacy-or-invalid-balance',
  httpStatus: 200,
  ...NO_NUMBERS,
};

const startWith = (quota: unknown) =>
  startEphemeralServer({
    demoMode: false,
    collector: () => {
      const snap = demo(NOW);
      snap.mode = 'local';
      (snap as { quota: unknown }).quota = structuredClone(quota);
      return snap;
    },
  });

/** Mutable-quota server: flip `current` and reload to move the mounted card to another state. */
async function startMutable(initial: unknown) {
  const state = { current: initial as unknown };
  const server = await startEphemeralServer({
    demoMode: false,
    collector: () => {
      const snap = demo(NOW);
      snap.mode = 'local';
      (snap as { quota: unknown }).quota = structuredClone(state.current);
      return snap;
    },
  });
  return { server, state };
}

async function openUsage(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('nav-tab-usage').click();
  await expect(page.getByTestId('quota-card')).toBeVisible();
}

const card = (page: Page) => page.getByTestId('quota-card');
const pill = (page: Page) => page.getByTestId('quota-status-pill');
const detail = (page: Page) => page.getByTestId('quota-status-detail');

/** Every nullable field renders "—", never 0% / $0.00, and both meters are explicitly unknown. */
async function expectAllUnknown(page: Page) {
  await expect(page.getByTestId('quota-session-used')).toHaveText('—');
  await expect(page.getByTestId('quota-weekly-used')).toHaveText('—');
  await expect(page.getByTestId('quota-credit')).toHaveText('—');
  await expect(page.getByTestId('quota-checked-at')).toHaveText('—');
  await expect(page.getByTestId('quota-session-resets')).toHaveText('—');
  await expect(page.getByTestId('quota-weekly-resets')).toHaveText('—');
  await expect(card(page)).not.toContainText('0%');
  await expect(card(page)).not.toContainText('$0.00');
  await expect(page.getByTestId('quota-threshold-pill')).toHaveCount(0);
  for (const name of ['Session quota used', 'Weekly quota used']) {
    const bar = page.getByRole('progressbar', { name });
    await expect(bar).toHaveAttribute('aria-valuemin', '0');
    await expect(bar).toHaveAttribute('aria-valuemax', '100');
    await expect(bar).toHaveAttribute('data-state', 'unknown');
    await expect(bar).not.toHaveAttribute('aria-valuenow');
  }
}

async function expectMeter(page: Page, name: string, now: number) {
  const bar = page.getByRole('progressbar', { name });
  await expect(bar).toHaveAttribute('aria-valuemin', '0');
  await expect(bar).toHaveAttribute('aria-valuemax', '100');
  await expect(bar).toHaveAttribute('aria-valuenow', String(now));
  await expect(bar).toHaveAttribute('data-state', 'known');
}

// Browser-local formatting (locale + timezone dependent), so the absolute part is matched loosely
// and the relative part accepts every branch of formatRelativeAge.
const CHECKED_RE = /^Checked .+ · (?:\d+s|\d+m \d+s|\d+h \d+m) ago$/;

async function setTheme(page: Page, theme: 'dark' | 'light') {
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme')) !== theme) {
    await page.getByTestId('theme-toggle').click();
  }
  await expect(html).toHaveAttribute('data-theme', theme);
}

/** Stricter than the shell-level check: nothing inside the quota card may escape the viewport or clip. */
async function expectCardFitsViewport(page: Page, label: string) {
  const offenders = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="quota-card"]');
    if (!root) return ['quota-card missing'];
    const vw = window.innerWidth;
    const out: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))]) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const id = el.getAttribute('data-testid');
      const tag = `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}`;
      if (r.right > vw + 0.5 || r.left < -0.5) {
        out.push(`${tag} escapes viewport (left=${Math.round(r.left)}, right=${Math.round(r.right)}, vw=${vw})`);
      }
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
        out.push(`${tag} content wider than box (${el.scrollWidth} > ${el.clientWidth})`);
      }
    }
    return out;
  });
  expect(offenders, `${label}: quota card content must fit`).toEqual([]);
}

test('Quota card: ok reading shows used %, resets, credit and check time', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startWith(OK);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, server.url);

    await expect(card(page)).toHaveAttribute('data-quota-status', 'ok');
    await expect(card(page)).toHaveAttribute('aria-label', 'Ollama Quota');
    await expect(pill(page)).toHaveText('Connected · Live');
    await expect(detail(page)).toHaveCount(0);
    await expect(page.getByTestId('quota-threshold-pill')).toHaveCount(0);

    await expect(page.getByTestId('quota-session-used')).toHaveText('13.60%');
    await expect(page.getByTestId('quota-weekly-used')).toHaveText('27.25%');
    await expectMeter(page, 'Session quota used', 13.6);
    await expectMeter(page, 'Weekly quota used', 27.25);

    await expect(page.getByTestId('quota-credit')).toHaveText('$2.50');
    await expect(page.getByTestId('quota-session-resets')).toHaveAttribute('title', RESETS.sessionResetsAt);
    await expect(page.getByTestId('quota-weekly-resets')).toHaveAttribute('title', RESETS.weeklyResetsAt);
    await expect(page.getByTestId('quota-session-resets')).toHaveText(/^15 Dec, \d{2}:\d{2}:\d{2}$/);
    await expect(page.getByTestId('quota-weekly-resets')).toHaveText(/^21 Dec, \d{2}:\d{2}:\d{2}$/);

    // Checked: absolute + relative age, ISO in data-checked-at/title; no retry line while ok.
    const checked = page.getByTestId('quota-checked-at');
    await expect(checked).toHaveAttribute('data-checked-at', CHECKED);
    await expect(checked).toHaveAttribute('title', CHECKED);
    await expect(checked).toHaveText(CHECKED_RE);
    await expect(page.getByTestId('quota-retry-at')).toHaveCount(0);

    // Labels
    for (const label of ['Session Used', 'Weekly Used', 'Session resets', 'Weekly resets', 'Available credit', 'Checked']) {
      await expect(card(page).getByText(label, { exact: true })).toHaveCount(1);
    }

    await saveScreenshot(page, '30-quota-ok-1440-dark.png');

    // Overview KPI mirrors the reading (never the old demo/pending wording)
    await page.getByTestId('nav-tab-overview').click();
    const quotaKpi = page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' });
    await expect(quotaKpi).toContainText('Ollama quota: 13.6% session used');
    await expect(quotaKpi).not.toContainText('Demo quota');

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: missing credit/resets render as unknown, never zero', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startWith({
    ...OK,
    purchasedCreditUsd: null,
    sessionResetsAt: null,
    weeklyResetsAt: null,
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, server.url);

    await expect(card(page)).toHaveAttribute('data-quota-status', 'ok');
    await expect(page.getByTestId('quota-credit')).toHaveText('—');
    await expect(page.getByTestId('quota-session-resets')).toHaveText('—');
    await expect(page.getByTestId('quota-weekly-resets')).toHaveText('—');
    await expect(page.getByTestId('quota-session-resets')).not.toHaveAttribute('title');
    await expect(page.getByTestId('quota-weekly-resets')).not.toHaveAttribute('title');
    await expect(card(page)).not.toContainText('$0.00');
    // Known numbers are still shown next to the unknown ones.
    await expect(page.getByTestId('quota-session-used')).toHaveText('13.60%');
    await expect(page.getByTestId('quota-weekly-used')).toHaveText('27.25%');
    await expectMeter(page, 'Session quota used', 13.6);

    // No reading at all inside an ok-shaped object never becomes 0% either (defensive: all unknown).
    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: stale reading keeps numbers with original check time and names the failure', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const { server, state } = await startMutable({ ...OK, status: 'stale', reason: 'balance-request-failed', httpStatus: null });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, server.url);

    await expect(card(page)).toHaveAttribute('data-quota-status', 'stale');
    await expect(pill(page)).toHaveText('Stale · last good reading');
    await expect(detail(page)).toContainText('Last balance request failed: Balance request failed or timed out.');
    await expect(detail(page)).toContainText('last good reading with its original check time');
    await expect(detail(page)).not.toContainText('HTTP');
    // Numbers are the last good reading, with the original check time; no retry line while stale.
    await expect(page.getByTestId('quota-session-used')).toHaveText('13.60%');
    await expect(page.getByTestId('quota-weekly-used')).toHaveText('27.25%');
    await expectMeter(page, 'Session quota used', 13.6);
    await expect(page.getByTestId('quota-credit')).toHaveText('$2.50');
    await expect(page.getByTestId('quota-checked-at')).toHaveAttribute('data-checked-at', CHECKED);
    await expect(page.getByTestId('quota-checked-at')).toHaveText(CHECKED_RE);
    await expect(page.getByTestId('quota-retry-at')).toHaveCount(0);
    await expect(page.getByTestId('quota-threshold-pill')).toHaveCount(0);

    await saveScreenshot(page, '30-quota-stale-1440-dark.png');

    // Overview KPI keeps the number but names the stale state next to it
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' })).toContainText(
      'Ollama quota: 13.6% session used (stale)',
    );

    // A stale reading above the advisory threshold still shows no threshold pill (ok/demo only)
    state.current = { ...OK, status: 'stale', reason: 'balance-http-error', httpStatus: 500, sessionUsedPercent: 95 };
    await openUsage(page, server.url);
    await expect(card(page)).toHaveAttribute('data-quota-status', 'stale');
    await expect(detail(page)).toContainText('Last balance request failed: Balance endpoint returned an HTTP error (HTTP 500).');
    await expect(page.getByTestId('quota-session-used')).toHaveText('95.00%');
    await expect(page.getByTestId('quota-threshold-pill')).toHaveCount(0);

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: rate limited shows retryAt and keeps or withholds numbers honestly', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const { server, state } = await startMutable({
    ...OK,
    status: 'rate-limited',
    reason: 'rate-limited',
    httpStatus: 429,
    retryAt: RETRY_AT,
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, server.url);

    // With a previous good reading: numbers kept, retry time shown
    await expect(card(page)).toHaveAttribute('data-quota-status', 'rate-limited');
    await expect(pill(page)).toHaveText('Rate limited · retry scheduled');
    await expect(detail(page)).toContainText('Ollama asked for a pause (HTTP 429).');
    await expect(detail(page)).toContainText('Showing the last good reading with its original check time');
    const retry = page.getByTestId('quota-retry-at');
    await expect(retry).toHaveText(/^Retries after .+$/);
    await expect(retry).toHaveAttribute('title', RETRY_AT);
    await expect(page.getByTestId('quota-session-used')).toHaveText('13.60%');
    await expect(page.getByTestId('quota-weekly-used')).toHaveText('27.25%');
    await expectMeter(page, 'Weekly quota used', 27.25);
    await expect(page.getByTestId('quota-checked-at')).toHaveAttribute('data-checked-at', CHECKED);
    await expect(page.getByTestId('quota-threshold-pill')).toHaveCount(0);

    await saveScreenshot(page, '30-quota-rate-limited-1440-dark.png');

    // Overview KPI keeps the number but names the rate-limited state next to it
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' })).toContainText(
      'Ollama quota: 13.6% session used (rate limited)',
    );

    // Without any reading yet: every number withheld (never 0% / $0.00), retry time still shown
    state.current = { status: 'rate-limited', source: 'ollama-com', reason: 'rate-limited', httpStatus: 429, ...NO_NUMBERS, retryAt: RETRY_AT };
    await openUsage(page, server.url);
    await expect(card(page)).toHaveAttribute('data-quota-status', 'rate-limited');
    await expect(pill(page)).toHaveText('Rate limited · retry scheduled');
    await expect(detail(page)).toContainText('No reading yet; nothing is estimated.');
    await expect(page.getByTestId('quota-retry-at')).toHaveAttribute('title', RETRY_AT);
    await expectAllUnknown(page);

    // Overview KPI says rate limited rather than printing a number
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' })).toContainText(
      'Ollama quota: rate limited',
    );

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: unavailable states (key not set, HTTP error, non-Legacy) show no numbers', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const cases = [
    {
      quota: NO_KEY,
      shot: '30-quota-unavailable-key-not-set-1440-dark.png',
      pill: 'Unavailable · OLLAMA_API_KEY not set',
      detail: 'Set OLLAMA_API_KEY in the environment of the server process',
    },
    {
      quota: HTTP_ERROR,
      shot: '30-quota-unavailable-http-error-1440-dark.png',
      pill: 'Unavailable · Balance endpoint returned an HTTP error',
      detail: 'Balance unavailable: Balance endpoint returned an HTTP error (HTTP 503). No quota percentages or dollar values are estimated.',
    },
    {
      quota: NON_LEGACY,
      shot: '30-quota-unavailable-non-legacy-1440-dark.png',
      pill: 'Unavailable · Not a Legacy balance response',
      detail: 'Balance unavailable: Not a Legacy balance response (HTTP 200).',
    },
  ];
  const { server, state } = await startMutable(cases[0].quota);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const c of cases) {
      state.current = c.quota;
      await openUsage(page, server.url);
      await expect(card(page)).toHaveAttribute('data-quota-status', 'unavailable');
      await expect(pill(page)).toHaveText(c.pill);
      await expect(detail(page)).toContainText(c.detail);
      await expectAllUnknown(page);
      await expect(page.getByTestId('quota-retry-at')).toHaveCount(0);
      await saveScreenshot(page, c.shot);
    }

    // Overview KPI withholds the number as well
    await page.getByTestId('nav-tab-overview').click();
    const quotaKpi = page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' });
    await expect(quotaKpi).toContainText('Ollama quota: unavailable');
    await expect(quotaKpi).not.toContainText('%');

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: demo stays synthetic; null quota shows no adapter', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  // `now` is pinned so the synthetic reading is deterministic (checkedAt = NOW, resets = NOW + 3h / +2d).
  const demoServer = await startEphemeralServer({ demoMode: true, now: () => NOW });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openUsage(page, demoServer.url);

    // Real demo fixture: synthetic numbers, labelled as such
    await expect(card(page)).toHaveAttribute('data-quota-status', 'demo');
    await expect(pill(page)).toHaveText('Demo quota · Synthetic');
    await expect(pill(page)).toHaveClass(/mode-badge-demo/);
    await expect(detail(page)).toHaveCount(0);
    await expect(page.getByTestId('quota-session-used')).toHaveText('12.50%');
    await expect(page.getByTestId('quota-weekly-used')).toHaveText('4.20%');
    await expectMeter(page, 'Session quota used', 12.5);
    await expect(page.getByTestId('quota-credit')).toHaveText('$5.00');
    await expect(page.getByTestId('quota-checked-at')).toHaveAttribute('data-checked-at', new Date(NOW).toISOString());
    await expect(page.getByTestId('quota-checked-at')).toHaveText(CHECKED_RE);
    await expect(page.getByTestId('quota-session-resets')).toHaveAttribute(
      'title',
      new Date(NOW + 3 * 60 * 60 * 1000).toISOString(),
    );
    await expect(page.getByTestId('quota-weekly-resets')).toHaveAttribute(
      'title',
      new Date(NOW + 2 * 24 * 60 * 60 * 1000).toISOString(),
    );
    await expect(page.getByTestId('quota-threshold-pill')).toHaveCount(0);
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' })).toContainText(
      'Demo quota: 12.5% session used',
    );

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await demoServer.close();
  }

  // A demo-source object in a local snapshot is still demo (demo wins; never a "live" number)
  const { server, state } = await startMutable({ ...OK, status: 'demo', source: 'demo', reason: 'demo-synthetic' });
  try {
    await openUsage(page, server.url);
    await expect(card(page)).toHaveAttribute('data-quota-status', 'demo');
    await expect(pill(page)).toHaveText('Demo quota · Synthetic');
    await expect(page.getByTestId('quota-session-used')).toHaveText('13.60%');

    // null = no adapter/reader configured
    state.current = null;
    await openUsage(page, server.url);
    await expect(card(page)).toHaveAttribute('data-quota-status', 'none');
    await expect(pill(page)).toHaveText('Not connected · no quota adapter');
    await expect(detail(page)).toHaveText(
      'No quota adapter is configured for this snapshot. No quota percentages or dollar values are estimated.',
    );
    await expectAllUnknown(page);
    await expect(card(page)).not.toContainText('Pending');
    await saveScreenshot(page, '30-quota-null-1440-dark.png');
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.locator('.kpi-card').filter({ hasText: 'Sessions & Quota' })).toContainText(
      'Ollama quota: unavailable',
    );

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: ≥80% advisory threshold pill', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const thresholdPill = page.getByTestId('quota-threshold-pill');
  const expected = '≥80% used · Legacy fallback threshold (advisory)';
  const { server, state } = await startMutable({ ...OK, sessionUsedPercent: 80, weeklyUsedPercent: 79.99 });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Exactly 80 in the session window triggers (>=), 79.99 in the weekly window does not.
    await openUsage(page, server.url);
    await expect(thresholdPill).toHaveText(expected);
    await expect(page.getByTestId('quota-session-used')).toHaveText('80.00%');
    await saveScreenshot(page, '30-quota-threshold-1440-dark.png');

    // Just below in both windows: no pill
    state.current = { ...OK, sessionUsedPercent: 79.99, weeklyUsedPercent: 0.01 };
    await openUsage(page, server.url);
    await expect(card(page)).toHaveAttribute('data-quota-status', 'ok');
    await expect(thresholdPill).toHaveCount(0);
    await expect(page.getByTestId('quota-session-used')).toHaveText('79.99%');

    // Either window is enough (weekly at 80)
    state.current = { ...OK, sessionUsedPercent: 1, weeklyUsedPercent: 80 };
    await openUsage(page, server.url);
    await expect(thresholdPill).toHaveText(expected);

    // Demo readings are eligible for the advisory pill too, unknown numbers never are
    state.current = { ...OK, status: 'demo', source: 'demo', reason: 'demo-synthetic', sessionUsedPercent: 91.4 };
    await openUsage(page, server.url);
    await expect(thresholdPill).toHaveText(expected);
    state.current = NO_KEY;
    await openUsage(page, server.url);
    await expect(thresholdPill).toHaveCount(0);

    // Advisory only: no control, no link — the pill is plain text
    await expect(card(page).locator('button, a, input')).toHaveCount(0);

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Quota card: no horizontal overflow at 375px in dark and light themes', async ({ page }) => {
  // 8 states x 2 themes, each with a fresh page load and a screenshot: needs more than the default 30s.
  test.setTimeout(120_000);
  const monitor = await attachErrorMonitors(page);
  const states: Array<{ name: string; quota: unknown }> = [
    { name: 'ok', quota: OK },
    { name: 'stale', quota: { ...OK, status: 'stale', reason: 'balance-request-failed', httpStatus: null } },
    {
      name: 'rate-limited',
      quota: { ...OK, status: 'rate-limited', reason: 'rate-limited', httpStatus: 429, retryAt: RETRY_AT },
    },
    { name: 'unavailable-key-not-set', quota: NO_KEY },
    { name: 'unavailable-http-error', quota: HTTP_ERROR },
    { name: 'unavailable-non-legacy', quota: NON_LEGACY },
    { name: 'null', quota: null },
  ];
  const { server, state } = await startMutable(states[0].quota);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    for (const s of states) {
      state.current = s.quota;
      await openUsage(page, server.url);
      for (const theme of ['dark', 'light'] as const) {
        await setTheme(page, theme);
        await assertNoHorizontalOverflow(page, `quota-${s.name}-375-${theme}`);
        await expectCardFitsViewport(page, `quota-${s.name}-375-${theme}`);
        await saveScreenshot(page, `31-quota-${s.name}-375-${theme}.png`);
      }
    }

    // Long synthetic values (worst case for the pill and the dt/dd grid) must fit as well
    state.current = {
      ...OK,
      status: 'unavailable',
      reason: 'invalid-content-type',
      httpStatus: 500,
      sessionResetsAt: '2026-12-31T23:59:59.000Z',
    };
    await openUsage(page, server.url);
    for (const theme of ['dark', 'light'] as const) {
      await setTheme(page, theme);
      await assertNoHorizontalOverflow(page, `quota-long-pill-375-${theme}`);
      await expectCardFitsViewport(page, `quota-long-pill-375-${theme}`);
    }

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }
});

test('Local fixture: two balance readings produce an observed per-run quota delta for the active model group', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const bundle = await createRichLocalFixtureBundle();
  const T0 = 1760000000000;
  let clock = T0 + 5000;
  let calls = 0;
  const server = await startEphemeralServer({
    demoMode: false,
    roots: [bundle.runsRoot],
    sessionsRoot: bundle.sessionsRoot,
    missionsRoot: bundle.missionsRoot,
    sessionScan: true,
    now: () => clock,
    quotaTtlMs: 0,
    ollamaApiKey: 'FAKE-E2E-QUOTA-KEY',
    quotaRequest: async (url, init) => {
      calls++;
      expect(url).toBe('https://ollama.com/api/balance');
      expect(init.headers.Authorization).toBe('Bearer FAKE-E2E-QUOTA-KEY');
      const remaining = clock <= T0 + 5000 ? 80 : 75;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          included: {
            session: { remaining_percent: remaining, resets_at: RESETS.sessionResetsAt },
            weekly: { remaining_percent: remaining, resets_at: RESETS.weeklyResetsAt },
          },
          purchased: { balance_usd: 1.5 },
        }),
      };
    },
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nav-tab-efficiency').click();
    await expect(
      page
        .getByTestId('model-comparison-row')
        .filter({ hasText: 'zai/glm-5.4' })
        .first()
        .getByTestId('quota-delta'),
    ).toHaveText('No observed delta yet');
    clock = T0 + 12000; // fx-child-a ran [T0, T0+18000] -> overlaps (T0+5000, T0+12000]
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('nav-tab-efficiency').click();
    const row = page.getByTestId('model-comparison-row').filter({ hasText: 'zai/glm-5.4' }).first();
    await expect(row.getByTestId('quota-delta')).toHaveText('session +5.00 pp \u00b7 weekly +5.00 pp');
    await expect(row).toContainText('Attribution uncertain');
    expect(calls).toBeGreaterThanOrEqual(2);
    expect((await page.content()).includes('FAKE-E2E-QUOTA-KEY')).toBe(false);
    await monitor.assertZeroErrors();
  } finally {
    await server.close();
    await bundle.cleanup();
  }
});
