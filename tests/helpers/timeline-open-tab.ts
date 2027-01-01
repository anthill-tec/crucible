// A Timeline tab left open on `?cr=CR-A` beside a tab opened fresh at the
// same moment, on a real board in process (tests/integration's
// the-timeline-tab-left-open-says-what-a-fresh-tab-says.test.ts).
//
// The page is the real one under happy-dom, its timeline's two reads answered
// by a real board in process on a scratch store, its project taking a session
// for lost after ten minutes of silence; every record is filed through the
// board's own routes. One clock serves the board and the page; it is set,
// never slept for. The shell's intervals are held (tests/helpers/
// timeline-lost-agent.ts): the test runs the page's ten-second tick itself, at
// each ten seconds of the clock, as the shell would.
//
// A report that moves nothing (the same state again) is a sign of life the
// board keeps but announces by no frame, as the board does
// (`Store.reportAgentSessionState`); a report that moves a figure is followed
// by the frame the board sends. The test sends the page only the frames the
// board would.
import { expect } from "bun:test";
import { actThenSettle } from "./ui-mount";
import { planned } from "./activity-board";
import { reportSpend, reportState, setLiveness, startedSession } from "./agent-sessions";
import { HOUR, MINUTE, T0, ORCH, clock, timelineBoard, type Board } from "./timeline-board";
import {
  RELEASE,
  TIMELINE_PATH,
  all,
  extentReads,
  frame,
  json,
  marks,
  mountTimeline,
  squash,
  stretchReads,
  timelinePane,
  view,
  type TimelineBoard,
} from "./timeline-tab-board";
import { settleTwice } from "./timeline-tab-marks";
import { LANE_WORDS, holdIntervals, pageBoard, releaseHeldIntervals, tick, summaryParts, type Reads } from "./timeline-lost-agent";

export const SECOND = 1_000;
/** Ten minutes of silence and the board takes a session for lost. */
export const LOST_AFTER = 10 * MINUTE;
/** The page's clock tick. */
export const TICK = 10 * SECOND;
/** An agent that keeps saying it works says so every fifteen seconds. */
export const REPEAT = 15 * SECOND;

/** `n` minutes after T0. */
export const m = (n: number): number => T0 + n * MINUTE;

/** The address both tabs are at: CR-A. */
export const CR_A_PATH = `${TIMELINE_PATH}?cr=CR-A`;

export interface Agent {
  id: string;
  session: string;
  /** Every sign of life the board was given, in order. */
  seen: number[];
  /** Whether the test keeps it at work, saying the same state every 15 s. */
  repeats: boolean;
}

export interface OpenScene {
  board: Board;
  orch: string;
  agents: Agent[];
  /** When the page's board answers the timeline's reads with a failure instead. */
  failing: boolean;
  /** The clock at each stretch read the page made. */
  stretchTimes: number[];
}

export interface AgentSpec {
  id: string;
  role: string;
  startedAt: number;
  /** Its reports up to the scene's start: a spend report moving its cost at each. */
  reports: number[];
  repeats?: boolean;
}

/**
 * The board: its orchestrator's session open since m0 on no CR and silent
 * since (an orchestrator is never lost); CR-A in progress, CR-B waiting; and
 * on CR-A the agents given, each started and reporting as said.
 */
export async function openScene(name: string, agents: AgentSpec[]): Promise<OpenScene> {
  const board = await timelineBoard(name, [RELEASE]);
  await setLiveness(board.h, board.key, { t1_ms: 2 * MINUTE, t2_ms: LOST_AFTER, t3_ms: 12 * HOUR });
  await planned(board, "CR-A", { release: RELEASE, wave: "12" });
  await planned(board, "CR-B", { release: RELEASE, wave: "12" });
  clock(m(0));
  const orch = await startedSession(board.h, { projectKey: board.key, agentId: ORCH, role: "ORCHESTRATOR", actor: "orchestrator" });
  const made: Agent[] = [];
  for (const spec of [...agents].sort((a, b) => a.startedAt - b.startedAt)) {
    clock(spec.startedAt);
    const session = await startedSession(board.h, { projectKey: board.key, agentId: spec.id, role: spec.role, cr: "CR-A" });
    made.push({ id: spec.id, session, seen: [spec.startedAt], repeats: spec.repeats === true });
  }
  const s: OpenScene = { board, orch, agents: made, failing: false, stretchTimes: [] };
  const reports = agents.flatMap((spec) => spec.reports.map((at) => ({ id: spec.id, at }))).sort((a, b) => a.at - b.at);
  for (const r of reports) await spendReport(s, r.id, r.at);
  return s;
}

export function agent(s: OpenScene, id: string): Agent {
  const found = s.agents.find((a) => a.id === id);
  if (found === undefined) throw new Error(`no agent ${id} in the scene`);
  return found;
}

let spent = 0;
/** A spend report of `id` at `at` that moves its cost, through the board's own route: no frame sent. */
async function spendReport(s: OpenScene, id: string, at: number): Promise<void> {
  const a = agent(s, id);
  clock(at);
  spent += 0.01;
  const res = await reportSpend(s.board.h, { projectKey: s.board.key, session: a.session, spend: { costUsd: Math.round((0.1 + spent) * 100) / 100 } });
  expect(res.status, `spend: ${JSON.stringify(res.body)}`).toBe(200);
  a.seen.push(at);
}

/** `id` reports a moved cost at `at` while the tab is open, and the page takes the frame the board sends for it. */
export async function reportsAndFrames(s: OpenScene, id: string, at: number): Promise<void> {
  await spendReport(s, id, at);
  await frame("sessions");
  await settleTwice();
}

/** `id` says "working" at `at`, through the board's own route: the first time a moved state. */
async function sayWorking(s: OpenScene, id: string, at: number): Promise<boolean> {
  const a = agent(s, id);
  clock(at);
  const res = await reportState(s.board.h, { projectKey: s.board.key, session: a.session, state: "working" });
  expect(res.status, `state: ${JSON.stringify(res.body)}`).toBe(200);
  a.seen.push(at);
  return res.body.changed === true;
}

/** Every agent the test keeps at work says "working" once at `at`; the first such report moves its state, and the board announces it. */
export async function firstWorking(s: OpenScene, at: number): Promise<void> {
  for (const a of s.agents.filter((x) => x.repeats)) await sayWorking(s, a.id, at);
}

/** The page's board: the timeline's two reads answered by the real board, or by a failure while `failing`; each stretch read's time kept. */
export function openPageBoard(s: OpenScene): TimelineBoard {
  const real = pageBoard(s.board);
  const down = () => json(503, { ok: false, error: "the board is away" });
  return {
    ...real,
    stretch: (url, answer) => {
      s.stretchTimes.push(Date.now());
      return s.failing ? down() : real.stretch!(url, answer);
    },
    extent: (url, answer) => (s.failing ? down() : real.extent!(url, answer)),
  };
}

/** Open the Timeline at `CR_A_PATH` at `at`, as a fresh tab does; the one open before gone. */
export async function openAt(s: OpenScene, at: number): Promise<void> {
  releaseHeldIntervals();
  clock(at);
  await mountTimeline(openPageBoard(s), CR_A_PATH, {}, holdIntervals);
  await settleTwice();
}

export function readsNow(): Reads {
  return { stretches: stretchReads().length, extents: extentReads().length };
}

export function readsSince(before: Reads): Reads {
  const now = readsNow();
  return { stretches: now.stretches - before.stretches, extents: now.extents - before.extents };
}

/**
 * Where the page stands on what the board has told it: for each agent not yet
 * taken for lost, the last sign of life the page was given. The test keeps it
 * beside the page, as the rule says the page must: a read at a threshold gives
 * the page every agent's last sign of life as the board then holds it.
 */
export class Known {
  private last = new Map<string, number>();
  private lost = new Set<string>();
  constructor(private s: OpenScene) {}

  /** What a read at `at` tells the page: each agent's last sign of life by then, and lost where that is ten minutes gone. */
  readAt(at: number): void {
    for (const a of this.s.agents) {
      const seen = a.seen.filter((t) => t <= at).at(-1)!;
      this.last.set(a.id, seen);
      if (at - seen >= LOST_AFTER) this.lost.add(a.id);
      else this.lost.delete(a.id);
    }
  }

  /** Whether some agent's time to be lost, as the page knows it, has come at `at`. */
  due(at: number): string[] {
    return this.s.agents.filter((a) => !this.lost.has(a.id) && at - this.last.get(a.id)! >= LOST_AFTER).map((a) => a.id);
  }

  isLost(id: string): boolean {
    return this.lost.has(id);
  }
}

export interface TickRecord {
  at: number;
  due: string[];
  reads: Reads;
}

/**
 * Time runs from `from` (exclusive) to `to` (inclusive): each agent the test
 * keeps at work says "working" every fifteen seconds, seven seconds past each
 * quarter minute (so never at a tick), with no frame; the page's tick runs at
 * each ten seconds of the clock. What each tick read is kept, beside what the
 * page knew was due then; `known` is moved on by each tick that read.
 */
export async function runTo(s: OpenScene, known: Known, from: number, to: number, afterTick: (at: number) => void = () => {}): Promise<TickRecord[]> {
  const out: TickRecord[] = [];
  const steps: Array<{ at: number; kind: "say" | "tick" }> = [];
  for (let t = from - (from % TICK) + TICK; t <= to; t += TICK) steps.push({ at: t, kind: "tick" });
  for (let t = from - (from % REPEAT) + 7 * SECOND; t <= to; t += REPEAT) if (t > from) steps.push({ at: t, kind: "say" });
  steps.sort((a, b) => a.at - b.at);
  for (const step of steps) {
    const t = step.at;
    clock(t);
    if (step.kind === "say") {
      for (const a of s.agents.filter((x) => x.repeats)) await sayWorking(s, a.id, t);
      continue;
    }
    const due = known.due(t);
    const before = readsNow();
    await tick();
    const reads = readsSince(before);
    if (reads.stretches > 0 && !s.failing) known.readAt(t);
    out.push({ at: t, due, reads });
    afterTick(t);
  }
  return out;
}

/**
 * The reads the ticks made, against the rule: a tick at which some agent's
 * time to be lost has come reads one stretch about now and one extent of the
 * fitted scope; any other tick reads nothing.
 */
export function expectReadsOnlyAtThresholds(ticks: TickRecord[]): void {
  for (const t of ticks) {
    const at = `the tick at m${((t.at - T0) / MINUTE).toFixed(2)}`;
    if (t.due.length > 0) expect(t.reads, `${at}, ${t.due.join(" and ")} due: one read of the stretch about now and one of CR-A's extent`).toEqual({ stretches: 1, extents: 1 });
    else expect(t.reads, `${at}, nobody due: nothing is read`).toEqual({ stretches: 0, extents: 0 });
  }
}

export interface LaneState {
  label: string;
  marks: string[];
  words: string[];
}

export interface TabState {
  view: { since: number; until: number };
  fitLit: string | null;
  summary: string[];
  lanes: Record<string, LaneState>;
  line: string[];
}

/** Everything the tab says at a glance, as it stands, nothing clicked: its view and fit, summary, each lane's label, marks and words, and the line's label. */
export function tabState(): TabState {
  const pane = timelinePane();
  const lanes: Record<string, LaneState> = {};
  for (const lane of all("timeline-lane", pane)) {
    const id = lane.getAttribute("data-lane")!;
    const label = all("timeline-lane-label", pane).filter((l) => l.getAttribute("data-lane") === id);
    const held = (el: Element) => el.closest('[data-testid="timeline-lane"]') === lane;
    lanes[id] = {
      label: squash(label[0]),
      marks: all("timeline-session", pane)
        .filter(held)
        .map((el) => `${el.getAttribute("data-session-id")} ${el.getAttribute("data-state")} ${el.getAttribute("data-start")}..${el.getAttribute("data-end")}`)
        .sort(),
      words: LANE_WORDS.flatMap((testid) => all(testid, pane).filter(held).map((w) => `${testid} ${w.getAttribute("data-start")}..${w.getAttribute("data-end")}`)).sort(),
    };
  }
  const line = all("timeline-line-label", pane).map((l) => `${l.hidden ? "hidden" : "shown"} ${squash(l)}`);
  return { view: view(), fitLit: all("timeline-fit", pane)[0]!.getAttribute("aria-pressed"), summary: summaryParts(), lanes, line };
}

/** The session's mark on the tab as it stands: its state and end. */
export function markOf(session: string): { state: string | null; end: string | null } | null {
  const drawn = marks("timeline-session", "data-session-id", session);
  expect(drawn.length, `timeline-session ${session} is drawn once at most`).toBeLessThanOrEqual(1);
  const el = drawn[0];
  return el === undefined ? null : { state: el.getAttribute("data-state"), end: el.getAttribute("data-end") };
}

/** Hide the tab or show it again, as a browser does, and what that leads to. */
export async function setHidden(hidden: boolean): Promise<void> {
  await actThenSettle(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settleTwice();
}

/** The padding a fit puts either side of a scope's records: a tenth of them. */
export function fitOf(first: number, last: number): { since: number; until: number } {
  const pad = Math.round((last - first) / 10);
  return { since: first - pad, until: last + pad };
}
