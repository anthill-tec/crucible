# CR-CRU-334 — A chore closes with its deliverables flag and stays out of the scored reads

**Status:** FILED 2026-12-20
**Type:** minor
**Depends on:** CR-CRU-333
**Release:** 1.2.0, wave 14
**Points:** 5
**Design reference:** DN-crucible-chores (APPROVED 2026-12-20) §3 rulings 4, 5, 14, §5 step 4, §7, §8, §10.

## Context

A chore has no points and is never scored, yet every read that counts work today counts plans: the analytics, plan
changes, a release's derived CRs and History's counts. An unpointed chore would turn a forecast `unpointed`, a skipped
task would count as a plan change, and a chore would set off `crs-differ`. A chore may also touch a shipped file; the
board flags that and never refuses it.

## Scope

- **Closing:** `chore-close --chore …` once every task is done or skipped. No gate is checked.
  - The client matches the paths of the commits the tasks named against `[chore] deliverables` in `crucible.toml`
    (git-style globs, matched as the gate's scope map matches) and files `chore-closed` with the paths touched.
  - The board records a chore that touched one as flagged "touched a deliverable — check it is prose only". It never
    refuses. With no `deliverables` declared, nothing is flagged.
  - The entry is COMPLETED.
- **The release a chore belongs to:** planned, the release it was filed into; unplanned, the release its branch
  gives (`release/X` or `hotfix/X` → X; `develop` → the next unshipped release).
- **Left out of the scored reads:** velocity, burndown, forecast (an unpointed chore never makes it `unpointed`),
  plan changes, a release's derived CRs, `crsChecked` and `crs-differ`, and History's CR and pending counts.

## Acceptance criteria

- **AC1:** `chore-close` closes a chore whose tasks are all done or skipped, and refuses one with a task still open.
- **AC2:** a chore whose named commits touched a declared deliverable is flagged with the paths; one that did not, or
  a project with none declared, is not; neither is refused.
- **AC3:** an unplanned chore belongs to the release its branch gives.
- **AC4:** a release with chores reads the same velocity, burndown, forecast, plan changes, derived CRs and CR count
  as without them.
- **AC5:** the RUNBOOK documents `chore-close`, the `[chore] deliverables` declaration and the flag.

## Non-goals

- Refusing a chore that touched a deliverable.
- Showing the flag on the board (CR-CRU-335).
