# Sanitized contract fixtures: pi-subagents 0.90.0 (lifecycleArtifactVersion 3)

Synthetic copies of the async-run artifact shapes that Pi Control Center reads. They were written by hand for PCC-001 from a structure-only inspection of real artifacts (key names, value types and lifecycle enumerations); see `docs/ARTIFACTS.md`.

- Every value is invented. There are no real run ids, session ids, user names, machine names or local paths. `T0 = 1760000000000` (epoch milliseconds) is the common start time.
- Key names and value types match what was verified. Fields the collector does not read are kept only to prove that they are withheld.
- `PRIVATE-*` strings stand in for prompts, system prompts, tool arguments and results, thinking, output text, errors and notices. `test/contract.test.mjs` asserts that none of them reaches a snapshot.
- The layout mirrors an `async-subagent-runs` root so that `scan({ roots: [this directory] })` reads it directly:
  - `fx-complete`: ended run with a reply (resolved model, step duration, attested acceptance).
  - `fx-running`: pre-reply run (launch-form model, pending process proof, no end fields, no top-level `toolCount`).
  - `fx-failed`: failed run without `thinking`, `launchModel` or `requestedModel`; error text present.
  - `fx-stopped`: stopped run without a top-level `toolCount`.
  - `fx-no-status`: directory without `status.json` (counted as `statusless`).
- `events.jsonl` files use `ts` on wrapper events and `observedAt` on child session events.

PCC-002: version 2 (contractVersion 2) fixtures are not added here. This directory is pinned by `test/contract.test.mjs` (five directories, four runs, no uuid-shaped strings); synthetic session and mission fixtures live in `test/fixtures/sessions` and `test/fixtures/missions`, and run fixtures for the indexer are generated at test time in temporary directories.
