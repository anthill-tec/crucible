# CR-CRU-329 — the Timeline tab draws every agent's work along one timeline

**Status:** FILED 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19) · split and approved 2026-12-28 · Pre-review: none
**Type:** feature
**Depends on:** CR-CRU-323, CR-CRU-324, CR-CRU-328
**Release:** 1.1.0, wave 13
**Points:** 8
**Design reference:** storyboard F32 (APPROVED 2026-12-19), as the DN's "Rulings of 2026-12-28" revise it; Model B #1876

## Context

Model B #1876 asks for a timeline to navigate by. The user wants to see what the agents did across time, not only test runs, and to scroll back
through it without end. The curves between the lanes and a moment's detail are CR-CRU-338; replay is CR-CRU-339.

## Scope

- **One read answers a stretch of time** of the project, from what the board holds: its sessions, runs, cycles, merges, orchestrator events and
  messages, each with its time, its CR where it has one, and its lane. It looks them up by time, and answers no stretch longer than 31 days. No new
  table is added.
- **The read sits behind a small data layer** (the user, 2026-12-28), so that another database can stand in for SQLite later without a change to the
  route or the page. The layer is an interface whose answers are awaited; it takes and gives the board's own types, with no database handle, row or SQL
  crossing it. SQLite is its one implementation. Its queries are standard SQL: nothing only SQLite has, and a test refuses what isn't.
- **A workspace tab, Timeline,** beside Roadmap and Workflow. The project's tabs stand in two labelled groups (storyboard F44, A, APPROVED 2026-12-28):
  *work* (Roadmap, Workflow, Timeline) and *tests* (Runs, Coverage, Compile, BDD). Every tab keeps its address and stays one click away.
- **Lanes.** One lane per role, and one per orchestrator. Its sessions stand end to end, and those that overlap on rows of their own. A run whose
  agent reported no session stands on its role's lane when the board knows the role, and otherwise on one lane for the unknown.
- **On a lane:**
  - each session from start to end, saying whether it is running, done, abandoned or of unknown end, and the idle spells between them;
  - every kind of run, by its outcome; reported state changes; orchestrator events; messages;
  - the session's spend as a rising area against its cap, red once over, never stopped. Where the reports are no longer kept it is one straight
    rise. A session of unknown cost draws no area and says so.
- **The lane's label,** pinned, gives its role and the spend and caps of the sessions shown, by CR-CRU-328's one cost rule.
- **Across the lanes:** where each cycle starts and ends, and where each CR merged.
- **Endless scroll, bounded zoom.** The view scrolls sideways to any time, past any CR's edges, loading what it comes to. It zooms from minutes to 31
  days. It says where the records begin, and where a kind of record no longer reaches.
- **Shortcuts** fit the view to a CR, a wave or a release, by the chips the Indices tab has. It opens on the CR in progress, or on the latest wave
  when nothing runs.
- **Live.** While the view reaches now it follows now, and new records appear without a reload; scrolled away, it stays put and offers the way back.
- **Dense stretches.** Marks that would lie on top of each other are drawn as one that says how many it holds and shows the worst outcome among them.
- **By keyboard and to a screen reader** the view scrolls, zooms and reaches every mark, and each mark says what it is and when.

## Acceptance criteria

- **AC1:** for any stretch, the read and the tab give every session, run, state change, cycle, merge, orchestrator event and message the board holds
  of it, at its own time and on its own lane, matching the records;
- **AC2:** the view scrolls past a CR's edges in both directions, zooms, and fits a CR, a wave or a release, with the labels pinned;
- **AC3:** a lane's spend reads as the card and the indices read it, against its caps, and what is unknown reads unknown;
- **AC4:** while it reaches now the view follows it live; scrolled away, it stays where the reader left it;
- **AC5:** with a busy release's records on show, opening, scrolling and zooming hold no main-thread task over 250 ms (CR-CRU-235's bar);
- **AC6:** the timeline's route reaches the records only through that layer, a stand-in for it serves the route unchanged, and its SQL is standard;
- **AC7:** the project's tabs stand in the two groups, each named to the eye and to a screen reader, on every band.

## Non-goals

- the curves between lanes, the scrub, and what a click opens (CR-CRU-338); replay (CR-CRU-339);
- moving the board's other storage behind the layer, or adding another database;
- the phone and tablet bands, which don't offer the tab; work nobody reports, tool calls included; a summary by day or week.
