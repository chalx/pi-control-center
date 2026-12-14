# Synthetic Task Fixtures

All files under `test/fixtures/tasks/` are synthetic, sanitized, static fixtures for the
PCC-004 read-only local task-dependency loader. They contain no real project data, no secrets,
and no real filesystem paths. `PRIVATE-*` markers and fake secrets (`/home/user/secret`,
`sk-abcdefghijklmnop1234`) exist only to prove that the loader redacts titles and withholds
scope/notes/review-evidence/acceptance prose.

Layout (each project fixture holds a top-level `tasks/` directory, mirroring the loader's
`<project-root>/tasks` convention):

- `valid-acyclic/` — a well-formed acyclic project (`FX-001..FX-004`) plus an ignored `notes.md`.
- `cyclic/` — a 3-node cycle (`CYC-001 -> CYC-002 -> CYC-003 -> CYC-001` in prerequisite-to-dependent graph direction; `CYC-001` depends on `CYC-003`, `CYC-002` on `CYC-001`, `CYC-003` on `CYC-002`) plus a downstream task (`CYC-004`).
- `self-cycle/` — a task that depends on itself.
- `missing-deps/` — a task referencing a non-existent dependency.
- `invalid-and-malformed/` — malformed JSON, array root, unsupported schema version, missing id,
  invalid fields, and a duplicate id.
- `empty/` — a project with no task files.

Dynamic cases (symlinks, FIFOs, oversized files, traversal) are created at runtime in temporary
directories by `test/tasks-adapter.test.mjs` because they cannot be committed to git.
