# CR-CRU-317 — a CR closes on its passing scoped gate

**Status:** FILED 2026-12-15 · on the user's ruling (2026-12-15): every CR's gate is scoped, and the full gate is the
release's
**Type:** patch
**Priority:** high (every CR after it closes through it)
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-292 (scoped gates and the cr-close gate verdict); CR-CRU-296 (a scoped gate states its
tiers); `docs/research/DN-module-boundaries-and-scoped-testing.md`

## Context

Scoping was built so that a CR's pre-merge gate runs only the suites its change selects. The full gate and full
regression run at the release, through `regression --release` and `pre-merge-gate --release`, and in CI.

`cr-close` still refuses a CR whose only gate result is a scoped one. The refusal reads: "`<cr>` has no recorded full
pre-merge-gate result (a scoped gate counts only after a full one)". The check is in the gate verdict
`clients/_crucible_axi.py` reads before closing (~L4500–L4560). Every CR therefore still pays for a full gate of about
32 minutes, which is what scoping was meant to remove.

## Scope

- **§S1 — a scoped gate is a CR's gate.** `cr-close` accepts the CR's latest gate result when it is a passing gate,
  scoped or full. A passing `--scope` gate on the CR's cycle closes it.
- **§S2 — what still refuses.**
  - A CR with no gate result at all is refused.
  - So is a CR whose latest gate, scoped or full, did not pass. The refusal names the red suites.
  - `--accept-failing-gate` keeps its meaning: closing over a red gate, with a reason.
- **§S3 — re-runs.** A scoped re-run that names only the suites a red gate failed (`--suites`) still counts, as it does
  today after a full gate.
- **§S4 — docs.** The `cr-close` help, the refusal's help and the RUNBOOK say that a CR closes on its passing scoped
  gate, and that the full gate is the release's.

## Acceptance criteria

- **AC1:** a CR whose only gate is a passing `--scope` gate closes.
- **AC2:** a CR with no gate, or whose latest gate is red, is refused as today. The refusal names no "full gate"
  requirement.
- **AC3:** a CR closes after a scoped re-run of its red suites passes.
- **AC4:** the help and the RUNBOOK say what §S4 says.

## Non-goals

- What a scoped gate selects.
- The release's full gates.

## Estimated size

2 points.
