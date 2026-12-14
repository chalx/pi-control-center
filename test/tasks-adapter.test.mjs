import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  symlink,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  loadTaskProjects,
  correlateProjectMissions,
  extractMissionTaskEvidence,
  toPublicProjects,
} from '../dist/server/tasks.js';
import { parseArgs, serverOptions, createApp } from '../dist/server/server.js';

// PCC-004 read-only local task loader: bounded, path-safe, symlink-rejecting; explicit same-project
// mission correlation; strict demo/live separation. Every fixture value is synthetic; PRIVATE-*
// markers and fake secrets must never survive the loader.

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const TASKS = join(fixtures, 'tasks');
const NO_LEAK = [
  'PRIVATE-',
  '/sessions/',
  '/workspace/',
  '/runs/',
  '/Users/',
  '/home/',
  '/etc/',
  '~/fx',
  '@example',
  'sk-abcdefghijklmnop1234',
];

async function tmp() {
  return mkdtemp(join(tmpdir(), 'pcc-tasks-'));
}

async function load(opts) {
  const internal = await loadTaskProjects(opts);
  return { internal: internal.projects, projects: toPublicProjects(internal.projects), configured: internal.configured, limited: internal.limited };
}

const taskJson = (id, extra = {}) =>
  JSON.stringify({ id, title: `Task ${id}`, priority: 'P1', status: 'ready', dependsOn: [], ...extra });

// ---------------------------------------------------------------------------
// CLI flags + serverOptions
// ---------------------------------------------------------------------------

test('--project-root and --tasks-dir are repeatable', () => {
  const opts = parseArgs([
    '--project-root', '/a',
    '--project-root', '/b',
    '--tasks-dir', '/c/tasks',
    '--tasks-dir', '/d/tasks',
  ]);
  assert.deepEqual(opts.projectRoots, ['/a', '/b']);
  assert.deepEqual(opts.tasksDirs, ['/c/tasks', '/d/tasks']);
  const so = serverOptions(opts);
  assert.deepEqual(so.projectRoots, ['/a', '/b']);
  assert.deepEqual(so.tasksDirs, ['/c/tasks', '/d/tasks']);
});

test('--project-root/--tasks-dir missing value and NUL errors are exact', () => {
  assert.throws(() => parseArgs(['--project-root']), /--project-root requires a value$/);
  assert.throws(() => parseArgs(['--tasks-dir']), /--tasks-dir requires a value$/);
  assert.throws(() => parseArgs(['--project-root', 'a\0b']), /Invalid --project-root$/);
  assert.throws(() => parseArgs(['--tasks-dir', 'a\0b']), /Invalid --tasks-dir$/);
});

test('serverOptions omits projectRoots/tasksDirs when empty (6-key compatibility)', () => {
  const so = serverOptions(parseArgs([]));
  assert.deepEqual(Object.keys(so).sort(), [
    'demoMode',
    'missionsRoot',
    'roots',
    'sessionScan',
    'sessionsRoot',
    'summaries',
  ]);
  assert.equal('projectRoots' in so, false);
  assert.equal('tasksDirs' in so, false);
});

// ---------------------------------------------------------------------------
// Static fixtures
// ---------------------------------------------------------------------------

test('valid-acyclic loads, redacts titles, withholds prose and ignores non-JSON', async () => {
  const { projects } = await load({ projectRoots: [join(TASKS, 'valid-acyclic')] });
  assert.equal(projects.length, 1);
  const p = projects[0];
  assert.equal(p.status, 'ok');
  assert.equal(p.graph.status, 'acyclic');
  assert.equal(p.tasks.length, 4);
  assert.equal(p.stats.tasksLoaded, 4);
  assert.equal(p.stats.ignoredFiles, 1, 'notes.md is ignored');
  assert.equal(p.stats.blockedTasks, 2, 'FX-003 and FX-004 are blocked');
  assert.equal(p.stats.missingDependencies, 0);

  const fx1 = p.tasks.find((t) => t.id === 'FX-001');
  assert.ok(fx1);
  assert.deepEqual(fx1.acceptance, {
    total: 3,
    passed: 3,
    failed: 0,
    pending: 0,
    notRun: 0,
    waived: 0,
  });
  assert.equal(fx1.reviewResult, 'pass');
  assert.deepEqual(
    p.issues.filter((i) => i.severity !== 'info'),
    [],
    'valid-acyclic has zero error/warning issues',
  );

  const fx2 = p.tasks.find((t) => t.id === 'FX-002');
  assert.ok(fx2);
  assert.ok(!fx2.title.includes('/home/user/secret'), 'title path is redacted');
  assert.ok(!fx2.title.includes('sk-abcdefghijklmnop1234'), 'title token is redacted');

  const text = JSON.stringify(projects);
  for (const m of NO_LEAK) assert.ok(!text.includes(m), `snapshot must not contain ${m}`);
});

test('acceptance parser counts documented results explicitly and warns on invalid items without miscounting notRun', async () => {
  const root = join(await tmp(), 'acproj');
  await mkdir(join(root, 'tasks'), { recursive: true });
  await writeFile(
    join(root, 'tasks', 'AC-001.json'),
    taskJson('AC-001', {
      review: { result: 'bogus-review', evidence: 'PRIVATE-REVIEW' },
      acceptance: [
        { id: 'AC-1', result: 'pass' },
        { id: 'AC-2', result: 'fail' },
        { id: 'AC-3', result: 'pending' },
        { id: 'AC-4', result: 'not_run' },
        { id: 'AC-5', result: 'waived' },
        { id: 'AC-6', result: 'passed' },
        'not-an-object',
      ],
    }),
  );
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  const t = p.tasks[0];
  assert.deepEqual(t.acceptance, {
    total: 7,
    passed: 1,
    failed: 1,
    pending: 1,
    notRun: 1,
    waived: 1,
  });
  assert.equal(t.reviewResult, 'unsupported');
  assert.ok(p.issues.some((i) => i.code === 'unsupported-field' && i.message === 'Unsupported acceptance result'));
  assert.ok(p.issues.some((i) => i.code === 'invalid-schema' && i.message === 'Acceptance item must be an object'));
  assert.ok(p.issues.some((i) => i.code === 'unsupported-field' && i.message === 'Unsupported review result'));
  assert.ok(!JSON.stringify(projects).includes('PRIVATE-REVIEW'));
});

test('cyclic project reports a canonical cycle', async () => {
  const { projects } = await load({ projectRoots: [join(TASKS, 'cyclic')] });
  const p = projects[0];
  assert.equal(p.status, 'cycle');
  assert.equal(p.graph.status, 'cycle');
  assert.deepEqual(p.graph.cycleNodeIds, ['CYC-001', 'CYC-002', 'CYC-003']);
});

test('self-cycle includes its own id in cycleDependencyIds', async () => {
  const { projects } = await load({ projectRoots: [join(TASKS, 'self-cycle')] });
  const p = projects[0];
  assert.equal(p.status, 'cycle');
  const t = p.tasks.find((x) => x.id === 'SELF-001');
  assert.deepEqual(t.blocking.cycleDependencyIds, ['SELF-001']);
});

test('missing-deps project is degraded with a missing-dependency error', async () => {
  const { projects } = await load({ projectRoots: [join(TASKS, 'missing-deps')] });
  const p = projects[0];
  assert.equal(p.status, 'degraded');
  const t = p.tasks.find((x) => x.id === 'MISS-002');
  assert.deepEqual(t.missingDependsOn, ['MISS-999']);
  assert.ok(t.blocking.reasons.includes('missing-dependency'));
  const issue = p.issues.find((i) => i.code === 'missing-dependency');
  assert.ok(issue && issue.severity === 'error' && issue.refId === 'MISS-999');
});

test('invalid-and-malformed reports malformed files and duplicate ids', async () => {
  const { projects } = await load({ projectRoots: [join(TASKS, 'invalid-and-malformed')] });
  const p = projects[0];
  assert.equal(p.status, 'degraded');
  assert.equal(p.stats.malformedFiles, 4, 'BAD-JSON, ARRAY-ROOT, UNSUPPORTED-VER, MISSING-ID');
  assert.equal(p.stats.tasksLoaded, 2, 'INVALID-FIELDS and first DUP only');
  const codes = new Set(p.issues.map((i) => i.code));
  for (const c of ['malformed-json', 'unsupported-schema', 'invalid-schema', 'duplicate-task-id', 'filename-id-mismatch', 'unsupported-field']) {
    assert.ok(codes.has(c), `issue code ${c} present`);
  }
});

test('empty project yields an empty graph', async () => {
  const { projects } = await load({ projectRoots: [join(TASKS, 'empty')] });
  const p = projects[0];
  assert.equal(p.status, 'empty');
  assert.deepEqual(p.graph, { status: 'empty', nodes: [], edges: [] });
  assert.equal(p.tasks.length, 0);
});

test('sanitization audit over every committed fixture file', async () => {
  const files = [];
  async function walk(dir) {
    for (const name of await readdir(dir)) {
      const p = join(dir, name);
      const s = await stat(p);
      if (s.isDirectory()) await walk(p);
      else files.push(p);
    }
  }
  await walk(TASKS);
  assert.ok(files.length > 0, 'fixtures present');
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const text = await readFile(f, 'utf8');
    assert.doesNotMatch(text, /AKIA[0-9A-Z]{16}/, `${f} leaks AWS key`);
    assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, `${f} leaks JWT`);
    assert.doesNotMatch(text, /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i, `${f} leaks email`);
    assert.doesNotMatch(text, /api[_-]?key\s*[:=]\s*[^\s"']+/i, `${f} leaks api key`);
  }
});

// ---------------------------------------------------------------------------
// Missing folders, non-dir / FIFO, symlinks, traversal, caps
// ---------------------------------------------------------------------------

test('missing project root reports missing-folder with a matched issue count', async () => {
  const missing = join(await tmp(), 'does-not-exist');
  const { projects } = await load({ projectRoots: [missing] });
  const p = projects[0];
  assert.equal(p.status, 'missing-folder');
  assert.equal(p.issues.length, 1);
  assert.equal(p.issues[0].code, 'missing-folder');
  assert.equal(p.stats.issueCount, p.issues.length, 'issueCount matches issues.length');
});

test('tasksDir that is a plain file reports unreadable-folder', async () => {
  const root = join(await tmp(), 'myproj');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'tasks'), 'not a directory');
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.equal(p.status, 'unreadable');
  assert.ok(p.issues.some((i) => i.code === 'unreadable-folder'));
  assert.equal(p.stats.issueCount, p.issues.length);
});

test('tasksDir that is a FIFO reports unreadable-folder', async () => {
  const root = join(await tmp(), 'fifoproj');
  await mkdir(root, { recursive: true });
  execSync(`mkfifo "${join(root, 'tasks')}"`);
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.equal(p.status, 'unreadable');
  assert.ok(p.issues.some((i) => i.code === 'unreadable-folder'));
});

test('FIFO task file reports unreadable-file', async () => {
  const root = join(await tmp(), 'fifofile');
  await mkdir(join(root, 'tasks'), { recursive: true });
  await writeFile(join(root, 'tasks', 'OK-001.json'), taskJson('OK-001'));
  execSync(`mkfifo "${join(root, 'tasks', 'FIFO.json')}"`);
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.ok(p.issues.some((i) => i.code === 'unreadable-file' && i.file === 'FIFO.json'));
});

test('traversal project root is rejected without touching the filesystem', async () => {
  const { projects } = await load({ projectRoots: ['../outside'] });
  const p = projects[0];
  assert.equal(p.status, 'invalid-path');
  assert.ok(p.issues.some((i) => i.code === 'path-traversal-rejected'));
});

test('structured tasksDir escaping its project root is rejected', async () => {
  const base = await tmp();
  const root = join(base, 'proj');
  const other = join(base, 'other', 'tasks');
  const { projects } = await load({ projects: [{ projectRoot: root, tasksDir: other }] });
  const p = projects[0];
  assert.equal(p.status, 'invalid-path');
  assert.ok(p.issues.some((i) => i.code === 'path-outside-project-root'));
});

test('symlinked tasks directory is rejected', async () => {
  const base = await tmp();
  const root = join(base, 'proj');
  const real = join(base, 'real');
  await mkdir(root, { recursive: true });
  await mkdir(real, { recursive: true });
  await symlink(real, join(root, 'tasks'));
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.equal(p.status, 'invalid-path');
  assert.ok(p.issues.some((i) => i.code === 'symlink-rejected'));
});

test('symlinked .json task file is rejected and the target is never read', async () => {
  const base = await tmp();
  const root = join(base, 'proj');
  const secret = join(base, 'secret.txt');
  await mkdir(join(root, 'tasks'), { recursive: true });
  await writeFile(join(root, 'tasks', 'OK-001.json'), taskJson('OK-001'));
  await writeFile(secret, 'TOP-SECRET-CONTENT-MUST-NOT-LEAK');
  await symlink(secret, join(root, 'tasks', 'LINK.json'));
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.ok(p.issues.some((i) => i.code === 'symlink-rejected' && i.file === 'LINK.json'));
  assert.ok(!JSON.stringify(projects).includes('TOP-SECRET-CONTENT-MUST-NOT-LEAK'), 'symlink target never read');
});

test('file-too-large is reported and capped', async () => {
  const root = join(await tmp(), 'bigproj');
  await mkdir(join(root, 'tasks'), { recursive: true });
  const core = '{"id":"BIG-001","title":"big","priority":"P1","status":"ready","dependsOn":[],"pad":"';
  const tail = '"}';
  const pad = core.length + tail.length;
  await writeFile(join(root, 'tasks', 'BIG-001.json'), core + 'x'.repeat(262145 - pad) + tail);
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.ok(p.issues.some((i) => i.code === 'file-too-large'));
  assert.equal(p.tasks.length, 0);
});

test('file-limit-exceeded caps the number of task files', async () => {
  const root = join(await tmp(), 'manyproj');
  await mkdir(join(root, 'tasks'), { recursive: true });
  const writes = [];
  for (let i = 1; i <= 251; i++) {
    writes.push(writeFile(join(root, 'tasks', `MANY-${String(i).padStart(3, '0')}.json`), taskJson(`MANY-${String(i).padStart(3, '0')}`)));
  }
  await Promise.all(writes);
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.equal(p.stats.tasksLoaded, 250, '250 task files load');
  assert.ok(p.issues.some((i) => i.code === 'file-limit-exceeded'));
  assert.equal(p.stats.limited, true);
});

test('byte-budget-exceeded caps total project bytes', async () => {
  const root = join(await tmp(), 'budgetproj');
  await mkdir(join(root, 'tasks'), { recursive: true });
  const target = 262144; // exactly maxTaskFileBytes, so per-file size passes
  const writes = [];
  for (let i = 1; i <= 17; i++) {
    const id = `BUDGET-${String(i).padStart(3, '0')}`;
    const core = `{"id":"${id}","title":"b","priority":"P1","status":"ready","dependsOn":[],"pad":"`;
    const tail = '"}';
    writes.push(writeFile(join(root, 'tasks', `${id}.json`), core + 'x'.repeat(target - core.length - tail.length) + tail));
  }
  await Promise.all(writes);
  const { projects } = await load({ projectRoots: [root] });
  const p = projects[0];
  assert.equal(p.stats.tasksLoaded, 16, '16 files fit under the 4MB budget');
  assert.ok(p.issues.some((i) => i.code === 'byte-budget-exceeded'));
  assert.equal(p.stats.limited, true);
});

// ---------------------------------------------------------------------------
// Cross-project isolation + explicit same-project mission correlation
// ---------------------------------------------------------------------------

test('same-basename projects are disambiguated and leak no raw paths', async () => {
  const base = await tmp();
  const a = join(base, 'org-a', 'shared-app');
  const b = join(base, 'org-b', 'shared-app');
  await mkdir(join(a, 'tasks'), { recursive: true });
  await mkdir(join(b, 'tasks'), { recursive: true });
  await writeFile(join(a, 'tasks', 'APP-001.json'), taskJson('APP-001', { missionId: 'mission-a' }));
  await writeFile(join(b, 'tasks', 'APP-001.json'), taskJson('APP-001', { missionId: 'mission-b' }));
  const { projects } = await load({ projectRoots: [a, b] });
  assert.equal(projects.length, 2);
  assert.deepEqual(projects.map((p) => p.name), ['shared-app', 'shared-app (2)']);
  assert.deepEqual(projects.map((p) => p.id), ['proj-1', 'proj-2']);
  const text = JSON.stringify(projects);
  for (const m of ['/org-a/', '/org-b/', '/shared-app/']) {
    assert.ok(!text.includes(m), `no raw path ${m} leaks`);
  }
});

test('explicit mission evidence correlates only within the same project', async () => {
  const base = await tmp();
  const a = join(base, 'org-a', 'shared-app');
  const b = join(base, 'org-b', 'shared-app');
  await mkdir(join(a, 'tasks'), { recursive: true });
  await mkdir(join(b, 'tasks'), { recursive: true });
  await writeFile(join(a, 'tasks', 'APP-001.json'), taskJson('APP-001', { missionId: 'mission-a' }));
  await writeFile(join(b, 'tasks', 'APP-001.json'), taskJson('APP-001', { missionId: 'mission-b' }));
  const loaded = await loadTaskProjects({ projectRoots: [a, b] });

  const missions = [
    { id: 'mission-a', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: a, taskIds: ['APP-001'] }, projectRoots: [] },
    { id: 'mission-b', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: b, labels: ['APP-001'] }, projectRoots: [] },
    { id: 'mission-free', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: a, title: 'APP-001 work', objective: 'finish APP-001', summary: 'APP-001 done' }, projectRoots: [] },
  ];
  await correlateProjectMissions(loaded.projects, missions);
  const projects = toPublicProjects(loaded.projects);
  const [pa, pb] = projects;

  const ta = pa.tasks.find((t) => t.id === 'APP-001');
  const tb = pb.tasks.find((t) => t.id === 'APP-001');
  assert.deepEqual(ta.correlatedMissions, [
    { missionId: 'mission-a', missionStatus: 'active', liveRunCount: 1, runCount: 1, evidence: ['mission-task-ids', 'task-mission-id'] },
  ], 'org-a APP-001 correlates to mission-a only');
  assert.deepEqual(tb.correlatedMissions, [
    { missionId: 'mission-b', missionStatus: 'active', liveRunCount: 1, runCount: 1, evidence: ['mission-label', 'task-mission-id'] },
  ], 'org-b APP-001 correlates to mission-b only');

  // Free-form title/objective/summary never correlates; mission-free is uncorrelated.
  assert.equal(pa.missionCorrelation.status, 'correlated');
  assert.equal(pa.missionCorrelation.sameProjectMissionCount, 2);
  assert.equal(pa.missionCorrelation.correlatedMissionCount, 1);
  assert.equal(pa.missionCorrelation.correlatedTaskCount, 1);
  assert.deepEqual(pa.missionCorrelation.uncorrelatedMissionIds, ['mission-free']);
});

test('conflicting mission.cwd vs pointer.projectRoot fails closed', async () => {
  const base = await tmp();
  const a = join(base, 'org-a', 'proj');
  const b = join(base, 'org-b', 'proj');
  await mkdir(join(a, 'tasks'), { recursive: true });
  await mkdir(join(b, 'tasks'), { recursive: true });
  await writeFile(join(a, 'tasks', 'APP-001.json'), taskJson('APP-001', { missionId: 'mission-x' }));
  const loaded = await loadTaskProjects({ projectRoots: [a, b] });
  const missions = [
    { id: 'mission-x', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: a }, projectRoots: [b] },
  ];
  await correlateProjectMissions(loaded.projects, missions);
  const projects = toPublicProjects(loaded.projects);
  const pa = projects.find((p) => p.name === 'proj');
  const t = pa.tasks.find((x) => x.id === 'APP-001');
  assert.deepEqual(t.correlatedMissions, [], 'conflicting cwd/pointer means no correlation');
  assert.equal(pa.missionCorrelation.sameProjectMissionCount, 0, 'mission is not assigned to either project');
});

test('standalone --tasks-dir reports project-root-not-configured', async () => {
  const base = await tmp();
  const tasksDir = join(base, 'tasks');
  await mkdir(tasksDir, { recursive: true });
  await writeFile(join(tasksDir, 'T-001.json'), taskJson('T-001'));
  const { projects } = await load({ tasksDirs: [tasksDir] });
  const p = projects[0];
  assert.equal(p.projectRootConfigured, false);
  assert.equal(p.missionCorrelation.status, 'project-root-not-configured');
  assert.equal(p.tasks.length, 1);
});

test('extractMissionTaskEvidence parses taskId, taskIds and labels', () => {
  const ev = extractMissionTaskEvidence({
    taskId: 'A-1',
    taskIds: ['B-2', 'B-2'],
    labels: ['task:C-3', 'TKT-42', 'not-a-ticket'],
  });
  assert.deepEqual(ev, [
    { taskId: 'A-1', evidence: ['mission-task-id'] },
    { taskId: 'B-2', evidence: ['mission-task-ids'] },
    { taskId: 'C-3', evidence: ['mission-label'] },
    { taskId: 'TKT-42', evidence: ['mission-label'] },
  ]);
});

// ---------------------------------------------------------------------------
// Demo isolation + SSE
// ---------------------------------------------------------------------------

function getSnapshot(port) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/snapshot' }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end();
  });
}

test('demo mode ignores local project configs', async () => {
  const proj = await tmp();
  await mkdir(join(proj, 'tasks'), { recursive: true });
  await writeFile(join(proj, 'tasks', 'X-001.json'), taskJson('X-001', { title: 'Disk task never shown' }));
  const app = createApp({ demoMode: true, projectRoots: [proj] });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const snap = await getSnapshot(port);
    assert.equal(snap.mode, 'demo');
    assert.equal(snap.taskProjects.configured, true);
    const ids = snap.taskProjects.projects.map((p) => p.id);
    assert.deepEqual(ids, ['demo-proj-1', 'demo-proj-2']);
    assert.ok(!JSON.stringify(snap.taskProjects).includes('Disk task never shown'), 'disk tasks ignored');
  } finally {
    await app.close();
  }
});

function openSse(port) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events' });
    req.on('error', reject);
    req.on('response', (res) => {
      const events = [];
      let buffer = '';
      const waiters = [];
      const flush = () => {
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].predicate(events)) {
            const w = waiters.splice(i, 1)[0];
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
          const item = { event: 'message', data: '' };
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) item.event = line.slice(6).trim();
            else if (line.startsWith('data:')) item.data += line.slice(5).trim();
          }
          events.push(item);
        }
        flush();
      });
      const waitFor = (predicate, timeoutMs = 4000) =>
        new Promise((resW, rejW) => {
          if (predicate(events)) return resW(events);
          const timer = setTimeout(() => rejW(new Error('Timed out waiting for SSE event')), timeoutMs);
          waiters.push({ predicate, resolve: (ev) => { clearTimeout(timer); resW(ev); } });
        });
      resolve({ events, waitFor, close: () => { req.destroy(); res.destroy(); } });
    });
    req.end();
  });
}

test('SSE pushes on task JSON change and stays quiet otherwise', async () => {
  const proj = await tmp();
  await mkdir(join(proj, 'tasks'), { recursive: true });
  const write = (id, status) =>
    writeFile(join(proj, 'tasks', `${id}.json`), taskJson(id, { status }));
  await write('LIVE-001', 'ready');

  const app = createApp({ roots: [], projectRoots: [proj], cacheTtlMs: 0, ssePollMs: 30, sseHeartbeatMs: 60 });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address();
  try {
    const client = await openSse(port);
    await client.waitFor((ev) => ev.some((e) => e.event === 'snapshot'));
    const first = JSON.parse(client.events.find((e) => e.event === 'snapshot').data);
    assert.equal(first.taskProjects.projects[0].tasks[0].status, 'ready');

    await write('LIVE-001', 'done');
    await client.waitFor((ev) => ev.filter((e) => e.event === 'snapshot').length >= 2);
    const second = JSON.parse(client.events.filter((e) => e.event === 'snapshot')[1].data);
    assert.equal(second.taskProjects.projects[0].tasks[0].status, 'done');

    await client.waitFor((ev) => ev.filter((e) => e.event === 'heartbeat').length >= 2);
    assert.equal(client.events.filter((e) => e.event === 'snapshot').length, 2, 'quiet poll emits no duplicate frames');
    client.close();
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------------------
// Independent review regression tests (Blockers 1-3 + hardening notes)
// ---------------------------------------------------------------------------

test('paired --project-root and --tasks-dir load explicit dir, handle mixed OS-symlink prefixes and reject symlink hijacking', async () => {
  const base = await tmp();
  const proj = join(base, 'repo');
  const defaultTasks = join(proj, 'tasks');
  const customTasks = join(proj, 'custom-tasks');
  await mkdir(defaultTasks, { recursive: true });
  await mkdir(customTasks, { recursive: true });
  await writeFile(join(defaultTasks, 'DEF-001.json'), taskJson('DEF-001'));
  await writeFile(join(customTasks, 'CUS-001.json'), taskJson('CUS-001'));

  // 1) Normal pairing: --tasks-dir inside --project-root replaces implicit tasks/ and keeps projectRootConfigured=true
  const paired = await load({ projectRoots: [proj], tasksDirs: [customTasks] });
  assert.equal(paired.projects.length, 1);
  assert.equal(paired.projects[0].status, 'ok');
  assert.equal(paired.projects[0].projectRootConfigured, true);
  assert.equal(paired.projects[0].tasksDirExplicit, true);
  assert.deepEqual(paired.projects[0].tasks.map((t) => t.id), ['CUS-001']);

  // 2) Mixed macOS OS-symlink prefix (/var/... vs /private/var/...) still pairs and loads cleanly
  const { realpath } = await import('node:fs/promises');
  const realCustomTasks = await realpath(customTasks);
  const mixed = await load({ projectRoots: [proj], tasksDirs: [realCustomTasks] });
  assert.equal(mixed.projects.length, 1);
  assert.equal(mixed.projects[0].status, 'ok');
  assert.deepEqual(mixed.projects[0].tasks.map((t) => t.id), ['CUS-001']);

  // 3) Symlinked --tasks-dir pointing into a configured root NEVER hijacks pairedRoots:
  //    legitimate root loads its default tasks/, while symlinked --tasks-dir fails standalone with symlink-rejected.
  const linkTasks = join(base, 'symlink-to-custom');
  await symlink(customTasks, linkTasks);
  const hijacked = await load({ projectRoots: [proj], tasksDirs: [linkTasks] });
  assert.equal(hijacked.projects.length, 2);
  const okProj = hijacked.projects.find((p) => p.status === 'ok');
  const badProj = hijacked.projects.find((p) => p.status === 'invalid-path');
  assert.ok(okProj && okProj.tasks.some((t) => t.id === 'DEF-001'), 'legitimate root keeps its default tasks/');
  assert.ok(badProj && badProj.issues.some((i) => i.code === 'symlink-rejected'), 'symlinked tasksDir fails standalone');

  // 4) Intermediate intra-root symlink pointing back inside root is rejected
  const realMid = join(proj, 'real-mid');
  await mkdir(join(realMid, 'sub'), { recursive: true });
  await symlink(realMid, join(proj, 'mid-link'));
  const intra = await load({ projects: [{ projectRoot: proj, tasksDir: join(proj, 'mid-link', 'sub') }] });
  assert.equal(intra.projects[0].status, 'invalid-path');
  assert.ok(intra.projects[0].issues.some((i) => i.code === 'symlink-rejected'));
});

test('correlateProjectMissions fails closed on unresolvable conflicting cwd or pointer, enforces deepest root and blocks cross-project task.missionId', async () => {
  const base = await tmp();
  const outer = join(base, 'workspace');
  const inner = join(outer, 'subpkg');
  const other = join(base, 'other');
  await mkdir(join(outer, 'tasks'), { recursive: true });
  await mkdir(join(inner, 'tasks'), { recursive: true });
  await mkdir(join(other, 'tasks'), { recursive: true });
  await writeFile(join(outer, 'tasks', 'T-001.json'), taskJson('T-001', { missionId: 'm-other' }));
  await writeFile(join(inner, 'tasks', 'T-001.json'), taskJson('T-001'));
  await writeFile(join(other, 'tasks', 'T-001.json'), taskJson('T-001'));

  const loaded = await loadTaskProjects({ projectRoots: [outer, inner, other] });
  const missingDir = join(base, 'deleted-repo');

  const missions = [
    // Unresolvable non-empty cwd must fail closed even though pointer points at `outer`
    { id: 'm-missing-cwd', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: missingDir, taskId: 'T-001' }, projectRoots: [outer] },
    // Unresolvable second pointer must fail closed even though first pointer points at `outer`
    { id: 'm-missing-ptr', status: 'active', runCount: 1, liveRunCount: 1, record: { taskId: 'T-001' }, projectRoots: [outer, missingDir] },
    // Deepest nested root (`inner`) exclusively owns a mission in `inner` (NOT `outer`)
    { id: 'm-inner', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: inner, taskId: 'T-001' }, projectRoots: [] },
    // Mission belonging to `other` must NOT link to `outer` even though `outer/T-001` declares missionId: 'm-other'
    { id: 'm-other', status: 'active', runCount: 1, liveRunCount: 1, record: { cwd: other }, projectRoots: [] },
  ];

  await correlateProjectMissions(loaded.projects, missions);
  const pub = toPublicProjects(loaded.projects);
  const pOuter = pub.find((p) => p.name === 'workspace');
  const pInner = pub.find((p) => p.name === 'subpkg');
  const pOther = pub.find((p) => p.name === 'other');

  assert.equal(pOuter.missionCorrelation.sameProjectMissionCount, 0, 'outer gets neither unresolvable conflicts nor nested inner mission');
  assert.deepEqual(pOuter.tasks[0].correlatedMissions, [], 'cross-project task.missionId never links');
  assert.equal(pInner.missionCorrelation.sameProjectMissionCount, 1);
  assert.deepEqual(pInner.tasks[0].correlatedMissions.map((m) => m.missionId), ['m-inner']);
  assert.equal(pOther.missionCorrelation.status, 'no-explicit-evidence');
  assert.deepEqual(pOther.missionCorrelation.uncorrelatedMissionIds, ['m-other']);
});

test('hardening: empty programmatic config, missing tasks subfolder, unsafe unknown keys, slash label rejection and error status beyond issue cap', async () => {
  // 1) Empty programmatic config returns invalid-path instead of throwing
  const emptyCfg = await load({ projects: [{}] });
  assert.equal(emptyCfg.projects[0].status, 'invalid-path');
  assert.equal(emptyCfg.projects[0].stats.issueCount, 1);

  // 2) Existing project root without tasks/ subfolder reports missing-folder
  const noTasksSub = join(await tmp(), 'notasks');
  await mkdir(noTasksSub, { recursive: true });
  const missingSub = await load({ projectRoots: [noTasksSub] });
  assert.equal(missingSub.projects[0].status, 'missing-folder');

  // 3) Unsafe unknown key name emits unsupported-field warning without leaking key; slash label is ignored
  const root = join(await tmp(), 'hardening');
  await mkdir(join(root, 'tasks'), { recursive: true });
  await writeFile(
    join(root, 'tasks', 'H-001.json'),
    JSON.stringify({ id: 'H-001', title: 'Ok', priority: 'P1', status: 'ready', dependsOn: [], 'bad/secret key': 1 }),
  );
  const hardened = await load({ projects: [{ projectRoot: root, label: '/slash/rejected' }] });
  assert.equal(hardened.projects[0].name, 'hardening', 'slash-bearing label is rejected');
  assert.deepEqual(hardened.projects[0].tasks[0].unsupportedFields, [], 'unsafe key omitted');
  assert.ok(hardened.projects[0].issues.some((i) => i.code === 'unsupported-field'));
  assert.ok(!JSON.stringify(hardened.projects).includes('bad/secret key'));

  // 4) >200 warnings before an error still yields status === 'degraded' (never masked by issue cap)
  const capRoot = join(await tmp(), 'capmask');
  await mkdir(join(capRoot, 'tasks'), { recursive: true });
  const writes = [];
  for (let i = 1; i <= 105; i++) {
    const id = `W-${String(i).padStart(3, '0')}`;
    // Each file emits 2 warnings (missing title + missing priority) -> 210 warnings before missing-dependency error
    writes.push(
      writeFile(
        join(capRoot, 'tasks', `${id}.json`),
        JSON.stringify({ id, status: 'ready', dependsOn: i === 105 ? ['W-MISSING'] : [] }),
      ),
    );
  }
  await Promise.all(writes);
  const capped = await load({ projectRoots: [capRoot] });
  assert.equal(capped.projects[0].stats.limited, true);
  assert.equal(capped.projects[0].issues.length, 200);
  assert.equal(capped.projects[0].status, 'degraded', 'uncapped error still degrades project status');
});
