// An agent registered bound to a cycle keeps that binding when a session
// starts for it naming no cycle; the session's own attribution stays what the
// start named. A start that names a cycle binds the agent's live row to that
// one.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, postJson } from "../helpers/run-stream-harness.ts";
import { activeCycle, addProject, liveAgent, readSession, startedSession } from "../helpers/agent-sessions.ts";

/** 2026-12-24T19:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 19, 0, 0);

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
});

function project(): { h: BoardHandle; key: string } {
  setSystemTime(new Date(T0));
  const h = bootInProcess();
  handles.push(h);
  return { h, key: addProject(h) };
}

async function register(h: BoardHandle, key: string, agentId: string, role: string, cycleId: number): Promise<void> {
  const res = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId, role, cycleId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect((await liveAgent(h, key, agentId))?.boundCycleId).toBe(cycleId);
}

describe("a session started for an agent registered with a cycle", () => {
  test("naming only a CR leaves the agent bound to its cycle, and the session is attributed to the CR", async () => {
    const { h, key } = project();
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    await register(h, key, "alpha-red", "RED", cycleId);

    const id = await startedSession(h, { projectKey: key, agentId: "alpha-red", role: "RED", cr: "ALPHA-1" });

    const row = await liveAgent(h, key, "alpha-red");
    expect(row?.role).toBe("RED");
    expect(row?.boundCycleId).toBe(cycleId);
    expect((await readSession(h, key, id)).attribution).toEqual({ scope: "cr", cr: "ALPHA-1" });
  });

  test("naming neither a cycle nor a CR leaves the agent bound to its cycle, and the session is attributed to the project", async () => {
    const { h, key } = project();
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    await register(h, key, "alpha-verify", "VERIFY", cycleId);

    const id = await startedSession(h, { projectKey: key, agentId: "alpha-verify", role: "VERIFY" });

    expect((await liveAgent(h, key, "alpha-verify"))?.boundCycleId).toBe(cycleId);
    expect((await readSession(h, key, id)).attribution).toEqual({ scope: "project" });
  });

  test("naming another cycle binds the agent to the cycle the start names", async () => {
    const { h, key } = project();
    const { cycleId: registeredWith } = activeCycle(h, key, "ALPHA-1");
    const { cycleId: named } = activeCycle(h, key, "BETA-2");
    await register(h, key, "moving-green", "GREEN", registeredWith);

    const id = await startedSession(h, { projectKey: key, agentId: "moving-green", role: "GREEN", cycleId: named });

    expect((await liveAgent(h, key, "moving-green"))?.boundCycleId).toBe(named);
    expect((await readSession(h, key, id)).attribution).toEqual({ scope: "cycle", cycleId: named, cr: "BETA-2" });
  });
});
