// By keyboard, the Timeline's view is one stop on the way through the page.
// Within it the arrows walk its marks: ArrowLeft / ArrowRight along a lane in
// time order, ArrowUp / ArrowDown from lane to lane in the order they are
// drawn. Scrolling and zooming have keys of their own: PageUp / PageDown
// scroll the view back / on, "+" / "-" zoom in / out. Each mark says what it
// is and when, in the board's own clock. A mark that has the focus keeps it
// when a report arrives and the lane is drawn again.
//
// Whether a focused mark is brought into view on screen is read in a real
// browser (tests/e2e/features/the-timeline-tab-brings-a-focused-mark-into-
// view.feature). The parts read here are in tests/helpers/timeline-tab-board.ts's
// header and tests/helpers/timeline-tab-marks.ts's. Drives the REAL
// public/app.js under happy-dom through the shared mount and a fixture fetch
// answering the timeline's reads as the board does. The clock is set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { settleReads, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  defaultBoard,
  frame,
  laneHolding,
  marks,
  mountTimeline,
  says,
  view,
} from "../helpers/timeline-tab-board";
import { MINUTE, clockIn } from "../helpers/timeline-tab-records";
import { isMark, keyOf, laneMarks, liveBoard, press, settleTwice, tabStops, timeOf, walk } from "../helpers/timeline-tab-marks";
import { card, cardSays, cards, focusOn } from "../helpers/timeline-card";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** Focus the view's one stop, as the Tab key would reach it. */
async function focusTheView(): Promise<HTMLElement> {
  const stops = tabStops();
  expect(stops, "the view is one stop on the way through the page").toHaveLength(1);
  stops[0]!.focus();
  await settleReads();
  const focused = document.activeElement as HTMLElement | null;
  expect(isMark(focused), "the view's stop is one of its marks").toBe(true);
  return focused!;
}

function focusedLane(): string | null {
  const el = document.activeElement;
  return el === null ? null : laneHolding(el);
}

interface Visit {
  key: string;
  lane: string | null;
  at: number;
  says: string;
}

function visitHere(): Visit {
  const el = document.activeElement as HTMLElement;
  return { key: keyOf(el), lane: laneHolding(el), at: timeOf(el), says: says(el) };
}

/** Walk the focused lane from its first mark to its last: each mark reached, in order. */
async function walkTheLane(): Promise<Visit[]> {
  await walk("ArrowLeft");
  const visits = [visitHere()];
  for (let i = 0; i < 120; i++) {
    const before = keyOf(document.activeElement);
    await press("ArrowRight");
    if (keyOf(document.activeElement) === before) break;
    visits.push(visitHere());
  }
  return visits;
}

describe("the view is one stop on the way through the page", () => {
  test("of everything inside the view, exactly one element is in the tab order, and it is a mark", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await focusTheView();
  });
});

describe("the arrows walk the marks", () => {
  test("ArrowLeft and ArrowRight walk every mark of each lane in time order, each saying when it stands, and ArrowUp and ArrowDown go from lane to lane in the order drawn", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const lanes = all("timeline-lane").map((l) => l.getAttribute("data-lane"));
    expect(lanes.length).toBeGreaterThan(1);
    await focusTheView();
    await walk("ArrowUp");
    expect(focusedLane(), "ArrowUp reaches the first lane drawn").toBe(lanes[0]!);

    for (let i = 0; i < lanes.length; i++) {
      const lane = lanes[i]!;
      expect(focusedLane(), `the focus is on ${lane}`).toBe(lane);
      const drawn = laneMarks(lane).map(keyOf);
      const visits = await walkTheLane();

      expect(visits.every((v) => v.lane === lane), `the arrows stay on ${lane}`).toBe(true);
      const times = visits.map((v) => v.at);
      expect(times, `${lane}'s marks are walked in time order`).toEqual([...times].sort((a, b) => a - b));
      expect(new Set(visits.map((v) => v.key)).size, `no mark of ${lane} is reached twice`).toBe(visits.length);
      for (const key of drawn) expect(visits.map((v) => v.key), `${key} is reached`).toContain(key);
      for (const v of visits) expect(v.says, `${v.key} says when it stands, in the board's clock`).toContain(clockIn(v.at));

      await press("ArrowDown");
      expect(focusedLane(), "ArrowDown goes to the next lane drawn, and stays on the last").toBe(lanes[Math.min(i + 1, lanes.length - 1)]!);
    }
  });
});

describe("scrolling and zooming have keys of their own", () => {
  test("PageDown scrolls the view on and PageUp back, by less than its width; + zooms in and - zooms out", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await focusTheView();
    const v0 = view();
    const span = v0.until - v0.since;

    await press("PageDown");
    const v1 = view();
    expect(v1.since, "PageDown scrolls the view on").toBeGreaterThan(v0.since);
    expect(v1.since - v0.since, "by less than the view's width").toBeLessThan(span);
    expect(v1.until - v1.since, "a scroll keeps the zoom").toBe(span);

    await press("PageUp");
    const v2 = view();
    expect(v2.since, "PageUp scrolls the view back").toBeLessThan(v1.since);
    expect(v2.until - v2.since).toBe(span);

    await press("+");
    const zoomedIn = view();
    expect(zoomedIn.until - zoomedIn.since, "+ zooms in").toBeLessThan(span);
    await press("-");
    const zoomedOut = view();
    expect(zoomedOut.until - zoomedOut.since, "- zooms out").toBeGreaterThan(zoomedIn.until - zoomedIn.since);
  });
});

describe("a mark that has the focus keeps it", () => {
  test("a report that arrives and draws RED's lane again leaves the focus on the mark that had it", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    await focusTheView();
    for (let i = 0; i < 12 && focusedLane() !== "role:RED"; i++) await press("ArrowDown");
    expect(focusedLane()).toBe("role:RED");
    const focused = keyOf(document.activeElement);

    setSystemTime(new Date(NOW + 2 * MINUTE));
    board.records.runs.push({ id: "r-red-3", agentId: "red-3", kind: "test", at: NOW + MINUTE, outcome: "failed", lane: "role:RED", session: "s-red-3" });
    await frame("events");
    await settleTwice();

    expect(marks("timeline-run", "data-run-id", "r-red-3"), "the report is drawn on RED's lane").toHaveLength(1);
    expect(keyOf(document.activeElement), "the mark keeps the focus").toBe(focused);
  });
});

/** A report arrives two minutes on, and the frame that says so draws the lanes again. */
async function aReportArrives(board: ReturnType<typeof liveBoard>, id: string): Promise<void> {
  setSystemTime(new Date(NOW + 2 * MINUTE));
  board.records.runs.push({ id, agentId: "red-3", kind: "test", at: NOW + MINUTE, outcome: "failed", lane: "role:RED", session: "s-red-3" });
  await frame("events");
  await settleTwice();
  expect(marks("timeline-run", "data-run-id", id), "the report is drawn: the lanes were drawn again").toHaveLength(1);
}

/** The one element the keyboard's focus stands on. */
const focused = (): HTMLElement | null => document.activeElement as HTMLElement | null;

// However a mark took the focus (a click, Tab, focus(), the arrows), it keeps
// it through every redraw, with its own card; one gone from the view gives
// the focus to the view, never to another mark.
describe("a mark that took the focus however it came keeps it, with its own card, through a redraw", () => {
  test("a mark given the focus by focus(), not by the arrows nor as the view's stop, keeps it and its card when a report draws the lanes again", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const run = marks("timeline-run", "data-run-id", "r-red-1");
    expect(run, "CR-C's first run is drawn").toHaveLength(1);
    expect(tabStops()[0], "the run is not the view's stop").not.toBe(run[0]);
    const key = keyOf(run[0]!);
    await focusOn(run[0]!);
    expect(keyOf(focused()), "the run has the focus").toBe(key);
    const words = cardSays();

    await aReportArrives(board, "r-red-3");

    expect(keyOf(focused()), "the run keeps the focus").toBe(key);
    expect(focused()!.isConnected, "on its new self").toBe(true);
    expect(cards(), "one card").toHaveLength(1);
    expect(cardSays(), "the run's own card").toBe(words);
    expect(tabStops(), "the view's one stop is the run").toEqual([focused()!]);
  });

  test("a gate whose card the keyboard pinned keeps the focus, and its card stays pinned, when a report draws the lanes again", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH, { "crucible.timeline.layers": "spend:on,runs:on,cycles:on,events:on" });
    const gate = marks("timeline-gate", "data-gate-id", "g-c-1");
    expect(gate, "CR-C's failed gate is drawn").toHaveLength(1);
    const key = keyOf(gate[0]!);
    await focusOn(gate[0]!);
    await press("Enter");
    expect(card().getAttribute("data-pinned"), "Enter pinned the gate's card").toBe("true");
    const words = cardSays();

    await aReportArrives(board, "r-red-4");

    expect(keyOf(focused()), "the gate keeps the focus").toBe(key);
    expect(focused()?.getAttribute("data-gate-id"), "the failed gate, no other").toBe("g-c-1");
    expect(cards(), "one card").toHaveLength(1);
    expect(cardSays(), "the gate's own card").toBe(words);
    expect(card().getAttribute("data-pinned"), "still pinned").toBe("true");
  });

  test("a mark the view no longer holds after it moved gives the focus to the view, not to the first mark", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const runs = all("timeline-run");
    expect(runs.length, "runs are drawn").toBeGreaterThan(0);
    const earliest = runs.reduce((a, b) => (timeOf(b) < timeOf(a) ? b : a));
    const key = keyOf(earliest);
    await focusOn(earliest);
    expect(keyOf(focused()), "the earliest run has the focus").toBe(key);

    await press("PageDown");
    expect(timeOf(earliest), "the view moved past the run").toBeLessThan(view().since);
    expect(all("timeline-run").map(keyOf), "the run is drawn no more").not.toContain(key);

    const now = focused();
    expect(isMark(now), "no mark took the focus").toBe(false);
    expect(now?.getAttribute("data-testid"), "the view has it").toBe("timeline-view");
  });
});
