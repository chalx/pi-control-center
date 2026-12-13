# Roadmap

- PCC-001 — Foundation and real Pi adapter: repository, fixture tests, bounded read-only collector, UI skeleton, actual macOS Pi 1.10.0 / pi-subagents 0.90.0 smoke. Verified against real artifacts; see docs/ARTIFACTS.md and the evidence in tasks/PCC-001.json.
- PCC-002 — Durable session/mission indexing, explicit run correlation, actual event types and agent goal summaries with opt-in safe redaction. Avoid deriving status from LLM output. Verify retention and nested run totals. Implemented as the contractVersion 2 indexer, local history and server wiring; see docs/ARTIFACTS.md and the evidence in tasks/PCC-002.json. Dashboard views for sessions, missions and goals follow with PCC-003.
- PCC-003 — React/TypeScript + Vite, accessible responsive dark/light dashboard (Overview, Dependencies, Sessions, Usage, Settings), React Flow + deterministic ELK layout with explicit missing-data and cycle states, Fastify API, local SSE (`/api/events`) with polling fallback, and Playwright E2E + screenshot verification. Validated `contractVersion` 2 contracts and durable JSONL history from PCC-002 are preserved (SQLite replacement deferred); see the evidence in tasks/PCC-003.json.
- PCC-004 — Local task-file project DAG, explicit dependencies and task status, read-only adapter for configured project roots. Optional GitHub integration for other projects is deferred.
- PCC-005 — Ollama Balance API server-side with existing local key, cache/rate-limit, safe normalized fields and per-run observed quota deltas. No key exposure, billing operations, or estimated zero cost for missing data.
- PCC-006 — Packaging, privacy review, npm local CLI, optional local authentication. Read-only V1; process control is separate and requires explicit authorization design.

- PCC-007 — Agent execution efficiency: observed timing/token/context telemetry, soft budgets, repeated work and stall detection, task/run diagnostics, and a separately approvable enforcement design. P0 after PCC-003/PCC-004; read-only until explicit control-plane approval.

Authoritative backlog: tasks/PCC-*.json. Historical GitHub issues are not used for scheduling or status.
