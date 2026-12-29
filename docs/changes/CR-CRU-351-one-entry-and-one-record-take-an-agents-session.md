# CR-CRU-351 — one entry and one record take an agent's session

**Status:** FILED 2026-12-29 · step 1 of 6 of the event record · in 1.2.0 whole, by the user (Genesis's register Q10, #3523); its technical rulings are Genesis's (#3511)
**Type:** feature
**Depends on:** CR-CRU-343
**Release:** 1.2.0, wave 14
**Points:** 8, a first guess, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-event-layer.md` §3, §4, §5 (sessions), §6, §8, and *Ruled by Genesis*; `docs/CONTRACT-dispatcher-and-crucible.md`

## Context

`docs/research/DN-crucible-event-layer.md` says why: what happens in a workflow reaches the board in pieces, by addresses, forms and tables of its own for each, and nothing can be sent twice safely. This is step 1 of six.

## Scope

- **One entry** takes an event or a list of them, whole or not at all; each error names its place in the list. A kind the board doesn't support is refused, and nothing unvalidated is stored.
- **One ordered record,** behind the awaited data layer, in standard SQL: an event is kept as it was reported and never changed. It carries its source and the source's own id, when it happened, when it arrived, and the board's commit number, which never goes back.
- **Sessions are built from it,** and only from it: today's addresses write the same events, and nobody has to change.
- **The client's part, moved forward:** an optional id for a report, the time it happened, and a session's id of the caller's own, on the session commands. A call without them works as today.
- **Measured first:** writes a second, their delay and their contention with twenty projects of three tracks. The user sees the figures before the next step starts.

## Acceptance criteria

- **AC1:** the same report sent twice with its id is there once, whatever became of the first answer; without an id it is as today;
- **AC2:** a state or a spend reported late stands at the time it happened, and an older spend never lowers a newer total;
- **AC3:** every view and read of sessions gives the same as before, on a copy of a real board;
- **AC4:** a list with one bad event stores nothing and names it;
- **AC5:** older sessions read as they did, and no event is made up for them..

## Non-goals

Replaying events; keeping anything longer than today (the user, Q11); another database; a word of a prompt, an answer or a message; acting on anything.
