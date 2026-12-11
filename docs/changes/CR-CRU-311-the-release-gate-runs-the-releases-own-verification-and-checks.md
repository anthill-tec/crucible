# CR-CRU-311 — the release gate runs the release's own verification and checks

**Status:** FILED 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11)
**Type:** feature
**Priority:** high
**Depends on:** CR-CRU-310
**Release:** 1.0.0
**Design reference:** DN-crucible-release-gate §3 (stages 7–8), §4.3

## Context

At 0.5.0 the release's full regression, its `pre-merge-gate --release`, the release driver's preflights and the
install-guide check were separate manual steps. The user ruled on 2026-12-11 that the release verification runs
inside the release gate.

## Scope

- **§S1 — stage 7, verification.** After stages 1–6 pass, the gate runs the full `regression --release X.Y.Z` and the
  full `pre-merge-gate --release X.Y.Z` through the client, never scoped. Both are filed under the release.
- **§S2 — stage 8, release checks.** The gate checks, before it passes:
  - the CHANGELOG holds a dated `[X.Y.Z]` section;
  - every version source states X.Y.Z;
  - the tag prefix is the project's;
  - the install guide's marked regions name the commands the code accepts.

  These are the same checks `scripts/release.sh finish` makes, from one place.
- **§S3 — stops.** A failed verification or check stops the gate, naming the stage and the failure. No fix is made in
  these stages.

## Acceptance criteria

- **AC1:** a passing gate files one full regression and one full pre-merge gate under the release. The board's
  release reads show both.
- **AC2:** a release with an undated CHANGELOG section, a version source left behind, or an install-guide command the
  code refuses stops the gate at stage 8, naming which.
- **AC3:** a failing suite stops the gate at stage 7, and stage 8 does not run.

## Open for the gap analysis

- The overlap between no-mistakes' `test` stage and stage 7 (DN §4.3).

## Non-goals

- Stages 1–6 (CR-CRU-310), and the board's gate view (CR-CRU-312).

## Estimated size

5 points.
