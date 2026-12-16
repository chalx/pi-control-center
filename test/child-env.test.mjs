import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv, STRIPPED_ENV_VAR } from './child-env.mjs';

// PCC-009: (1) the helper that builds the environment of every process the suite launches never
// contains OLLAMA_API_KEY, preserves PATH and HOME, applies explicit overrides and leaves its input
// and process.env untouched; (2) a static guard: no file under test/ or e2e/ reads process.env or
// launches a process without childEnv(), so a developer shell that holds the key can never leak it
// into a spawned CLI and npm test never contacts the balance endpoint. Every value is synthetic;
// the real environment is only compared by identity, never printed.

const FAKE_KEY = 'FAKE-UNIT-KEY-pcc-009-not-a-real-key';
const syntheticBase = () => ({
  PATH: '/synthetic/bin:/usr/bin',
  HOME: '/synthetic/home',
  TMPDIR: '/synthetic/tmp',
  SYNTHETIC_VAR: 'synthetic-value',
  OLLAMA_API_KEY: FAKE_KEY,
});

test('childEnv strips OLLAMA_API_KEY by construction and preserves every other variable', () => {
  assert.equal(STRIPPED_ENV_VAR, 'OLLAMA_API_KEY');
  const env = childEnv({}, syntheticBase());
  assert.equal(Object.hasOwn(env, 'OLLAMA_API_KEY'), false);
  assert.equal('OLLAMA_API_KEY' in env, false);
  assert.equal(JSON.stringify(env).includes(FAKE_KEY), false);
  assert.deepEqual(env, {
    PATH: '/synthetic/bin:/usr/bin',
    HOME: '/synthetic/home',
    TMPDIR: '/synthetic/tmp',
    SYNTHETIC_VAR: 'synthetic-value',
  });
  const oddCase = childEnv({}, { ...syntheticBase(), ollama_api_key: FAKE_KEY });
  assert.equal(Object.values(oddCase).includes(FAKE_KEY), false, 'any letter case of the name is stripped');
});

test('childEnv applies overrides last, drops an undefined override, and passes a key only when explicit', () => {
  const env = childEnv(
    { HOME: '/synthetic/other-home', NEW_VAR: 'added', TMPDIR: undefined },
    syntheticBase(),
  );
  assert.deepEqual(env, {
    PATH: '/synthetic/bin:/usr/bin',
    HOME: '/synthetic/other-home',
    TMPDIR: '/synthetic/tmp',
    SYNTHETIC_VAR: 'synthetic-value',
    NEW_VAR: 'added',
  });
  assert.equal(
    Object.values(env).some((value) => typeof value !== 'string' || value === 'undefined'),
    false,
    'no value is ever the string "undefined"',
  );
  assert.equal(childEnv({ OLLAMA_API_KEY: FAKE_KEY }, syntheticBase()).OLLAMA_API_KEY, FAKE_KEY);
  assert.equal(
    Object.hasOwn(childEnv({ OLLAMA_API_KEY: undefined }, syntheticBase()), 'OLLAMA_API_KEY'),
    false,
  );
});

test('childEnv never mutates its base object or process.env and returns a fresh plain object', () => {
  const input = syntheticBase();
  const first = childEnv({ HOME: '/synthetic/a' }, input);
  const second = childEnv({ HOME: '/synthetic/b' }, input);
  assert.deepEqual(input, syntheticBase(), 'the base object is unchanged');
  assert.notEqual(first, input);
  assert.notEqual(first, second);
  assert.equal(first.HOME, '/synthetic/a');
  assert.equal(second.HOME, '/synthetic/b');
  // The real environment: names and identity only, so no value can reach the test output.
  const namesBefore = Reflect.ownKeys(process.env);
  const realEnv = childEnv();
  const namesAfter = Reflect.ownKeys(process.env);
  assert.ok(realEnv !== process.env, 'returns a new object');
  assert.equal(Object.hasOwn(realEnv, 'OLLAMA_API_KEY'), false);
  assert.equal('OLLAMA_API_KEY' in realEnv, false);
  assert.ok(
    namesAfter.length === namesBefore.length && namesAfter.every((name, i) => name === namesBefore[i]),
    'process.env keeps exactly the same names',
  );
  for (const name of namesBefore) {
    if (name === 'OLLAMA_API_KEY') continue;
    assert.ok(realEnv[name] === process.env[name], `${name} is carried over unchanged`);
  }
});

test('a process spawned with childEnv() keeps PATH and HOME but never sees OLLAMA_API_KEY', { skip: process.platform === 'win32' }, () => {
  const probe = (env, expression) => {
    const result = spawnSync(process.execPath, ['-e', expression], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, `the probe process exited with status ${result.status}`);
    return result.stdout;
  };
  assert.equal(
    probe(childEnv(), "process.stdout.write(String('OLLAMA_API_KEY' in process.env))"),
    'false',
  );
  const mirrored = childEnv({
    PROBE_PATH: process.env.PATH ?? '',
    PROBE_HOME: process.env.HOME ?? '',
  });
  assert.equal(
    probe(
      mirrored,
      'process.stdout.write(String(process.env.PATH === process.env.PROBE_PATH && process.env.HOME === process.env.PROBE_HOME))',
    ),
    'true',
  );
  assert.equal(
    probe(
      childEnv({ OLLAMA_API_KEY: FAKE_KEY }),
      `process.stdout.write(String(process.env.OLLAMA_API_KEY === ${JSON.stringify(FAKE_KEY)}))`,
    ),
    'true',
  );
});

// ---- Static guard over test/ and e2e/ ----
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CODE_FILE = /\.(?:[cm]?js|tsx?)$/;
// The helper reads process.env on purpose; this file holds the rule samples that must trip the rules.
const SELF = new Set(['test/child-env.mjs', 'test/child-env.test.mjs']);
// Files that launch tools only (mkfifo, `npm pack --dry-run --ignore-scripts`), never the CLI or a server.
const TOOL_ONLY = new Set([
  'test/collector.test.mjs',
  'test/pack.test.mjs',
  'test/tasks-adapter.test.mjs',
]);
const READS_ENV = /\bprocess\s*(?:\.\s*env\b|\[\s*['"]env['"]\s*\])/;
const LAUNCH = /(^|[^\w$.])(?:spawn|fork|execFile|exec)(?:Sync|Async)?\s*\(/g;
// Only the inline `env: childEnv(` form counts: a helper result stored in a variable and never passed
// to the launch must not satisfy the guard.
const HELPER_CALL = /\benv\s*:\s*childEnv\s*\(/g;
// Namespace-style launches (cp.spawn, childProcess.execSync) are invisible to LAUNCH; refuse them.
const METHOD_LAUNCH = /\.\s*(?:spawn|fork|execFile|execFileSync|execFileAsync|execSync|execAsync)\s*\(/;
const TOOL_TARGET =
  /(?:spawn|fork|execFile|exec)(?:Sync|Async)?\s*\(\s*(?:'mkfifo'|`mkfifo\s|'npm'\s*,\s*\[\s*'pack')/g;
const count = (source, regex) => (source.match(regex) ?? []).length;
const toPosix = (path) => path.split('\\').join('/');

async function codeFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'fixtures' && entry.name !== 'node_modules') {
        files.push(...(await codeFiles(path)));
      }
    } else if (CODE_FILE.test(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

/** Returns one message per rule a source file breaks. */
function violations(source, relPath) {
  const found = [];
  if (READS_ENV.test(source)) {
    found.push(`${relPath}: reads process.env (or process['env']); pass overrides to childEnv() instead`);
  }
  if (METHOD_LAUNCH.test(source)) {
    found.push(`${relPath}: namespace-style process launch (cp.spawn / childProcess.execSync); use named imports and env: childEnv()`);
  }
  const launches = count(source, LAUNCH);
  if (TOOL_ONLY.has(relPath)) {
    if (launches !== count(source, TOOL_TARGET)) {
      found.push(
        `${relPath}: launches something other than mkfifo or npm pack; use env: childEnv() and remove the file from TOOL_ONLY`,
      );
    }
  } else if (launches !== count(source, HELPER_CALL)) {
    found.push(
      `${relPath}: ${launches} process launch(es) but ${count(source, HELPER_CALL)} env: childEnv(...) option(s); every launch needs env: childEnv(...)`,
    );
  }
  return found;
}

test('static guard rules catch a leaked environment and an unguarded launch in the dense and the wrapped style', () => {
  const dense = [
    " const child=spawn(process.execPath,[serverPath,'--demo','--port',String(port)],{stdio:['ignore','pipe','pipe']});",
    " const child=spawn(process.execPath,[serverPath,'--port',String(port)],{stdio:['ignore','pipe','pipe'],env:{...process.env,HOME:home}});",
  ].join('\n');
  assert.deepEqual(violations(dense, 'test/dense.test.mjs'), [
    "test/dense.test.mjs: reads process.env (or process['env']); pass overrides to childEnv() instead",
    'test/dense.test.mjs: 2 process launch(es) but 0 env: childEnv(...) option(s); every launch needs env: childEnv(...)',
  ]);
  const wrapped = [
    '  const child = spawn(',
    '    process.execPath,',
    "    [CLI, '--demo', '--port', String(port)],",
    "    { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv({ HOME: home }) },",
    '  );',
    "  await execFileAsync('npm', ['start', '--', '--version'], {",
    '    cwd: ROOT,',
    '    env: childEnv(),',
    '  });',
  ].join('\n');
  assert.deepEqual(violations(wrapped, 'test/wrapped.test.mjs'), []);
  const halfGuarded = [
    "  const child = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });",
    "  const other = spawn(process.execPath, [CLI], { env: childEnv() });",
  ].join('\n');
  assert.deepEqual(violations(halfGuarded, 'test/half.test.mjs'), [
    'test/half.test.mjs: 2 process launch(es) but 1 env: childEnv(...) option(s); every launch needs env: childEnv(...)',
  ]);
  // A helper result stored in a variable and never passed to the launch does not satisfy the guard.
  assert.deepEqual(
    violations(
      ['const env = childEnv();', 'const child = spawn(process.execPath, [CLI], { env });'].join('\n'),
      'test/stored.test.mjs',
    ),
    ['test/stored.test.mjs: 1 process launch(es) but 0 env: childEnv(...) option(s); every launch needs env: childEnv(...)'],
  );
  // Namespace-style launches and bracket access to process.env are refused explicitly.
  assert.deepEqual(violations('cp.spawn(process.execPath,[CLI]);', 'test/ns.test.mjs'), [
    'test/ns.test.mjs: namespace-style process launch (cp.spawn / childProcess.execSync); use named imports and env: childEnv()',
  ]);
  assert.match(violations("const k=process['env']['X'];", 'test/bracket.test.mjs')[0], /reads process\.env \(or process\['env'\]\)/);
  // Method calls such as RegExp.prototype.exec are not process launches.
  assert.deepEqual(violations('assert.ok(/\\(/.exec(value));', 'test/re.test.mjs'), []);
  // The tool-only files may launch exactly their tools and nothing else.
  assert.deepEqual(
    violations("execFileSync('mkfifo',[join(root,'run-fifo','status.json')]);", 'test/collector.test.mjs'),
    [],
  );
  assert.deepEqual(violations("execSync(`mkfifo \"${join(root, 'tasks')}\"`);", 'test/tasks-adapter.test.mjs'), []);
  assert.deepEqual(
    violations(
      "execFileAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {\n  cwd: ROOT,\n});",
      'test/pack.test.mjs',
    ),
    [],
  );
  assert.match(
    violations('spawn(process.execPath,[CLI]);', 'test/pack.test.mjs')[0],
    /other than mkfifo or npm pack/,
  );
  assert.equal(
    violations("execFileSync('mkfifo',[p]);", 'test/new.test.mjs').length,
    1,
    'a new file may not launch tools unguarded',
  );
});

test('static guard: no file under test/ or e2e/ reads process.env, and every product CLI or npm launch passes env: childEnv()', async () => {
  const files = [
    ...(await codeFiles(join(REPO_ROOT, 'test'))),
    ...(await codeFiles(join(REPO_ROOT, 'e2e'))),
  ].sort();
  const scanned = [];
  const problems = [];
  for (const file of files) {
    const relPath = toPosix(relative(REPO_ROOT, file));
    if (SELF.has(relPath)) continue;
    scanned.push(relPath);
    problems.push(...violations(await readFile(file, 'utf8'), relPath));
  }
  assert.ok(
    ['test/cli.test.mjs', 'test/history.test.mjs', 'e2e/helpers.ts'].every((path) => scanned.includes(path)),
    'the scan reached the launching tests and e2e/',
  );
  assert.deepEqual(problems, []);
});
