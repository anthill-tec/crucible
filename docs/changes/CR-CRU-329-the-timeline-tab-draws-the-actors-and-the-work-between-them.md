# CR-CRU-329 — the Timeline tab draws the actors and the work between them

**Status:** FILED 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19)
**Type:** feature
**Depends on:** CR-CRU-323, CR-CRU-324
**Release:** 1.1.0, wave 15
**Points:** 13
**Design reference:** `docs/research/DN-crucible-agent-activity.md`; storyboard `.lavish/crucible-v2-design.html` §telemetry; Model B #1876, #1878, #1893, #1895; Sandesh #1890

## Context

Model B #1876 asks for a timeline to navigate by, like neural-swarms'. Storyboard F32 is approved.

## Scope

- **A workspace tab, Timeline**, beside Workflow, Runs and Roadmap. It is scoped to a CR, a wave or a release, and
  opens on the CR in progress, or the latest wave when nothing is running.
- **Lanes.**
  - One lane per actor, with its spend against its cap as a label and as a rising area.
  - Idle, not started and done spells shown as boxes; runs and reported state changes as ticks.
  - Cycle boundaries.
  - Curved edges for dispatch (solid), report (dashed) and message (dotted), coloured by the sender.
  - Another project's orchestrator on an external lane.
- **Scale and scroll.** The axis scales to the scope, and the view scrolls horizontally, with lane labels pinned,
  zoom, and fit-to-scope.
- **Interaction.**
  - Hover scrubs.
  - A click opens that moment's session, run or message (subject, ids and Sandesh project).
  - Replay at 1×, 4× or 16×.
- **Depth and density.**
  - Records replay in full. Evicted ticks are drawn as one straight rise.
  - A wave or release scope groups lanes by role, and a click opens a role's sessions.
- **Completeness.** Sandesh reports without retry, so the view never claims to show every message.

## Acceptance criteria

- **AC1:** the tab draws a CR's sessions, runs, cycle boundaries and interactions in time order, matching the records;
- **AC2:** the axis rescales with the scope and the view scrolls horizontally with labels pinned;
- **AC3:** hover, click and replay work as described, and replay ends at the scope's last record;
- **AC4:** a cross-project message is drawn to an external lane;
- **AC5:** a wave scope stays responsive with a wave's worth of sessions (the CR-CRU-235 bar).

## Non-goals

- the phone and tablet bands (deferred past 1.1.0); vendor tool calls.
