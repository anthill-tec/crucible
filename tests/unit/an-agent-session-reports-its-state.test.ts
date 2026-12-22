// A session reports its state as it works: working, blocked or done, with an
// optional short message. The session reads its latest state and when it
// came; the report is its agent's sign of life and shows on the live agent as
// its message. Done is a state, not an end: the session stays open until its
// end is reported, and a state report after the end is refused.
//
// Each state report and each spend report is telemetry, kept with its time:
// one session's read by id gives them, newest first; the list read does not.
//
// Every board runs in process on a ":memory:" store, with the server's
// configuration directory pointed at an empty scratch one, so no operator file
// decides a limit. The clock is fixed with bun:test's `setSystemTime`, which
// the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import {
  activeCycle,
  addProject,
  endSession,
  errorOf,
  listSessions,
  liveAgent,
  readSession,
  reportSpend,
  reportState,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-23T08:00:00Z. */
const T0 = Date.UTC(2026, 11, 23, 8, 0, 0);

const SPEND = {
  tokens: { input: 2_400, output: 610, cacheRead: 88_000, cacheCreation: 4_200, thinking: 1_100 },
  contextTokens: 18_000,
  costUsd: 0.58,
};

let handle: BoardHandle | undefined;

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
  restoreServerLimitsFixture();
});

function boot(): BoardHandle {
  serverConfigDir();
  handle = bootInProcess();
  return handle;
}

/** The clock at `ms` after T0. */
function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

/** A project with one GREEN session started on an active cycle at T0. */
async function greenSession(h: BoardHandle): Promise<{ key: string; id: string }> {
  at(0);
  const key = addProject(h);
  const { cycleId } = activeCycle(h, key, "ALPHA-1");
  const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", cycleId, startedAt: T0 });
  return { key, id };
}

describe("a session's state", () => {
  test("a state report is stored with its message and its time, and the session reads the latest one", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    at(1_000);
    const first = await reportState(h, { projectKey: key, session: id, state: "working", message: "reading the spec" });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.ok).toBe(true);
    expect(first.body.session).toBe(id);

    const blockedAt = at(2_000);
    const second = await reportState(h, { projectKey: key, session: id, state: "blocked", message: "waiting on a ruling" });
    expect(second.status).toBe(200);

    const session = await readSession(h, key, id);
    expect(session.latestState).toEqual({ state: "blocked", message: "waiting on a ruling", at: blockedAt });
    const listed = await listSessions(h, key);
    expect(listed.length).toBe(1);
    expect(listed[0]!.latestState).toEqual({ state: "blocked", message: "waiting on a ruling", at: blockedAt });
  });

  test("a state report with no message stores the state alone", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const reportedAt = at(3_000);
    const res = await reportState(h, { projectKey: key, session: id, state: "working" });

    expect(res.status).toBe(200);
    const latest = (await readSession(h, key, id)).latestState;
    expect(latest).toEqual({ state: "working", at: reportedAt });
    expect(latest).not.toHaveProperty("message");
  });

  test("a report naming the agent id goes to that agent's open session", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const reportedAt = at(4_000);
    const res = await reportState(h, { projectKey: key, agentId: "alpha-green", state: "blocked", message: "red suite flaky" });

    expect(res.status).toBe(200);
    expect(res.body.session).toBe(id);
    expect((await readSession(h, key, id)).latestState).toEqual({
      state: "blocked",
      message: "red suite flaky",
      at: reportedAt,
    });
  });

  test("a state report is its agent's sign of life and shows on the live agent as its message", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    expect((await liveAgent(h, key, "alpha-green"))?.lastSeen).toBe(T0);

    const reportedAt = at(90_000);
    const res = await reportState(h, { projectKey: key, session: id, state: "blocked", message: "waiting on a ruling" });

    expect(res.status).toBe(200);
    const agent = await liveAgent(h, key, "alpha-green");
    expect(agent?.lastSeen).toBe(reportedAt);
    expect(String(agent?.message)).toContain("waiting on a ruling");
  });

  test("done is a state, not an end: the session stays open and takes later reports", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const doneAt = at(5_000);
    const done = await reportState(h, { projectKey: key, session: id, state: "done", message: "all green" });
    expect(done.status).toBe(200);

    const session = await readSession(h, key, id);
    expect(session.latestState).toEqual({ state: "done", message: "all green", at: doneAt });
    expect(session.status).toBe("open");
    expect(session).not.toHaveProperty("endState");
    expect(session).not.toHaveProperty("endedAt");

    // Still the agent's open session: a report by agent id reaches it.
    at(6_000);
    const spent = await reportSpend(h, { projectKey: key, agentId: "alpha-green", spend: SPEND });
    expect(spent.status).toBe(200);
    expect(spent.body.session).toBe(id);
  });

  test("a state other than working, blocked or done is refused with a 400 naming the field, and nothing is stored", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    at(1_000);
    const unknown = await reportState(h, { projectKey: key, session: id, state: "finished" });
    const missing = await reportState(h, { projectKey: key, session: id, message: "no state given" });

    for (const res of [unknown, missing]) {
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(errorOf(res)).toContain("state");
    }
    const session = await readSession(h, key, id);
    expect(session).not.toHaveProperty("latestState");
    expect(session.telemetry).toEqual([]);
  });

  test("a message that is not text is refused with a 400 naming the field, and nothing is stored", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    at(1_000);
    const res = await reportState(h, { projectKey: key, session: id, state: "working", message: 42 });

    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(errorOf(res)).toContain("message");
    const session = await readSession(h, key, id);
    expect(session).not.toHaveProperty("latestState");
    expect(session.telemetry).toEqual([]);
  });

  test("a state report after the session's end is refused, and the end stands", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    at(10_000);
    const ended = await endSession(h, { projectKey: key, session: id, endedAt: T0 + 10_000, endState: "done", verdict: "green" });
    expect(ended.status).toBe(200);

    at(11_000);
    const res = await reportState(h, { projectKey: key, session: id, state: "working", message: "one more thing" });

    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.ok).toBe(false);
    const session = await readSession(h, key, id);
    expect(session.endState).toBe("done");
    expect(session.endedAt).toBe(T0 + 10_000);
    expect(session.status).toBe("ended");
    expect(session).not.toHaveProperty("latestState");
    expect(session.telemetry).toEqual([]);
  });

  test("a state report on an unknown session is a 404 naming it; on an agent with no open session a 409 saying so", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    at(1_000);
    const unknown = await reportState(h, { projectKey: key, session: "no-such-session", state: "working" });
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown)).toContain("no-such-session");

    const noneOpen = await reportState(h, { projectKey: key, agentId: "never-started", state: "working" });
    expect(noneOpen.status).toBe(409);
    expect(errorOf(noneOpen)).toContain("never-started");
    expect(errorOf(noneOpen)).toContain("no open session");

    expect(await readSession(h, key, id)).not.toHaveProperty("latestState");
  });
});

describe("a session's telemetry", () => {
  test("each state and spend report is kept with its time, and the read by id gives them newest first", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const t1 = at(1_000);
    expect((await reportState(h, { projectKey: key, session: id, state: "working", message: "reading the spec" })).status).toBe(200);
    const t2 = at(2_000);
    expect((await reportSpend(h, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);
    const t3 = at(3_000);
    expect((await reportState(h, { projectKey: key, session: id, state: "blocked", message: "waiting on a ruling" })).status).toBe(200);
    const t4 = at(4_000);
    expect((await reportSpend(h, { projectKey: key, session: id, spend: { tokens: { output: 900 } } })).status).toBe(200);
    const t5 = at(5_000);
    expect((await reportState(h, { projectKey: key, session: id, state: "done" })).status).toBe(200);

    const session = await readSession(h, key, id);
    expect(session.telemetry).toEqual([
      { kind: "state", state: "done", at: t5 },
      { kind: "spend", spend: { tokens: { output: 900 } }, at: t4 },
      { kind: "state", state: "blocked", message: "waiting on a ruling", at: t3 },
      { kind: "spend", spend: SPEND, at: t2 },
      { kind: "state", state: "working", message: "reading the spec", at: t1 },
    ]);
    // The session itself keeps the latest totals and the latest state.
    expect(session.spend).toEqual({ ...SPEND, tokens: { ...SPEND.tokens, output: 900 } });
    expect(session.latestState).toEqual({ state: "done", at: t5 });
  });

  test("the list read carries no telemetry, and a session never reported on reads an empty telemetry by id", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    const quiet = await startedSession(h, { projectKey: key, agentId: "quiet-orchestrator", role: "ORCHESTRATOR", startedAt: T0 });
    at(1_000);
    expect((await reportState(h, { projectKey: key, session: id, state: "working" })).status).toBe(200);

    const listed = await listSessions(h, key);
    expect(listed.map((entry) => entry.id).sort()).toEqual([id, quiet].sort());
    for (const entry of listed) expect(entry).not.toHaveProperty("telemetry");

    expect((await readSession(h, key, id)).telemetry).toEqual([{ kind: "state", state: "working", at: T0 + 1_000 }]);
    expect((await readSession(h, key, quiet)).telemetry).toEqual([]);
  });

  test("one session's telemetry holds only its own reports", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    const other = await startedSession(h, { projectKey: key, agentId: "mainline", role: "ORCHESTRATOR", startedAt: T0 });

    const mine = at(1_000);
    expect((await reportState(h, { projectKey: key, session: id, state: "working", message: "mine" })).status).toBe(200);
    const theirs = at(2_000);
    expect((await reportState(h, { projectKey: key, session: other, state: "blocked", message: "theirs" })).status).toBe(200);

    expect((await readSession(h, key, id)).telemetry).toEqual([{ kind: "state", state: "working", message: "mine", at: mine }]);
    expect((await readSession(h, key, other)).telemetry).toEqual([
      { kind: "state", state: "blocked", message: "theirs", at: theirs },
    ]);
  });
});
