# Sanitized mission fixtures: pi-subagents mission records

Hand-written synthetic copy of a pi-subagents mission record (`missions/projects/<project-hash>/<missionId>.json` under the Pi agent directory) for PCC-002 (see `docs/ARTIFACTS.md`). Provenance: key names and value types from a structure-only inspection of real records and the installed package documentation; every value is invented.

- `PRIVATE-*` strings stand in for the title, objective and summary. `test/indexer.test.mjs` asserts that none of them reaches a snapshot unless summaries are opted in, and then only redacted.
- `ownerSessionId`, `asyncDir` and `artifact.path` are private in real records and are never exposed; they are kept here only to prove that they are withheld.
- `projects/fx-project` stands in for the project-hash directory; tests copy the record into temporary roots at run time. Nothing here is a real path, id or name.
