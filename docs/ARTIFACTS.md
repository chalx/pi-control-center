# Verified artifact contract: pi-subagents 0.90.0

What Pi Control Center v0.1 reads from local pi-subagents async-run artifacts, and what it deliberately withholds. Verified for Pi 1.10.0 and pi-subagents 0.90.0 (`lifecycleArtifactVersion` 3) on macOS as part of PCC-001.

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
  mission.json, process-terminal*.json, run-fanout-budget.json, runner.*.log, control/   not read
```

- Roots are directories named `pi-subagents-*` directly under the OS temporary directory, each with an `async-subagent-runs` child. One root was found on the verification machine and matched the path reported by `subagent({ action: "doctor" })`.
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

## Withheld by design

Never read into a snapshot, even though the artifacts contain them:

- Paths: `cwd` beyond its basename, `sessionId` (the parent session file path), `sessionFile`, `transcriptPath`, `artifactsDir`, `sessionDir`, `outputFile`.
- Text: `steps[0].description`, `label`, `sessionName`, `recentTools`, `recentOutput`; event `message`, `args`, `result`, `partialResult`, `toolResults`, control and steer notices.
- Launch internals: `launchContractDigest`, `launchResolvedExtensions`, `runFanoutBudget`, `processTerminal`, `acceptance`, cost fields.

Model and agent identifiers can still reveal project information. Run this only on a trusted local machine.

## Diagnostics

`diagnostics` reports `roots`, `scanned` (directories looked at), `unreadable` (a `status.json` exists but cannot be used), `statusless` (no `status.json`) and `limited` (a scan bound was reached: more than 5000 directories or 250 runs kept).

## Unknowns and limits

- Why 44 of 88 directories had no `status.json` (reservation, workflow root or retention leftover) is unknown.
- Other modes (chains, parallel, workflow roots) were not observed. Whether they add top-level `durationMs`, `model`, `workflowGraph`, `results` or `children` is unverified.
- `paused`, `queued` and `waiting` states were never observed.
- Workflow children carry `parentWorkflowRunId` and `workflowKey`. They are not correlated in v0.1 and no dependency between separate runs is inferred.
- No sanitized session identifier exists in v0.1; run-to-session correlation is deferred.
- Token totals can double-count nested or aggregate runs and are not billing figures. Cost fields are not exposed.
- Runs live in a temporary directory and can expire. There is no persistent history.
- Unknown keys are ignored. An event type that is not listed above is still shown by its type name; only the time, tool and state values above are taken from it, never a payload field. A value whose shape does not match the contract is dropped, never guessed.
