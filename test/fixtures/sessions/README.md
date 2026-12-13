# Sanitized session fixtures: Pi session files

Hand-written synthetic copies of the Pi session file shapes that Pi Control Center reads for PCC-002 (see `docs/ARTIFACTS.md`). Provenance: key names, value types and entry `type` / `customType` labels from a structure-only inspection of real session files; every value is invented.

- `<timestamp>_<uuid>.jsonl` is the Pi session file name form. Only the synthetic uuid family `00000000-0000-4000-8000-0000000000NN` is used; the first line is the session header, later lines are entries.
- `PRIVATE-*` strings stand in for message text, goal objectives and criteria, and custom entry payloads. `test/indexer.test.mjs` asserts that none of them reaches a snapshot unless summaries are opted in, and then only redacted.
- Paths are the invented `/workspace/...` and `/sessions/example/...` forms used by `test/fixtures/v3`. Tests copy these files into temporary roots at run time; nothing here is a real path, id or name.
- `children/fx-child-a/session.jsonl` is a child session whose header `parentSession` points at the parent file above, as pi-subagents records it.
