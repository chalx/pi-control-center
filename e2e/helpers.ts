import { mkdir, mkdtemp, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { expect, type Page } from '@playwright/test';
import { createApp, type ServerOptions } from '../dist/server/server.js';
import { createHistory } from '../dist/server/history.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const FIXTURES_DIR = join(REPO_ROOT, 'test', 'fixtures');
export const SCREENSHOT_DIR = join(REPO_ROOT, 'test-results', 'screenshots');
export const DIST_WEB_DIR = join(REPO_ROOT, 'dist', 'web');

export interface StartedServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

/**
 * Starts an ephemeral loopback-only Fastify server on 127.0.0.1 port 0
 * serving the production Vite build from `dist/web/`.
 */
export async function startEphemeralServer(
  options: ServerOptions = {},
): Promise<StartedServer> {
  const app = createApp({
    webDir: DIST_WEB_DIR,
    cacheTtlMs: 0,
    ssePollMs: 300,
    sseHeartbeatMs: 5000,
    ...options,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as AddressInfo;
  if (!addr || typeof addr === 'string') {
    await app.close();
    throw new Error('Expected TCP address from Fastify server');
  }
  if (addr.port === 3461) {
    await app.close();
    throw new Error('E2E server must never bind port 3461');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: async () => {
      // A page navigation can leave a half-closed SSE socket behind; Node's server.close() then waits
      // on it (observed as multi-second stalls and, under Chromium, test timeouts with every assertion
      // already green). Drop connections first; the SSE hub's socket handlers clean up their clients.
      app.server.closeAllConnections();
      await app.close();
    },
  };
}

export interface ErrorMonitor {
  pageErrors: string[];
  consoleErrors: string[];
  cspViolations: string[];
  assertZeroErrors: () => Promise<void>;
}

/**
 * Attaches strict pageerror, console.error, and Content-Security-Policy violation collectors.
 */
declare global {
  interface Window {
    __pccCspViolations?: string[];
  }
}

export async function attachErrorMonitors(
  page: Page,
  opts: { allowNetworkConsoleErrors?: boolean } = {},
): Promise<ErrorMonitor> {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];

  await page.addInitScript(() => {
    const list: string[] = [];
    window.__pccCspViolations = list;
    window.addEventListener('securitypolicyviolation', (ev) => {
      list.push(
        `${ev.violatedDirective} blocked=${ev.blockedURI || 'inline'} effective=${ev.effectiveDirective}`,
      );
    });
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  page.on('console', (msg) => {
    const text = msg.text();
    if (/content security policy|violates the following|csp/i.test(text)) {
      cspViolations.push(text);
    }
    if (msg.type() === 'error') {
      if (
        opts.allowNetworkConsoleErrors &&
        /Failed to load resource|ERR_CONNECTION|503|EventSource/i.test(text)
      ) {
        return;
      }
      consoleErrors.push(text);
    }
  });

  return {
    pageErrors,
    consoleErrors,
    cspViolations,
    assertZeroErrors: async () => {
      const domCsp = await page.evaluate(() => window.__pccCspViolations ?? []);
      const allCsp = [...cspViolations, ...domCsp];
      expect(allCsp, `Expected zero CSP violations, got: ${allCsp.join('; ')}`).toEqual([]);
      expect(pageErrors, `Expected zero pageerrors, got: ${pageErrors.join('; ')}`).toEqual([]);
      expect(
        consoleErrors,
        `Expected zero console.error messages, got: ${consoleErrors.join('; ')}`,
      ).toEqual([]);
    },
  };
}

export async function saveScreenshot(
  page: Page,
  filename: string,
  fullPage = false,
): Promise<string> {
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  const target = join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: target, fullPage });
  return target;
}

export async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `${label}: horizontal overflow detected (scrollWidth=${scrollWidth} > innerWidth=${innerWidth})`,
  ).toBeLessThanOrEqual(innerWidth);
}

export interface LocalFixtureBundle {
  baseDir: string;
  runsRoot: string;
  sessionsRoot: string;
  missionsRoot: string;
  historyDir: string;
  cleanup: () => Promise<void>;
}

/**
 * Creates a self-contained temp directory copying sanitized static fixtures (sessions + missions)
 * and writing synthetic v3 run artifacts + durable history (including a missing artifact entry).
 */
export async function createRichLocalFixtureBundle(opts: {
  includeMissingHistoryRun?: boolean;
  includeStaleRun?: boolean;
} = {}): Promise<LocalFixtureBundle> {
  const baseDir = await mkdtemp(join(tmpdir(), 'pcc-e2e-local-'));
  const runsRoot = join(baseDir, 'pi-subagents-e2e', 'async-subagent-runs');
  const sessionsRoot = join(baseDir, 'sessions');
  const missionsRoot = join(baseDir, 'missions');
  const historyDir = join(baseDir, 'history-data');

  await mkdir(runsRoot, { recursive: true });
  await mkdir(join(sessionsRoot, 'proj'), { recursive: true });
  await mkdir(join(sessionsRoot, 'children'), { recursive: true });
  await mkdir(join(missionsRoot, 'projects', 'fx-project'), { recursive: true });
  await mkdir(historyDir, { recursive: true });

  const U1 = '00000000-0000-4000-8000-000000000001';
  const sessionFileName = `1760000000000_${U1}.jsonl`;
  const parentSessionPath = join(sessionsRoot, 'proj', sessionFileName);
  const childSessionPath = join(sessionsRoot, 'children', 'fx-child-a', 'session.jsonl');
  const missionDirPath = join(missionsRoot, 'projects', 'fx-project');

  await cp(join(FIXTURES_DIR, 'sessions', sessionFileName), parentSessionPath);
  await cp(join(FIXTURES_DIR, 'sessions', 'children'), join(sessionsRoot, 'children'), {
    recursive: true,
  });
  await cp(
    join(FIXTURES_DIR, 'missions', 'projects', 'fx-project', 'mission-fx-1.json'),
    join(missionDirPath, 'mission-fx-1.json'),
  );

  const T0 = 1760000000000;

  // Completed run linked to parent session, child session, and mission.
  const runCompleteDir = join(runsRoot, 'fx-child-a');
  await mkdir(runCompleteDir, { recursive: true });
  await writeFile(
    join(runCompleteDir, 'status.json'),
    JSON.stringify({
      lifecycleArtifactVersion: 3,
      runId: 'fx-child-a',
      toolCallId: 'toolu_fx-child-a',
      sessionId: parentSessionPath,
      parentWorkflowRunId: 'fx-parent-expired',
      workflowKey: 'child-a',
      mode: 'single',
      state: 'complete',
      startedAt: T0,
      lastUpdate: T0 + 18000,
      endedAt: T0 + 18000,
      pid: 4201,
      bootId: 'boot-fx',
      cwd: '/workspace/Example-Project',
      currentStep: 0,
      chainStepCount: 1,
      steps: [
        {
          agent: 'pcc-backend',
          status: 'complete',
          description:
            'PRIVATE-TASK verify ~/fx/repo and notify ops@example.com with sk-1234567890abcdef1234567890',
          label: 'backend-step',
          sessionFile: childSessionPath,
          model: 'zai/glm-5.4',
          resolvedModel: { provider: 'zai', model: 'glm-5.4' },
          thinking: 'high',
          startedAt: T0,
          endedAt: T0 + 18000,
          durationMs: 18000,
          exitCode: 0,
          turnCount: 3,
          toolCount: 2,
          tokens: { input: 2400, output: 600, total: 3000, window: 2800, windowPeak: 3000 },
          acceptance: {
            status: 'verified',
            evidenceStatus: 'verified',
            criteria: ['c1', 'c2'],
            runtimeChecks: ['r1'],
            verifyRuns: ['v1'],
          },
        },
      ],
      totalTokens: { input: 2400, output: 600, total: 3000, window: 2800, windowPeak: 3000 },
      totalCost: { costUsd: 0.0125, inputTokens: 2400, outputTokens: 600 },
      turnCount: 3,
      toolCount: 2,
      processTerminal: {
        version: 1,
        state: 'observed',
        runId: 'fx-child-a',
        observedAt: T0 + 18100,
        instances: [{ kind: 'runner', exitCode: 0 }],
      },
    }),
  );
  const eventLines = [
    JSON.stringify({
      type: 'subagent.run.started',
      ts: T0,
      cwd: '/workspace/Example-Project',
    }),
    JSON.stringify({
      type: 'tool_execution_start',
      toolName: 'read',
      args: { path: 'PRIVATE-ARGS', secret: 'PRIVATE-TOOL-SECRET' },
      observedAt: T0 + 2000,
    }),
    JSON.stringify({
      type: 'tool_execution_end',
      toolName: 'read',
      result: { text: 'PRIVATE-RESULT' },
      observedAt: T0 + 2500,
    }),
    JSON.stringify({
      type: 'subagent.run.completed',
      status: 'complete',
      ts: T0 + 18000,
    }),
  ].join('\n');
  await writeFile(join(runCompleteDir, 'events.jsonl'), `${eventLines}\n`);
  await writeFile(
    join(runCompleteDir, 'mission.json'),
    JSON.stringify({
      schemaVersion: 1,
      missionId: 'mission-fx-1',
      projectRoot: '/workspace/Example-Project',
      missionDir: missionDirPath,
      globalIndexDir: '/missions/index',
    }),
  );

  // Optional stale running artifact (lastUpdate older than 120s relative to server `now`).
  if (opts.includeStaleRun) {
    const staleDir = join(runsRoot, 'fx-stale-run');
    await mkdir(staleDir, { recursive: true });
    await writeFile(
      join(staleDir, 'status.json'),
      JSON.stringify({
        lifecycleArtifactVersion: 3,
        runId: 'fx-stale-run',
        sessionId: parentSessionPath,
        mode: 'single',
        state: 'running',
        startedAt: T0,
        lastUpdate: T0 + 5000,
        cwd: '/workspace/Example-Project',
        steps: [
          {
            agent: 'pcc-worker',
            status: 'running',
            description: 'PRIVATE-STALE-PROMPT',
            model: 'ollama/deepseek-v4-pro:cloud',
            thinking: 'off',
          },
        ],
        totalTokens: { input: 500, output: 120, total: 620, window: 620, windowPeak: 620 },
        turnCount: 1,
        toolCount: 1,
        processTerminal: { version: 1, state: 'pending', runId: 'fx-stale-run' },
      }),
    );
    const staleEvent = JSON.stringify({ type: 'subagent.run.started', ts: T0 });
    await writeFile(join(staleDir, 'events.jsonl'), `${staleEvent}\n`);
  }

  // Seed durable history with both live transitions and an expired/missing artifact run.
  if (opts.includeMissingHistoryRun) {
    let clock = T0 + 1000;
    const store = createHistory({ dir: historyDir, now: () => clock });
    await store.open();
    await store.record({
      runs: [
        {
          id: 'fx-expired-run',
          agent: 'pcc-planner',
          project: 'Example-Project',
          startedAt: new Date(T0).toISOString(),
          state: 'running',
          stale: false,
          tokens: 1200,
          toolCount: 2,
          turnCount: 1,
          durationMs: null,
          endedAt: null,
          model: 'zai/glm-5.4',
          thinking: 'max',
          stepCount: 1,
          acceptance: null,
          parentRunId: null,
          workflowKey: null,
          sessionId: U1,
          missionId: 'mission-fx-1',
        },
      ],
      missing: [],
    });
    clock = T0 + 12000;
    await store.record({
      runs: [
        {
          id: 'fx-expired-run',
          agent: 'pcc-planner',
          project: 'Example-Project',
          startedAt: new Date(T0).toISOString(),
          state: 'completed',
          stale: false,
          tokens: 3400,
          toolCount: 5,
          turnCount: 3,
          durationMs: 11000,
          endedAt: new Date(T0 + 12000).toISOString(),
          model: 'zai/glm-5.4',
          thinking: 'max',
          stepCount: 1,
          acceptance: {
            status: 'verified',
            evidenceStatus: 'verified',
            criteriaCount: 2,
            runtimeCheckCount: 1,
            verifyRunCount: 1,
          },
          parentRunId: null,
          workflowKey: null,
          sessionId: U1,
          missionId: 'mission-fx-1',
        },
      ],
      missing: [],
    });
    clock = T0 + 30000;
    await store.record({
      runs: [],
      missing: [{ id: 'fx-expired-run', state: 'completed', lastSeenAt: new Date(T0 + 12000).toISOString() }],
    });
  }

  return {
    baseDir,
    runsRoot,
    sessionsRoot,
    missionsRoot,
    historyDir,
    cleanup: async () => {
      await rm(baseDir, { recursive: true, force: true });
    },
  };
}
