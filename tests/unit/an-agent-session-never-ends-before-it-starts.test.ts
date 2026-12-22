// A session never ends before it starts.
//
// - A time a report gives more than five minutes ahead of the board's clock is
//   refused with a 400 naming the field, and nothing is stored; up to five
//   minutes ahead it is accepted and kept as given.
// - An end given no time is the board's now, or the session's start when that
//   is later.
// - An earlier open session that its agent's new start ends never ends before
//   its own start either, as unknown or as abandoned.
//
// Every board runs in process on a ":memory:" store. The server's
// configuration directory is an empty scratch one. The clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import {
  addProject,
  endSession,
  errorOf,
  listSessions,
  liveAgent,
  readSession,
  setLiveness,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-24T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0);

/** How far ahead of the board's clock a reported time may be. */
const SKEW_MS = 5 * 60_000;

/** Stale after 30 s, tombstoned after 60 s, pruned after 120 s. */
const WINDOW = { t1_ms: 30_000, t2_ms: 60_000, t3_ms: 120_000 };

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

/** The clock at `ms` after T0. */
function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

/** A board on an empty configuration directory, its clock at T0, and one project. */
function project(): { h: BoardHandle; key: string } {
  serverConfigDir();
  at(0);
  const h = bootInProcess();
  handles.push(h);
  return { h, key: addProject(h) };
}

describe("a time reported ahead of the board's clock", () => {
  for (const [name, startedAt] of [
    ["a millisecond past the skew", T0 + SKEW_MS + 1],
    ["a day ahead", T0 + 86_400_000],
    ["1e300", 1e300],
  ] as const) {
    test(`a start more than five minutes ahead is refused with a 400 naming startedAt, and nothing is stored: ${name}`, async () => {
      const { h, key } = project();

      const res = await startSession(h, { projectKey: key, agentId: "ahead-red", role: "RED", startedAt });

      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(errorOf(res)).toContain("startedat");
      expect(await listSessions(h, key)).toEqual([]);
      expect(await liveAgent(h, key, "ahead-red")).toBeUndefined();
    });
  }

  test("a start five minutes ahead is accepted, and its start kept as given", async () => {
    const { h, key } = project();

    const id = await startedSession(h, { projectKey: key, agentId: "skewed-red", role: "RED", startedAt: T0 + SKEW_MS });

    expect((await readSession(h, key, id)).startedAt).toBe(T0 + SKEW_MS);
  });

  for (const [name, endedAt] of [
    ["a millisecond past the skew", T0 + SKEW_MS + 1],
    ["1e300", 1e300],
  ] as const) {
    test(`an end more than five minutes ahead is refused with a 400 naming endedAt, and the session stays open: ${name}`, async () => {
      const { h, key } = project();
      const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });

      const res = await endSession(h, { projectKey: key, session: id, endedAt, endState: "done" });

      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(errorOf(res)).toContain("endedat");
      const session = await readSession(h, key, id);
      expect(session.status).toBe("open");
      expect(session).not.toHaveProperty("endedAt");
      expect(session).not.toHaveProperty("endState");
    });
  }

  test("an end five minutes ahead is accepted, and its end kept as given", async () => {
    const { h, key } = project();
    const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });

    const res = await endSession(h, { projectKey: key, session: id, endedAt: T0 + SKEW_MS, endState: "done" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const session = await readSession(h, key, id);
    expect(session.status).toBe("ended");
    expect(session.endedAt).toBe(T0 + SKEW_MS);
  });
});

describe("an end given no time", () => {
  test("is the board's now, or the session's start when that is later", async () => {
    const { h, key } = project();
    const earlier = await startedSession(h, { projectKey: key, agentId: "past-green", role: "GREEN", startedAt: T0 - 60_000 });
    // A dispatcher whose clock runs four minutes ahead of the board's.
    const ahead = await startedSession(h, { projectKey: key, agentId: "ahead-green", role: "GREEN", startedAt: T0 + 240_000 });

    expect((await endSession(h, { projectKey: key, session: earlier, endState: "done" })).status).toBe(200);
    expect((await endSession(h, { projectKey: key, session: ahead, endState: "done" })).status).toBe(200);

    expect((await readSession(h, key, earlier)).endedAt).toBe(T0);
    const read = await readSession(h, key, ahead);
    expect(read.endState).toBe("done");
    expect(read.endedAt).toBe(T0 + 240_000);
  });
});

describe("an earlier open session, ended by its agent's new start", () => {
  test("ends as unknown at its own start when the new start reports an earlier time", async () => {
    const { h, key } = project();
    await setLiveness(h, key, WINDOW);
    const first = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });

    // Inside the tombstone time: the earlier session still reads open.
    at(WINDOW.t2_ms - 30_000);
    const second = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 - 60_000 });

    const ended = await readSession(h, key, first);
    expect(ended.status).toBe("ended");
    expect(ended.endState).toBe("unknown");
    expect(ended.endedAt).toBe(T0);
    expect((await readSession(h, key, second)).startedAt).toBe(T0 - 60_000);
  });

  test("ends as abandoned at its own start when its last sign of life came before that start", async () => {
    const { h, key } = project();
    await setLiveness(h, key, WINDOW);
    // A dispatcher four minutes ahead of the board, then its agent's heartbeat on the board's clock.
    const first = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 + 240_000 });
    at(60_000);
    const beat = await postJson(h, "/api/v2/agents/heartbeat", { projectKey: key, agentId: "alpha-green" });
    expect(beat.status, JSON.stringify(beat.body)).toBe(200);

    at(600_000);
    expect((await readSession(h, key, first)).status).toBe("abandoned");
    await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN" });

    const ended = await readSession(h, key, first);
    expect(ended.status).toBe("ended");
    expect(ended.endState).toBe("abandoned");
    expect(ended.endedAt).toBe(T0 + 240_000);
  });
});
