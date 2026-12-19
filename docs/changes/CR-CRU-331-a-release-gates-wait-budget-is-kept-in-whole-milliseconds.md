# CR-CRU-331 — a release gate's wait budget is kept in whole milliseconds

**Status:** FILED 2026-12-19 · a patch, found by develop's CI on the CR-CRU-330 merge (the user's ruling: fix it before
1.0.1)
**Type:** patch
**Depends on:** CR-CRU-330
**Release:** 1.0.1, wave 12
**Points:** 1
**Design reference:** CR-CRU-330 (the gate waits out a long step; the budget bounds the total wait)

## Context

Develop's CI on the CR-CRU-330 merge (`32f6645e`) failed one test: four whole waits on the two-hour budget asked for
`1800s, 1800s, 1800s, 1799s` instead of four `1800s`.

`drive_gate` keeps the budget left as float seconds. An elapsed wait spends the call's measured time `took`, then
`wait - took`, as two float subtractions. The sum can land just under the whole second (5399.999…), and `int(left)`
cuts the next wait to 1799. It passed locally by chance.

## Scope

- **The budget is kept in whole milliseconds.**
  - A call that ends at a gate or an outcome spends its measured time, rounded to the millisecond.
  - A wait that ran out spends `max(measured, requested)` in a single step.
- **The wait asked for** is the smaller of 1800 and the whole seconds of the budget left.
- **No other behaviour changes.**

## Acceptance criteria

- **AC1:** whatever the measured time of each call below its requested wait, four whole elapsed waits on the two-hour
  budget ask for four `1800s` waits, then answer outcome `running`.
- **AC2:** the existing release-gate tests pass unchanged.

## Non-goals

- Any other change to the gate.
