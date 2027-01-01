# CR-CRU-343 — every command can be found from the answers of others

**Status:** COMPLETED 2027-01-01 · 7 of 7 criteria met; the first review's seven faults and the second's one (a refused close led round in a circle) mended in the fix cycle, and what the gate found beside them (a run that was not filed offered what comes after one; a refusal without its reason; a project's `.env` that could be read half written). Left as they are: the small remarks of both reviews; for a later SCRUM: no command reads back an orchestrator's event, a proposed release with no CR, or a gate's report; python and rust lose the results of a run whose start the board was too busy to take; several runs at once under one agent id are not all stored, each saying so · approved 2026-12-29 (the user, `resend` included) · filed 2026-12-28, a deviation from the agreed contract, found by the user · design points ruled by Genesis, his delegate (Sandesh #3452) · gap analysis 2026-12-29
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
- **One writer for a session.** `session-start` is offered only when the board confirms that the agent has no open session; when the board can't say, it isn't offered. With `CRUCIBLE_SESSION_WRITER=dispatcher` in its environment the client prints no hint to report
  and no warning of silence, since a dispatcher reports for that agent. The variable is advice, never authority, and leaves test runs as they are.
- **Reporting is offered where it is due:** after `register`, after a run, a check or a gate, and by each session command, the next report is named: working, blocked, spend, end.
- **The home view tells a caller about itself:** given its id, its open session, its last reported state and spend, and how long it has been silent.
- **An agent that has gone quiet is told so,** from half the time after which the board takes its session for lost (150 s by default), counted from the session's last activity, by the next answer it gets: a warning with how long, when the board will take it for lost, and the command that says it is at work.
- **An answer to a client names commands, not the server's addresses.** The server's own answers keep theirs for those who call it.
- **Help stays short:** no answer grows by more than two lines, and none repeats what the caller has just done.

- **A refused answer says whether to send again:** a field `resend` beside `error`: `yes` when it never arrived or the board was busy and kept nothing, `no` when the call was wrong or was refused, `check` when the answer was lost or timed out, so that it may have
  arrived. The words of `error` stay as they are.
- **The contract follows** (`docs/CONTRACT-dispatcher-and-crucible.md`): the variable (§2, §5), `resend` (§5, §6), and Genesis's limits: §6 limits §4's point 11, with no blanket replay; a start that may still arrive is noted as uncertain and not started again; cases 1 to 6 are
  evidence for Crucible's side only. `docs/dispatcher-command-examples.md` is made anew, and `docs/architecture.md` says what changed.
- **Two hints that mislead,** found in CR-CRU-341: when the board is busy the client says to check that it is running, though it was reached; and a run refused for want of its cycle is told to `register`,
  which an agent reported by a dispatcher doesn't need. Each says what helps.

## Acceptance criteria

- **AC1:** a test walks the answers from the home view, on all seven clients, and reaches every command; a command added later that nothing names fails it;
- **AC2:** a session can be reported from start to end by an agent that follows `help[]` alone;
- **AC3:** an agent whose session was silent for half the time to be taken for lost is warned by its next answer, with a command that puts it right, and one that reports in time is never warned;
- **AC4:** no `help[]` or `error` a client prints tells its caller to call a server address;
- **AC5:** the envelopes' form and their other fields are as they were, but for `resend`;
- **AC6:** every refused answer of all seven clients carries `resend`, true to what happened: never arrived, busy, wrong call, refused, answer lost, timed out; an accepted one doesn't carry it;
- **AC7:** with the variable set, no answer offers a session report or warns of silence, and `session-start` is never offered to an agent with an open session, or when the board can't say.

## Non-goals

- new commands, or fields but `resend`; the agents' definitions and the skills, which are Model B's; a dispatcher's own form of these (1.2.0).
