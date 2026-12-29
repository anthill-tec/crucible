# CR-CRU-348 — a release is followed down to the run that proves it

**Status:** FILED 2026-12-29 · its design approved by the user on the monitoring page, 2026-12-29 · asked for by Genesis's mainline (Sandesh #3378), for the user · filed by the user's leave, 2026-12-29
**Type:** feature
**Depends on:** CR-CRU-347
**Release:** 1.2.0, wave 14
**Points:** 5, to be scored again at its gap analysis
**Design reference:** `docs/design/crucible-monitoring.html`

## Context

The board can be followed from release to run, but several steps exist only as HTTP routes: the forecast, milestones, gate decisions and the timeline. A failed gate stays failed in every list, even when a later one passed.

## Scope

- Read verbs, or fields of those there are, for what only the routes give: forecast, milestones and gate decisions, orchestrator events, and a stretch of the timeline for one release, CR or cycle.
- Each answer's `help[]` names the next step down, with the id filled in: release, wave, track, CR, cycle, run, decision.
- **A failed gate says whether it still stands,** or which later gate of the same scope passed it.

## Acceptance criteria

- **AC1:** starting from `monitor`, a failed gate is followed to its run and to the decisions on its findings by the commands each answer offers, with no id looked up elsewhere;
- **AC2:** a failed gate with a later pass of the same scope reads *superseded* and names that pass; one without reads *standing*;
- **AC3:** a timeline stretch answers in time order, in pages, for one release, CR or cycle;
- **AC4:** none of these reads writes anything (as CR-CRU-347's AC2);
- **AC5:** a message is shown with its subject, its parties and its time, and never with its text.

## Non-goals

Waits by kind, and waiting apart from being blocked (the event record's CRs); chores (CR-CRU-333 to 336).
