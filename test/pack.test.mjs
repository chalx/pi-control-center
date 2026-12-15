import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// PCC-006: the npm tarball ships exactly the package.json "files" allowlist plus npm's always-included
// files. Development trees (.pi/, tasks/, test/, e2e/, test-results/, .github/), local-only files
// (.mcp.json, .env*) and any real artifact must never be packed. test/ is deliberately NOT shipped:
// its fixtures are dev-only and the --demo fixtures are inlined in src/server/demo.ts.
const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(await readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
const ALLOWED_DIRS = ['dist/', 'src/', 'docs/', 'scripts/'];
// README.md and package.json are always included by npm. LICENSE ships only once the owner adds it.
// npm 10 and 11 exclude the root package-lock.json when "files" is set: it is neither shipped nor tolerated.
const ALLOWED_FILES = new Set(['README.md', 'package.json', 'LICENSE']);
const REQUIRED = [
  'dist/server/cli.js',
  'dist/web/index.html',
  'scripts/ensure-build.mjs',
  'package.json',
  'README.md',
];
const NEVER = [
  '.pi',
  '.pi-local',
  '.github',
  '.git',
  '.mcp.json',
  '.npmignore',
  'tasks',
  'test',
  'e2e',
  'test-results',
  'playwright-report',
  'playwright.config.ts',
  'vite.config.ts',
  'tsconfig.json',
  'tsconfig.server.json',
  'tsconfig.web.json',
  'node_modules',
  'coverage',
  'AGENTS.md',
  '.gitignore',
];

test('npm pack ships exactly the allowlist and no development, task, agent or local-only files', { timeout: 120_000 }, async () => {
  const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    maxBuffer: 32 * 1024 * 1024,
  });
  const manifests = JSON.parse(stdout);
  assert.equal(manifests.length, 1);
  const paths = manifests[0].files.map((f) => f.path).sort();
  for (const required of REQUIRED) assert.ok(paths.includes(required), `tarball must contain ${required}`);
  for (const p of paths) {
    const allowed = ALLOWED_DIRS.some((d) => p.startsWith(d)) || ALLOWED_FILES.has(p);
    assert.ok(allowed, `unexpected tarball entry: ${p}`);
    for (const bad of NEVER) {
      assert.equal(p === bad || p.startsWith(`${bad}/`), false, `tarball must not contain ${p}`);
    }
    assert.equal(p.endsWith('.jsonl'), false, `tarball must not contain artifact files: ${p}`);
    assert.equal(/(^|\/)\.env/.test(p), false, `tarball must not contain env files: ${p}`);
  }
});

test('LICENSE file and package.json license field are consistent (owner toggle)', { timeout: 120_000 }, async () => {
  const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    maxBuffer: 32 * 1024 * 1024,
  });
  const paths = JSON.parse(stdout)[0].files.map((f) => f.path);
  assert.equal(paths.includes('LICENSE'), Boolean(pkg.license), 'LICENSE ships iff package.json declares a license');
});
