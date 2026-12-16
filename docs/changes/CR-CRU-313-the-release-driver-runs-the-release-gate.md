# CR-CRU-313 — the release driver runs the release gate

**Status:** FILED 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11) · updated at
the gap analysis on the user's rulings (2026-12-16, `test-reports/work/reports/cr313-gap-report.md`)
**Type:** patch
**Priority:** normal
**Depends on:** CR-CRU-310, CR-CRU-311, CR-CRU-312
**Release:** 1.0.0
**Design reference:** DN-crucible-release-gate §2 ("Where it lives"); `scripts/release.sh`; RELEASING.md; RUNBOOK

## Context

The user ruled on 2026-12-11 that Crucible's `scripts/release.sh` calls the `release-gate` verb for Crucible itself.
Since then 310–312 shipped: the RUNBOOK already describes `release-gate`, but RELEASING.md names no gate at all, and
nothing reads the gate's record back.

## Scope

- **§S1 — the driver.** `scripts/release.sh` gains a `gate` subcommand that runs `release-gate --release X.Y.Z` on
  the release branch (through the bun client, so stage 8 runs Crucible's whole gate). `finish` refuses a release
  whose last release gate did not pass, naming the gate to run.
- **§S2 — the docs.** RELEASING.md gains the gate step and `finish`'s guard; the RUNBOOK names `release.sh gate`. The
  CHANGELOG `[Unreleased]` section records it.
- **§S3 — the gap analysis's rulings (user, 2026-12-16).**
  - `finish` reads the gate's result through a new read-only `release-gate --release X.Y.Z --status`, on every client.
  - The gate's record carries the commit it ran on (`head`); `finish` needs the newest run passed on its own `HEAD`.
  - A board `finish` cannot read refuses the finish (fail closed).
  - `finish` on a hotfix branch has no gate guard (`release-gate` runs only on release branches).

## Acceptance criteria

- **AC1:** `scripts/release.sh gate X.Y.Z` on a scratch release branch runs `release-gate` and answers its result.
- **AC2:** `finish` with no passed release gate for X.Y.Z on its `HEAD` is refused before it merges anything.
- **AC3:** RELEASING.md and the RUNBOOK describe the gate as it behaves: every command they name runs as written.

## Non-goals

- Model B's release-gate skill (Model B builds it once CR-CRU-310 ships).

## Estimated size

5 points (from 3: the `--status` read, the record's `head`, and the existing `finish` tests the new guard reaches).
