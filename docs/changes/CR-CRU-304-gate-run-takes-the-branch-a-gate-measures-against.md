# CR-CRU-304 — gate-run takes the branch a gate measures against

**Status:** SUPERSEDED 2026-12-15 by CR-CRU-310 (the user's ruling at CR-310's gap analysis) · filed 2026-12-11
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-013 (gate events), CR-CRU-163 (`[gate] skip`); the no-mistakes `axi run --help`
(`--base-branch`)

## Context

The no-mistakes gate measures a branch against its base, which by default is the repository's default branch. A
git-flow release branch is cut from develop, so a gate run through `gate-run` reviews only the version bump. That is
what happened at the 0.5.0 release on 2026-12-06. Reviewing the whole release needs `--base-branch master`. Crucible's
`gate-run` builds `no-mistakes axi run --intent <intent> [--skip <steps>]` and passes nothing else
(`clients/_crucible_axi.py`, `cmd_gate_run`). So the 0.5.0 whole-release review had to run no-mistakes directly, and
the board recorded no gate for it.

A committed `.no-mistakes.yaml` `pr.base_branch` was not honoured on 2026-12-06, so a flag is the only working route.

Crucible's own release gate (a design note for 1.0.0, ruled 2026-12-11) may later replace this route. Until then, a
release gate needs it.

## Scope

- **§S1 — the flag.** `gate-run` takes `--base-branch <branch>` on every client that has `gate-run`, and forwards it
  verbatim to `no-mistakes axi run --base-branch`. Without it, nothing is forwarded, and the run behaves as today.
- **§S2 — the record.** The gate's events and its milestone record the base branch it measured against.
- **§S3 — the help.** The help says what the base is for (the gate reviews the change since that branch), and names
  the release case.

## Acceptance criteria

- **AC1:** `gate-run --base-branch master` starts a no-mistakes run whose base is master. The test reads it from the
  run no-mistakes reports, or from the command a recording no-mistakes double received.
- **AC2:** without the flag, the no-mistakes command is the same as today.
- **AC3:** the gate milestone states the base branch when one was given.

## Non-goals

- Crucible's own release gate (a separate design note).
- Any other no-mistakes flag.

## Estimated size

2 points.

## Superseded (2026-12-15)

CR-CRU-310's `release-gate` measures a release against `master` itself, which is the base this CR was filed to
reach. An ordinary `gate-run` on a CR branch measures against develop, which is correct, so nothing is left for this
CR. The user ruled the supersession at CR-CRU-310's gap analysis.

