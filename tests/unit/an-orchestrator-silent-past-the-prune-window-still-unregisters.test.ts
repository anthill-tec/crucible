// An orchestrator is never removed for silence, but it is still removed when
// it unregisters: one silent past the project's prune window unregisters, is
// no longer listed, and its next verb is refused as not registered, with
// nothing filed.
//
// Silence is made with bun:test's `setSystemTime`, which the in-process board
// reads too, so a jump past the window is exact and nothing sleeps. The board
// runs in process (`bootInProcess`, no socket, a ":memory:" store); the prune
// window is set through the project's own `liveness` PATCH.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson, send } from "../helpers/run-stream-harness.ts";

const ORCH = "leaving-orchestrator";

/** 2026-05-06T07:08:09.010Z — a fixed instant to measure silence from. */
const T0 = Date.UTC(2026, 4, 6, 7, 8, 9, 10);

/** The short window the test project runs under: removed after 2 s of silence. */
const SHORT_WINDOW = { t1_ms: 500, t2_ms: 1_000, t3_ms: 2_000 };

let handle: BoardHandle | undefined;

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
});

async function listedIds(h: BoardHandle, key: string): Promise<string[]> {
  return ((await getJson(h, `/api/v2/agents?project=${key}`)).agents as Array<{ agentId: string }>).map(
    (a) => a.agentId,
  );
}

describe("an orchestrator silent past the prune window still unregisters", () => {
  test("it is no longer listed after it unregisters, and its next verb is refused as not registered", async () => {
    setSystemTime(new Date(T0));
    handle = bootInProcess();
    const key = crypto.randomUUID();
    handle.store.addProject({ key, name: "leave-subject", type: "backend", sutRoot: "/tmp/leave-subject" });
    const window = await send(handle, `/api/v2/projects/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ liveness: SHORT_WINDOW }),
    });
    expect(window.status).toBe(200);
    const reg = await postJson(handle, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
    expect(reg.status, JSON.stringify(reg.body)).toBe(200);

    setSystemTime(new Date(T0 + SHORT_WINDOW.t3_ms + 1_000));
    // Precondition: silence alone did not remove it.
    expect(await listedIds(handle, key)).toContain(ORCH);

    const gone = await postJson(handle, "/api/v2/agents/unregister", { projectKey: key, agentId: ORCH });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    expect(await listedIds(handle, key)).not.toContain(ORCH);

    const filed = await postJson(handle, `/api/v2/projects/${key}/plans`, {
      cr: "after-unregister",
      cycles: [{ label: "solo", kind: "red-green" }],
      agentId: ORCH,
    });
    expect(filed.status).toBe(409);
    expect(filed.body.ok).toBe(false);
    expect(String(filed.body.error)).toContain(ORCH);
    const plans = (await getJson(handle, `/api/v2/projects/${key}/plans`)).plans as unknown[];
    expect(plans.length).toBe(0);
    expect(await listedIds(handle, key)).not.toContain(ORCH);
  });
});
