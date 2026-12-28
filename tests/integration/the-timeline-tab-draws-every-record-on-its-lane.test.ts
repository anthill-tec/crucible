// The Timeline draws, for the stretch it shows, every session, run, state
// change, cycle, merge and orchestrator event the board holds of it, at its
// own time and on its own lane, matching the records. The read carries the
// messages too, and the tab draws no mark of them (storyboard F45):
//
// - one lane per role and one per orchestrator; a run whose agent reported no
//   session stands on its role's lane, else on the lane for the unknown;
// - each session from start to end, saying whether it is running, done,
//   abandoned or of unknown end, and the idle spells between a lane's sessions;
// - every kind of run by its outcome, reported state changes and orchestrator
//   events on their lanes; across the lanes, where each cycle
//   starts and ends and where each CR merged;
// - where the records begin, and where a kind of record no longer reaches; a
//   stretch before the records begin doesn't read as idleness.
//
// Colour is never the only sign of an outcome or a state, an unknown end reads
// unknown, and titles, types and ids are drawn as text.
//
// The parts read here are in tests/helpers/timeline-tab-board.ts's header; the
// records in tests/helpers/timeline-tab-records.ts. Drives the REAL
// public/app.js under happy-dom through the shared mount and a fixture fetch
// answering the timeline's reads as the board does. The clock is set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  RELEASE,
  TIMELINE_PATH,
  all,
  choose,
  defaultBoard,
  laneHolding,
  laneLabel,
  mark,
  mountTimeline,
  numberAttr,
  optionsOf,
  says,
  setSwitch,
  squash,
  timelinePane,
  view,
  type Stretch,
} from "../helpers/timeline-tab-board";
import { DAY, MINUTE, ODD_EVENT_TYPE, ODD_SUBJECT, ODD_TITLE, ORCH, ORCH_LANE, T, defaultRecords } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
  delete (globalThis as Record<string, unknown>).__timelinePwned;
});

const pointIn = (at: number, s: Stretch): boolean => at >= s.since && at < s.until;
const spanIn = (start: number, end: number | undefined, s: Stretch): boolean => start < s.until && (end ?? NOW) > s.since;

/** The records of the stretch shown, by kind. */
function recordsShown() {
  const shown = view();
  const r = defaultRecords();
  return {
    shown,
    sessions: r.sessions.filter((x) => spanIn(x.startedAt, x.endedAt, shown)),
    runs: r.runs.filter((x) => pointIn(x.at, shown)),
    states: r.states.filter((x) => pointIn(x.at, shown)),
    cycles: r.cycles.filter((x) => spanIn(x.startedAt, x.endedAt, shown)),
    merges: r.merges.filter((x) => pointIn(x.at, shown)),
    events: r.events.filter((x) => pointIn(x.at, shown)),
    messages: r.messages.filter((x) => pointIn(x.at, shown)),
  };
}

describe("every record of the stretch shown, at its own time and on its own lane", () => {
  test("one lane per role and per orchestrator, and one for the unknown, each with one pinned label naming it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const lanes = all("timeline-lane", timelinePane()).map((l) => l.getAttribute("data-lane")).sort();
    expect(lanes).toEqual(["orchestrator:orch-1", "role:DOCS", "role:FIX", "role:GREEN", "role:RED", "role:VERIFY", "unknown"]);
    for (const role of ["DOCS", "FIX", "GREEN", "RED", "VERIFY"]) expect(squash(laneLabel(`role:${role}`))).toContain(role);
    expect(squash(laneLabel(ORCH_LANE))).toContain(ORCH);
    expect(squash(laneLabel("unknown"))).toContain("unknown");
  });

  test("every session is drawn once on its lane, from its start to its end, saying its state", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const { sessions } = recordsShown();
    expect(sessions.map((s) => s.id).sort()).toEqual(
      ["s-docs-1", "s-fix-1", "s-green-1", "s-green-2", "s-orch", "s-red-1", "s-red-2", "s-verify-1"].sort(),
    );

    expect(all("timeline-session")).toHaveLength(sessions.length);
    for (const s of sessions) {
      const drawn = mark("timeline-session", "data-session-id", s.id);
      expect(laneHolding(drawn), `${s.id} stands on its lane`).toBe(s.lane);
      expect(numberAttr(drawn, "data-start"), `${s.id} starts at its start`).toBe(s.startedAt);
      expect(numberAttr(drawn, "data-end"), `${s.id} ends at its end`).toBe(s.endedAt ?? null);
      expect(drawn.getAttribute("data-state")).toBe(s.status);
      expect(says(drawn), `${s.id} says it is ${s.status}, in words`).toContain(s.status);
    }
  });

  test("every kind of run is drawn once on its lane, at its time, by its outcome in words, an aborted one cancelled; a run with no session and no role on the unknown lane", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const { runs } = recordsShown();
    expect(runs.map((r) => r.id).sort()).toEqual(["r-green-1", "r-green-2", "r-red-1", "r-red-2", "r-unknown"]);

    expect(all("timeline-run")).toHaveLength(runs.length);
    for (const r of runs) {
      const drawn = mark("timeline-run", "data-run-id", r.id);
      expect(laneHolding(drawn), `${r.id} stands on its lane`).toBe(r.lane);
      expect(numberAttr(drawn, "data-at")).toBe(r.at);
      expect(drawn.getAttribute("data-kind")).toBe(r.kind);
      expect(drawn.getAttribute("data-outcome")).toBe(r.outcome);
      const word = r.outcome === "aborted" ? "cancelled" : r.outcome;
      expect(says(drawn), `${r.id} says ${word} in words, not by colour alone`).toContain(word);
    }
    expect(laneHolding(mark("timeline-run", "data-run-id", "r-unknown")), "an agent id that looks like a role is no role").toBe("unknown");
  });

  test("reported state changes and orchestrator events are drawn once each on their lane at their time, and the message the read carries is drawn nowhere", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    // Events are off at first (storyboard F45, point 16): switched on to be drawn.
    await setSwitch("events", true);
    const { states, events, messages } = recordsShown();
    expect(states).toHaveLength(2);
    expect(events).toHaveLength(2);
    expect(messages).toHaveLength(1);

    const drawnStates = all("timeline-state");
    expect(drawnStates).toHaveLength(2);
    expect(
      drawnStates.map((d) => [d.getAttribute("data-session-id"), numberAttr(d, "data-at"), d.getAttribute("data-state"), laneHolding(d)]),
    ).toEqual(states.map((s) => [s.session, s.at, s.state, s.lane]));
    expect(all("timeline-event")).toHaveLength(2);
    for (const e of events) {
      const drawn = mark("timeline-event", "data-event-id", String(e.id));
      expect(laneHolding(drawn)).toBe(ORCH_LANE);
      expect(numberAttr(drawn, "data-at")).toBe(e.at);
    }
    expect(messages[0]!.at, "the read carries a message inside the view").toBe(T + 45 * MINUTE);
    expect(all("timeline-message"), "a message has no mark on the tab").toHaveLength(0);
    expect(messages[0]!.subject).toBe(ODD_SUBJECT);
    expect(squash(timelinePane()), "nor any word of its subject").not.toContain("quoted");
  });

  test("each cycle's start and end are drawn across the lanes, on none of them", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const { cycles } = recordsShown();
    expect(cycles.map((c) => c.cycleId)).toEqual([1309, 1311, 1312]);

    expect(all("timeline-cycle")).toHaveLength(3);
    for (const c of cycles) {
      const drawn = mark("timeline-cycle", "data-cycle-id", String(c.cycleId));
      expect(numberAttr(drawn, "data-start")).toBe(c.startedAt);
      expect(numberAttr(drawn, "data-end")).toBe(c.endedAt ?? null);
      expect(laneHolding(drawn), `cycle ${c.cycleId} is across the lanes`).toBeNull();
    }
  });

  test("where each CR merged is drawn across the lanes, at its merge", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("wave", "12");
    const { merges } = recordsShown();
    expect(merges.map((m) => m.cr)).toEqual(["CR-A", "CR-B"]);

    expect(all("timeline-merge")).toHaveLength(2);
    for (const m of merges) {
      const drawn = mark("timeline-merge", "data-cr", m.cr);
      expect(numberAttr(drawn, "data-at")).toBe(m.at);
      expect(laneHolding(drawn)).toBeNull();
    }
  });

  test("a stretch of the CR in progress draws no merge, and no mark of another CR's stretch", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(numberAttr(mark("timeline-session", "data-session-id", "s-red-1"), "data-start"), "the CR in progress is drawn").toBe(
      T + 5 * MINUTE,
    );

    expect(all("timeline-merge")).toHaveLength(0);
    expect(all("timeline-session").map((s) => s.getAttribute("data-session-id"))).not.toContain("s-b-green");
    expect(all("timeline-run").map((r) => r.getAttribute("data-run-id"))).not.toContain("r-b-1");
  });
});

describe("a lane's sessions and the idle spells between them", () => {
  test("the idle spell between a lane's two sessions is drawn from the first one's end to the next one's start, and none where they overlap", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const idle = all("timeline-idle");
    expect(idle.map((i) => [laneHolding(i), numberAttr(i, "data-start"), numberAttr(i, "data-end")])).toEqual([
      ["role:RED", T + 35 * MINUTE, T + 50 * MINUTE],
    ]);
  });
});

describe("where the records begin, and where a kind of record no longer reaches", () => {
  test("the view says where the board's records begin and where runs and state reports are no longer whole", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("release", RELEASE);
    const shown = view();
    expect(shown.since).toBeLessThanOrEqual(T - 2 * DAY);

    const begins = all("timeline-records-begin");
    expect(begins).toHaveLength(1);
    expect(numberAttr(begins[0]!, "data-at")).toBe(T - 2 * DAY);
    const reach = all("timeline-reach").map((r) => [r.getAttribute("data-kind"), numberAttr(r, "data-at")]);
    expect(reach.sort()).toEqual([
      ["runs", T - DAY],
      ["telemetry", T - 30 * MINUTE],
    ]);
  });

  test("a stretch before the records begin doesn't read as idleness", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("release", RELEASE);

    for (const idle of all("timeline-idle")) {
      expect(numberAttr(idle, "data-start")!, "no idle spell before the records begin").toBeGreaterThanOrEqual(T - 2 * DAY);
    }
  });

  test("a project whose records reach whole says no such edge", async () => {
    const board = defaultBoard();
    board.records.reach = { first: T - 2 * DAY, wholeSince: {} };
    await mountTimeline(board, TIMELINE_PATH);
    await choose("release", RELEASE);

    expect(all("timeline-reach")).toHaveLength(0);
    expect(all("timeline-records-begin")).toHaveLength(1);
  });
});

describe("titles, subjects, types and ids are drawn as text", () => {
  test("an event's type that is markup is said as written, and neither it nor a message's subject makes an element", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    // Events are off at first (storyboard F45, point 16): switched on to be drawn.
    await setSwitch("events", true);

    const pane = timelinePane();
    expect(pane.querySelectorAll("img, script, b, i"), "no markup from the records becomes an element").toHaveLength(0);
    expect((globalThis as Record<string, unknown>).__timelinePwned).toBeUndefined();
    expect(says(mark("timeline-event", "data-event-id", "42"))).toContain(ODD_EVENT_TYPE);
  });

  test("a CR's title that is markup and long is offered as written by the CR chip, and makes no element", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const option = (await optionsOf("cr")).find((o) => o.getAttribute("data-value") === "CR-D");
    expect(option).toBeDefined();
    expect(says(option!)).toContain(ODD_TITLE);
    expect(option!.querySelectorAll("i")).toHaveLength(0);
  });
});
