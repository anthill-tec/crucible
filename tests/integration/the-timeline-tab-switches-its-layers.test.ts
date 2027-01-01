// The Timeline's layers each have a switch (storyboard F45, point 16): spend,
// runs, cycles and events, in that order, the first three on at first. Each
// switch turns only its own layer; the choice is kept on this browser, for
// every project, and each switch says to assistive technology whether it is
// on. With spend off a session is a flat bar. What always shows is who worked
// and when, and the lanes' words. The key names only what is on show.
//
// An event is a small flag with its words: what an orchestrator reported, or
// gate passed, or gate failed, at its time on its orchestrator's lane.
//
// The page is the real one under happy-dom; the timeline's reads are answered
// from tests/helpers/timeline-tab-records.ts, whose CR in progress (CR-C) the
// tab opens fitted to. The contract is tests/helpers/timeline-tab-board.ts's
// header.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  defaultBoard,
  isOn,
  keptStorage,
  laneHolding,
  mark,
  mountTimeline,
  numberAttr,
  says,
  setSwitch,
  squash,
  switches,
  timelinePane,
  view,
  type SwitchName,
} from "../helpers/timeline-tab-board";
import { MINUTE, ODD_EVENT_TEXT, ORCH, ORCH_LANE, T, defaultRecords } from "../helpers/timeline-tab-records";
import { cardSays, hoverOn } from "../helpers/timeline-card";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
  delete (globalThis as Record<string, unknown>).__timelinePwned;
});

const NAMES: SwitchName[] = ["spend", "runs", "cycles", "events"];
const LANE_WORDS = ["timeline-idle", "timeline-not-started", "timeline-done", "timeline-abandoned", "timeline-end-unknown"];

/** The ids of the marks of `testid` drawn, by `attr`, sorted. */
function ids(testid: string, attr: string): string[] {
  return all(testid, timelinePane())
    .map((m) => m.getAttribute(attr) ?? "")
    .sort();
}

/** Each session drawn: its id, its start and its end. */
function sessionsDrawn(): string[] {
  return all("timeline-session", timelinePane())
    .map((s) => `${s.getAttribute("data-session-id")}@${s.getAttribute("data-start")}-${s.getAttribute("data-end") ?? ""}`)
    .sort();
}

/** Each lane word drawn: its kind, its lane and its stretch. */
function laneWords(): string[] {
  return LANE_WORDS.flatMap((t) =>
    all(t, timelinePane()).map((w) => `${t}:${laneHolding(w)}@${w.getAttribute("data-start")}-${w.getAttribute("data-end")}`),
  ).sort();
}

function pressed(): Record<string, boolean> {
  return Object.fromEntries(NAMES.map((n) => [n, isOn(n)]));
}

function runKeyItems(): string[] {
  return all("timeline-key-item", timelinePane())
    .map((k) => k.getAttribute("data-mark") ?? "")
    .filter((m) => m.startsWith("run-"));
}

describe("the Timeline's four switches", () => {
  test("spend, runs, cycles and events stand in that order, each saying its name; spend, runs and cycles are on at first, events off; the links' two follow them", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const drawn = switches();
    const all = [...NAMES, "agent links", "other projects"];
    expect(drawn.map((s) => s.getAttribute("data-switch")), "the four, then agent links and other projects").toEqual(all);
    drawn.forEach((s, i) => expect(squash(s)).toContain(all[i]!));
    expect(drawn.map((s) => s.getAttribute("aria-pressed")), "each says to a screen reader whether it is on").toEqual([
      "true",
      "true",
      "true",
      "false",
      "false",
      "true",
    ]);
  });

  test("runs off draws no run and the key names no run, while spend, cycles, sessions and lane words stay; runs on draws each again", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const runs = ids("timeline-run", "data-run-id");
    const spend = ids("timeline-spend", "data-session-id");
    const cycles = ids("timeline-cycle", "data-cycle-id");
    const sessions = sessionsDrawn();
    const words = laneWords();
    expect(runs.length, "the CR's runs are drawn at first").toBeGreaterThan(0);
    expect(runKeyItems().length, "the key names the runs on show").toBeGreaterThan(0);

    await setSwitch("runs", false);
    expect(all("timeline-run", timelinePane())).toHaveLength(0);
    expect(runKeyItems(), "the key names only what is on show").toEqual([]);
    expect(pressed(), "the other switches are as they were").toEqual({ spend: true, runs: false, cycles: true, events: false });
    expect(ids("timeline-spend", "data-session-id")).toEqual(spend);
    expect(ids("timeline-cycle", "data-cycle-id")).toEqual(cycles);
    expect(sessionsDrawn()).toEqual(sessions);
    expect(laneWords()).toEqual(words);

    await setSwitch("runs", true);
    expect(ids("timeline-run", "data-run-id")).toEqual(runs);
  });

  test("spend off draws no rising spend, and each session stays a flat bar from its start to its end", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const sessions = sessionsDrawn();
    const runs = ids("timeline-run", "data-run-id");
    expect(all("timeline-spend", timelinePane()).length, "the spend is drawn at first").toBeGreaterThan(0);

    await setSwitch("spend", false);
    expect(all("timeline-spend", timelinePane())).toHaveLength(0);
    expect(all("timeline-spend-point", timelinePane())).toHaveLength(0);
    expect(sessionsDrawn(), "who worked and when still shows").toEqual(sessions);
    expect(ids("timeline-run", "data-run-id")).toEqual(runs);
    expect(pressed()).toEqual({ spend: false, runs: true, cycles: true, events: false });
  });

  test("cycles off draws no cycle across the lanes, and the runs and spend stay", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const runs = ids("timeline-run", "data-run-id");
    const spend = ids("timeline-spend", "data-session-id");
    expect(ids("timeline-cycle", "data-cycle-id")).toEqual(["1309", "1311", "1312"]);

    await setSwitch("cycles", false);
    expect(all("timeline-cycle", timelinePane())).toHaveLength(0);
    expect(ids("timeline-run", "data-run-id")).toEqual(runs);
    expect(ids("timeline-spend", "data-session-id")).toEqual(spend);
    expect(pressed()).toEqual({ spend: true, runs: true, cycles: false, events: false });
  });

  test("with every switch off, the sessions, the lanes' words and their labels still show", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const sessions = sessionsDrawn();
    const words = laneWords();
    const labels = ids("timeline-lane-label", "data-lane");
    expect(words.length, "the CR's lanes say their words").toBeGreaterThan(0);

    for (const n of NAMES) await setSwitch(n, false);
    expect(sessionsDrawn()).toEqual(sessions);
    expect(laneWords()).toEqual(words);
    expect(ids("timeline-lane-label", "data-lane")).toEqual(labels);
    for (const t of ["timeline-run", "timeline-spend", "timeline-cycle", "timeline-event", "timeline-gate"]) {
      expect(all(t, timelinePane()), `${t} is off`).toHaveLength(0);
    }
  });
});

describe("events are off at first, and on they are flags with their words", () => {
  test("each orchestrator event is drawn only once events are on, a flag on its orchestrator's lane at its time, saying what it reported", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(all("timeline-event", timelinePane()), "events are off at first").toHaveLength(0);

    await setSwitch("events", true);
    const shown = view();
    const events = defaultRecords().events.filter((e) => e.at >= shown.since && e.at < shown.until);
    expect(events.map((e) => e.id)).toEqual([41, 42]);
    expect(all("timeline-event", timelinePane())).toHaveLength(2);
    for (const e of events) {
      const flag = mark("timeline-event", "data-event-id", String(e.id));
      expect(laneHolding(flag)).toBe(ORCH_LANE);
      expect(numberAttr(flag, "data-at")).toBe(e.at);
      expect(says(flag), `event ${e.id} says what was reported`).toContain(e.text!);
    }
    expect(pressed()).toEqual({ spend: true, runs: true, cycles: true, events: true });
  });

  test("an event's words that are markup are said as written and make no element", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await setSwitch("events", true);

    expect(says(mark("timeline-event", "data-event-id", "42"))).toContain(ODD_EVENT_TEXT);
    expect(timelinePane().querySelectorAll("img, script, b, i")).toHaveLength(0);
    expect((globalThis as Record<string, unknown>).__timelinePwned).toBeUndefined();
  });

  test("an event's icon draws no words, and its card says its kind, then its text, as the drawing's ruling: fix all", async () => {
    const board = defaultBoard();
    board.records.events.push({ id: 43, type: "ruling", reporter: ORCH, lane: ORCH_LANE, at: T + 60 * MINUTE, cr: "CR-C", text: "fix all" });
    await mountTimeline(board, TIMELINE_PATH);
    await setSwitch("events", true);

    const flag = mark("timeline-event", "data-event-id", "43");
    expect(laneHolding(flag)).toBe(ORCH_LANE);
    expect(flag.getAttribute("data-icon"), "a ruling's icon").toBe("ruling");
    expect(squash(flag), "the icon draws no words").toBe("");
    await hoverOn(flag);
    const words = cardSays();
    expect(words, "the card says its kind").toContain("ruling");
    expect(words, "and its text").toContain("fix all");
    expect(words.indexOf("ruling"), "the kind before the text").toBeLessThan(words.indexOf("fix all"));
  });

  test("each gate is drawn only once events are on, a flag on its orchestrator's lane at its time, saying gate failed or gate passed", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(all("timeline-gate", timelinePane()), "gates are events: off at first").toHaveLength(0);

    await setSwitch("events", true);
    const gates = defaultRecords().gates!;
    expect(all("timeline-gate", timelinePane())).toHaveLength(gates.length);
    for (const g of gates) {
      const flag = mark("timeline-gate", "data-gate-id", g.id);
      expect(laneHolding(flag)).toBe(ORCH_LANE);
      expect(numberAttr(flag, "data-at")).toBe(g.at);
      expect(flag.getAttribute("data-outcome")).toBe(g.outcome);
      const other = g.outcome === "passed" ? "failed" : "passed";
      expect(says(flag)).toContain(`gate ${g.outcome}`);
      expect(says(flag)).not.toContain(`gate ${other}`);
    }
  });
});

describe("the switches' choice is kept on this browser, for every project", () => {
  test("a page loaded after runs went off and events on finds them so, for this project and for another; a fresh browser finds the first three on", async () => {
    const board = { ...defaultBoard(), otherProjects: ["proj-timeline-other"] };
    await mountTimeline(board, TIMELINE_PATH);
    await setSwitch("runs", false);
    await setSwitch("events", true);
    const kept = keptStorage();

    await mountTimeline(board, TIMELINE_PATH, kept);
    expect(pressed(), "this project, loaded again").toEqual({ spend: true, runs: false, cycles: true, events: true });
    expect(all("timeline-run", timelinePane())).toHaveLength(0);
    expect(all("timeline-event", timelinePane()).length).toBeGreaterThan(0);

    await mountTimeline(board, "/p/proj-timeline-other/timeline", kept);
    expect(pressed(), "another project, on the same browser").toEqual({ spend: true, runs: false, cycles: true, events: true });

    await mountTimeline(board, TIMELINE_PATH);
    expect(pressed(), "a browser that kept nothing").toEqual({ spend: true, runs: true, cycles: true, events: false });
  });
});
