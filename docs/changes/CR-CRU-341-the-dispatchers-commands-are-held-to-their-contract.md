# CR-CRU-341 — the dispatcher's commands are held to their contract

**Status:** FILED 2026-12-28 · the release ruled by the user, 2026-12-28
**Type:** test
**Depends on:** CR-CRU-323, CR-CRU-324, CR-CRU-327
**Release:** 1.1.0, wave 13
**Points:** 2
**Design reference:** the contract between the dispatcher and Crucible, §5, §6 and §9

## Context

Model B builds a dispatcher that starts agents and reports for them, and it will rely on the client's commands as they are in 1.1.0. Each side tests alone against the
contract, so Crucible needs a stand-in for the dispatcher that fails when a change breaks what was promised.

## Scope

- **A stand-in dispatcher** in the test suite runs the client's own commands, as the contract asks, against a scratch board. It never calls the server itself, and none of the
  agents it reports has registered.
- **The contract's six cases of today:** two agents of one role on different tools with one of another role, at once; an agent blocked and working again; one killed half-way; a test
  run handed on for an agent; the board stopped for a minute; an agent told nothing of Crucible.
- **The commands' form:** each command of the contract's table takes the fields it lists, answers as it says, and refuses what it says it refuses, with a reason.
- **What the contract warns of is true:** a start or a run sent twice, a report made late, and a role outside the list do what its §6 says. When a later release changes one,
  its test changes with the contract.
- **An example of each command,** with its answer and of each refusal, is written by the tests to a file that can be given to Model B.

## Acceptance criteria

- **AC1:** the six cases pass through the commands alone, and the board shows what the contract says for each;
- **AC2:** every command and field of the contract's table is tried, and a change to one fails a test that names the contract;
- **AC3:** the file of examples is made from real calls, and holds no project's own data.

## Non-goals

- a change to the clients or the server: a fault found is brought to the user; the topology, groups and exchanges between agents (1.2.0); the dispatcher itself.
