# CR-CRU-302 — the velocity day view draws the last seven days

**Status:** COMPLETED 2026-12-14 · filed 2026-12-09 · on the user's report and ruling (2026-12-09, screenshots of Model B's 1.0.0 velocity card on the production 0.5.0 board)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-022 §S5 and F18 §1 (the Velocity card); F18 §1b (its day | week switch)

## Context

The Project band's Velocity card draws one bar per day of the focused release, every day since it started. On Model
B's 1.0.0 (105 days, 611 points) the day view shows the dashed rate line and no bars; the week view draws its 15 bars.

The bars are there with no width. `.app-velocity-bars` lays them out in a flex row with a fixed 4 px gap, and each
`.app-velocity-bar` is `flex: 1 1 0`. 105 bars leave 104 gaps, 416 px, against a card about 300 px wide, so nothing is
left for the bars. Any release past about 75 days loses its day bars this way. The figures are right: 611 ÷ 105 is the
5.8 pts/day the card shows, and the week bars sum to the same 611.

The user ruled on 2026-12-09 that the day view shows only the last seven days, so the bars show the day-to-day change,
while the rate stays the release's own.

## Scope

- **§S1 — seven bars.** The day view draws one bar per day for the last seven days, ending today, today included. A
  release that started less than seven days ago draws all its days.
- **§S2 — the rate is the release's.** The figure (`pts / day`) and the dashed line stay the release's rate since it
  started, exactly as today. The bars' height scale takes in that rate, so the line always sits within the chart.
- **§S3 — the labels.** The meta line under the bars names the span it draws and says the dashed line is the release's
  rate, for example "last 7 days · 12/03 … 12/09 · dashed = the release's rate · today counts". The covers line above
  ("1.0.0 so far · 105 days · 611 pts") is unchanged. The bars' accessible label names the last seven days.
- **§S4 — the week view is unchanged.**
- **§S5 — the contracts** (locked at gap analysis, 2026-12-14):
  - **The bars** are the last `n = min(7, days.length)` entries of the velocity answer's `days`, in order. Each is one
    `.app-velocity-bar` in `[data-testid="velocity-bars"]`, and its `title` is unchanged (`<YYYY-MM-DD> · <pts> pts`).
  - **The height scale** is `max(1, rate, the drawn days' points)`. The dashed line uses the same scale.
  - **The meta line** reads `last <n> day<s> · <M/DD first> … <M/DD last> · dashed = the release's rate · today
    counts`, with the first and last drawn days in the card's existing `M/DD` day format.
  - **The bars' accessible label** reads `story points of <release> merged per day over the last <n> day<s>`.
  - **A visible width** means each bar's rendered width is greater than zero in a real browser at the card's normal
    width.

## Acceptance criteria

- **AC1:** for a release of more than seven days, the day view draws exactly seven bars, for the last seven days
  ending today, each with a visible width, read in a real browser at the card's normal width.
- **AC2:** for a release of fewer than seven days, the day view draws one bar per day since it started.
- **AC3:** the day view's figure and dashed line equal the release's points merged since it started divided by its
  days, today included, as today, and the dashed line is drawn within the chart.
- **AC4:** the meta line names the seven-day span and says the dashed line is the release's rate.
- **AC5:** the week view, the phone foot strip, the release band and the forecast read exactly as today.

## Non-goals

- The velocity answer from the server (`…/analytics/velocity`); the seven days are taken from the days it already
  returns.
- The week view's layout.

## Estimated size

1 point.

## Close-out (2026-12-14)

Plan 315.

- **Gap analysis** (orchestrator, `test-reports/work/reports/cr302-gap-report.md`): every contract was locked in the
  spec as §S5 before any cycle (`9f80053c`), and no cycle had to stop and ask.
- **Cycle 1193, RED/GREEN:**
  - RED `1c095264`, which includes one approved migration.
  - GREEN `f32022bc`: the day view draws the last `min(7, days)` days on one scale with the rate. The CHANGELOG is
    `af2a4af9`.
- **Cycle 1194, VERIFY:** APPROVE, with two notes.
- **Cycle 1195, FIX:** N1 and N2 were fixed (`af2a4af9..a1405cd4`). The dashed line at the top of the scale is drawn
  inside the chart, and a now-misleading test was renamed.
- **The full pre-merge gate** passed 16,960/0 in 32m30s.

