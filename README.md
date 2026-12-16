# Pi Control Center

Local, read-only observability for Pi + pi-subagents. TypeScript, React/Vite, Fastify, local SSE, and React Flow + ELK over the verified `contractVersion` 2 data contract; not an orchestration control plane. Node >=22.

## Run

```sh
npm ci
npm start         # builds first when dist/ is missing, then serves actual local artifact discovery
npm run demo      # same, with explicit simulated contractVersion 2 fixtures only
npm run build     # explicit rebuild after source edits
npm test          # builds and runs unit + quota suites
npm run test:e2e  # Playwright browser E2E suite on ephemeral localhost ports
npm start -- --help      # or: --version, --port 3462, --root /absolute/path, ... (flags below)
```

`npm start` and `npm run demo` are single commands: their `prestart` / `predemo` hook builds only when `dist/` is missing, so they do not pick up source edits. Run `npm run build` explicitly after editing (`npm test` always rebuilds). `--help` (`-h`) and `--version` (`-v`) exit 0 before history, artifacts or a listener are opened; an invalid flag exits 1 with a one-line message.

For UI work, `npm run dev` starts the Vite dev server on http://127.0.0.1:5173; it proxies only the three API routes (`/api/snapshot`, `/api/history`, `/api/events`) to a backend that must already be running under `npm start`. The source module `src/web/api/client.ts` is served by Vite and is not proxied.

Open http://127.0.0.1:3461. Flags:

- `--root /absolute/path/to/async-subagent-runs` (repeatable) indexes the given async-run roots. By default the collector discovers `pi-subagents-*/async-subagent-runs` directly below Node's OS temporary directory; the name filter is applied before the 3000-entry listing cap, so a crowded temp directory cannot hide the run root. Settings → Collector & Transport shows `Root Discovery` (`Discovered`, `None found`, `Explicit roots`, `Temp directory unreadable`, or `Not applicable` in demo) and `Listings Truncated`; both explain a zero without exposing any path. If no runs appear, inspect the `details.asyncDir` returned by Pi for a known async run and pass its parent directory using `--root`.
- `--port 3462` changes the listener.
- `--demo` serves labelled fixtures only and never reads real artifacts or history.
- `--data-dir <dir>` is where the local history lives (default `~/.pi-control-center`). `--retention-days` (1 to 3650, default 30) and `--history-max-records` (100 to 1,000,000, default 20000) bound it. Retention is applied when the file is opened, at least once per hour while recording, and whenever the record cap is passed.
- `--summaries` opts in to redacted task, mission and goal summary text. Off by default.
- `--session-scan` opts in to indexing parent Pi session files beyond their header line (entry counts, model changes, agent goal metadata). Off by default; without it only the header line of a session is read.
- `--sessions-root <dir>` (default `~/.pi/agent/sessions`) and `--missions-root <dir>` (default `~/.pi/agent/missions`) are the only directories outside the run roots that are read, and only for files that an artifact names inside them.
- `--project-root <dir>` (repeatable) configures explicit local project roots whose `<projectRoot>/tasks` JSON backlog is read strictly read-only into the separate Project DAG view, enabling canonical same-project explicit mission-to-task correlation.
- `--tasks-dir <dir>` (repeatable) configures an explicit local task directory (paired with a matching `--project-root` when strictly inside it, or loaded standalone without inferring a parent root).
- `--budgets <file>` configures an optional read-only JSON soft-budget policy file (per-project, per-role, per-task token, wall-time and context advisory checkpoints; opened bounded with `O_RDONLY | O_NOFOLLOW`; ignored in `--demo` mode; never enforces runtime kills).
- `OLLAMA_API_KEY` (environment of the server process) enables the read-only Ollama Legacy balance card server-side. The key is sent only to `https://ollama.com/api/balance` (8 s timeout, `redirect: "error"`), cached for 60 s with single-flight, and HTTP 429 `Retry-After` is honored; it never reaches the browser, logs or API. Without it the card reports `unavailable · key-not-set` and makes no network call. Ignored in `--demo`.

No credentials required; `OLLAMA_API_KEY` is optional and only enables the read-only balance card.

## Supported versions, install and updates

- Validated: Node 22 and Node 24 on macOS and Linux (unit, quota, CLI startup and Playwright suites on both Node lines). Windows is unvalidated. `package.json` declares `engines.node >=22` and `os: [darwin, linux]`.
- Safe defaults: loopback-only listener on port 3461; summaries and session scanning off; `--demo` never reads artifacts, history or `OLLAMA_API_KEY`; history retention 30 days / 20 000 records under `--data-dir`; no task or process control.
- Local tarball install (the package stays `private: true`; publication is owner-controlled):

```sh
npm pack --ignore-scripts
npm install --prefix /path/to/install ./pi-control-center-<version>.tgz
/path/to/install/node_modules/.bin/pi-control-center --demo --port 3462
```

  The tarball ships exactly `dist/`, `src/`, `docs/`, `scripts/`, `README.md`, `package.json` and `LICENSE`; `test/pack.test.mjs` enforces that allowlist and that no task, agent-configuration, test or local-only file is packed.
- Updates are manual: no auto-update, telemetry or update checker (the only outbound request is the optional balance call above). Update with `git pull && npm ci && npm run build`, or rebuild and reinstall the tarball; `--version` prints the running version.

## Licensing

Apache-2.0; see `LICENSE`. Distributed builds carry third-party code: the declared runtime dependency `fastify` (MIT, installed from npm, not bundled) and, inside the `dist/web` bundle, `react`, `react-dom`, `@xyflow/react`, `@xyflow/system`, `zustand`, `classcat`, `scheduler` (MIT), `d3-drag`, `d3-selection`, `d3-zoom`, `d3-interpolate` (ISC) and `elkjs` (EPL-2.0 OR GPL-3.0-or-later). No third-party notice file is shipped yet; before any external distribution, generate the list from the bundle and ship a `THIRD_PARTY_NOTICES` (EPL-2.0 text and source pointer for `elkjs`, the MIT and ISC notices). Dev-only tooling (`vite`, `@vitejs/plugin-react` MIT; `typescript`, `@playwright/test` Apache-2.0) is not shipped. The privacy, local-only access, path handling, redaction, retention and update review is in [docs/PRIVACY.md](docs/PRIVACY.md).

## Included
- Production React/TypeScript + Vite dashboard (`Overview`, `Dependencies`, `Project DAG`, `Sessions`, `Usage`, `Efficiency`, `Settings`) with responsive desktop/tablet/mobile layout, persistent dark/light themes, keyboard navigation (`1`–`7`), and loading/empty/stale/error states.
- Execution DAG (`Dependencies`) rendered with React Flow + deterministic ELK layered layout over explicit recorded `workflowGraph.nodes`/`edges` only. Independent runs, shared sessions, missions, and parent/child IDs are never turned into inferred dependency edges; missing-graph and cyclic-graph states fail closed before layout with offending cycle traces listed.
- Separate Project DAG (`Project DAG`) rendered with React Flow + deterministic ELK layered layout over explicitly configured local JSON task files (`--project-root`, `--tasks-dir`), read top-level only with `O_RDONLY | O_NOFOLLOW`, symlink/traversal rejection, and bounded file/byte caps. Displays blocked tasks, dependency details, honest missing/malformed/unsupported/cyclic diagnostics (refusing cycles before ELK), cross-project isolation without leaking raw local paths, and explicit same-project mission-to-task correlation only from allowlisted structured evidence (`mission.taskId`/`taskIds`/`labels` and `task.missionId`/`missionIds`; never free-form text or basename matching), plus per-task efficiency rollups.
- Execution Efficiency view (`Efficiency`) and Run Inspector `Efficiency` sub-tab (`Activity`, `Details`, `Efficiency`) with verified interval-merged timing & bottleneck breakdowns (inference, parallel tool wall vs sum, retry wait, compaction, idle/coordination, explicit `unknown` for truncated/missing events), honest TTFT unavailability (`no-first-token-event-recorded` when `events.jsonl` omits `message_update`) alongside separate stream-start latency and verified output tokens/sec, workflow-aggregate deduplication, configured vs observed model/thinking separation, inline-SVG context growth chart, model-level outcome/escalation/attribution-uncertainty comparison, read-only soft advisory budgets (`enforced: false`), stall vs active-long-running differentiation, SHA-256 truncated repeated-tool fingerprints (zero raw command text/args), excessive-polling & `>2` fix/review cycle alerts, and capability-grounded advisory recommendations (`mutatingActionsSupported: false`). See [Control-Plane Design](docs/CONTROL_PLANE_DESIGN.md) for the separately approvable Phase 2 proposal.
- Run Inspector (`Activity`, `Details`, and `Efficiency`) with searchable and filterable lifecycle events (text search, type counts, tool filter, tail-truncation banner) and full `contractVersion` 2 metadata (correlation IDs with missing reasons, token breakdown, provider-reported cost, acceptance status, process-terminal proof, opt-in redacted summaries).
- Sessions view rendering correlated parent sessions, mission counts, opt-in goals, and durable local history transitions; Usage view with provider/model/agent/thinking aggregation, a provider filter and a server-side read-only Ollama Legacy balance card (session/weekly used %, resets, available purchased credit, check time; explicit ok/stale/rate-limited/unavailable states; unknown fields shown as —, never estimated); strictly read-only Settings diagnostics view (including local task-project and soft-budget diagnostics with zero interactive controls).
- Fastify local HTTP server with live Server-Sent Events (`GET /api/events`) and automatic `/api/snapshot` polling fallback, exact-path Vite asset allowlist (no wildcard static file traversal), loopback-only `127.0.0.1` binding, Host/Origin/Sec-Fetch-Site checks, GET-only (`405`), no CORS, strict CSP, bounded reads, and symlink-file rejection.
- Versioned contracts (`contractVersion` 2), incremental indexing, and durable local JSONL history with documented retention (`/api/history`). Only allowlisted lifecycle and task metadata is exposed; no raw prompts, tool arguments/results, task prose/evidence, session transcripts, raw local paths, environment or credential files reach the API or browser. Model/agent identifiers and redacted task titles can still reveal project information; run only on a trusted local machine. This is not an OS sandbox.

## Limitations
The artifact contract of the installed pi-subagents 0.90.0 (`lifecycleArtifactVersion` 3) and its location on macOS were verified against Pi 1.10.0 by a structure-only inspection of real artifacts and by observing live async children; the [verified contract](docs/ARTIFACTS.md) lists every field that is read, when it stays null, and what is withheld. Adapter tests use sanitized synthetic fixtures that mirror those shapes (`test/fixtures/`). Points that could not be verified are listed there rather than guessed. The collector does not infer a stopped process from a stale status; it flags a stale artifact. Runs in temp may expire; the durable JSONL history (retained from PCC-002) keeps each run's last observed normalized state and marks the artifact missing. Token sums may double-count nested/aggregate runs and are not billing figures. Real observed pi-subagents 0.90.0 mission records carry no `taskId`/`taskIds` fields today, so live same-project missions without explicit structured labels report `no-explicit-evidence` honestly rather than inferring links from prose. Ollama quota (PCC-005) is read-only and server-side: at most one balance request per 60 s (plus HTTP 429 `Retry-After`), an 8 s timeout, fail-closed to unknown on non-Legacy or invalid responses, and per-run deltas attributed by wall-clock overlap only — every model group active in a reading interval receives the full interval delta and is flagged as shared, and every shown delta is additionally flagged account-level because the interval change can include usage of no indexed run; nothing is estimated from tokens and deltas are forgotten on restart. No billing, credit purchase or routing changes. No task/control operations. A run root with more than 3000 run directories has only its first 3000 entries (by name) examined per update; Settings reports this as `Listings Truncated` rather than guessing.

## Upstream references
- https://github.com/nicobailon/pi-subagents/blob/main/docs/observability.md
- https://github.com/nicobailon/pi-subagents/blob/main/docs/configuration.md

## Next
See [roadmap](docs/ROADMAP.md). Development uses [local task files](tasks/README.md), not GitHub Issues or Projects. Start Pi in the repo root and run /pcc-next; see [agent configuration](docs/PI.md). The privacy, local-only access and retention review is [docs/PRIVACY.md](docs/PRIVACY.md).
