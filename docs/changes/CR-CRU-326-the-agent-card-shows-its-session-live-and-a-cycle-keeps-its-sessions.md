# CR-CRU-326 — the agent card shows its session live, and a cycle keeps its sessions

**Status:** COMPLETED 2026-12-25 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

The user sees an agent's work only when its final report arrives. Storyboard F27, F29 and F30 are approved.

## Scope

- **The agent card (F27)** shows its agent's newest session. An agent without one keeps today's card.
  - Compact by default, in three lines: who; then state, role, cycle, model and time so far; then spend against
    the session's cap. In the narrowest pane it is still three lines, all inside the card: a long agent id is cut at its start, so
    its cycle and role still show, and the model always keeps room to be read.
  - ▾ expands it in place to the session: harness, provider, model, effort, plan, recent actions (the reported events
    only: start, state changes, runs, spend, end), and spend with the start-of-session context apart.
  - It updates live over the SSE feed. What nobody reported reads unknown.
  - Spend is its cost and its tokens; a cost on a plan is marked notional. Over its cap it says so, and nothing turns red.
- **A crashed agent (F29)** leaves its session as abandoned, with its last spend and when that was reported.
- **Workflow (F30),** in Now and in History.
  - A cycle lists its sessions: role, model, how each ended, its verdict and its time; and their spend as build, check or rework by the
    cycle's kind: red-green is build, verify is check, fix is rework.
  - A CR lists the sessions that name it and no cycle, such as a gap analysis, apart from its cycles.
  - A sum says how many of its sessions it couldn't price.
  - A CR shows its sessions as soon as it is open, however it was opened, and keeps them while the page reads again.
- **Reads.** A page reads only the sessions it shows, however many the project holds. A session's report is announced as a change of its own kind,
  and a page re-reads nothing else for it.

## Acceptance criteria

- **AC1:** a live session's card updates as its reports arrive, without a reload;
- **AC2:** the card expands and collapses in place, in the Project pane at its narrowest width;
- **AC3:** an abandoned session stays visible under its cycle after its agent is pruned from the rail;
- **AC4:** a CR's work outside any cycle shows on the CR, not on a cycle;
- **AC5:** a cycle's spend reads as build, check or rework by its kind, and says when part of it is unknown.

## Non-goals

- vendor tool calls; an agent's share of a plan's quota; a gate's own spend; the phone and tablet bands (deferred past 1.1.0).
