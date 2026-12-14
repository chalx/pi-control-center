import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  attachErrorMonitors,
  FIXTURES_DIR,
  saveScreenshot,
  startEphemeralServer,
} from './helpers.js';

const TASK_FIXTURES = join(FIXTURES_DIR, 'tasks');

test('Demo mode: Project DAG dark/light themes, keyboard shortcut 3, node selection, switcher, and 1440/768/390 responsive layouts', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const server = await startEphemeralServer({ demoMode: true });

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('view-overview')).toBeVisible();

    // Keyboard shortcut `3` activates Project DAG tab (`tasks`)
    await page.keyboard.press('3');
    await expect(page.getByTestId('nav-tab-tasks')).toBeFocused();
    await expect(page.getByTestId('nav-tab-tasks')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('view-tasks')).toBeVisible();

    // Clicking nav tab also navigates cleanly
    await page.getByTestId('nav-tab-overview').click();
    await expect(page.getByTestId('view-overview')).toBeVisible();
    await page.getByTestId('nav-tab-tasks').click();
    await expect(page.getByTestId('view-tasks')).toBeVisible();

    // Acyclic project DAG canvas renders all 5 demo tasks and 4 explicit edges
    await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
    for (const id of ['DEMO-001', 'DEMO-002', 'DEMO-003', 'DEMO-004', 'DEMO-005']) {
      await expect(page.getByTestId(`task-node-${id}`)).toBeVisible();
    }
    await expect(page.locator('.react-flow__edge')).toHaveCount(4);

    // Blocked tasks panel lists DEMO-004 and DEMO-005 honestly
    const blockedPanel = page.getByTestId('blocked-tasks-panel');
    await expect(blockedPanel).toBeVisible();
    await expect(blockedPanel).toContainText('DEMO-004');
    await expect(blockedPanel).toContainText('DEMO-005');

    // Click DEMO-003 -> updates task-detail-sidebar with explicit mission-demo-1 correlation
    const demo3Node = page.getByTestId('task-node-DEMO-003');
    await demo3Node.click();
    await expect(demo3Node).toHaveAttribute('aria-pressed', 'true');
    const sidebar = page.getByTestId('task-detail-sidebar');
    await expect(sidebar).toBeVisible();
    await expect(sidebar).toContainText('DEMO-003');
    await expect(sidebar).toContainText('mission-demo-1');
    await expect(sidebar).toContainText('mission-label');

    // Press Enter on DEMO-004 -> selects node via keyboard and displays blocking reasons
    const demo4Node = page.getByTestId('task-node-DEMO-004');
    await demo4Node.focus();
    await page.keyboard.press('Enter');
    await expect(demo4Node).toHaveAttribute('aria-pressed', 'true');
    await expect(sidebar).toContainText('DEMO-004');
    await expect(sidebar).toContainText('Blocked status');
    await expect(sidebar).toContainText('Unsatisfied dep');

    // Re-select DEMO-003 for crisp desktop screenshots showing correlated mission details
    await demo3Node.click();
    await expect(sidebar).toContainText('mission-demo-1');
    await expect(page.getByTestId('project-mission-correlation')).toContainText('mission-demo-1');
    await assertNoHorizontalOverflow(page, 'project-dag-demo-dark-1440');
    await saveScreenshot(page, '15-project-dag-demo-dark-1440.png');

    // Light theme screenshot
    await page.getByTestId('theme-toggle').click();
    await page.mouse.move(0, 0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await assertNoHorizontalOverflow(page, 'project-dag-demo-light-1440');
    await saveScreenshot(page, '16-project-dag-demo-light-1440.png');

    // Restore dark theme
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Switch project to Demo-Issues-Showcase -> degraded DAG, SHOW-999 missing dep, isolated from mission-demo-1
    const switcher = page.getByTestId('project-switcher');
    await switcher.selectOption('demo-proj-2');
    await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
    await expect(page.getByTestId('project-dag-degraded-notice')).toBeVisible();
    await expect(page.getByTestId('task-node-SHOW-002')).toContainText('Missing dep (1)');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(page.getByTestId('project-issues-panel')).toContainText('SHOW-999');
    await expect(page.getByTestId('project-issues-panel')).toContainText('missing-dependency');
    await expect(page.getByTestId('project-mission-correlation')).toContainText(
      'no-project-missions',
    );
    await expect(page.getByTestId('project-mission-correlation')).not.toContainText(
      'mission-demo-1',
    );

    // Switch back to Example-Project and verify "View in Sessions" jump button
    await switcher.selectOption('demo-proj-1');
    await page.getByTestId('task-node-DEMO-003').click();
    await page
      .getByTestId('task-detail-sidebar')
      .getByRole('button', { name: 'View in Sessions' })
      .click();
    await expect(page.getByTestId('view-sessions')).toBeVisible();
    await page.getByTestId('nav-tab-tasks').click();
    await expect(page.getByTestId('view-tasks')).toBeVisible();

    // Tablet 768x1024 zero overflow
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'project-dag-demo-tablet-768');

    // Mobile 390x844 zero overflow + screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
    await assertNoHorizontalOverflow(page, 'project-dag-demo-mobile-390');
    await saveScreenshot(page, '17-project-dag-mobile-390.png');

    await monitor.assertZeroErrors();
  } finally {
    await server.close();
  }
});

test('Local cross-project same-basename isolation, explicit vs free-form mission correlation, live SSE sidebar stability, and Settings zero-control invariant', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const base = await mkdtemp(join(tmpdir(), 'pcc-e2e-iso-'));
  const projA = join(base, 'org-a', 'shared-app');
  const projB = join(base, 'org-b', 'shared-app');
  const runsRoot = join(base, 'runs');
  const missionsRoot = join(base, 'missions');
  const missionDirA = join(missionsRoot, 'projects', 'a');
  const missionDirB = join(missionsRoot, 'projects', 'b');
  const T0 = 1760000000000;

  await mkdir(join(projA, 'tasks'), { recursive: true });
  await mkdir(join(projB, 'tasks'), { recursive: true });
  await mkdir(join(runsRoot, 'run-a'), { recursive: true });
  await mkdir(join(runsRoot, 'run-b'), { recursive: true });
  await mkdir(missionDirA, { recursive: true });
  await mkdir(missionDirB, { recursive: true });

  await writeFile(
    join(projA, 'tasks', 'APP-001.json'),
    JSON.stringify({
      id: 'APP-001',
      title: 'Org A core workflow task',
      priority: 'P0',
      status: 'in_progress',
      dependsOn: [],
      agents: ['pcc-backend'],
    }),
  );
  await writeFile(
    join(projA, 'tasks', 'APP-002.json'),
    JSON.stringify({
      id: 'APP-002',
      title: 'Org A downstream verification',
      priority: 'P1',
      status: 'backlog',
      dependsOn: ['APP-001'],
      agents: ['pcc-qa'],
    }),
  );
  await writeFile(
    join(projB, 'tasks', 'APP-001.json'),
    JSON.stringify({
      id: 'APP-001',
      title: 'Org B independent task',
      priority: 'P1',
      status: 'ready',
      dependsOn: [],
      agents: ['pcc-frontend'],
    }),
  );

  // Live runs + mission pointers for org-a (explicit task:APP-001 label) and org-b (free-form title only)
  await writeFile(
    join(runsRoot, 'run-a', 'status.json'),
    JSON.stringify({
      lifecycleArtifactVersion: 3,
      runId: 'run-a',
      mode: 'single',
      state: 'running',
      startedAt: T0,
      lastUpdate: T0 + 5000,
      cwd: projA,
      steps: [{ agent: 'pcc-backend', status: 'running', model: 'zai/glm-5.4' }],
    }),
  );
  await writeFile(
    join(runsRoot, 'run-a', 'mission.json'),
    JSON.stringify({
      schemaVersion: 1,
      missionId: 'mission-a',
      projectRoot: projA,
      missionDir: missionDirA,
      globalIndexDir: missionsRoot,
    }),
  );
  await writeFile(
    join(missionDirA, 'mission-a.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'mission-a',
      title: 'Isolated Org A mission',
      status: 'active',
      cwd: projA,
      labels: ['task:APP-001'],
      createdAt: '2025-10-09T10:00:00.000Z',
      updatedAt: '2025-10-09T10:05:00.000Z',
      runs: [{ runId: 'run-a', status: 'running' }],
      workflowChildren: [],
      decisions: [],
      receipts: [],
      artifacts: [],
    }),
  );

  await writeFile(
    join(runsRoot, 'run-b', 'status.json'),
    JSON.stringify({
      lifecycleArtifactVersion: 3,
      runId: 'run-b',
      mode: 'single',
      state: 'running',
      startedAt: T0,
      lastUpdate: T0 + 6000,
      cwd: projB,
      steps: [{ agent: 'pcc-frontend', status: 'running', model: 'zai/glm-5.4' }],
    }),
  );
  await writeFile(
    join(runsRoot, 'run-b', 'mission.json'),
    JSON.stringify({
      schemaVersion: 1,
      missionId: 'mission-b',
      projectRoot: projB,
      missionDir: missionDirB,
      globalIndexDir: missionsRoot,
    }),
  );
  await writeFile(
    join(missionDirB, 'mission-b.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'mission-b',
      title: 'Working on APP-001 in free-form title only',
      objective: 'Mentions APP-001 without explicit evidence',
      status: 'active',
      cwd: projB,
      createdAt: '2025-10-09T10:00:00.000Z',
      updatedAt: '2025-10-09T10:06:00.000Z',
      runs: [{ runId: 'run-b', status: 'running' }],
      workflowChildren: [],
      decisions: [],
      receipts: [],
      artifacts: [],
    }),
  );

  const server = await startEphemeralServer({
    demoMode: false,
    roots: [runsRoot],
    missionsRoot,
    projectRoots: [projA, projB],
    ssePollMs: 100,
    sseHeartbeatMs: 5000,
    now: () => T0 + 10000,
  });

  const forbiddenPaths = [base, 'org-a', 'org-b', '/shared-app/'];
  const assertNoPathLeak = (payload: string, where: string) => {
    for (const marker of forbiddenPaths) {
      expect(payload.includes(marker), `Raw path leak "${marker}" in ${where}`).toBe(false);
    }
  };

  try {
    // 1) Verify zero raw paths in /api/snapshot and /api/events SSE stream
    const snapRes = await fetch(`${server.url}/api/snapshot`);
    expect(snapRes.status).toBe(200);
    const snapText = await snapRes.text();
    assertNoPathLeak(snapText, 'GET /api/snapshot');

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
    assertNoPathLeak(sseChunk, 'GET /api/events');

    const snap = JSON.parse(snapText);
    const projARecord = snap.taskProjects.projects.find(
      (p: { missionCorrelation: { status: string } }) => p.missionCorrelation.status === 'correlated',
    );
    const projBRecord = snap.taskProjects.projects.find(
      (p: { missionCorrelation: { status: string } }) =>
        p.missionCorrelation.status === 'no-explicit-evidence',
    );
    expect(projARecord).toBeTruthy();
    expect(projBRecord).toBeTruthy();
    expect(projARecord.id).not.toBe(projBRecord.id);

    // 2) Walk Project DAG UI verifying cross-project isolation + explicit vs free-form honesty
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-tab-tasks').click();
    await expect(page.getByTestId('view-tasks')).toBeVisible();

    const switcher = page.getByTestId('project-switcher');
    await expect(switcher.locator('option')).toHaveCount(2);

    // Org A project: APP-001 explicitly correlated to mission-a via mission-label
    await switcher.selectOption(projARecord.id);
    await expect(page.getByTestId('task-node-APP-001')).toContainText('Missions: 1');
    await page.getByTestId('task-node-APP-001').click();
    await expect(page.getByTestId('task-detail-sidebar')).toContainText('mission-a');
    await expect(page.getByTestId('task-detail-sidebar')).toContainText('mission-label');
    await expect(page.getByTestId('project-mission-correlation')).toContainText('mission-a');
    await expect(page.getByTestId('project-mission-correlation')).not.toContainText('mission-b');
    await page.evaluate(() => window.scrollTo(0, 0));
    await saveScreenshot(page, '18-project-dag-local-isolation-1440.png', true);

    // Org B project: same basename + same task ID APP-001, free-form mission title -> strictly uncorrelated
    await switcher.selectOption(projBRecord.id);
    await expect(page.getByTestId('task-node-APP-001')).toBeVisible();
    await expect(page.getByTestId('task-node-APP-001')).not.toContainText('Missions:');
    await page.getByTestId('task-node-APP-001').click();
    await expect(page.getByTestId('task-detail-sidebar')).toContainText(
      'No explicitly correlated same-project missions.',
    );
    await expect(page.getByTestId('task-detail-sidebar')).not.toContainText('mission-a');
    await expect(page.getByTestId('project-mission-correlation')).toContainText(
      'no-explicit-evidence',
    );
    await expect(page.getByTestId('project-mission-correlation')).toContainText('mission-b');
    await expect(page.getByTestId('project-mission-correlation')).not.toContainText('mission-a');

    // Audit DOM for zero raw paths
    assertNoPathLeak(await page.content(), 'DOM HTML (Project DAG)');
    assertNoPathLeak(await page.evaluate(() => document.body.innerText), 'DOM text (Project DAG)');

    // 3) Closed task-detail-sidebar stays closed across live SSE task JSON update over same topology
    await switcher.selectOption(projARecord.id);
    await expect(page.getByTestId('task-detail-sidebar')).toBeVisible();
    await page.getByRole('button', { name: 'Close task detail' }).click();
    await expect(page.getByTestId('task-detail-sidebar')).toHaveCount(0);

    await writeFile(
      join(projA, 'tasks', 'APP-001.json'),
      JSON.stringify({
        id: 'APP-001',
        title: 'Org A core workflow task',
        priority: 'P0',
        status: 'done',
        dependsOn: [],
        agents: ['pcc-backend'],
      }),
    );

    await expect(page.getByTestId('task-node-APP-001')).toContainText('done');
    await expect(page.getByTestId('task-detail-sidebar')).toHaveCount(0);

    // 4) Settings view displays read-only task-project diagnostics with ZERO interactive controls
    await page.getByTestId('nav-tab-settings').click();
    const settingsView = page.getByTestId('view-settings');
    await expect(settingsView).toBeVisible();
    await expect(page.getByTestId('settings-task-projects')).toContainText('2 configured');
    await expect(page.getByTestId('settings-task-projects')).toContainText('shared-app');
    assertNoPathLeak(await page.content(), 'DOM HTML (Settings)');
    await expect(settingsView.locator('input, textarea, select, button')).toHaveCount(0);

    await monitor.assertZeroErrors();
  } finally {
    await server.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('Cycle refusal, missing dependencies, malformed schemas, missing folder, path traversal, and unconfigured local state', async ({
  page,
}) => {
  const monitor = await attachErrorMonitors(page);
  const tmpBase = await mkdtemp(join(tmpdir(), 'pcc-e2e-states-'));
  const missingProject = join(tmpBase, 'missing-project');
  const emptyRunsRoot = join(tmpBase, 'empty-runs');
  await mkdir(emptyRunsRoot, { recursive: true });

  const server = await startEphemeralServer({
    demoMode: false,
    roots: [emptyRunsRoot],
    projectRoots: [
      join(TASK_FIXTURES, 'cyclic'),
      join(TASK_FIXTURES, 'missing-deps'),
      join(TASK_FIXTURES, 'invalid-and-malformed'),
      missingProject,
      '../escape',
    ],
  });

  try {
    const snapRes = await fetch(`${server.url}/api/snapshot`);
    expect(snapRes.status).toBe(200);
    const snap = await snapRes.json();
    const projects: Array<{
      id: string;
      name: string;
      status: string;
      issues: Array<{ code: string }>;
    }> = snap.taskProjects.projects;

    const cycleProj = projects.find((p) => p.status === 'cycle');
    const missingDepsProj = projects.find((p) => p.name === 'missing-deps');
    const invalidSchemaProj = projects.find((p) => p.name === 'invalid-and-malformed');
    const missingFolderProj = projects.find((p) => p.status === 'missing-folder');
    const invalidPathProj = projects.find((p) => p.status === 'invalid-path');

    expect(cycleProj).toBeTruthy();
    expect(missingDepsProj).toBeTruthy();
    expect(invalidSchemaProj).toBeTruthy();
    expect(missingFolderProj).toBeTruthy();
    expect(invalidPathProj).toBeTruthy();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(server.url, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-tab-tasks').click();
    await expect(page.getByTestId('view-tasks')).toBeVisible();

    const switcher = page.getByTestId('project-switcher');

    // 1) Cycle project: refuses ELK, shows canonical trace, 0 React Flow edges
    await switcher.selectOption(cycleProj!.id);
    const cycleBox = page.getByTestId('project-dag-cycle');
    await expect(cycleBox).toBeVisible();
    await expect(cycleBox).toContainText('CYC-001 → CYC-002 → CYC-003 → CYC-001');
    await expect(page.getByTestId('project-dag-acyclic')).toHaveCount(0);
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await saveScreenshot(page, '19-project-dag-cycle-1440.png');

    // 2) Missing dependencies: degraded acyclic DAG + MISS-999 issue & badge
    await switcher.selectOption(missingDepsProj!.id);
    await expect(page.getByTestId('project-dag-acyclic')).toBeVisible();
    await expect(page.getByTestId('project-dag-degraded-notice')).toBeVisible();
    await expect(page.getByTestId('task-node-MISS-002')).toContainText('Missing dep (1)');
    await page.getByTestId('task-node-MISS-002').click();
    await expect(page.getByTestId('task-detail-sidebar')).toContainText('MISS-999');
    await expect(page.getByTestId('project-issues-panel')).toContainText('MISS-999');
    await expect(page.getByTestId('project-issues-panel')).toContainText('missing-dependency');
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await saveScreenshot(page, '20-project-dag-degraded-issues-1440.png', true);

    // 3) Invalid & malformed schemas: honest issues panel reporting every error code
    await switcher.selectOption(invalidSchemaProj!.id);
    const issuesPanel = page.getByTestId('project-issues-panel');
    await expect(issuesPanel).toContainText('malformed-json');
    await expect(issuesPanel).toContainText('unsupported-schema');
    await expect(issuesPanel).toContainText('duplicate-task-id');
    await expect(issuesPanel).toContainText('unsupported-status');
    await expect(issuesPanel).toContainText('unsupported-priority');
    await expect(issuesPanel).toContainText('invalid-schema');

    // 4) Missing folder state
    await switcher.selectOption(missingFolderProj!.id);
    await expect(page.getByTestId('project-dag-missing-folder')).toBeVisible();
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);

    // 5) Path traversal rejected without leaking raw "../escape" string
    await switcher.selectOption(invalidPathProj!.id);
    await expect(page.getByTestId('project-dag-invalid-path')).toBeVisible();
    await expect(page.getByTestId('project-dag-invalid-path')).toContainText(
      'path-traversal-rejected',
    );
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    expect((await page.content()).includes('../escape')).toBe(false);

    await page.goto('about:blank');
  } finally {
    await server.close();
  }

  // 6) Unconfigured local server (zero projectRoots / tasksDirs) -> honest unconfigured card
  const unconfiguredServer = await startEphemeralServer({
    demoMode: false,
    roots: [emptyRunsRoot],
  });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(unconfiguredServer.url, { waitUntil: 'networkidle' });
    await page.getByTestId('nav-tab-tasks').click();
    const unconfigured = page.getByTestId('project-dag-unconfigured');
    await expect(unconfigured).toBeVisible();
    await expect(unconfigured).toContainText('--project-root');
    await expect(unconfigured).toContainText('--tasks-dir');
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);

    await monitor.assertZeroErrors();
  } finally {
    await unconfiguredServer.close();
    await rm(tmpBase, { recursive: true, force: true });
  }
});
