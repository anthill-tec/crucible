# CR-CRU-294 — an orchestrator stays registered and closes its own CR

**Status:** COMPLETED (shipped 2026-12-05 on develop) · filed 2026-12-05 on the user's rulings (gap analysis
`test-reports/work/reports/gaps-20261204-report.md` §4 and §5; probe `test-reports/work/scratch/cr294_binding_probe.py`,
rows `test-reports/work/reports/cr294-probe.jsonl`)
**Type:** fix
**Priority:** high. Every CR's close hits it, and the workflow rule "the orchestrator is registered from bootstrap to
shutdown" has no mechanism behind it.
**Depends on:** none
**Labels:** board, agents, liveness, workflow
**Design reference:** CR-CRU-056 (cycle bindings, the stale-binding refusal); the liveness rule (`LivenessConfig`,
`livenessOf`); the 0.5.0 release-notes draft for Model B, §2 and §8

## Context

A session's orchestrator registers at bootstrap and is meant to stay registered until shutdown. Two board rules break
that in practice. CR-CRU-292's own close hit both.

### Gap analysis (2026-12-05)

The orchestrator drove a real throwaway board through what it does in every CR:

- **The binding.** The pre-merge gate's opening heartbeat carries the gate's `--cycle`, so the board binds the
  orchestrator to that cycle.
  - After `cycle-done`, a `cr-merged` milestone from the orchestrator is refused 409 "bound cycle … is done". After
    the plan closes, it is refused "bound cycle … is in closed plan …".
  - Re-registering does not clear the binding. Only unregister and then register do.
  - So `cr-close` (PATCH the plan closed, then POST the milestone) half-completes: the plan closes and the milestone
    is refused.
  - The client already carries a `cr-merged-not-recorded` warning whose remedy is unregister, register, milestone.
- **The drop.** The board prunes any agent silent for longer than the project's prune window (`t3_ms`, by default
  one hour). An orchestrator whose agents run for over an hour without an orchestrator board write is deleted, and
  its next verb is refused 409 "not registered". This happened three times during CR-CRU-292.

### Rulings (user, 2026-12-05)

- `cr-close` must not be refused by the orchestrator's own binding. **R1 (a):** finishing a cycle (done, or its plan
  closed) clears every agent's binding to it.
- **R2 (a):** an agent registered with role ORCHESTRATOR is never pruned for silence. It stays registered until it
  unregisters.

## Scope

### §S1 — finishing a cycle clears bindings to it (board)

- When a cycle becomes done, or its plan is closed (or aborted), the board clears every agent's binding to that
  cycle. Each agent's registration, role and liveness are otherwise untouched.
- A cycle that **fails** while its plan stays open keeps its agents' bindings, so its work cannot silently land
  elsewhere. Closing the plan frees them. *(Amended before GREEN, 2026-12-05, user ruling.)*
- The stale-binding refusal for a still-bound agent is unchanged where it can still occur, for example a binding to
  a cycle that was skipped. The refusal is not weakened. The binding simply no longer outlives the cycle.
- `cr-close` (the plan PATCH, then the `cr-merged` milestone) succeeds for an orchestrator that was bound to the
  plan's last cycle.
- The client's `cr-merged-not-recorded` remedy steps no longer tell the orchestrator to unregister and register: the
  step is no longer needed.

### §S2 — an orchestrator is never pruned for silence (board)

- An agent whose registered role is ORCHESTRATOR is never deleted for silence. Its liveness may still read stale or
  tombstoned, as the board shows today, and it stays registered until it unregisters.
- Every other role keeps today's prune rule.

## Acceptance criteria

- **AC1:** an agent bound to a cycle is unbound when that cycle becomes done, and when its plan is closed or
  aborted. A run it then ingests is stored unattributed, or under an explicit `--cycle`, and is not refused as stale.
- **AC2:** on a real board, the orchestrator's sequence completes with no unregister: register, plan-file,
  cycle-activate, the gate's binding heartbeat, cycle-done, `cr-close`. The plan closes and the `cr-merged` milestone
  is stored.
- **AC3:** an ORCHESTRATOR silent past the project's prune window is still registered, and its next verb succeeds.
  A RED (or any non-orchestrator) agent silent past the window is pruned as today.
- **AC4:** the client's `cr-merged-not-recorded` remedy names no unregister or register step.
- **AC5:** the stale-binding refusal still refuses a run bound to a cycle that is no longer active and was not
  finished by done, close or abort (if such a state exists). The tests test the behaviour, not a pinned message.
- **AC6 (amended after VERIFY, 2026-12-05, user ruling):** on upgrade, the board clears bindings that it stored
  before this change to a cycle that is done, or whose plan is closed or aborted. A binding to a failed cycle of an
  open plan is kept.

## Non-goals

- Changing who binds: the gate still binds its identity to `--cycle` (R1 (c) was not chosen).
- A keepalive verb (R2 (b) was not chosen).
- Changing the liveness display.

## Estimated size

3 points.

## Close-out (2026-12-05)

Plan 306.

- **Gap analysis:** done by the orchestrator on a real throwaway board
  (`test-reports/work/scratch/cr294_binding_probe.py`). It confirmed both gaps:
  - the gate's binding makes the board refuse the orchestrator's `cr-merged` after `cycle-done` or the plan close,
    and only unregister then register clears it;
  - an agent silent past `t3_ms` (default 1 h) is pruned and its next verb is refused.

  The user ruled R1 (a) and R2 (a).
- **Cycle 1156, board:**
  - RED `ce180b0`. The user ruled that a failed cycle keeps its bindings (`6595efc7`).
  - GREEN stopped on one unmigrated test; the orchestrator ruled it be moved to a failed cycle.
  - GREEN2 committed `cd747146`, `d3afe663` and `21b1b633`.
- **Cycle 1157, client:**
  - RED `fda9a92f`: the orchestrator's whole sequence on a real board, proven to fail on the pre-1156 board.
  - GREEN `9f995334` and `457e073a`: the close's remedy is to post the marker again.
- **Cycle 1158, VERIFY:** APPROVE. The gap probe stored the milestone with no unregister, and the orchestrator
  survived the prune window. The user picked S1, S2, N1, N3 and N4. AC6 was added after VERIFY (`7a408b03`).
- **Cycle 1159, FIX:**
  - FIX and FIX2 stopped on the version-25 pins in the playwright-codec migration test. The orchestrator ruled they
    compare to `SCHEMA_VERSION`, and the test that only pinned a version was deleted.
  - FIX3 committed `a33860a5`, `6a14e649` and `d66861e2`: the event and unregister tests, and the upgrade
    migration that clears bindings to finished cycles.
- **Pre-merge gate (cycle 1159):** 17,883 passed and 0 failed, in 29m55s (bun 5,485, python unit 4,560, python
  integration 7,838).
- **Noted, not changed:**
  - the settings label "removed after 1h" is now wrong for orchestrators (N2; the liveness display is a non-goal);
  - an orchestrator that never unregisters, such as a crashed session, now stays on the board as tombstoned.
