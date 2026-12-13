# Pi Control Center

Local, read-only observability for Pi + pi-subagents. Initial vertical slice (v0.1), not a full orchestration platform. No dependencies or network installs required; Node >=22.

## Run

```sh
npm test
npm run demo   # explicit simulated fixtures
# or, in a separate terminal:
npm start     # actual local artifact discovery
```

Open http://127.0.0.1:3461. For a custom artifact directory, pass `npm start -- --root /absolute/path/to/async-subagent-runs`. `--root` is repeatable; `--port 3462` changes the listener. For the default path the collector discovers `pi-subagents-*/async-subagent-runs` directly below Node's OS temporary directory. If no runs appear, inspect the `details.asyncDir` returned by Pi for a known async run and pass its parent directory using `--root`. No credentials required.

## Included
- Overview with project filter, run list, activity inspector, observed model/state/token counts, stale marker, light/dark theme.
- Graph of explicit supported `workflowGraph.nodes`/`edges` data only. Separate independent runs are not inferred to depend on each other. Unsupported shape is shown as unavailable. Cyclic graphs are not rendered by the DAG layout.
- Recent runs and usage views; bounded local JSON/JSONL scanning and 2.5 second polling. Demo data is always labeled.
- Localhost-only read-only HTTP server, Origin/Host checks, no CORS, bounded reads, symlink-file rejection. Only allowlisted lifecycle metadata is exposed. No raw prompts, tool arguments/results, session transcripts, environment or credential files. Model/agent identifiers can still reveal project information; run only on a trusted local machine. This is not an OS sandbox.

## Limitations
The artifact contract of the installed pi-subagents 0.90.0 (`lifecycleArtifactVersion` 3) and its location on macOS were verified against Pi 1.10.0 by a structure-only inspection of real artifacts and by observing live async children; the [verified contract](docs/ARTIFACTS.md) lists every field that is read, when it stays null, and what is withheld. Adapter tests use sanitized synthetic fixtures that mirror those shapes (`test/fixtures/v3/`). Points that could not be verified are listed there rather than guessed. The collector does not infer a stopped process from a stale status; it flags a stale artifact. Runs in temp may expire; no persistent history yet. Token sums may double-count nested/aggregate runs and are not billing figures. Live Ollama quota and local task-file dependencies in the dashboard are not yet implemented; no fake data in local mode. No task/control operations. No React/Fastify/SQLite dependencies yet: this dependency-free slice validates the data contract first, before migrating the UI and backend to the agreed stack.

## Upstream references
- https://github.com/nicobailon/pi-subagents/blob/main/docs/observability.md
- https://github.com/nicobailon/pi-subagents/blob/main/docs/configuration.md

## Next
See [roadmap](docs/ROADMAP.md). Development uses [local task files](tasks/README.md), not GitHub Issues or Projects. Start Pi in the repo root and run /pcc-next; see [agent configuration](docs/PI.md).
