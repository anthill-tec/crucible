# CR-CRU-287 — the behaviour the deleted fleet censuses described is proven by running it

**Status:** PENDING · filed from CR-CRU-247's VERIFY (cycle 1110, finding N2) by the user's standing rule, 2026-12-01
**Type:** test
**Priority:** medium. Four contracts are now asserted for one client, or for none, where a source scan used to claim them fleet-wide.
**Depends on:** CR-CRU-247
**Labels:** tests, census, fleet
**Design reference:** CR-CRU-247 (§S3, ruling R2) and its VERIFY report

## Context

CR-CRU-247 deleted the suite's source-reading fleet censuses, under the user's standing rulings of 2026-11-18 ("no
tests that test the tests") and 2026-11-22 (a test's subject is production code that runs). That was right: a scan
asserts that a line of source exists, never that the behaviour happens.

But a scan that proves nothing still *described* something. CR-247's VERIFY judged each deletion independently and
found four contracts where the surviving behavioural coverage is PARTIAL — the scan was the only fleet-wide claim,
and what remains runs for one client or none. The deletions were mandated and correct; these gaps are their
consequence, recorded rather than left to be discovered.

## Scope — four behavioural tests, each running the contract

- **The server's cycle-id echo.** `FleetIngestEnvelopeEchoesServerCycleTest` claimed it fleet-wide by reading source.
  Behaviourally it is driven only for bun (`tests/client/unit/test_bun_crucible_toon_envelope.py:602`). The echo is
  the client repeating what the SERVER said, so a client that echoed its own value would pass nothing today.
- **A gated run owns only what it created.** `FleetGatedRunOwnsOnlyWhatItCreatedTest` (3 tests) is gone; ownership is
  now behavioural only in the shared-module unit tests and bun's lifecycle test. `--cycle` on gated verbs IS driven
  per client (`test_suite_run_verbs_gain_a_cycle_flag.py`), so the gap is ownership, not the flag.
- **The status verb's help wording.** `Ac11StatusVerbHelpTest` and `Ac11CmdStatusDocstringTest` read it out of the
  parsed source. No test now drives `status --help` and asserts what it says; `--format` is driven for five clients.
- **A client never self-registers a project.** `clients-never-self-register-a-project.test.ts` (20 tests, every one a
  regex sweep) is gone. Behaviourally only arduino is covered, and only against an ALREADY-REGISTERED key
  (`clients-python-arduino-crucible.test.ts:1162`); no client is driven with an UNRECOGNISED key, which is the case
  the deleted file claimed to guard.

**Open, for gap analysis:** whether each is worth a test at all. A contract no consumer depends on may be better
deleted outright than re-proven — say so per item. The fleet table CR-247 built
(`tests/client/fleet_client_table.py`) is how any of these reaches every client without a new closed list.

## Acceptance criteria

To be written at gap analysis. Each surviving item: the contract is driven against every client the table yields
(minus a stated exemption), by running the client, never by reading its source.

## Estimated size

3 points, to be confirmed at gap analysis.

## Non-goals

- Re-introducing any source-reading test, in any form.
- CR-CRU-285 and CR-CRU-286, the two real client gaps CR-247 uncovered.
- The `all_five` test names outside CR-247's tables, and `HarnessIsolationTest`'s glob — separate cleanups.
