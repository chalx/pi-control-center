import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createIndexer, type Indexer } from './indexer.js';
import { CONTRACT_VERSION } from './contract.js';
import { HISTORY_DEFAULTS, type HistoryStore } from './history.js';
import { demo } from './demo.js';
import { loadAssetAllowlist, readSafeAsset, type StaticAssetEntry } from './assets.js';
import { createSseHub } from './sse.js';
import { createOllamaQuotaAdapter, type QuotaRequest } from './ollama-quota.js';
import type { ProjectSourceConfig } from './tasks.js';
import type {
  BudgetsConfigInput,
  HistoryReport,
  IndexerLimits,
  Snapshot,
  SnapshotMode,
} from '../shared/types.js';

export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
});

const DEFAULT_WEB_DIR = fileURLToPath(new URL('../web', import.meta.url));
const agentDir = (): string => join(homedir(), '.pi', 'agent');

const emptyHistory = (mode: SnapshotMode): HistoryReport => ({
  mode,
  contractVersion: CONTRACT_VERSION,
  enabled: false,
  retention: null,
  recordCount: 0,
  runCount: 0,
  missingRunCount: 0,
  runs: [],
});

export interface CliOptions {
  port: number;
  roots: string[];
  demo: boolean;
  dataDir: string | null;
  retentionDays: number;
  historyMaxRecords: number;
  summaries: boolean;
  sessionScan: boolean;
  sessionsRoot: string;
  missionsRoot: string;
  projectRoots: string[];
  tasksDirs: string[];
  budgetsFile: string | null;
}

// CLI flags. v0.1/v0.2 flags and their exact error messages are preserved.
export function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    port: 3461,
    roots: [],
    demo: false,
    dataDir: null,
    retentionDays: HISTORY_DEFAULTS.days,
    historyMaxRecords: HISTORY_DEFAULTS.maxRecords,
    summaries: false,
    sessionScan: false,
    sessionsRoot: join(agentDir(), 'sessions'),
    missionsRoot: join(agentDir(), 'missions'),
    projectRoots: [],
    tasksDirs: [],
    budgetsFile: null,
  };
  let i = 0;
  const value = (flag: string): string => {
    if (!args[i + 1]) throw Error(`${flag} requires a value`);
    return args[++i];
  };
  const integer = (flag: string, min: number, max: number): number => {
    const v = Number(value(flag));
    if (!Number.isInteger(v) || v < min || v > max) throw Error(`Invalid ${flag}`);
    return v;
  };
  for (; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--root') {
      if (!args[i + 1]) throw Error('--root requires an async run directory');
      options.roots.push(args[++i]);
    } else if (flag === '--port') {
      if (!args[i + 1]) throw Error('Invalid port');
      const v = Number(args[++i]);
      if (!Number.isInteger(v) || v < 1 || v > 65535) throw Error('Invalid port');
      options.port = v;
    } else if (flag === '--demo') {
      options.demo = true;
    } else if (flag === '--data-dir') {
      options.dataDir = value(flag);
    } else if (flag === '--sessions-root') {
      options.sessionsRoot = value(flag);
    } else if (flag === '--missions-root') {
      options.missionsRoot = value(flag);
    } else if (flag === '--project-root') {
      const v = value(flag);
      if (v.includes('\0')) throw Error('Invalid --project-root');
      options.projectRoots.push(v);
    } else if (flag === '--tasks-dir') {
      const v = value(flag);
      if (v.includes('\0')) throw Error('Invalid --tasks-dir');
      options.tasksDirs.push(v);
    } else if (flag === '--budgets') {
      const v = value(flag);
      if (v.includes('\0')) throw Error('Invalid --budgets');
      options.budgetsFile = v;
    } else if (flag === '--retention-days') {
      options.retentionDays = integer(flag, 1, 3650);
    } else if (flag === '--history-max-records') {
      options.historyMaxRecords = integer(flag, 100, 1000000);
    } else if (flag === '--summaries') {
      options.summaries = true;
    } else if (flag === '--session-scan') {
      options.sessionScan = true;
    } else {
      throw Error(`Unknown option: ${flag}`);
    }
  }
  return options;
}

export interface ServerOptions {
  demoMode?: boolean;
  roots?: string[];
  /** PCC-008 test/embedding seam: the directory default discovery lists instead of the OS temp directory. No CLI flag. */
  tempDir?: string | null;
  collector?: (opts: { roots?: string[] }) => Promise<Snapshot> | Snapshot;
  history?: HistoryStore | null;
  sessionsRoot?: string | null;
  missionsRoot?: string | null;
  summaries?: boolean;
  sessionScan?: boolean;
  limits?: Partial<IndexerLimits>;
  now?: () => number;
  webDir?: string;
  cacheTtlMs?: number;
  ssePollMs?: number;
  sseHeartbeatMs?: number;
  maxSseClients?: number;
  projectRoots?: string[];
  tasksDirs?: string[];
  projects?: ProjectSourceConfig[];
  budgetsFile?: string | null;
  budgets?: BudgetsConfigInput | null;
  /** PCC-005: Ollama API key. Only cli.ts reads the environment; tests inject a fake plus `quotaRequest`. */
  ollamaApiKey?: string | null;
  /** Injectable balance request for tests/e2e. Default: global fetch. */
  quotaRequest?: QuotaRequest | null;
  /** Balance cache TTL in ms (default 60_000). */
  quotaTtlMs?: number;
  /** Balance request timeout in ms (default 8_000). */
  quotaTimeoutMs?: number;
}

// The CLI option names map explicitly onto createApp/makeServer options; nothing is spread blindly.
export function serverOptions(options: CliOptions): Omit<ServerOptions, 'history'> {
  return {
    demoMode: options.demo,
    roots: options.roots.length ? options.roots : undefined,
    sessionsRoot: options.sessionsRoot,
    missionsRoot: options.missionsRoot,
    summaries: options.summaries,
    sessionScan: options.sessionScan,
    ...(options.projectRoots.length ? { projectRoots: options.projectRoots } : {}),
    ...(options.tasksDirs.length ? { tasksDirs: options.tasksDirs } : {}),
    ...(options.budgetsFile ? { budgetsFile: options.budgetsFile } : {}),
  };
}

function setSecurityHeaders(reply: FastifyReply): void {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    reply.header(k, v);
  }
}

export function createApp({
  demoMode = false,
  roots,
  tempDir = null,
  collector,
  history = null,
  sessionsRoot = null,
  missionsRoot = null,
  summaries = false,
  sessionScan = false,
  limits,
  now = Date.now,
  webDir = DEFAULT_WEB_DIR,
  cacheTtlMs = 1500,
  ssePollMs = 2000,
  sseHeartbeatMs = 15000,
  maxSseClients = 16,
  projectRoots,
  tasksDirs,
  projects,
  budgetsFile = null,
  budgets = null,
  ollamaApiKey = null,
  quotaRequest = null,
  quotaTtlMs = 60_000,
  quotaTimeoutMs = 8_000,
}: ServerOptions = {}): FastifyInstance {
  let cache: { time: number; data: Snapshot } | null = null;
  let pending: Promise<Snapshot> | null = null;
  let indexer: Indexer | null = null;
  const demoNow = now();
  // PCC-005: the balance adapter exists only in local mode; demo never constructs it.
  const quotaReader = demoMode
    ? null
    : createOllamaQuotaAdapter({ key: ollamaApiKey, request: quotaRequest, now, ttlMs: quotaTtlMs, timeoutMs: quotaTimeoutMs });

  const assets: Map<string, StaticAssetEntry> = loadAssetAllowlist(webDir);
  const allowedPaths = new Set<string>([
    '/api/snapshot',
    '/api/history',
    '/api/events',
    ...assets.keys(),
  ]);

  const collect = collector
    ? async (): Promise<Snapshot> => await collector({ roots })
    : async (): Promise<Snapshot> => {
        indexer ??= createIndexer({
          roots,
          tempDir,
          sessionsRoot,
          missionsRoot,
          summaries,
          sessionScan,
          limits,
          now,
          projectRoots,
          tasksDirs,
          projects,
          budgetsFile,
          budgets,
          quotaReader,
        });
        const data = await indexer.update();
        if (history) {
          try {
            await history.record({ runs: data.runs, missing: data.index.missing });
            data.history = history.summary();
          } catch {
            data.history = { enabled: false, error: 'history-unavailable' };
          }
        }
        return data;
      };

  async function snapshot(): Promise<Snapshot> {
    // Demo timestamps are pinned per server instance so the SSE digest stays stable (change-only pushes).
    if (demoMode) return demo(demoNow);
    if (cache && cacheTtlMs > 0 && Date.now() - cache.time < cacheTtlMs) {
      return cache.data;
    }
    if (!pending) {
      pending = collect()
        .then((data) => {
          cache = { time: Date.now(), data };
          return data;
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  }

  const sseHub = createSseHub({
    getSnapshot: snapshot,
    mode: demoMode ? 'demo' : 'local',
    pollMs: ssePollMs,
    heartbeatMs: sseHeartbeatMs,
    maxClients: maxSseClients,
    now,
  });

  const app = Fastify({
    logger: false,
    exposeHeadRoutes: false,
    routerOptions: {
      ignoreTrailingSlash: false,
      ignoreDuplicateSlashes: false,
      caseSensitive: true,
    },
  });

  // Guard every matched route AND every unmatched/non-GET request with identical checks:
  // 1) Security headers, 2) Host/Sec-Fetch-Site/Origin -> 403, 3) GET-only -> 405, 4) exact raw URL -> 404.
  function enforceBoundary(request: FastifyRequest, reply: FastifyReply): boolean {
    setSecurityHeaders(reply);
    const port = request.socket?.localPort;
    const host = request.headers.host;
    const validHosts = port ? [`127.0.0.1:${port}`, `localhost:${port}`] : [];
    const secFetchSite = request.headers['sec-fetch-site'];
    const origin = request.headers.origin;
    if (
      !host ||
      !validHosts.includes(host) ||
      secFetchSite === 'cross-site' ||
      (origin && origin !== `http://${host}`)
    ) {
      reply.code(403).type('text/plain; charset=utf-8').send('Forbidden');
      return true;
    }
    if (request.method !== 'GET') {
      reply.code(405).type('text/plain; charset=utf-8').send('Read-only');
      return true;
    }
    const rawUrl = request.raw.url ?? '';
    if (!rawUrl || rawUrl.includes('?') || rawUrl.includes('//') || !allowedPaths.has(rawUrl)) {
      reply.code(404).type('text/plain; charset=utf-8').send('Not found');
      return true;
    }
    return false;
  }

  app.addHook('onRequest', async (request, reply) => {
    enforceBoundary(request, reply);
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (enforceBoundary(request, reply)) return;
    reply.code(404).type('text/plain; charset=utf-8').send('Not found');
  });

  app.setErrorHandler(async (_error, _request, reply) => {
    setSecurityHeaders(reply);
    if (!reply.sent) {
      reply.code(503).type('text/plain; charset=utf-8').send('Collector unavailable');
    }
  });

  app.addHook('preClose', async () => {
    sseHub.closeAll();
  });

  app.addHook('onClose', async () => {
    sseHub.closeAll();
  });

  app.get('/api/snapshot', async (_request, reply) => {
    try {
      const data = await snapshot();
      return reply.code(200).type('application/json; charset=utf-8').send(data);
    } catch {
      return reply.code(503).type('text/plain; charset=utf-8').send('Collector unavailable');
    }
  });

  app.get('/api/history', async (_request, reply) => {
    if (demoMode) {
      return reply.code(200).type('application/json; charset=utf-8').send(emptyHistory('demo'));
    }
    if (!history) {
      return reply.code(200).type('application/json; charset=utf-8').send(emptyHistory('local'));
    }
    let report: HistoryReport;
    try {
      report = await history.report();
    } catch {
      report = { ...emptyHistory('local'), error: 'history-unavailable' };
    }
    return reply.code(200).type('application/json; charset=utf-8').send(report);
  });

  app.get('/api/events', async (request, reply) => {
    reply.hijack();
    await sseHub.attach(request.raw, reply.raw, { ...SECURITY_HEADERS });
  });

  for (const [routePath, entry] of assets.entries()) {
    app.get(routePath, async (_request, reply) => {
      const content = await readSafeAsset(entry);
      if (!content) {
        return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
      }
      return reply.code(200).type(entry.contentType).send(content);
    });
  }

  return app;
}

export interface CompatServer {
  app: FastifyInstance;
  listen(port: number, hostOrCb?: string | (() => void), cb?: () => void): CompatServer;
  address(): AddressInfo | string | null;
  close(cb?: (err?: Error) => void): void;
}

/**
 * Compatibility wrapper preserving the v0.1/v0.2 `makeServer(options)` lifecycle API
 * (`listen`, `address`, `close`) backed by Fastify `createApp(options)`.
 */
export function makeServer(options: ServerOptions = {}): CompatServer {
  const app = createApp(options);
  const compat: CompatServer = {
    app,
    listen(port: number, hostOrCb?: string | (() => void), cb?: () => void) {
      const host = typeof hostOrCb === 'string' ? hostOrCb : '127.0.0.1';
      const done = typeof hostOrCb === 'function' ? hostOrCb : cb;
      if (host !== '127.0.0.1' && host !== 'localhost') {
        throw Error('Loopback host required');
      }
      app.listen({ port, host }).then(
        () => done?.(),
        (err) => {
          throw err;
        },
      );
      return compat;
    },
    address() {
      return app.server.address();
    },
    close(cb?: (err?: Error) => void) {
      app.close().then(
        () => cb?.(),
        (err) => cb?.(err as Error),
      );
    },
  };
  return compat;
}
