# CR-CRU-291 — an eda run leaves no agent row it created

**Status:** PENDING · filed from CR-CRU-287's gap analysis (ruling R2), 2026-12-03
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

## Open, for gap analysis

- Should eda's run verbs enter the shared `gated_run` bracket like the other six? Or should their narration observe
  an identity and remove only what it created?
- Should an eda run refuse an unregistered `--agent` outright instead? Its help says "Registered agent id …
  REQUIRED", yet the narration registers it implicitly.
- Does rust's `docker-e2e-gate` share the fix?
- Once fixed, CR-287's ownership test drops its exemptions.

## Acceptance criteria

To be written at gap analysis.

## Estimated size

2 points, to be confirmed at gap analysis.
