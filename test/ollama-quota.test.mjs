import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOllamaQuotaAdapter,
  OLLAMA_BALANCE_URL,
  parseRetryAfterSeconds,
  validateBalanceBody,
} from '../dist/server/ollama-quota.js';

const KEY = 'FAKE-UNIT-KEY-pcc-005';
const T0 = Date.parse('2026-12-15T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const body = (s, w) => ({
  included: {
    session: { remaining_percent: s, resets_at: '2026-12-15T18:00:00.000Z' },
    weekly: { remaining_percent: w, resets_at: '2026-12-21T00:00:00.000Z' },
  },
  purchased: { balance_usd: 2.5 },
});
const jsonResponse = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {
    get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null),
  },
  json: async () => data,
});
const htmlResponse = () => ({
  ok: true,
  status: 200,
  headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
  json: async () => {
    throw new Error('<html>');
  },
});
const badJsonResponse = () => ({
  ok: true,
  status: 200,
  headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json' : null) },
  json: async () => {
    throw new Error('not json');
  },
});
const noContentType = (data) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => data,
});
const errorResponse = (status, retryAfter = null) => ({
  ok: false,
  status,
  headers: { get: (n) => (n.toLowerCase() === 'retry-after' ? retryAfter : null) },
  json: async () => ({ error: KEY }),
});
// AbortSignal.timeout() is driven by an unref'ed timer. A mock that settles only on the abort event lets
// the event loop drain on Node 22, where node:test then cancels this test and every test after it
// (observed as 9 cancelled tests; Node 24's runner keeps the process alive). Hold a ref'ed timer until
// the abort arrives so the suite behaves the same on both Node lines. PCC-006.
const neverResolves = (_url, init) =>
  new Promise((_, reject) => {
    const keepAlive = setTimeout(() => {}, 10_000);
    init.signal.addEventListener('abort', () => {
      clearTimeout(keepAlive);
      reject(new Error(`aborted ${KEY}`));
    });
  });

function harness(responses, { ttlMs = 60_000, timeoutMs = 8_000, key = KEY } = {}) {
  let clock = T0;
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return typeof next === 'function' ? next(url, init) : next;
  };
  return {
    adapter: createOllamaQuotaAdapter({ key, request, now: () => clock, ttlMs, timeoutMs }),
    calls,
    advance: (ms) => {
      clock += ms;
    },
  };
}

test('missing key: unavailable/key-not-set, no numbers, and no network call', async () => {
  for (const key of ['', null, '   ']) {
    const h = harness([], { key });
    const info = await h.adapter.read();
    assert.equal(info.status, 'unavailable');
    assert.equal(info.reason, 'key-not-set');
    assert.equal(info.checkedAt, null);
    assert.equal(info.sessionUsedPercent, null);
    assert.equal(info.weeklyUsedPercent, null);
    assert.equal(info.sessionResetsAt, null);
    assert.equal(info.weeklyResetsAt, null);
    assert.equal(info.purchasedCreditUsd, null);
    assert.equal(h.calls.length, 0);
  }
});

test('ok: used = 100 - remaining, resets, credit, checkedAt from now; exact authenticated read-only request', async () => {
  const h = harness([jsonResponse(body(86.4, 72.75))]);
  const info = await h.adapter.read();
  assert.equal(info.status, 'ok');
  assert.equal(info.reason, 'ok');
  assert.equal(info.sessionUsedPercent, 13.6);
  assert.equal(info.weeklyUsedPercent, 27.25);
  assert.equal(info.checkedAt, iso(T0));
  assert.equal(info.sessionResetsAt, '2026-12-15T18:00:00.000Z');
  assert.equal(info.weeklyResetsAt, '2026-12-21T00:00:00.000Z');
  assert.equal(info.purchasedCreditUsd, 2.5);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, OLLAMA_BALANCE_URL);
  assert.equal(h.calls[0].init.method, 'GET');
  assert.deepEqual(h.calls[0].init.headers, {
    Authorization: `Bearer ${KEY}`,
    Accept: 'application/json',
  });
  assert.equal(h.calls[0].init.redirect, 'error');
  assert.ok(h.calls[0].init.signal instanceof AbortSignal);
});

test('thresholds: remaining 0 and 100 are valid used 100 and 0', async () => {
  let h = harness([jsonResponse(body(0, 100))]);
  let info = await h.adapter.read();
  assert.equal(info.status, 'ok');
  assert.equal(info.sessionUsedPercent, 100);
  assert.equal(info.weeklyUsedPercent, 0);

  h = harness([jsonResponse(body(100, 0))]);
  info = await h.adapter.read();
  assert.equal(info.status, 'ok');
  assert.equal(info.sessionUsedPercent, 0);
  assert.equal(info.weeklyUsedPercent, 100);
});

test('HTTP errors 400/401/403/500/503: unavailable/balance-http-error with httpStatus, never numbers', async () => {
  for (const status of [400, 401, 403, 500, 503]) {
    const h = harness([errorResponse(status)]);
    const info = await h.adapter.read();
    assert.equal(info.status, 'unavailable', String(status));
    assert.equal(info.reason, 'balance-http-error', String(status));
    assert.equal(info.httpStatus, status, String(status));
    assert.equal(info.sessionUsedPercent, null);
    assert.equal(info.weeklyUsedPercent, null);
    assert.equal(info.purchasedCreditUsd, null);
  }
});

test('429 with Retry-After seconds is honored: no request before retryAt, request after', async () => {
  const h = harness([errorResponse(429, '120')]);
  let info = await h.adapter.read();
  assert.equal(info.status, 'rate-limited');
  assert.equal(info.reason, 'rate-limited');
  assert.equal(info.httpStatus, 429);
  assert.equal(info.retryAt, iso(T0 + 120000));
  assert.equal(h.calls.length, 1);

  h.advance(60_000);
  info = await h.adapter.read();
  assert.equal(info.status, 'rate-limited');
  assert.equal(h.calls.length, 1);

  h.advance(61_000);
  info = await h.adapter.read();
  assert.equal(h.calls.length, 2);
});

test('429 without Retry-After or with an HTTP-date backs off by the conservative floor', async () => {
  for (const retryAfter of [null, 'Wed, 21 Oct 2026 07:28:00 GMT']) {
    const h = harness([errorResponse(429, retryAfter)]);
    const info = await h.adapter.read();
    assert.equal(info.status, 'rate-limited');
    assert.equal(info.httpStatus, 429);
    assert.equal(info.retryAt, iso(T0 + 60_000), String(retryAfter));
  }
});

test('429 with Retry-After shorter than the TTL never advertises a retry before the TTL expires', async () => {
  // The adapter only re-requests once the TTL has also expired, so retryAt must not promise an earlier retry.
  const h = harness([errorResponse(429, '30')]);
  const info = await h.adapter.read();
  assert.equal(info.status, 'rate-limited');
  assert.equal(info.retryAt, iso(T0 + 60_000), 'retryAt aligned to the 60 s TTL, not the 30 s header');
  // With a TTL shorter than the header the header wins.
  const short = harness([errorResponse(429, '30')], { ttlMs: 10_000 });
  const shortInfo = await short.adapter.read();
  assert.equal(shortInfo.retryAt, iso(T0 + 30_000));
});

test('timeout or network failure: unavailable/balance-request-failed, no retry inside the request', async () => {
  const h = harness([neverResolves], { timeoutMs: 20 });
  const start = Date.now();
  const info = await h.adapter.read();
  assert.ok(Date.now() - start < 500, 'aborts promptly');
  assert.equal(info.status, 'unavailable');
  assert.equal(info.reason, 'balance-request-failed');
  assert.equal(info.sessionUsedPercent, null);
  assert.equal(h.calls.length, 1);

  const h2 = harness([async () => { throw new Error(KEY); }]);
  const info2 = await h2.adapter.read();
  assert.equal(info2.status, 'unavailable');
  assert.equal(info2.reason, 'balance-request-failed');
  assert.equal(h2.calls.length, 1);
});

test('invalid JSON, non-JSON content type and missing content type fail closed', async () => {
  let h = harness([badJsonResponse()]);
  assert.equal((await h.adapter.read()).reason, 'invalid-json');

  h = harness([htmlResponse()]);
  assert.equal((await h.adapter.read()).reason, 'invalid-content-type');

  h = harness([noContentType(body(80, 80))]);
  assert.equal((await h.adapter.read()).reason, 'invalid-content-type');
});

test('non-Legacy or invalid balance bodies fail closed (validateBalanceBody table)', () => {
  const invalid = [
    null,
    [],
    {},
    { included: {} },
    { included: { session: { remaining_percent: 50 } } },
    { purchased: { balance_usd: 1 } },
    body(-1, 100),
    body(100, 101),
    body('100', 100),
    body(NaN, 100),
    body(Infinity, 100),
  ];
  for (const input of invalid) {
    const r = validateBalanceBody(input);
    assert.equal(r.ok, false, JSON.stringify(input));
  }

  const noPurchased = validateBalanceBody({
    included: {
      session: { remaining_percent: 100, resets_at: '2026-12-15T18:00:00.000Z' },
      weekly: { remaining_percent: 100, resets_at: '2026-12-21T00:00:00.000Z' },
    },
  });
  assert.equal(noPurchased.ok, true);
  assert.equal(noPurchased.value.purchasedCreditUsd, null);

  const badReset = validateBalanceBody({
    included: {
      session: { remaining_percent: 100, resets_at: 'nope' },
      weekly: { remaining_percent: 100, resets_at: 'nope' },
    },
    purchased: { balance_usd: 1 },
  });
  assert.equal(badReset.ok, true);
  assert.equal(badReset.value.sessionResetsAt, null);
  assert.equal(badReset.value.weeklyResetsAt, null);

  const negativeCredit = validateBalanceBody({
    included: {
      session: { remaining_percent: 100 },
      weekly: { remaining_percent: 100 },
    },
    purchased: { balance_usd: -1 },
  });
  assert.equal(negativeCredit.ok, true);
  assert.equal(negativeCredit.value.purchasedCreditUsd, null);
});

test('cache TTL: at most one request per TTL; a failed attempt is also cached for the TTL', async () => {
  const ok = harness([jsonResponse(body(80, 80))]);
  await ok.adapter.read();
  await ok.adapter.read();
  assert.equal(ok.calls.length, 1);
  ok.advance(60_000);
  await ok.adapter.read();
  assert.equal(ok.calls.length, 2);

  const fail = harness([errorResponse(503)]);
  await fail.adapter.read();
  await fail.adapter.read();
  assert.equal(fail.calls.length, 1);
  fail.advance(60_000);
  await fail.adapter.read();
  assert.equal(fail.calls.length, 2);
});

test('single-flight: concurrent reads share one request', async () => {
  const slow = async () => {
    await new Promise((r) => setTimeout(r, 20));
    return jsonResponse(body(80, 80));
  };
  const h = harness([slow]);
  const results = await Promise.all([h.adapter.read(), h.adapter.read(), h.adapter.read(), h.adapter.read(), h.adapter.read()]);
  assert.equal(h.calls.length, 1);
  for (const info of results) assert.equal(info.status, 'ok');
});

test('stale-on-error: last good reading is kept with its original checkedAt and the failure reason; recovery returns to ok', async () => {
  const h = harness([jsonResponse(body(80, 80)), errorResponse(503), jsonResponse(body(70, 70))], {
    ttlMs: 0,
  });
  let info = await h.adapter.read();
  assert.equal(info.status, 'ok');
  assert.equal(info.sessionUsedPercent, 20);
  assert.equal(info.weeklyUsedPercent, 20);

  info = await h.adapter.read();
  assert.equal(info.status, 'stale');
  assert.equal(info.reason, 'balance-http-error');
  assert.equal(info.httpStatus, 503);
  assert.equal(info.sessionUsedPercent, 20);
  assert.equal(info.weeklyUsedPercent, 20);
  assert.equal(info.checkedAt, iso(T0));

  info = await h.adapter.read();
  assert.equal(info.status, 'ok');
  assert.equal(info.sessionUsedPercent, 30);
  assert.equal(info.weeklyUsedPercent, 30);
});

test('rate-limited with a previous good reading keeps the numbers and exposes retryAt', async () => {
  const h = harness([jsonResponse(body(80, 80)), errorResponse(429, '60')], { ttlMs: 0 });
  let info = await h.adapter.read();
  assert.equal(info.status, 'ok');
  assert.equal(info.sessionUsedPercent, 20);

  info = await h.adapter.read();
  assert.equal(info.status, 'rate-limited');
  assert.equal(info.reason, 'rate-limited');
  assert.equal(info.httpStatus, 429);
  assert.equal(info.retryAt, iso(T0 + 60_000));
  assert.equal(info.sessionUsedPercent, 20);
  assert.equal(info.weeklyUsedPercent, 20);
  assert.equal(info.checkedAt, iso(T0));
});

test('no key material ever appears in the result, even when the endpoint or error echoes it', async () => {
  const throwsKey = async () => {
    throw new Error(KEY);
  };
  let h = harness([throwsKey]);
  let info = await h.adapter.read();
  assert.ok(!JSON.stringify(info).includes(KEY));

  h = harness([jsonResponse({ ...body(80, 80), purchased: { balance_usd: KEY } })]);
  info = await h.adapter.read();
  assert.equal(info.purchasedCreditUsd, null);
  assert.ok(!JSON.stringify(info).includes(KEY));

  const echoHeader = () => ({
    ok: true,
    status: 200,
    headers: {
      get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json' : KEY),
    },
    json: async () => body(80, 80),
  });
  h = harness([echoHeader]);
  info = await h.adapter.read();
  assert.ok(!JSON.stringify(info).includes(KEY));
});

test('parseRetryAfterSeconds accepts integer seconds only', () => {
  assert.equal(parseRetryAfterSeconds('120'), 120);
  assert.equal(parseRetryAfterSeconds('0'), 0);
  assert.equal(parseRetryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT'), null);
  assert.equal(parseRetryAfterSeconds('1.5'), null);
  assert.equal(parseRetryAfterSeconds(null), null);
});
