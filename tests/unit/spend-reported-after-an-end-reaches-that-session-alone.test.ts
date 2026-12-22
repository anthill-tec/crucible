// Spend may still arrive after a session's end: it changes that session's
// totals, and nothing else. It is no sign of life for the same agent's newer
// open session, and it does not touch the agent's live row.
//
// Every board runs in process on a ":memory:" store. The server's
// configuration directory is an empty scratch one. The clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import {
  addProject,
  endSession,
  liveAgent,
  readSession,
  reportSpend,
  setLiveness,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-24T17:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 17, 0, 0);

/** Stale after 30 s, tombstoned after 60 s, pruned after 120 s. */
const WINDOW = { t1_ms: 30_000, t2_ms: 60_000, t3_ms: 120_000 };

const LATE_SPEND = {
  tokens: { input: 8_800, output: 2_100, cacheRead: 120_000, cacheCreation: 4_000, thinking: 1_300 },
  contextTokens: 21_000,
  costUsd: 1.94,
};

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

describe("spend reported on an ended session", () => {
  test("changes that session's totals, is no sign of life for the agent's newer open session, and leaves its live row untouched", async () => {
    serverConfigDir();
    at(0);
    const h = bootInProcess();
    handles.push(h);
    const key = addProject(h);
    await setLiveness(h, key, WINDOW);
    const ended = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });
    at(1_000);
    expect((await endSession(h, { projectKey: key, session: ended, endedAt: T0 + 1_000, endState: "done" })).status).toBe(200);
    const restartedAt = at(2_000);
    const open = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: restartedAt });
    expect((await liveAgent(h, key, "alpha-green"))?.lastSeen).toBe(restartedAt);

    at(40_000);
    const res = await reportSpend(h, { projectKey: key, session: ended, spend: LATE_SPEND });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.changed).toBe(true);
    const late = await readSession(h, key, ended);
    expect(late.spend).toEqual(LATE_SPEND);
    expect(late.status).toBe("ended");
    expect(late.endedAt).toBe(T0 + 1_000);

    const newer = await readSession(h, key, open);
    expect(newer.lastSeen).toBe(restartedAt);
    expect(newer).not.toHaveProperty("spend");
    expect((await liveAgent(h, key, "alpha-green"))?.lastSeen).toBe(restartedAt);

    // Silent since its start, the newer session reads abandoned at its tombstone time.
    at(2_000 + WINDOW.t2_ms + 1_000);
    const silent = await readSession(h, key, open);
    expect(silent.status).toBe("abandoned");
    expect(silent.lastSeen).toBe(restartedAt);
  });
});
