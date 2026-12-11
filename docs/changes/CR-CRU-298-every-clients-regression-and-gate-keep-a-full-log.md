# CR-CRU-298 — every client's regression and gate keep a full log

**Status:** FILED 2026-12-09 · on the user's ruling (2026-12-09) answering Model B's finding in Sandesh #1843 ·
revised after gap analysis, 2026-12-11 (ruling R1 (a); `test-reports/work/reports/cr298-gap-report.md`)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-233 §S1 (a split run's raw capture and its `--log`); each client's `--help` for `test`

## Context

`--log <path>` writes a run's full output (stdout and stderr, in order) to a file while it still streams. An agent
reads that file back after a run to debug it, and the orchestrator keeps every pre-merge gate's log this way.

Model B checked the 0.5.0 clients (Sandesh #1843) and found four verbs that take no `--log`. The orchestrator
confirmed it on the installed 0.5.0 clients on 2026-12-09:

| Client | `test` | `regression` | `pre-merge-gate` |
|---|---|---|---|
| bun, python, go, eda | yes | yes | yes |
| mvn | yes | yes | **no** |
| arduino | yes | yes | **no** |
| rust | yes | **no** | **no** |

No spec, PRD or runbook entry calls this an exception. The rust, mvn and arduino clients already have the shared
`_add_log_arg` helper and pass `log` down their run paths; these four verbs are just never given the flag. They're
also the verbs where a lost log costs the most: the gate is the longest run, and the rust client's own help says
nextest's streamed output "is otherwise lost". Model B's skill lists the four as verbs without `--log` until this
ships.

The user ruled on 2026-12-09 that this is a gap, not a design choice.

**Found at gap analysis (2026-12-11).** The gate logs that exist today do not hold the gate's whole run. CR-CRU-297's
full gate (`bun-crucible.py pre-merge-gate --log …`, 2026-12-06) wrote a log holding only bun's own whole-suite
regression. It held no tsc check, lint or unit-check output, and none of the two python suites the gate dispatched to
the python client, about 27 of its 32 minutes. Bun and python pass `log` only to their regression step. The lint and
unit-check stages take no log, and the dispatch to a sibling client passes none. A gate that stops at check or lint
writes no log at all.

**Ruling R1 (a), user, 2026-12-11: widen.** Every client's gate log holds the gate's whole run, the four clients that
already have the flag included.

## Scope

- **§S1 — rust `regression`.** `rust-crucible.py regression` takes `--log`, and the workspace regression it runs
  (with or without `--coverage`) writes its full output there, as rust `test` does today.
- **§S2 — the three gates.** `pre-merge-gate` on the rust, mvn and arduino clients takes `--log`.
- **§S2b — every gate's log holds its whole run** *(amended after gap analysis, R1 (a))*. On every client,
  `pre-merge-gate --log <path>` writes every stage the gate runs to `<path>`, in the order they run:
  - check;
  - lint;
  - unit-check;
  - each declared suite, including a suite the gate dispatches to a sibling client;
  - or the whole-suite regression.

  Each stage's output is headed by the stage's name, so a reader can find it. A gate that stops at a stage leaves the
  log up to and including that stage. This is built once, in the shared gate composition.
- **§S3 — the help.** Each new `--log` reads as the same flag on the client's other verbs.

## Acceptance criteria

- **AC1:** `rust-crucible.py regression --log <path>` leaves a file at `<path>` holding the run's output, with and
  without `--coverage`.
- **AC2:** `pre-merge-gate --log <path>` on every client leaves a file at `<path>` holding the output of every stage
  the gate ran, in the order they ran, including a suite dispatched to another client. The test learns the stages
  from the gate's own envelope and pins no list.
- **AC3:** a gate that stops at an early stage (a failed check or lint) still leaves its log, holding the output up
  to and including the failed stage.
- **AC4:** across every client, `test`, `regression` and `pre-merge-gate` each accept `--log`. The test reads the
  clients' own `--help`, not a list kept in the test.
- **AC5:** without `--log`, each of these runs behaves exactly as it does today.

## Non-goals

- `--log` on any other verb (tier verbs, `e2e`, `docker-e2e-gate`, ingest-only verbs).
- Any change to what a run or a gate does, or to what it files on the board.
- Model B's skill text; Model B updates it when this ships.

## Estimated size

5 points (re-scored from 2 after gap analysis, R1 (a)).
