// A dispatcher starts a session for an agent: the board answers a new session
// id, keeps every field it was given, attributes the session to its cycle and
// that cycle's CR, else to a CR alone, else to the project, and upserts the
// agent's live row as a registration does.
//
// The cycle binding follows the registration's rules (an active cycle of an
// open plan), but a role agent may start a session naming only a CR, or
// neither, and its live row is then bound to no cycle. The registration
// route's own rule is unchanged and stays pinned in agent-cycle-binding.test.ts.
//
// Every board runs in process on a ":memory:" store; the agent is never
// registered first: the dispatcher is the caller.
import { afterEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  activeCycle,
  addProject,
  errorOf,
  listSessions,
  liveAgent,
  pendingCycle,
  readSession,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-22T09:00:00Z, the start a dispatcher reports. */
const STARTED_AT = Date.UTC(2026, 11, 22, 9, 0, 0);

let handle: BoardHandle | undefined;

afterEach(() => {
  handle?.stop();
  handle = undefined;
});

function boot(): BoardHandle {
  handle = bootInProcess();
  return handle;
}

describe("starting a session", () => {
  test("answers a new session id, and the read gives back every field the start gave", async () => {
    const h = boot();
    const key = addProject(h);
    const { cycleId } = activeCycle(h, key, "ALPHA-1");

    const id = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-red",
      role: "RED",
      actor: "agent",
      harness: "pi",
      provider: "anthropic",
      model: "claude-opus-4-5",
      effort: "high",
      billing: "plan",
      cap: { costUsd: 4.5, tokens: 2_000_000 },
      startedAt: STARTED_AT,
      cycleId,
    });

    const session = await readSession(h, key, id);
    expect(session.id).toBe(id);
    expect(session.agentId).toBe("alpha-red");
    expect(session.role).toBe("RED");
    expect(session.actor).toBe("agent");
    expect(session.harness).toBe("pi");
    expect(session.provider).toBe("anthropic");
    expect(session.model).toBe("claude-opus-4-5");
    expect(session.effort).toBe("high");
    expect(session.billing).toBe("plan");
    expect(session.cap).toEqual({ costUsd: 4.5, tokens: 2_000_000 });
    expect(session.startedAt).toBe(STARTED_AT);
    expect(session.attribution).toEqual({ scope: "cycle", cycleId, cr: "ALPHA-1" });
    // A session just started has not ended.
    expect(session).not.toHaveProperty("endedAt");
    expect(session).not.toHaveProperty("endState");

    const listed = await listSessions(h, key);
    expect(listed.map((entry) => entry.id)).toEqual([id]);
    // The read by id adds the session's telemetry and its count, which the list
    // leaves out; with no reports, nothing older remains and no next page is named.
    const { telemetry, telemetryCount, ...entry } = session;
    expect(telemetry).toEqual([]);
    expect(telemetryCount).toBe(0);
    expect(session).not.toHaveProperty("telemetryNext");
    expect(listed[0]).toEqual(entry);
    expect(listed[0]).not.toHaveProperty("telemetry");
    expect(listed[0]).not.toHaveProperty("telemetryCount");
  });

  test("two starts for two agents answer two different session ids", async () => {
    const h = boot();
    const key = addProject(h);
    const first = await startedSession(h, { projectKey: key, agentId: "one", role: "ORCHESTRATOR" });
    const second = await startedSession(h, { projectKey: key, agentId: "two", role: "ORCHESTRATOR" });
    expect(second).not.toBe(first);
    expect((await listSessions(h, key)).length).toBe(2);
  });

  test("upserts the agent's live row with its role and its cycle, the agent never having registered", async () => {
    const h = boot();
    const key = addProject(h);
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    expect(await liveAgent(h, key, "alpha-green")).toBeUndefined();

    await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", cycleId });

    const row = await liveAgent(h, key, "alpha-green");
    expect(row?.role).toBe("GREEN");
    expect(row?.boundCycleId).toBe(cycleId);
    expect(row?.liveness).toBe("online");
  });

  test("an orchestrator's start keeps its actor kind and its role", async () => {
    const h = boot();
    const key = addProject(h);
    const id = await startedSession(h, {
      projectKey: key,
      agentId: "mainline",
      role: "ORCHESTRATOR",
      actor: "orchestrator",
    });
    const session = await readSession(h, key, id);
    expect(session.actor).toBe("orchestrator");
    expect(session.role).toBe("ORCHESTRATOR");
    expect((await liveAgent(h, key, "mainline"))?.role).toBe("ORCHESTRATOR");
  });
});

describe("a session's attribution", () => {
  test("a session naming a cycle belongs to that cycle and to the CR its plan is for", async () => {
    const h = boot();
    const key = addProject(h);
    activeCycle(h, key, "OTHER-2");
    const { cycleId } = activeCycle(h, key, "ALPHA-1");
    const id = await startedSession(h, { projectKey: key, agentId: "alpha-red", role: "RED", cycleId });
    expect((await readSession(h, key, id)).attribution).toEqual({ scope: "cycle", cycleId, cr: "ALPHA-1" });
  });

  test("a role agent's session naming only a CR belongs to the CR, and its live row is bound to no cycle", async () => {
    const h = boot();
    const key = addProject(h);
    const id = await startedSession(h, { projectKey: key, agentId: "gap-red", role: "RED", cr: "ALPHA-1" });

    expect((await readSession(h, key, id)).attribution).toEqual({ scope: "cr", cr: "ALPHA-1" });
    const row = await liveAgent(h, key, "gap-red");
    expect(row?.role).toBe("RED");
    expect(row).not.toHaveProperty("boundCycleId");
  });

  test("a role agent's session naming neither a cycle nor a CR belongs to the project, its live row bound to no cycle", async () => {
    const h = boot();
    const key = addProject(h);
    activeCycle(h, key, "ALPHA-1");
    const id = await startedSession(h, { projectKey: key, agentId: "loose-verify", role: "VERIFY" });

    expect((await readSession(h, key, id)).attribution).toEqual({ scope: "project" });
    const row = await liveAgent(h, key, "loose-verify");
    expect(row?.role).toBe("VERIFY");
    expect(row).not.toHaveProperty("boundCycleId");
  });

  test("an unknown cycle is refused as a registration refuses it, and neither a session nor a live row is stored", async () => {
    const h = boot();
    const key = addProject(h);
    activeCycle(h, key, "ALPHA-1");

    const res = await startSession(h, { projectKey: key, agentId: "lost-red", role: "RED", cycleId: 987_654_321 });

    expect(res.status).toBe(409);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain("unknown cycleid: 987654321");
    expect(await listSessions(h, key)).toEqual([]);
    expect(await liveAgent(h, key, "lost-red")).toBeUndefined();
  });

  test("a pending cycle is refused as a registration refuses it, and nothing is stored", async () => {
    const h = boot();
    const key = addProject(h);
    const { cycleId } = pendingCycle(h, key, "ALPHA-1");

    const res = await startSession(h, { projectKey: key, agentId: "early-red", role: "RED", cycleId });

    expect(res.status).toBe(409);
    expect(errorOf(res)).toContain("pending");
    expect(await listSessions(h, key)).toEqual([]);
    expect(await liveAgent(h, key, "early-red")).toBeUndefined();
  });
});
