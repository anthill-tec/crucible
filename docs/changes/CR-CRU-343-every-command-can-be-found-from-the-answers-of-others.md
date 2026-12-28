# CR-CRU-343 — every command can be found from the answers of others

**Status:** FILED 2026-12-28 · a deviation from the agreed contract, found by the user, 2026-12-28
**Type:** fix
**Depends on:** CR-CRU-323, CR-CRU-324, CR-CRU-327, CR-CRU-328, CR-CRU-341
**Release:** 1.1.0, wave 13
**Points:** 5
**Design reference:** `docs/research/PRD-crucible-v2.md` §2 (the clients speak AXI: each answer's `help[]` says what to do next); `clients/STATUS-CONTRACT.md`

## Context

The clients always speak AXI with agents: an agent reads each answer's `help[]` and learns from it what it can do next, with no other instruction. The commands added by CR-CRU-323 to
CR-CRU-328 don't keep to that. Measured 2026-12-28, over the 55 commands of a client:

- **17 are named by no answer:** `session-start`, `session-state`, `session-spend`, `session-end`, `orchestrator-event`, `quota`, `activity`, `integration`, `bdd`, `pre-merge-gate`,
  `plan-backfill`, `landings`, `release-remove`, `release-notes`, `gate-run`, `gate-respond`, `gate-report`;
- `register`, the first thing an agent runs, names only `test`;
- the session commands' own answers name the server's addresses (`POST /api/v2/sessions/state …`), which an agent has no business calling, and not the command that does it.

So agents that work for an hour report nothing, and the board shows them as lost.

## Scope

- **Every command is named by the answer of at least one other,** where it is the next thing a caller is likely to need, as a command that can be run as it stands with its own ids filled
  in. An agent that starts from the home view reaches each of them.
- **Reporting is offered where it is due:** after `register`, after a run, a check or a gate, and by each session command, the next report is named: working, blocked, spend, end.
- **The home view tells a caller about itself:** given its id, its open session, its last reported state and spend, and how long it has been silent.
- **An agent that has gone quiet is told so** by the next answer it gets: a warning with how long, when the board will take it for lost, and the command that says it is at work.
- **An answer to a client names commands, not the server's addresses.** The server's own answers keep theirs for those who call it.
- **Help stays short:** no answer grows by more than two lines, and none repeats what the caller has just done.

- **Two hints that mislead,** found in CR-CRU-341: when the board is busy the client says to check that it is running, though it was reached; and a run refused for want of its cycle is told to `register`,
  which an agent reported by a dispatcher doesn't need. Each says what helps.

## Acceptance criteria

- **AC1:** a test walks the answers from the home view, on all seven clients, and reaches every command; a command added later that nothing names fails it;
- **AC2:** a session can be reported from start to end by an agent that follows `help[]` alone;
- **AC3:** an agent silent past the board's first threshold is warned by its next answer, with a command that puts it right, and one that reports in time is never warned;
- **AC4:** no `help[]` or `error` a client prints tells its caller to call a server address;
- **AC5:** the envelopes' form and their other fields are as they were.

## Non-goals

- new commands or fields; the agents' definitions and the skills, which are Model B's; a dispatcher's own form of these (1.2.0).
