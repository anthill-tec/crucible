# CR-CRU-320 — cr-close's loose ends: a dead branch and a branch-name repost

**Status:** COMPLETED 2026-12-18 · filed 2026-12-17 · at the review between runs (user, 2026-12-17; wave 11 of 1.0.0)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0

## Context

Two small defects left by wave 11:

- **A branch that is never reached.** `cr-close`'s refusal text has a path for a client that cannot run a scoped gate
  (`scopable=False`, `_gate_refusal_text` in `clients/_crucible_axi.py`). CR-CRU-317's gap analysis found no client
  reaches it.
- **A repost that cannot match.** CR-CRU-309 made the board accept `cr-close`'s `cr-merged` repost when its commit is
  the CR's own closed plan's merge commit. A plan closed with a branch name (`cr-close --commit develop`) records the
  name, not a sha, so the repost of its full merge sha is refused.

## Scope

- The unreachable path is removed, with its wording, so the refusal says only what a client can meet.
- `cr-close`'s repost succeeds for a plan closed with a branch name or any other git ref: the CR's landing is
  matched by the commit that ref named.

## Overrides and rulings (user, 2026-12-17)

- **CR-CRU-317 §S5** ("a client that cannot run a scoped gate names the full form only"): removed, with the user's
  consent. The gap analysis confirmed every client passes `cr-close` a surface with `suites` set, so the path is never
  reached.
- **What `cr-close` records** (user's ruling at the gap analysis): `cr-close --commit <ref>` resolves the ref in git and
  the plan records the full sha, instead of the text typed. The repost then matches it. No existing plan is affected:
  0 of 301 closed plans hold anything but a sha.

## Acceptance criteria

- **AC1:** no client's `cr-close` refusal carries the unreachable path's wording, and its other refusals are unchanged.
- **AC2:** for a CR closed with `--commit <branch name>` whose marker post failed, the repost `cr-close` names is
  stored; any other commit is still refused.

## Estimated size

2 points.

## Close-out (2026-12-18)

Plan 333. The overrides are as recorded above, with the user's consent.

- **Cycle 1253, RED/GREEN:** RED `aef63287`. The user ruled at RED that a hex `--commit` is recorded as given and only
  a non-hex ref is resolved; RED corrected to it, `9b3d2272`. The refused close's open plan is aborted in its test,
  `8eff28f6`. GREEN `7a2b2834`: the unreachable path removed; `cr-close` records the sha a ref names, and refuses a
  ref git cannot resolve.
- **Cycle 1254, VERIFY:** APPROVE, one SHOULD FIX and one note, both picked by the user.
- **Cycle 1255, FIX:** `ba99e52e` (the refusal's re-run keeps `--accept-failing-gate`); `34108971` (refining the
  user's hex ruling, as they picked: a hex value that names a branch or tag records its sha); `e76010a5` (kept by
  the user: the lookup runs git only inside a git repository).
