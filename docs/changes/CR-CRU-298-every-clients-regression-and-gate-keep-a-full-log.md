# CR-CRU-298 — every client's regression and gate keep a full log

**Status:** FILED 2026-12-09 · on the user's ruling (2026-12-09) answering Model B's finding in Sandesh #1843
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

## Scope

- **§S1 — rust `regression`.** `rust-crucible.py regression` takes `--log`, and the workspace regression it runs
  (with or without `--coverage`) writes its full output there, as rust `test` does today.
- **§S2 — the three gates.** `pre-merge-gate` on the rust, mvn and arduino clients takes `--log`. The file holds
  the gate's whole run: every stage the gate runs (check, lint, unit-check, each declared suite or the whole-suite
  regression), in the order they run, as bun's and python's gate logs do today.
- **§S3 — the help.** Each new `--log` reads as the same flag on the client's other verbs.

## Acceptance criteria

- **AC1:** `rust-crucible.py regression --log <path>` leaves a file at `<path>` holding the run's output, with and
  without `--coverage`.
- **AC2:** `pre-merge-gate --log <path>` on rust, mvn and arduino leaves a file at `<path>` holding the output of
  every stage the gate ran, in the order they ran.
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

2 points.
