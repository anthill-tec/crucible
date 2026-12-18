# CR-CRU-307 — a usage refusal answers in the format asked for

**Status:** COMPLETED 2026-12-17 · filed 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0)
**Type:** patch
**Priority:** normal
**Depends on:** none (follows CR-CRU-295 §S3)
**Release:** 1.0.0
**Design reference:** CR-CRU-295 §S3 and its VERIFY note N3 (cycle 1169); `UsageParser` in `clients/_crucible_axi.py`

## Context

Since 0.5.0 (CR-CRU-295), a usage error on any client answers with one `ok:false` envelope on stdout. That envelope
is always TOON, even when the agent asked for JSON. The orchestrator checked on 0.5.0 (2026-12-11):
`python-crucible.py status --format json --bogus` prints `axi:` TOON.

VERIFY 1169 noted it as N3, and the user did not pick it for that CR. An agent that reads JSON gets an envelope it
did not ask for at exactly the moment its call went wrong.

## Scope

- **§S1 — the format.** When the arguments ask for JSON (`--format json`, wherever it appears among them), a usage
  refusal's envelope is written as JSON, with the same keys and values as the TOON one. Otherwise it stays TOON.
- **§S2 — every client.** It holds on every client and every verb that takes `--format`, through the one shared
  `UsageParser`.

## Acceptance criteria

- **AC1:** on every client, a usage error on a verb that takes `--format`, with `--format json` among the
  arguments, prints one JSON envelope carrying the same fields as the TOON envelope does without it. The verbs and
  clients come from the clients' own parsers.
- **AC2:** without `--format json`, the refusal is the same as today.
- **AC3:** exit codes are unchanged, at 2.

## Non-goals

- `--help` output.
- A `--format` value that is itself invalid stays a usage error answered in TOON.

## Estimated size

2 points.

## Close-out (2026-12-17)

Plan 329. The gap analysis found no drift.

- **Cycle 1241, RED/GREEN:** RED `a9c1ff98`; GREEN `ee5195b4`, `UsageParser.error` answers in JSON when the arguments
  ask for it.
- **Cycle 1242, VERIFY:** APPROVE, one SHOULD FIX and three notes, all picked by the user.
- **Cycle 1243, FIX:** `0563f027`. JSON is chosen the way the verb's own parser reads `--format` (its accepted
  abbreviations, `=json` too), never after `--`; a top-level refusal stays TOON.
