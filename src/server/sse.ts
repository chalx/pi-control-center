import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Snapshot, SnapshotMode } from '../shared/types.js';

const MAX_BACKPRESSURE_BYTES = 524288;

interface SseClient {
  res: ServerResponse;
  closed: boolean;
  cleanup: () => void;
}

export interface SseHubOptions {
  getSnapshot: () => Promise<Snapshot>;
  mode: SnapshotMode;
  pollMs?: number;
  heartbeatMs?: number;
  maxClients?: number;
  now?: () => number;
}

export interface SseHub {
  attach(
    req: IncomingMessage,
    res: ServerResponse,
    securityHeaders: Record<string, string>,
  ): Promise<void>;
  closeAll(): void;
  clientCount(): number;
}

/**
 * Computes a stable digest over meaningful snapshot state so quiet updates that only advance
 * `collectedAt` or zero-read counters do not spam redundant SSE frames.
 */
export function snapshotDigest(snapshot: Snapshot): string {
  const index = snapshot.index
    ? {
        limited: snapshot.index.limited,
        runsLive: snapshot.index.runsLive,
        runsDuplicated: snapshot.index.runsDuplicated,
        missing: snapshot.index.missing,
        missingCount: snapshot.index.missingCount,
        missionRecords: snapshot.index.missionRecords,
        sessionScan: snapshot.index.sessionScan,
        summaries: snapshot.index.summaries,
      }
    : null;
  return JSON.stringify({
    mode: snapshot.mode,
    contractVersion: snapshot.contractVersion,
    runs: snapshot.runs,
    sessions: snapshot.sessions,
    missions: snapshot.missions,
    goals: snapshot.goals,
    diagnostics: snapshot.diagnostics,
    index,
    history: snapshot.history ?? null,
    quota: snapshot.quota,
    taskProjects: snapshot.taskProjects ?? null,
    efficiency: snapshot.efficiency ?? null,
  });
}

export function createSseHub({
  getSnapshot,
  mode,
  pollMs = 2000,
  heartbeatMs = 15000,
  maxClients = 16,
  now = Date.now,
}: SseHubOptions): SseHub {
  const clients = new Set<SseClient>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let seq = 0;
  let lastDigest: string | null = null;
  let polling = false;
  let closedAll = false;

  function dropClient(client: SseClient): void {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    client.cleanup();
    try {
      if (!client.res.writableEnded) client.res.end();
    } catch {
      // Ignore socket close races.
    }
    if (clients.size === 0) stopTimers();
  }

  function writeFrame(client: SseClient, frame: string): void {
    if (client.closed || client.res.writableEnded || client.res.destroyed) {
      dropClient(client);
      return;
    }
    if (client.res.writableLength > MAX_BACKPRESSURE_BYTES) {
      dropClient(client);
      return;
    }
    try {
      client.res.write(frame);
    } catch {
      dropClient(client);
    }
  }

  function broadcast(frame: string): void {
    for (const client of [...clients]) writeFrame(client, frame);
  }

  function formatSnapshot(snapshot: Snapshot): string {
    seq++;
    return `event: snapshot\nid: ${seq}\ndata: ${JSON.stringify(snapshot)}\n\n`;
  }

  function formatHeartbeat(): string {
    return `event: heartbeat\ndata: ${JSON.stringify({ at: new Date(now()).toISOString(), mode })}\n\n`;
  }

  function formatError(): string {
    return `event: error\ndata: ${JSON.stringify({ error: 'collector-unavailable', at: new Date(now()).toISOString() })}\n\n`;
  }

  async function pollOnce(): Promise<void> {
    if (polling || clients.size === 0 || closedAll) return;
    polling = true;
    try {
      const snapshot = await getSnapshot();
      const digest = snapshotDigest(snapshot);
      if (digest !== lastDigest) {
        lastDigest = digest;
        broadcast(formatSnapshot(snapshot));
      }
    } catch {
      broadcast(formatError());
    } finally {
      polling = false;
    }
  }

  function startTimers(): void {
    if (closedAll) return;
    if (!pollTimer && pollMs > 0) {
      pollTimer = setInterval(() => {
        void pollOnce();
      }, pollMs);
      pollTimer.unref?.();
    }
    if (!heartbeatTimer && heartbeatMs > 0) {
      heartbeatTimer = setInterval(() => {
        if (clients.size > 0) broadcast(formatHeartbeat());
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
  }

  function stopTimers(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  async function attach(
    req: IncomingMessage,
    res: ServerResponse,
    securityHeaders: Record<string, string>,
  ): Promise<void> {
    if (closedAll || clients.size >= maxClients) {
      res.writeHead(503, {
        ...securityHeaders,
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Too many event stream clients');
      return;
    }

    res.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();

    const onClose = (): void => dropClient(client);
    const client: SseClient = {
      res,
      closed: false,
      cleanup: () => {
        req.off('close', onClose);
        res.off('close', onClose);
        res.off('error', onClose);
      },
    };
    clients.add(client);
    req.on('close', onClose);
    res.on('close', onClose);
    res.on('error', onClose);

    writeFrame(client, 'retry: 3000\n\n');
    try {
      const snapshot = await getSnapshot();
      const digest = snapshotDigest(snapshot);
      const frame = formatSnapshot(snapshot);
      // A snapshot that changed between the last poll and this attach must reach every
      // connected client exactly once (including the newly attached client).
      if (lastDigest !== null && digest !== lastDigest) {
        lastDigest = digest;
        broadcast(frame);
      } else {
        lastDigest = digest;
        writeFrame(client, frame);
      }
    } catch {
      writeFrame(client, formatError());
    }

    if (!client.closed) startTimers();
  }

  function closeAll(): void {
    closedAll = true;
    stopTimers();
    for (const client of [...clients]) dropClient(client);
  }

  return {
    attach,
    closeAll,
    clientCount: () => clients.size,
  };
}
