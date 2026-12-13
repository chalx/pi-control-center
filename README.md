# Pi Control Center

Local, read-only observability for Pi + pi-subagents. Vertical slice v0.1 with the `contractVersion` 2 data contract, not a full orchestration platform. No dependencies or network installs required; Node >=22.

## Run

```sh
npm test
npm run demo   # explicit simulated fixtures
# or, in a separate terminal:
npm start     # actual local artifact discovery
```

Open http://127.0.0.1:3461. Flags:

- `--root /absolute/path/to/async-subagent-runs` (repeatable) indexes the given async-run roots. By default the collector discovers `pi-subagents-*/async-subagent-runs` directly below Node's OS temporary directory. If no runs appear, inspect the `details.asyncDir` returned by Pi for a known async run and pass its parent directory using `--root`.
- `--port 3462` changes the listener.
- `--demo` serves labelled fixtures only and never reads real artifacts or history.
- `--data-dir <dir>` is where the local history lives (default `~/.pi-control-center`). `--retention-days` (1 to 3650, default 30) and `--history-max-records` (100 to 1,000,000, default 20000) bound it. Retention is applied when the file is opened, at least once per hour while recording, and whenever the record cap is passed.
- `--summaries` opts in to redacted task, mission and goal summary text. Off by default.
- `--session-scan` opts in to indexing parent Pi session files beyond their header line (entry counts, model changes, agent goal metadata). Off by default; without it only the header line of a session is read.
- `--sessions-root <dir>` (default `~/.pi/agent/sessions`) and `--missions-root <dir>` (default `~/.pi/agent/missions`) are the only directories outside the run roots that are read, and only for files that an artifact names inside them.

No credentials required.

## Included
- Overview with project filter, run list, activity inspector, observed model/state/token counts, stale marker, light/dark theme.
- Graph of explicit supported `workflowGraph.nodes`/`edges` data only. Separate independent runs are not inferred to depend on each other. Unsupported shape is shown as unavailable. Cyclic graphs are not rendered by the DAG layout.
- Recent runs and usage views; bounded local JSON/JSONL scanning and 2.5 second polling. Demo data is always labeled.
- Versioned contracts (`contractVersion` 2): runs with explicit parent/child, mission and session correlation, process-terminal proof, acceptance status, token breakdown and observed cost; sessions; missions; agent goals. A missing related record is reported with a reason, never guessed.
- Incremental indexing: only appended bytes are read, a truncated file is re-indexed, a large event file is indexed from its tail, stale runs are flagged, deleted artifacts are reported, and the same run id in two directories is one run.
- Durable local history of observed runs with documented retention, exposed at `/api/history`.
- Localhost-only read-only HTTP server, Origin/Host checks, no CORS, bounded reads, symlink-file rejection. Only allowlisted lifecycle metadata is exposed. No raw prompts, tool arguments/results, session transcripts, environment or credential files. Model/agent identifiers can still reveal project information; run only on a trusted local machine. This is not an OS sandbox.

## Limitations
The artifact contract of the installed pi-subagents 0.90.0 (`lifecycleArtifactVersion` 3) and its location on macOS were verified against Pi 1.10.0 by a structure-only inspection of real artifacts and by observing live async children; the [verified contract](docs/ARTIFACTS.md) lists every field that is read, when it stays null, and what is withheld. Adapter tests use sanitized synthetic fixtures that mirror those shapes (`test/fixtures/`). Points that could not be verified are listed there rather than guessed. The collector does not infer a stopped process from a stale status; it flags a stale artifact. Runs in temp may expire; the history keeps each run's last observed normalized state and marks the artifact missing. Token sums may double-count nested/aggregate runs and are not billing figures. Live Ollama quota and local task-file dependencies in the dashboard are not yet implemented; no fake data in local mode. The dashboard does not yet render the sessions, missions and goals views; they are available through `/api/snapshot` and `/api/history`. No task/control operations. No React/Fastify/SQLite dependencies yet: this dependency-free slice validates the data contract first, before migrating the UI and backend to the agreed stack.

## Upstream references
- https://github.com/nicobailon/pi-subagents/blob/main/docs/observability.md
- https://github.com/nicobailon/pi-subagents/blob/main/docs/configuration.md

## Next
See [roadmap](docs/ROADMAP.md). Development uses [local task files](tasks/README.md), not GitHub Issues or Projects. Start Pi in the repo root and run /pcc-next; see [agent configuration](docs/PI.md).
