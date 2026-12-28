# CR-CRU-329 — the Timeline tab draws every agent's work along one timeline

**Status:** COMPLETED 2026-12-28 · filed 2026-12-19 · from `docs/research/DN-crucible-agent-activity.md` (approved 2026-12-19) · split and approved 2026-12-28 · Pre-review: none
**Type:** feature
**Depends on:** CR-CRU-323, CR-CRU-324, CR-CRU-328
**Release:** 1.1.0, wave 13
**Points:** 13
**Design reference:** storyboard F45 (APPROVED 2026-12-28), points 1 to 4, 6 to 12, 16, 17, 20 and 22 to 26; F44, option A (APPROVED 2026-12-28); Model B #1876

## Context

Model B #1876 asks for a timeline to navigate by. The user wants to see what the agents did across time, not only test runs, and to scroll back
through it without end. The links between the lanes and a moment's detail are CR-CRU-338, a group of lanes for each track is CR-CRU-340, and replay is
CR-CRU-339.

## Scope

- **One read answers a stretch of time** of the project, from what the board holds: its sessions, runs, cycles, merges, gates' outcomes,
  orchestrator events and messages, each with its time, its CR where it has one, and its lane. It looks them up by time, and answers no stretch longer than 31 days. No new
  table is added.
- **The read sits behind a small data layer** (the user, 2026-12-28), so that another database can stand in for SQLite later without a change to the
  route or the page. The layer is an interface whose answers are awaited; it takes and gives the board's own types, with no database handle, row or SQL
  crossing it. SQLite is its one implementation. Its queries are standard SQL: nothing only SQLite has, and a test refuses what isn't.
- **A workspace tab, Timeline,** beside Roadmap and Workflow. The project's tabs stand in two labelled groups (storyboard F44, A, APPROVED 2026-12-28):
  *work* (Roadmap, Workflow, Timeline) and *tests* (Runs, Coverage, Compile, BDD). Every tab keeps its address and stays one click away.
- **Lanes.** One lane per role, and one per orchestrator, open on a dashed line each, with a last lane for runs by an unknown agent when there are some. A
  run whose agent reported no session stands on its role's lane when the board knows the role. An event stands on the lane of the orchestrator that
  reported it, a track's own included. The roles stand in the order they began work, and the page knows no role by its name.
- **The label,** pinned, gives the role, its model (two are named, more are counted, and one no one gave reads *model unknown*), and its spend against its caps by CR-CRU-328's one cost rule, red with
  the word *over* past them. A line above the lanes sums up what is on show, the kinds of cost apart.
- **On a lane, a session is its rising spend,** green up to its cap and red above it, never stopped; one straight rise where its reports are no longer
  kept; a flat dashed box that says *cost unknown* when it has none. Sessions of one role that overlap stand on lines of their own.
- **Between sessions the lane says** *idle*, *not started* before the role's first or when it never worked, and *done*, *abandoned* or *end unknown* after its last,
  within the CR, wave or release picked. Past its edges and before the records begin nothing is claimed.
  An orchestrator is *idle* while agents it started are at work and its own spend, as reported, stands still; its spend is drawn on beneath the word, and where
  no spend was reported along the way nothing is said.
  An agent the board takes for lost is drawn to its last report and no further, then *abandoned*; it is counted at work at no later moment.
  Close in, a spend that doesn't rise in view is a line at the lane's foot, never a block.
- **Under the line,** each run is a tick where it finished, green, red, or grey when it was cancelled, and each reported state change a diamond. A key names the marks on show.
- **Across the lanes:** each cycle's start, named by its number and kind, and each CR's merge.
- **Switches** for spend, runs, cycles and events, the first three on at first; the choice is kept on this browser. An event is a flag with its words: what an
  orchestrator reported, or a gate that passed or failed. With spend off a session is a flat bar.
- **One zoom, from a whole release to five minutes.** The release is the widest view, however long it is, and is read in stretches of at most 31 days. Scrolling goes on into the
  releases before and after it, and the widest view is then theirs.
  - Far out, where sessions can't be told apart, each role's work on a CR is one rising shape with its cost, its runs and how many failed in words beneath
    it, the CRs named above. A CR's name opens it. Of names that would overlap, the later stands a line lower. A very
    short CR keeps a least width of a few pixels, its start true. Otherwise a shape is as wide as the time from the role's first session on the CR to its last, and filled only while one of them was
    at work: a pause between them is empty and level.
  - Where one CR fills the view, it is drawn agent by agent, as above.
  - Close in, a run is a bar as long as it took, with its result in words, and each spend report a point with its amount.
- **Endless scroll,** past any CR's edges, loading what it comes to: by pulling the chart, by trackpad, by wheel (down goes later), and by a strip under it that runs from the
  first day on record to now, its handle the part on show. It says where the records begin, and where a kind of record no longer reaches.
- **Words that don't fit:** a word too long for its box is left out, and the cursor on the box says it. Where two cycles begin close together, the later one's name stands a line
  lower. A summary too long for its row wraps, and the chips and the zoom buttons keep their places. No line is drawn through words.
- **The summary** at the top says what is on show: *9 days, 6 CRs* for a release, *5 minutes of 37, 3 runs, 2 agents at work* close in. A lane names its models and its spend on the CR, the
  wave or the release, whether or not any of it is in view.
- **The axis** gives the minutes since the CR began with the clock under them, all the way across while one CR is fitted, and otherwise the clock and the dates, in the
  project's time zone.
- **It opens fitted** to the CR in progress, or to the current wave when several are, or to the latest wave when none is. The chips the Indices tab has pick a
  CR, a wave or a release, and *fit*, lit while it holds, returns to it.
- **Live.** While the view reaches now it follows now, and new records appear without a reload; scrolled away, it stays put and offers *now*.
- **By keyboard and to a screen reader** the view scrolls, zooms and reaches every mark, and each mark says what it is and when.

## Acceptance criteria

- **AC1:** for any stretch, the read gives every session, run, state change, cycle, merge, gate, orchestrator event and message the board holds of it, and
  the tab draws all but the messages, each at its own time and on its own lane, matching the records;
- **AC2:** the view looks as F45 draws it at each of its zooms, scrolls past a CR's edges in both directions, and fits a CR, a wave or a release, with the
  labels pinned;
- **AC3:** a lane's spend reads as the card and the indices read it, against its caps, and what is unknown reads unknown;
- **AC4:** while it reaches now the view follows it live; scrolled away, it stays where the reader left it;
- **AC5:** with a busy release's records on show, opening, scrolling and zooming hold no main-thread task over 250 ms (CR-CRU-235's bar);
- **AC6:** the timeline's route reaches the records only through that layer, a stand-in for it serves the route unchanged, and its SQL is standard;
- **AC7:** the project's tabs stand in the two groups, each named to the eye and to a screen reader, on every band.

## Non-goals

- the links between lanes, the messages' marks, the time indicator, the cards, and what a click on a run opens (CR-CRU-338); replay (CR-CRU-339); a group for
  each track (CR-CRU-340);
- moving the board's other storage behind the layer, or adding another database;
- the phone and tablet bands, which don't offer the tab; work nobody reports, tool calls included; a summary by day or week.
