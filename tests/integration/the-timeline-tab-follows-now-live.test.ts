// While the Timeline's view reaches now it follows now: a stream frame that
// can have changed the timeline's records is read once, over the newest
// stretch alone and never the whole scope again, and what it brought is drawn
// in place, once; frames close together cost one read. A frame that changes
// nothing of the timeline reads none of it. Scrolled away, nothing moves under
// the reader, and one control, offered only then, brings now back; a fit or a
// zoom that reaches now follows again.
//
// The parts read here are in tests/helpers/timeline-tab-board.ts's header and
// tests/helpers/timeline-tab-marks.ts's. Drives the REAL public/app.js under
// happy-dom through the shared mount, a fixture fetch answering the timeline's
// reads from the board's records as they stand at the read, and the page's
// stream, which the test drives frame by frame. The clock is set, never slept
// for.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  KEY,
  NOW,
  TIMELINE_PATH,
  all,
  choose,
  frame,
  isDisabled,
  laneHolding,
  laneLabel,
  live,
  mark,
  marks,
  mountTimeline,
  numberAttr,
  squash,
  stretchReads,
  timelinePane,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MINUTE, billed, type RunRec } from "../helpers/timeline-tab-records";
import { LANE_MARKS, keyOf, liveBoard, reachesNow, settleTwice } from "../helpers/timeline-tab-marks";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** RED's running session reports a failing run a minute after the view opened. */
const NEW_RUN: RunRec = {
  id: "r-red-3",
  agentId: "red-3",
  kind: "test",
  at: NOW + MINUTE,
  outcome: "failed",
  lane: "role:RED",
  session: "s-red-3",
  cr: "CR-C",
  cycleId: 1313,
};

/** The run is on the board, and the clock two minutes on from the view's opening. */
function reportRun(board: TimelineBoard): void {
  setSystemTime(new Date(NOW + 2 * MINUTE));
  board.records.runs.push({ ...NEW_RUN });
}

function nowControls(): HTMLElement[] {
  return all("timeline-now", timelinePane());
}

/** What the lanes draw: each mark's identity and its instant. */
function drawn(): string[] {
  return LANE_MARKS.flatMap((t) => all(t)).map((el) => `${keyOf(el)}#${el.getAttribute("data-at") ?? el.getAttribute("data-start")}`).sort();
}

describe("while the view reaches now, a report is read once and drawn in its place", () => {
  test("a run reported is read in one read of the newest stretch alone, never the whole scope again, and stands on its lane at its time", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const opened = view();
    expect(reachesNow(opened, NOW), "fitted to the CR in progress, whose work runs now, the view reaches now").toBe(true);
    const before = stretchReads().length;

    await frame("agents");
    await settleTwice();
    expect(stretchReads().length, "a heartbeat changes no record of the timeline, and reads none of it").toBe(before);

    reportRun(board);
    await frame("events");
    await settleTwice();

    const reads = stretchReads().slice(before);
    expect(reads, "one report costs one read").toHaveLength(1);
    const read = reads[0]!;
    expect(read.since, "the read reaches back over what is new").toBeLessThanOrEqual(NEW_RUN.at);
    expect(read.until, "the read reaches now").toBeGreaterThanOrEqual(NOW + 2 * MINUTE);
    expect(read.since, "the whole scope is never read again").toBeGreaterThan(opened.since);
    expect(read.until - read.since, "the newest stretch alone, less than half the view").toBeLessThan((opened.until - opened.since) / 2);

    const run = mark("timeline-run", "data-run-id", NEW_RUN.id);
    expect(laneHolding(run)).toBe("role:RED");
    expect(numberAttr(run, "data-at")).toBe(NEW_RUN.at);
    expect(run.getAttribute("data-outcome")).toBe("failed");
    expect(reachesNow(view(), NOW + 2 * MINUTE), "the view still reaches now").toBe(true);
    expect(nowControls(), "no way back to now is offered while the view is there").toHaveLength(0);
  });

  test("frames that arrive close together cost one read, and what they brought is drawn once", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const before = stretchReads().length;

    reportRun(board);
    await actThenSettle(() => {
      live().dispatch("events", KEY);
      live().dispatch("sessions", KEY);
      live().dispatch("events", KEY);
    });
    await settleTwice();

    expect(stretchReads().slice(before), "three frames together, one read").toHaveLength(1);
    expect(marks("timeline-run", "data-run-id", NEW_RUN.id), "the run is drawn once").toHaveLength(1);
  });

  test("a running session's spend that grew, and then its end, are drawn in place, once, and its lane's label reads them", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const red = () => squash(laneLabel("role:RED"));
    expect(red(), "RED's three sessions: $1.40 + $0.60 + $0.30 billed").toContain("$2.30");

    const session = board.records.sessions.find((s) => s.id === "s-red-3")!;
    setSystemTime(new Date(NOW + 2 * MINUTE));
    session.cost = billed(0.5);
    session.spend.push({ at: NOW + MINUTE, cost: billed(0.5) });
    await frame("sessions");
    await settleTwice();

    expect(red(), "the spend that grew is read: $1.40 + $0.60 + $0.50").toContain("$2.50");
    expect(red()).not.toContain("$2.30");
    const growing = marks("timeline-session", "data-session-id", "s-red-3");
    expect(growing, "the running session is drawn once").toHaveLength(1);
    expect(growing[0]!.getAttribute("data-state")).toBe("running");
    expect(marks("timeline-spend", "data-session-id", "s-red-3"), "its spend is one area").toHaveLength(1);

    setSystemTime(new Date(NOW + 4 * MINUTE));
    session.endedAt = NOW + 3 * MINUTE;
    session.status = "done";
    await frame("sessions");
    await settleTwice();

    const ended = marks("timeline-session", "data-session-id", "s-red-3");
    expect(ended, "the ended session is still drawn once").toHaveLength(1);
    expect(ended[0]!.getAttribute("data-state")).toBe("done");
    expect(numberAttr(ended[0]!, "data-end")).toBe(NOW + 3 * MINUTE);
    expect(marks("timeline-spend", "data-session-id", "s-red-3")).toHaveLength(1);
  });
});

describe("scrolled away from now, the view stays where the reader left it", () => {
  test("a report while the view shows another CR moves nothing, and the one way back to now, offered only then, brings it and the report into view", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    expect(nowControls(), "no way back to now while the view reaches it").toHaveLength(0);

    await choose("cr", "CR-B");
    const away = view();
    expect(reachesNow(away, NOW), "CR-B's view lies a day back").toBe(false);
    expect(nowControls(), "scrolled away, one way back to now is offered").toHaveLength(1);
    const shown = drawn();

    reportRun(board);
    await frame("events");
    await settleTwice();
    expect(view(), "nothing moves under the reader").toEqual(away);
    expect(drawn(), "the marks shown stay as they were").toEqual(shown);

    await actThenSettle(() => nowControls()[0]!.click());
    await settleTwice();
    expect(reachesNow(view(), NOW + 2 * MINUTE), "the view is brought back to now").toBe(true);
    expect(marks("timeline-run", "data-run-id", NEW_RUN.id), "the report made while away is drawn once").toHaveLength(1);
    expect(nowControls(), "back at now, the way back is no longer offered").toHaveLength(0);
  });

  test("a fit to the CR in progress, which reaches now, follows now again", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    await choose("cr", "CR-B");
    expect(nowControls()).toHaveLength(1);

    await choose("cr", "CR-C");
    expect(reachesNow(view(), NOW)).toBe(true);
    expect(nowControls(), "fitted back to now, the way back is no longer offered").toHaveLength(0);
    const before = stretchReads().length;

    reportRun(board);
    await frame("events");
    await settleTwice();
    expect(stretchReads().slice(before), "following again, a report is read once").toHaveLength(1);
    expect(marks("timeline-run", "data-run-id", NEW_RUN.id)).toHaveLength(1);
  });

  test("zooming out from another CR until the view reaches now follows now again", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    await choose("cr", "CR-B");
    expect(nowControls()).toHaveLength(1);

    for (let i = 0; i < 30 && !reachesNow(view(), NOW) && !isDisabled(zoomButton("out")); i++) {
      await actThenSettle(() => zoomButton("out").click());
    }
    expect(reachesNow(view(), NOW), "zoomed out, the view reaches now").toBe(true);
    expect(nowControls(), "the zoom reached now: no way back is offered").toHaveLength(0);

    reportRun(board);
    await frame("events");
    await settleTwice();
    expect(marks("timeline-run", "data-run-id", NEW_RUN.id), "the report is drawn").toHaveLength(1);
    expect(reachesNow(view(), NOW + 2 * MINUTE), "and the view still reaches now").toBe(true);
  });
});

describe("close in, at five minutes, the view follows now as it does fitted", () => {
  test("zoomed in as far as it goes and brought back to now, a run of 30 s that has just finished is read once and drawn as a bar in its place, the view still five minutes reaching now", async () => {
    const board = liveBoard();
    await mountTimeline(board, TIMELINE_PATH);
    for (let i = 0; i < 40 && !isDisabled(zoomButton("in")); i++) await actThenSettle(() => zoomButton("in").click());
    expect(view().until - view().since, "zoomed in as far as it goes: five minutes").toBe(5 * MINUTE);

    const back = nowControls();
    expect(back, "five minutes about the CR's middle don't reach now: the way back is offered").toHaveLength(1);
    await actThenSettle(() => back[0]!.click());
    expect(reachesNow(view(), NOW), "back at now").toBe(true);
    expect(view().until - view().since, "the way back to now keeps the zoom").toBe(5 * MINUTE);
    const before = stretchReads().length;

    // Reported as the view shows now: it finished a minute ago, after 30 s.
    const close: RunRec = { ...NEW_RUN, at: NOW - MINUTE, tier: "unit", total: 4, failed: 1, durationMs: 30_000 };
    board.records.runs.push(close);
    await frame("events");
    await settleTwice();

    expect(stretchReads().slice(before), "one report costs one read").toHaveLength(1);
    const run = mark("timeline-run", "data-run-id", NEW_RUN.id);
    expect(laneHolding(run)).toBe("role:RED");
    expect(numberAttr(run, "data-at")).toBe(close.at);
    expect(numberAttr(run, "data-duration-ms"), "close in, the run is a bar as long as it took").toBe(30_000);
    expect(numberAttr(run, "data-start")).toBe(close.at - 30_000);
    expect(reachesNow(view(), NOW), "the view still reaches now").toBe(true);
    expect(view().until - view().since, "and still shows five minutes").toBe(5 * MINUTE);
    expect(nowControls(), "no way back to now is offered while the view is there").toHaveLength(0);
  });
});
