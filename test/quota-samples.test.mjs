import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUOTA_SAMPLE_LIMIT,
  createQuotaSampler,
  splitModelString,
} from '../dist/server/quota-samples.js';

const T0 = 1760000000000;
const iso = (ms) => new Date(ms).toISOString();

const quota = (over = {}) => ({
  status: 'ok',
  source: 'ollama-com',
  reason: 'ok',
  httpStatus: null,
  checkedAt: iso(T0),
  retryAt: null,
  sessionUsedPercent: 0,
  weeklyUsedPercent: 0,
  sessionResetsAt: null,
  weeklyResetsAt: null,
  purchasedCreditUsd: null,
  ...over,
});

const run = (over = {}) => ({
  id: 'r1',
  model: 'zai/glm-5.4',
  startedAt: iso(T0),
  endedAt: iso(T0 + 60000),
  updatedAt: iso(T0 + 60000),
  ...over,
});

test('first reading records a baseline and emits nothing', () => {
  const sampler = createQuotaSampler();
  const out = sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 5 }), runs: [run()] });
  assert.deepEqual(out, []);
});

test('no change between readings emits nothing', () => {
  const sampler = createQuotaSampler();
  sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 5 }), runs: [run()] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 5, checkedAt: iso(T0 + 60000) }),
    runs: [run({ endedAt: iso(T0 + 120000), updatedAt: iso(T0 + 120000) })],
  });
  assert.deepEqual(out, []);
});

test('single run: the full interval delta is attributed to its group', () => {
  const sampler = createQuotaSampler();
  sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 20 }), runs: [run()] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 25, weeklyUsedPercent: 25, checkedAt: iso(T0 + 30000) }),
    runs: [run({ endedAt: iso(T0 + 120000), updatedAt: iso(T0 + 120000) })],
  });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    runIds: ['r1'],
    provider: 'zai',
    model: 'glm-5.4',
    sessionPctDelta: 5,
    weeklyPctDelta: 5,
    resetDetected: false,
    intervalGroups: 1,
    fromCheckedAt: iso(T0),
    toCheckedAt: iso(T0 + 30000),
  });
});

test('overlapping runs of different groups: both get the delta, intervalGroups = 2', () => {
  const sampler = createQuotaSampler();
  const a = run({ id: 'a', model: 'zai/glm-5.4' });
  const b = run({ id: 'b', model: 'ollama/minimax-m3' });
  sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 20 }), runs: [a, b] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 25, weeklyUsedPercent: 25, checkedAt: iso(T0 + 30000) }),
    runs: [a, b],
  });
  assert.equal(out.length, 2);
  assert.deepEqual(
    out.map((s) => s.intervalGroups),
    [2, 2],
  );
  assert.deepEqual(
    out.map((s) => [s.provider, s.model, s.sessionPctDelta, s.weeklyPctDelta]).sort(),
    [
      ['ollama', 'minimax-m3', 5, 5],
      ['zai', 'glm-5.4', 5, 5],
    ],
  );
  for (const s of out) assert.equal(s.resetDetected, false);
});

test('runs of the same group in one interval produce one sample with all run ids', () => {
  const sampler = createQuotaSampler();
  const a = run({ id: 'a', model: 'zai/glm-5.4' });
  const b = run({ id: 'b', model: 'zai/glm-5.4' });
  sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 20 }), runs: [a, b] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 25, weeklyUsedPercent: 25, checkedAt: iso(T0 + 30000) }),
    runs: [a, b],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].provider, 'zai');
  assert.equal(out[0].model, 'glm-5.4');
  assert.deepEqual(out[0].runIds, ['a', 'b']);
  assert.equal(out[0].intervalGroups, 1);
});

test('reset detection: used% decreasing marks resetDetected with null deltas', () => {
  const sampler = createQuotaSampler();
  sampler.observe({ quota: quota({ sessionUsedPercent: 25, weeklyUsedPercent: 25 }), runs: [run()] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 3, weeklyUsedPercent: 3, checkedAt: iso(T0 + 30000) }),
    runs: [run({ endedAt: iso(T0 + 120000), updatedAt: iso(T0 + 120000) })],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].resetDetected, true);
  assert.equal(out[0].sessionPctDelta, null);
  assert.equal(out[0].weeklyPctDelta, null);
  assert.deepEqual(out[0].runIds, ['r1']);
});

test('runs that ended before the interval or started after it are not attributed; running runs count up to updatedAt', () => {
  const sampler = createQuotaSampler();
  sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 20 }), runs: [run()] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 25, weeklyUsedPercent: 25, checkedAt: iso(T0 + 30000) }),
    runs: [
      // Ended before T0 (no overlap; endMs = endedAt <= prevCheckedAt)
      run({ id: 'early', endedAt: iso(T0 - 1), updatedAt: iso(T0 - 1) }),
      // Starts after T0+30000 (no overlap; startMs > curCheckedAt)
      run({ id: 'late', startedAt: iso(T0 + 40000), endedAt: iso(T0 + 50000), updatedAt: iso(T0 + 50000) }),
      // Running: endedAt null, updatedAt inside interval (T0, T0+30000] → endMs = updatedAt = T0+20000
      run({ id: 'live', startedAt: iso(T0), endedAt: null, updatedAt: iso(T0 + 20000) }),
      // Started exactly at T0+30000: included (startMs == curCheckedAt per spec: startedAt ≤ curCheckedAt)
      run({ id: 'edge', startedAt: iso(T0 + 30000), endedAt: iso(T0 + 60000), updatedAt: iso(T0 + 60000) }),
      // Ended exactly at T0: excluded (endMs == prevCheckedAt is not >)
      run({ id: 'edge2', startedAt: iso(T0 - 5000), endedAt: iso(T0), updatedAt: iso(T0) }),
    ],
  });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].runIds.sort(), ['edge', 'live']);
});

test('same checkedAt (cache hit or stale reading) is ignored; unknown readings are ignored', () => {
  const sampler = createQuotaSampler();
  // First reading: baseline
  sampler.observe({ quota: quota({ sessionUsedPercent: 20, weeklyUsedPercent: 20 }), runs: [run()] });
  // Same checkedAt: ignored even if used% changed
  const sameAt = sampler.observe({
    quota: quota({ sessionUsedPercent: 80, weeklyUsedPercent: 80 }),
    runs: [run()],
  });
  assert.deepEqual(sameAt, []);
  // Clock backwards: ignored
  const back = sampler.observe({
    quota: quota({ sessionUsedPercent: 80, weeklyUsedPercent: 80, checkedAt: iso(T0 - 1) }),
    runs: [run()],
  });
  assert.deepEqual(back, []);
  // Unknown numbers (null): ignored
  const unknown = sampler.observe({
    quota: quota({ sessionUsedPercent: null, weeklyUsedPercent: null, checkedAt: iso(T0 + 60000) }),
    runs: [run()],
  });
  assert.deepEqual(unknown, []);
  // Null quota: ignored
  const nullQuota = sampler.observe({ quota: null, runs: [run()] });
  assert.deepEqual(nullQuota, []);
});

test('ring is bounded to maxSamples (oldest dropped)', () => {
  const sampler = createQuotaSampler({ maxSamples: 2 });
  // Three changed intervals → three samples emitted total, but only 2 retained
  sampler.observe({ quota: quota({ sessionUsedPercent: 10, weeklyUsedPercent: 10 }), runs: [run()] });
  const s1 = sampler.observe({
    quota: quota({ sessionUsedPercent: 11, weeklyUsedPercent: 11, checkedAt: iso(T0 + 1000) }),
    runs: [run({ endedAt: iso(T0 + 5000), updatedAt: iso(T0 + 5000) })],
  });
  const s2 = sampler.observe({
    quota: quota({ sessionUsedPercent: 12, weeklyUsedPercent: 12, checkedAt: iso(T0 + 2000) }),
    runs: [run({ endedAt: iso(T0 + 5000), updatedAt: iso(T0 + 5000) })],
  });
  const s3 = sampler.observe({
    quota: quota({ sessionUsedPercent: 13, weeklyUsedPercent: 13, checkedAt: iso(T0 + 3000) }),
    runs: [run({ endedAt: iso(T0 + 5000), updatedAt: iso(T0 + 5000) })],
  });
  assert.equal(s1.length, 1);
  assert.equal(s2.length, 2);
  assert.equal(s3.length, 2);
  // Newest two intervals are retained (oldest dropped)
  assert.deepEqual(
    s3.map((s) => s.toCheckedAt),
    [iso(T0 + 2000), iso(T0 + 3000)],
  );
  assert.equal(QUOTA_SAMPLE_LIMIT, 256);
});

test('no dollar values: samples carry only percentage points', () => {
  const sampler = createQuotaSampler();
  sampler.observe({ quota: quota({ sessionUsedPercent: 10, weeklyUsedPercent: 10 }), runs: [run()] });
  const out = sampler.observe({
    quota: quota({ sessionUsedPercent: 18, weeklyUsedPercent: 22, checkedAt: iso(T0 + 30000) }),
    runs: [run({ endedAt: iso(T0 + 120000), updatedAt: iso(T0 + 120000) })],
  });
  const text = JSON.stringify(out);
  assert.ok(!text.includes('usd'), 'no usd keys');
  assert.ok(!text.includes('cost'), 'no cost keys');
  assert.ok(!text.includes('$'), 'no dollar signs');
  // splitModelString is exported and well-behaved for both forms
  assert.deepEqual(splitModelString('zai/glm-5.4'), { provider: 'zai', model: 'glm-5.4' });
  assert.deepEqual(splitModelString('ollama/minimax-m3:cloud'), { provider: 'ollama', model: 'minimax-m3:cloud' });
  assert.deepEqual(splitModelString(null), { provider: 'unreported', model: 'unreported' });
  assert.deepEqual(splitModelString(''), { provider: 'unreported', model: 'unreported' });
  assert.deepEqual(splitModelString('no-slash'), { provider: 'unreported', model: 'no-slash' });
  assert.deepEqual(splitModelString('/leading'), { provider: 'unreported', model: '/leading' });
  assert.deepEqual(splitModelString('trailing/'), { provider: 'unreported', model: 'trailing/' });
});
