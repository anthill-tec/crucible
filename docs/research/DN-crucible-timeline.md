# DN — the Timeline

**Status:** APPROVED piece by piece by the user on the storyboard, 2026-12-28. This note gathers the rulings; the pictures are the contract, and each CR's spec says what it builds.
**Pictures:** [the storyboards](../design/crucible-storyboards.html), F45 and its parts, and F44 for the tabs.
**Builds on:** DN-crucible-agent-activity (what is recorded), DN-crucible-chores (chores and SCRUM), DN-crucible-responsive-model (the bands), DN-crucible-event-layer (what 1.2.0 adds).

## 1 What it answers

Who did what, when, at what cost, who handed it to whom, and what held the work up. It reads the records and claims nothing they don't hold: what nobody reported reads unknown, and before the first record nothing is said.

## 2 Rulings

1. **One lane per role,** orchestrators first, then the roles in the order they began. The page knows no role by its name. From 1.2.0 a lane also names the predefined agent that ran; an agent with no role is named by itself.
2. **A session is its rising spend.** An unknown cost is a flat dashed box. A lost agent ends at its last report, then reads *abandoned*. A gap means that nobody of that role was at work; a pause inside a shape is empty and level.
3. **One zoom, from a whole release to five minutes.** A release is the widest view, however long it is. Sideways, the view goes on into the releases before and after.
4. **A shape is as wide as the time worked,** never stretched, so that it always agrees with the orange line. Only a very short one keeps a least width.
5. **Words that don't fit are left out,** never cut or laid over others, and no line runs through words. Of names that clash, the later stands a line lower.
6. **Many CRs at once:** up to three take a row each; more, or ones too close to tell apart, join into one shape with their figures added up, which a click or a zoom parts.
7. **The orange line** gives one moment at every level: who was at work, on what, and the spend so far. It is dragged, or moved by a day, an hour or a minute beneath the chart, the day by a calendar. The two always agree. A tick of a drag is the smallest round step the zoom can show.
8. **Every link is an arrow that points at who received it:** an agent started, its report back, a message, a question to a person and the answer. None is drawn far out, at the release's level.
9. **SCRUM is a swim lane, not a view.** It holds the orchestrators, in design and in control, with the person they answer to and the other projects they write to. They are the gate to the person: no agent asks him or her directly. For one CR it is narrowed to that CR, and time spent on something else is named *other
   work*.
10. **Other projects** have a lane each. A project on this board is a link to its Timeline at the same time; one known only through Sandesh is no link, and says why.
11. **Tracks are groups** that open and close by themselves; a closed one is a line with one shape for each CR.
12. **A chore is drawn as a CR is,** its tasks where a CR has its cycles. It has no points and names no goal.
13. **Waiting for a person is a state of its own,** named after whom it waits for. The indices keep apart the waits during which others worked and those during which nobody did: only the second held the work up.
14. **The project panel folds by itself** when the Timeline opens, and stands on the other tabs as the reader left it.
15. **On a phone and an iPad** it is the same picture with nothing left out. On a phone a lane's label stands above its lane, and a release's figures move into a list beneath the chart. Everything done by a gesture has a control as well.

## 3 Who builds what

| CR | Release | Rulings |
| --- | --- | --- |
| CR-CRU-329 | 1.1.0 | 1 to 5 |
| CR-CRU-338 | 1.1.0 | 7, 8, 10, 14 |
| CR-CRU-340 | 1.1.0 | 6, 9 (the orchestrators), 11 |
| CR-CRU-335 | 1.2.0 | 12 |
| CR-CRU-339 | 1.2.0 | replay |
| CR-CRU-345 | 1.2.0 | 15 |
| the event layer's CRs, not yet filed | 1.2.0 | 1 (the agent's name), 8 (questions to a person), 9 (the person, the SCRUM chore), 13 |

## 4 Not in it

Work that nobody reports; what a prompt, an answer or a message said; judging an agent or a model; a view across projects, which is still to be drawn.
