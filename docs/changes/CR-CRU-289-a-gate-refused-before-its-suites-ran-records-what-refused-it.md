# CR-CRU-289 — a gate refused before its suites ran records what refused it

**Status:** PENDING · from CR-CRU-249's VERIFY (cycle 1120, SHOULD-FIX 2), filed on the user's ruling of
2026-12-02 · Pre-review: not started
**Type:** feature
**Priority:** low
**Depends on:** none
**Labels:** clients, gate
**Phase:** design
**Design reference:** `clients/_crucible_axi.py` `record_gate_outcome` (the one milestone a finished gate owes);
CR-CRU-249 AC8 ("posts nothing"); CR-CRU-248 (`_NoKicadCli`); CR-CRU-278 (`_NoInterpreter`)

## Context

A pre-merge gate can be refused after it starts but before any suite runs: a declared tool is missing
(`ngspice`, `kicad-cli`), or no interpreter is declared for entries that need one. Every client raises these as a
`DeclarationRefused`, and the gate exits non-zero.

Found by CR-CRU-249's RED and VERIFY on `feature/CR-CRU-249` (2026-12-02): such a gate still posts two things after
its envelope:

- an agent unregister for its identity bracket;
- a `pre-merge-gate` milestone, through the shared `record_gate_outcome`, whose contract is one milestone per finished
  gate, "pass or fail, a gate stopped by its fail-fast step included". Read from its code (not yet captured), the
  milestone says `outcome: fail`, because the gate exited non-zero, with no filed run's counts; nothing says the gate
  was refused or why.

It opens no run, which is what the eda refusal tests assert. But the verbs' refusals say they "post nothing", and a
reader of the board sees a failed gate with no failing test and no reason.

The behaviour predates CR-CRU-249 and was not made worse by it. Changing it needs a line in the shared client module,
which CR-CRU-249 forbade, so it is its own CR.

## Open questions (for the gap analysis and the user)

1. Does a gate refused before its suites ran owe a milestone at all? If it does, cr-close finds a failed gate for the
   cycle, which is true. If it does not, cr-close finds none, as for a gate run with no `--agent`.
2. If it does, should the milestone carry the refusal: an outcome that is neither pass nor fail, or `fail` with a
   `refused` reason naming the refusal's words?
3. Is the agent unregister a post that "posts nothing" should exclude, or bookkeeping that every gate does?
4. Does every stack's gate behave the same way? The python, bun, go, rust, maven and arduino refusals must be checked,
   not just eda's.

## Specification

To be written after the gap analysis answers the questions above.

## Estimated size

5 points, provisional until the gap analysis:

- every stack's gate refusal (python, bun, go, rust, maven, arduino, eda) must be checked and proven, not just eda's;
- if question 2 is answered with an outcome that is neither pass nor fail, the milestone vocabulary changes on the
  board, in its one shared source and in the board UI, as well as in the shared client module;
- if the answer is "no milestone" or "`fail` with a reason", it shrinks to a change in the shared client module plus
  its tests, which is 3 points.

## Non-goals

- Changing what any refusal refuses.
- The milestone of a gate that ran its suites.
