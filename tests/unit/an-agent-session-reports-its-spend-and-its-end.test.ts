// A session's spend and its end, as a dispatcher reports them.
//
// Spend is reported as running totals: the latest report wins, a repeat
// changes nothing, and a category a later report leaves out keeps its last
// value. A report names the session, or the agent id meaning its open
// session, and counts as the agent's sign of life. An end stores when, how
// and with what verdict the session ended; ending it again with the same facts
// changes nothing, and with other facts is refused. Spend reported after the
// end is accepted, since some harnesses report their tokens only then.
//
// Nothing is invented: a field never given is absent, a given 0 reads 0, and a
// malformed value is refused with a 400 naming the field, storing nothing.
//
// Every board runs in process on a ":memory:" store. The clock is moved with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  activeCycle,
  addProject,
  endSession,
  errorOf,
  listSessions,
  liveAgent,
  readSession,
  reportSpend,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-22T10:00:00Z. */
const T0 = Date.UTC(2026, 11, 22, 10, 0, 0);

const FIRST_SPEND = {
  tokens: { input: 1_200, output: 340, cacheRead: 52_000, cacheCreation: 8_100, thinking: 900 },
  contextTokens: 19_400,
  costUsd: 0.42,
};

const LATER_SPEND = {
  tokens: { input: 3_050, output: 1_210, cacheRead: 160_500, cacheCreation: 8_100, thinking: 2_750 },
  contextTokens: 19_400,
  costUsd: 1.37,
};

let handle: BoardHandle | undefined;

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
});

function boot(): BoardHandle {
  handle = bootInProcess();
  return handle;
}

/** A project with one GREEN session started on an active cycle a minute before T0. */
async function greenSession(h: BoardHandle): Promise<{ key: string; id: string }> {
  const key = addProject(h);
  const { cycleId } = activeCycle(h, key, "ALPHA-1");
  const id = await startedSession(h, {
    projectKey: key,
    agentId: "alpha-green",
    role: "GREEN",
    cycleId,
    startedAt: T0 - 60_000,
  });
  return { key, id };
}

describe("a session's spend", () => {
  test("each report gives the running totals, and the latest report wins", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const first = await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });
    expect(first.status).toBe(200);
    expect(first.body.changed).toBe(true);
    expect(first.body.session).toBe(id);
    expect((await readSession(h, key, id)).spend).toEqual(FIRST_SPEND);

    const later = await reportSpend(h, { projectKey: key, session: id, spend: LATER_SPEND });
    expect(later.status).toBe(200);
    expect(later.body.changed).toBe(true);
    // The latest totals, never the sum of the two reports.
    expect((await readSession(h, key, id)).spend).toEqual(LATER_SPEND);
  });

  test("a repeated report changes nothing", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });

    const repeat = await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });

    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
    expect((await readSession(h, key, id)).spend).toEqual(FIRST_SPEND);
  });

  test("a category a later report leaves out keeps its last value", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });

    const partial = await reportSpend(h, { projectKey: key, session: id, spend: { tokens: { output: 800 } } });

    expect(partial.status).toBe(200);
    expect((await readSession(h, key, id)).spend).toEqual({
      tokens: { input: 1_200, output: 800, cacheRead: 52_000, cacheCreation: 8_100, thinking: 900 },
      contextTokens: 19_400,
      costUsd: 0.42,
    });
  });

  test("a report naming the agent id lands on that agent's open session", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await reportSpend(h, { projectKey: key, agentId: "alpha-green", spend: FIRST_SPEND });

    expect(res.status).toBe(200);
    expect(res.body.session).toBe(id);
    expect((await readSession(h, key, id)).spend).toEqual(FIRST_SPEND);
  });

  test("a spend report counts as the agent's sign of life", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const { key, id } = await greenSession(h);
    expect((await liveAgent(h, key, "alpha-green"))?.lastSeen).toBe(T0);

    setSystemTime(new Date(T0 + 90_000));
    const res = await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });

    expect(res.status).toBe(200);
    expect((await liveAgent(h, key, "alpha-green"))?.lastSeen).toBe(T0 + 90_000);
  });

  test("a report naming a session the board does not hold is refused with a 404 naming it", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await reportSpend(h, { projectKey: key, session: "no-such-session", spend: FIRST_SPEND });

    expect(res.status).toBe(404);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain("no-such-session");
    expect(await readSession(h, key, id)).not.toHaveProperty("spend");
  });

  test("a report naming an agent with no open session is refused, saying so, and stores nothing", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await reportSpend(h, { projectKey: key, agentId: "never-started", spend: FIRST_SPEND });

    expect(res.status).toBe(409);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain("never-started");
    expect(errorOf(res)).toContain("no open session");
    expect(await readSession(h, key, id)).not.toHaveProperty("spend");
    expect((await listSessions(h, key)).length).toBe(1);
  });
});

describe("one agent id, many sessions", () => {
  test("starting a session for an agent with one open ends the earlier one as unknown, and the agent's reports go to the new one", async () => {
    const h = boot();
    const key = addProject(h);
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    const earlier = await startedSession(h, { projectKey: key, agentId: "alpha-red", role: "RED", cycleId, startedAt: T0 });
    const later = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-red",
      role: "RED",
      cycleId,
      startedAt: T0 + 60_000,
    });
    expect(later).not.toBe(earlier);

    const ended = await readSession(h, key, earlier);
    expect(ended.endState).toBe("unknown");
    expect(typeof ended.endedAt).toBe("number");
    const open = await readSession(h, key, later);
    expect(open).not.toHaveProperty("endState");
    expect(open).not.toHaveProperty("endedAt");

    const res = await reportSpend(h, { projectKey: key, agentId: "alpha-red", spend: FIRST_SPEND });
    expect(res.status).toBe(200);
    expect(res.body.session).toBe(later);
    expect((await readSession(h, key, later)).spend).toEqual(FIRST_SPEND);
    expect(await readSession(h, key, earlier)).not.toHaveProperty("spend");
  });
});

describe("a session's end", () => {
  test("an end stores when it ended, its end state, the verdict in its own words, the ACs met and the final spend", async () => {
    const h = boot();
    const key = addProject(h);
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    const id = await startedSession(h, { projectKey: key, agentId: "alpha-verify", role: "VERIFY", cycleId, startedAt: T0 });

    const res = await endSession(h, {
      projectKey: key,
      session: id,
      endedAt: T0 + 600_000,
      endState: "done",
      verdict: "PASS with two notes — the help text lags the RUNBOOK",
      acsMet: 5,
      spend: LATER_SPEND,
    });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(true);
    expect(res.body.session).toBe(id);
    const session = await readSession(h, key, id);
    expect(session.endedAt).toBe(T0 + 600_000);
    expect(session.endState).toBe("done");
    expect(session.verdict).toBe("PASS with two notes — the help text lags the RUNBOOK");
    expect(session.acsMet).toBe(5);
    expect(session.spend).toEqual(LATER_SPEND);
  });

  test("an end before the session's start is refused with a 400 naming the field, and the session stays open", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await endSession(h, { projectKey: key, session: id, endedAt: T0 - 120_000, endState: "done" });

    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain("endedat");
    const session = await readSession(h, key, id);
    expect(session).not.toHaveProperty("endState");
    expect(session).not.toHaveProperty("endedAt");
    // At the start itself is no earlier than the start: accepted.
    const atStart = await endSession(h, { projectKey: key, session: id, endedAt: T0 - 60_000, endState: "done" });
    expect(atStart.status).toBe(200);
    expect((await readSession(h, key, id)).endedAt).toBe(T0 - 60_000);
  });

  test("an end naming the agent id ends that agent's open session", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await endSession(h, { projectKey: key, agentId: "alpha-green", endedAt: T0, endState: "done", verdict: "green" });

    expect(res.status).toBe(200);
    expect(res.body.session).toBe(id);
    expect((await readSession(h, key, id)).endState).toBe("done");
  });

  test("ending it again with the same facts changes nothing", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const { key, id } = await greenSession(h);
    const end = { projectKey: key, session: id, endedAt: T0, endState: "done", verdict: "green" };
    setSystemTime(new Date(T0 + 1_000));
    expect((await endSession(h, end)).status).toBe(200);
    const before = await readSession(h, key, id);

    // The repeat lands later: were it taken for a sign of life, lastSeen would move.
    setSystemTime(new Date(T0 + 5_000));
    const again = await endSession(h, end);

    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);
    const after = await readSession(h, key, id);
    expect(after.lastSeen).toBe(before.lastSeen);
    expect(after).toEqual(before);
  });

  test("ending it again with other facts is refused, and the first end stands", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const { key, id } = await greenSession(h);
    setSystemTime(new Date(T0 + 1_000));
    await endSession(h, { projectKey: key, session: id, endedAt: T0, endState: "done", verdict: "green" });
    const before = await readSession(h, key, id);

    setSystemTime(new Date(T0 + 5_000));
    const other = await endSession(h, { projectKey: key, session: id, endedAt: T0, endState: "done", verdict: "red" });

    expect(other.status).toBe(409);
    expect(other.body.ok).toBe(false);
    expect(await readSession(h, key, id)).toEqual(before);
    expect(before.verdict).toBe("green");
  });

  test("spend reported after the end changes its totals and leaves its last sign of life where it was", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const { key, id } = await greenSession(h);
    await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });
    setSystemTime(new Date(T0 + 1_000));
    const end = { projectKey: key, session: id, endedAt: T0 + 1_000, endState: "done", verdict: "green" };
    expect((await endSession(h, end)).status).toBe(200);
    const ended = await readSession(h, key, id);
    expect(ended.spend).toEqual(FIRST_SPEND);
    expect(ended.lastSeen).toBeLessThanOrEqual(T0 + 1_000);

    setSystemTime(new Date(T0 + 30_000));
    const res = await reportSpend(h, { projectKey: key, session: id, spend: LATER_SPEND });

    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    const after = await readSession(h, key, id);
    expect(after.spend).toEqual(LATER_SPEND);
    expect(after.lastSeen).toBe(ended.lastSeen);
    expect(after.status).toBe("ended");
    expect(after.endedAt).toBe(T0 + 1_000);
  });

  test("a spend report after the end is accepted and read", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    await endSession(h, { projectKey: key, session: id, endedAt: T0, endState: "done", verdict: "green" });

    const res = await reportSpend(h, { projectKey: key, session: id, spend: LATER_SPEND });

    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    const session = await readSession(h, key, id);
    expect(session.spend).toEqual(LATER_SPEND);
    expect(session.endState).toBe("done");
    expect(session.endedAt).toBe(T0);
  });
});

describe("nothing is invented", () => {
  test("a field never given is absent from the read, never 0, null, empty or a guess", async () => {
    const h = boot();
    const key = addProject(h);
    const id = await startedSession(h, { projectKey: key, agentId: "bare", role: "ORCHESTRATOR" });

    const session = await readSession(h, key, id);
    for (const field of [
      "actor",
      "harness",
      "provider",
      "model",
      "effort",
      "billing",
      "cap",
      "spend",
      "endedAt",
      "endState",
      "verdict",
      "acsMet",
    ]) {
      expect(session, field).not.toHaveProperty(field);
    }
    expect(session.agentId).toBe("bare");
    expect(session.role).toBe("ORCHESTRATOR");
    expect(session.attribution).toEqual({ scope: "project" });
  });

  test("a given 0 reads 0, and the categories never given stay absent", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await reportSpend(h, { projectKey: key, session: id, spend: { tokens: { input: 0 }, costUsd: 0 } });

    expect(res.status).toBe(200);
    expect((await readSession(h, key, id)).spend).toEqual({ tokens: { input: 0 }, costUsd: 0 });
  });

  test("a negative token count is refused with a 400 naming the field, and nothing is stored", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });

    const res = await reportSpend(h, { projectKey: key, session: id, spend: { tokens: { input: -5 } } });

    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain("spend.tokens.input");
    expect((await readSession(h, key, id)).spend).toEqual(FIRST_SPEND);
  });

  test("a fractional token count is refused with a 400 naming the field, and nothing is stored", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);
    await reportSpend(h, { projectKey: key, session: id, spend: FIRST_SPEND });

    const res = await reportSpend(h, { projectKey: key, session: id, spend: { tokens: { output: 1.5 } } });

    expect(res.status).toBe(400);
    expect(errorOf(res)).toContain("spend.tokens.output");
    expect((await readSession(h, key, id)).spend).toEqual(FIRST_SPEND);
  });

  test("an unknown actor kind is refused with a 400 naming the field, and no session or live row is stored", async () => {
    const h = boot();
    const key = addProject(h);

    const res = await startSession(h, { projectKey: key, agentId: "odd", role: "ORCHESTRATOR", actor: "robot" });

    expect(res.status).toBe(400);
    expect(errorOf(res)).toContain("actor");
    expect(await listSessions(h, key)).toEqual([]);
    expect(await liveAgent(h, key, "odd")).toBeUndefined();
  });

  test("an unknown role is refused with a 400 naming the field, and no session or live row is stored", async () => {
    const h = boot();
    const key = addProject(h);

    const res = await startSession(h, { projectKey: key, agentId: "odd", role: "WIZARD", actor: "agent" });

    expect(res.status).toBe(400);
    expect(errorOf(res)).toContain("role");
    expect(await listSessions(h, key)).toEqual([]);
    expect(await liveAgent(h, key, "odd")).toBeUndefined();
  });

  test("an unknown end state is refused with a 400 naming the field, and the session stays open", async () => {
    const h = boot();
    const { key, id } = await greenSession(h);

    const res = await endSession(h, { projectKey: key, session: id, endedAt: T0, endState: "finished" });

    expect(res.status).toBe(400);
    expect(errorOf(res)).toContain("endstate");
    const session = await readSession(h, key, id);
    expect(session).not.toHaveProperty("endState");
    expect(session).not.toHaveProperty("endedAt");
  });
});
