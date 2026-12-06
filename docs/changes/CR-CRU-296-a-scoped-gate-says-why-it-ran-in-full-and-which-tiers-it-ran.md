# CR-CRU-296 — a scoped gate says why it ran in full and which tiers it ran

**Status:** COMPLETED 2026-12-06 · filed 2026-12-06 on the user's rulings (found by the scoping rehearsal,
`test-reports/work/gate-study/scope-rehearsal-20261206.md`)
**Type:** patch
**Priority:** medium
**Depends on:** CR-CRU-292 (the scoped gate), CR-CRU-111 (the envelope's tier)
**Wave:** 9 (0.5.0)

## Context

Crucible rehearsed `pre-merge-gate --scope` on its own repo, using six probes, each a narrow change on a throwaway
branch. Every probe selected what the map said. Two statements in the envelope were wrong.

1. **An all-ignored change gives the wrong reason.** When every changed path matches an `ignore` glob, the gate runs
   in full, as CR-CRU-292 ruled. Its `scopeSelection` says `reason: unmapped`, but `unmapped: []`, so the stated
   reason names no path and does not say what happened. Measured on the docs-only probe.
2. **A composed gate states the wrong tier.** CR-CRU-111 §S5 says the envelope states the tier it ingested, and §S4
   says a gate verb inherits the tier of the run it drives. Both were written for one run per verb. The composed
   gate (CR-CRU-292) drives several runs, some of them through another stack's client, so the envelope states only
   the last run the invoking client ingested itself:
   - `compile` (from its own type check) when the only suite ran through the python client, as in the client-unit
     probe;
   - `integration` when three suites of two tiers ran, as in the clients-source probe.

   This is drift between the two specs, not a misimplementation of either.

## Rulings (user, 2026-12-06)

- **R1 (a):** an all-ignored change states its own reason, `all-ignored`.
- **R2 (a):**
  - a full gate states `regression`;
  - a scoped gate states the tier its runs share, else `regression`;
  - each `suites` row carries its own tier.

## Scope

- **§S1 — the reason.** When every changed path is ignored, `scopeSelection.reason` (and `wouldScope.reason`) is
  `all-ignored`, and the gate still runs in full. `unmapped` stays the reason when a path matches no suite and no
  `ignore` glob. The other reasons are unchanged. The board accepts and stores `all-ignored` wherever it accepts the
  other reasons: the milestone validator, its type and the field hint. It still refuses an unknown reason.
- **§S2 — the gate's tier.** The tier of each run a `pre-merge-gate` drives is known to it, including runs filed
  through another stack's client.
  - The envelope's top-level `tier` is `regression` for a full gate.
  - For a scoped gate, it is the tier every run shares, or `regression` when they differ.
  - It never comes from the gate's own compile or lint stage, unless no suite ran at all. In that case it stays as
    today.
  - Each row of the envelope's `suites` table states its suite's tier.
  - Every client's `pre-merge-gate` does this, through the shared module.
  - A single-run verb is unchanged: CR-CRU-111 still holds for it.

## Acceptance criteria

- **AC1:** a scoped gate over a change whose paths are all ignored runs in full and states `reason: all-ignored`.
  A change with an unmapped path still states `unmapped`, naming the path.
- **AC2:** a gate milestone carrying `all-ignored` is accepted by the board and reads back with it. An unknown
  reason is still refused.
- **AC3:** a full gate's envelope states `tier: regression`.
- **AC4:** a scoped gate states the tier its runs share. For example, it states `unit` when only bun unit ran, and
  the tier of the client's own suite when the only suite ran through another client. It states `regression` when
  the runs' tiers differ.
- **AC5:** every row of a gate envelope's `suites` table states its suite's tier.

## Non-goals

- Whether an all-ignored change should run at all; CR-CRU-292 ruled it runs in full.
- The tier of any verb other than `pre-merge-gate`.

## Estimated size

3 points.

## Close-out (2026-12-06)

Plan 309.

- **Filed** from the scoping rehearsal's findings 3 and 6, on the user's rulings R1 (a) and R2 (a). Finding 6 was
  drift between CR-CRU-111, which has one run per verb, and CR-CRU-292's composed gate.
- **Cycle 1171, RED/GREEN:**
  - RED `22894829`. The pins of the old `unmapped` reason, and the `suites` rows without a tier, were migrated to the
    new contract.
  - GREEN `5471dd0c`; the CHANGELOG is `0e181f6f`.
- **Cycle 1172, VERIFY:** REQUEST CHANGES on two findings:
  - S1: `no-narrowable-suite` was put ahead of `all-ignored`;
  - S2: a run that never happened still added a tier.
- **Cycle 1173, FIX:** S1, S2, N1, N2 and N3, in `25db6615` and `d7ff6ffe`. `_crucible_axi.py` is net zero, at 9,455
  lines.
- **Pre-merge gate on cycle 1173:** 16,738 passed, 0 failed, in 32m26s. The gate states `tier: regression` and gives
  each row its own tier. It is the first full gate to state `wouldScope`.

