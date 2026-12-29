# CR-CRU-355 — a project tells its topology, and no role is named in the code

**Status:** FILED 2026-12-29 · step 5 of 6 of the event record · in 1.2.0 whole, by the user (Genesis's register Q10, #3523); its technical rulings are Genesis's (#3511)
**Type:** feature
**Depends on:** CR-CRU-351
**Release:** 1.2.0, wave 14
**Points:** 8, a first guess, to be scored at its gap analysis
**Design reference:** `docs/research/DN-crucible-event-layer.md` §2 (7), §8, §10, and *Ruled by Genesis*; `docs/CONTRACT-dispatcher-and-crucible.md`

## Context

`docs/research/DN-crucible-event-layer.md` says why: what happens in a workflow reaches the board in pieces, by addresses, forms and tables of its own for each, and nothing can be sent twice safely. This is step 5 of six.

## Scope

- **A project's roles and who answers to whom** are sent as a tree by one command, kept with their history, and gone by. The first templates are solo and multi-track, by Model B's definitions.
- **Any word is a role,** AUDIT among them, on every path that takes one, in all seven clients and in the report's form.
- **What goes by a role's name today goes by what it does:** who may plan and close, who is never taken for lost, who must work in a cycle, whose word counts criteria, how spend is split.
- **A project that sends none** reads as it does today.

## Acceptance criteria

- **AC1:** case 7 of the contract: another topology stands on the Timeline in its own lanes, by its own names, grouped as its tree has it;
- **AC2:** a role no one has heard of can be reported by every client, and has its cost read apart;
- **AC3:** no role but the orchestrator has a meaning by its name anywhere in the code;
- **AC4:** a change of topology is journalled, and older work stays where it was;
- **AC5:** a project without a topology looks the same as before..

## Non-goals

Replaying events; keeping anything longer than today (the user, Q11); another database; a word of a prompt, an answer or a message; acting on anything.
