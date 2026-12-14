// Read-only, bounded, path-safe local task-file loader and same-project mission correlation.
// Task JSON is untrusted data: ids, titles and dependency lists are validated, redacted or
// withheld; raw filesystem paths never leave server memory. Reading is strictly top-level,
// O_RDONLY | O_NOFOLLOW, symlink-rejecting and byte/file-capped.
import { constants } from 'node:fs';
import type { Dirent } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { redact } from './contract.js';
import { safeId, safeLabel } from './collector.js';
import { TASK_LIMITS, TASK_PRIORITIES, TASK_STATUSES } from '../shared/constants.js';
import { analyzeProjectTaskGraph } from '../shared/project-graph.js';
import type {
  CorrelatedMissionLink,
  MissionCorrelationEvidence,
  ProjectGraphState,
  ProjectMissionCorrelationSummary,
  ProjectTasksStatus,
  TaskAcceptanceSummary,
  TaskDiagnosticIssue,
  TaskLimits,
  TaskPriority,
  TaskProjectRecord,
  TaskRecord,
  TaskReviewResult,
  TaskStatus,
} from '../shared/types.js';

const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;
const TASK_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TICKET_RE = /^[A-Z][A-Z0-9_]{1,31}-\d{1,6}$/;
const SAFE_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_FILE_RE = /^[\w.-]{1,128}$/;
const AGENT_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const PROJECT_LABEL_RE = /^[A-Za-z0-9._ -]{1,80}$/;
const TRAVERSAL_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const MAX_MISSION_IDS = 32;

const compareStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const validRawPath = (s: unknown): s is string =>
  typeof s === 'string' && s.trim().length > 0 && !s.includes('\0') && !TRAVERSAL_RE.test(s);

const isInsideOrEqual = (dir: string, root: string): boolean =>
  dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep);

const realpathSafe = async (p: string): Promise<string | null> => {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
};

const safeFileBase = (name: string): string | null => (SAFE_FILE_RE.test(name) ? name : null);

export interface ProjectSourceConfig {
  projectRoot?: string;
  tasksDir?: string;
  label?: string;
}

export interface TaskProjectsInput {
  projectRoots?: string[] | null;
  tasksDirs?: string[] | null;
  projects?: ProjectSourceConfig[] | null;
}

interface SourceEntry {
  projectRootRaw: string | null;
  tasksDirRaw: string | null;
  label: string | null;
  projectRootConfigured: boolean;
  tasksDirExplicit: boolean;
}

export interface InternalTaskProject extends TaskProjectRecord {
  _canonicalRoot: string | null;
  _tasksDirPath: string | null;
  _missionIdsByTask: Map<string, string[]>;
}

export interface InternalTaskProjects {
  configured: boolean;
  projects: InternalTaskProject[];
  limits: TaskLimits;
  limited: boolean;
}

const emptyGraph = (): ProjectGraphState => ({ status: 'empty', nodes: [], edges: [] });

const emptyCorrelation = (status: ProjectMissionCorrelationSummary['status']): ProjectMissionCorrelationSummary => ({
  status,
  sameProjectMissionCount: 0,
  correlatedMissionCount: 0,
  correlatedTaskCount: 0,
  uncorrelatedMissionIds: [],
});

const emptyStats = (): {
  filesScanned: number;
  tasksLoaded: number;
  blockedTasks: number;
  missingDependencies: number;
  malformedFiles: number;
  ignoredFiles: number;
  issueCount: number;
  bytesRead: number;
  limited: boolean;
} => ({
  filesScanned: 0,
  tasksLoaded: 0,
  blockedTasks: 0,
  missingDependencies: 0,
  malformedFiles: 0,
  ignoredFiles: 0,
  issueCount: 0,
  bytesRead: 0,
  limited: false,
});

const issue = (
  code: TaskDiagnosticIssue['code'],
  severity: TaskDiagnosticIssue['severity'],
  message: string,
  extra: Partial<Pick<TaskDiagnosticIssue, 'file' | 'taskId' | 'refId'>> = {},
): TaskDiagnosticIssue => ({
  code,
  severity,
  file: extra.file ?? null,
  taskId: extra.taskId ?? null,
  refId: extra.refId ?? null,
  message,
});

function safeProjectLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (!trimmed || !PROJECT_LABEL_RE.test(trimmed)) return null;
  return safeLabel(trimmed);
}

function acceptanceSummary(
  raw: unknown[],
  file: string | null,
  taskId: string,
): { summary: TaskAcceptanceSummary; issues: TaskDiagnosticIssue[] } {
  const items = raw.slice(0, TASK_LIMITS.maxAcceptancePerTask);
  const issues: TaskDiagnosticIssue[] = [];
  let passed = 0;
  let failed = 0;
  let pending = 0;
  let notRun = 0;
  let waived = 0;
  for (const item of items) {
    const o = isObject(item) ? item : null;
    if (!o) {
      issues.push(issue('invalid-schema', 'warning', 'Acceptance item must be an object', { file, taskId }));
      continue;
    }
    const result = typeof o.result === 'string' ? o.result : null;
    if (result === 'pass') passed++;
    else if (result === 'fail') failed++;
    else if (result === 'waived') waived++;
    else if (result === 'pending') pending++;
    else if (result === 'not_run') notRun++;
    else {
      issues.push(issue('unsupported-field', 'warning', 'Unsupported acceptance result', { file, taskId }));
    }
  }
  return {
    summary: { total: items.length, passed, failed, pending, notRun, waived },
    issues,
  };
}

interface ParsedTask {
  task: TaskRecord | null;
  missionIds: string[];
  issues: TaskDiagnosticIssue[];
}

function parseTaskFile(text: string, fileName: string): ParsedTask {
  const issues: TaskDiagnosticIssue[] = [];
  const safeFile = safeFileBase(fileName);

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      task: null,
      missionIds: [],
      issues: [issue('malformed-json', 'error', 'Malformed JSON task file', { file: safeFile })],
    };
  }
  if (!isObject(raw)) {
    return {
      task: null,
      missionIds: [],
      issues: [issue('unsupported-schema', 'error', 'Task file must be a JSON object', { file: safeFile })],
    };
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    return {
      task: null,
      missionIds: [],
      issues: [issue('unsupported-schema', 'error', 'Unsupported task schema version', { file: safeFile })],
    };
  }

  // id
  const id = typeof raw.id === 'string' && TASK_ID_RE.test(raw.id) ? raw.id : null;
  if (!id) {
    issues.push(
      issue('invalid-schema', 'error', 'Task id is missing or invalid', { file: safeFile }),
    );
    return { task: null, missionIds: [], issues };
  }
  if (safeFile !== null && safeFile !== `${id}.json`) {
    issues.push(
      issue('filename-id-mismatch', 'warning', 'Task filename does not match its id', {
        file: safeFile,
        taskId: id,
      }),
    );
  }

  // title
  let title: string | null = null;
  if (raw.title === undefined || (typeof raw.title === 'string' && !raw.title.trim())) {
    issues.push(issue('missing-field', 'warning', 'Task title is missing', { file: safeFile, taskId: id }));
  } else if (typeof raw.title !== 'string') {
    issues.push(issue('invalid-schema', 'warning', 'Task title must be a string', { file: safeFile, taskId: id }));
  } else {
    const redacted = redact(raw.title);
    title = redacted ? (redacted.length > 160 ? redacted.slice(0, 160) : redacted) : null;
  }

  // priority
  let priority: TaskPriority | null = null;
  if (raw.priority === undefined) {
    issues.push(issue('missing-field', 'warning', 'Task priority is missing', { file: safeFile, taskId: id }));
  } else if (TASK_PRIORITIES.includes(raw.priority as TaskPriority)) {
    priority = raw.priority as TaskPriority;
  } else {
    issues.push(issue('unsupported-priority', 'warning', 'Unsupported task priority', { file: safeFile, taskId: id }));
  }

  // status
  let status: TaskStatus = 'unsupported';
  if (raw.status === undefined) {
    issues.push(issue('missing-field', 'error', 'Task status is missing', { file: safeFile, taskId: id }));
  } else if (typeof raw.status === 'string' && (TASK_STATUSES as readonly string[]).includes(raw.status)) {
    status = raw.status as TaskStatus;
  } else {
    issues.push(issue('unsupported-status', 'error', 'Unsupported task status', { file: safeFile, taskId: id }));
  }

  // dependsOn
  let dependsOn: string[] = [];
  if (Array.isArray(raw.dependsOn)) {
    if (raw.dependsOn.length > TASK_LIMITS.maxDepsPerTask) {
      issues.push(
        issue('dependency-limit-exceeded', 'warning', 'Too many dependencies', { file: safeFile, taskId: id }),
      );
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const dep of raw.dependsOn.slice(0, TASK_LIMITS.maxDepsPerTask)) {
      if (typeof dep !== 'string' || !TASK_ID_RE.test(dep)) {
        issues.push(
          issue('invalid-dependency-id', 'error', 'Invalid dependency id', { file: safeFile, taskId: id }),
        );
        continue;
      }
      if (seen.has(dep)) {
        issues.push(
          issue('duplicate-dependency', 'warning', 'Duplicate dependency', { file: safeFile, taskId: id, refId: dep }),
        );
        continue;
      }
      seen.add(dep);
      out.push(dep);
    }
    dependsOn = out;
  } else {
    issues.push(issue('invalid-schema', 'error', 'dependsOn must be an array', { file: safeFile, taskId: id }));
  }

  // agents
  let agents: string[] = [];
  if (Array.isArray(raw.agents)) {
    const out: string[] = [];
    for (const a of raw.agents.slice(0, TASK_LIMITS.maxAgentsPerTask)) {
      if (typeof a === 'string' && AGENT_RE.test(a)) out.push(a);
      else issues.push(issue('unsupported-field', 'warning', 'Invalid agent label', { file: safeFile, taskId: id }));
    }
    agents = out;
  } else if (raw.agents !== undefined) {
    issues.push(issue('invalid-schema', 'warning', 'agents must be an array', { file: safeFile, taskId: id }));
  }

  // acceptance (counts only; description/evidence prose withheld)
  let acceptance: TaskAcceptanceSummary | null = null;
  if (raw.acceptance !== undefined) {
    if (Array.isArray(raw.acceptance)) {
      const parsedAc = acceptanceSummary(raw.acceptance, safeFile, id);
      acceptance = parsedAc.summary;
      issues.push(...parsedAc.issues);
    } else {
      issues.push(issue('invalid-schema', 'warning', 'acceptance must be an array', { file: safeFile, taskId: id }));
    }
  }

  // review (result only; evidence prose withheld)
  let reviewResult: TaskReviewResult | null = null;
  if (raw.review !== undefined) {
    const o = isObject(raw.review) ? raw.review : null;
    if (!o) {
      issues.push(issue('invalid-schema', 'warning', 'review must be an object', { file: safeFile, taskId: id }));
    } else {
      const r = o.result;
      if (r === 'pending' || r === 'pass' || r === 'fail') reviewResult = r;
      else {
        reviewResult = 'unsupported';
        issues.push(issue('unsupported-field', 'warning', 'Unsupported review result', { file: safeFile, taskId: id }));
      }
    }
  }

  // missionId / missionIds (explicit correlation only)
  const missionIds: string[] = [];
  if (typeof raw.missionId === 'string') {
    const m = safeId(raw.missionId);
    if (m) missionIds.push(m);
  }
  if (Array.isArray(raw.missionIds)) {
    for (const x of raw.missionIds.slice(0, MAX_MISSION_IDS)) {
      const m = safeId(x);
      if (m && missionIds.length < MAX_MISSION_IDS) missionIds.push(m);
    }
  }
  const dedupMissionIds = [...new Set(missionIds)];

  // unknown keys -> safe key names only, while still flagging unsafe unknown keys without leaking them
  const unsupportedFields: string[] = [];
  let hasUnknownKey = false;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) {
      hasUnknownKey = true;
      if (SAFE_KEY_RE.test(key)) unsupportedFields.push(key);
    }
  }
  unsupportedFields.sort(compareStr);
  unsupportedFields.length = Math.min(unsupportedFields.length, 16);
  if (hasUnknownKey) {
    issues.push(
      issue('unsupported-field', 'warning', 'Unrecognized task fields present', { file: safeFile, taskId: id }),
    );
  }

  const task: TaskRecord = {
    id,
    fileName: safeFile ?? `${id}.json`,
    title,
    priority,
    status,
    dependsOn,
    resolvedDependsOn: [],
    missingDependsOn: [],
    dependents: [],
    agents,
    acceptance,
    reviewResult,
    unsupportedFields,
    blocking: {
      isBlocked: false,
      reasons: [],
      unsatisfiedDependencyIds: [],
      missingDependencyIds: [],
      cycleDependencyIds: [],
    },
    correlatedMissions: [],
  };

  return { task, missionIds: dedupMissionIds, issues };
}

const ALLOWED_KEYS = new Set<string>([
  'id',
  'title',
  'priority',
  'status',
  'dependsOn',
  'agents',
  'scope',
  'nonGoals',
  'acceptance',
  'review',
  'notes',
  'legacyIssue',
  'schemaVersion',
  'missionId',
  'missionIds',
]);

function projectStatus(graph: ProjectGraphState, issues: TaskDiagnosticIssue[]): ProjectTasksStatus {
  if (graph.status === 'cycle') return 'cycle';
  if (graph.status === 'empty') {
    return issues.some((i) => i.severity === 'error') ? 'degraded' : 'empty';
  }
  return issues.some((i) => i.severity === 'error') ? 'degraded' : 'ok';
}

async function readJsonFile(p: string, maxBytes: number): Promise<string | null> {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    f = await open(p, OPEN_FLAGS);
    const s = await f.stat();
    if (!s.isFile() || s.size > maxBytes) return null;
    const b = Buffer.alloc(s.size);
    const { bytesRead } = await f.read(b, 0, s.size, 0);
    return b.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    await f?.close();
  }
}

async function resolveEntry(entry: SourceEntry): Promise<InternalTaskProject> {
  const L = TASK_LIMITS;
  const stats = emptyStats();
  const issues: TaskDiagnosticIssue[] = [];

  const base = (status: ProjectTasksStatus, name: string): InternalTaskProject => ({
    id: '',
    name,
    projectRootConfigured: entry.projectRootConfigured,
    tasksDirExplicit: entry.tasksDirExplicit,
    status,
    tasks: [],
    graph: emptyGraph(),
    issues,
    stats,
    missionCorrelation: emptyCorrelation(
      entry.projectRootConfigured ? 'no-project-missions' : 'project-root-not-configured',
    ),
    _canonicalRoot: null,
    _tasksDirPath: null,
    _missionIdsByTask: new Map(),
  });

  // Guard empty programmatic configuration where neither projectRoot nor tasksDir is supplied.
  if (!entry.projectRootConfigured && entry.tasksDirRaw === null) {
    const p = base('invalid-path', 'Configured project');
    p.issues.push(issue('invalid-schema', 'error', 'Project configuration requires projectRoot or tasksDir'));
    p.stats.issueCount = p.issues.length;
    return p;
  }

  // Reject traversal / NUL before any resolve or join.
  if (entry.projectRootConfigured && !validRawPath(entry.projectRootRaw)) {
    const p = base('invalid-path', 'Configured project');
    p.issues.push(issue('path-traversal-rejected', 'error', 'Configured project root is outside the allowed boundary'));
    p.stats.issueCount = p.issues.length;
    return p;
  }
  if (entry.tasksDirRaw !== null && !validRawPath(entry.tasksDirRaw)) {
    const p = base('invalid-path', 'Configured project');
    p.issues.push(issue('path-traversal-rejected', 'error', 'Configured tasks directory is outside the allowed boundary'));
    p.stats.issueCount = p.issues.length;
    return p;
  }

  let projectRootAbs: string | null = null;
  if (entry.projectRootConfigured && entry.projectRootRaw) {
    projectRootAbs = resolve(entry.projectRootRaw);
  }

  let tasksDirAbs: string;
  if (entry.tasksDirRaw === null) {
    tasksDirAbs = join(projectRootAbs!, 'tasks');
  } else if (isAbsolute(entry.tasksDirRaw)) {
    tasksDirAbs = resolve(entry.tasksDirRaw);
  } else {
    tasksDirAbs = projectRootAbs ? resolve(projectRootAbs, entry.tasksDirRaw) : resolve(entry.tasksDirRaw);
  }

  // Resolve canonical projectRoot first (rejecting missing/symlink/non-dir), while preserving
  // lexical escape rejection even when projectRoot does not exist on disk.
  let canonicalRoot: string | null = null;
  if (projectRootAbs) {
    const rootLstat = await lstat(projectRootAbs).catch(() => null);
    if (!rootLstat) {
      if (!isInsideOrEqual(tasksDirAbs, projectRootAbs)) {
        const p = base('invalid-path', 'Configured project');
        p.issues.push(issue('path-outside-project-root', 'error', 'Tasks directory escapes the project root'));
        p.stats.issueCount = p.issues.length;
        return p;
      }
      const p = base('missing-folder', 'Configured project');
      p.issues.push(issue('missing-folder', 'error', 'Project root directory does not exist'));
      p.stats.issueCount = p.issues.length;
      return p;
    }
    if (rootLstat.isSymbolicLink()) {
      const p = base('invalid-path', 'Configured project');
      p.issues.push(issue('symlink-rejected', 'error', 'Symbolic link rejected'));
      p.stats.issueCount = p.issues.length;
      return p;
    }
    if (!rootLstat.isDirectory()) {
      const p = base('unreadable', 'Configured project');
      p.issues.push(issue('unreadable-folder', 'error', 'Project root is not a directory'));
      p.stats.issueCount = p.issues.length;
      return p;
    }
    canonicalRoot = await realpathSafe(projectRootAbs);
    if (!canonicalRoot) {
      const p = base('unreadable', 'Configured project');
      p.issues.push(issue('unreadable-folder', 'error', 'Project root is unreadable'));
      p.stats.issueCount = p.issues.length;
      return p;
    }
  }

  // Check tasksDir leaf and enforce containment across both lexical and OS-alias canonical prefixes
  // (e.g. macOS /tmp vs /private/tmp) without ever permitting symlinks at or inside projectRoot.
  const tasksLstat = await lstat(tasksDirAbs).catch(() => null);
  if (!tasksLstat) {
    if (projectRootAbs && canonicalRoot && !isInsideOrEqual(tasksDirAbs, projectRootAbs) && !isInsideOrEqual(tasksDirAbs, canonicalRoot)) {
      const p = base('invalid-path', 'Configured project');
      p.issues.push(issue('path-outside-project-root', 'error', 'Tasks directory escapes the project root'));
      p.stats.issueCount = p.issues.length;
      return p;
    }
    const p = base('missing-folder', 'Configured project');
    p.issues.push(issue('missing-folder', 'error', 'Tasks directory does not exist'));
    p.stats.issueCount = p.issues.length;
    return p;
  }
  if (tasksLstat.isSymbolicLink()) {
    const p = base('invalid-path', 'Configured project');
    p.issues.push(issue('symlink-rejected', 'error', 'Symbolic link rejected'));
    p.stats.issueCount = p.issues.length;
    return p;
  }
  if (!tasksLstat.isDirectory()) {
    const p = base('unreadable', 'Configured project');
    p.issues.push(issue('unreadable-folder', 'error', 'Tasks directory is not a directory'));
    p.stats.issueCount = p.issues.length;
    return p;
  }
  const tasksDirPath = await realpathSafe(tasksDirAbs);
  if (!tasksDirPath) {
    const p = base('unreadable', 'Configured project');
    p.issues.push(issue('unreadable-folder', 'error', 'Tasks directory is unreadable'));
    p.stats.issueCount = p.issues.length;
    return p;
  }
  if (canonicalRoot && !isInsideOrEqual(tasksDirPath, canonicalRoot)) {
    const p = base('invalid-path', 'Configured project');
    p.issues.push(issue('path-outside-project-root', 'error', 'Tasks directory escapes the project root'));
    p.stats.issueCount = p.issues.length;
    return p;
  }

  // Walk every intra-root path component from projectRoot down to tasksDir to catch intermediate
  // symlinks even if they resolve back inside canonicalRoot.
  if (canonicalRoot && projectRootAbs) {
    const walkRoot = isInsideOrEqual(tasksDirAbs, projectRootAbs)
      ? projectRootAbs
      : isInsideOrEqual(tasksDirAbs, canonicalRoot)
        ? canonicalRoot
        : null;
    const walkTarget = walkRoot ? tasksDirAbs : tasksDirPath;
    const baseForWalk = walkRoot ?? canonicalRoot;
    const rel = relative(baseForWalk, walkTarget);
    const parts = rel.split(sep).filter(Boolean);
    let cur = baseForWalk;
    let badSymlink = false;
    for (const part of parts) {
      cur = join(cur, part);
      const st = await lstat(cur).catch(() => null);
      if (st && st.isSymbolicLink()) {
        badSymlink = true;
        break;
      }
    }
    if (badSymlink) {
      const p = base('invalid-path', 'Configured project');
      p.issues.push(issue('symlink-rejected', 'error', 'Symbolic link rejected'));
      p.stats.issueCount = p.issues.length;
      return p;
    }
  }

  // name derivation (never from an unvalidated path; reject slash-bearing labels).
  let name: string;
  const customLabel = safeProjectLabel(entry.label);
  if (customLabel) {
    name = customLabel;
  } else if (entry.projectRootConfigured && entry.projectRootRaw && validRawPath(entry.projectRootRaw)) {
    name = safeLabel(basename(projectRootAbs!)) ?? 'Project';
  } else if (entry.tasksDirRaw !== null && validRawPath(entry.tasksDirRaw)) {
    name = safeLabel(basename(tasksDirAbs)) ?? 'Project';
  } else {
    name = 'Project';
  }

  // Read top-level entries only (never recurse).
  let dirents: Dirent[];
  try {
    dirents = (await readdir(tasksDirPath, { withFileTypes: true })) as Dirent[];
  } catch {
    const p = base('unreadable', name);
    p.issues.push(issue('unreadable-folder', 'error', 'Tasks directory is unreadable'));
    p.stats.issueCount = p.issues.length;
    return p;
  }
  dirents.sort((a, b) => compareStr(a.name, b.name));
  if (dirents.length > L.maxEntriesPerDir) {
    stats.limited = true;
    dirents = dirents.slice(0, L.maxEntriesPerDir);
  }

  const tasks: TaskRecord[] = [];
  const missionIdsByTask = new Map<string, string[]>();
  const seenIds = new Set<string>();
  let taskFileCount = 0;

  for (const entry2 of dirents) {
    if (!entry2.name.endsWith('.json')) {
      stats.ignoredFiles++;
      continue;
    }
    if (entry2.isSymbolicLink()) {
      issues.push(issue('symlink-rejected', 'error', 'Symbolic link rejected', { file: safeFileBase(entry2.name) }));
      continue;
    }
    if (!entry2.isFile()) {
      issues.push(issue('unreadable-file', 'error', 'Task file is not a regular file', { file: safeFileBase(entry2.name) }));
      continue;
    }
    const filePath = join(tasksDirPath, entry2.name);
    const st = await lstat(filePath).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      issues.push(issue('unreadable-file', 'error', 'Task file is not a regular file', { file: safeFileBase(entry2.name) }));
      continue;
    }
    const fileReal = await realpathSafe(filePath);
    if (!fileReal || !isInsideOrEqual(fileReal, tasksDirPath)) {
      issues.push(issue('symlink-rejected', 'error', 'Symbolic link rejected', { file: safeFileBase(entry2.name) }));
      continue;
    }
    stats.filesScanned++;
    if (st.size > L.maxTaskFileBytes) {
      issues.push(issue('file-too-large', 'error', 'Task file exceeds the size limit', { file: safeFileBase(entry2.name) }));
      continue;
    }
    if (taskFileCount >= L.maxTaskFilesPerProject) {
      stats.limited = true;
      issues.push(issue('file-limit-exceeded', 'error', 'Too many task files in project', { file: safeFileBase(entry2.name) }));
      continue;
    }
    if (stats.bytesRead + st.size > L.maxProjectBytes) {
      stats.limited = true;
      issues.push(issue('byte-budget-exceeded', 'error', 'Project task byte budget exceeded', { file: safeFileBase(entry2.name) }));
      continue;
    }
    const text = await readJsonFile(filePath, L.maxTaskFileBytes);
    if (text === null) {
      issues.push(issue('unreadable-file', 'error', 'Task file could not be read', { file: safeFileBase(entry2.name) }));
      continue;
    }
    stats.bytesRead += st.size;
    taskFileCount++;

    const parsed = parseTaskFile(text, entry2.name);
    issues.push(...parsed.issues);
    if (!parsed.task) {
      stats.malformedFiles++;
      continue;
    }
    if (seenIds.has(parsed.task.id)) {
      issues.push(
        issue('duplicate-task-id', 'error', 'Duplicate task id', {
          file: parsed.task.fileName,
          taskId: parsed.task.id,
        }),
      );
      continue;
    }
    seenIds.add(parsed.task.id);
    tasks.push(parsed.task);
    missionIdsByTask.set(parsed.task.id, parsed.missionIds);
  }

  const analysis = analyzeProjectTaskGraph(tasks);
  issues.push(...analysis.issues);

  stats.tasksLoaded = analysis.tasks.length;
  stats.blockedTasks = analysis.tasks.filter((t) => t.blocking.isBlocked).length;
  stats.missingDependencies = analysis.tasks.reduce((n, t) => n + t.missingDependsOn.length, 0);

  const cappedIssues = issues.slice(0, L.maxIssuesPerProject);
  if (issues.length > L.maxIssuesPerProject) stats.limited = true;
  stats.issueCount = cappedIssues.length;

  return {
    id: '',
    name,
    projectRootConfigured: entry.projectRootConfigured,
    tasksDirExplicit: entry.tasksDirExplicit,
    status: projectStatus(analysis.graph, issues),
    tasks: analysis.tasks,
    graph: analysis.graph,
    issues: cappedIssues,
    stats,
    missionCorrelation: emptyCorrelation(
      entry.projectRootConfigured ? 'no-project-missions' : 'project-root-not-configured',
    ),
    _canonicalRoot: canonicalRoot,
    _tasksDirPath: tasksDirPath,
    _missionIdsByTask: missionIdsByTask,
  };
}

async function resolvePairableDir(rawPath: string): Promise<string | null> {
  if (!validRawPath(rawPath)) return null;
  const abs = resolve(rawPath);
  const st = await lstat(abs).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  return realpathSafe(abs);
}

export async function loadTaskProjects(input: TaskProjectsInput = {}): Promise<InternalTaskProjects> {
  const L = TASK_LIMITS;
  const projectRoots = [...(input.projectRoots ?? [])];
  const tasksDirs = [...(input.tasksDirs ?? [])];
  const structured = [...(input.projects ?? [])];
  const configured = projectRoots.length + tasksDirs.length + structured.length > 0;
  if (!configured) {
    return { configured: false, projects: [], limits: { ...L }, limited: false };
  }

  const rootEntries: { raw: string; canonical: string | null }[] = [];
  for (const r of projectRoots) {
    rootEntries.push({ raw: r, canonical: await resolvePairableDir(r) });
  }

  const entries: SourceEntry[] = [];
  const pairedRoots = new Set<string>();
  for (const t of tasksDirs) {
    const canonical = await resolvePairableDir(t);
    let best: (typeof rootEntries)[number] | null = null;
    if (canonical) {
      for (const pr of rootEntries) {
        const pc = pr.canonical;
        if (pc && isInsideOrEqual(canonical, pc) && (!best || (best.canonical !== null && pc.length > best.canonical.length))) {
          best = pr;
        }
      }
    }
    if (best) {
      pairedRoots.add(best.raw);
      entries.push({
        projectRootRaw: best.raw,
        tasksDirRaw: t,
        label: null,
        projectRootConfigured: true,
        tasksDirExplicit: true,
      });
    } else {
      entries.push({ projectRootRaw: null, tasksDirRaw: t, label: null, projectRootConfigured: false, tasksDirExplicit: true });
    }
  }

  for (const pr of rootEntries) {
    if (!pairedRoots.has(pr.raw)) {
      entries.push({ projectRootRaw: pr.raw, tasksDirRaw: null, label: null, projectRootConfigured: true, tasksDirExplicit: false });
    }
  }

  for (const p of structured) {
    entries.push({
      projectRootRaw: p.projectRoot ?? null,
      tasksDirRaw: p.tasksDir ?? null,
      label: p.label ?? null,
      projectRootConfigured: Boolean(p.projectRoot),
      tasksDirExplicit: Boolean(p.tasksDir),
    });
  }

  const limited = entries.length > L.maxProjects;
  const resolved: InternalTaskProject[] = [];
  for (const e of entries.slice(0, L.maxProjects)) {
    resolved.push(await resolveEntry(e));
  }

  // Deduplicate canonical (root, tasksDir) pairs deterministically.
  const seenPairs = new Set<string>();
  const deduped = resolved.filter((p) => {
    if (p._tasksDirPath === null) return true; // keep distinct error states (missing/invalid/unreadable)
    const key = `${p._canonicalRoot ?? ''}\0${p._tasksDirPath}`;
    if (seenPairs.has(key)) return false;
    seenPairs.add(key);
    return true;
  });

  // Deterministic ordering by canonical root then tasks dir.
  deduped.sort((a, b) => compareStr(a._canonicalRoot ?? '', b._canonicalRoot ?? '') || compareStr(a._tasksDirPath ?? '', b._tasksDirPath ?? ''));

  // Opaque ids + basename disambiguation.
  const nameCounts = new Map<string, number>();
  deduped.forEach((p, i) => {
    const base = p.name;
    const count = nameCounts.get(base) ?? 0;
    nameCounts.set(base, count + 1);
    p.id = `proj-${i + 1}`;
    if (count > 0) p.name = `${base} (${count + 1})`;
  });

  return { configured: true, projects: deduped, limits: { ...L }, limited };
}

export interface MissionTaskEvidenceEntry {
  taskId: string;
  evidence: MissionCorrelationEvidence[];
}

export function extractMissionTaskEvidence(raw: unknown): MissionTaskEvidenceEntry[] {
  if (!isObject(raw)) return [];
  const map = new Map<string, Set<MissionCorrelationEvidence>>();
  const add = (taskId: string, ev: MissionCorrelationEvidence): void => {
    if (!TASK_ID_RE.test(taskId)) return;
    const set = map.get(taskId) ?? new Set();
    set.add(ev);
    map.set(taskId, set);
  };
  if (typeof raw.taskId === 'string' && TASK_ID_RE.test(raw.taskId)) add(raw.taskId, 'mission-task-id');
  if (Array.isArray(raw.taskIds)) {
    for (const x of raw.taskIds.slice(0, MAX_MISSION_IDS)) {
      if (typeof x === 'string' && TASK_ID_RE.test(x)) add(x, 'mission-task-ids');
    }
  }
  if (Array.isArray(raw.labels)) {
    for (const l of raw.labels.slice(0, 64)) {
      if (typeof l !== 'string') continue;
      const m = /^task:([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(l);
      if (m) add(m[1], 'mission-label');
      else if (TICKET_RE.test(l)) add(l, 'mission-label');
    }
  }
  return [...map]
    .map(([taskId, ev]) => ({ taskId, evidence: [...ev].sort(compareStr) }))
    .sort((a, b) => compareStr(a.taskId, b.taskId));
}

export interface MissionCorrelationSource {
  id: string;
  status: string;
  runCount: number;
  liveRunCount: number;
  record: unknown;
  projectRoots: string[];
}

export async function correlateProjectMissions(
  projects: InternalTaskProject[],
  missions: MissionCorrelationSource[],
): Promise<void> {
  const noProject = emptyCorrelation('no-project-missions');
  const noRoot = emptyCorrelation('project-root-not-configured');

  for (const p of projects) {
    if (!p.projectRootConfigured || !p._canonicalRoot) {
      p.missionCorrelation = { ...noRoot };
    }
  }

  if (!missions.length) {
    for (const p of projects) {
      if (p.projectRootConfigured && p._canonicalRoot) p.missionCorrelation = { ...noProject };
    }
    return;
  }

  const configured = projects.filter((p) => p.projectRootConfigured && p._canonicalRoot);
  // Deepest canonical project root owns a directory; multiple explicit --tasks-dir entries under
  // that exact same canonical root share ownership of that root's missions.
  const distinctRoots = [...new Set(configured.map((p) => p._canonicalRoot!))].sort(
    (a, b) => b.length - a.length,
  );
  const findOwnerRoot = (dir: string): string | null => {
    for (const root of distinctRoots) if (isInsideOrEqual(dir, root)) return root;
    return null;
  };

  const missionOwnerRoot = new Map<string, string | null>();
  for (const m of missions) {
    const rec = isObject(m.record) ? m.record : null;
    const rawCwd = rec && typeof rec.cwd === 'string' && rec.cwd.trim() ? rec.cwd : null;
    const cwd = rawCwd ? await realpathSafe(rawCwd) : null;
    // An unresolvable non-empty mission.cwd fails closed rather than falling back to pointer paths.
    if (rawCwd !== null && cwd === null) {
      missionOwnerRoot.set(m.id, null);
      continue;
    }
    const rawPointers = m.projectRoots.filter((pr) => typeof pr === 'string' && pr.trim().length > 0);
    const pointerOwnerRoots: Array<string | null> = [];
    for (const pr of rawPointers) {
      const rp = await realpathSafe(pr);
      pointerOwnerRoots.push(rp ? findOwnerRoot(rp) : null);
    }
    const distinctPointer = new Set(pointerOwnerRoots);
    if (distinctPointer.size > 1) {
      missionOwnerRoot.set(m.id, null);
      continue;
    }
    const cwdOwnerRoot = cwd ? findOwnerRoot(cwd) : null;
    const pointerOwnerRoot = rawPointers.length ? pointerOwnerRoots[0] : null;
    if (rawCwd !== null && rawPointers.length > 0 && cwdOwnerRoot !== pointerOwnerRoot) {
      missionOwnerRoot.set(m.id, null);
      continue;
    }
    missionOwnerRoot.set(m.id, rawCwd !== null ? cwdOwnerRoot : pointerOwnerRoot);
  }

  for (const p of configured) {
    const sameProject = missions.filter((m) => missionOwnerRoot.get(m.id) === p._canonicalRoot);
    const missionIds = new Set(sameProject.map((m) => m.id));
    const missionById = new Map(sameProject.map((m) => [m.id, m]));
    const evidenceByMission = new Map(
      sameProject.map((m) => [m.id, extractMissionTaskEvidence(m.record)] as const),
    );

    let correlatedTaskCount = 0;
    const correlatedMissionIds = new Set<string>();

    for (const task of p.tasks) {
      const links = new Map<string, Set<MissionCorrelationEvidence>>();
      const addLink = (missionId: string, ev: MissionCorrelationEvidence): void => {
        const set = links.get(missionId) ?? new Set();
        set.add(ev);
        links.set(missionId, set);
      };
      for (const m of sameProject) {
        for (const e of evidenceByMission.get(m.id) ?? []) {
          if (e.taskId === task.id) for (const ev of e.evidence) addLink(m.id, ev);
        }
      }
      for (const mid of p._missionIdsByTask.get(task.id) ?? []) {
        if (missionIds.has(mid)) addLink(mid, 'task-mission-id');
      }
      task.correlatedMissions = [...links]
        .map(([missionId, ev]): CorrelatedMissionLink => ({
          missionId,
          missionStatus: missionById.get(missionId)?.status ?? 'unknown',
          liveRunCount: missionById.get(missionId)?.liveRunCount ?? 0,
          runCount: missionById.get(missionId)?.runCount ?? 0,
          evidence: [...ev].sort(compareStr),
        }))
        .sort((a, b) => compareStr(a.missionId, b.missionId));
      if (task.correlatedMissions.length) {
        correlatedTaskCount++;
        for (const l of task.correlatedMissions) correlatedMissionIds.add(l.missionId);
      }
    }

    const uncorrelated = sameProject
      .filter((m) => !correlatedMissionIds.has(m.id))
      .map((m) => m.id)
      .sort(compareStr);

    p.missionCorrelation = {
      status:
        correlatedMissionIds.size > 0
          ? 'correlated'
          : sameProject.length > 0
            ? 'no-explicit-evidence'
            : 'no-project-missions',
      sameProjectMissionCount: sameProject.length,
      correlatedMissionCount: correlatedMissionIds.size,
      correlatedTaskCount,
      uncorrelatedMissionIds: uncorrelated.slice(0, 50),
    };
  }
}

export function toPublicProjects(projects: InternalTaskProject[]): TaskProjectRecord[] {
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    projectRootConfigured: p.projectRootConfigured,
    tasksDirExplicit: p.tasksDirExplicit,
    status: p.status,
    tasks: p.tasks,
    graph: p.graph,
    issues: p.issues,
    stats: p.stats,
    missionCorrelation: p.missionCorrelation,
  }));
}
