# CR-CRU-342 — the agent card says what is unknown, and cuts no word

**Status:** COMPLETED 2026-12-30 · approved by the user 2026-12-29, filed 2026-12-28 from his reading of the board · 5 of 5 criteria met; the review's three faults mended in a fix cycle, and a fourth found beside them (a page whose clock runs ahead of the board's). Left as they are: the Indices cards' plain *unknown* (the user), and three small remarks of the second review (`thresholdAsks` asks twice at each move between projects, each threshold waits on its own while the board is down, an id of over 47 letters with no hyphen breaks within a word)
**Type:** fix
**Depends on:** CR-CRU-326
**Release:** 1.1.0, wave 13
**Points:** 3
**Design reference:** storyboard F27, its part *The card says what is unknown, and cuts no word* (APPROVED 2026-12-29), which is the contract for the look

## Context

The user asked what "unknown" on the orchestrator's card meant. It stood there twice, once for its state and once for its spend, and neither said which. The first was cut to
"unkno…". The same card said the orchestrator had died seven minutes before, while it was at work.

## Scope

- **What is unknown is named:** *state unknown*, *spend unknown*, on the card, in its opened form, and wherever else a bare *unknown* stands for a figure or a state.
- **No word is cut.** On the compact card a word is whole or isn't there. The model gives way first, then the time so far; state, role, cycle or CR, and spend always stay. What was left out is in the opened card, and so are the agent's total running time
  and its longer message.
- **The button that opens the card** says *show the whole session* with the mouse on it.
- **An orchestrator with an open session is never shown as died,** however long it is quiet, as its session already isn't abandoned for silence. The card says when it was last heard.
  It reads *quiet for 7m*, on the card, in the count of agents online and in the agents' read. Its unfinished runs are closed for silence as before.
- **What an agent said last** is called that. Today a message it sent reads *last run*.
- **A quiet worker** still reads as it does: the board can't tell it from a lost one until something reports for it. Its card says *not heard for 7m* beside *abandoned*, so that the reader
  knows why.

## Acceptance criteria

- **AC1:** no card shows a bare *unknown*;
- **AC2:** at the narrowest pane and at the widest, with the longest ids, roles and models in use, no word on a card is cut;
- **AC3:** an orchestrator with an open session reads as at work or quiet, never as died, on the card, in the count of agents online and in the agents' read;
- **AC4:** the card's order, colours and opened form are otherwise as they were;
- **AC5:** a message an agent sent is never called a run, on the card or in the line the server composes for it.

## Non-goals

- telling a quiet worker from a lost one (the dispatcher, 1.2.0); the thresholds of liveness; the phone band.
