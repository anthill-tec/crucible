// An agent the board takes for lost is drawn to its last report and no
// further, then *abandoned*; it is counted at work at no later moment. On a
// Timeline tab left open and following now too: once the project's own time
// for lost has passed since an agent's last report, with no reload and with
// nothing else reported, the page ends it there and writes abandoned, and the
// summary, the far-out shape and a fit no longer count it at work; so too when
// only another agent's report comes in. An orchestrator silent as long stays
// at work. A lost agent that reports again is at work again, its old end
// gone, and so is any session whose end the board's read takes back.
// Following now asks the board no more often for it: the clock's tick reads
// nothing, a report costs its one read.
//
// The page is the real one under happy-dom (tests/helpers/timeline-tab-board.ts
// has the parts it reads). The timeline's two reads are answered by a real
// board in process on a scratch store, its project taking a session for lost
// after ten minutes of silence, its records filed through its own routes, so
// what the read carries is the board's own. The rest of the page's reads are
// the fixture's. One clock serves the board and the page; it is set, never
// slept for. The shell's intervals are held, never armed: the test runs the
// page's ten-second clock tick itself when time has moved on.
import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { send } from "../helpers/run-stream-harness";
import { planned } from "../helpers/activity-board";
import { endedSession } from "../helpers/cr-declaration-board";
import { reportSpend, setLiveness, startedSession } from "../helpers/agent-sessions";
import { HOUR, MINUTE, ORCH, T0, clock, stopTimelineBoards, timelineBoard, type Board } from "../helpers/timeline-board";
import {
  KEY,
  NOW,
  RELEASE,
  TIMELINE_PATH,
  all,
  choose,
  defaultBoard,
  extentReads,
  frame,
  isDisabled,
  json,
  laneHolding,
  mark,
  marks,
  mountTimeline,
  numberAttr,
  stretchReads,
  timelinePane,
  view,
  zoomButton,
  type QueueRow,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { billed } from "../helpers/timeline-tab-records";
import { liveBoard, reachesNow, settleTwice } from "../helpers/timeline-tab-marks";

/** The shell's clock tick: the interval of ten seconds that moves a page left open on. */
const CLOCK_TICK_MS = 10_000;

type Held = { fn: () => unknown; ms: number };
let held: Held[] = [];
let restoreTimers: (() => void) | null = null;

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  restoreTimers?.();
  restoreTimers = null;
  held = [];
  stopTimelineBoards();
  setSystemTime();
});

/** Hold every interval the shell asks for: none is armed, each is kept to be run by the test. */
function holdIntervals(): void {
  let handle = 0;
  const spy = spyOn(globalThis, "setInterval").mockImplementation(((fn: () => unknown, ms: number) => {
    held.push({ fn, ms });
    handle += 1;
    return handle;
  }) as unknown as typeof setInterval);
  restoreTimers = () => spy.mockRestore();
}

/** The page's clock tick, once, as the shell would run it, and what it leads to. */
async function tick(): Promise<void> {
  const ticks = held.filter((h) => h.ms === CLOCK_TICK_MS);
  expect(ticks, "the shell asks for one ten-second clock tick").toHaveLength(1);
  await actThenSettle(() => ticks[0]!.fn());
  await settleTwice();
}

/** `n` minutes after T0. */
const m = (n: number): number => T0 + n * MINUTE;

/** Ten minutes of silence and the board takes a session for lost. */
const LOST_AFTER = 10 * MINUTE;

const VERIFY_LAST = m(12);

interface Scene {
  board: Board;
  orch: string;
  verify: string;
  green: string;
}

/**
 * The board: its orchestrator's session open since m0 and silent since; a
 * reviewer on CR-A from m5, last heard at m12; a coder from m10 on `greenCr`,
 * last heard at m19. With `old`, the release also holds CR-OLD, a RED
 * session's hour of work nine days before, so it can be seen from far out. With
 * `orchCr`, the orchestrator's session is on that CR, as it is while it runs
 * one. The clock left at m19.
 */
async function scene(name: string, greenCr: string, old = false, orchCr?: string): Promise<Scene> {
  const board = await timelineBoard(name, [RELEASE]);
  await setLiveness(board.h, board.key, { t1_ms: 2 * MINUTE, t2_ms: LOST_AFTER, t3_ms: 12 * HOUR });
  await planned(board, "CR-A", { release: RELEASE, wave: "12" });
  await planned(board, "CR-B", { release: RELEASE, wave: "12" });
  if (old) {
    await planned(board, "CR-OLD", { release: RELEASE, wave: "12" });
    await endedSession(board.h, board.key, { agentId: "red-old", role: "RED", cr: "CR-OLD", startedAt: m(-9 * 24 * 60), endedAt: m(-9 * 24 * 60 + 60) });
  }
  const start = (at: number, body: Record<string, unknown>) => {
    clock(at);
    return startedSession(board.h, { projectKey: board.key, ...body });
  };
  const orch = await start(m(0), { agentId: ORCH, role: "ORCHESTRATOR", actor: "orchestrator", ...(orchCr !== undefined ? { cr: orchCr } : {}) });
  const verify = await start(m(5), { agentId: "verify-1", role: "VERIFY", cr: "CR-A" });
  await report(board, verify, VERIFY_LAST, 0.2);
  const green = await start(m(10), { agentId: "green-1", role: "GREEN", cr: greenCr });
  await report(board, green, m(19), 0.3);
  return { board, orch, verify, green };
}

/** A spend report of `session` at `at`, through the board's own route: a sign of life. */
async function report(board: Board, session: string, at: number, costUsd: number): Promise<void> {
  clock(at);
  const res = await reportSpend(board.h, { projectKey: board.key, session, spend: { costUsd } });
  expect(res.status, `spend: ${JSON.stringify(res.body)}`).toBe(200);
}

/** The page's board: CR-A in progress, CR-B waiting, the timeline's two reads answered by `real` as they stand at the read. */
function pageBoard(real: Board): TimelineBoard {
  const row = (cr: string, seq: number, status: string): QueueRow => ({
    cr,
    title: `the ${cr} work`,
    wave: "12",
    dependsOn: [],
    status,
    seq,
    release: RELEASE,
    points: 3,
  });
  const forward = async (url: URL): Promise<Response> => {
    const path = url.pathname.replace(`/api/v2/projects/${KEY}/`, `/api/v2/projects/${real.key}/`);
    const res = await send(real.h, `${path}${url.search}`);
    const text = await res.text();
    return json(res.status, JSON.parse(text));
  };
  return {
    ...defaultBoard(),
    queue: [row("CR-OLD", 5, "COMPLETED"), row("CR-A", 10, "IN_PROGRESS"), row("CR-B", 20, "PENDING")],
    stretch: (url) => forward(url),
    extent: (url) => forward(url),
  };
}

/** Open the Timeline at `at` on the scene's board, following now. */
async function open(s: Scene, at: number): Promise<void> {
  clock(at);
  await mountTimeline(pageBoard(s.board), TIMELINE_PATH, {}, holdIntervals);
  await settleTwice();
  expect(reachesNow(view(), at), "the view opens fitted to CR-A and reaches now").toBe(true);
}

function sessionMark(id: string): HTMLElement {
  return mark("timeline-session", "data-session-id", id);
}

function onLane(testid: string, lane: string): HTMLElement[] {
  return all(testid, timelinePane()).filter((el) => laneHolding(el) === lane);
}

/** The reviewer ended at its last report, abandoned, with abandoned written after it on its lane. */
function expectEndedAtItsLastReport(s: Scene): void {
  expectDrawnToItsLastReport(s);
  expectAbandonedAfterIt();
}

/** The reviewer drawn abandoned, to its last report and no further. */
function expectDrawnToItsLastReport(s: Scene): void {
  const verify = sessionMark(s.verify);
  expect(verify.getAttribute("data-state"), "the reviewer is drawn abandoned").toBe("abandoned");
  expect(numberAttr(verify, "data-end"), "drawn to its last report, m12, and no further").toBe(VERIFY_LAST);
}

/**
 * Abandoned written after the reviewer on its lane, from its last report on:
 * where the scope picked runs on past it.
 */
function expectAbandonedAfterIt(): void {
  const after = onLane("timeline-abandoned", "role:VERIFY");
  expect(after, "abandoned is written after it, once").toHaveLength(1);
  expect(numberAttr(after[0]!, "data-start"), "from its last report on").toBe(VERIFY_LAST);
}

/** The orchestrator's session at work, with no end, however long it has been silent. */
function expectOrchestratorAtWork(s: Scene): void {
  const orch = sessionMark(s.orch);
  expect(orch.getAttribute("data-state")).toBe("running");
  expect(orch.hasAttribute("data-end"), "an orchestrator's open session is drawn with no end").toBe(false);
  expect(onLane("timeline-abandoned", `orchestrator:${ORCH}`), "nor abandoned after it").toHaveLength(0);
}

/** A board read made since `before`. */
function readsSince(before: { stretches: number; extents: number }) {
  return { stretches: stretchReads().length - before.stretches, extents: extentReads().length - before.extents };
}

function readsNow() {
  return { stretches: stretchReads().length, extents: extentReads().length };
}

describe("on a tab that follows now, an agent the board takes for lost after the page read it", () => {
  test("the clock's tick alone, once the project's time for lost has passed with nothing reported, ends it at its last report, abandoned, and asks the board for nothing", async () => {
    const s = await scene("timeline-open-lost-tick", "CR-B");
    await open(s, m(20));
    const before = sessionMark(s.verify);
    expect(before.getAttribute("data-state"), "silent eight minutes at the read, the reviewer is at work").toBe("running");
    expect(before.hasAttribute("data-end")).toBe(false);
    // The wave, where the coder works on to now, has room after the reviewer.
    await choose("wave", "12");
    expect(onLane("timeline-abandoned", "role:VERIFY"), "at work at the read: nothing of the kind").toHaveLength(0);
    await choose("cr", "CR-A");

    clock(m(23));
    const reads = readsNow();
    await tick();

    expect(readsSince(reads), "the tick reads nothing of the timeline").toEqual({ stretches: 0, extents: 0 });
    expectDrawnToItsLastReport(s);
    const green = sessionMark(s.green);
    expect(green.getAttribute("data-state"), "the coder, silent four minutes, is still at work").toBe("running");
    expect(green.hasAttribute("data-end")).toBe(false);
    expectOrchestratorAtWork(s);
    await choose("wave", "12");
    expectAbandonedAfterIt();
  });

  test("when only another agent's report comes in, the one read it costs ends the lost one at its last report", async () => {
    const s = await scene("timeline-open-lost-report", "CR-B");
    await open(s, m(20));
    // The wave, where the coder works on to now, has room after the reviewer.
    await choose("wave", "12");
    expect(onLane("timeline-abandoned", "role:VERIFY"), "at work at the read: nothing of the kind").toHaveLength(0);
    await choose("cr", "CR-A");

    await report(s.board, s.green, m(23), 0.4);
    const reads = readsNow();
    await frame("sessions");
    await settleTwice();

    expect(readsSince(reads), "the report costs its one read of the newest stretch, and no extent").toEqual({ stretches: 1, extents: 0 });
    expectDrawnToItsLastReport(s);
    expect(sessionMark(s.green).getAttribute("data-state"), "the coder who reported is at work").toBe("running");
    expectOrchestratorAtWork(s);
    await choose("wave", "12");
    expectAbandonedAfterIt();
  });

  test("an orchestrator silent three times as long as the time for lost stays at work through the tick and a report", async () => {
    // The orchestrator runs CR-A, still open, its session on it: CR-A runs
    // on to now, with room after the reviewer.
    const s = await scene("timeline-open-orch-silent", "CR-B", false, "CR-A");
    await open(s, m(20));

    await report(s.board, s.green, m(30), 0.4);
    await frame("sessions");
    await settleTwice();
    clock(m(31));
    await tick();
    // Following now has moved on; zoomed out to the whole release, the
    // reviewer's work is in view again.
    for (let i = 0; i < 40 && !isDisabled(zoomButton("out")); i++) await actThenSettle(() => zoomButton("out").click());

    expectOrchestratorAtWork(s);
    expectEndedAtItsLastReport(s);
  });

  test("close in at now, the summary stops counting it among the agents at work once the time for lost has passed", async () => {
    const s = await scene("timeline-open-lost-summary", "CR-B");
    await open(s, m(20));
    for (let i = 0; i < 40 && !isDisabled(zoomButton("in")); i++) await actThenSettle(() => zoomButton("in").click());
    const back = all("timeline-now", timelinePane());
    expect(back, "five minutes about CR-A's middle don't reach now: the way back is offered").toHaveLength(1);
    await actThenSettle(() => back[0]!.click());
    expect(view().until - view().since, "five minutes").toBe(5 * MINUTE);
    expect(reachesNow(view(), m(20)), "at now").toBe(true);
    const actors = () => {
      const said = all("timeline-summary-actors", timelinePane());
      expect(said, "the summary says its agents at work once").toHaveLength(1);
      return numberAttr(said[0]!, "data-count");
    };
    expect(actors(), "the orchestrator, the reviewer and the coder at work").toBe(3);

    clock(m(23));
    await tick();

    expect(reachesNow(view(), m(23)), "the view still follows now").toBe(true);
    expect(actors(), "the reviewer, lost since m12, is no longer counted; the silent orchestrator still is").toBe(2);
    expect(marks("timeline-session", "data-session-id", s.verify), "nor drawn in the five minutes at now").toHaveLength(0);
  });

  test("far out, the reviewer's shape on CR-A ends at its last report, not at now", async () => {
    const s = await scene("timeline-open-lost-far", "CR-B", true);
    await open(s, m(20));
    for (let i = 0; i < 40 && view().until - view().since < 8 * 24 * HOUR && !isDisabled(zoomButton("out")); i++) {
      await actThenSettle(() => zoomButton("out").click());
    }
    expect(view().until - view().since, "zoomed out past a week").toBeGreaterThanOrEqual(7 * 24 * HOUR);
    expect(reachesNow(view(), m(20)), "still reaching now").toBe(true);
    const shape = () => {
      const found = all("timeline-cr-work", timelinePane()).filter((w) => laneHolding(w) === "role:VERIFY" && w.getAttribute("data-cr") === "CR-A");
      expect(found, "the reviewer's work on CR-A is one shape").toHaveLength(1);
      return found[0]!;
    };
    expect(numberAttr(shape(), "data-end"), "at work at the read, its shape reaches now").toBe(m(20));

    clock(m(23));
    const reads = readsNow();
    await tick();

    expect(readsSince(reads), "the tick reads nothing of the timeline").toEqual({ stretches: 0, extents: 0 });
    expect(numberAttr(shape(), "data-start")).toBe(m(5));
    expect(numberAttr(shape(), "data-end"), "lost, its shape ends at its last report").toBe(VERIFY_LAST);
  });

  test("a fit to CR-A afterwards fits its work up to the reviewer's last report, not up to now", async () => {
    const s = await scene("timeline-open-lost-fit", "CR-B");
    await open(s, m(20));
    clock(m(23));
    await tick();

    await actThenSettle(() => all("timeline-fit", timelinePane())[0]!.click());
    await settleTwice();

    // CR-A's records run from the reviewer's start, m5, to its last report,
    // m12: fitted, a tenth of that either side.
    const pad = Math.round((VERIFY_LAST - m(5)) / 10);
    expect(view(), "fitted to m5..m12").toEqual({ since: m(5) - pad, until: VERIFY_LAST + pad });
    expect(all("timeline-fit", timelinePane())[0]!.getAttribute("aria-pressed"), "and lit as fitted").toBe("true");
  });
});

describe("on a tab that follows now, a session's end the board no longer gives is gone", () => {
  test("a lost agent that reports again is at work again, drawn with no end and no abandoned after it", async () => {
    const s = await scene("timeline-open-lost-back", "CR-A");
    await open(s, m(25));
    const lost = sessionMark(s.verify);
    expect(lost.getAttribute("data-state"), "silent thirteen minutes at the read, the reviewer is lost").toBe("abandoned");
    expect(numberAttr(lost, "data-end")).toBe(VERIFY_LAST);

    await report(s.board, s.verify, m(26), 0.25);
    await report(s.board, s.green, m(26), 0.35);
    await frame("sessions");
    await settleTwice();

    const back = sessionMark(s.verify);
    expect(back.getAttribute("data-state"), "it reported again: at work").toBe("running");
    expect(back.hasAttribute("data-end"), "its old end, m12, is gone").toBe(false);
    expect(onLane("timeline-abandoned", "role:VERIFY"), "and abandoned is no longer written after it").toHaveLength(0);
  });

  test("a session whose end the board's read takes back is at work again, drawn with no end and no done after it", async () => {
    const board = liveBoard();
    const red = board.records.sessions.find((x) => x.id === "s-red-3")!;
    red.endedAt = NOW - 2 * MINUTE;
    red.status = "done";
    clock(NOW);
    await mountTimeline(board, TIMELINE_PATH);
    await settleTwice();
    expect(sessionMark("s-red-3").getAttribute("data-state")).toBe("done");
    expect(numberAttr(sessionMark("s-red-3"), "data-end")).toBe(NOW - 2 * MINUTE);

    clock(NOW + 2 * MINUTE);
    delete red.endedAt;
    red.status = "running";
    red.cost = billed(0.5);
    red.spend.push({ at: NOW + MINUTE, cost: billed(0.5) });
    await frame("sessions");
    await settleTwice();

    const again = sessionMark("s-red-3");
    expect(again.getAttribute("data-state"), "the board's read gives it running").toBe("running");
    expect(again.hasAttribute("data-end"), "the end the read no longer gives is gone").toBe(false);
    expect(
      onLane("timeline-done", "role:RED").filter((d) => numberAttr(d, "data-start") === NOW - 2 * MINUTE),
      "no done is written from the end taken back",
    ).toHaveLength(0);
  });
});
