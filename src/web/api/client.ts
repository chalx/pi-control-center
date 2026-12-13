import { useCallback, useEffect, useRef, useState } from 'react';
import type { HistoryReport, Snapshot } from '../../shared/types.js';

export type TransportState = 'connected' | 'reconnecting' | 'polling' | 'offline';

export interface ControlCenterData {
  snapshot: Snapshot | null;
  history: HistoryReport | null;
  loading: boolean;
  initialError: string | null;
  transportState: TransportState;
  connectionNotice: string | null;
  lastSnapshotAt: string | null;
  retryNow: () => void;
}

const POLL_INTERVAL_MS = 2500;
const BASE_RECONNECT_MS = 3000;
const MAX_RECONNECT_MS = 12000;

export async function fetchSnapshot(signal?: AbortSignal): Promise<Snapshot> {
  const res = await fetch('/api/snapshot', {
    method: 'GET',
    cache: 'no-store',
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as Snapshot;
}

export async function fetchHistory(signal?: AbortSignal): Promise<HistoryReport> {
  const res = await fetch('/api/history', {
    method: 'GET',
    cache: 'no-store',
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as HistoryReport;
}

export function useControlCenterData(): ControlCenterData {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [history, setHistory] = useState<HistoryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [transportState, setTransportState] = useState<TransportState>('reconnecting');
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);
  const [lastSnapshotAt, setLastSnapshotAt] = useState<string | null>(null);

  const hasSnapshotRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const mountedRef = useRef(true);
  const historyInFlightRef = useRef(false);
  const collectorErrorRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeEventSource = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    if (historyInFlightRef.current || !mountedRef.current) return;
    historyInFlightRef.current = true;
    try {
      const report = await fetchHistory();
      if (mountedRef.current) setHistory(report);
    } catch {
      // History failure stays non-fatal while snapshot transport continues.
    } finally {
      historyInFlightRef.current = false;
    }
  }, []);

  const applySnapshot = useCallback(
    (next: Snapshot, source: 'sse' | 'poll') => {
      if (!mountedRef.current) return;
      hasSnapshotRef.current = true;
      collectorErrorRef.current = false;
      setSnapshot(next);
      setLastSnapshotAt(next.collectedAt);
      setLoading(false);
      setInitialError(null);
      if (source === 'sse') {
        reconnectAttemptsRef.current = 0;
        setTransportState('connected');
        setConnectionNotice(null);
      } else {
        setTransportState('polling');
        setConnectionNotice(
          'Live SSE stream disconnected — polling /api/snapshot every 2.5s while attempting to reconnect.',
        );
      }
      if (next.mode === 'local') {
        void refreshHistory();
      }
    },
    [refreshHistory],
  );

  const pollOnce = useCallback(async () => {
    try {
      const data = await fetchSnapshot();
      applySnapshot(data, 'poll');
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : 'Collector unreachable';
      if (!hasSnapshotRef.current) {
        setLoading(false);
        setInitialError(msg);
      }
      setTransportState('offline');
      setConnectionNotice(
        `Local collector unreachable at 127.0.0.1 (${msg}). Displaying last cached snapshot if available.`,
      );
    }
  }, [applySnapshot]);

  const startPollingFallback = useCallback(() => {
    if (pollTimerRef.current !== null) return;
    pollTimerRef.current = window.setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);
  }, [pollOnce]);

  const connectSse = useCallback(() => {
    if (!mountedRef.current) return;
    closeEventSource();
    if (typeof EventSource === 'undefined') {
      setTransportState('polling');
      startPollingFallback();
      return;
    }

    const es = new EventSource('/api/events');
    esRef.current = es;

    es.addEventListener('snapshot', (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as Snapshot;
        if (pollTimerRef.current !== null) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        applySnapshot(parsed, 'sse');
      } catch {
        // Ignore malformed frame.
      }
    });

    es.addEventListener('heartbeat', () => {
      if (!mountedRef.current) return;
      // A heartbeat only proves the stream is open, not that the collector is healthy: keep the
      // polling fallback and its notice while the collector is still reporting errors.
      if (collectorErrorRef.current) return;
      reconnectAttemptsRef.current = 0;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      setTransportState('connected');
      setConnectionNotice(null);
    });

    es.addEventListener('error', (ev: Event) => {
      if (!mountedRef.current) return;
      const isCustomServerError = 'data' in ev && typeof (ev as MessageEvent).data === 'string';
      if (isCustomServerError) {
        collectorErrorRef.current = true;
        setTransportState('reconnecting');
        setConnectionNotice('Collector temporarily unavailable on SSE stream — falling back to polling.');
        startPollingFallback();
        return;
      }
      // Transport disconnect on EventSource: close and run bounded backoff + polling fallback.
      closeEventSource();
      setTransportState((prev) => (prev === 'offline' ? 'offline' : 'reconnecting'));
      setConnectionNotice(
        'Live SSE stream disconnected — polling /api/snapshot every 2.5s while attempting to reconnect.',
      );
      startPollingFallback();
      void pollOnce();

      if (reconnectTimerRef.current === null) {
        const attempt = reconnectAttemptsRef.current;
        reconnectAttemptsRef.current = Math.min(attempt + 1, 4);
        const delay = Math.min(BASE_RECONNECT_MS * 2 ** attempt, MAX_RECONNECT_MS);
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = null;
          connectSse();
        }, delay);
      }
    });
  }, [applySnapshot, closeEventSource, pollOnce, startPollingFallback]);

  const initialLoad = useCallback(async () => {
    try {
      const [snap, hist] = await Promise.all([
        fetchSnapshot(),
        fetchHistory().catch(() => null),
      ]);
      if (!mountedRef.current) return;
      hasSnapshotRef.current = true;
      setSnapshot(snap);
      if (hist) setHistory(hist);
      setLastSnapshotAt(snap.collectedAt);
      setLoading(false);
      setInitialError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : 'Collector unreachable';
      setLoading(false);
      if (!hasSnapshotRef.current) {
        setInitialError(msg);
      }
      setTransportState('offline');
      setConnectionNotice(`Local collector unreachable at 127.0.0.1 (${msg}).`);
    }
  }, []);

  const retryNow = useCallback(() => {
    clearTimers();
    closeEventSource();
    reconnectAttemptsRef.current = 0;
    if (!hasSnapshotRef.current) {
      setLoading(true);
      setInitialError(null);
    }
    setTransportState('reconnecting');
    void initialLoad().then(() => {
      if (mountedRef.current) connectSse();
    });
  }, [clearTimers, closeEventSource, connectSse, initialLoad]);

  useEffect(() => {
    mountedRef.current = true;
    void initialLoad().then(() => {
      if (mountedRef.current) connectSse();
    });
    return () => {
      mountedRef.current = false;
      clearTimers();
      closeEventSource();
    };
  }, [clearTimers, closeEventSource, connectSse, initialLoad]);

  return {
    snapshot,
    history,
    loading,
    initialError,
    transportState,
    connectionNotice,
    lastSnapshotAt,
    retryNow,
  };
}
