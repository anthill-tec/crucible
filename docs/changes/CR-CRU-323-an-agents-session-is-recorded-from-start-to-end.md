# CR-CRU-323 — an agent's session is recorded from start to end

**Status:** COMPLETED 2026-12-22 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** none
**Release:** 1.1.0, wave 13
**Points:** 8
**Gap analysis:** 2026-12-22 (`test-reports/work/reports/cr323-gap-report.md`). Pre-review: none — the user's ruling
2026-12-16
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

Model B's dispatcher starts each role agent and reports for it. Today the board keeps only a live `agents` row, which heartbeats overwrite and unregistering removes, so nothing of a finished or crashed agent's work remains.

## Scope

- **The session record.** A session holds:
  - the agent id, the role and the actor kind (agent or orchestrator);
  - harness, provider, model and effort;
  - its attribution: the cycle; else the CR, for work before a plan exists; else the project;
  - started and ended;
  - its end state: done, abandoned or unknown;
  - its verdict, and for VERIFY the ACs met;
  - the role's cap, and its spend (§S3).

  A session is a record: retention never evicts it.
  - It has its own id, which `session-start` answers. An agent id may be used again, so the later verbs name the session, or
    mean the agent's open one. Starting a session for an agent that still has one open ends the earlier one: as abandoned at
    its last sign of life when it already reads so, else as unknown.
  - The verdict is kept as reported: its words are Model B's.
  - A role agent's session may name only a CR, or neither. Such a start binds the live row to no cycle, and leaves in place a
    cycle the agent has already registered with.
  - A session never ends before it starts. A reported time further ahead of the board's clock than a small skew is refused, and
    an end with no time given is now, or the start when that is later.
  - A report naming a session and an agent that isn't its own is refused, and so is a field the report doesn't have.
- **The client verbs, on every stack client** (a new shared module):
  - `session-start`, `session-state` (working, blocked or done), `session-spend` and `session-end`.
  - Every report also counts as the agent's heartbeat.
  - `session-start` upserts the live `agents` row, so the rail behaves as today.
- **Spend as reported.**
  - Tokens by category, as the harness gives them: input, output, cache read, cache creation, and thinking or
    reasoning. Context loaded at the session's start is kept apart from the work's own tokens where the harness
    reports them apart.
  - Plan or pay-per-token, and any cost the harness reports itself.
  - Spend not given reads unknown, never 0.
  - Each report gives the running totals so far, so a repeated or lost report does no harm: the latest wins.
- **Telemetry and records.** State changes and spend reports are telemetry: they feed the live view, and retention
  may evict them. The session keeps its latest totals. Telemetry has its own cap: it never counts against test runs or pushes
  one out. One session's read gives its newest reports and says how many there are; the rest are read in pages.
- **Abandoned.** A session never reported as ended becomes abandoned once its agent's liveness decays to a
  tombstone, and it keeps the spend last reported.
  - Silence is measured from the last sign of life, the session's own reports or its agent's, and outlasts the agent's row.
  - It is a reading, not an end: a later report brings the session back, and a reported end always stands.
  - Spend may still arrive after the end. It updates that session alone, and is no sign of life for a newer one.
  - An orchestrator's session is never abandoned for silence.
- **A versioned report schema** describes each verb's report, shipped with the clients.
- **The sessions read** answers a project's sessions, filterable by cycle, CR and agent.

## Acceptance criteria

- **AC1:** a dispatcher-style caller can start, update, spend on and end a session through every client, and the session is read back with every field it was given;
- **AC2:** a field never given reads as absent or unknown, never 0;
- **AC3:** a session bound to a cycle is attributed to it and its CR; one naming only a CR is attributed to the CR; one naming neither is attributed to the project;
- **AC4:** a session whose agent tombstones without an end reads abandoned, with its last spend;
- **AC5:** retention leaves every session in place while it evicts state and spend reports;
- **AC6:** the help and the RUNBOOK describe the verbs and the schema.

## Non-goals

- stopping or capping an agent; vendor tool calls; cost derivation and quota (CR-CRU-327).
