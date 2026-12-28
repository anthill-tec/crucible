# CR-CRU-341 — the dispatcher's commands are held to their contract

**Status:** COMPLETED 2026-12-28 · filed 2026-12-28 · approved by the user, 2026-12-28 (gap analysis)
**Type:** fix and test
**Depends on:** CR-CRU-323, CR-CRU-324, CR-CRU-327
**Release:** 1.1.0, wave 13
**Points:** 5 (2 when filed; `auto-ingest` was found to differ between the clients)
**Design reference:** [the contract between the dispatcher and Crucible](../CONTRACT-dispatcher-and-crucible.md), §5, §6 and §9

## Context

Model B builds a dispatcher that starts agents and reports for them, and it will rely on the client's commands as they are in 1.1.0. Each side tests alone against the
contract, so Crucible needs a stand-in for the dispatcher that fails when a change breaks what was promised.

The contract hands on a test run with `auto-ingest --agent <id> --reports <folder>`. Tried on 2026-12-28, that differs by client: Bun reads only `junit.xml`; Python, EDA and
Arduino only `TEST-*.xml`; Rust has no `--reports` and wants `--crate`; Maven has no `--reports`; Go has no `auto-ingest`. Arduino also exits 1 for a run it has filed, when that
run holds a failed test, where the others exit 0.

## Scope

- **`auto-ingest --agent <id> --reports <folder>` means the same on all seven clients.** It files the JUnit reports of the folder, named `junit.xml` or `TEST-*.xml`, as one run of that
  agent. It needs no tool of the stack, no `--crate` or module, and no registration. `--cycle` is taken as today. It exits 0 when the run is filed, whatever its tests' results, and
  non-zero when it isn't, saying why. A folder is taken whole or not at all: when one of its reports can't be read, nothing is filed and the answer names it (the user, 2026-12-28). Without `--reports` each client does what it does today, with two differences: Go, which had no such
  verb, asks for it, and Rust no longer refuses a call without `--crate` (the user, 2026-12-28) but reads its usual report, or checks the workspace when there is none.
- **A stand-in dispatcher** in the test suite runs the client's own commands, as the contract asks, against a scratch board. It never calls the server itself, and none of the
  agents it reports has registered.
- **The contract's six cases of today:** two agents of one role on different tools with one of another role, at once; an agent blocked and working again; one killed half-way; a test
  run handed on for an agent; the board stopped for a minute; an agent told nothing of Crucible.
- **The commands' form:** each command of the contract's table takes the fields it lists, answers as it says, and refuses what it says it refuses, with a reason.
- **What the contract warns of is true:** a start or a run sent twice, a report made late, and a role outside the list do what its §6 says. When a later release changes one,
  its test changes with the contract.
- **An example of each command,** with its answer and of each refusal, is written by the tests to a file that can be given to Model B.

## Acceptance criteria

- **AC1:** on all seven clients, a folder of either form of report is filed as one run with the same totals, under the agent and cycle named, and an empty folder, or one
  with a report that can't be read, is refused with a reason and files nothing;
- **AC2:** the six cases pass through the commands alone, and the board shows what the contract says for each;
- **AC3:** every command and field of the contract's table is tried, and a change to one fails a test that names the contract;
- **AC4:** the file of examples is made from real calls, and holds no project's own data.

## Non-goals

- a change to the server, or to the clients beyond `auto-ingest`: a fault found is brought to the user; the topology, groups and exchanges between agents (1.2.0); the dispatcher itself.
