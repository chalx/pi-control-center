# Verified artifact contract: pi-subagents 0.90.0

What Pi Control Center reads from local pi-subagents artifacts, parent Pi sessions and mission records, and what it deliberately withholds. Verified for Pi 1.10.0 and pi-subagents 0.90.0 (`lifecycleArtifactVersion` 3) on macOS. The v0.1 run contract is the first part; [contractVersion 2](#contractversion-2-pcc-002) (PCC-002) adds sessions, missions, goals, the incremental index and the local history.

## How this was verified

- Structure-only inspection of real artifacts on one machine: 88 run directories, 44 with a `status.json`. Only key names, value types and lifecycle enumerations (state, status, model, thinking, event type) were recorded. No prompt, tool argument, tool result, output text or path was copied into this repository.
- Six real async children (three Z.AI, three Ollama) were observed live through the collector while starting, updating and finishing.
- Cross-checked against the observability documentation shipped with the installed package. Where the documentation and the artifacts differ, the artifacts win and the difference is listed under [Unknowns](#unknowns-and-limits).
- Sanitized fixtures in `test/fixtures/v3/` mirror these shapes with invented values.

## Discovery

```text
<tmpdir>/pi-subagents-<scope>/async-subagent-runs/<runId>/
  status.json          read (≤ 1 MiB)
  events.jsonl         last 64 KiB read
  output-<n>.log       not read
  subagent-log-<id>.md not read
  mission.json          read in contractVersion 2 (at most 64 KiB) as a pointer to the mission record
  process-terminal*.json, run-fanout-budget.json, runner.*.log, control/   not read
```

- Roots are directories named `pi-subagents-*` directly under the OS temporary directory, each with an `async-subagent-runs` child. One root was found on the verification machine and matched the path reported by `subagent({ action: "doctor" })`. The temp-directory listing is filtered by the `pi-subagents-*` name before the 3000-entry cap is applied, so unrelated entries cannot hide a root (PCC-008).
- A run directory is recognised by its `status.json`. Directories without one are skipped and counted in `diagnostics.statusless`. They held `control/`, `result-*`, a `workflow-result.json`, or cache-style entries; their origin is not inferred.
- A `status.json` that is not a regular file (a symbolic link, a FIFO, a directory) is never opened and is counted in `diagnostics.unreadable`, as are oversized files and unparsable or invalid content.

## `status.json`

All 44 inspected files had `mode: "single"`, exactly one step, and no top-level `durationMs`, `model`, `requestedModel`, `thinking`, `agent`, `workflowGraph`, `results` or `children`.

| Normalized field | Source in the artifact | Null when |
| --- | --- | --- |
| `id` | `runId` (equal to the directory name), else `id`, else the directory name, taken in that order without skipping a present value | the first present value is not a safe identifier; the run is then counted `unreadable` |
| `agent` | `steps[0].agent` | missing (`Unknown agent`) |
| `model` | `steps[0].resolvedModel` as `provider/model`, the pair recorded on the child's latest reply. Before that reply: `steps[0].model`, which holds the launch form `provider/model:thinking` | none is a safe label |
| `thinking` | `steps[0].thinking` (`off`, `medium`, `high`, `max`) | absent, as in older artifacts |
| `project` | basename of `cwd` | missing (`Unknown project`) |
| `state` | `state`: `complete`, `failed`, `stopped`, `running` observed, mapped to `completed`, `failed`, `stopped`, `running` | unmapped value (`unknown`) |
| `startedAt`, `updatedAt`, `endedAt` | `startedAt`, `lastUpdate`, `endedAt`, epoch milliseconds | absent; `endedAt` is absent while running |
| `durationMs` | `steps[0].durationMs`, written once the step ends. A top-level `durationMs` is accepted if a future version writes one | running, or absent |
| `tokens` | `totalTokens.total`; the object also carries `input`, `output`, `window`, `windowPeak`. A numeric `totalTokens`, `usage.totalTokens` or `steps[0].tokens.total` is accepted | absent |
| `toolCount`, `turnCount` | same names at the top level | absent; `toolCount` is absent before the first tool call |
| `stepCount` | `steps.length` | never |
| `graph` | `workflowGraph` | never observed in a single-run `status.json`, so always null today; nothing is inferred |
| `sessionId` | kept only when it is a safe identifier; in v3 artifacts it is the parent session file path | not a safe identifier, which is the case for every v3 artifact seen; see below |
| `stale` | derived: `running` and `lastUpdate` older than 120 seconds | never |

The state table also maps documented but unobserved names (`queued`, `pending`, `waiting` to `waiting`; `paused`, `blocked` to `paused`; `cancelled`, `canceled` to `stopped`; `success`, `succeeded` to `completed`; `error` to `failed`). A stale artifact is reported, never turned into a stopped state: process exit is proven only by pi-subagents' own `process-terminal.json`, which this collector does not read.

## `events.jsonl`

One JSON object per line. Only four values are taken from each event:

| Event field | Source | Null when |
| --- | --- | --- |
| `type` | `type` (`event` and `eventType` accepted) | missing or unsafe |
| `at` | `timestamp`, `at`, `time`, `ts`, `observedAt`, epoch milliseconds | none present, as on `subagent.control` |
| `tool` | `toolName` or `tool.name` | not a tool event |
| `state` | `state`, or `status` on `subagent.run.completed` (`complete`, `failed`, `stopped`) | not present |

- Wrapper events (`subagent.*`) carry `ts`. Child session events (`agent_start`, `turn_start`, `message_start`, `message_end`, `tool_execution_start`, `tool_execution_end`, `tool_execution_update`, `turn_end`, `agent_end`, `agent_settled`, `queue_update`, `session_info_changed`, `compaction_start`, `compaction_end`, `auto_retry_start`, `auto_retry_end`, `entry_appended`) carry `observedAt`.
- Lifecycle types observed: `subagent.run.started`, `subagent.step.started`, `subagent.step.completed`, `subagent.step.failed`, `subagent.step.stopped`, `subagent.run.completed`, `subagent.run.stopped`, `subagent.run.timed_out`, `subagent.run.process_terminal`, plus `subagent.steer.*`, `subagent.steering.notice` and `subagent.control`. `subagent.run.completed` is the terminal event for every outcome.
- Bounded reading: the last 64 KiB are read, the first (possibly partial) line of that tail is dropped, the last 400 lines are parsed and the last 80 are kept.
- Event files observed ranged from 25 lines to more than 3 MB.

## Withheld by design (v0.1)

Never read into a snapshot, even though the artifacts contain them:

- Paths: `cwd` beyond its basename, `sessionId` (the parent session file path), `sessionFile`, `transcriptPath`, `artifactsDir`, `sessionDir`, `outputFile`.
- Text: `steps[0].description`, `label`, `sessionName`, `recentTools`, `recentOutput`; event `message`, `args`, `result`, `partialResult`, `toolResults`, control and steer notices.
- Launch internals: `launchContractDigest`, `launchResolvedExtensions`, `runFanoutBudget`, `processTerminal`, `acceptance`, cost fields.

Model and agent identifiers can still reveal project information. Run this only on a trusted local machine.

In contractVersion 2 a run additionally exposes the top-level `processTerminal` projection, the acceptance `status`, `evidenceStatus` and counts, the token breakdown and the provider-reported cost, and the indexer reads the run-directory `mission.json`, session headers and, with `--session-scan`, session entries. Everything else above stays withheld.

## Diagnostics

`diagnostics` reports `roots`, `scanned` (directories looked at), `unreadable` (a `status.json` exists but cannot be used), `statusless` (no `status.json`) and `limited` (a scan bound was reached: more than 5000 directories or 250 runs kept). PCC-008 adds two path-free fields: `discovery` (`configured`: roots were passed with `--root` and the temp directory was not listed; `roots-found`: default discovery found at least one `pi-subagents-*` directory directly below the OS temp directory; `no-roots`: the temp directory was listed completely and held none; `temp-unreadable`: the temp directory is missing, is not a directory or cannot be listed, and the error is never exposed; `demo`: demo mode never lists a directory) and `truncatedListings` (how many directory listings in this update were cut by the 3000-entry cap: one for the temp-level listing when more than 3000 `pi-subagents-*` directories exist, plus one per run root holding more than 3000 run directories; entries beyond the cap, in name order, are not examined).

## Unknowns and limits

- Why 44 of 88 directories had no `status.json` (reservation, workflow root or retention leftover) is unknown.
- Other modes (chains, parallel, workflow roots) were not observed. Whether they add top-level `durationMs`, `model`, `workflowGraph`, `results` or `children` is unverified.
- `paused`, `queued` and `waiting` states were never observed.
- Workflow children carry `parentWorkflowRunId` and `workflowKey`. They are not correlated in v0.1 and no dependency between separate runs is inferred.
- No sanitized session identifier exists in v0.1; run-to-session correlation is deferred.
- Token totals can double-count nested or aggregate runs and are not billing figures. Cost fields are not exposed.
- Runs live in a temporary directory and can expire. There is no persistent history.
- Unknown keys are ignored. An event type that is not listed above is still shown by its type name; only the time, tool and state values above are taken from it, never a payload field. A value whose shape does not match the contract is dropped, never guessed.

## contractVersion 2 (PCC-002)

`/api/snapshot` is produced by the incremental indexer and carries `contractVersion: 2`. The change is additive: every v0.1 field of `runs[]` and `diagnostics` keeps its name and meaning, and `sessions`, `missions`, `goals` and `index` are added. The server adds a `history` summary when history is enabled (`{enabled, recordCount, runCount, missingRunCount, retained}` or `{enabled: false, error}`); the indexer itself omits that key. Verified for the same versions by a second structure-only inspection (112 run directories, 68 `status.json`, 66 run-directory `mission.json` pointers, 14 mission records for this project, 3 parent session files) and by observing live updates. The live snapshot is read-only; the only file the server writes is its own history (below). PCC-008 adds `discovery` and `truncatedListings` to `diagnostics` under the same additive rule; `IndexerOptions.tempDir` / `ServerOptions.tempDir` exist for tests and embedding callers only and have no CLI flag or environment variable.

### Correlation: explicit identifiers only

| Link | Source | Rule |
| --- | --- | --- |
| run -> parent run | `parentWorkflowRunId` (top level, else `steps[0]`) | `parentRunId` when it is a safe identifier. `parentPresent` says whether that id is in this snapshot; a parent that expired is reported with reason `parent-not-in-live-set`, never inferred |
| run -> children | `workflowChildren.children[].runId` | `children[]` with `present` per id; no edge is drawn between separate runs |
| run -> mission | run-directory `mission.json` (`missionId`, `missionDir`) | the record `<missionDir>/<missionId>.json` is opened only when it resolves inside the missions root; otherwise the run keeps `missionId` and a reason |
| run -> session | `status.sessionId` (the parent session file path) | `sessionId` is the uuid segment of a `<timestamp>_<uuid>.jsonl` basename, or a value that is already a safe identifier; the path is withheld. A value of any other form is `null` with `session-id-not-uuid-form` |
| child session -> session | child session header `parentSession` | read from `steps[0].sessionFile` only under the sessions root; it must name the same session as `status.sessionId`, or `session-link-mismatch` is reported |
| goal -> session | `custom` entries with `customType: "goal-state"` | latest entry per `goalId`; only with `--session-scan` |

`graph` is unchanged and stays `null` on every real run: no real `status.json` carries `workflowGraph`.

### Run fields added

| Field | Source | Null when |
| --- | --- | --- |
| `parentRunId`, `workflowKey` | see above | absent |
| `parentPresent` | derived from the snapshot | no `parentRunId` |
| `children[]` | `workflowChildren.children[]` | never; `[]` when there are none |
| `childSessionParentId` | child session header | no child session file, or it is outside the sessions root, unreadable, or its header is not a session header |
| `missionId` | run-directory `mission.json` | no pointer |
| `reasons` | `{parent, mission, session, childSession}` | a non-null value explains the missing related record |
| `processTerminal` | top-level `processTerminal`: `state` (`observed`, `pending`, `unknown`), runner `exitCode`, `observedAt` | absent |
| `acceptance` | `steps[0].acceptance`: `status` (`attested`, `verified`, `not-required`, `rejected`), `evidenceStatus`, `criteriaCount`, `runtimeCheckCount`, `verifyRunCount` | absent |
| `exitCode`, `timedOut` | `steps[0].exitCode`; `timedOut` (top level, else step) | absent; booleans are never coerced |
| `tokenBreakdown`, `cost` | `totalTokens {input, output, window, windowPeak}`, `totalCost {costUsd, inputTokens, outputTokens}` | absent; the cost is what the provider reported, not a billing figure |
| `eventCounts`, `eventsIndexed`, `invalidEvents`, `oversizeEvents`, `eventsTruncated` | the incremental event index | never; defaults are `{}`, `0`, `0`, `0`, `false` |
| `summary` | `steps[0].description` (`task`), `label` | see Summaries |

`sessionId` is the one v0.1 field whose population rule changed: besides a value that is already a safe identifier, the uuid of a Pi session file name is accepted. Both v0.1 fixture assertions (`sessionId === null` for non-uuid names) still hold.

### Incremental indexing

- `status.json` is re-read only when its size or modification time changes; a same-size rewrite inside one modification-time tick is missed until the next write.
- `events.jsonl` is read from a per-run byte offset. A file larger than 64 KiB is first indexed from its last 64 KiB (`eventsTruncated: true`: counts cover that window and later growth), a smaller one from its start. At most one chunk of 1 MiB per run and 4 MiB in total per update is read (runs are served most recently updated first, and the opt-in session scan shares the same budget), so a backlog is caught up over successive updates (`index.limited`). A file that shrank is re-indexed from its new start and counted in `index.truncations`.
- Only complete lines are decoded, split on bytes. A line without a usable `type` is counted in `invalidEvents`; a line longer than 1 MiB (none was observed; the largest seen is 260 KB) is skipped and counted in `oversizeEvents`. Duplicate lines count as written.
- A run directory that disappears, or loses its `status.json`, leaves `runs` and is listed in `index.missing` with its last observed state and time. A stale run keeps `state: "running"` with `stale: true`.
- The same run id in two directories is one run; the first seen wins unless the other has a strictly newer `updatedAt` (`index.runsDuplicated`). A duplicate directory that lost keeps its state and is not re-read while its files are unchanged.
- `index` holds per-update counters (`statusReads`, `pointerReads`, `headerReads`, `recordReads`, `eventBytesRead`, `sessionBytesRead`, `truncations`), so an update that reads nothing reports zeros. Real artifacts: the second update after a quiet period reads 0 bytes.

### Sessions

`sessions[]` has one entry per distinct session key among live runs: `id`, `startedAt` and `project` from the session header (the header line, at most 64 KiB, read only when the file resolves inside the sessions root), `parentSessionId`, `runIds`, `runCount`, `firstRunAt`, `lastRunAt`, `accessible` and `scan`. By default nothing else is read. With `--session-scan` the file is indexed incrementally (one chunk of 256 KiB per session per update, lines up to 4 MiB) into counts and allowlisted metadata only: `entryCounts` by entry `type`, `customTypeCounts`, `messageRoles`, the last 20 `modelChanges` (`provider/modelId`, time), the latest `thinkingLevel` and `lastEntryAt`. Message content, tool calls and custom payloads are never returned. A session whose header line is not a valid session header is read again (at most 64 KiB) on every update until it parses. `accessible` says whether the header could be read; `scan` reports the opt-in scan (`enabled`, `bytesRead`, `bytesTotal`, `complete`, `skippedLines`, `invalidLines`); `goalIds` lists the goals seen in the session.

The sessions directory name encoding was not reproduced by inspection; the application never derives a session path from the project layout.

### Goals

`goals[]` (only with `--session-scan`) holds one entry per `goalId` seen in `goal-state` custom entries, the latest entry winning: `sessionId`, `goalId`, `slug` (kept only in strict kebab-case of at most 64 characters, since an agent writes it; any other shape is `null`), `status`, `phase`, `tokensUsed`, `budget` (the token budget when one is recorded), `timeStartedAt`, `criterionCount` and `summary`. Real parent sessions showed the states `active` and `complete` and no recorded budget.

### Missions

`missions[]` holds one entry per distinct mission pointed at by live runs whose record was read: `id`, `status`, `project`, `createdAt`, `updatedAt`, `runIds`, `runCount`, `workflowChildCount`, `decisionCount`, `receiptCount`, `artifactCount`, `usageTokens` (sum over distinct run ids, `null` when no run reports usage), `record: "present"`, `liveRunIds` and `summary`. Only `completed` records were observed; the other documented statuses are passed through as labels. Decisions, receipts and artifacts are counted, not read.

### Summaries (opt-in)

Run `task`/`label`, mission `title`/`objective`/`summary` and goal `objective`/`criteria` are text. Without `--summaries` every summary is `{status: "withheld", reason: "summaries-disabled"}`. With it each field passes `redact()`: control characters, then URLs, paths (known roots, `~/`, Windows drives, any token with two or more slashes), secret assignments (`API_KEY=…`, `token: …`), token shapes (`sk-…`, `ghp_…`, JWTs), e-mail addresses, long mixed tokens; whitespace is normalized, at most 6 lines and 280 characters are kept with an ellipsis. A field with no source text is `unavailable`. Status is never derived from text. Enum-shaped values (`status`, `phase`, `evidenceStatus`, `customType`) are kept only as identifiers: letters, digits, `_ . : -`, at most 64 characters.

### History

With a data directory (the CLI default is `~/.pi-control-center`; `--data-dir` overrides) the server appends `history.jsonl` there: one record per run when a trigger field changes (`state`, `stale`, `model`, `thinking`, `endedAt`, `stepCount`, `acceptance`, `parentRunId`, `workflowKey`, `sessionId`, `missionId`, `artifact`) and one `artifact: "missing"` record when a run's artifacts vanish. Tokens, tool calls, turns and duration are carried along but never trigger a record. The record keys are fixed (`HISTORY_FIELDS`); no event, path or text is ever written, also not with `--summaries`. Retention runs when the file is opened, at least once per hour while recording and whenever the record cap is passed: it removes the samples of runs last seen more than `--retention-days` days ago (1 to 3650, default 30) and then keeps the newest `--history-max-records` records (100 to 1,000,000, default 20000), rewriting the file atomically; the data directory is created when the server starts outside demo mode, so an unusable location is reported at startup; a torn trailing line is healed when the file is opened. `GET /api/history` returns the per-run view (first and last seen, state transitions, artifact presence), newest first, at most 250 runs. Demo mode, and any `makeServer()` call without an injected history, never read or write it.

### Local SSE stream (`GET /api/events`, PCC-003)

The Fastify server exposes `GET /api/events` under the exact same loopback-only (`127.0.0.1`), `Host`, `Origin`, `Sec-Fetch-Site`, `GET`-only (`405`), exact-path (`404` on query strings or duplicate slashes), no-CORS, and `no-store` guards as `/api/snapshot` and `/api/history`. It emits `event: snapshot` frames carrying the same allowlisted `contractVersion: 2` snapshot payload (initial snapshot on connect, then only when meaningful snapshot state changes), periodic `event: heartbeat` frames, and sanitized `event: error` frames (`collector-unavailable`) with no paths or stack traces. Active connections are capped (returning `503` above cap), backpressured clients are dropped, demo mode never touches local history, and open streams are closed in Fastify's `preClose` hook so server shutdown resolves cleanly.

### Local task-file project DAG (`Snapshot.taskProjects`, PCC-004)

`Snapshot.taskProjects` is an additive `contractVersion: 2` field populated by the read-only local task-file adapter (`src/server/tasks.ts`, `src/shared/project-graph.ts`) and included in the SSE `snapshotDigest()` so local task-file updates trigger change-only SSE pushes without adding new HTTP routes.

- **Explicit configuration & demo separation**: configured via repeatable `--project-root <dir>` (defaulting to `<projectRoot>/tasks`) and `--tasks-dir <dir>` (paired with the deepest containing `--project-root`, or loaded standalone with `projectRootConfigured: false` and mission correlation disabled). Unconfigured local mode performs zero task-directory reads and reports `{ configured: false, projects: [] }`. `--demo` ignores any configured local task paths and serves labelled synthetic demo task projects only.
- **Bounded, read-only path safety**: raw inputs containing NUL or `..` segments are rejected before path resolution (`path-traversal-rejected`); structured `{ projectRoot, tasksDir }` entries that escape `projectRoot` are rejected (`path-outside-project-root`). Leaf and intra-root path components are checked with `lstat` to reject symbolic links (`symlink-rejected`) while remaining safe under OS-level ancestor symlinks (e.g. macOS `/var -> /private/var`). Top-level `.json` entries only are opened with `O_RDONLY | O_NOFOLLOW` after `lstat` and `realpath` containment checks, under `TASK_LIMITS` caps (`maxProjects: 32`, `maxEntriesPerDir: 500`, `maxTaskFilesPerProject: 250`, `maxTaskFileBytes: 262144`, `maxProjectBytes: 4194304`, `maxDepsPerTask: 64`, `maxIssuesPerProject: 200`, `maxCycleTraces: 16`). Non-`.json` entries are ignored (`ignoredFiles`); non-regular files (e.g. FIFOs) are never opened.
- **Zero raw path leakage & withheld task prose**: canonical roots stay in server memory only; public project records expose deterministic opaque IDs (`proj-1`, ...), safe basenames disambiguated on collision (`name (2)`), safe filenames, and static issue messages. Task `title` passes `redact()` (capped at 160 chars). `acceptance` exposes status counts only and `review` exposes `result` only; `scope`, `nonGoals`, `notes`, `legacyIssue`, acceptance `description`/`evidence`, and review `evidence` are withheld.
- **Honest validation & separate project DAG**: validates `id`, `priority` (`P0..P3`), `status` (`backlog`, `ready`, `in_progress`, `qa`, `review`, `blocked`, `done`, else `unsupported`), explicit `dependsOn`, duplicates, filename/ID mismatches, unknown keys (`unsupportedFields` safe names only), and missing dependencies (never synthesized into fake nodes). Deterministic Kahn + DFS cycle detection runs before ELK (`layoutProjectGraph`), refusing cyclic graphs with canonical cycle traces and flagging blocked tasks with explicit reasons (`explicit-blocked-status`, `unsatisfied-dependency`, `missing-dependency`, `dependency-cycle`, `unsupported-status`).
- **Explicit same-project mission correlation**: correlates live missions to tasks ONLY from allowlisted structured fields (`mission.taskId`, `mission.taskIds`, `mission.labels` matching `task:<ID>` or exact bare ticket ID matching an existing same-project task, and `task.missionId`/`missionIds`) and ONLY when canonical `realpath` ownership matches the same configured `--project-root` (deepest root wins; conflicting `mission.cwd` vs `pointer.projectRoot` fails closed; never matched by basename or free-form text). Real observed pi-subagents 0.90.0 mission records carry no `taskId`/`taskIds` fields today; live same-project missions without explicit labels report `no-explicit-evidence`.

### Execution efficiency telemetry, soft budgets & diagnostics (`Snapshot.efficiency`, PCC-007)

`Snapshot.efficiency` is an additive `contractVersion: 2` field populated by the pure browser-safe efficiency engine (`src/shared/efficiency.ts`), the Node-only artifact extractor (`src/server/efficiency-extractor.ts`), and the bounded read-only soft-budgets loader (`src/server/budgets.ts`), included in the SSE `snapshotDigest()` with zero new HTTP routes. Verified against Pi 1.10.0 and pi-subagents 0.90.0 by a third structure-only inspection (121 real local runs, 1 workflow root + live children, 0 privacy leaks) and sanitized synthetic fixtures (`test/fixtures/efficiency/`).

- **Additional allowlisted `status.json` metadata read (never raw text/paths)**: top-level `mode` (`single` | `workflow`), `revivedFrom`, `timeoutMs`, `deadlineAt`, `lastActivityAt`, `currentTool`, `currentToolStartedAt`, `steering` counts only (`requested`, `delivered`, `failed` — `steering.recent` text stays withheld), `runFanoutBudget`; and `steps[0]` `requestedModel`, `launchModel`, `thinking`, `thinkingCeiling`, `context` (`fresh` | `fork`), `contextLimit`, `resolvedModel` (`{ provider, model }`), `activityState` (`active_long_running` | `needs_attention`), `progressUpdatedAt`.
- **Additional allowlisted `events.jsonl` telemetry extracted incrementally (raw payloads discarded in `onLine`)**:
  - `EventMeta` returned in `run.events[]` keeps its exact 4 keys (`type`, `at`, `tool`, `state`).
  - Assistant `message_start` / `message_end`: interval `[observedAt - durationMs, observedAt]` (or `[message.timestamp, observedAt]`), stream-start latency (`observedAt - message.timestamp`), verified `message.usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `reasoning`, `totalTokens`, provider-reported `cost`), `provider`, `model`, `thinkingLevel`, and bounded `contextGrowthSeries` (at most 64 points).
  - **Honest TTFT & throughput**: pi-subagents 0.90.0 drops `message_update` from `events.jsonl` (0/121 real runs observed with first-token delta events). `ttftMs` therefore stays `null` with `ttftReason: "no-first-token-event-recorded"` (or `"events-truncated"` / `"no-assistant-messages"`) unless an explicit first-token event is recorded; request-to-stream-start latency is reported separately as `streamStartLatencyMs`. `outputTokensPerSec` is computed only over non-truncated verified assistant turns (`verifiedAssistantOutputTokens / verifiedAssistantInferenceMs`).
  - Tool calls (`tool_execution_start`, `tool_execution_update`, `tool_execution_end`): overlapping parallel tool calls are merged via interval union (`activeToolWallMs <= wallTimeMs`) separately from summed durations (`toolExecutionSumMs`) and `maxParallelTools`. Repeated-tool detection hashes `(toolName, depth/byte-bounded canonicalized args)` with SHA-256 and retains only a **16-hex-character prefix** (`argsFingerprint`); raw `args`, `result`, `partialResult`, and `message.content` are immediately discarded and never stored or emitted. Polling counts inspect allowlisted polling tool names / `subagent` read-only status actions in memory only.
  - Retry wait (`auto_retry_start`/`end`), compaction (`compaction_start`/`end`), and `subagent.control` (`event.type` enum only; `message` and `noticeText` withheld). Uncovered spans under truncated, partial, or missing events are attributed explicitly to `unknownMs` (never `idleOrCoordinationMs`).
- **Workflow deduplication & model comparison**: real `mode: "workflow"` roots carry `totalTokens` equal to the sum of their `workflowChildren.children`. Global and task rollups deduplicate covered workflow aggregates (`excludedAggregateRunIds`) and union overlapping run wall intervals (`wallTimeUnionMs <= wallTimeSumMs`). Effective provider/model resolves from `message_end` with fallback to `steps[0].resolvedModel` (never `requestedModel`); launch thinking suffixes (`:high`, `:max`, `:off`, etc.) are stripped when computing `modelChanged` while registry suffixes (`:cloud`) stay intact. Observed quota deltas come from the PCC-005 server-side balance adapter (`Snapshot.quota`: `ok | stale | unavailable | rate-limited | demo`, static reason codes, `checkedAt`, `retryAt`, nullable numbers; `GET https://ollama.com/api/balance` with `Authorization: Bearer $OLLAMA_API_KEY`, 60 s cache, single-flight, 8 s timeout, 429 `Retry-After`; the key is read only by `cli.ts` and never exposed). A `QuotaDeltaSample` is recorded per provider/model group and reading interval when the account-level used% changed between two good readings and a run of that group overlapped the interval; a decrease marks `resetDetected` with withheld deltas; `observedQuotaDelta.available` is true only for groups with a non-reset sample (`observed-quota-delta`), otherwise `quota-adapter-unavailable` or `no-observed-quota-delta` (`demo-synthetic-quota-no-per-run-delta` in demo), always with explicit `attributionUncertain` flags — every shown delta carries at least `account-level-quota-delta` (the interval change can include usage of no indexed run), plus `overlapping-sessions`, `small-sample-size`, `quota-reset-window`, `mixed-or-unreported-model`, `quota-adapter-unavailable`, `demo-synthetic-quota` as applicable. Samples live in memory only (ring of 256), are forgotten on restart, and are shown only while the attributed runs are still present in the scanned run roots.
- **Read-only soft budgets (`--budgets <file>`)**: advisory checkpoints only (`enforced: false`), configurable per task > role > project > default (initial defaults: parent 15k/5m, planner 25k/5m, design 40k/10m, implementation 60k/30m, QA 30k/10m, reviewer 40k/15m; context 32k warn / 64k high). Opened strictly with `O_RDONLY | O_NOFOLLOW` after traversal, symlink, regular-file, and 64 KiB size checks; unknown keys emit static warnings without leaking key names or paths; `--demo` ignores `--budgets`.
- **Recommendations & read-only capability catalog**: grounded in `RUNTIME_CAPABILITIES_CATALOG` verified for Pi 1.10.0 / pi-subagents 0.90.0 (`mutatingActionsSupported: false`). Explicitly distinguishes `supportedToday: true` runtime launch/active capabilities from `supportedToday: false` procedural or Phase 2 items (mid-run model switching, active-child hard token kills, automatic `<= 2` fix/review cycle caps, cross-process Ollama quota enforcement). See `docs/CONTROL_PLANE_DESIGN.md` for the separately approvable Phase 2 proposal.

### Withheld by design in v2

Paths from `mission.json` (`missionDir`, `projectRoot`, `globalIndexDir`) and from mission records (`cwd` beyond its basename, `asyncDir`, `artifact.path`, `ownerSessionId`); session `cwd` beyond its basename; every message, tool call and custom entry payload; goal `objective` and `successCriteria`, run `description`/`label`, mission `title`/`objective`/`summary` unless `--summaries` is on, and then only redacted.

### Unknowns and limits in v2

- Mission `decisions`, `receipts` and non-empty `workflowChildren` were never observed; only their counts are exposed.
- A goal budget was never recorded in the observed entries; `budget` is `null` there.
- Paused or queued sessions, `goal-history` entries and `custom_message` payloads are counted by type only.
- Runs still live in a temporary directory. History preserves the last observed normalized state and marks the artifact `missing`; it does not keep events.
