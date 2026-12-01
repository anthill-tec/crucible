# CR-CRU-284 — a wave box draws as many CRs as it has room for, in every lane

**Status:** PENDING · filed by the user from a production 0.4.0 observation, 2026-12-01
**Type:** patch
**Priority:** medium.
**Depends on:** CR-CRU-085, CR-CRU-096
**Labels:** ui, roadmap, multi-track, zone-2
**Phase:** design
**Design reference:** CR-CRU-078 §S2 (zone 1's MEASURED window), CR-CRU-085 §S2 (the row-cap ruling), CR-CRU-096 §S5.2 (the shipped row cap)

## Context

On a multi-track project the Roadmap's wave box shows scheduled CRs for the FIRST tracks only; the later lanes are
drawn, labelled, and empty, while their CRs sit inside the single `+N more` pointer. Observed by the user on
production 0.4.0: a `WAVE 1 · 4 TRACKS` box drew four rows on `track-1` and one on `track-2`, left `track-3` and
`track-4` empty, and stated `+5 more — see the table below` — the box answered "what is each track taking up next?"
for one track and a half out of four. `develop` carries the same code, so 0.5.0 has it too.

It is not a rendering slip. `public/app-logic.mjs` trims each box to `ROADMAP_WAVE_ROWS = 5` (`roadmapRelease…`,
the `actionable.slice(0, ROADMAP_WAVE_ROWS)` at the box loop) BEFORE laning, and CR-CRU-085 §S2's row-cap ruling then
forbids laning from widening that set: "a track whose every member is merged or beyond the cap still gets its lane,
labelled and empty, and laning never widens the drawn set" (AC4 keeps the cap, the roll-up and the single wave-level
`+N more` as CR-CRU-096 left them). A fixed five rows shared across four lanes cannot show every lane's head of queue,
so the box answers the question "what is each track taking up next?" with silence for most tracks, and it does so
because the budget is both fixed AND spent in queue order — the two facts this CR changes.

**The user's rulings, 2026-12-01:**

1. **The number of CRs displayed is not limited by a fixed number but by the available space.**
2. **The space is distributed EVENLY across the tracks: every track shows at least one CR in visible order, rather than one
   track's CRs filling the box over another's.**

Zone 1 already answers (1) and says why: both of its inputs are MEASURED, the window holds
`floor(track width / gate pitch)` gates and never a fraction of one, the remainder becomes the count-bearing
affordance, and "a constant would satisfy every fixture and still be wrong the moment the project rail collapses"
(CR-CRU-078 §S2/AC3/AC4, re-measured through a `ResizeObserver`). Zone 2's wave box takes the same rule, vertically,
and (2) decides how the measured budget is spent once it is laned.

## Scope (to be settled at gap analysis)

- **The budget.** The box's drawn rows are decided by its measured room and the CSS-owned row pitch, never by a
  constant: `ROADMAP_WAVE_ROWS` leaves the logic, the box publishes what it measured (zone 1's `data-*` precedent), and
  a re-measure follows the element, not a frame tick. **Open:** which box is measured (the wave body, the zone-2 pane,
  or the viewport remainder), where the pitch is declared, and what the budget is before the first measurement — the
  server-rendered/first-paint frame must not flash a wrong row count.
- **Laning — the ruled distribution.** The measured budget is dealt EVENLY across the lanes, not spent in queue order:
  every lane with a scheduled member draws at least its own head of queue before any lane draws a second row, and the
  rows that remain after that first pass are dealt round-robin until the room runs out. A lane's rows stay in the
  server's published order, so "visible order" is the queue's order within each lane and the box re-derives nothing.
  **Open:** what happens when the lanes outnumber the rows that fit — whether the box grows to its lane count (a floor
  of one row per lane), or the lanes that cannot be served are drawn labelled-and-empty and counted in the remainder;
  and whether a lane's merged-only membership still claims a row of the budget (it should not).
- **The remainder.** `+N more — see the table below` must keep stating the truth under the new budget. **Open:**
  whether it stays one wave-level pointer or becomes per-lane.
- **The rulings this revises.** CR-CRU-085 §S2's row-cap ruling and AC4, and CR-CRU-096 §S5.2's shipped cap, are
  changed by this CR, not worked around; `tests/integration/roadmap-track-lanes.test.ts` (notably "a track whose every
  member is merged or beyond the row cap still draws its lane, with its label and no rows") and
  `tests/integration/roadmap-wave-*.test.ts` lock the present behaviour and are revised with them. An empty lane stays
  legitimate when a track genuinely has no scheduled member.

## Acceptance criteria

To be written at gap analysis.

## Estimated size

3 points, to be confirmed at gap analysis.

## Non-goals

- Zone 3's table, which remains the detail surface the pointer names.
- Zone 1's strip, whose measured window is the precedent here and is unchanged.
- Scrolling a wave box, or any new paging affordance inside it.
