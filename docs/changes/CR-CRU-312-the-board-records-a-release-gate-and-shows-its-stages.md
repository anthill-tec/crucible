# CR-CRU-312 — the board records a release gate and shows its stages

**Status:** COMPLETED 2026-12-16 · filed 2026-12-11 · from `docs/research/DN-crucible-release-gate.md` (approved 2026-12-11) · amended
at the gap analysis on the user's rulings (2026-12-16)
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

### §S4 — contracts locked at the gap analysis

The user ruled on 2026-12-16 (`test-reports/work/reports/cr312-gap-report.md`, Q1–Q4, all A).

- **The carrier.** A new **reserved** milestone type, `release-gate`.
  - It is added to `RESERVED_MILESTONE_TYPES`, with its derivation: the History's and the roadmap's release gate.
  - It is posted to `POST /api/v2/milestones` with `label` X.Y.Z and a `releaseGate` object.
  - It is validated whole: any ill-formed field is refused with 400, with a help naming the shape, and nothing is
    stored.
  - A `label` the board holds no release for (neither proposed nor shipped) is refused with 404, and nothing is
    stored.
- **The `releaseGate` object:**
  - **`gateRun`:** a non-empty string. The client mints one per `release-gate` invocation and carries it on every
    snapshot of that invocation.
  - **`base`:** a non-empty string. **`baseTag`** and **`noMistakesRun`** are strings, or absent.
  - **`outcome`:** one of `running`, `passed` or `stopped`.
  - **`stages`:** the stages reached, in order. Each entry is `{stage, status, durationMs?, detail?}`.
    - `stage` is one of `intent`, `rebase`, `review`, `test`, `document`, `lint`, `release-checks` and
      `verification`, in that order, with no repeat.
    - `status` is one of `passed`, `failed`, `skipped` or `running`.
    - `durationMs` is a non-negative integer.
    - Push, PR and CI are never listed, and a stage not reached is not listed.
  - **`fixes`:** a list of `{sha, subject}`, both non-empty strings.
  - **`stopped`:** a list of `{id, step, severity, file, description}`, all strings; `file` may be empty.
- **The client files as it goes.** `release-gate` posts a full snapshot:
  - after each no-mistakes answer (a parked gate, or the run's end);
  - after stage 7;
  - as stage 8 starts;
  - at the end.

  It keeps no-mistakes' per-step `duration_ms`, and times stages 7 and 8 itself. `outcome` is `running` until the
  last snapshot.
- **A refused or failed filing never changes the gate's outcome.** It is a warning in the envelope, and the gate goes
  on.
- **The read.** A release's History workflow gains `releaseGate`: its gate runs, newest first, each one's newest
  snapshot.
  - The view shows the newest run in full: its stages in order with status and duration, then the base, the fixes and
    the stopping findings.
  - The earlier runs follow as one line each: the outcome, the stage that stopped it, and when.
  - The fixes and the stopping findings are capped at 5 each, with "and N more".
  - A release with a release-gate record is "filed", and never reads "no gate recorded".
- **The roadmap.** The roadmap's release shows a one-line chip of the newest run:
  - `gate: passed`;
  - `gate: stopped at <stage>`;
  - `gate: <stage> running`.

  The full stages are the History's.

## Acceptance criteria

- **AC1:** a release gate's record, filed by a real `release-gate`, reads back with every field of §S1.
- **AC2:** the History shows a stopped gate's stages up to the stop, and the stop's finding.
- **AC3:** a malformed record is refused, and nothing is stored.
- **AC4:** a gate in progress at stage 8 shows as `running` in the History and on the roadmap chip.
- **AC5:** a release-gate filing the board refuses, or cannot be reached for, leaves the gate's outcome unchanged and
  names the failure in the envelope's warnings.

## Non-goals

- The gate's stages themselves (CR-CRU-310, 311).

## Estimated size

8 points (re-scored from 5 at the gap analysis, with the roadmap chip kept).

## Close-out (2026-12-16)

Plan 326.

- **Gap analysis** (`test-reports/work/reports/cr312-gap-report.md`): the carrier, the durations, the stage list,
  what a gate run is, when it files, a failed filing, reach and the bounded surface. The user ruled Q1–Q4, all
  option A, and re-scored to 8. The contracts were locked as §S4 (`7bb32163`).
- **Cycle 1228, RED/GREEN (bun, the board):**
  - RED `1c04e76d`: 38 tests.
  - GREEN `bf6f7908`: `src/release-gate.ts` validates the record whole; `release-gate` is reserved; the 404; the
    History's `releaseGate`.
  - Two every-type milestone sweeps were made false by the new reserved type. Mainline ruled them filed under a
    proposed release with a well-formed record, `dc4bb14a`.
- **Cycle 1229, RED/GREEN (python, the client):**
  - RED `50ec0c06`: 13 tests on every client.
  - GREEN escalated one RED assertion (a stored filing answered 200; the board answers 201). Mainline ruled the
    one-line fix, `8958464d`.
  - GREEN `9f05de51`: the four filing moments under one `gateRun`, durations kept, a failed filing a
    `release-gate-not-filed` warning only. RUNBOOK paragraph.
- **Cycle 1230, RED/GREEN (bun, the UI):**
  - RED `a499f860`: 33 tests. Mainline ruled the stage that stopped a run: the first `failed` stage, else the
    first stopping finding's `step`.
  - GREEN `871cdb28`: the History's release gate and the roadmap chip.
- **Cycle 1231, VERIFY:** CHANGES-NEEDED.
  - F1: the History cut `base`, a branch name, to 7 characters.
  - F2: no test read the History back from a real filing.
  - N1: a finding without `severity` or `description` lost its snapshot.
  - N2: an in-progress release shows in the History only once a CR under it is merged (existing behaviour, kept).
  - N3: the chip's read was unbounded.
- **Cycle 1232, FIX:** the user approved F1, F2, N1 and N3.
  - bun `4e752be0` (F1) and `e6f04985` (N3: a `label` filter on `GET …/milestones`).
  - python `9fd35437` (F2: the wiring test,
    `test_a_real_release_gate_reads_back_through_the_history_end_to_end`) and `c3906648` (N1).
- **Left for later:** the review between runs: `roadmap-release-verified-runs-chip` makes a real request to
  `localhost:80` through the chart library.
