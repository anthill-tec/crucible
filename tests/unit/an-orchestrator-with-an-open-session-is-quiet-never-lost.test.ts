// An orchestrator holding an open session is never taken for lost, however
// long it is silent: its session already is not abandoned for silence
// (`statusOf`, src/agent-sessions.ts), and the reads of its agent row now
// agree with it.
//
// - Past the time after which every other agent reads `tombstoned`, it reads
//   `stale` in the agents' read (`GET /api/v2/agents`), also past the time of
//   pruning; its running time goes on (`runtime_ms` = now − firstSeen) and its
//   idle line is kept, where a lost agent's is dropped.
// - It counts among the agents online in the projects' read
//   (`GET /api/v2/projects`, `agentsOnline`).
// - Silent for less, it reads `online` and `stale` at the thresholds they
//   have, the project's override included.
// - Its session ended, or none ever started: `tombstoned` as today. Another
//   role with an open session: `tombstoned` as today. A session of another
//   agent, or of the same agent id in another project, changes nothing.
// - Its open runs are swept for silence exactly as before: aborted
//   `agent died` once it has been silent past the tombstone time.
//
// Every board runs in process (`bootInProcess`, no socket, a ":memory:"
// store), its configuration directory an empty scratch one. The clock is
// fixed with bun:test's `setSystemTime`, which the board reads too, so a
// silence is exact and nothing sleeps.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import { activeCycle, addProject, endSession, setLiveness, startedSession } from "../helpers/agent-sessions.ts";

/** 2026-12-29T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 29, 9, 0, 0);

/** The project's own thresholds: stale after 30 s, tombstoned after 60 s, pruned after 120 s. */
const WINDOW = { t1_ms: 30_000, t2_ms: 60_000, t3_ms: 120_000 };

/** The board's defaults, for a project that sets none: 1 min, 5 min, 1 h. */
const DEFAULT = { t1_ms: 60_000, t2_ms: 300_000, t3_ms: 3_600_000 };

const DAY = 86_400_000;

interface ListedAgent {
  agentId: string;
  role?: string;
  liveness: string;
  firstSeen: number;
  lastSeen: number;
  runtime_ms: number;
  idleLine?: string;
}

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

/** A board at T0, with its configuration directory an empty scratch one. */
function boot(): BoardHandle {
  serverConfigDir();
  at(0);
  const h = bootInProcess();
  handles.push(h);
  return h;
}

/** A project on `window`, or on the board's defaults when none is given. */
async function project(h: BoardHandle, window?: typeof WINDOW, name = "quiet-orchestrator"): Promise<string> {
  const key = addProject(h, name);
  if (window !== undefined) await setLiveness(h, key, window);
  return key;
}

/** Registers the agent; a worker role registers bound to `cycleId`, as the board requires. */
async function register(
  h: BoardHandle,
  key: string,
  agentId: string,
  role: string,
  cycleId?: number,
): Promise<void> {
  const reg = await postJson(h, "/api/v2/agents/register", {
    projectKey: key,
    agentId,
    role,
    ...(cycleId !== undefined ? { cycleId } : {}),
  });
  expect(reg.status, JSON.stringify(reg.body)).toBe(200);
}

/** The agent registers with `role` and starts a session of that role, both at the clock's now. */
async function withOpenSession(
  h: BoardHandle,
  key: string,
  agentId: string,
  role: string,
  cycleId?: number,
): Promise<string> {
  await register(h, key, agentId, role, cycleId);
  return startedSession(h, {
    projectKey: key,
    agentId,
    role,
    startedAt: Date.now(),
    ...(cycleId !== undefined ? { cycleId } : {}),
  });
}

async function agentsOf(h: BoardHandle, key: string): Promise<ListedAgent[]> {
  return (await getJson(h, `/api/v2/agents?project=${key}`)).agents as ListedAgent[];
}

async function agentOf(h: BoardHandle, key: string, agentId: string): Promise<ListedAgent> {
  const listed = (await agentsOf(h, key)).filter((a) => a.agentId === agentId);
  expect(listed.length, `${agentId} listed once`).toBe(1);
  return listed[0]!;
}

interface ProjectRollup {
  key: string;
  agentsOnline: number;
  agentsTotal: number;
}

async function rollupOf(h: BoardHandle, key: string): Promise<ProjectRollup> {
  const projects = (await getJson(h, "/api/v2/projects")).projects as ProjectRollup[];
  const found = projects.filter((p) => p.key === key);
  expect(found.length).toBe(1);
  return found[0]!;
}

describe("an orchestrator with an open session, in the agents' read", () => {
  test("silent past its project's tombstone time it reads stale, its idle line kept and its running time going on, while an orchestrator that never started a session reads tombstoned", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOpenSession(h, key, "mainline", "ORCHESTRATOR");
    await register(h, key, "sessionless", "ORCHESTRATOR");

    at(WINDOW.t2_ms + 1_000);
    const quiet = await agentOf(h, key, "mainline");
    expect(quiet.role).toBe("ORCHESTRATOR");
    expect(quiet.liveness).toBe("stale");
    expect(quiet.runtime_ms).toBe(WINDOW.t2_ms + 1_000);
    expect(quiet.idleLine).toBe("idle · ORCHESTRATOR · no cycle bound · seen 1m ago");

    // The control, as today: no session, so nothing says it is at work.
    const lost = await agentOf(h, key, "sessionless");
    expect(lost.liveness).toBe("tombstoned");
    expect(lost.runtime_ms).toBe(0);
    expect(lost).not.toHaveProperty("idleLine");
  });

  test("however long the silence — past the prune time, and ten days on — it stays listed and reads stale, its running time still going on", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOpenSession(h, key, "mainline", "ORCHESTRATOR");

    at(WINDOW.t3_ms + 1_000);
    const pastPrune = await agentOf(h, key, "mainline");
    expect(pastPrune.liveness).toBe("stale");
    expect(pastPrune.runtime_ms).toBe(WINDOW.t3_ms + 1_000);
    expect(pastPrune.idleLine).toBe("idle · ORCHESTRATOR · no cycle bound · seen 2m ago");

    at(10 * DAY);
    const tenDaysOn = await agentOf(h, key, "mainline");
    expect(tenDaysOn.liveness).toBe("stale");
    expect(tenDaysOn.firstSeen).toBe(T0);
    expect(tenDaysOn.lastSeen).toBe(T0);
    expect(tenDaysOn.runtime_ms).toBe(10 * DAY);
    expect(tenDaysOn.idleLine).toBe("idle · ORCHESTRATOR · no cycle bound · seen 10d ago");
  });

  test("silent for less, it reads online and stale at its project's own thresholds", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOpenSession(h, key, "mainline", "ORCHESTRATOR");

    const reads: Array<[number, string]> = [];
    for (const silence of [WINDOW.t1_ms - 1, WINDOW.t1_ms, WINDOW.t2_ms - 1, WINDOW.t2_ms]) {
      at(silence);
      reads.push([silence, (await agentOf(h, key, "mainline")).liveness]);
    }
    expect(reads).toEqual([
      [WINDOW.t1_ms - 1, "online"],
      [WINDOW.t1_ms, "stale"],
      [WINDOW.t2_ms - 1, "stale"],
      [WINDOW.t2_ms, "stale"],
    ]);
  });

  test("on a project that sets no thresholds, it reads online and stale at the board's defaults, and stale past the default tombstone and prune times", async () => {
    const h = boot();
    const key = await project(h);
    await withOpenSession(h, key, "mainline", "ORCHESTRATOR");

    const reads: Array<[number, string]> = [];
    for (const silence of [DEFAULT.t1_ms - 1, DEFAULT.t1_ms, DEFAULT.t2_ms, DEFAULT.t3_ms + 1_000]) {
      at(silence);
      reads.push([silence, (await agentOf(h, key, "mainline")).liveness]);
    }
    expect(reads).toEqual([
      [DEFAULT.t1_ms - 1, "online"],
      [DEFAULT.t1_ms, "stale"],
      [DEFAULT.t2_ms, "stale"],
      [DEFAULT.t3_ms + 1_000, "stale"],
    ]);
  });

  test("its session ended, it reads tombstoned once silent past the tombstone time, as today", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    const session = await withOpenSession(h, key, "mainline", "ORCHESTRATOR");
    const endedAt = at(5_000);
    const ended = await endSession(h, { projectKey: key, session, endedAt, endState: "done" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);

    at(5_000 + WINDOW.t2_ms);
    const agent = await agentOf(h, key, "mainline");
    expect(agent.liveness).toBe("tombstoned");
    expect(agent).not.toHaveProperty("idleLine");
  });

  test("an agent of another role with an open session reads tombstoned past the tombstone time, and is gone past the prune time, as today", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    const { cycleId } = activeCycle(h, key, "QUIET-1");
    await withOpenSession(h, key, "reporter", "RED", cycleId);

    at(WINDOW.t2_ms + 1_000);
    const agent = await agentOf(h, key, "reporter");
    expect(agent.liveness).toBe("tombstoned");
    expect(agent).not.toHaveProperty("idleLine");

    at(WINDOW.t3_ms + 1_000);
    expect((await agentsOf(h, key)).map((a) => a.agentId)).not.toContain("reporter");
  });

  test("another orchestrator's open session changes nothing: the orchestrator without one reads tombstoned, the one holding it stale", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await register(h, key, "mainline", "ORCHESTRATOR");
    await withOpenSession(h, key, "track-1", "ORCHESTRATOR");

    at(WINDOW.t2_ms + 1_000);
    expect((await agentOf(h, key, "mainline")).liveness).toBe("tombstoned");
    expect((await agentOf(h, key, "track-1")).liveness).toBe("stale");
  });

  test("a session open in another project changes nothing: the same orchestrator id reads tombstoned where it holds none, stale where it holds one", async () => {
    const h = boot();
    const without = await project(h, WINDOW, "quiet-orchestrator-without");
    const holding = await project(h, WINDOW, "quiet-orchestrator-holding");
    await register(h, without, "mainline", "ORCHESTRATOR");
    await withOpenSession(h, holding, "mainline", "ORCHESTRATOR");

    at(WINDOW.t2_ms + 1_000);
    expect((await agentOf(h, without, "mainline")).liveness).toBe("tombstoned");
    expect((await agentOf(h, holding, "mainline")).liveness).toBe("stale");
  });
});

describe("an orchestrator with an open session, in the projects' read", () => {
  test("silent past the tombstone time it counts among the agents online, where a silent worker with an open session and an orchestrator whose session ended do not", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOpenSession(h, key, "mainline", "ORCHESTRATOR");
    const { cycleId } = activeCycle(h, key, "QUIET-1");
    await withOpenSession(h, key, "worker", "GREEN", cycleId);
    const ending = await withOpenSession(h, key, "track-1", "ORCHESTRATOR");
    const ended = await endSession(h, { projectKey: key, session: ending, endedAt: T0, endState: "done" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);

    at(WINDOW.t2_ms + 1_000);
    const rollup = await rollupOf(h, key);
    expect(rollup.agentsTotal).toBe(3);
    expect(rollup.agentsOnline).toBe(1);
  });
});

describe("an orchestrator with an open session, its open runs", () => {
  test("a run it left open is aborted `agent died` once it is silent past the tombstone time, as before — and not a moment sooner", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOpenSession(h, key, "mainline", "ORCHESTRATOR");
    const started = await postJson(h, "/api/v2/runs/start", { projectKey: key, agentId: "mainline" });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const runId = started.body.runId as string;

    at(WINDOW.t2_ms - 1);
    await agentsOf(h, key);
    const before = await getJson(h, `/api/v2/events?project=${key}`);
    expect((before.openRuns as Array<{ runId: string }>).map((r) => r.runId)).toEqual([runId]);

    at(WINDOW.t2_ms);
    await agentsOf(h, key);
    const after = await getJson(h, `/api/v2/events?project=${key}`);
    expect(after.openRuns).toEqual([]);
    const aborted = (after.events as Array<Record<string, unknown>>).filter((e) => e.status === "aborted");
    expect(aborted.length).toBe(1);
    expect(aborted[0]!.agentId).toBe("mainline");
    expect(aborted[0]!.abortReason).toBe("agent died");
    expect(aborted[0]!.timestamp).toBe(T0 + WINDOW.t2_ms);
  });
});

// An orchestrator is one by its role or by the actor of its open session, by
// the one rule the sessions already have: a session whose role is
// ORCHESTRATOR or whose actor is `orchestrator` is an orchestrator's
// (`isOrchestrators`, src/agent-sessions.ts). An agent registered under
// another role whose open session runs as the orchestrator actor reads as an
// orchestrator with an open session does, while that session is open; once it
// ends, its row goes by its own role again.

/** Registers the agent as `report` and starts its session as the orchestrator actor. */
async function withOrchestratorActorSession(h: BoardHandle, key: string, agentId: string): Promise<string> {
  await register(h, key, agentId, "report");
  return startedSession(h, {
    projectKey: key,
    agentId,
    role: "report",
    actor: "orchestrator",
    startedAt: Date.now(),
  });
}

describe("an agent whose open session runs as the orchestrator, in the agents' read", () => {
  test("silent past its project's tombstone time it reads stale, its role still report, its idle line kept and its running time going on", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");

    at(WINDOW.t2_ms + 1_000);
    const quiet = await agentOf(h, key, "by-actor");
    expect(quiet.role).toBe("report");
    expect(quiet.liveness).toBe("stale");
    expect(quiet.runtime_ms).toBe(WINDOW.t2_ms + 1_000);
    expect(quiet.idleLine).toBe("idle · report · no cycle bound · seen 1m ago");
  });

  test("past the prune time, and ten days on, it stays listed and reads stale", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");

    at(WINDOW.t3_ms + 1_000);
    expect((await agentOf(h, key, "by-actor")).liveness).toBe("stale");

    at(10 * DAY);
    const tenDaysOn = await agentOf(h, key, "by-actor");
    expect(tenDaysOn.liveness).toBe("stale");
    expect(tenDaysOn.lastSeen).toBe(T0);
    expect(tenDaysOn.runtime_ms).toBe(10 * DAY);
  });

  test("its session ended, it goes by its own role again: tombstoned past the tombstone time and gone past the prune time", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    const session = await withOrchestratorActorSession(h, key, "by-actor");
    const endedAt = at(5_000);
    const ended = await endSession(h, { projectKey: key, session, endedAt, endState: "done" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);

    // Its end is its last sign of life: the silence counts from it.
    at(5_000 + WINDOW.t2_ms);
    const lost = await agentOf(h, key, "by-actor");
    expect(lost.liveness).toBe("tombstoned");
    expect(lost).not.toHaveProperty("idleLine");

    at(5_000 + WINDOW.t3_ms);
    expect((await agentsOf(h, key)).map((a) => a.agentId)).not.toContain("by-actor");
  });

  test("an agent of the same role whose open session runs as an agent goes by its silence, as today: tombstoned past the tombstone time, gone past the prune time", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");
    await register(h, key, "plain", "report");
    await startedSession(h, { projectKey: key, agentId: "plain", role: "report", actor: "agent", startedAt: Date.now() });

    at(WINDOW.t2_ms + 1_000);
    expect((await agentOf(h, key, "plain")).liveness).toBe("tombstoned");

    at(WINDOW.t3_ms + 1_000);
    const listed = (await agentsOf(h, key)).map((a) => a.agentId);
    expect(listed).not.toContain("plain");
    expect(listed).toContain("by-actor");
  });
});

describe("an agent whose open session runs as the orchestrator, in the single read of its row", () => {
  test("past the prune time the store's read of its row answers it, and the agents' read still lists it after", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");

    at(WINDOW.t3_ms + 1_000);
    const row = h.store.getAgent(key, "by-actor");
    expect(row?.agentId).toBe("by-actor");
    expect(row?.lastSeen).toBe(T0);
    expect((await agentOf(h, key, "by-actor")).liveness).toBe("stale");
  });

  test("the control: an agent of the same role with no session is pruned by the store's read of its row past the prune time", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await register(h, key, "sessionless", "report");

    at(WINDOW.t3_ms + 1_000);
    expect(h.store.getAgent(key, "sessionless")).toBeNull();
    expect((await agentsOf(h, key)).map((a) => a.agentId)).not.toContain("sessionless");
  });
});

describe("an agent whose open session runs as the orchestrator, in the projects' read", () => {
  test("silent past the tombstone time it counts among the agents online, where an agent of the same role whose session runs as an agent does not", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");
    await register(h, key, "plain", "report");
    await startedSession(h, { projectKey: key, agentId: "plain", role: "report", startedAt: Date.now() });

    at(WINDOW.t2_ms + 1_000);
    const rollup = await rollupOf(h, key);
    expect(rollup.agentsTotal).toBe(2);
    expect(rollup.agentsOnline).toBe(1);
  });
});

describe("an agent whose open session runs as the orchestrator, its open runs", () => {
  test("a run it left open is aborted `agent died` once it is silent past the tombstone time, and not a moment sooner", async () => {
    const h = boot();
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");
    const started = await postJson(h, "/api/v2/runs/start", { projectKey: key, agentId: "by-actor" });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const runId = started.body.runId as string;

    at(WINDOW.t2_ms - 1);
    await agentsOf(h, key);
    const before = await getJson(h, `/api/v2/events?project=${key}`);
    expect((before.openRuns as Array<{ runId: string }>).map((r) => r.runId)).toEqual([runId]);

    at(WINDOW.t2_ms);
    await agentsOf(h, key);
    const after = await getJson(h, `/api/v2/events?project=${key}`);
    expect(after.openRuns).toEqual([]);
    const aborted = (after.events as Array<Record<string, unknown>>).filter((e) => e.status === "aborted");
    expect(aborted.length).toBe(1);
    expect(aborted[0]!.agentId).toBe("by-actor");
    expect(aborted[0]!.abortReason).toBe("agent died");
    expect(aborted[0]!.timestamp).toBe(T0 + WINDOW.t2_ms);
  });
});
