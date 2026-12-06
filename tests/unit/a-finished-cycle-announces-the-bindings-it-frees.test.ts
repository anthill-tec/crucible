// When finishing a cycle frees the agents bound to it, the board announces an
// `agents` change for the project, so a live dashboard redraws the agents
// without their bindings. It does so when the cycle becomes done, when its
// plan is closed and when its plan is aborted. A cycle that fails while its
// plan stays open keeps its bindings, and no `agents` change is announced.
//
// Driven through the real router in process (`bootInProcess`, no socket, a
// ":memory:" store). The changes are read off the store's own `onChange`
// subscription, the one the live channel listens on, and counted only while
// the finishing verb runs.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";

const ORCH = "announcing-orchestrator";
const BOUND = "bound-red";

let handle: BoardHandle | undefined;

afterEach(() => {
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

/** A project with the orchestrator registered and one active cycle with a RED agent bound to it. */
async function boundCycle(h: BoardHandle): Promise<{ key: string; planId: number; cycleId: number }> {
  const key = crypto.randomUUID();
  h.store.addProject({ key, name: "announce-subject", type: "backend", sutRoot: "/tmp/announce-subject" });
  const orch = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
  expect(orch.status, JSON.stringify(orch.body)).toBe(200);
  const filed = await postJson(h, `/api/v2/projects/${key}/plans`, {
    cr: "announce-plan",
    cycles: [{ label: "solo", kind: "red-green" }],
    agentId: ORCH,
  });
  expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  const planId = filed.body.planId as number;
  const cycleId = (filed.body.cycles as Array<{ id: number }>)[0]!.id;
  await setCycle(h, key, planId, cycleId, "active");
  const red = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: BOUND, role: "RED", cycleId });
  expect(red.status, JSON.stringify(red.body)).toBe(200);
  return { key, planId, cycleId };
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

/** The `agents` changes the project announces while `verb` runs. */
async function agentsChangesDuring(h: BoardHandle, key: string, verb: () => Promise<void>): Promise<number> {
  let changes = 0;
  const unsubscribe = h.store.onChange((kind, projectKey) => {
    if (kind === "agents" && projectKey === key) changes += 1;
  });
  try {
    await verb();
  } finally {
    unsubscribe();
  }
  return changes;
}

async function boundCycleOf(h: BoardHandle, key: string, agentId: string): Promise<number | undefined> {
  const agents = (await getJson(h, `/api/v2/agents?project=${key}`)).agents as Array<{
    agentId: string;
    boundCycleId?: number;
  }>;
  const agent = agents.find((a) => a.agentId === agentId);
  expect(agent).toBeDefined();
  return agent!.boundCycleId;
}

describe("a finished cycle announces the bindings it frees", () => {
  test("an agents change is announced when a bound cycle becomes done", async () => {
    handle = bootInProcess();
    const h = handle;
    const { key, planId, cycleId } = await boundCycle(h);

    const changes = await agentsChangesDuring(h, key, () => setCycle(h, key, planId, cycleId, "done"));

    expect(changes).toBeGreaterThan(0);
    expect(await boundCycleOf(h, key, BOUND)).toBeUndefined();
  });

  test("an agents change is announced when the plan of a bound cycle is closed", async () => {
    handle = bootInProcess();
    const h = handle;
    const { key, planId, cycleId } = await boundCycle(h);
    // A failed cycle keeps its binding, so it is the close that frees it.
    await setCycle(h, key, planId, cycleId, "failed");

    const changes = await agentsChangesDuring(h, key, () => closePlan(h, key, planId));

    expect(changes).toBeGreaterThan(0);
    expect(await boundCycleOf(h, key, BOUND)).toBeUndefined();
  });

  test("an agents change is announced when the plan of a bound cycle is aborted", async () => {
    handle = bootInProcess();
    const h = handle;
    const { key, planId } = await boundCycle(h);

    const changes = await agentsChangesDuring(h, key, () => abortPlan(h, key, planId));

    expect(changes).toBeGreaterThan(0);
    expect(await boundCycleOf(h, key, BOUND)).toBeUndefined();
  });

  test("no agents change is announced when a bound cycle fails while its plan stays open", async () => {
    handle = bootInProcess();
    const h = handle;
    const { key, planId, cycleId } = await boundCycle(h);

    const changes = await agentsChangesDuring(h, key, () => setCycle(h, key, planId, cycleId, "failed"));

    expect(changes).toBe(0);
    expect(await boundCycleOf(h, key, BOUND)).toBe(cycleId);
  });
});
