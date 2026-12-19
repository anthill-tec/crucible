# CR-CRU-330 — a release gate waits out a long step, and a started release shows its start

**Status:** FILED 2026-12-19 · a release-fix, found by the 1.0.1 release gate (the user's ruling: roll back the
release start and fix it in wave 12 first)
**Type:** patch
**Depends on:** none
**Release:** 1.0.1, wave 12
**Points:** 3
**Design reference:** CR-CRU-310 to 313 (`release-gate`); CR-CRU-312 (the board records a release gate and shows its
stages); CR-CRU-305 (a release shows started once its branch is cut)

## Context

The 1.0.1 release gate (2026-12-19) recorded **"release gate stopped"** with no stages, eight minutes in, while its
no-mistakes run was still running in the review step.

- `release-gate` asks no-mistakes to wait 30 minutes (`RELEASE_GATE_WAIT`). No-mistakes ends each wait after 8 minutes
  and answers `wait of 8m0s elapsed while driving the run`.
- `release-gate` treats that answer as a refusal (`_answer_error`) and stops. It files a `stopped` record with no
  stages, and answers `ok: false`, although nothing was found and the run went on.
- The 1.0.0 gate passed only because each of its steps finished within 8 minutes.

On the board, the release's History row then read "release gate stopped", and its start date was gone. The row shows
"release workflow · started MM-DD" only while nothing is filed under the release (CR-CRU-305). Once the gate files a
record, the row reads "release workflow" with no date, although the record still holds `startedAt`.

## Scope

- **The gate waits out a long step.** When no-mistakes answers that its wait elapsed while the run is still active
  (running, or parked at a gate), `release-gate` waits again. It never records `stopped`, and never answers that the
  run stopped, while the run is active.
- **Its own limit.** The total time the gate waits is configuration, like the board's other limits. When that limit is
  reached with the run still active:
  - the gate answers `ok: false` with outcome `running`;
  - it files a record holding the stages reached so far;
  - its help is to run `release-gate` again, which reattaches the run (as today).
- **The record lists the stages reached** whenever the run is known, a refusal included.
- **A started release keeps its start date** in its History row once a gate or verification run is filed:
  "release workflow · started MM-DD", in every state but shipped.

## Acceptance criteria

- **AC1:** a no-mistakes step that outlasts no-mistakes' own wait does not stop the gate. The gate goes on, and passes
  when the run passes.
- **AC2:** when the gate's own limit is reached with the run active, it answers `ok: false` with outcome `running`. Its
  record lists the stages reached, never `stopped`, and a second `release-gate` reattaches the same run.
- **AC3:** a run that really fails, or stops at a finding, is recorded as today.
- **AC4:** a started release's History row shows its start date with and without filed gate runs, until it ships.
- **AC5:** the RUNBOOK and the verb's help say the gate waits out long steps, and name its limit.

## Non-goals

- Showing a release in progress in the Now pane (a design change, for 1.1.0).
- Any change to no-mistakes.
