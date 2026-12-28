// An agent the board takes for lost is drawn to its last report and no
// further, then *abandoned*; it is counted at work at no later moment.
//
// The read gives such a session, never ended, with the time of its last
// report as its end and as abandoned; an orchestrator's open session is never
// taken for lost, however long it is silent; a session that reports again is
// at work again. A stretch after the last report does not take the lost
// session in, however many of them the board holds, and a CR's extent ends at
// its last report too, where an open session's still reaches now.
//
// A page that holds the read must tell for itself when a session it holds is
// lost, as time passes: so the read gives the project's own time for lost, and
// when each session never ended was last heard from. Those facts are pinned by
// their values, not by their names.
//
// The wire is described in tests/helpers/timeline-board.ts. Every board runs
// in process on a scratch store; the clock is set for every record, and the
// project's sessions are taken for lost after six hours of silence.
import { afterEach, describe, expect, test } from "bun:test";
import { planned } from "../helpers/activity-board.ts";
import { reportSpend, setLiveness, startedSession } from "../helpers/agent-sessions.ts";
import {
  HOUR,
  MINUTE,
  ORCH,
  T0,
  clock,
  extentRaw,
  sessionOf,
  stopTimelineBoards,
  timeline,
  timelineBoard,
} from "../helpers/timeline-board.ts";
import type { Board, TimelineWire } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

/** Six hours of silence and a session is lost. */
const LOST_AFTER = 6 * HOUR;

/** A board whose project takes a session for lost after six hours of silence, with CR-A and CR-B planned. */
async function lostBoard(name: string): Promise<Board> {
  const b = await timelineBoard(name, ["9.1.0"]);
  await setLiveness(b.h, b.key, { t1_ms: HOUR, t2_ms: LOST_AFTER, t3_ms: 12 * HOUR });
  await planned(b, "CR-A", { wave: "1" });
  await planned(b, "CR-B", { wave: "1" });
  return b;
}

async function startAt(b: Board, ms: number, body: Record<string, unknown>): Promise<string> {
  clock(ms);
  return startedSession(b.h, { projectKey: b.key, ...body });
}

/** A spend report of the session at `ms`: its sign of life. */
async function reportAt(b: Board, session: string, ms: number, costUsd: number): Promise<void> {
  clock(ms);
  const res = await reportSpend(b.h, { projectKey: b.key, session, spend: { costUsd } });
  expect(res.status, `spend: ${JSON.stringify(res.body)}`).toBe(200);
}

/** The read's own figures, outside its lists of records: where the project's settings ride. */
const RECORD_LISTS = new Set(["lanes", "sessions", "runs", "states", "cycles", "merges", "events", "gates", "messages"]);

function figuresOf(value: unknown, out: number[] = []): number[] {
  if (typeof value === "number") out.push(value);
  else if (Array.isArray(value)) for (const v of value) figuresOf(v, out);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) figuresOf(v, out);
  return out;
}

function readFigures(read: TimelineWire): number[] {
  const own = Object.entries(read).filter(([key]) => !RECORD_LISTS.has(key));
  return figuresOf(own.map(([, v]) => v));
}

/** The fields of a session, other than its start, whose value is `at`. */
function fieldsAt(session: Record<string, unknown>, at: number): string[] {
  return Object.entries(session)
    .filter(([key, v]) => key !== "startedAt" && v === at)
    .map(([key]) => key);
}

async function extentOf(b: Board, query: string): Promise<Record<string, unknown>> {
  const answer = await extentRaw(b, query);
  expect(answer.status, `extent?${query}: ${JSON.stringify(answer.body)}`).toBe(200);
  return answer.body;
}

describe("the timeline ends a lost agent at its last report", () => {
  test("a session the board takes for lost, never ended, is given ending at its last report, as abandoned", async () => {
    const b = await lostBoard("timeline-lost");
    const lost = await startAt(b, m(10), { agentId: "lost-green", role: "GREEN", cr: "CR-A" });
    await reportAt(b, lost, m(20), 0.2);
    await reportAt(b, lost, m(30), 0.3);
    // Silent at its start alone: its start was its last report.
    const mute = await startAt(b, m(15), { agentId: "mute-verify", role: "VERIFY", cr: "CR-A" });
    clock(m(30) + LOST_AFTER + HOUR);
    const read = await timeline(b, m(0), m(30) + LOST_AFTER + HOUR);

    expect(sessionOf(read, lost)).toMatchObject({
      agentId: "lost-green",
      lane: "role:GREEN",
      startedAt: m(10),
      endedAt: m(30),
      status: "abandoned",
      cr: "CR-A",
    });
    expect(sessionOf(read, mute)).toMatchObject({
      agentId: "mute-verify",
      startedAt: m(15),
      endedAt: m(15),
      status: "abandoned",
    });
  });

  test("a session silent for less than the time it takes to be lost is still at work, with no end", async () => {
    const b = await lostBoard("timeline-quiet");
    const quiet = await startAt(b, m(10), { agentId: "quiet-red", role: "RED", cr: "CR-A" });
    await reportAt(b, quiet, m(30), 0.3);
    clock(m(30) + LOST_AFTER - MINUTE);
    const read = await timeline(b, m(0), m(30) + LOST_AFTER);

    expect(sessionOf(read, quiet).status).toBe("running");
    expect("endedAt" in sessionOf(read, quiet), "an open session claims no end").toBe(false);
  });

  test("an orchestrator's open session is never taken for lost, however long it is silent", async () => {
    const b = await lostBoard("timeline-orch-silent");
    const orch = await startAt(b, m(0), { agentId: ORCH, role: "ORCHESTRATOR", actor: "orchestrator" });
    clock(m(0) + 3 * LOST_AFTER);
    const read = await timeline(b, m(0), m(0) + 3 * LOST_AFTER);

    expect(sessionOf(read, orch)).toMatchObject({ agentId: ORCH, lane: `orchestrator:${ORCH}`, status: "running" });
    expect("endedAt" in sessionOf(read, orch), "an orchestrator's open session is given no end").toBe(false);
  });

  test("a lost session that reports again is at work again, with no end", async () => {
    const b = await lostBoard("timeline-lost-back");
    const back = await startAt(b, m(10), { agentId: "back-green", role: "GREEN", cr: "CR-A" });
    await reportAt(b, back, m(30), 0.3);
    clock(m(30) + LOST_AFTER + HOUR);
    const lostRead = await timeline(b, m(0), m(30) + LOST_AFTER + HOUR);
    expect(sessionOf(lostRead, back)).toMatchObject({ endedAt: m(30), status: "abandoned" });

    await reportAt(b, back, m(30) + LOST_AFTER + 2 * HOUR, 0.5);
    const backRead = await timeline(b, m(0), m(30) + LOST_AFTER + 3 * HOUR);

    expect(sessionOf(backRead, back).status).toBe("running");
    expect("endedAt" in sessionOf(backRead, back), "a session at work again claims no end").toBe(false);
  });

  test("a stretch after their last reports takes in none of many lost sessions, and still takes in the open ones", async () => {
    const b = await lostBoard("timeline-many-lost");
    const orch = await startAt(b, m(0), { agentId: ORCH, role: "ORCHESTRATOR", actor: "orchestrator" });
    const lost: string[] = [];
    for (let i = 0; i < 40; i++) {
      const id = await startAt(b, m(1 + i), { agentId: `lost-red-${i}`, role: "RED", cr: "CR-A" });
      await reportAt(b, id, m(2 + i), 0.1);
      lost.push(id);
    }
    const open = await startAt(b, m(50), { agentId: "open-green", role: "GREEN", cr: "CR-B" });
    const late = m(60) + LOST_AFTER;
    await reportAt(b, open, late, 0.4);
    clock(late + 10 * MINUTE);
    const read = await timeline(b, late - HOUR, late + 10 * MINUTE);

    expect(read.sessions.map((s) => s.id).sort()).toEqual([orch, open].sort());
    expect(read.lanes.map((lane) => lane.id).sort()).toEqual([`orchestrator:${ORCH}`, "role:GREEN"].sort());

    // Before their last reports they are all there, each ending at its own.
    const early = await timeline(b, m(0), m(60));
    for (let i = 0; i < 40; i++) {
      expect(sessionOf(early, lost[i]!)).toMatchObject({ endedAt: m(2 + i), status: "abandoned" });
    }
  });

  test("a CR's extent ends at its lost session's last report, while an open session's still reaches now", async () => {
    const b = await lostBoard("timeline-lost-extent");
    const lost = await startAt(b, m(10), { agentId: "lost-green", role: "GREEN", cr: "CR-A" });
    await reportAt(b, lost, m(30), 0.3);
    const open = await startAt(b, m(40), { agentId: "open-red", role: "RED", cr: "CR-B" });
    const now = m(30) + LOST_AFTER + HOUR;
    await reportAt(b, open, now - HOUR, 0.4);
    clock(now);

    expect((await extentOf(b, "cr=CR-A")).extent).toEqual({ first: m(10), last: m(30) });
    expect((await extentOf(b, "cr=CR-B")).extent).toEqual({ first: m(40), last: now });
    expect((await extentOf(b, "release=9.1.0")).extent).toEqual({ first: m(10), last: now });
  });

  test("the read gives the project's own time for lost, so a page holding it can tell when a session it holds is lost", async () => {
    const b = await lostBoard("timeline-lost-time");
    const other = await timelineBoard("timeline-lost-time-other", ["9.1.0"]);
    await setLiveness(other.h, other.key, { t1_ms: 30 * MINUTE, t2_ms: 90 * MINUTE, t3_ms: 12 * HOUR });
    clock(m(30));

    const mine = readFigures(await timeline(b, m(0), m(30)));
    expect(mine, "this project takes a session for lost after six hours").toContain(LOST_AFTER);
    const theirs = readFigures(await timeline(other, m(0), m(30)));
    expect(theirs, "the other project, after ninety minutes").toContain(90 * MINUTE);
    expect(theirs, "each read gives its own project's time, not another's").not.toContain(LOST_AFTER);
  });

  test("the read gives when each session never ended was last heard from, an orchestrator's too, and it moves on with its next report", async () => {
    const b = await lostBoard("timeline-last-heard");
    const orch = await startAt(b, m(0), { agentId: ORCH, role: "ORCHESTRATOR", actor: "orchestrator" });
    await reportAt(b, orch, m(7), 0.1);
    const open = await startAt(b, m(10), { agentId: "heard-green", role: "GREEN", cr: "CR-A" });
    await reportAt(b, open, m(20), 0.2);
    await reportAt(b, open, m(30), 0.3);
    clock(m(40));
    const read = await timeline(b, m(0), m(40));

    expect(sessionOf(read, open).status).toBe("running");
    expect(fieldsAt(sessionOf(read, open), m(30)), "the open session's last report, m30, is given").not.toEqual([]);
    expect(fieldsAt(sessionOf(read, orch), m(7)), "the orchestrator's last report, m7, is given").not.toEqual([]);

    await reportAt(b, open, m(45), 0.4);
    clock(m(50));
    const later = await timeline(b, m(0), m(50));
    expect(fieldsAt(sessionOf(later, open), m(45)), "its next report, m45, is given in its place").not.toEqual([]);
    expect(fieldsAt(sessionOf(later, open), m(30)), "and m30 no longer is").toEqual([]);
  });

  test("a CR whose one session is lost has its extent end there, the release's too", async () => {
    const b = await lostBoard("timeline-lost-release");
    const lost = await startAt(b, m(10), { agentId: "lost-green", role: "GREEN", cr: "CR-A" });
    await reportAt(b, lost, m(30), 0.3);
    clock(m(30) + LOST_AFTER + HOUR);

    expect((await extentOf(b, "release=9.1.0&wave=1")).extent).toEqual({ first: m(10), last: m(30) });
    expect((await extentOf(b, "release=9.1.0")).extent).toEqual({ first: m(10), last: m(30) });
  });
});
