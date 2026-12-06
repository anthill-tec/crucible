// Finishing a cycle frees every agent bound to it: when a cycle becomes done,
// or its plan is closed or aborted, the board clears each agent's binding to
// that cycle and leaves the agent's registration, role and liveness alone. A
// freed agent's next run is stored unattributed (or under the cycle it names),
// never refused as a stale binding. Where a binding can still outlive its
// cycle — a cycle that FAILED while its plan stays open, the one terminal
// state that is not done, a close or an abort (a skip only ever reaches a
// pending cycle, and a pending cycle cannot be bound) — the refusal holds.
//
// Driven through the real router in process (`bootInProcess`, no socket, a
// ":memory:" store): register, plan-file, the cycle and plan transitions, the
// abort, the parsed-run ingest, and the agents and events reads. The clock is
// frozen with bun:test's `setSystemTime` where an agent's last-seen instant
// must be told apart from the instant its cycle finished.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import { declareQueueTracks } from "../helpers/declared-tracks.ts";

const ORCH = "binding-orchestrator";

/** 2026-03-04T05:06:07.008Z — a fixed instant, so last-seen values are exact. */
const T0 = Date.UTC(2026, 2, 4, 5, 6, 7, 8);

interface ListedAgent {
  agentId: string;
  role?: string;
  boundCycleId?: number;
  firstSeen: number;
  lastSeen: number;
  liveness: string;
}

interface EventBrief {
  id: string;
  agentId: string;
  kind: string;
  context?: { cycleId?: number };
}

let handle: BoardHandle | undefined;

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
});

async function patchJson(h: BoardHandle, route: string, body: unknown): Promise<Answer> {
  const res = await send(h, route, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** A project with the orchestrator registered; `tracks` lets plans stay open side by side. */
async function newProject(h: BoardHandle, tracks?: readonly string[]): Promise<string> {
  const key = crypto.randomUUID();
  h.store.addProject({ key, name: "binding-subject", type: "backend", sutRoot: "/tmp/binding-subject" });
  if (tracks !== undefined) declareQueueTracks(h.store, key, tracks);
  const reg = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
  expect(reg.status, JSON.stringify(reg.body)).toBe(200);
  return key;
}

/** Files a one-cycle plan and activates its cycle. */
async function fileActive(
  h: BoardHandle,
  key: string,
  cr: string,
  track?: string,
): Promise<{ planId: number; cycleId: number }> {
  const filed = await postJson(h, `/api/v2/projects/${key}/plans`, {
    cr,
    cycles: [{ label: "solo", kind: "red-green" }],
    agentId: ORCH,
    ...(track === undefined ? {} : { track }),
  });
  expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  const planId = filed.body.planId as number;
  const cycleId = (filed.body.cycles as Array<{ id: number }>)[0]!.id;
  await setCycle(h, key, planId, cycleId, "active");
  return { planId, cycleId };
}

async function setCycle(h: BoardHandle, key: string, planId: number, cycleId: number, status: string): Promise<void> {
  const moved = await patchJson(h, `/api/v2/projects/${key}/plans/${planId}/cycles/${cycleId}`, {
    status,
    agentId: ORCH,
  });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
}

async function closePlan(h: BoardHandle, key: string, planId: number): Promise<void> {
  const closed = await patchJson(h, `/api/v2/projects/${key}/plans/${planId}`, {
    status: "closed",
    merge: { commit: "c0ffee1" },
    agentId: ORCH,
  });
  expect(closed.status, JSON.stringify(closed.body)).toBe(200);
}

async function abortPlan(h: BoardHandle, key: string, planId: number): Promise<void> {
  const aborted = await postJson(h, `/api/v2/projects/${key}/plans/${planId}/abort`, {
    agentId: ORCH,
    userApproved: true,
    reason: "the subject plan was discarded before its cycle finished",
    cause: "gap-analysis",
    specRef: "the subject spec's gap analysis",
  });
  expect(aborted.status, JSON.stringify(aborted.body)).toBe(200);
}

async function bind(h: BoardHandle, key: string, agentId: string, role: string, cycleId: number): Promise<void> {
  const reg = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId, role, cycleId });
  expect(reg.status, JSON.stringify(reg.body)).toBe(200);
}

async function agentsOf(h: BoardHandle, key: string): Promise<ListedAgent[]> {
  return (await getJson(h, `/api/v2/agents?project=${key}`)).agents as ListedAgent[];
}

async function agentOf(h: BoardHandle, key: string, agentId: string): Promise<ListedAgent | undefined> {
  return (await agentsOf(h, key)).find((a) => a.agentId === agentId);
}

/** A passing parsed run from `agentId`, with `context` only when given. */
function ingest(h: BoardHandle, key: string, agentId: string, context?: Record<string, unknown>): Promise<Answer> {
  return postJson(h, "/api/v2/runs/parsed", {
    projectKey: key,
    agentId,
    summary: { total: 2, passed: 2, failed: 0, pending: 0, duration_ms: 9 },
    tree: [
      {
        name: "suite",
        status: "pass",
        children: [
          { name: "first", status: "pass", duration_ms: 4 },
          { name: "second", status: "pass", duration_ms: 5 },
        ],
      },
    ],
    ...(context === undefined ? {} : { context }),
  });
}

async function testEvents(h: BoardHandle, key: string, cycleId?: number): Promise<EventBrief[]> {
  const route = `/api/v2/events?project=${key}${cycleId === undefined ? "" : `&cycleId=${cycleId}`}`;
  return ((await getJson(h, route)).events as EventBrief[]).filter((e) => e.kind === "test");
}

/** The agent's run went through and was stored with no cycle attached. */
async function expectStoredUnattributed(h: BoardHandle, key: string, agentId: string, run: Answer): Promise<void> {
  expect(run.status, JSON.stringify(run.body)).toBe(200);
  expect(run.body.ok).toBe(true);
  const stored = await testEvents(h, key);
  expect(stored.length).toBe(1);
  expect(stored[0]!.agentId).toBe(agentId);
  expect(stored[0]!.context?.cycleId).toBeUndefined();
}

describe("a finished cycle frees the agents bound to it", () => {
  test("an agent bound to a cycle that becomes done is no longer bound, and its next run is stored unattributed instead of refused", async () => {
    handle = bootInProcess();
    const key = await newProject(handle);
    const { planId, cycleId } = await fileActive(handle, key, "binding-done");
    await bind(handle, key, "red-on-done", "RED", cycleId);

    await setCycle(handle, key, planId, cycleId, "done");

    const agent = await agentOf(handle, key, "red-on-done");
    expect(agent).toBeDefined();
    expect(agent!.role).toBe("RED");
    expect(agent!.boundCycleId).toBeUndefined();
    await expectStoredUnattributed(handle, key, "red-on-done", await ingest(handle, key, "red-on-done"));
  });

  test("an agent whose bound cycle is done can file its next run under another active cycle it names", async () => {
    handle = bootInProcess();
    const key = await newProject(handle, ["track-1", "track-2"]);
    const finished = await fileActive(handle, key, "binding-done-a", "track-1");
    const other = await fileActive(handle, key, "binding-active-b", "track-2");
    await bind(handle, key, "green-moves-on", "GREEN", finished.cycleId);

    await setCycle(handle, key, finished.planId, finished.cycleId, "done");
    const run = await ingest(handle, key, "green-moves-on", { cycleId: other.cycleId });

    expect(run.status, JSON.stringify(run.body)).toBe(200);
    const underOther = await testEvents(handle, key, other.cycleId);
    expect(underOther.length).toBe(1);
    expect(underOther[0]!.agentId).toBe("green-moves-on");
    expect(underOther[0]!.context?.cycleId).toBe(other.cycleId);
    // Nothing was filed under the finished cycle.
    expect((await testEvents(handle, key, finished.cycleId)).length).toBe(0);
  });

  test("an agent bound to a cycle whose plan is then closed is no longer bound, and its next run is stored unattributed instead of refused", async () => {
    handle = bootInProcess();
    const key = await newProject(handle);
    const { planId, cycleId } = await fileActive(handle, key, "binding-closed");
    await bind(handle, key, "verify-on-closed", "VERIFY", cycleId);
    // A failed cycle keeps its binding, so it is the close that must free it.
    await setCycle(handle, key, planId, cycleId, "failed");

    await closePlan(handle, key, planId);

    const agent = await agentOf(handle, key, "verify-on-closed");
    expect(agent).toBeDefined();
    expect(agent!.role).toBe("VERIFY");
    expect(agent!.boundCycleId).toBeUndefined();
    await expectStoredUnattributed(handle, key, "verify-on-closed", await ingest(handle, key, "verify-on-closed"));
  });

  test("an agent bound to the active cycle of a plan that is aborted is no longer bound, and its next run is stored unattributed instead of refused", async () => {
    handle = bootInProcess();
    const key = await newProject(handle);
    const { planId, cycleId } = await fileActive(handle, key, "binding-aborted");
    await bind(handle, key, "fix-on-aborted", "FIX", cycleId);

    await abortPlan(handle, key, planId);

    const agent = await agentOf(handle, key, "fix-on-aborted");
    expect(agent).toBeDefined();
    expect(agent!.role).toBe("FIX");
    expect(agent!.boundCycleId).toBeUndefined();
    await expectStoredUnattributed(handle, key, "fix-on-aborted", await ingest(handle, key, "fix-on-aborted"));
  });

  test("finishing a cycle leaves every agent registered with its role, its last-seen instant and its liveness, and leaves a binding to another cycle in place", async () => {
    setSystemTime(new Date(T0));
    handle = bootInProcess();
    const key = await newProject(handle, ["track-1", "track-2"]);
    const finishing = await fileActive(handle, key, "binding-finishing", "track-1");
    const running = await fileActive(handle, key, "binding-running", "track-2");
    await bind(handle, key, "green-on-finishing", "GREEN", finishing.cycleId);
    await bind(handle, key, "red-on-running", "RED", running.cycleId);
    const before = new Map((await agentsOf(handle, key)).map((a) => [a.agentId, a]));

    // Ten seconds later — well inside the online window — the cycle finishes.
    setSystemTime(new Date(T0 + 10_000));
    await setCycle(handle, key, finishing.planId, finishing.cycleId, "done");

    const after = await agentsOf(handle, key);
    expect(after.map((a) => a.agentId).sort()).toEqual([ORCH, "green-on-finishing", "red-on-running"].sort());
    const freed = after.find((a) => a.agentId === "green-on-finishing")!;
    expect(freed.boundCycleId).toBeUndefined();
    expect(freed.role).toBe("GREEN");
    expect(freed.firstSeen).toBe(before.get("green-on-finishing")!.firstSeen);
    expect(freed.lastSeen).toBe(before.get("green-on-finishing")!.lastSeen);
    expect(freed.liveness).toBe("online");
    const untouched = after.find((a) => a.agentId === "red-on-running")!;
    expect(untouched.boundCycleId).toBe(running.cycleId);
    expect(untouched.role).toBe("RED");
    expect(untouched.firstSeen).toBe(before.get("red-on-running")!.firstSeen);
    expect(untouched.lastSeen).toBe(before.get("red-on-running")!.lastSeen);
    expect(untouched.liveness).toBe("online");
    expect(after.find((a) => a.agentId === ORCH)!.role).toBe("ORCHESTRATOR");
  });
});

describe("a binding that outlives its cycle is still refused", () => {
  test("an agent bound to a cycle that failed while its plan stays open keeps its binding, and its next run is refused naming that cycle and is not stored", async () => {
    handle = bootInProcess();
    const key = await newProject(handle);
    const { planId, cycleId } = await fileActive(handle, key, "binding-failed");
    await bind(handle, key, "green-on-failed", "GREEN", cycleId);

    await setCycle(handle, key, planId, cycleId, "failed");
    const run = await ingest(handle, key, "green-on-failed");

    expect(run.status).toBe(409);
    expect(run.body.ok).toBe(false);
    expect(String(run.body.error)).toContain(String(cycleId));
    expect(run.body.event).toBeUndefined();
    expect((await testEvents(handle, key)).length).toBe(0);
    expect((await agentOf(handle, key, "green-on-failed"))!.boundCycleId).toBe(cycleId);
  });
});
