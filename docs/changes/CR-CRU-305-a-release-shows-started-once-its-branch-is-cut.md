# CR-CRU-305 — a release shows started once its branch is cut

**Status:** FILED 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
**Type:** feature
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** the Workflow tab's History (`public/app.js`, `HistoryReleaseWorkflow`); `release-propose`;
`scripts/release.sh`

## Context

The board shows a release's workflow as started only once something is filed under it:

- a gate run;
- a verification run (`--release`);
- its packages;
- or its ship record.

Until then it reads "release workflow · not started — it runs after the last wave". At the 0.5.0 release on
2026-12-06, the release branch was cut and the version and CHANGELOG were committed, but the board still said "not
started" until the first `--release` run. Nothing in Crucible records that a release has begun: `git flow release
start` posts nothing, and no client verb records it.

## Scope

- **§S1 — the start record.** When a release's branch is cut, the board records that the release has started. It
  holds the label and the branch's commit, filed by the orchestrator through a client verb.
- **§S2 — what the board shows.** A started release with nothing filed yet reads as started, with the time it
  started, on the Workflow tab's History and on the roadmap. It never reads "not started".
- **§S3 — the release driver.** `scripts/release.sh` (or the step that cuts the branch) records the start, so a
  release cut by the driver needs no separate call.
- **§S4 — guards.** A start is refused for a release the board does not hold as proposed, or one already shipped. A
  second start of the same release answers the existing one and does not double it.

## Acceptance criteria

- **AC1:** after the start is recorded, a release with no runs reads as started, in the History and on the roadmap,
  and the History names when it started.
- **AC2:** a release that was never started reads as today.
- **AC3:** starting an unproposed or shipped release is refused, and nothing is stored.
- **AC4:** starting the same release twice stores one start.

## Open for the gap analysis

- The surface: a new verb (e.g. `release-start --label X`) or a new milestone type.
- Whether `release.sh` gains a `start` subcommand or the orchestrator calls the verb after `git flow release start`.

## Non-goals

- Any change to how a release is proposed, finished or recorded as shipped.

## Estimated size

3 points.
