# CR-CRU-295 — every verb of every client answers in an envelope

**Status:** COMPLETED 2026-12-05 · filed 2026-12-05 on the user's ruling (found by the prune-guard-tests chore)
**Type:** patch
**Priority:** medium
**Depends on:** CR-CRU-030 (the fleet's envelope contract), CR-CRU-064 (the no-report fallbacks)
**Wave:** 9 (0.5.0)

## Context

CR-CRU-030 §S13 states the fleet contract. Every failure is a structured `ok:false` envelope on stdout, carrying
`warnings[]` and `help[]`, not only a line on stderr, so an agent parsing stdout always sees the failure. Exit codes
are `0` success, `1` error and `2` unknown or malformed flag.

CR-CRU-064 found seven no-report fallbacks that broke this and made each one emit. Its census missed an eighth:
- **bun `auto-ingest` with no report:** `bun-crucible.py auto-ingest`, when `test-reports/junit.xml` is absent,
  prints `[crucible] no … — nothing to ingest` on stderr and exits 1 with **empty stdout**.
- **The twins already emit:** python's and arduino's `auto-ingest` emit an `ok:false` envelope on the same condition
  (CR-064 §S2 and §S4).

Reproduced by the orchestrator on develop `14b536e2`: `bun-crucible.py auto-ingest --reports <an empty dir>` exits 1
with 0 bytes on stdout. `python-crucible.py auto-ingest` on the same dir prints its `ok:false` envelope with a
`no-test-reports` warning.

This is a misimplementation of CR-030 §S13. The spec did not drift.

The fleet has no test that would have caught it. The envelope census (`test_client_fleet_envelope_census.py`) asserts
zero envelope-less verbs only for rust and Maven. Its fleet-wide test prints a table and asserts only that the total
is above zero. The prune-guard-tests chore was approved to rewrite that test into the fleet-wide assertion. The
rewrite fails on today's code, for two reasons:
- this defect;
- a fault in the census helper: `build_argv` in `tests/client/client_fleet_envelope_census_helpers.py` passes a stray
  positional into bun's `-- ARGS` slot, and bun rightly refuses it as a usage error.

## Scope

- **§S1, bun `auto-ingest` with no report emits.** It prints one `ok:false` envelope on stdout, the same shape as its
  python and arduino twins:
  - verb `auto-ingest`;
  - a `no-report` warning naming the report it looked for;
  - `help[]` from the shared no-report help;
  - context;
  - exit 1.

  The stderr line may stay. Nothing is posted to the board.
- **§S2, the fleet census asserts the contract.** One test drives every enumerated verb of every client into a
  failure, as the census does today, and asserts each answers with an envelope on stdout. Its subject is the clients'
  behaviour. It holds no list of verbs or clients: the census enumerates them from each client's own parser.
  - The census helper passes each verb only arguments the verb accepts.
  - The guards this test makes redundant are removed, as the user approved in the chore. They are the census rows the
    survey listed against develop `87d7f73e`, `tests/client/fleet/integration/test_client_fleet_envelope_census.py` L305,
    L374, L498, L3479 and L3496: the rust and Maven per-client checks, the partial shared-verb list, and the go tier
    and gate envelope checks.

- **§S3, a usage refusal answers in an envelope.** *Amended after VERIFY (2026-12-05, user ruling).*
  CR-CRU-030 §S13 says a bad flag prints an `ok:false` envelope on stdout and exits 2. No client does this today.
  The orchestrator checked all seven clients on develop `4eb11766`, with `status --bogus-flag` and an unknown verb:
  each prints argparse's usage on stderr, exits 2, and leaves stdout empty.
  - Every client's parser and subparsers answer a usage error with one `ok:false` envelope on stdout. Usage errors
    include an unknown flag, a missing required value, a stray positional, and an unknown verb.
  - The envelope names the verb, or what was typed for an unknown verb, and carries an `error` stating argparse's
    cause and a `help[]` naming the verb's `--help`.
  - The process exits 2. The usage text on stderr may stay.
  - Nothing runs and nothing reaches the board.
  - The behaviour lives once, in the shared client module, and every client's parser uses it. `--help` is unchanged.

## Acceptance criteria

- **AC1:** with no report present, bun `auto-ingest` prints exactly one decodable envelope on stdout, with `ok:false`,
  a warning naming the missing report, and `help[]`; it exits 1, and nothing reaches the board.
- **AC2:** the fleet census test passes. It fails if any client's verb answers a failure without an envelope on
  stdout. Prove this once, on a copy, by restoring the old bun body.
- **AC3:** the census helper drives each verb with arguments it accepts, so no verb is counted as bare because of the
  helper.
- **AC4:** the five redundant guards are gone, and nothing else in the census changes.

- **AC5:** in every client, a usage error on any verb prints exactly one decodable `ok:false` envelope on stdout,
  naming the verb, with an `error` stating the cause and a `help[]` naming `<verb> --help`. The process exits 2, and
  nothing runs or reaches the board. The fleet census asserts this for every enumerated verb of every client, with no
  verb or client list.
- **AC6:** an unknown verb answers the same way, naming what was typed, and exits 2.

## Non-goals

- Any other change to `auto-ingest`.
- Envelopes for `--help` output, which stays argparse's text and exits 0.

## Estimated size

3 points (2 as filed; amended after VERIFY to cover usage refusals).

## Close-out (2026-12-05)

Plan 308.

- **Filed** on the user's ruling after the prune-guard-tests chore's fleet-census rewrite failed on today's code.
  The orchestrator's gap analysis reproduced the bug on develop `14b536e2`: bun `auto-ingest` with no report exited 1
  with empty stdout, while its python twin emitted an envelope. It was a misimplementation of CR-030 §S13 (missed by
  CR-064's census), not drift.
- **Cycle 1165, RED/GREEN:**
  - RED `719f4616`: the `auto-ingest` test, the census helper leaving bun's `-- ARGS` empty, the fleet-wide census
    assertion, and the five redundant guards removed. The orchestrator accepted the argv migration of three
    `build_argv` consumers.
  - GREEN `eff4e48f`, CHANGELOG `d5bd590e`.
- **Cycle 1166, VERIFY:** APPROVE with N1–N3. Usage errors were out of scope. The user amended the CR to cover them
  (§S3, AC5, AC6; `c0ac736b`; 2 → 3 points).
- **Cycle 1167, FIX:** N1–N3 (`d840d2b3`). The census discovers `clients/*-crucible.py`, so no list is kept.
- **Cycle 1168, RED/GREEN:**
  - RED `72036334`: every verb of every client, plus an unknown verb, and two `--format` unit modules migrated.
  - GREEN `ddd3d3ed`: one `UsageParser` in the shared module, used by all seven clients. CHANGELOG `0cf3924b`.
- **Cycle 1169, VERIFY:** REQUEST CHANGES on S1, the wrong verb named.
- **Cycle 1170, FIX:** S1, N1 and N2 (`f6a6c5c1..a41c071a`). N3 (`--format json` on a usage error) was not picked.
- **Pre-merge gate on cycle 1170:** 16,700 passed, 0 failed, in 32m25s, with CI's unit verdict included.
- **Debt:** `_crucible_axi.py` is 9,452 lines against a 9,120 ceiling (+33 from this CR).

