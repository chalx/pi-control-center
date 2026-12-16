import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../dist/server/server.js';

// Loopback-only, read-only HTTP boundary of the local Fastify server. node:http is used so that
// Host and Sec-Fetch-* headers can be set exactly as a browser or a DNS-rebinding page would send them.
const request = (port, { method = 'GET', path = '/', headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });

async function withServer(options, run) {
  const server = makeServer(options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port, address } = server.address();
  try {
    return await run({ server, port, address });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('listener binds to loopback only and serves the Vite shell with hardening headers', async () => {
  await withServer({ demoMode: true }, async ({ address, port }) => {
    assert.equal(address, '127.0.0.1');
    const home = await request(port, { path: '/' });
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/);
    assert.equal(home.headers['x-content-type-options'], 'nosniff');
    assert.equal(home.headers['referrer-policy'], 'no-referrer');
    assert.equal(home.headers['cache-control'], 'no-store');
    assert.match(home.headers['content-security-policy'], /default-src 'none'/);
    assert.match(home.headers['content-security-policy'], /script-src 'self'/);
    assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(home.headers['access-control-allow-origin'], undefined);

    const discoveredAssets = [...home.body.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.ok(discoveredAssets.length >= 1, 'built index.html references Vite assets');
    for (const asset of [...discoveredAssets, '/api/snapshot', '/api/history']) {
      const res = await request(port, { path: asset });
      assert.equal(res.status, 200, asset);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', asset);
    }
  });
});

test('Host, Sec-Fetch-Site and Origin guards reject foreign pages', async () => {
  await withServer({ demoMode: true }, async ({ port }) => {
    const host = `127.0.0.1:${port}`;
    assert.equal((await request(port, { headers: { Host: host } })).status, 200);
    assert.equal((await request(port, { headers: { Host: `localhost:${port}` } })).status, 200);
    assert.equal((await request(port, { headers: { Host: `evil.example:${port}` } })).status, 403);
    assert.equal((await request(port, { headers: { Host: `127.0.0.1:${port + 1}` } })).status, 403);
    assert.equal((await request(port, { headers: { Host: '127.0.0.1' } })).status, 403);
    assert.equal((await request(port, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await request(port, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
    assert.equal((await request(port, { headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await request(port, { headers: { Origin: 'null' } })).status, 403);
    assert.equal(
      (await request(port, { headers: { Origin: `http://127.0.0.1:${port + 7}` } })).status,
      403,
    );
    assert.equal((await request(port, { headers: { Origin: `http://${host}` } })).status, 200);
    assert.equal(
      (await request(port, { path: '/api/snapshot', headers: { 'Sec-Fetch-Site': 'cross-site' } }))
        .status,
      403,
    );
    assert.equal(
      (await request(port, { path: '/api/events', headers: { Origin: 'https://evil.example' } }))
        .status,
      403,
    );
  });
});

test('only GET is served and only known paths exist', async () => {
  await withServer({ demoMode: true }, async ({ port }) => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      assert.equal((await request(port, { method, path: '/api/snapshot' })).status, 405, method);
      assert.equal((await request(port, { method, path: '/api/events' })).status, 405, method);
    }
    for (const path of [
      '/../../etc/passwd',
      '/..%2f..%2fetc/passwd',
      '/%2e%2e/%2e%2e/etc/passwd',
      '/api/snapshot/../../etc/passwd',
      '/assets/../index.html',
      '/package.json',
      '/.git/config',
      '/src/server.mjs',
      '/src/server/server.ts',
      '/README.md',
      '/api/snapshot?x=1',
      '/api/events?x=1',
      '//api/snapshot',
      '/nope',
    ]) {
      const r = await request(port, { path });
      assert.equal(r.status, 404, path);
      assert.ok(!/root:/.test(r.body), `${path} leaks no file content`);
    }
    const preflight = await request(port, { method: 'OPTIONS', path: '/api/snapshot' });
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
    assert.equal(preflight.headers.allow, undefined);
  });
});

test('an empty live root yields an honest empty snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcc-empty-'));
  try {
    await withServer({ roots: [root] }, async ({ port }) => {
      const response = await request(port, { path: '/api/snapshot' });
      assert.equal(response.status, 200);
      const snapshot = JSON.parse(response.body);
      assert.equal(snapshot.mode, 'local');
      assert.equal(snapshot.contractVersion, 2);
      assert.deepEqual(snapshot.runs, []);
      assert.equal(snapshot.quota.status, 'unavailable');
      assert.equal(snapshot.quota.reason, 'key-not-set');
      assert.deepEqual(snapshot.diagnostics, {
        roots: 1,
        scanned: 0,
        unreadable: 0,
        statusless: 0,
        limited: false,
        discovery: 'configured',
        truncatedListings: 0,
      });
      assert.equal((await request(port, { path: '/' })).status, 200);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PCC-005: the Ollama key is used only in the Authorization header and never reaches any response; no key means no request; demo never requests', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pcc-quota-'));
  const KEY = 'FAKE-UNIT-KEY-pcc-005';
  const good = () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({
      included: { session: { remaining_percent: 80 }, weekly: { remaining_percent: 80 } },
    }),
  });
  try {
    // With a key + injected request: exactly one authenticated call, key only in the header.
    const calls = [];
    const req = async (url, init) => {
      calls.push({ url, init });
      return good();
    };
    await withServer({ roots: [root], ollamaApiKey: KEY, quotaRequest: req }, async ({ port }) => {
      const snap = JSON.parse((await request(port, { path: '/api/snapshot' })).body);
      assert.equal(snap.quota.status, 'ok');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + KEY);
      const text = (await request(port, { path: '/api/snapshot' })).body;
      assert.ok(!text.includes(KEY), 'key never reaches a response body');
    });

    // No key: no request, honest unavailable snapshot.
    const noKeyCalls = [];
    await withServer(
      {
        roots: [root],
        quotaRequest: async () => {
          noKeyCalls.push(1);
          return good();
        },
      },
      async ({ port }) => {
        const snap = JSON.parse((await request(port, { path: '/api/snapshot' })).body);
        assert.equal(snap.quota.status, 'unavailable');
        assert.equal(snap.quota.reason, 'key-not-set');
        assert.equal(noKeyCalls.length, 0);
      },
    );

    // Demo never constructs the adapter, so the request is never made.
    const demoCalls = [];
    await withServer(
      {
        demoMode: true,
        ollamaApiKey: KEY,
        quotaRequest: async () => {
          demoCalls.push(1);
          return good();
        },
      },
      async ({ port }) => {
        const snap = JSON.parse((await request(port, { path: '/api/snapshot' })).body);
        assert.equal(snap.quota.status, 'demo');
        assert.equal(demoCalls.length, 0);
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
