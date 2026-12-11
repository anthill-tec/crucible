# CR-CRU-312 — the board records a release gate and shows its stages

**Status:** FILED 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11)
**Type:** feature
**Priority:** normal
**Depends on:** CR-CRU-310, CR-CRU-305
**Release:** 1.0.0
**Design reference:** DN-crucible-release-gate §3 ("The record"); the Workflow tab's History (`HistoryReleaseWorkflow`)

## Context

The board shows a no-mistakes gate's steps through `gate-run`'s gate events. A release gate is more than that: its
base, its eight stages, the fix commits it made and the finding that stopped it. Together with CR-CRU-305's start
record, the board should show a release as in progress from the branch cut to the ship.

## Scope

- **§S1 — the record.** The board stores one release-gate record per gate run, under its release. It holds:
  - the base it measured against;
  - each stage's outcome and duration;
  - the fix commits;
  - the findings that stopped it;
  - its final outcome.

  It is validated like the other milestone records.
- **§S2 — the view.** The release's workflow in the History, and the roadmap's release, show the release gate: its
  stages in order, each with its outcome, then the base, the fixes, and what stopped it. A resumed gate shows as one
  gate with its runs.
- **§S3 — the client.** `release-gate` (CR-CRU-310, 311) files the record as it goes, so a stopped gate is visible
  while it waits for the user.

## Acceptance criteria

- **AC1:** a release gate's record, filed by a real `release-gate`, reads back with every field of §S1.
- **AC2:** the History shows a stopped gate's stages up to the stop, and the stop's finding.
- **AC3:** a malformed record is refused, and nothing is stored.

## Non-goals

- The gate's stages themselves (CR-CRU-310, 311).

## Estimated size

5 points.
