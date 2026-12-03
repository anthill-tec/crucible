# CR-CRU-284 — a wave box draws as many CRs as it has room for, in every lane

**Status:** COMPLETED (shipped 2026-12-03 on develop) · filed by the user from a production 0.4.0 observation, 2026-12-01 · revised after gap analysis and
user rulings (2026-12-03)
**Type:** patch
**Priority:** medium.
**Depends on:** CR-CRU-085, CR-CRU-096
**Revises:** CR-CRU-085 §S2 (the row-cap ruling), AC4, AC5, AC9 and its Risk; CR-CRU-096 §S5.2, §S5.3, AC10, AC11 and
AC11a (see §S6)
**Labels:** ui, roadmap, multi-track, zone-2
**Phase:** design
**Design reference:** CR-CRU-078 §S2 (zone 1's MEASURED window), CR-CRU-085 §S2 (the row-cap ruling), CR-CRU-096 §S5.2 (the shipped row cap)

## Context

On a multi-track project the Roadmap's wave box shows scheduled CRs for the FIRST tracks only; the later lanes are
drawn, labelled, and empty, while their CRs sit inside the single `+N more` pointer. Observed by the user on
production 0.4.0: a `WAVE 1 · 4 TRACKS` box drew four rows on `track-1` and one on `track-2`, left `track-3` and
`track-4` empty, and stated `+5 more — see the table below` — the box answered "what is each track taking up next?"
for one track and a half out of four. `develop` carries the same code, so 0.5.0 has it too.

It is not a rendering slip. `focusedReleaseView` (`public/app-logic.mjs`) trims each box to `ROADMAP_WAVE_ROWS = 5`
actionable rows in queue order (`actionable.slice(0, ROADMAP_WAVE_ROWS)`) BEFORE laning, and CR-CRU-085 §S2's
row-cap ruling then forbids laning from widening that set: "The wave's row cap is unchanged … lanes PARTITION those
shown rows … a track whose members are all beyond the cap still draws its lane, with its label and no rows". A fixed
five rows spent in queue order cannot show every lane's head of queue — the budget is both fixed AND spent in queue
order, the two facts this CR changes.

**The user's rulings, 2026-12-01:**

1. **The number of CRs displayed is not limited by a fixed number but by the available space.**
2. **The space is distributed EVENLY across the tracks: every track shows at least one CR in visible order, rather than one
   track's CRs filling the box over another's.**

**The gap analysis (2026-12-03, `test-reports/work/reports/cr284-gap-report.md`) found** that nothing bounds a wave
box's height today: `.app-flow-wave` and its body are content-sized, zone 2 takes its tallest child's height, and the
pane scrolls. Measuring the box itself would loop (rows set the height, the height sets the rows), so ruling (1) needs
a room that does not depend on the box's content. Zone 1 already has the shape: its window is
`floor(track width / gate pitch)`, both MEASURED, a CSS-owned pitch realised on a hidden ruler, metrics held outside the
render tree, re-measured through a `ResizeObserver` and a window `resize` (CR-CRU-078 §S2).

**The user's rulings on the gap analysis, 2026-12-03:** one CR, not split; the room is a CSS-owned share of the
viewport; more lanes than rows → a floor of one row per served lane; and the recommendations R2–R8, B2 and N2, as
written into §S1–§S6 below.

## Scope

### §S1 — the room

- **The room** is a CSS-owned share of the viewport's height, declared once in `public/styles.css` as a custom
  property (`--app-flow-room`, proposed `40dvh`), and realised on a hidden, out-of-flow probe in zone 2 whose size never
  depends on the boxes' content. Its height is what the boxes measure; the logic never holds the value.
- **The pitches** are CSS-owned too, realised on hidden probes beside it, never constants in the logic:
  - the **row pitch** — one row plus the body's gap;
  - the **lane chrome** — what a lane adds around its rows (padding, border and the grid's gap), and its **minimum
    height** (its vertical label, so a lane is never shorter than its track id). A laned box's rows do not have one fixed
    height, so the budget is computed from all three.
- **The height model matches the drawn layout** (amended after VERIFY, 2026-12-03). Every gap is counted once, where the
  layout draws it: between two rows, between two lanes, between the rows and the pointer — never after a lane's last
  row, after the grid's last lane, or twice before the pointer; the last lane draws no divider; a lane whose label is
  taller than its rows costs its label plus the gap below it like any other lane. Each quantity is measured from a probe
  built from the same rules as what it stands for (for example a real lane grid holding two empty lanes, set against one
  empty lane), never a pixel number restated. So a box draws a row whenever one more fits, and never overflows its room
  above the floor. VERIFY measured the first model holding back a row that fit: it charged a four-lane box 22px it does
  not draw (`4L + 6` px for L lanes).
- **Each wave box gets the whole room** while waves sit side by side on zone 2's horizontal axis. A release whose boxes
  wrap stacks boxes whose budgets together exceed the room; that is a known overflow, recorded, not solved here.
- **What the box spends the room on:** its header and roll-up (measured from the drawn box — they do not depend on its
  rows), its running rows (§S2), the reserved pointer slot (§S3), and its lanes' chrome; what is left is dealt as rows.
- **Re-measuring** follows the element: a `ResizeObserver` on the probe plus a window `resize` listener (the portable
  half the tests drive), torn down on remount, with the metrics held outside the render tree so a poll or SSE update
  re-renders with the last measurement. A changed measurement re-renders only the boxes' bodies, never all three zones.
- **Published:** each box states what it measured as `data-room-height`, `data-row-pitch` and `data-row-budget`
  (zone 1's `data-*` precedent). Never `data-window-*`, `data-hidden-*` or `data-page-*` — CR-CRU-096 AC18 stands.
- **`ROADMAP_WAVE_ROWS` leaves the logic.** A box's budget is a pure function of the measured inputs, in the style of
  `stripWindowSize`, and like it answers 0 when an input is unmeasured — no fallback constant.

### §S2 — the even deal

- **A pure per-box dealer** in `public/app-logic.mjs` takes the box's members (in the server's published order) and the
  measured inputs, and returns the drawn rows and the hidden count. `focusedReleaseView` keeps publishing each box's
  laned, unbudgeted order; the budget is applied in a per-box binding in `public/app.js`.
- **Running rows are drawn first and use the room.** Every `IN_PROGRESS` member is drawn, as today; its height is
  subtracted before the deal. This reverses CR-CRU-096 AC11a's "a running CR EXTENDS the list; it never DISPLACES":
  in a bounded room a running CR takes a scheduled row's room.
- **The buckets:** each laned track is one bucket, in the order its lane is drawn; a laned box's untracked members are one
  more bucket, last, because they draw below the lane grid. An unlaned (Solo) box is one bucket.
- **The deal:** a bucket is served when it has an actionable (scheduled) member. Every served bucket draws its head of
  queue first; then rows are dealt round-robin over the served buckets, each bucket in its own published order, while
  the box still fits its room. A merged-only or running-only bucket claims no scheduled row; its lane is still drawn,
  labelled, and empty of scheduled rows.
- **The floor:** every served bucket draws at least its head, even when that exceeds the room. A box with more served
  lanes than rows that fit grows past its room. So `nextCr` is always a lane's true head of queue (CR-CRU-096 AC12).
- **An unlaned box** reduces to today's rule with its measured budget in place of five: the first B actionable members
  in published order, plus every running member.
- **The order drawn** is still the published order within each lane; the box re-derives nothing.

### §S3 — the remainder

- **One pointer per wave**, as today: `+N more — see the table below`, the body's last child, drawn only when N > 0,
  where N = actionable members − dealt scheduled rows. Zone 3's table has no per-track grouping a per-lane pointer could
  name. No lane carries a pointer.
- Its slot is always reserved in the budget, so the pointer appearing or disappearing can never change the room and
  set off a measuring loop.

### §S4 — before the first measurement

- An unmeasured box draws its header, its roll-up and its lanes' labels, and **no rows and no pointer** — never a stale
  `+<all> more`. The first measurement follows on the next tick, as zone 1's does; later renders reuse the held
  measurement and never flash.
- A loose group (members with no wave) is never budgeted, as today (CR-CRU-096 AC18a).

### §S5 — the real-engine proof

- happy-dom does no layout, so the unit and integration tests drive the measured inputs through their
  `getBoundingClientRect` stubs (zone 1's `layout` variable and `resize` event), which gain entries for the room and
  pitch probes.
- **The measurement itself is proven in a real browser** by an e2e feature: on Chromium, a four-track wave shows every
  track's head of queue, and resizing the viewport taller draws more rows and shorter draws fewer, with the pointer's
  count following.

### §S6 — the rulings this revises

- **CR-CRU-085:** §S2's row cap ("unchanged … lanes PARTITION those shown rows"), AC4 ("its row cap and its single
  `+N more` all render exactly as they do today"), AC5 and AC9 (the node count and `+N more` identical with and without
  lanes — the even deal and the lane chrome change both), and its Risk ("a lane must partition the rows the wave already
  shows, never widen or re-derive them"). AC4's "no `+N more` inside a lane" stands.
- **CR-CRU-096:** §S5.2 ("the rows are the top of the scheduled queue … five by default"), §S5.3 ("outside those five"),
  AC10 and AC11 ("five by default", "outside the top five"), and AC11a (a running CR extends, never displaces). AC17
  ("the wave's height grows with the rows shown, not with membership") and AC18 (no `data-window-*` in zone 2) stand.
- Each revised spec gets a one-line "Revised by CR-CRU-284" note at the ruling; its text is otherwise left as shipped.
- The approved design artifact `.lavish/crucible-workflow-flowchart.html` shows five rows and `+2 more`; its five is an
  example, not a rule, and the artifact is unchanged.

## Acceptance criteria

- [ ] **AC1 — measured, not fixed.** With the stubbed room at two heights, an unlaned box with more actionable members
  than fit draws two different row counts, each `floor` of what fits — never a fraction of a row — and its pointer states
  the rest. Each box publishes `data-room-height`, `data-row-pitch` and `data-row-budget`; zone 2 publishes no
  `data-window-*`, `data-hidden-*` or `data-page-*` attribute. Proven by behaviour, never by reading a source file.
- [ ] **AC2 — the even deal (the production case).** A wave with four tracks whose queue order puts four of `track-1`'s
  CRs first draws, with room for five rows, the heads of `track-1`, `track-2`, `track-3` and `track-4`, then `track-1`'s
  second; each lane's rows are in published order; the pointer reads `+N more` with N the rest. With room for more,
  rows are dealt round-robin while the box fits.
- [ ] **AC3 — the floor.** With room for fewer rows than served lanes, every served lane still draws its head, the box
  exceeds its room, and the `next` marker is on a lane's head of queue.
- [ ] **AC4 — lanes that claim nothing.** A merged-only lane and a running-only lane are drawn, labelled, and claim no
  scheduled row; an empty lane is drawn when a track has no scheduled member.
- [ ] **AC5 — running rows and untracked rows.** Every running member is drawn, and a running member uses room: with the
  same room, adding a running member to a full box draws one scheduled row fewer and the pointer counts one more. A laned
  box's untracked members are dealt as the last bucket and drawn below the grid.
- [ ] **AC6 — one pointer.** One `+N more — see the table below` per wave, the body's last child, only when N > 0; no
  lane carries one; adding or removing the pointer does not change the measured room.
- [ ] **AC7 — re-measured.** A window `resize` that changes the room re-deals the boxes; a poll or SSE re-render with an
  unchanged room keeps the same rows without re-measuring; a remount tears down the previous observer and listener.
- [ ] **AC8 — before measurement.** Before its first measurement a wave box draws its header, roll-up and lane labels and
  no row and no pointer; a loose group is never budgeted.
- [ ] **AC9 — the real engine.** An e2e feature on Chromium: a four-track wave shows every track's head; a taller viewport
  draws more rows and a shorter one fewer, with the pointer's count following.
- [ ] **AC10 — the locked tests revised.** The suites that pinned five rows or the queue-order deal
  (`roadmap-track-lanes`, `roadmap-wave-rows`, `roadmap-wave-rollup`, `roadmap-flow-axis`, `roadmap-wave-drops-dead-crs`,
  `roadmap-release-focus`, `unit/wave-loose-box-truthful`, and the Chromium `roadmap-visual-grammar` geometry) now
  prove the measured, evenly dealt rows, keeping what each proves about the rest of the box; the suites with small boards
  gain stub entries for the room and pitch probes and keep their assertions.
- [ ] **AC11 — docs.** The "Revised by CR-CRU-284" notes in CR-CRU-085 and CR-CRU-096 (§S6); `public/app-logic.d.mts`'s
  `rows` and `lanes` comments; a CHANGELOG `[Unreleased]` entry; the known wrap overflow recorded where the axis is
  ruled in `styles.css`.
- [ ] **AC12 — the model is exact** (amended after VERIFY). With rooms set at the boundary, a box draws one more row
  when its room grows by exactly what that row adds, and none before; this holds unlaned with and without a pointer,
  laned at two and four lanes, and with a lane whose label is taller than its rows. In a real browser, whenever
  `+N more` is drawn, the box's height is ≤ its room and its height plus the next row's would exceed it.
- [ ] **AC13 — the floor, rendered** (amended after VERIFY). With room below the served lanes' heads, the rendered box
  draws every lane's head, its `next` marker is on a lane's head, and the pointer states the rest.
- [ ] **AC14 — zone 1 re-measures on screen** (amended after VERIFY; user ruling 2026-12-03). The release strip's
  measurer attaches when its zone is in the page, as zone 2's does, so after the Roadmap tab is opened a live window
  resize re-windows the strip on screen; proven in a real browser.

## Estimated size

8 points: the room, probes and measuring code with its re-measure and teardown (2), the pure dealer and the per-box
binding (2), revising about ten integration suites, two unit suites and the Chromium geometry, plus the stub entries in
about twenty small-board suites (3), the e2e proof and the docs (1).

## Non-goals

- Zone 3's table, which remains the detail surface the pointer names.
- Zone 1's strip, whose measured window is the precedent here and is unchanged — except that its measurer attaches
  when its zone is in the page (AC14): VERIFY found it loses its listeners to the same double build zone 2 did, and the
  user ruled it fixed here.
- Scrolling a wave box, or any new paging affordance inside it.
- A per-lane pointer.
- Solving the overflow of a release whose wave boxes wrap.

## Close-out (2026-12-03)

Plan 297. The gap analysis found nothing bounded a wave box's height, so ruling (1) needed a room; the user kept one
CR (re-sized 3 → 8 points), ruled the room a CSS-owned share of the viewport (`40dvh`) and a floor of one row per
served lane, and accepted R2–R8.

- **Cycle 1122 (§S2):** RED `84606ebc` (68 unit tests of the pure dealer); GREEN `54ca96ad` (`dealWaveRows`).
- **Cycle 1123 (§S1, §S3, §S4, AC10):** RED `f3cc4c66` (the room suite, a shared box-model helper, the locked suites
  revised); GREEN `02d033ac`, finished by a second agent after one test literal was approved; the box's own padding and
  border count against the room. The user accepted the lane label's `align-self: start` (its divider spans the label).
- **Cycle 1124 (§S5, AC11):** RED `8880517d` (the Chromium proof) found a live resize never re-dealt the box: one
  render flush built zone 2 twice and the detached copy retired the live one's listeners; fix `5c9b6949` binds them on
  attachment; docs `794543e2`.
- **Cycle 1125, VERIFY:** APPROVE, no must-fix.
- **Cycle 1126, FIX (user-chosen):** spec amended (`f5b94281`: §S1's height model matches the drawn layout, AC12–AC14);
  RED `d2b4ac00`; FIX `e0cc866c` (eight probes, the exact model — the first over-counted `4L + 6` px and held back a row
  that fit — the dealer split, zone 1's measurer bound on attachment, the NITs); CHANGELOG `f041b55f` (the label sits
  at the top of a tall lane).
- **Pre-merge gate (cycle 1126):** 16,534 passed, 0 failed, in 28m37s (bun 5,373, python unit 4,211, python integration
  6,950).
