# CR-CRU-301 — a shipped release's burndown shows how it shipped, not a forecast

**Status:** COMPLETED 2026-12-14 · filed 2026-12-09 · on the user's report (2026-12-09, a screenshot of 0.5.0's burndown)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** DN §7 and §8 (the forecast and schedule health); CR-CRU-091 (a release's declared target); CR-CRU-130 §S1 (a milestone's `deliveredAt`)

## Context

0.5.0 shipped on 2026-12-06 against a declared target of 2026-12-07. Its burndown, opened on 2026-12-09, still shows
it as a release in flight:

- the line runs on past the ship date to a "today · 0 pts" marker on 12-09;
- the forecast band shows "P50 12-09" and "P80 12-09", the instant the page was read;
- nothing on the chart or its header says the release shipped, when, or how that compared with its target.

`forecast` (`src/analytics.ts`) never asks whether the release has shipped. It simulates from `now`, so a release
with nothing left forecasts "today" every day after it ships. The board already records the ship date, as the
release milestone's `deliveredAt`.

## Scope

- **§S1 — the forecast answers "shipped".** For a release the board records as shipped, `forecast` returns
  `status: "shipped"` with the ship date and, when a target is declared, its outcome against that target, judged by
  calendar day: `ahead` (shipped before the target day), `on-time` (on it) or `behind` (after it), and the number of
  days. It returns no P50/P80 and no `scheduleHealth`.
- **§S2 — the chart ends at the ship date.** A shipped release's burndown line ends at its ship date. It draws no
  "today" marker and no forecast band. The target line stays.
- **§S3 — the header and detail say how it shipped.** Where an unshipped release reads its forecast (the roadmap's
  release band, the burndown's header and its detail text), a shipped one reads, for example,
  "shipped 12-06 · 1 day ahead of 12-07", or "shipped 12-06 · no target declared".
- **§S4 — unshipped releases are unchanged.**
- **§S5 — which day, which record, which target** (the user's rulings at gap analysis, 2026-12-13):
  - **O1.** "Calendar day" is the UTC day, the board's convention for every dated value: the UTC day of
    `deliveredAt` is compared with the UTC day of the target.
  - **O2.** When a label holds several delivered records, the ship date is the earliest `deliveredAt` among them.
  - **O3.** The release's target is read from the first record for the label that carries a `targetAt`, so a
    duplicate record without one does not hide it. This applies to the forecast and the burndown alike.
  - **O4, the wire shape** (ruled 2026-12-13). A shipped forecast carries:
    - `status: "shipped"`;
    - `deliveredAt`, the ship date in epoch seconds, the release record's own field and unit;
    - `outcome`, one of `ahead`, `on-time` or `behind`;
    - `outcomeDays`, whole UTC calendar days, never negative, `0` for `on-time`.

    With no target declared, `outcome` and `outcomeDays` are absent. `release` and `remainingPoints` stay.
  - **O5, as of the ship** (amended during FIX, cycle 1192, on the user's pick of VERIFY's N2). A shipped forecast's
    `remainingPoints` and `unpointed` are read as of `deliveredAt`: the CRs that were members of the release at that
    instant, by the declaration journal as the burndown reads it, and not merged by then. A CR planned into the
    release after it shipped changes neither.

## Acceptance criteria

- **AC1:** for a release with a recorded ship date, `GET …/analytics/forecast` answers `status: "shipped"` with the
  ship date, and no P50, P80 or `scheduleHealth`.
- **AC2:** the outcome is `ahead`, `on-time` or `behind` by calendar day against the declared target, with the number
  of days. With no target declared, it carries the ship date only.
- **AC3:** the burndown for a shipped release draws no point after the ship date, no "today" marker and no P50/P80
  band, read in a real browser.
- **AC4:** the burndown header, its detail text and the roadmap's release band name the ship date and the outcome.
- **AC5:** a release not yet shipped forecasts and draws exactly as today.
- **AC6:** the answer does not change with the day the page is read: the same shipped release reads the same on any
  later day.
- **AC7:** with two delivered records for one label, one carrying the target and one not, the forecast's ship date is
  the earlier `deliveredAt`, and its outcome is judged against the target the other record carries.

## Non-goals

- How a release records its ship date.
- The velocity card and other analytics.
- The forecast's method for unshipped releases.

## Estimated size

3 points.

## Close-out (2026-12-14)

Plan 314.

- **Gap analysis** (orchestrator, `test-reports/work/reports/cr301-gap-report.md`): the user confirmed O1–O3
  (`eb08b970`).
- **Mid-cycle amendments.** The spec named no wire shape, so O4 was added mid-cycle (`ef4fbba6`). O5 was added
  during FIX (`0e90e0c3`). The lesson went back into the gap-analysis rule: a spec names every contract before the
  cycles start.
- **Cycle 1189, RED/GREEN, the API:**
  - RED2 `86610b03`.
  - GREEN `d4e83a57`: the forecast answers `shipped`, and the target read skips a record without one.
  - Docs `1d603e3d`.
- **Cycle 1190, RED/GREEN, the UI:**
  - RED `58018469`, and an approved test-reading fix `07feec53`.
  - GREEN2 `80295a11`: the chart ends at the ship date; the card, caption and roadmap band say how it shipped.
  - CHANGELOG `8553c31f`.
- **Cycle 1191, VERIFY:** APPROVE, with two SHOULD FIX items and four notes.
- **Cycle 1192, FIX:** SF1, SF2, N3 and N2 were fixed (`0e90e0c3..89802579`). The remaining points are read as of the
  ship, through the burndown's shared journal replay.
- **The full pre-merge gate** passed 16,953/0 in 32m26s.

