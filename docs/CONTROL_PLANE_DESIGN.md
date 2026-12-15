# Control-plane design (separately approvable Phase 2 proposal)

> **Status: proposal only. Nothing in this document is implemented.**
> Pi Control Center v1, including the PCC-007 efficiency telemetry, is strictly **read-only, loopback-only (`127.0.0.1`), GET-only** (`405 Read-only` on every mutation). There are no mutating HTTP endpoints, process controls, cancellations, model switches, context resets, steers or task writes anywhere in this codebase. Implementing any part of this design requires explicit owner approval of a dedicated future backlog task and of the per-control allowlist in [section 7](#7-explicit-owner-approval-gate-required-before-any-phase-2-work).

## 1. Purpose and scope boundary

PCC-007 delivers read-only execution-efficiency telemetry: timing and bottleneck breakdowns, requested-versus-effective model profiles, soft advisory budgets, stall, repeat and polling detection, and capability-grounded recommendations. When an owner sees a runaway session, a stalled child, excessive context growth or a repeated fix/review loop, v1 explains what happened and what the runtime could do about it. It never acts.

This document specifies the **opt-in Phase 2 control plane** that would turn selected advisory diagnostics into runtime-supported enforcement actions without compromising local safety, writer integrity, privacy or owner sovereignty.

### Non-negotiable invariants

1. **Read-only by default.** Without explicit owner opt-in flags and configuration the control plane is unmounted and every non-GET request keeps returning `405 Read-only`.
2. **No destructive defaults.** No automatic kill, cancellation, context wipe, model switch, git reset or retry loop may ever activate by default. Every control starts disabled.
3. **Loopback-only, authenticated mutations.** Control endpoints bind strictly to `127.0.0.1`, enforce the existing `Host`, `Origin` and `Sec-Fetch-Site` guards, require a per-process ephemeral token, and reject cross-site requests. CORS stays absent.
4. **Fail closed on unknown capability or ambiguous state.** If the installed Pi or pi-subagents runtime does not advertise a capability, or if the target identity, liveness or process-terminal proof is ambiguous, the control plane refuses the action. It never falls back to raw OS signals or unmanaged CLIs (`pi -ne`, `interactive_shell`, external agents).
5. **Privacy parity.** Audit records and control payloads never persist or display prompts, tool arguments, tool results, transcripts, raw local paths or credentials.

## 2. Capability discovery (Pi 1.10.0, pi-subagents 0.90.0)

Before offering or executing a control the control plane must establish what the installed runtime actually supports. `Snapshot.efficiency.capabilities` already publishes the read-only, version-anchored `RUNTIME_CAPABILITIES_CATALOG` (scope `runtime-launch`, `runtime-active`, `procedural-only` or `unsupported-in-pcc-v1`, with `mutatingActionsSupported: false`). That catalog is the seed; Phase 2 must confirm it against the live runtime.

### 2.1 Discovery sources

- **pi-subagents RPC `ping.capabilities`**: `processTerminalProof`, `nonRecoveringSteer`, `resume`, `statusProjection`, `fleetStatus`, `cost`, plus disabled feature groups (`usage-budgets`, `tool-budgets`, `control-overrides`, `workflow-scripts`, `watchdog`). A control whose feature group is disabled is reported `capability-unavailable`.
- **Per-run `status.json` metadata**: `mode`, `lifecycleArtifactVersion`, `timeoutMs`, `deadlineAt`, `processTerminal.state`, `steps[0].context`, `contextLimit`, `thinkingCeiling`, `requestedModel`, `launchModel`, `resolvedModel`, `activityState` (`active_long_running`, `needs_attention`), `currentTool`, `steering` counts and `revivedFrom`.
- **Registry and settings**: `subagent({ action: "models" })` and `subagent({ action: "doctor" })` for exact `provider/model` availability, `modelScope` restrictions and `agentOverrides`.

An unknown or unverified version combination yields `unverified` for every capability, and unverified capabilities are never offered.

### 2.2 Capability matrix (verified against the installed package documentation)

| Control domain | Runtime primitive | Supported today | Explicit limit |
| --- | --- | --- | --- |
| Run deadline | `timeoutMs` / `maxRuntimeMs` | Launch time, foreground and single-agent async | Terminal; not a mutation-safe boundary by itself |
| Per-tool deadline | `toolTimeoutMs` | Launch time; 5-minute default for fast built-in tools | Long-running tools such as `bash` emit `active_long_running` notices instead of a hard default |
| Pre-deadline checkpoint | `checkpointBeforeDeadlineMs` | Async single-agent runs only | Best-effort steer at the next tool boundary; cannot land inside a blocking tool call; disarmed under one second before the deadline |
| Tool-call budget | `toolBudget { soft, hard, block }` | Launch time; blocks read/search or configured tools after the hard cap | Never blocks the final assistant text; documented as unsafe for mutation workers without a checkpoint path |
| Token and cost budget | `usageBudget { tokens, costUsd }` | Root-only launch gate | The hard limit gates later launches after reconciliation; it never terminates a running child and reserves nothing in advance |
| Pause and stop | `interrupt`, `stop` | Current-session runs | `interrupt` pauses a resumable child; `stop` is terminal and non-resumable |
| Command yield and cancel | `command.yield`, `command.cancel` | Local native children granted both `bash` and `subagent_command`, by exact `toolCallId` | Unavailable for nested, external CLI or custom shell backends |
| Steering | `steer` (`steer`, `follow_up`, `auto`) | Live async children | Cannot cancel a running shell command; `follow_up` waits for a turn boundary |
| Model and thinking override | launch `model: "provider/id:thinking"`, `agentOverrides`, `modelScope` | New launches only | No mid-run swap: `resume` keeps the stored agent, model and tool contract |
| Context | `context: "fresh"` / `"fork"`, `forkContextMode: "pruned"` | Launch time; Pi session compaction inside the child | No external RPC forces mid-turn compaction; a pruned fork fails closed on prune error |
| Event-driven coordination | Native async completion notices, `bg_wait({ nonBlocking: true })`, `contact_supervisor` | Interactive and RPC parent sessions | Plain SDK embedding without a UI context rejects non-blocking subscriptions |
| Retry | Pi `auto_retry` for transient API errors | Per request | No native outer fix/QA/review cycle cap; the two-cycle advisory is procedural |
| Provider quota | `.pi/scripts/ollama-balance.mjs`; server-side `src/server/ollama-quota.ts` (PCC-005) | Pre-launch, per orchestrator; dashboard read-only | Procedural for routing; the live adapter is display-only, never enforces |

Explicitly unsupported and never to be claimed: mutating anything through Pi Control Center, mid-run model or thinking switches, killing a child for a hard token threshold, cross-process quota enforcement and automatic fix/review cycle caps.

## 3. Control operations

Every operation below is gated by capability discovery, owner opt-in, confirmation and audit logging.

### 3.1 Hard budgets (tokens, wall time, context, tool calls, cost)

- **Launch-time enforcement.** With policy enforcement active the control plane may emit validated launch envelopes setting `timeoutMs`, `toolTimeoutMs`, `checkpointBeforeDeadlineMs` and root `usageBudget`. A `toolBudget` is only ever applied to read-only roles unless the owner explicitly accepts a checkpoint path for a writer.
- **Mid-run thresholds escalate in stages; they never kill outright**, because `usageBudget.hard` does not stop active children and Pi has no mid-run token-kill hook:
  1. **Warn** at the soft threshold (default 80 percent): advisory alert and audit event.
  2. **Checkpoint request** at the hard threshold: an acknowledged `steer`, or the armed `checkpointBeforeDeadlineMs`, asking the child to finish its current tool call, record changed files, build/test state and remaining work, and stop.
  3. **Grace period and explicit gate**: wait for settlement or `processTerminal.state === "observed"` within a bounded window (default 60 seconds). Only then, and only with confirmation (or an explicit per-policy opt-in for non-writers), call `interrupt` first; `stop` requires a separate confirmation.
- **No billing cap claims.** `totalCost.costUsd` is a provider-reported estimate and may be absent. Hard cost policies fail closed or degrade to token budgets when cost is unreported, and never claim billing enforcement.

### 3.2 Timeouts and long commands

- Keep four deadlines distinct: run deadline (`timeoutMs`), per-tool deadline (`toolTimeoutMs`), model HTTP idle timeout (Pi `httpIdleTimeoutMs`, default 300 seconds) and the pre-deadline checkpoint margin, which must exceed the longest expected tool call.
- Distinguish legitimate long commands (`activityState === "active_long_running"`, a live `tool_execution_update` stream, known build or test tools) from confirmed stalls (no `lastActivityAt` or event progress beyond the threshold, repeated identical tool fingerprints with no state change, or `needs_attention` without progress). This is the same classification PCC-007 publishes as `stall.status`.
- For children granted `bash` and `subagent_command`, prefer `command.yield` or `command.cancel` on the exact `toolCallId` before any run-level `interrupt`, so sibling state and session context survive.

### 3.3 Safe cancellation and checkpointing

- **Escalation ladder**: checkpoint `steer`, then `command.cancel(toolCallId)` when supported, then `interrupt(runId)` (resumable pause), then `stop(runId)` (terminal, stronger confirmation).
- **Completion proof.** After `interrupt` or `stop`, wait for `processTerminal.state === "observed"`, or an explicit `unknown` with `observer-unavailable` after the runner PID is confirmed dead, before releasing the writer slot or starting a replacement. A sent request is never treated as proof of exit.

### 3.4 Model and thinking overrides

- Validate the exact `provider/id` against the live registry and configured `modelScope` and `agentOverrides`.
- **No mid-run swap.** Changing model or thinking level for an active or failed task follows checkpoint, terminal verification and diff reconciliation, then a fresh handoff launch with an explicit `model: "provider/id:thinking"`.
- Record `requestedModel`, `launchModel`, `thinking`, `thinkingCeiling` and the post-reply `resolvedModel` separately so inherited defaults, overrides and fallbacks stay distinguishable. A different thinking level on the same model is a thinking divergence, never a model change (PCC-007 `modelChanged` semantics).

### 3.5 Context compaction and fresh-session handoffs

- Recommend compaction when `window / contextLimit` crosses the advisory threshold or when per-turn context growth spikes.
- Two runtime-supported paths exist under opt-in: an in-session `follow_up` at a turn boundary requesting a scoped checkpoint (respecting the single-retry recovery rule after a verified compaction abort on the same resolved model), or a fresh child (`context: "fresh"`) or bounded pruned fork (`forkContextMode: "pruned"`, 64 KiB, fails closed).

### 3.6 Event-driven coordination

- Prefer native completion wakes, `subagent.steer.*` delivery receipts (`requested`, `routed`, `queued`, `delivered`, `failed`), `contact_supervisor` escalation and `bg_wait({ nonBlocking: true })` for work without native wakes.
- Polling detectors flag tight status or sleep loops and recommend event-driven waits. Enforcement (capping repeated polling calls) is opt-in and read-only roles only.

### 3.7 Bounded retry and cycle enforcement

- Separate transient API retries (`auto_retry_start` and `auto_retry_end`, bounded by `maxAttempts`) from orchestration fix/QA/review cycles (tracked by `revivedFrom` lineage and task-correlated QA and review runs).
- Advisory default: at most two fix/review cycles before human review or a scope split. Under opt-in, launching a third cycle for the same task requires an owner override recorded in the audit log. The control plane never advances a task to `done` or waives a failed criterion.

### 3.8 Quota and spend governance hook (PCC-005)

- Today quota is procedural: `ollama-balance.mjs` before every Ollama launch, at or above 80 percent in either window route to the documented Z.AI fallback, `Retry-After` is respected and no retry follows a quota failure inside a task.
- PCC-005 adds a live read-only server-side balance adapter with cache and rate limits (no enforcement; routing stays procedural). Every quota delta in the efficiency model comparison is published only when a non-reset sample matched the group, with its reason otherwise, and attribution is always flagged uncertain. Phase 2 may read that adapter but must never purchase credit, change billing or claim a hard dollar cap.

## 4. Governance

### 4.1 Owner opt-in (multi-layer gate)

Control operations stay disabled unless all of the following are supplied by the owner at startup:

1. The CLI flag `--enable-control-plane`. It is never enabled in `--demo` mode; combining the two must fail fast at startup with a non-zero exit code.
2. An explicit policy file `--control-policy <path>`, opened with `O_RDONLY | O_NOFOLLOW` as a regular file, bounded in size, rejecting symlinks and traversal, validated strictly with unknown keys rejected.
3. A per-action allowlist inside the policy, for example `allowedActions: ["steer-checkpoint", "interrupt", "command-cancel"]`. An empty allowlist permits zero mutations.
4. Loopback-only local session authentication from the PCC-006 design: a per-launch random bearer token or authenticated local session cookie plus the strict `Host`, `Origin` and `Sec-Fetch-Site` validation.

### 4.2 Confirmation protocol

- Two-step prepare and confirm. `POST /api/control/preview` validates the target `runId`, live capability support, current state, writer and git dirty status, downstream dependents and reversibility, then returns a short-lived signed `confirmationToken` (60 seconds) together with the exact blast radius: affected run, nested children, whether the action is irreversible and whether the target is a mutation-capable writer.
- `POST /api/control/execute` requires the token, an `idempotencyKey` and an explicit operator acknowledgment. It re-verifies target state, `toolCallId` freshness and capability before dispatch and rejects stale tokens or changed state with `409 Conflict`.
- High-impact actions (`stop`, cancelling a writer with a dirty tree, a cycle-cap override) require typed confirmation of the target `runId` prefix.

### 4.3 Audit trail

- Append-only local JSONL (`<data-dir>/control-audit.jsonl`, mode `0600`), rotated and retained like `history.jsonl`.
- Fixed allowlisted fields: `v`, `at`, `auditId`, `idempotencyKey`, `actor` (`owner-ui`, `owner-cli`, `policy`), `action`, `targetRunId`, `targetToolCallId`, `capabilityVerified`, `confirmationId`, `preState`, `postState`, `processTerminalState`, `gitIndexUnchanged`, `outcome` (`accepted`, `rejected`, `failed`, `noop`), `reasonCode`.
- Never recorded: steer prose, file contents, diffs, command strings, raw local paths, credentials or environment variables.

## 5. Safe writer recovery

Mutation-capable writers (`pcc-observability`, `pcc-data`, `pcc-backend`, `pcc-frontend`) hold checkout state and need stricter recovery than read-only roles:

1. **Single writer per worktree.** Refuse to launch or revive a second writer in the same `cwd` or worktree while an earlier writer lacks `processTerminal.state === "observed"` or a confirmed dead runner PID. The writer lease or lock is released only on that proof.
2. **Checkpoint before termination.** Prefer `checkpointBeforeDeadlineMs` or an acknowledged checkpoint `steer` before `interrupt` or `stop`, giving the writer a turn boundary to report changed files and test state.
3. **Preserve tree and index.** Never run `git reset --hard`, `git checkout -- .`, `git clean -fd` or `git stash drop`. Verify the staged index with `git write-tree` (the `preserveStagedIndex` semantics) and require explicit inspection of `git status` and partial diffs before any retry or fallback launch.
4. **Handoff artifact.** On checkpoint, persist a sanitized handoff record (changed paths, test state, remaining work) that a replacement or resumed writer consumes deterministically.
5. **One reconciled fallback maximum.** After a writer fails, times out or is interrupted, reconcile partial writes first, then allow at most one documented fallback launch (Ollama to Z.AI per `docs/PI.md`). If the fallback fails, the task becomes `blocked` and orchestration stops.

## 6. Failure semantics

| Condition | Required behavior |
| --- | --- |
| Capability absent or disabled | Fail closed (`capability-unavailable`); hide or disable the action with an explicit reason; never fall back to shell kills or external CLIs |
| Target missing or already terminal, or stale `toolCallId` | Deterministic `noop` or `409` (`target-already-terminal`, `stale-tool-call-id`); never target a later call or a different run |
| Steer or cancel delivery fails or times out | Record `failed`; do not auto-escalate to `stop`; surface a retryable error with exact state |
| `processTerminal` stays `pending` or `unknown` | Hold the writer slot, report `terminal-proof-unobserved`, block automatic respawn or fallback until proof or explicit owner confirmation; detect orphaned runner processes by PID and boot identity |
| Conflicting concurrent requests | Serialize per `runId` with an in-memory mutex and `idempotencyKey` deduplication; the second conflicting request fails closed with `409` |
| Audit log unwritable or disk full | Fail closed before dispatch (`503 audit-unavailable`); no unaudited mutation is permitted |
| Quota unknown or HTTP 429 | Respect `Retry-After`; refuse the Ollama launch and route to the documented fallback or stop `blocked` |
| Control bridge or server failure | Degrade gracefully to read-only observability; the dashboard keeps working without control affordances |
| Crash or restart mid-operation | On restart, load pending audit intents, reconcile against live `status.json` and `processTerminal`, mark unresolved intents `reconciled-unknown`, and never replay unfinished mutations |

## 7. Explicit owner approval gate (required before any Phase 2 work)

No implementation may begin until the owner approves a separate backlog task that names:

1. The exact subset of runtime-supported actions approved for Phase 2 (for example `steer-checkpoint` and `command.cancel` only, versus `interrupt` and `stop`).
2. The local authentication mechanism (from PCC-006) that protects mutating endpoints.
3. The retention and file-permission requirements for `control-audit.jsonl`.
4. Explicit sign-off that `--enable-control-plane` stays off by default and is incompatible with `--demo`.

### Owner sign-off checklist

- [ ] Approved action allowlist recorded in the task file.
- [ ] Capability matrix re-verified against the then-installed Pi and pi-subagents versions.
- [ ] Local authentication design accepted.
- [ ] Audit retention and permissions accepted.
- [ ] Read-only default and demo incompatibility confirmed.
- [ ] Verification plan includes failure-semantics tests for every row of section 6.
- [ ] Rollback plan: removing the flags restores the exact read-only v1 behavior.
