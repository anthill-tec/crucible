# CR-CRU-337 — velocity and burndown read the real clocks, and the project's week comes first

**Status:** COMPLETED 2026-12-22 · filed 2026-12-22 · from the user's report on the dev board's Velocity card (2026-12-22)
**Type:** feature
**Depends on:** none
**Release:** 1.1.0, wave 13, next after CR-CRU-332 (the user, 2026-12-22)
**Points:** 13 (the user, 2026-12-22)
**Gap analysis:** 2026-12-22 (`test-reports/work/reports/cr337-gap-report.md`). Pre-review: none — the user's ruling
2026-12-16
**Design reference:** `docs/research/DN-crucible-analytics.md`, "What changed on 2026-12-22" and §5 to §11; storyboard F40 to
F43 (approved 2026-12-22)

## Context

On the second day of a working week the Velocity card read `0 pts / day`. The board followed its rules, and the rules were
wrong. The DN lists what was measured:

- a release's clock starts at its first filing and never stops;
- its committed total is the first CR filed;
- days are UTC, and weeks count from the release's first day;
- the card shows nothing of the project's other work, or of work in progress.

The scoring does not change: a CR earns its points when it merges, and only then.

## Scope

- **A time zone setting** (the user, 2026-12-22): `time_zone` in the `[server]` table of the board's `crucible.toml`, an IANA
  name such as `Asia/Kolkata`, for every project on that board. Unset, the board reads UTC, as it does today.
  - Every date and time the board prints is in that zone. A calendar date, such as a release's target, never shifts.
  - Times are stored, answered by the API and computed in UTC. The zone decides only where a day or a week begins, and what
    is printed. Below, *local* means this zone.
- **One release clock** (DN §5), read by velocity and burndown alike: from the release's first activated cycle to its ship,
  else now, in local calendar days. A CR moved in from another release counts its cycles from when it joined. A release whose
  first merge comes before any activated cycle, as backfilled plans can, starts at that merge.
  - A merged CR belongs to the release that held it at the merge, in its pace, its points and its total. Moving it later
    changes neither release. A shipped release reads its CRs' points as they stood at its ship.
  - A release not started has no pace and no needed pace, on every surface.
- **The velocity answer** adds the project's week, last week's days, the last six weeks' totals, the points in progress and the
  pace needed. The project's week is answered with or without a release in focus.
- **The burndown answer** starts from the points of the release's live CRs at its start. A declaration made before the start
  draws no step, and nothing after the ship moves it.
- **The forecast** samples the project's last 14 local days (DN §7). It works through the points left in the unshipped
  releases ahead of this one first, then this release's own (the user, 2026-12-22), and says so. Its schedule health and a shipped release's outcome
  compare calendar dates, the target date included (DN §8).
- **The Velocity card** as F40 and F41 draw it, on every tab and at phone width.
- **The burndown and the Roadmap's release band** as F42 draws them, the small chart's line with the pace and the pace needed
  included, at phone width as F43 draws them: on a phone the release and its points left are one line, and the pace and the
  pace needed the line beneath. The target is drawn at the end of its day in the board's zone.
- **The same rules elsewhere:** the release history judges a ship and a target by calendar dates, as the forecast does, and
  a release is behind only once its target day is over. A page left open across midnight moves to the new day by itself.

## Acceptance criteria

- **AC1:** the card's main number is the project's points merged since Monday, local time, across releases. A merge at 02:00
  local on Monday counts in the new week. A new release with nothing merged does not make it 0, and it
  shows with no release in focus.
- **AC2:** the days view draws Monday to Sunday with last week's days behind; the weeks view draws the last six weeks.
- **AC3:** the points in progress show with their cycles done of planned, and are in no total. They move to the week's points
  when the CR merges.
- **AC4:** a release's pace runs from its first activated cycle to its ship. Filing a CR early does not lower it, and a shipped
  release reads the same on any later day.
- **AC5:** the pace needed is the points left over the days left, today and the target day both counted, and is absent where
  DN §5 says so.
- **AC6:** the burndown's ideal line starts from everything planned when the first cycle began. Only later declarations show
  as scope steps.
- **AC7:** the forecast samples the project's last 14 days, and dates a later release after the work queued ahead of it. A release with no merge of its own is dated, and a project with no
  pointed merge in those days answers `insufficient_history`.
- **AC8:** on this board's own records, read through the real server with `time_zone` set to `Asia/Kolkata`: 1.0.0 reads 88
  points in 7 days, 57 committed; 1.1.0 starts at 60 committed on 2026-12-21; the weeks from 2026-11-16 read 67, 111, 121,
  10, 86.
- **AC9:** with `time_zone` set, every date and time on the board's
  pages prints in that zone, the burndown's axis included, whatever the browser's own zone; the API's answers and the stored
  times do not change. Unset, the pages read as today. A name that is no time zone is reported as the board's other bad
  settings are.
- **AC10:** the RUNBOOK and the help, where they describe these numbers, say what they now mean, and the RUNBOOK describes
  `time_zone`.

## Non-goals

- Changing how CRs are scored, or giving points to part-finished CRs.
- A setting for the week's first day or the 14 days, or a time zone per project.
- The coverage trend's days, whose stored rollups are keyed by UTC day, and the dates the clients print.
- The indices (CR-CRU-328).
- Chores: the board has none yet, and CR-CRU-334 keeps them out of these numbers.

## Notes

- AC8 reads a fixture copied from this board's records, never the board's own database.
