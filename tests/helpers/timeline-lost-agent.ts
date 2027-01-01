// The scene of a Timeline tab left open, following now, while an agent of
// the board goes silent and is taken for lost (tests/integration's
// the-timeline-tab-ends-a-lost-agent-while-it-follows-now.test.ts and
// the-timeline-tab-keeps-a-lost-agents-scope-reaching-now.test.ts).
//
// The page is the real one under happy-dom (tests/helpers/timeline-tab-board.ts
// has the parts it reads). The timeline's two reads are answered by a real
// board in process on a scratch store, its project taking a session for lost
// after ten minutes of silence, its records filed through its own routes, so
// what the read carries is the board's own. The rest of the page's reads are
// the fixture's. One clock serves the board and the page; it is set, never
// slept for. The shell's intervals are held, never armed: a test runs the
// page's ten-second clock tick itself when time has moved on.
//
// A suite that holds intervals calls `releaseHeldIntervals()` in its
// `afterEach`, before the page is unmounted.
import { expect, spyOn } from "bun:test";
import { actThenSettle } from "./ui-mount";
import { send } from "./run-stream-harness";
import { planned } from "./activity-board";
import { endedSession } from "./cr-declaration-board";
import { reportSpend, setLiveness, startedSession } from "./agent-sessions";
import { HOUR, MINUTE, ORCH, T0, clock, timelineBoard, type Board } from "./timeline-board";
import {
  KEY,
  RELEASE,
  TIMELINE_PATH,
  all,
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
} from "./timeline-tab-board";
import { reachesNow, settleTwice } from "./timeline-tab-marks";

/** The shell's clock tick: the interval of ten seconds that moves a page left open on. */
export const CLOCK_TICK_MS = 10_000;

type Held = { fn: () => unknown; ms: number };
let held: Held[] = [];
let restoreTimers: (() => void) | null = null;

/**
 * Put the process's own `setInterval` back and forget the held intervals. The
 * spy goes on while the page's window stands in for the process's own timers,
 * so it comes off before that window goes: restored after the unmount, it
 * would put the dead window's `setInterval` back over the process's own.
 */
export function releaseHeldIntervals(): void {
  restoreTimers?.();
  restoreTimers = null;
  held = [];
}

/** Hold every interval the shell asks for: none is armed, each is kept to be run by the test. */
export function holdIntervals(): void {
  let handle = 0;
  const spy = spyOn(globalThis, "setInterval").mockImplementation(((fn: () => unknown, ms: number) => {
    held.push({ fn, ms });
    handle += 1;
    return handle;
  }) as unknown as typeof setInterval);
  restoreTimers = () => spy.mockRestore();
}

/** The page's clock tick, once, as the shell would run it, and what it leads to. */
export async function tick(): Promise<void> {
  const ticks = held.filter((h) => h.ms === CLOCK_TICK_MS);
  expect(ticks, "the shell asks for one ten-second clock tick").toHaveLength(1);
  await actThenSettle(() => ticks[0]!.fn());
  await settleTwice();
}

/** The clock set to `at`, and the page's clock tick run there. */
export async function tickAt(at: number): Promise<void> {
  clock(at);
  await tick();
}

/**
 * The page's clock tick run at `at`, and what it leads to drawn `laterMs`
 * after, as a browser draws it: the tick's task ends, the page's bindings run
 * in a task of their own, and the clock has moved on by then.
 */
export async function tickAtDrawnLater(at: number, laterMs: number): Promise<void> {
  clock(at);
  const ticks = held.filter((h) => h.ms === CLOCK_TICK_MS);
  expect(ticks, "the shell asks for one ten-second clock tick").toHaveLength(1);
  await actThenSettle(() => {
    ticks[0]!.fn();
    clock(at + laterMs);
  });
  await settleTwice();
}

/** `n` minutes after T0. */
export const m = (n: number): number => T0 + n * MINUTE;

/** Ten minutes of silence and the board takes a session for lost. */
export const LOST_AFTER = 10 * MINUTE;

/** The reviewer's last report in the scene, as the page first reads it. */
export const VERIFY_LAST = m(12);

export interface Scene {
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
export async function scene(name: string, greenCr: string, old = false, orchCr?: string): Promise<Scene> {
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
export async function report(board: Board, session: string, at: number, costUsd: number): Promise<void> {
  clock(at);
  const res = await reportSpend(board.h, { projectKey: board.key, session, spend: { costUsd } });
  expect(res.status, `spend: ${JSON.stringify(res.body)}`).toBe(200);
}

/** `session` reports at `at`, and the page takes the frame that brings it in. */
export async function reportAndFrame(s: Scene, session: string, at: number, costUsd: number): Promise<void> {
  await report(s.board, session, at, costUsd);
  await frame("sessions");
  await settleTwice();
}

/** The page's board: CR-A in progress, CR-B waiting, the timeline's two reads answered by `real` as they stand at the read. */
export function pageBoard(real: Board): TimelineBoard {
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

/** Open the Timeline at `at` on the scene's board, wherever its first view lies. */
export async function openAnywhere(s: Scene, at: number): Promise<void> {
  clock(at);
  await mountTimeline(pageBoard(s.board), TIMELINE_PATH, {}, holdIntervals);
  await settleTwice();
}

/** Open the Timeline at `at` on the scene's board, its view fitted to CR-A reaching now, so following it. */
export async function open(s: Scene, at: number): Promise<void> {
  await openAnywhere(s, at);
  expect(reachesNow(view(), at), "the view opens fitted to CR-A and reaches now").toBe(true);
}

/** Open a fresh tab at `at` on the same board, the open one gone; its view reaching now. */
export async function reopen(s: Scene, at: number): Promise<void> {
  releaseHeldIntervals();
  await open(s, at);
}

/** Open a fresh tab at `at` on the same board, the open one gone, wherever its first view lies. */
export async function reopenAnywhere(s: Scene, at: number): Promise<void> {
  releaseHeldIntervals();
  await openAnywhere(s, at);
}

export function sessionMark(id: string): HTMLElement {
  return mark("timeline-session", "data-session-id", id);
}

export function onLane(testid: string, lane: string): HTMLElement[] {
  return all(testid, timelinePane()).filter((el) => laneHolding(el) === lane);
}

/** The reviewer ended at its last report, abandoned, with abandoned written after it on its lane. */
export function expectEndedAtItsLastReport(s: Scene): void {
  expectDrawnToItsLastReport(s);
  expectAbandonedAfterIt();
}

/** The reviewer drawn abandoned, to its last report and no further. */
export function expectDrawnToItsLastReport(s: Scene): void {
  const verify = sessionMark(s.verify);
  expect(verify.getAttribute("data-state"), "the reviewer is drawn abandoned").toBe("abandoned");
  expect(numberAttr(verify, "data-end"), "drawn to its last report, m12, and no further").toBe(VERIFY_LAST);
}

/**
 * Abandoned written after the reviewer on its lane, from its last report on:
 * where the scope picked runs on past it.
 */
export function expectAbandonedAfterIt(): void {
  const after = onLane("timeline-abandoned", "role:VERIFY");
  expect(after, "abandoned is written after it, once").toHaveLength(1);
  expect(numberAttr(after[0]!, "data-start"), "from its last report on").toBe(VERIFY_LAST);
}

/** The orchestrator's session at work, with no end, however long it has been silent. */
export function expectOrchestratorAtWork(s: Scene): void {
  const orch = sessionMark(s.orch);
  expect(orch.getAttribute("data-state")).toBe("running");
  expect(orch.hasAttribute("data-end"), "an orchestrator's open session is drawn with no end").toBe(false);
  expect(onLane("timeline-abandoned", `orchestrator:${ORCH}`), "nor abandoned after it").toHaveLength(0);
}

export interface Reads {
  stretches: number;
  extents: number;
}

/** The board reads made so far. */
export function readsNow(): Reads {
  return { stretches: stretchReads().length, extents: extentReads().length };
}

/** The board reads made since `before`. */
export function readsSince(before: Reads): Reads {
  return { stretches: stretchReads().length - before.stretches, extents: extentReads().length - before.extents };
}

/** The lane's words a lane may say beyond its marks. */
export const LANE_WORDS = ["timeline-not-started", "timeline-idle", "timeline-done", "timeline-abandoned", "timeline-end-unknown"];

export interface Says {
  /** The session's mark, null while the view holds none of it. */
  mark: { state: string | null; end: number | null } | null;
  words: string[];
}

/** What the page says of `session` on `lane`: its mark where it is on show, and every word on its lane with its span. */
export function saysOf(session: string, lane: string): Says {
  const drawn = marks("timeline-session", "data-session-id", session);
  expect(drawn.length, `timeline-session ${session} is drawn once at most`).toBeLessThanOrEqual(1);
  const el = drawn[0];
  const words = LANE_WORDS.flatMap((testid) =>
    onLane(testid, lane).map((w) => `${testid} ${w.getAttribute("data-start")}..${w.getAttribute("data-end")}`),
  ).sort();
  const mark = el === undefined ? null : { state: el.getAttribute("data-state"), end: el.hasAttribute("data-end") ? numberAttr(el, "data-end") : null };
  return { mark, words };
}

/** What the page says of the reviewer: its mark, and every word on its lane with its span. */
export function saysOfTheReviewer(s: Scene): Says {
  const verify = sessionMark(s.verify);
  const words = LANE_WORDS.flatMap((testid) =>
    onLane(testid, "role:VERIFY").map((w) => `${testid} ${w.getAttribute("data-start")}..${w.getAttribute("data-end")}`),
  ).sort();
  return { mark: { state: verify.getAttribute("data-state"), end: numberAttr(verify, "data-end") }, words };
}

/** The summary's figures and states, each part by its own name. */
export function summaryParts(): string[] {
  const summary = all("timeline-summary", timelinePane());
  expect(summary, "the Timeline shows one summary").toHaveLength(1);
  return [...summary[0]!.querySelectorAll<HTMLElement>('[data-testid^="timeline-summary-"]')].map((p) => {
    const figure = p.getAttribute("data-ms") ?? p.getAttribute("data-count");
    return `${p.getAttribute("data-testid")}=${figure ?? (p.textContent ?? "").trim()}`;
  });
}

/** The summary's length in its own words (close in: the minutes on show of the scope's). */
export function summaryLengthWords(): string {
  const length = all("timeline-summary-length", timelinePane());
  expect(length, "the summary says one length").toHaveLength(1);
  return (length[0]!.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The fit, as the page holds it: the view and whether *fit* is lit. */
export function fitted(): { view: { since: number; until: number }; lit: string | null } {
  return { view: view(), lit: all("timeline-fit", timelinePane())[0]!.getAttribute("aria-pressed") };
}

/** *fit* clicked, and what it leads to. */
export async function fit(): Promise<void> {
  await actThenSettle(() => all("timeline-fit", timelinePane())[0]!.click());
  await settleTwice();
}

/** Zoomed in as far as it goes, then brought back to now where now is out of view. */
export async function closeInAtNow(): Promise<void> {
  for (let i = 0; i < 40 && !isDisabled(zoomButton("in")); i++) await actThenSettle(() => zoomButton("in").click());
  const back = all("timeline-now", timelinePane());
  if (back.length === 1) await actThenSettle(() => back[0]!.click());
  await settleTwice();
}
