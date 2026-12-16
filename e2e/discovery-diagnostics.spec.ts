import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { attachErrorMonitors, saveScreenshot, startEphemeralServer } from './helpers.js';

// PCC-008: the Settings view explains why "Run Roots Discovered" is what it is. Every server in this
// spec receives an explicit `roots` or an explicit synthetic `tempDir`; the real OS temp directory is
// never listed. All names below are synthetic and must never reach the API or the DOM.
const T0 = 1760000000000;
const LEAK_MARKERS = [
  'pcc-e2e-',
  'pi-subagents-e2e-',
  'async-subagent-runs',
  'temp-found',
  'temp-empty',
  'temp-absent',
];

function assertNoPathLeak(payload: string, where: string): void {
  for (const marker of LEAK_MARKERS) {
    expect(payload.includes(marker), `Raw path or directory name leak "${marker}" in ${where}`).toBe(false);
  }
}

async function writeRun(root: string, id: string): Promise<void> {
  await mkdir(join(root, id), { recursive: true });
  await writeFile(
    join(root, id, 'status.json'),
    JSON.stringify({
      lifecycleArtifactVersion: 3,
      runId: id,
      mode: 'single',
      state: 'complete',
      startedAt: T0,
      lastUpdate: T0 + 5000,
      endedAt: T0 + 5000,
      cwd: '/workspace/Example-Project',
      steps: [{ agent: 'pcc-qa', status: 'complete', model: 'zai/glm-5.4' }],
    }),
  );
}

async function snapshotOf(url: string): Promise<{ diagnostics: Record<string, unknown>; runs: Array<{ id: string }> }> {
  const res = await fetch(`${url}/api/snapshot`);
  expect(res.status).toBe(200);
  const text = await res.text();
  assertNoPathLeak(text, 'GET /api/snapshot');
  return JSON.parse(text);
}

async function openSettings(page: Page, url: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByTestId('nav-tab-settings').click();
  const view = page.getByTestId('view-settings');
  await expect(view).toBeVisible();
  // Card 1 stays strictly read-only: zero interactive controls.
  await expect(view.locator('input, textarea, select, button')).toHaveCount(0);
}

test('PCC-008 Settings: default discovery reports "None found" and "Discovered" from a synthetic temp layout (never the real temp directory)', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const base = await mkdtemp(join(tmpdir(), 'pcc-e2e-disc-'));
  const tempFound = join(base, 'temp-found');
  const tempEmpty = join(base, 'temp-empty');
  const runsRoot = join(tempFound, 'pi-subagents-e2e-disc', 'async-subagent-runs');
  try {
    await mkdir(tempEmpty, { recursive: true });
    await writeRun(runsRoot, 'fx-disc-run');

    // 1) no-roots: the synthetic temp directory holds no pi-subagents-* directory
    const noRoots = await startEphemeralServer({ demoMode: false, tempDir: tempEmpty, now: () => T0 + 60000 });
    try {
      expect((await snapshotOf(noRoots.url)).diagnostics).toEqual({
        roots: 0, scanned: 0, unreadable: 0, statusless: 0, limited: false, discovery: 'no-roots', truncatedListings: 0,
      });
      await openSettings(page, noRoots.url);
      const discovery = page.getByTestId('settings-root-discovery');
      await expect(discovery).toContainText('None found');
      await expect(discovery).toContainText('No pi-subagents-* directory directly below the OS temp directory');
      await expect(discovery).toContainText('pass --root');
      const truncated = page.getByTestId('settings-listings-truncated');
      await expect(truncated).not.toContainText('Yes');
      await expect(truncated).toContainText('No directory listing exceeded the 3000-entry cap');
      assertNoPathLeak(await page.content(), 'DOM HTML (Settings, no roots)');
      assertNoPathLeak(await page.evaluate(() => document.body.innerText), 'DOM text (Settings, no roots)');
      await saveScreenshot(page, '21-settings-discovery-no-roots-1440.png');
      await page.goto('about:blank');
    } finally {
      await noRoots.close();
    }

    // 2) roots-found: the synthetic temp directory holds one pi-subagents-* root with one run
    const rootsFound = await startEphemeralServer({ demoMode: false, tempDir: tempFound, now: () => T0 + 60000 });
    try {
      const snap = await snapshotOf(rootsFound.url);
      expect(snap.diagnostics).toEqual({
        roots: 1, scanned: 1, unreadable: 0, statusless: 0, limited: false, discovery: 'roots-found', truncatedListings: 0,
      });
      expect(snap.runs.map((r) => r.id)).toEqual(['fx-disc-run']);
      await openSettings(page, rootsFound.url);
      const discovery = page.getByTestId('settings-root-discovery');
      await expect(discovery).toContainText('Discovered');
      await expect(discovery).toContainText('pi-subagents-* directories found directly below the OS temp directory');
      await expect(page.getByTestId('settings-listings-truncated')).toContainText('No directory listing exceeded the 3000-entry cap');
      assertNoPathLeak(await page.content(), 'DOM HTML (Settings, roots found)');
      assertNoPathLeak(await page.evaluate(() => document.body.innerText), 'DOM text (Settings, roots found)');
      await saveScreenshot(page, '22-settings-discovery-roots-found-1440.png');
      await page.goto('about:blank');
    } finally {
      await rootsFound.close();
    }

    await monitor.assertZeroErrors();
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('PCC-008 Settings: explicit roots, an unreadable temp directory and demo mode are each labelled honestly', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const base = await mkdtemp(join(tmpdir(), 'pcc-e2e-disc-'));
  const runsRoot = join(base, 'temp-found', 'pi-subagents-e2e-disc', 'async-subagent-runs');
  const absent = join(base, 'temp-absent');
  try {
    await writeRun(runsRoot, 'fx-disc-run');

    // 1) configured: --root was passed, the temp directory is never listed
    const configured = await startEphemeralServer({ demoMode: false, roots: [runsRoot], now: () => T0 + 60000 });
    try {
      expect((await snapshotOf(configured.url)).diagnostics).toEqual({
        roots: 1, scanned: 1, unreadable: 0, statusless: 0, limited: false, discovery: 'configured', truncatedListings: 0,
      });
      await openSettings(page, configured.url);
      const discovery = page.getByTestId('settings-root-discovery');
      await expect(discovery).toContainText('Explicit roots');
      await expect(discovery).toContainText('the OS temp directory was not listed');
      await page.goto('about:blank');
    } finally {
      await configured.close();
    }

    // 2) temp-unreadable: the directory default discovery would list does not exist
    const unreadable = await startEphemeralServer({ demoMode: false, tempDir: absent, now: () => T0 + 60000 });
    try {
      expect((await snapshotOf(unreadable.url)).diagnostics).toEqual({
        roots: 0, scanned: 0, unreadable: 0, statusless: 0, limited: false, discovery: 'temp-unreadable', truncatedListings: 0,
      });
      await openSettings(page, unreadable.url);
      const discovery = page.getByTestId('settings-root-discovery');
      await expect(discovery).toContainText('Temp directory unreadable');
      await expect(discovery).toContainText('could not be listed');
      assertNoPathLeak(await page.content(), 'DOM HTML (Settings, unreadable temp)');
      await page.goto('about:blank');
    } finally {
      await unreadable.close();
    }

    // 3) demo: no directory is ever listed
    const demo = await startEphemeralServer({ demoMode: true });
    try {
      expect((await snapshotOf(demo.url)).diagnostics).toMatchObject({ roots: 0, discovery: 'demo', truncatedListings: 0 });
      await openSettings(page, demo.url);
      const discovery = page.getByTestId('settings-root-discovery');
      await expect(discovery).toContainText('Not applicable');
      await expect(discovery).toContainText('Demo mode never lists or reads local directories');
      await expect(page.getByTestId('settings-listings-truncated')).toContainText('Not applicable');
      await page.goto('about:blank');
    } finally {
      await demo.close();
    }

    await monitor.assertZeroErrors();
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('PCC-008 Settings: a run root with more entries than the listing cap is reported as truncated', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const base = await mkdtemp(join(tmpdir(), 'pcc-e2e-trunc-'));
  const root = join(base, 'pi-subagents-e2e-trunc', 'async-subagent-runs');
  const total = 3001;
  try {
    for (let i = 0; i < total; i += 200) {
      await Promise.all(
        Array.from({ length: Math.min(200, total - i) }, (_, k) =>
          mkdir(join(root, `r${String(i + k).padStart(5, '0')}`), { recursive: true }),
        ),
      );
    }
    const server = await startEphemeralServer({ demoMode: false, roots: [root], now: () => T0 + 60000 });
    try {
      expect((await snapshotOf(server.url)).diagnostics).toEqual({
        roots: 1, scanned: 3000, unreadable: 0, statusless: 3000, limited: false, discovery: 'configured', truncatedListings: 1,
      });
      await openSettings(page, server.url);
      const truncated = page.getByTestId('settings-listings-truncated');
      await expect(truncated).toContainText('Yes (1)');
      await expect(truncated).toContainText('A directory listing exceeded the 3000-entry cap; entries beyond it were not examined');
      await expect(page.getByTestId('settings-root-discovery')).toContainText('Explicit roots');
      assertNoPathLeak(await page.content(), 'DOM HTML (Settings, truncated)');
      await saveScreenshot(page, '21b-settings-discovery-truncated-1440.png');
      await page.goto('about:blank');
    } finally {
      await server.close();
    }
    await monitor.assertZeroErrors();
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
