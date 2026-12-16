import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, createServer } from 'node:net';
import { promisify } from 'node:util';
import { childEnv } from './child-env.mjs';

// PCC-006: the built CLI binary contract (package.json "bin"): --help / --version, fail-closed
// flags, one-command startup in --demo mode, the single loopback startup line, no key in stdout,
// loopback-only listener and a clean SIGTERM exit. Spawn-based; Node test runner; no new deps.
// Every value is synthetic. No test binds the default port 3461 or writes under the real HOME.
const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = fileURLToPath(new URL('../dist/server/cli.js', import.meta.url));
const pkg = JSON.parse(
  await readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
);
const KEY = 'FAKE-CLI-KEY-pcc-006-not-a-real-key';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const runCli = (args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv(),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d) => {
      stderr += d;
    });
    child.once('error', (error) => resolve({ code: -1, signal: null, stdout, stderr: String(error) }));
    child.once('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

async function startDemo(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pcc-cli-'));
  const dataDir = join(dir, 'history-data');
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [CLI, '--demo', '--port', String(port), '--data-dir', dataDir],
    { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv({ OLLAMA_API_KEY: KEY }) },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (d) => {
    stdout += d;
  });
  child.stderr.setEncoding('utf8').on('data', (d) => {
    stderr += d;
  });
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  // Bounded wait: poll /api/snapshot until it answers 200 or the process exits on its own.
  let snapshot = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !snapshot && child.exitCode === null) {
    snapshot = await fetch(`http://127.0.0.1:${port}/api/snapshot`)
      .then((r) => (r.status === 200 ? r.json() : null))
      .catch(() => null);
    if (!snapshot) await sleep(100);
  }
  return { child, port, dataDir, exited, snapshot, stdout: () => stdout, stderr: () => stderr };
}

const stopWithSigterm = async (s) => {
  s.child.kill('SIGTERM');
  return Promise.race([s.exited, sleep(15_000).then(() => ({ code: 'timeout', signal: null }))]);
};

const connectOutcome = (host, port) =>
  new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (outcome) => {
      socket.destroy();
      resolve(outcome);
    };
    socket.setTimeout(2_000, () => done('timeout'));
    socket.once('connect', () => done('connected'));
    socket.once('error', (error) => done(error.code ?? 'error'));
  });

test('--help exits 0, prints every flag to stdout and starts no listener', async () => {
  const r = await runCli(['--help']);
  assert.equal(r.code, 0);
  assert.equal(r.signal, null);
  assert.equal(r.stderr, '');
  for (const flag of [
    '--demo',
    '--port',
    '--root',
    '--data-dir',
    '--retention-days',
    '--history-max-records',
    '--summaries',
    '--session-scan',
    '--sessions-root',
    '--missions-root',
    '--project-root',
    '--tasks-dir',
    '--budgets',
    '--version',
    '--help',
    'OLLAMA_API_KEY',
  ]) {
    assert.ok(r.stdout.includes(flag), `--help documents ${flag}`);
  }
  assert.match(r.stdout, /Binds 127\.0\.0\.1 only\./);
  assert.match(r.stdout, /Node 22 and 24/);
  assert.ok(r.stdout.includes(pkg.version), '--help shows the package version');
  const short = await runCli(['-h']);
  assert.equal(short.code, 0);
  assert.equal(short.stdout, r.stdout);
});

test('--version exits 0 and prints only the package version on stdout', async () => {
  const r = await runCli(['--version']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `${pkg.version}\n`);
  assert.equal(r.stderr, '');
  const short = await runCli(['-v']);
  assert.equal(short.stdout, `${pkg.version}\n`);
});

test('--help and --version win over other flags, including invalid ones', async () => {
  const help = await runCli(['--nope', '--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: pi-control-center/);
  const version = await runCli(['--demo', '--version']);
  assert.equal(version.code, 0);
  assert.equal(version.stdout, `${pkg.version}\n`);
  const shortHelp = await runCli(['--nope', '-h']);
  assert.equal(shortHelp.code, 0);
  assert.equal(shortHelp.stdout, help.stdout);
  const shortVersion = await runCli(['--nope', '-v']);
  assert.equal(shortVersion.code, 0);
  assert.equal(shortVersion.stdout, `${pkg.version}\n`);
});

test('an invalid flag exits 1 with a one-line stderr message and no stack trace', async () => {
  for (const [args, message] of [
    [['--nope'], 'Unknown option: --nope'],
    [['--port', '0'], 'Invalid port'],
    [['--port', 'abc'], 'Invalid port'],
    [['--port'], 'Invalid port'],
    [['--retention-days', 'abc'], 'Invalid --retention-days'],
    [['--data-dir'], '--data-dir requires a value'],
  ]) {
    const r = await runCli(args);
    assert.equal(r.code, 1, args.join(' '));
    assert.equal(r.stdout, '', args.join(' '));
    assert.equal(r.stderr, `${message}\n`, args.join(' '));
    assert.doesNotMatch(r.stderr, /\n\s*at /, `${args.join(' ')} prints no stack trace`);
  }
});

test('npm start is a one-command start: the prestart hook runs and forwards flags to the CLI', { timeout: 60_000 }, async () => {
  const { stdout } = await execFileAsync('npm', ['start', '--', '--version'], {
    cwd: ROOT,
    env: childEnv(),
  });
  assert.ok(stdout.trim().endsWith(pkg.version), `npm start -- --version prints ${pkg.version}`);
});

test('--demo starts from the built CLI, prints one loopback startup line, serves /api/snapshot and exits 0 on SIGTERM', { timeout: 45_000 }, async (t) => {
  const s = await startDemo(t);
  assert.ok(s.snapshot, 'demo process answered GET /api/snapshot with 200 within the bound');
  assert.equal(s.snapshot.mode, 'demo');
  assert.equal(s.snapshot.contractVersion, 2);
  assert.equal(s.snapshot.quota.status, 'demo');
  const lines = s.stdout().split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'exactly one stdout line');
  assert.match(lines[0], new RegExp(`^Pi Control Center: http://127\\.0\\.0\\.1:${s.port} \\(demo\\)$`));
  assert.doesNotMatch(s.stderr(), /History unavailable/);
  assert.doesNotMatch(s.stderr(), /\n\s*at /);
  assert.deepEqual(await stopWithSigterm(s), { code: 0, signal: null });
});

test('the OLLAMA key value never reaches stdout, stderr or the snapshot; --demo opens no history', { timeout: 45_000 }, async (t) => {
  const s = await startDemo(t);
  assert.ok(s.snapshot);
  assert.equal(s.snapshot.quota.status, 'demo');
  const snapshotText = JSON.stringify(s.snapshot);
  assert.doesNotMatch(snapshotText, /sentinel/i, 'a sentinel key exported in the shell never reaches a spawned snapshot');
  for (const [label, text] of [
    ['stdout', s.stdout()],
    ['stderr', s.stderr()],
    ['snapshot', snapshotText],
  ]) {
    assert.equal(text.includes(KEY), false, `${label} never contains the OLLAMA key value`);
  }
  await assert.rejects(stat(s.dataDir), { code: 'ENOENT' }, '--demo never creates its data directory');
  assert.deepEqual(await stopWithSigterm(s), { code: 0, signal: null });
  assert.equal(s.stdout().includes(KEY), false, 'stdout never contains the key (after exit)');
  assert.equal(s.stderr().includes(KEY), false, 'stderr never contains the key (after exit)');
});

test('the listener answers on 127.0.0.1 only: IPv6 loopback and non-loopback addresses are refused', { timeout: 45_000, skip: process.platform === 'win32' }, async (t) => {
  const s = await startDemo(t);
  assert.ok(s.snapshot);
  assert.equal(await connectOutcome('127.0.0.1', s.port), 'connected');
  const refused = (outcome, host) =>
    assert.ok(
      ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'].includes(outcome),
      `${host} must not reach the listener (got ${outcome})`,
    );
  const v6 = await connectOutcome('::1', s.port);
  if (v6 === 'EADDRNOTAVAIL') t.diagnostic('IPv6 loopback unavailable here; ::1 check skipped');
  else refused(v6, '::1');
  const external = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && String(i.family) === 'IPv4' && !i.internal);
  if (external) {
    refused(await connectOutcome(external.address, s.port), 'non-loopback interface');
  } else {
    t.diagnostic('no non-loopback IPv4 interface; non-loopback check skipped');
  }
  assert.deepEqual(await stopWithSigterm(s), { code: 0, signal: null });
});
