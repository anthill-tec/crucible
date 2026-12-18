# CR-CRU-299 — a python tier verb runs the suite its [targets] entry declares

**Status:** COMPLETED 2026-12-13 · filed 2026-12-09 · on the user's ruling (2026-12-09) answering Model B's question 1 in Sandesh #1845
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-111 §S6 ruling 1 (python's surface is the invocation); CR-CRU-292 (python's `[targets]` entries); the declaration schema's `stacks.python`

## Context

CR-CRU-111 ruled that python declares a tier by its invocation (`--start-dir`/`--pattern`), because python then had
no project file to declare one in. CR-CRU-292 later gave python `[targets."<tier>[/<label>]"]` entries in
`crucible.toml`, and `pre-merge-gate` reads them through `_declared_suites`. The tier verbs were not changed.

Measured on the installed 0.5.0 client on 2026-12-09: in a project with a valid `[targets."unit"]` entry, `unit` with
no `--start-dir` refuses with `tier-run-undeclared` ("no unit target is declared for this stack"). Its help then
tells the caller to declare the target the project already declares. Model B hit the same refusal at its CR-MDB-117
and asked whether this is by design (#1845). The user ruled on 2026-12-09 that it is a gap.

## Scope

- **§S1 — a tier verb reads its entry.** A python tier verb (`unit`, `module`, `integration`, `e2e`, `bdd`) with
  no `--start-dir` runs the project's `[targets."<tier>"]` entry: its framework, its `start_dir` and its `pattern`,
  filed under that tier. The entries are read through the same `_declared_suites`, with the same refusals, as
  `pre-merge-gate` uses.
- **§S2 — labelled entries.** When the tier has labelled entries (`<tier>/<label>`), the verb runs each of them, one
  run per entry, in key order, as the gate does. It answers in ONE envelope under its own verb, holding a `suites[]`
  row per entry (its key, its counts, whether it passed). The envelope is not ok when any entry failed. A tier with a
  single entry answers in today's single-run envelope.
- **§S3 — the invocation still wins.** A stated `--start-dir` (with or without `--pattern`) runs exactly as today and
  ignores the entries. Without `--start-dir`, an entry's `framework` and `pattern` are the ones it runs with:
  `--runner` or `--pattern` given without `--start-dir` is refused as a usage error that names `--start-dir`, before
  anything runs.
- **§S3a — no coverage.** A tier verb running an entry measures no coverage, as a tier verb does today. Coverage stays
  with `pre-merge-gate` and `regression --coverage`.
- **§S4 — the refusal.** With neither an entry nor `--start-dir`, the verb refuses as today, and its help names both
  ways to declare the tier: a `[targets."<tier>"]` entry, or `--start-dir`/`--pattern`.
- **§S5 — docs.** The RUNBOOK's python section and the client's `--help` say that the tier verbs read the entries.

## Acceptance criteria

- **AC1:** with a `[targets."unit"]` entry and no `--start-dir`, `unit` runs that entry's suite under its framework
  and files it as `unit`.
- **AC2:** with `unit/fast` and `unit/slow` entries, `unit` runs both, each its own run, in key order, and answers in
  one envelope with a `suites[]` row per entry; it is not ok when either entry fails.
- **AC2a:** `unit --runner <r>` or `unit --pattern <p>` without `--start-dir` is refused as a usage error naming
  `--start-dir`, and nothing runs.
- **AC3:** `unit --start-dir <dir>` runs `<dir>` whether or not an entry is declared.
- **AC4:** an entry at fault (a blank pattern, a framework no stack runs, a `start_dir` that is a file) is refused by
  the tier verb with the same refusal `pre-merge-gate` gives, before anything runs.
- **AC5:** with no entry and no `--start-dir`, the verb refuses with `tier-run-undeclared`, and its help names both
  the entry and the flags.
- **AC6:** `pre-merge-gate` and `regression` behave exactly as today.

## Rulings (user, 2026-12-12, at gap analysis)

- **G1:** several entries answer in one envelope with a row per entry (§S2).
- **G2:** the entry's `framework` wins, and `--runner` without `--start-dir` is refused (§S3).
- **G3:** `--pattern` without `--start-dir` is refused (§S3).
- **G4:** no coverage (§S3a).

## Non-goals

- Other stacks' tier verbs.
- Changing the entries' schema.
- A tier verb running a tier other than its own.

## Estimated size

3 points.

## Close-out (2026-12-13)

Plan 312.

- **Gap analysis** (orchestrator, `test-reports/work/reports/cr299-gap-report.md`): the user's rulings G1–G4 were
  folded into the spec in `17f26c0c`.
- **Cycle 1183, RED/GREEN:**
  - RED `1c96a22c`. RED2 `c6ea22b5` aligned the labelled-entry rows to the gate's row shape.
  - GREEN `2b52cb00`, all in `python-crucible.py`. The CHANGELOG is `c72622bb`.
- **Cycle 1184, VERIFY:** APPROVE, with three SHOULD FIX items and three notes.
- **Cycle 1185, FIX:** S1, S2, S3, N1 and N3 were fixed (`c72622bb..e214fde9`). In particular, the refusal now names
  every tier with an entry.
- **The full pre-merge gate** passed 22,238/0 in 35m25s. Bun's suites ran twice in it, because of the Model B migrate's
  `package.json` whole-suite entry. That entry was removed on develop afterwards.

