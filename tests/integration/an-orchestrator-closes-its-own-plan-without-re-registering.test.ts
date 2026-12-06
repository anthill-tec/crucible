// The orchestrator's close sequence on a served board, with no unregister
// anywhere: it registers, files a plan, activates its cycle, is bound to that
// cycle by the gate's opening heartbeat (a role-less heartbeat carrying the
// gate's cycle id), marks the cycle done, closes the plan with its merge
// commit, and posts the `cr-merged` milestone. The plan reads closed, the
// milestone is stored with the commit, and the orchestrator is the same
// registration it started as — bound to nothing.
//
// Safety: the board binds port 0 over a ":memory:" store; every request goes
// over the real socket.
import { describe, test, expect, afterEach } from "bun:test";
import type { ServerHandle } from "../../src/server.ts";
import { bootOn, getJson, postJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";

const ORCH = "closing-orchestrator";
const CR = "closing-plan";
const MERGE_SHA = "9f8e7d6c5b4a";

interface ListedAgent {
  agentId: string;
  role?: string;
  boundCycleId?: number;
  firstSeen: number;
}

interface Milestone {
  id: string;
  type?: string;
  label?: string;
  commit?: string;
}

let board: ServerHandle | undefined;

afterEach(() => {
  board?.stop();
  board = undefined;
});

async function patchJson(h: ServerHandle, route: string, body: unknown): Promise<Answer> {
  const res = await send(h, route, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function orchestratorOf(h: ServerHandle, key: string): Promise<ListedAgent | undefined> {
  const agents = (await getJson(h, `/api/v2/agents?project=${key}`)).agents as ListedAgent[];
  return agents.find((a) => a.agentId === ORCH);
}

describe("the orchestrator closes its own plan without re-registering", () => {
  test("after the gate binds it to the plan's last cycle and that cycle is done, closing the plan and posting the cr-merged milestone both succeed and the milestone is stored with the merge commit", async () => {
    board = bootOn();
    const key = crypto.randomUUID();
    board.store.addProject({ key, name: "close-subject", type: "backend", sutRoot: "/tmp/close-subject" });

    const reg = await postJson(board, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);
    const firstSeen = (await orchestratorOf(board, key))!.firstSeen;

    const filed = await postJson(board, `/api/v2/projects/${key}/plans`, {
      cr: CR,
      cycles: [{ label: "verify", kind: "verify" }],
      agentId: ORCH,
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const planId = filed.body.planId as number;
    const cycleId = (filed.body.cycles as Array<{ id: number }>)[0]!.id;
    const cycleRoute = `/api/v2/projects/${key}/plans/${planId}/cycles/${cycleId}`;

    const active = await patchJson(board, cycleRoute, { status: "active", agentId: ORCH });
    expect(active.status, JSON.stringify(active.body)).toBe(200);
    const gate = await postJson(board, "/api/v2/agents/heartbeat", {
      projectKey: key,
      agentId: ORCH,
      cycleId,
      message: "gated pre-merge-gate run starting",
    });
    expect(gate.status, JSON.stringify(gate.body)).toBe(200);
    // The gate's heartbeat really bound the orchestrator to the cycle.
    expect((await orchestratorOf(board, key))!.boundCycleId).toBe(cycleId);

    const done = await patchJson(board, cycleRoute, { status: "done", agentId: ORCH });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const closed = await patchJson(board, `/api/v2/projects/${key}/plans/${planId}`, {
      status: "closed",
      merge: { commit: MERGE_SHA },
      agentId: ORCH,
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect((closed.body.plan as { status: string }).status).toBe("closed");

    const merged = await postJson(board, "/api/v2/milestones", {
      projectKey: key,
      agentId: ORCH,
      type: "cr-merged",
      label: CR,
      cr: CR,
      commit: MERGE_SHA,
    });
    expect(merged.status, JSON.stringify(merged.body)).toBe(201);
    expect(merged.body.ok).toBe(true);

    const markers = (await getJson(board, `/api/v2/projects/${key}/milestones?type=cr-merged`)).milestones as Milestone[];
    expect(markers.length).toBe(1);
    expect(markers[0]!.id).toBe(merged.body.event as string);
    expect(markers[0]!.label).toBe(CR);
    expect(markers[0]!.commit).toBe(MERGE_SHA);

    const plans = (await getJson(board, `/api/v2/projects/${key}/plans?status=closed`)).plans as Array<{
      planId: number;
      status: string;
    }>;
    expect(plans.map((p) => [p.planId, p.status])).toEqual([[planId, "closed"]]);

    // The same registration throughout: never unregistered, now bound to nothing.
    const orchestrator = (await orchestratorOf(board, key))!;
    expect(orchestrator.role).toBe("ORCHESTRATOR");
    expect(orchestrator.firstSeen).toBe(firstSeen);
    expect(orchestrator.boundCycleId).toBeUndefined();
    const lifecycle = ((await getJson(board, `/api/v2/events?project=${key}`)).events as Array<{
      kind: string;
      agentId: string;
      action?: string;
    }>).filter((e) => e.kind === "lifecycle" && e.agentId === ORCH);
    expect(lifecycle.map((e) => e.action)).toEqual(["registered"]);
  });
});
