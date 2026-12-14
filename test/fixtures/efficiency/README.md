# test/fixtures/efficiency/ — Synthetic Sanitized AC-7 Fixtures

**Provenance: 100% synthetic. ZERO real machine paths, real user/project names, real session
IDs, real prompts, real secrets, real tokens, real cost data.**

All fixtures under this tree are deliberately fictional. They are constructed to exercise
deterministic PCC-007 efficiency/budget behavior (AC-1 through AC-7) without leaking anything
that resembles a real local installation.

## Safe markers

The following **only** appear inside fields that downstream code is required to drop on the
floor (tool `args.command`, `description`, `recentOutput`, `noticeText`):

- `PRIVATE-ARGS-SECRET`
- `PRIVATE-CMD-SECRET`
- `PRIVATE-REPEAT-ARG-SECRET`
- `PRIVATE-PROMPT`
- `PRIVATE-OUTPUT`
- `PRIVATE-RESULT`
- `PRIVATE-THINKING`
- `PRIVATE-NOTICE`
- `PRIVATE-MISSION`, `PRIVATE-OBJECTIVE`, `PRIVATE-SUMMARY`
- `PRIVATE-PATH` (e.g. `/workspace/Example-Efficiency`, `/sessions/example/...`,
  `/runs/...`, `/example/...`)

These are deliberate test-only sentinels. The strict invariant is that **NONE of these strings
may appear in any serialized output produced by the efficiency pipeline** (snapshot, JSON
SSE digest, recomputed rollup, model comparison, recommendations, capabilities, or in
diagnostic messages).

## Synthetic shapes

The synthetic project lives at `/workspace/Example-Efficiency` and is named
`Example-Efficiency`. All agents/roles are wired through `resolveAgentRole()` against
synthetic names that match the known role list (`pcc-orchestrator`, `pcc-planner`,
`pcc-design`, `pcc-backend`, `pcc-frontend`, `pcc-data`, `pcc-observability`, `pcc-qa`,
`pcc-reviewer`).

Synthetic IDs use the `eff-*` prefix (e.g. `eff-fast`, `eff-slow-budget`, `eff-cycle-1`).
Synthetic task IDs use the `EFF-*` prefix (e.g. `EFF-001`). Synthetic mission IDs use
the `mission-eff-*` prefix. None of these are UUIDs and none resemble real local session
UUIDs from `.pi/` or any real install.

## Contents

```text
budgets/                     # synthetic budget config files
  valid.json
  invalid.json
  malformed.json

runs/                        # per-run synthetic artifacts
  eff-fast/                   # fast healthy run; cache + cost + tok/s
  eff-slow-budget/            # exceeds soft tokens & wall time
  eff-long-tool/              # active_long_running tool (NOT stalled)
  eff-stalled/                # needs_attention stale run
  eff-repeat-poll/            # parallel + repeated + polling
  eff-nested-root/            # workflow aggregate (sum(child) tokens)
  eff-nested-child-a/         # child of eff-nested-root
  eff-nested-child-b/         # child of eff-nested-root
  eff-cycle-1/, eff-cycle-2/, eff-cycle-3/   # >2 fix/review cycles
  eff-missing-metrics/        # no events.jsonl, no tokens/duration
  eff-truncated/              # >64 KiB events.jsonl

tasks/                       # synthetic task files
  tasks/EFF-001.json
  tasks/EFF-002.json

missions/                    # synthetic mission correlation
  projects/fx-efficiency/mission-eff-1.json
```
