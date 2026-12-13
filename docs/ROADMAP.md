# Roadmap

- PCC-001 — Foundation and real Pi adapter: repository, fixture tests, bounded read-only collector, UI skeleton, actual macOS Pi 1.10.0 / pi-subagents 0.90.0 smoke. Last acceptance remains pending until actual artifact inspection.
- PCC-002 — Durable session/mission indexing, explicit run correlation, actual event types and agent goal summaries with opt-in safe redaction. Avoid deriving status from LLM output. Verify retention and nested run totals.
- PCC-003 — React/TypeScript + Vite, accessible UI components, React Flow + ELK, Fastify API, SSE, SQLite history. Preserve validated contracts; verify frontend with Playwright.
- PCC-004 — GitHub Projects and native issue dependencies via read-only authenticated CLI/API; explicit repo selection, show missing permissions and dependency evidence. Never create a competing backlog.
- PCC-005 — Ollama Balance API server-side with existing local key, cache/rate-limit, safe normalized fields and per-run observed quota deltas. No key exposure, billing operations, or estimated zero cost for missing data.
- PCC-006 — Packaging, privacy review, npm local CLI, optional local authentication. Read-only V1; process control is separate and requires explicit authorization design.
