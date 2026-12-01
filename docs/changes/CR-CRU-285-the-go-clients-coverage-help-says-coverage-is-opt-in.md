# CR-CRU-285 — the go client's coverage help says coverage is opt-in, like every other client's

**Status:** PENDING · filed from CR-CRU-247's gap analysis by the user, 2026-12-01
**Type:** fix
**Priority:** medium. A user reading `go-crucible.py regression --help` is not told that coverage is opt-in, and that a run without the switch files none.
**Depends on:** —
**Labels:** clients, go, help
**Design reference:** CR-CRU-247 gap analysis (`test-reports/work/cr247-gap-report.md`), §1 "the go gap"

## Context

Every client's `regression --coverage` help opens with ONE shared sentence and then names its own coverage tool.
`clients/_crucible_axi.py:1419-1421` holds it:

> "Measure coverage and file it with the run. Without it the whole suite runs coverage-free, and no coverage is
> measured or filed."

`_crucible_axi.py` composes the per-stack variants from it (`REGRESSION_COVERAGE_LCOV_HELP` and the python, maven and
rust forms at `:1423-1435`), each `REGRESSION_COVERAGE_HELP + " With it, …"`.

**The go client does not.** `clients/go-crucible.py:1698-1705` writes its own help from scratch: it describes the
coverprofile, the merge and the send, but never states that coverage is OPT-IN or what a run without the switch does.
So the one fact the shared sentence exists to guarantee is the one fact go's user is not told.

It was found by CR-CRU-247's gap analysis: that CR wants `go` added to the suite's closed five-client lists, and
`tests/client/integration/test_every_clients_help_says_regression_coverage_is_opt_in.py:311` asserts the shared
sentence. Adding go to that list fails until this is fixed — a real client gap, uncovered by a test-hygiene CR.
CR-CRU-247 rules a client change out of its own scope, so this is its own CR (the user's R7 ruling, 2026-12-01).

## Scope

- `clients/go-crucible.py`'s `--coverage` help is composed from the shared `REGRESSION_COVERAGE_HELP`, then names
  go's own tool in a sentence of its own, exactly as the other clients do.
- The existing go wording (the coverprofile, the merge, the `go-coverprofile` send, and what a profile that was not
  written leaves) is KEPT as that own-tool sentence; this CR adds the shared sentence, it does not rewrite what is
  there.
- **Open, for gap analysis:** whether a `REGRESSION_COVERAGE_GO_HELP` belongs in `_crucible_axi.py` beside the other
  four composed forms, or whether go composes it locally. The four existing forms live in the shared module, which
  suggests the former.
- **Also for gap analysis:** whether any OTHER client (eda, arduino, bun) has the same gap. The shared symbol is
  referenced only in `_crucible_axi.py` and one test, so the composed forms may not be used by every client that
  should use them.

## Acceptance criteria

To be written at gap analysis. At minimum: go's `regression --help` contains the shared sentence verbatim; go's own
coverprofile wording survives; and the opt-in help test passes with `go` in its client list.

## Estimated size

1 point, to be confirmed at gap analysis.

## Non-goals

- Changing what go's `--coverage` DOES; this is its help text.
- CR-CRU-247's list widening, which is the CR that uncovered this.
