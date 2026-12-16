# CR-CRU-313 — the release driver runs the release gate

**Status:** COMPLETED 2026-12-16 · filed 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11) · updated at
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

## Close-out (2026-12-16)

Plan 327.

- **Gap analysis:** RELEASING.md named no gate, nothing read the gate's record back, and the record held no commit.
  The user ruled Q1–Q4 (a `--status` read, the record's `head`, fail closed, no hotfix guard) and re-scored to 5.
- **Cycle 1233, RED/GREEN (bun + python):** RED `c22791a8`, `8307407d`; GREEN `6eb94e4d` (board `head`,
  `release.sh gate`, the `finish` guard) and `cd555265` (snapshots carry `head`, `--status`). One missed test setup
  got the passing-gate stub, `c0f30d14`.
- **Cycle 1234, RED/GREEN (docs):** RED `9d68dc88`; the doc-wording tests were removed (doc text is reviewed, not
  tested), `594b9bad`; docs `e7c8f5f0`. A power outage interrupted GREEN once.
- **Cycle 1235, VERIFY:** APPROVE, with one SHOULD FIX and two notes, all picked by the user.
- **Cycle 1236, FIX:** `dcb4ba7e` (no doc-wording pins), `85ab4886` (a record with no `head` refuses with a plain
  reason), `39e39b19` (one end-to-end `finish` test against a live board).
