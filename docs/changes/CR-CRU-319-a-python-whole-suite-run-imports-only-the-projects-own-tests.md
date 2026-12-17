# CR-CRU-319 — a python whole-suite run imports only the project's own tests

**Status:** FILED 2026-12-17 · at the review between runs (user, 2026-12-17; wave 11 of 1.0.0)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0

## Context

When a python project declares no `[targets]`, the python client's whole-suite fallback runs `discover -s tests`.
unittest then resolves `tests` as a module name, so it imports whatever `tests` package the inherited `sys.path` or
`PYTHONPATH` reaches first, which may not be the project's own. CR-CRU-311 met it as a recursion
(`test-reports/work/reports/cr311-1225-green-report.md`); it is latent today, reached by no project we run.

## Scope

- The python client's whole-suite run discovers and imports the project's own `tests`, whatever the inherited path
  holds.

## Acceptance criteria

- **AC1:** with another `tests` package ahead on `PYTHONPATH`, a whole-suite run of a project with no `[targets]` runs
  the project's own tests and none of the other package's.
- **AC2:** a project that declares `[targets]` runs as today.

## Estimated size

2 points.
