# CR-CRU-306 — a run refused for carrying no cycle is documented

**Status:** COMPLETED 2026-12-16 · filed 2026-12-11 · on the user's ruling (2026-12-11, wave 11 of 1.0.0), and asked for by Model B
(Sandesh #1850) · updated at the gap analysis (2026-12-16): AC1 is reviewed, not tested (user ruling)
**Type:** patch
**Priority:** normal
**Depends on:** none
**Release:** 1.0.0
**Design reference:** CR-CRU-188 ("An unattributed run is refused while a cycle is active"); `preflight_cycle_warnings`
and `refuse_unattributed_run` in `clients/_crucible_axi.py`

## Context

Since 0.4.0 (CR-CRU-188), every ingesting run with an agent is refused before its runner starts, filing and running
nothing, when all of these hold:

- the board answers that the agent is bound to no cycle, or does not hold it;
- no `--cycle` (or `context.cycleId`) is given;
- no `--release` is given;
- the project has an active cycle.

The envelope answers `error: unattributed-run-refused`, and its `help[]` names `--cycle` with the active cycle.

The orchestrator checked on 0.5.0 (2026-12-11), and this rule is undocumented. The CHANGELOG never mentions it. Each
client's `--help` names the condition only inside the `--suites` text of `pre-merge-gate`, and nowhere on `--cycle`,
the tier verbs or `regression`. Model B told us (#1850) that it reads only the CHANGELOG and `--help`, so tools
built on Crucible meet the refusal unwarned. Model B's scope-probe skill had to learn it from us.

## Scope

- **§S1 — the help.** On every client, the `--cycle` help of every verb that files a run states the rule: when the
  project has an active cycle, a run whose agent is bound to none is refused unless it gives `--cycle` or `--release`.
  It also says what an unanswered board does: the run goes ahead.
- **§S2 — the RUNBOOK.** The RUNBOOK states the rule once, in the section on cycles and runs, with the three ways
  through it: a bound agent, `--cycle`, or `--release`.
- **§S3 — the CHANGELOG.** The `[Unreleased]` section records that the rule is now documented, and links the RUNBOOK
  section.

## Acceptance criteria

- **AC1:** on every client, the help of every verb that files a run states the rule. This is reviewed at VERIFY,
  not tested: doc and help text is never pinned by a test (user, 2026-12-16).
- **AC2:** the RUNBOOK section exists and matches the behaviour: a gate run in a project with an active cycle, from an
  unbound agent with no `--cycle`, is refused as it says.
- **AC3:** the refusal's behaviour is unchanged.

## Non-goals

- Any change to when a run is refused.

## Estimated size

2 points.

## Close-out (2026-12-16)

Plan 328.

- **Gap analysis:** `FILING_CYCLE_HELP` half-stated the rule and `GATE_CYCLE_HELP` not at all; the RUNBOOK did not
  state it. The user ruled AC1 reviewed, not tested.
- **Cycle 1237 (no RED: docs only):** `843142ad`, one shared sentence on both `--cycle` help texts (the filing verbs,
  which take no `--release`, name `--cycle` only), a RUNBOOK paragraph and a CHANGELOG bullet. The refusal test
  passed 55/55.
- **Cycle 1238, VERIFY:** APPROVE, two RUNBOOK notes, both picked by the user.
- **Cycle 1239, FIX:** `df469cbd`, a run given `--cycle` or `context.cycleId` never asks the board, and
  `context.cycleId` is named as a way through.
