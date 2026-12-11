# CR-CRU-313 — the release driver runs the release gate

**Status:** FILED 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11)
**Type:** patch
**Priority:** normal
**Depends on:** CR-CRU-310, CR-CRU-311, CR-CRU-312
**Release:** 1.0.0
**Design reference:** DN-crucible-release-gate §2 ("Where it lives"); `scripts/release.sh`; RELEASING.md; RUNBOOK

## Context

The user ruled on 2026-12-11 that Crucible's `scripts/release.sh` calls the `release-gate` verb for Crucible itself.
RELEASING.md, the RUNBOOK and the clients' help still describe the 0.5.0 sequence: separate `--release` runs, then
`gate-run`.

## Scope

- **§S1 — the driver.** `scripts/release.sh` gains a `gate` subcommand that runs `release-gate --release X.Y.Z` on
  the release branch. `finish` refuses a release whose last release gate did not pass, naming the gate to run.
- **§S2 — the docs.**
  - RELEASING.md and the RUNBOOK describe the release gate as the release's verification and doc review. They name
    its stages, its base, what it fixes and what stops it, replacing the separate `--release` runs and `gate-run`.
  - The CHANGELOG `[Unreleased]` section records the release gate for users.

## Acceptance criteria

- **AC1:** `scripts/release.sh gate X.Y.Z` on a scratch release branch runs `release-gate` and answers its result.
- **AC2:** `finish` with no passed release gate for X.Y.Z is refused before it merges anything.
- **AC3:** RELEASING.md and the RUNBOOK describe the gate as it behaves: every command they name runs as written.

## Non-goals

- Model B's release-gate skill (Model B builds it once CR-CRU-310 ships).

## Estimated size

3 points.
