import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../dist/server/server.js';
import { demo } from '../dist/server/demo.js';

function openSse(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events', headers });
    req.on('error', reject);
    req.on('response', (res) => {
      const events = [];
      let buffer = '';
      const waiters = [];

      const flushWaiters = () => {
        for (let i = waiters.length - 1; i >= 0; i--) {
          const w = waiters[i];
          if (w.predicate(events)) {
            waiters.splice(i, 1);
            w.resolve(events);
          }
        }
      };

      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!block.trim()) continue;
          const item = { event: 'message', id: null, data: '', raw: block };
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) item.event = line.slice(6).trim();
            else if (line.startsWith('id:')) item.id = line.slice(3).trim();
            else if (line.startsWith('data:')) item.data += line.slice(5).trim();
          }
          events.push(item);
        }
        flushWaiters();
      });

      const waitFor = (predicate, timeoutMs = 4000) =>
        new Promise((resW, rejW) => {
          if (predicate(events)) return resW(events);
          const timer = setTimeout(() => rejW(new Error('Timed out waiting for SSE event')), timeoutMs);
          waiters.push({
            predicate,
            resolve: (ev) => {
              clearTimeout(timer);
              resW(ev);
            },
          });
        });

      const close = () => {
        req.destroy();
        res.destroy();
      };

      resolve({ status: res.statusCode, headers: res.headers, events, waitFor, close });
    });
    req.end();
  });
}

test('SSE streams initial snapshot, pushes only on changes, emits heartbeats and closes cleanly', async () => {
  let version = 1;
  let calls = 0;
  const base = demo(1760000000000);
  const app = createApp({
    demoMode: false,
    cacheTtlMs: 0,
    ssePollMs: 40,
    sseHeartbeatMs: 90,
    collector: async () => {
      calls++;
      const snap = structuredClone(base);
      snap.mode = 'local';
      snap.quota = null;
      snap.collectedAt = new Date(1760000000000 + calls * 1000).toISOString();
      if (version === 2) {
        snap.runs[2].state = 'completed';
        snap.runs[2].endedAt = snap.collectedAt;
      }
      return snap;
    },
  });

  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const client = await openSse(port);
    assert.equal(client.status, 200);
    assert.match(client.headers['content-type'], /text\/event-stream/);
    assert.match(client.headers['cache-control'], /no-store/);
    assert.equal(client.headers['x-content-type-options'], 'nosniff');
    assert.equal(client.headers['access-control-allow-origin'], undefined);

    await client.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));
    const first = JSON.parse(client.events.find((e) => e.event === 'snapshot').data);
    assert.equal(first.mode, 'local');
    assert.equal(first.contractVersion, 2);

    // Wait for a heartbeat; snapshot count should remain 1 because nothing changed.
    await client.waitFor((ev) => ev.some((e) => e.event === 'heartbeat'));
    assert.equal(
      client.events.filter((e) => e.event === 'snapshot').length,
      1,
      'unchanged snapshot does not emit redundant frames',
    );

    // Trigger a state change -> second snapshot frame arrives.
    version = 2;
    await client.waitFor((ev) => ev.filter((e) => e.event === 'snapshot').length >= 2);
    const second = JSON.parse(
      client.events.filter((e) => e.event === 'snapshot')[1].data,
    );
    assert.equal(second.runs[2].state, 'completed');

    client.close();
  } finally {
    await app.close();
  }
});

test('demo mode pushes a snapshot once and then only heartbeats (change-only stream)', async () => {
  // Demo timestamps are pinned per server instance, so a quiet poll never re-pushes a frame.
  const app = createApp({ demoMode: true, ssePollMs: 30, sseHeartbeatMs: 60 });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const client = await openSse(port);
    await client.waitFor(
      (ev) => ev.filter((e) => e.event === 'heartbeat').length >= 4,
      4000,
    );
    const frames = client.events.filter((e) => e.event === 'snapshot');
    assert.equal(frames.length, 1, 'an unchanged demo snapshot is pushed exactly once');
    const snap = JSON.parse(frames[0].data);
    assert.equal(snap.mode, 'demo');
    assert.equal('history' in snap, false);
    client.close();
  } finally {
    await app.close();
  }
});

test('a snapshot that changed before a second client attached also reaches the first client', async () => {
  let version = 1;
  let calls = 0;
  const base = demo(1760000000000);
  base.mode = 'local';
  base.quota = null;
  const app = createApp({
    demoMode: false,
    cacheTtlMs: 0,
    // A long poll interval keeps the hub quiet so the change is only observed on attach.
    ssePollMs: 60000,
    sseHeartbeatMs: 60000,
    collector: async () => {
      calls++;
      const snap = structuredClone(base);
      snap.collectedAt = new Date(1760000000000 + calls * 1000).toISOString();
      if (version === 2) snap.runs[2].state = 'completed';
      else if (version === 3) snap.runs[2].state = 'failed';
      return snap;
    },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const first = await openSse(port);
    await first.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));

    version = 2;
    const second = await openSse(port);
    await second.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));
    await first.waitFor((ev) => ev.filter((e) => e.event === 'snapshot').length >= 2);

    const firstSnapshots = first.events.filter((e) => e.event === 'snapshot');
    const secondSnapshots = second.events.filter((e) => e.event === 'snapshot');
    assert.equal(firstSnapshots.length, 2, 'the first client receives the changed snapshot');
    assert.equal(secondSnapshots.length, 1, 'the newly attached client receives exactly one snapshot');
    assert.equal(JSON.parse(firstSnapshots[1].data).runs[2].state, 'completed');
    assert.equal(JSON.parse(secondSnapshots[0].data).runs[2].state, 'completed');

    // A single client reconnecting after a subsequent state change also receives exactly one frame.
    first.close();
    second.close();
    version = 3;
    const third = await openSse(port);
    await third.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));
    await new Promise((r) => setTimeout(r, 40));
    const thirdSnapshots = third.events.filter((e) => e.event === 'snapshot');
    assert.equal(thirdSnapshots.length, 1, 'reconnecting client receives a single snapshot frame');
    assert.equal(JSON.parse(thirdSnapshots[0].data).runs[2].state, 'failed');
    third.close();
  } finally {
    await app.close();
  }
});

test('SSE enforces client cap (503) and demo mode never touches history', async () => {
  let historyCalls = 0;
  const spyHistory = new Proxy(
    {},
    {
      get: () => () => {
        historyCalls++;
        return {};
      },
    },
  );
  const app = createApp({
    demoMode: true,
    history: spyHistory,
    maxSseClients: 1,
    ssePollMs: 500,
    sseHeartbeatMs: 500,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const first = await openSse(port);
    assert.equal(first.status, 200);
    await first.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));
    const snap = JSON.parse(first.events.find((e) => e.event === 'snapshot').data);
    assert.equal(snap.mode, 'demo');
    assert.equal('history' in snap, false);

    const overflow = await openSse(port);
    assert.equal(overflow.status, 503);
    overflow.close();
    first.close();
    assert.equal(historyCalls, 0);
  } finally {
    await app.close();
  }
});

test('SSE closes open streams cleanly when server shuts down', async () => {
  const app = createApp({ demoMode: true, ssePollMs: 1000, sseHeartbeatMs: 1000 });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  const client = await openSse(port);
  await client.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));
  await app.close();
  client.close();
  assert.ok(true, 'app.close() resolves promptly with active SSE client');
});
