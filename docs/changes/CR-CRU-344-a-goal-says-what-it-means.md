# CR-CRU-344 — a goal says what it means

**Status:** COMPLETED 2027-01-02 · 5 of 5 criteria met; the first review's three faults mended in the fix cycle (the board's printed lines give a value as the clients do; Escape leaves the focus where the reader took it; a card closes when a redraw takes its goal away). Left as they are: both reviews' small remarks; for a later SCRUM: `release-start` with an odd label and no commit prints a line that doesn't run · approved 2027-01-01 (user, at its gap analysis) · FILED 2026-12-28 · the look approved and the release ruled by the user, 2026-12-28
**Type:** feature
**Depends on:** CR-CRU-325, CR-CRU-328, CR-CRU-343
**Release:** 1.1.0, wave 13
**Points:** 5 (user, 2027-01-01; first 3)
**Pre-review:** none — the user's ruling, 2026-12-16
**Design reference:** storyboard F31, its part *A goal says what it means* (APPROVED 2026-12-28)

## Context

Since CR-CRU-325 a CR names the goal it serves, and the Roadmap's table shows that name. The board holds only the short name, so the page can say no more: with the mouse on
*at-a-glance* it repeats *at-a-glance*. What the goals mean stands in the project's architecture document, where a reader of the board doesn't see it.

## Scope

- **A project registers its goals:** each with its id, its promise in one sentence, and what belongs under it. They can be changed and withdrawn. Each change is journalled with its author
  and time. One command of the client does it, `goal`, on all seven clients, and the answers of `cr-plan` and of the queue lead to it: alone it lists the project's goals, with an id it reads one, with a promise it registers or changes it, and it withdraws one.
  - Registering, changing and withdrawing are the orchestrator's, under its own registered id, as a CR's goal is; reading is anyone's.
  - A promise holds up to 200 characters, what belongs under it up to 400; longer, empty or of more than one line is refused, never cut. An id is the word a CR's goal names, as it is written, and never changes.
  - Withdrawn, a goal stays on its CRs and its card says *withdrawn*; registered again, it stands again. Nothing is deleted.
  - Sent again as it stands, a registration changes nothing and journals nothing, and says so.
- **A click on a goal opens its card** in the Roadmap's table: its name, its promise, what belongs under it, and how much of the release on show serves it, in CRs, points and points
  merged. So do Enter and a tap. Esc, a click elsewhere and a second click close it, and one is open at a time.
- **With the mouse on a goal,** before any click, its promise is shown in one line, in place of its name again.
- **The same wherever a goal is named:** *Work by goal* on the Indices tab opens the same card.
- **A goal nobody registered** still stands on its CRs, and its card says *no summary for this goal*. A CR is never refused for its goal.

## Acceptance criteria

- **AC1:** a goal's promise and what belongs under it are registered, changed, withdrawn and read back through every client, and each change is journalled with its author and time;
- **AC2:** in the Roadmap's table and in *Work by goal*, the card opens by pointer, by keyboard and by touch, closes as said, keeps the focus where it was, and is read by a screen reader;
- **AC3:** the card's figures are those of the queue for the release on show;
- **AC4:** a goal with no summary says so, and with the mouse on any goal its name is never merely repeated;
- **AC5:** an agent that follows `help[]` from the queue or from `cr-plan` reaches the command; every line of it runs as printed, and its refusals carry `error` and `resend`, as every command's do (CR-CRU-343).

## Non-goals

- goals across projects; judging whether a CR names the right goal; reading the goals out of the architecture document.
