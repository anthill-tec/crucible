// An agent registered as ORCHESTRATOR is never deleted for silence: past the
// project's prune window it is still listed (its liveness may read stale or
// tombstoned) and its next verb succeeds, until it unregisters. Every other
// role keeps the prune rule: a RED agent silent past the window is gone, and
// its next run is refused as unregistered.
//
// Silence is made with bun:test's `setSystemTime`, which the in-process board
// reads too, so a jump past the window is exact and nothing sleeps. The board
// runs in process (`bootInProcess`, no socket, a ":memory:" store); the prune
// window is set through the project's own `liveness` PATCH.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";

const ORCH = "silent-orchestrator";
const RED = "silent-red";

/** 2026-04-05T06:07:08.009Z — a fixed instant to measure silence from. */
const T0 = Date.UTC(2026, 3, 5, 6, 7, 8, 9);

/** The short window the test project runs under: removed after 2 s of silence. */
const SHORT_WINDOW = { t1_ms: 500, t2_ms: 1_000, t3_ms: 2_000 };

/** The board's default removal threshold (one hour), as the project carries no override. */
const DEFAULT_PRUNE_MS = 3_600_000;

interface ListedAgent {
  agentId: string;
  role?: string;
  firstSeen: number;
  liveness: string;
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

/** A project with the orchestrator registered, under `window` when given. */
async function newProject(h: BoardHandle, window?: typeof SHORT_WINDOW): Promise<string> {
  const key = crypto.randomUUID();
  h.store.addProject({ key, name: "silence-subject", type: "backend", sutRoot: "/tmp/silence-subject" });
  if (window !== undefined) {
    const set = await patchJson(h, `/api/v2/projects/${key}`, { liveness: window });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
  }
  const reg = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
  expect(reg.status, JSON.stringify(reg.body)).toBe(200);
  return key;
}

/** The orchestrator files a one-cycle plan and activates it; a RED agent registers bound to it. */
async function activeCycleWithRed(h: BoardHandle, key: string): Promise<{ planId: number; cycleId: number }> {
  const filed = await postJson(h, `/api/v2/projects/${key}/plans`, {
    cr: "silence-plan",
    cycles: [{ label: "solo", kind: "red-green" }],
    agentId: ORCH,
  });
  expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  const planId = filed.body.planId as number;
  const cycleId = (filed.body.cycles as Array<{ id: number }>)[0]!.id;
  const active = await patchJson(h, `/api/v2/projects/${key}/plans/${planId}/cycles/${cycleId}`, {
    status: "active",
    agentId: ORCH,
  });
  expect(active.status, JSON.stringify(active.body)).toBe(200);
  const reg = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: RED, role: "RED", cycleId });
  expect(reg.status, JSON.stringify(reg.body)).toBe(200);
  return { planId, cycleId };
}

async function agentsOf(h: BoardHandle, key: string): Promise<ListedAgent[]> {
  return (await getJson(h, `/api/v2/agents?project=${key}`)).agents as ListedAgent[];
}

describe("an orchestrator is never pruned for silence", () => {
  test("an orchestrator silent past the project's prune window is still listed with its role and first registration, while a RED agent silent as long is gone", async () => {
    setSystemTime(new Date(T0));
    handle = bootInProcess();
    const key = await newProject(handle, SHORT_WINDOW);
    await activeCycleWithRed(handle, key);
    const firstSeen = (await agentsOf(handle, key)).find((a) => a.agentId === ORCH)!.firstSeen;

    setSystemTime(new Date(T0 + SHORT_WINDOW.t3_ms + 1_000));
    const listed = await agentsOf(handle, key);

    expect(listed.map((a) => a.agentId)).toEqual([ORCH]);
    const orchestrator = listed[0]!;
    expect(orchestrator.role).toBe("ORCHESTRATOR");
    expect(orchestrator.firstSeen).toBe(firstSeen);
    expect(["stale", "tombstoned"]).toContain(orchestrator.liveness);
  });

  test("an orchestrator silent past the project's prune window moves its cycle to done on its next verb", async () => {
    setSystemTime(new Date(T0));
    handle = bootInProcess();
    const key = await newProject(handle, SHORT_WINDOW);
    const { planId, cycleId } = await activeCycleWithRed(handle, key);

    setSystemTime(new Date(T0 + SHORT_WINDOW.t3_ms + 1_000));
    // The agents read runs first, as a dashboard poll would between two verbs.
    await agentsOf(handle, key);
    const done = await patchJson(handle, `/api/v2/projects/${key}/plans/${planId}/cycles/${cycleId}`, {
      status: "done",
      agentId: ORCH,
    });

    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((done.body.cycle as { status: string }).status).toBe("done");
  });

  test("an orchestrator silent past the default one-hour window files a plan on its next verb, with no read in between", async () => {
    setSystemTime(new Date(T0));
    handle = bootInProcess();
    const key = await newProject(handle);

    setSystemTime(new Date(T0 + DEFAULT_PRUNE_MS + 60_000));
    const filed = await postJson(handle, `/api/v2/projects/${key}/plans`, {
      cr: "silence-after-an-hour",
      cycles: [{ label: "solo", kind: "red-green" }],
      agentId: ORCH,
    });

    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    expect(filed.body.ok).toBe(true);
    const listed = await agentsOf(handle, key);
    expect(listed.filter((a) => a.agentId === ORCH).length).toBe(1);
  });
});

describe("every other role is still pruned for silence", () => {
  test("a RED agent silent past the project's prune window is not listed, and its next run is refused as unregistered and not stored", async () => {
    setSystemTime(new Date(T0));
    handle = bootInProcess();
    const key = await newProject(handle, SHORT_WINDOW);
    await activeCycleWithRed(handle, key);

    setSystemTime(new Date(T0 + SHORT_WINDOW.t3_ms + 1_000));
    expect((await agentsOf(handle, key)).map((a) => a.agentId)).not.toContain(RED);

    const run = await postJson(handle, "/api/v2/runs/parsed", {
      projectKey: key,
      agentId: RED,
      summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 3 },
      tree: [{ name: "suite", status: "pass", children: [{ name: "only", status: "pass", duration_ms: 3 }] }],
    });
    expect(run.status).toBe(409);
    expect(run.body.ok).toBe(false);
    expect(String(run.body.error)).toContain(RED);
    const events = (await getJson(handle, `/api/v2/events?project=${key}`)).events as Array<{ kind: string }>;
    expect(events.filter((e) => e.kind === "test").length).toBe(0);
    expect((await agentsOf(handle, key)).map((a) => a.agentId)).not.toContain(RED);
  });
});
