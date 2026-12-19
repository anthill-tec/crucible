# CR-CRU-326 — the agent card shows its session live, and a cycle keeps its sessions

**Status:** FILED 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

The user sees an agent's work only when its final report arrives. Storyboard F27, F29 and F30 are approved.

## Scope

- **The agent card (F27).**
  - Compact by default, in three lines: who; then state, role, cycle, model and time so far; then spend against
    the role's cap.
  - ▾ expands it in place to the session: harness, provider, model, effort, recent actions (the reported events
    only), and spend with the start-of-session context apart.
  - It updates live over the SSE feed. Unknown spend reads unknown.
- **A crashed agent (F29)** leaves its session as abandoned, with its last spend.
- **Workflow (F30).** A cycle lists its sessions with build, check or rework spend by the cycle's kind, and a CR
  shows its pre-plan sessions.

## Acceptance criteria

- **AC1:** a live session's card updates as its reports arrive, without a reload;
- **AC2:** the card expands and collapses in place, in the Project pane at its narrowest width;
- **AC3:** an abandoned session stays visible under its cycle after its agent is pruned from the rail;
- **AC4:** a CR's pre-plan work shows on the CR, not on a cycle.

## Non-goals

- vendor tool calls; the phone and tablet bands (deferred past 1.1.0).
