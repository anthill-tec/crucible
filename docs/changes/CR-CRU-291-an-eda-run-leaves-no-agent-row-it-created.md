# CR-CRU-291 — an eda run leaves no agent row it created

**Status:** COMPLETED (shipped 2026-12-04 on develop) · filed from CR-CRU-287's gap analysis (ruling R2), 2026-12-03 · revised after gap analysis,
2026-12-04 (rulings R1(a), R2(a))
**Type:** fix
**Priority:** low. The leftover row is pruned once it falls silent, but until then it is a ghost registration the
board shows as a live agent.
**Depends on:** CR-CRU-287
**Labels:** clients, eda, rust, agents, lifecycle
**Design reference:** CR-CRU-287's gap analysis (`test-reports/work/reports/cr287-gap-report.md`, item 2); CR-CRU-056
(the gated identity and its anti-ghost cleanup)

## Context

The six gated clients (bun, python, rust, mvn, arduino and go) open a run's agent identity with a heartbeat. At the
close they remove it, and only when that heartbeat created it (`GatedRunIdentity.should_remove`). CR-CRU-287 proves
this for every one of them.

eda's run verbs (`test`, `regression`, `unit`, `module`, `integration`, `e2e`, `bdd`) open no gated identity, by
design (`eda-crucible.py:3795`). They still post progress heartbeats (`narration_poster` with no identity), so the
following happens:

- a heartbeat creates the agent row when it does not exist (`handleAgentTouch`, `src/v2.ts:809-848`);
- the run's ingest is then accepted, because a live registered caller is required (`requireRegisteredCaller`,
  `src/v2.ts:338`) and the heartbeat just made one;
- nothing removes that row afterwards.

Measured in CR-287's gap analysis: with the board answering every heartbeat `changed: true`, each eda run verb posted
2 heartbeats and no unregister. rust's `docker-e2e-gate` does the same: it narrates, opens no identity, and removes
nothing.

### Gap analysis (2026-12-04)

The orchestrator drove the real eda client against a real throwaway board behind a recording proxy
(`test-reports/work/scratch/cr291_agent_row_probe.py`; report `test-reports/work/reports/cr291-gap-report.md`). The
baseline is the ownership census, 654 passed and 0 failed.

With a `--agent` the board has never seen, `test`, `unit`, `integration`, `regression`, `e2e` and `pre-merge-gate`
all do the same thing:

1. `POST /api/v2/runs/start` is refused with 409 (not registered). The run loses its live stream and falls back to a
   single-shot ingest, with the warning `run-lifecycle-unavailable`.
2. The progress heartbeat creates the agent row (`changed: true`).
3. The ingest is accepted, because the heartbeat just registered the agent.
4. The row is left behind.

So a fresh agent costs the run its stream as well as leaving a ghost row. With an agent registered first, the run
streams and its row is kept, which is correct. `module`, `bdd`, `check` and `gate-run` refused before posting
anything on the fixture.

The six gated clients avoid both problems with the shared `gated_run` bracket (`clients/_crucible_axi.py`):

- it opens the identity with a role-optional heartbeat before `runs/start`;
- at close it removes the identity only when that heartbeat created it;
- it traps SIGINT and SIGTERM for the whole bracket;
- a run refused before the bracket opens posts nothing.

rust's `smoke-test` enters the bracket; its `docker-e2e-gate` (`_smoke_test`) does not.

### Rulings

- **R1 (a):** eda's run verbs and its `pre-merge-gate` enter the shared `gated_run` bracket, after their refusals,
  as the other six clients do. The narration observes the bracket's identity.
- **R2 (a):** rust's `docker-e2e-gate` enters the same bracket, after its refusals, as `smoke-test` does.

## Scope

### §S1 — eda

- Every eda verb that opens a run enters `gated_run` with the client's own `_open_gate_identity` and
  `_close_gate_identity` delegators, after every refusal that comes before the run: `test`, `unit`, `module`,
  `integration`, `e2e`, `regression`, `bdd` and `pre-merge-gate`. A refused run still posts nothing.
- The bracket covers every run the verb opens, whatever runs it: a pytest entry (`_run_pytest`), a gate script
  entry (`_run_gate`) or an ngspice deck (`_run_deck`). Each run's narration observes the bracket's identity
  (`narration_poster(..., identity)`).
- `--cycle` binds the identity as it does for the other six clients.

### §S2 — rust `docker-e2e-gate`

- `_smoke_test` wraps `_smoke_run` in `gated_run`, after its refusals, as `smoke-test` does, and hands it the identity.

### §S3 — the census

- The ownership census (`tests/client/integration/test_every_run_names_the_board_events_it_filed.py`) drops
  `NO_GATED_IDENTITY` and its rust comment. eda's `test` joins the created-identity case.

## Acceptance criteria

- **AC1 — a fresh agent streams and leaves nothing.** On a real board, an eda `test` with a `--agent` the board has
  never seen:
  - opens its identity before `runs/start`;
  - streams (`runs/start` accepted, no `run-lifecycle-unavailable` warning);
  - files its run;
  - removes the agent row it created. The board lists no row for that agent afterwards.
- **AC2 — a registered agent is kept.** The same run with the agent registered first leaves its row, with no
  unregister posted.
- **AC3 — every eda run verb and the gate.** `unit`, `module`, `integration`, `e2e`, `regression`, `bdd` and
  `pre-merge-gate` behave as AC1 and AC2, wherever the fixture can drive them. A gate removes the identity once, at
  its end, not between suites.
- **AC4 — refused runs still post nothing.** An eda run refused before it runs posts no heartbeat, no unregister and
  no run.
- **AC5 — rust `docker-e2e-gate`.** It opens and closes its identity as `smoke-test` does: removed only when it
  created it, and nothing posted when it is refused.
- **AC6 — the census has no exemption.** The ownership census drives eda's `test` in the created-identity case and
  names no client or verb as exempt. It passes.
- **AC7 — signals.** A SIGTERM during an eda run aborts the open run and removes the identity it created, as for the
  other six.

## Non-goals

- Refusing an unregistered `--agent`: the fleet accepts it and cleans up.
- The board's heartbeat route, which keeps creating a row for an unknown agent.
- eda's `check` and `gate-run`, which open no run and post no progress heartbeat.

## Estimated size

3 points (gap analysis: eda's run path and gate, rust's one verb, the census, real-board tests).

## Close-out (2026-12-04)

Plan 304.

- **Gap analysis:** done by the orchestrator, driving the real eda client against a real board
  (`test-reports/work/reports/cr291-gap-report.md`). It found a second defect besides the ghost row: a fresh
  agent's stream was refused. The user ruled R1(a) and R2(a); spec `9eb5f994`.
- **Cycle 1147, red-green, eda:**
  - RED `9f2f353a`: a real-board module for every run verb and the gate, fresh and registered, plus refusals and
    SIGTERM; the census lost eda's exemption.
  - GREEN stopped on two older tests that still exempted eda. The orchestrator approved removing those exemptions,
    and GREEN2 committed `3a845157` (tests), `72f851c8` (fix) and `0c9584c3` (CHANGELOG).
  - The gate's milestone is now posted inside its bracket (`record_gate_outcome_in_bracket`), so the identity is
    removed once, after it.
- **Cycle 1148, red-green, rust:**
  - RED `1f1e94bb`. It also migrated the help-line test, which had asserted that `docker-e2e-gate` opens no identity
    (approved).
  - GREEN `6422046b`: `_smoke_test` enters `gated_run` after its refusals, and `--cycle` uses the gated wording.
  - Docstring `2e0aad37`; CHANGELOG `52c19e1d`.
- **Cycle 1149, VERIFY:** APPROVE. AC1–AC7 are met, and the gap probe now shows a fresh agent streaming and leaving
  no row. The user picked S1, S2 and N1.
- **Cycle 1150, FIX:**
  - `5aefe6e1`: a gate-script entry and an ngspice deck, each with a fresh agent, proven able to fail.
  - `b6da07ab`: two docstrings.
- **Pre-merge gate (cycle 1150):** 17,383 passed and 0 failed, in 28m42s (bun 5,408, python unit 4,386, python
  integration 7,589).
- **Not changed (reported):**
  - A gate's check and drc stages still file before the bracket opens. With a fresh agent, a failing stage's record
    is probably refused.
  - A fresh eda agent gets no `no-cycle` warning, because the attribution check runs before the bracket.
  - `clients/_crucible_axi.py` grew from 9,272 to 9,316 lines, against CR-261's 9,120 ceiling.
