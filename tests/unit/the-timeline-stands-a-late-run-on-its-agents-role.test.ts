// A run whose agent reported no session at its time stands on its role's lane
// when the board knows the role: a run filed after its agent's session ended
// stands on the role of that agent's session, never on the lane for an
// unknown agent, whether or not the stretch reaches back to the session.
//
// The wire is described in tests/helpers/timeline-board.ts. Every board runs
// in process on a scratch store; the clock is set for every record. The
// agent of each late run never registered and its run names no role: what the
// board knows of its role is its session alone.
import { afterEach, describe, expect, test } from "bun:test";
import { planned } from "../helpers/activity-board.ts";
import { endSession, startedSession } from "../helpers/agent-sessions.ts";
import {
  MINUTE,
  T0,
  clock,
  runAt,
  runOf,
  stopTimelineBoards,
  timeline,
  timelineBoard,
} from "../helpers/timeline-board.ts";
import type { Board } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

/** A GREEN session of `agentId` on CR-A from `from` to `to` minutes, done. */
async function endedGreen(b: Board, agentId: string, from: number, to: number): Promise<string> {
  clock(m(from));
  const session = await startedSession(b.h, { projectKey: b.key, agentId, role: "GREEN", cr: "CR-A" });
  clock(m(to));
  const res = await endSession(b.h, { projectKey: b.key, session, endState: "done", endedAt: m(to) });
  expect(res.status, `end: ${JSON.stringify(res.body)}`).toBe(200);
  return session;
}

async function lateBoard(name: string): Promise<Board> {
  const b = await timelineBoard(name, ["9.1.0"]);
  await planned(b, "CR-A", { wave: "1" });
  return b;
}

describe("a run filed after its agent's session ended stands on that agent's role", () => {
  test("in a stretch that holds the session, the late run stands on the role's lane, not the unknown agent's", async () => {
    const b = await lateBoard("timeline-late-run");
    await endedGreen(b, "late-green", 10, 20);
    const late = runAt(b, "late-green", m(30));
    clock(m(40));
    const read = await timeline(b, m(0), m(60));

    expect(runOf(read, late)).toMatchObject({ agentId: "late-green", lane: "role:GREEN", at: m(30) });
    expect("session" in runOf(read, late), "no session of its agent stood at its time").toBe(false);
    expect(read.lanes.map((lane) => lane.id)).toEqual(["role:GREEN"]);
  });

  test("in a stretch that begins after the session ended, the late run still stands on the role's lane", async () => {
    const b = await lateBoard("timeline-late-run-alone");
    await endedGreen(b, "late-green", 10, 20);
    const late = runAt(b, "late-green", m(30));
    clock(m(40));
    const read = await timeline(b, m(25), m(60));

    expect(runOf(read, late)).toMatchObject({ agentId: "late-green", lane: "role:GREEN", at: m(30) });
    expect(read.lanes.map((lane) => lane.id)).toEqual(["role:GREEN"]);
  });

  test("a run of an agent the board holds no session of, filed with no role, still stands on the unknown lane", async () => {
    const b = await lateBoard("timeline-late-run-unknown");
    await endedGreen(b, "late-green", 10, 20);
    const stranger = runAt(b, "stranger-7", m(30));
    clock(m(40));
    const read = await timeline(b, m(0), m(60));

    expect(runOf(read, stranger).lane).toBe("unknown");
  });
});
