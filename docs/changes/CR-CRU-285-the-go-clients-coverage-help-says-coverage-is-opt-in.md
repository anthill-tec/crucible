# CR-CRU-285 — the go client's coverage help says coverage is opt-in, like every other client's

**Status:** COMPLETED (shipped 2026-12-03 on develop) · filed from CR-CRU-247's gap analysis by the user, 2026-12-01 · revised after gap analysis and
the user's rulings, 2026-12-03
**Type:** fix
**Priority:** medium. A user reading `go-crucible.py regression --help` is not told that coverage is opt-in, and that a
run without the switch files none.
**Depends on:** CR-CRU-247 (shipped; it left go out of the opt-in help test pending this CR)
**Labels:** clients, go, help
**Design reference:** CR-CRU-247 gap analysis (`test-reports/work/cr247-gap-report.md`), §1 "the go gap"; this CR's gap
analysis (`test-reports/work/reports/cr285-gap-report.md`)

## Context

Every client's `regression --coverage` help opens with ONE shared sentence, `REGRESSION_COVERAGE_HELP`
(`clients/_crucible_axi.py:1419-1421`):

> "Measure coverage and file it with the run. Without it the whole suite runs coverage-free, and no coverage is
> measured or filed."

Four composed forms follow it with each stack's own tool (`:1422-1435`, `REGRESSION_COVERAGE_HELP + " With it, …"`),
and five clients declare their switch through ONE shared path, `add_regression_coverage_arg(p, tool)` (`:8333`), which
dispatches on `_REGRESSION_COVERAGE_DECLARERS` (`:8325`: `lcov`, `coverage.py`, `JaCoCo`, `llvm-cov`): bun, python,
mvn, rust and arduino.

**The go client does not.** `clients/go-crucible.py:1698-1705` declares its own `--coverage` with help written from
scratch: the coverprofile, the merge, the `go-coverprofile` send, and what an unwritten profile leaves. It never says
coverage is opt-in, which is the one fact the shared sentence exists to state. go's BEHAVIOUR is already opt-in
(`go-crucible.py:999`, proven by `test_a_go_coverage_run_sends_each_modules_profile.py`); only its help is missing it.

CR-CRU-247 left go out of `test_every_clients_help_says_regression_coverage_is_opt_in.py` with a `# not go` exemption
pending this CR. eda's `regression` has no `--coverage` switch, so it has nothing to state and keeps its exemption.

## Scope

### §S1 — go declares its switch through the shared path (user ruling R1, 2026-12-03)

- The shared module gains go's composed form beside the other four: `REGRESSION_COVERAGE_HELP + " With it, …"`,
  followed by go's existing wording, KEPT: each invocation's coverprofile (`go test -coverprofile`) written in the run's
  reports dir, merged into one (a block covered when any covered it) and sent with the run's close as
  `go-coverprofile`; a profile that was not written leaves the run with no coverage.
- `_REGRESSION_COVERAGE_DECLARERS` gains a `coverprofile` entry for it, and `add_regression_coverage_arg`'s docstring
  names it among the tools.
- `go-crucible.py`'s `regression` declares `--coverage` with `add_regression_coverage_arg(p, "coverprofile")`; its own
  `_add_regression_coverage_arg` is removed. Nothing else about go's `regression` changes.

### §S2 — the tests list go (user ruling R2, 2026-12-03)

- `test_every_clients_help_says_regression_coverage_is_opt_in.py`: the `# not go` exemption is removed, go joins its
  client list, and go gets the per-client checks the five clients have: its root `regression` line says coverage is
  opt-in, and its `regression --coverage` help carries the shared sentence. eda's exemption stays.
- `test_regression_coverage_is_one_shared_opt_in_switch.py`: go joins `HELP_CLIENTS` with its tool, `coverprofile`.
  mvn and rust are not added there; the opt-in test already checks their shared sentence.

### §S3 — docs

- A CHANGELOG `[Unreleased]` fix line. README, RUNBOOK and the PRD describe go's coverage behaviour, not its help, and
  are unchanged.

## Acceptance criteria

- [ ] **AC1 — the shared sentence, verbatim.** go's `regression --help` text for `--coverage` contains
  `REGRESSION_COVERAGE_HELP` verbatim.
- [ ] **AC2 — go's own wording survives.** The same text then names the coverprofile, the merge, `go-coverprofile`, and
  that an unwritten profile leaves the run with no coverage.
- [ ] **AC3 — one declaration path.** go's `regression --coverage` is declared through `add_regression_coverage_arg`
  with tool `coverprofile`; an unknown tool is still refused, naming the five known tools.
- [ ] **AC4 — the tests list go.** The opt-in help test checks go like the other five, with no `# not go` exemption
  (eda's stays); the shared-switch test's `HELP_CLIENTS` includes go, whose coverage-free clause is identical to the
  others' and whose help names `coverprofile`.
- [ ] **AC5 — behaviour unchanged.** go's `regression` without `--coverage` still files no coverage, and with it still
  sends the merged profile; the existing go coverage tests pass unchanged.
- [ ] **AC6 — docs.** A CHANGELOG `[Unreleased]` fix line.

## Estimated size

1 point, confirmed at gap analysis.

## Non-goals

- Changing what go's `--coverage` DOES; this is its help text.
- `--coverage` on verbs other than `regression` (go `test`, bun's declared-entry verb, mvn's auto-ingest): each keeps
  its own wording. The shared sentence speaks of "the whole suite", which does not describe them (user ruling R3).
- Adding mvn and rust to the shared-switch test's `HELP_CLIENTS`.
- The shared module's size against CR-CRU-261's 9,120-line ceiling. It is already over, nothing enforces it, and it is
  recorded as debt.
- CR-CRU-247's list widening, which is the CR that uncovered this.

## After the gate (2026-12-03, user ruling)

The first pre-merge gate (cycle 1129) failed 1 of 16,555 tests, none of them this CR's.
`tests/integration/roadmap-wave-room.test.ts` (added by CR-CRU-284) asserts straight after its `mount()`, which waits
a fixed eight ticks (`tests/helpers/ui-mount.ts`) and never waits for the stubbed board's reads. Under the gate's load
the roadmap had not answered yet, so no wave box was drawn. The test passed alone three times in three runs. The user
ruled the race fixed here, before the merge, in a FIX cycle (1130):

- [ ] **AC7 — the wave-room suite waits for what it asserts.** Its `mount()` returns only once the board's reads have
  answered and the wave box is drawn, and a wait that does not end fails by name instead of letting a later assertion
  read an empty page. No assertion is weakened. Other suites with the same fixed-tick wait are listed, not changed.

## Close-out (2026-12-03)

Plan 298. The gap analysis (`test-reports/work/reports/cr285-gap-report.md`) found go the only client declaring its
own `--coverage` help, and eda with no switch; the user ruled the shared declarer (R1), go in both tests (R2) and the
other verbs' flags a non-goal (R3).

- **Cycle 1127 (red-green):** RED `788a11b4`. GREEN stopped on one RED test, which expected four help texts from the
  five tools; the orchestrator approved correcting it to five (`d2d91095`). The code is `ede885c9` (a `coverprofile`
  declarer in the shared module, called by go's `regression`), and the CHANGELOG is `82b8c17d`.
- **Cycle 1128, VERIFY:** APPROVE, AC1–AC6 met, client unit 4,225/0 and integration 6,957/0, 3 NITs.
- **Cycle 1129, FIX (user-chosen NITs):** `517ce381`. The opt-in test's docstrings are corrected and its `CLIENTS` list
  drives the root-line and shared-sentence checks, so a client added to it is checked by construction.
- **First gate (cycle 1129):** 16,554 passed and 1 failed, in 28m21s. The failure was CR-CRU-284's wave-room suite
  racing the board's reads under load (see "After the gate").
- **Cycle 1130, FIX (AC7):** spec `5bac90d5`; `fe081fd0`, in which the suite's `mount()` waits on `settleReads()` and a
  named `waitUntil` for the measured wave box. Twelve other UI suites with the same exposure are filed as their own CR.
- **Pre-merge gate (cycle 1130):** 16,555 passed and 0 failed, in 27m46s (bun 5,373, python unit 4,225, python
  integration 6,957). Its lint post failed to reach the board once; run alone, lint was clean (ruff, exit 0) and its
  post was filed.
