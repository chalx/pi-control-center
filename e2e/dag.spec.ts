import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { demo, demoCyclicSnapshot, demoMissingGraphSnapshot } from '../dist/server/demo.js';
import {
  attachErrorMonitors,
  FIXTURES_DIR,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

test('Acyclic recorded workflowGraph renders deterministically with direction toggle and node selection', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startEphemeralServer({ demoMode: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });

    // Overview graph honesty: audit-solo has graph === null -> shows dag-missing + jump button
    await page.getByTestId('run-row-audit-solo').click();
    await expect(page.getByTestId('dag-missing')).toBeVisible();
    await expect(page.getByRole('button', { name: /View recorded graph on data/i })).toBeVisible();
    await page.getByRole('button', { name: /View recorded graph on data/i }).click();
    await expect(page.getByTestId('dag-acyclic')).toBeVisible();

    // Switch to Dependencies view
    await page.getByTestId('nav-tab-dependencies').click();
    await expect(page.getByTestId('view-dependencies')).toBeVisible();
    await expect(page.getByTestId('dag-acyclic')).toBeVisible();
    await expect(page.getByTestId('explicit-correlations')).toContainText(
      'Explicit identifiers only — no dependency edges inferred',
    );

    // Verify all 5 custom accessible nodes render
    for (const id of ['planner', 'domain', 'data', 'qa', 'review']) {
      await expect(page.getByTestId(`dag-node-${id}`)).toBeVisible();
    }

    // Click and press Enter on node selects it and updates sidebar
    const dataNode = page.getByTestId('dag-node-data');
    await dataNode.click();
    await expect(dataNode).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('dag-node-sidebar')).toContainText('pcc-frontend');

    const qaNode = page.getByTestId('dag-node-qa');
    await qaNode.focus();
    await page.keyboard.press('Enter');
    await expect(qaNode).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('dag-node-sidebar')).toContainText('pcc-qa');

    await saveScreenshot(page, '05-dependencies-acyclic-1440.png');

    // Recorded edges only: exactly the 5 recorded edges, never more.
    await expect(page.locator('.react-flow__edge')).toHaveCount(5);

    // The canvas is not a focus trap: nodes are reachable directly through Tab.
    await expect(page.locator('.dag-canvas-wrap')).toHaveAttribute('role', 'region');

    // Toggle layout direction Top->Down to Left->Right
    await page.getByRole('button', { name: 'Left→Right' }).click();
    await expect(page.getByRole('button', { name: 'Left→Right' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('dag-node-planner')).toBeVisible();

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await server.close();
  }

  // Discriminating regression test: an explicitly closed node sidebar stays closed when a live
  // SSE snapshot actually arrives with updated run and node states over the same graph topology.
  let phase = 1;
  const baseSnap = demo(1760000000000);
  const liveServer = await startEphemeralServer({
    demoMode: false,
    ssePollMs: 100,
    sseHeartbeatMs: 5000,
    collector: () => {
      const snap = structuredClone(baseSnap);
      snap.mode = 'local';
      snap.quota = null;
      const solo = snap.runs.find((r) => r.id === 'audit-solo');
      const dataRun = snap.runs.find((r) => r.id === 'data');
      if (phase === 1) {
        if (solo) solo.state = 'running';
      } else {
        if (solo) solo.state = 'completed';
        if (dataRun) {
          dataRun.state = 'completed';
          const node = dataRun.graph?.nodes.find((n) => n.id === 'data');
          if (node) node.state = 'completed';
        }
      }
      return snap;
    },
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(liveServer.url, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-tab-dependencies').click();
    await expect(page.getByTestId('dag-node-sidebar')).toBeVisible();
    await expect(
      page.getByTestId('explicit-correlations').locator('tr', { hasText: 'audit-solo' }),
    ).toContainText('running');

    // Close the sidebar explicitly, then push a real SSE state change.
    await page.getByRole('button', { name: 'Close node detail' }).click();
    await expect(page.getByTestId('dag-node-sidebar')).toHaveCount(0);

    phase = 2;
    await expect(
      page.getByTestId('explicit-correlations').locator('tr', { hasText: 'audit-solo' }),
    ).toContainText('completed');
    await expect(page.getByTestId('dag-node-data')).toContainText('completed');
    await expect(page.getByTestId('dag-node-sidebar')).toHaveCount(0);

    await monitor.assertZeroErrors();
    await page.goto('about:blank');
  } finally {
    await liveServer.close();
  }
});

test('Cyclic workflowGraph refuses ELK layout and displays cycle trace alert', async ({ page }) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startEphemeralServer({
    demoMode: false,
    collector: () => demoCyclicSnapshot(1760000000000),
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });

    await page.getByTestId('nav-tab-dependencies').click();
    const cycleBox = page.getByTestId('dag-cycle');
    await expect(cycleBox).toBeVisible();
    await expect(cycleBox).toContainText('Cycle detected in recorded workflowGraph');
    await expect(cycleBox).toContainText('step-a → step-b → step-c → step-a');
    await expect(page.getByTestId('dag-acyclic')).toHaveCount(0);

    await saveScreenshot(page, '06-dependencies-cycle-1440.png');
    await monitor.assertZeroErrors();
  } finally {
    await server.close();
  }
});

test('Missing workflowGraph fixtures (synthetic and live v3) display honest missing-data state', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);

  // 1) Synthetic missing-graph snapshot
  const synthServer = await startEphemeralServer({
    demoMode: false,
    collector: () => demoMissingGraphSnapshot(1760000000000),
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(synthServer.url, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-tab-dependencies').click();
    await expect(page.getByTestId('dag-missing')).toBeVisible();
    await expect(page.getByTestId('dag-missing')).toContainText(
      'never turned into inferred dependency edges',
    );
    // No recorded graph means no edges are ever drawn.
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await expect(page.getByTestId('dag-acyclic')).toHaveCount(0);
    await page.goto('about:blank');
  } finally {
    await synthServer.close();
  }

  // 2) Live v3 fixtures (zero workflowGraph recorded)
  const v3Server = await startEphemeralServer({
    demoMode: false,
    roots: [join(FIXTURES_DIR, 'v3')],
    now: () => 1760000050000,
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(v3Server.url, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-tab-dependencies').click();
    await expect(page.getByTestId('dag-missing')).toBeVisible();
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await saveScreenshot(page, '07-dependencies-missing-1440.png');
    await monitor.assertZeroErrors();
  } finally {
    await v3Server.close();
  }
});
