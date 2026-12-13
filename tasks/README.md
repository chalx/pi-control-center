# Local backlog

Each PCC-NNN.json is a task: ID, title, priority, status, explicit dependencies, agent routing, scope, non-goals, ACs, independent review and notes. Edit only through the parent orchestrator (or manually as owner). Historical GitHub issue numbers are provenance, not live dependencies. Do not sync issues or boards.

Statuses: backlog, ready, in_progress, qa, review, blocked, done. Both backlog and ready can start when dependencies are done; lower priority number then ID wins. An existing active task resumes before any new work. A blocked task must be explicitly reopened by the owner/parent after resolving its blocker. No simultaneous active tasks. AC results: pending, pass, fail, not_run, waived; evidence required for non-pending results; waiver requires explicit owner authorization. Review: pending, pass, fail. Done needs all ACs pass/waived, review pass and verified local integration. Record exact commands, exit codes, synthetic fixture provenance and blockers in the task file; do not record secrets or raw real session data.

```sh
npm run tasks
npm run task:next
npm run task:next -- PCC-001
```

The selector is deterministic, read-only and validates dependencies/cycles, active-task conflicts and completion metadata. It is not a security sandbox and does not itself execute or modify tasks. Start Pi in repository root and use /pcc-next or /pcc-next PCC-001. A task may be completed locally without a GitHub account; pushing remains owner-controlled.
