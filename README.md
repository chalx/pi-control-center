# Pi Control Center

Local, read-only observability for Pi + pi-subagents. TypeScript, React/Vite, Fastify, local SSE, and React Flow + ELK over the verified `contractVersion` 2 data contract; not an orchestration control plane. Node >=22.

## Run

```sh
npm ci
npm run build
npm test          # builds and runs unit + quota suites
npm run test:e2e  # Playwright browser E2E suite on ephemeral localhost ports
npm run demo      # explicit simulated contractVersion 2 fixtures
# or, in a separate terminal:
npm start         # actual local artifact discovery
```

Open http://127.0.0.1:3461. Flags:

- `--root /absolute/path/to/async-subagent-runs` (repeatable) indexes the given async-run roots. By default the collector discovers `pi-subagents-*/async-subagent-runs` directly below Node's OS temporary directory. If no runs appear, inspect the `details.asyncDir` returned by Pi for a known async run and pass its parent directory using `--root`.
- `--port 3462` changes the listener.
- `--demo` serves labelled fixtures only and never reads real artifacts or history.
- `--data-dir <dir>` is where the local history lives (default `~/.pi-control-center`). `--retention-days` (1 to 3650, default 30) and `--history-max-records` (100 to 1,000,000, default 20000) bound it. Retention is applied when the file is opened, at least once per hour while recording, and whenever the record cap is passed.
- `--summaries` opts in to redacted task, mission and goal summary text. Off by default.
- `--session-scan` opts in to indexing parent Pi session files beyond their header line (entry counts, model changes, agent goal metadata). Off by default; without it only the header line of a session is read.
- `--sessions-root <dir>` (default `~/.pi/agent/sessions`) and `--missions-root <dir>` (default `~/.pi/agent/missions`) are the only directories outside the run roots that are read, and only for files that an artifact names inside them.
- `--project-root <dir>` (repeatable) configures explicit local project roots whose `<projectRoot>/tasks` JSON backlog is read strictly read-only into the separate Project DAG view, enabling canonical same-project explicit mission-to-task correlation.
- `--tasks-dir <dir>` (repeatable) configures an explicit local task directory (paired with a matching `--project-root` when strictly inside it, or loaded standalone without inferring a parent root).
- `--budgets <file>` configures an optional read-only JSON soft-budget policy file (per-project, per-role, per-task token, wall-time and context advisory checkpoints; opened bounded with `O_RDONLY | O_NOFOLLOW`; ignored in `--demo` mode; never enforces runtime kills).

No credentials required.

## Included
- Production React/TypeScript + Vite dashboard (`Overview`, `Dependencies`, `Project DAG`, `Sessions`, `Usage`, `Efficiency`, `Settings`) with responsive desktop/tablet/mobile layout, persistent dark/light themes, keyboard navigation (`1`–`7`), and loading/empty/stale/error states.
- Execution DAG (`Dependencies`) rendered with React Flow + deterministic ELK layered layout over explicit recorded `workflowGraph.nodes`/`edges` only. Independent runs, shared sessions, missions, and parent/child IDs are never turned into inferred dependency edges; missing-graph and cyclic-graph states fail closed before layout with offending cycle traces listed.
- Separate Project DAG (`Project DAG`) rendered with React Flow + deterministic ELK layered layout over explicitly configured local JSON task files (`--project-root`, `--tasks-dir`), read top-level only with `O_RDONLY | O_NOFOLLOW`, symlink/traversal rejection, and bounded file/byte caps. Displays blocked tasks, dependency details, honest missing/malformed/unsupported/cyclic diagnostics (refusing cycles before ELK), cross-project isolation without leaking raw local paths, and explicit same-project mission-to-task correlation only from allowlisted structured evidence (`mission.taskId`/`taskIds`/`labels` and `task.missionId`/`missionIds`; never free-form text or basename matching), plus per-task efficiency rollups.
- Execution Efficiency view (`Efficiency`) and Run Inspector `Efficiency` sub-tab (`Activity`, `Details`, `Efficiency`) with verified interval-merged timing & bottleneck breakdowns (inference, parallel tool wall vs sum, retry wait, compaction, idle/coordination, explicit `unknown` for truncated/missing events), honest TTFT unavailability (`no-first-token-event-recorded` when `events.jsonl` omits `message_update`) alongside separate stream-start latency and verified output tokens/sec, workflow-aggregate deduplication, configured vs observed model/thinking separation, inline-SVG context growth chart, model-level outcome/escalation/attribution-uncertainty comparison, read-only soft advisory budgets (`enforced: false`), stall vs active-long-running differentiation, SHA-256 truncated repeated-tool fingerprints (zero raw command text/args), excessive-polling & `>2` fix/review cycle alerts, and capability-grounded advisory recommendations (`mutatingActionsSupported: false`). See [Control-Plane Design](docs/CONTROL_PLANE_DESIGN.md) for the separately approvable Phase 2 proposal.
- Run Inspector (`Activity`, `Details`, and `Efficiency`) with searchable and filterable lifecycle events (text search, type counts, tool filter, tail-truncation banner) and full `contractVersion` 2 metadata (correlation IDs with missing reasons, token breakdown, provider-reported cost, acceptance status, process-terminal proof, opt-in redacted summaries).
- Sessions view rendering correlated parent sessions, mission counts, opt-in goals, and durable local history transitions; Usage view with model/agent/thinking aggregation and honest pending-adapter Ollama quota state; strictly read-only Settings diagnostics view (including local task-project and soft-budget diagnostics with zero interactive controls).
- Fastify local HTTP server with live Server-Sent Events (`GET /api/events`) and automatic `/api/snapshot` polling fallback, exact-path Vite asset allowlist (no wildcard static file traversal), loopback-only `127.0.0.1` binding, Host/Origin/Sec-Fetch-Site checks, GET-only (`405`), no CORS, strict CSP, bounded reads, and symlink-file rejection.
- Versioned contracts (`contractVersion` 2), incremental indexing, and durable local JSONL history with documented retention (`/api/history`). Only allowlisted lifecycle and task metadata is exposed; no raw prompts, tool arguments/results, task prose/evidence, session transcripts, raw local paths, environment or credential files reach the API or browser. Model/agent identifiers and redacted task titles can still reveal project information; run only on a trusted local machine. This is not an OS sandbox.

## Limitations
The artifact contract of the installed pi-subagents 0.90.0 (`lifecycleArtifactVersion` 3) and its location on macOS were verified against Pi 1.10.0 by a structure-only inspection of real artifacts and by observing live async children; the [verified contract](docs/ARTIFACTS.md) lists every field that is read, when it stays null, and what is withheld. Adapter tests use sanitized synthetic fixtures that mirror those shapes (`test/fixtures/`). Points that could not be verified are listed there rather than guessed. The collector does not infer a stopped process from a stale status; it flags a stale artifact. Runs in temp may expire; the durable JSONL history (retained from PCC-002) keeps each run's last observed normalized state and marks the artifact missing. Token sums may double-count nested/aggregate runs and are not billing figures. Real observed pi-subagents 0.90.0 mission records carry no `taskId`/`taskIds` fields today, so live same-project missions without explicit structured labels report `no-explicit-evidence` honestly rather than inferring links from prose. Live Ollama quota (PCC-005) is not yet implemented; no fake data in local mode. No task/control operations.

## Upstream references
- https://github.com/nicobailon/pi-subagents/blob/main/docs/observability.md
- https://github.com/nicobailon/pi-subagents/blob/main/docs/configuration.md

## Next
See [roadmap](docs/ROADMAP.md). Development uses [local task files](tasks/README.md), not GitHub Issues or Projects. Start Pi in the repo root and run /pcc-next; see [agent configuration](docs/PI.md).
