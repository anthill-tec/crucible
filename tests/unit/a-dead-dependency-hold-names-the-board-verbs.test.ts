// A `next` HOLD on a dead dependency tells the caller to fix the dependency
// ON THE BOARD: its help[] names the board verbs that re-declare the set
// (`cr-depends`) and re-order the wave (`wave-sequence`), then `next` again.
// It names no file, and no retired verb: the board is the only place the
// workflow's state is kept.
//
// Driven through the real route, `GET /api/v2/projects/<key>/next`, on an
// in-process board (no socket, no listener) — so what is asserted is the
// answer a caller of the board receives, help[] included. Every id is
// synthetic.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { QueueLifecycle } from "../../src/types.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

interface NextBody {
  ok: boolean;
  decision?: string;
  cr?: string;
  trigger?: Record<string, unknown>;
  help?: string[];
  warnings?: unknown[];
}

const DEAD = "CR-DEADHOLD-DEAD";
const HELD = "CR-DEADHOLD-HELD";
const SUCCESSOR = "CR-DEADHOLD-NEXT";

const RE_SEQUENCE =
  "wave-sequence --release <v> --wave <n> --crs <a,b,c> --agent <agentId> — " +
  "re-sequence the wave if the re-pointed set changes its order";

describe("a dead-dependency HOLD names the board verbs that clear it, never a file", () => {
  let handle: BoardHandle | undefined;

  afterEach(() => {
    handle?.stop();
    handle = undefined;
  });

  async function boardHolding(lifecycle: QueueLifecycle): Promise<string> {
    handle = bootInProcess();
    const created = await send(handle, "/api/v2/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "dead-dependency-hold" }),
    });
    const key = ((await created.json()) as { project: { key: string } }).project.key;
    handle.store.replaceQueue(key, [
      { cr: DEAD, wave: "5", seq: 10, dependsOn: [], lifecycle },
      { cr: HELD, wave: "5", seq: 20, dependsOn: [DEAD] },
    ]);
    return key;
  }

  async function next(key: string): Promise<{ status: number; body: NextBody }> {
    const res = await send(handle!, `/api/v2/projects/${key}/next`, { method: "GET" });
    return { status: res.status, body: (await res.json()) as NextBody };
  }

  test("a VOID dependency: help[] is cr-depends to re-point the dependsOn off it, wave-sequence, then next", async () => {
    const key = await boardHolding({ state: "VOID", reason: "not happening", at: Date.now() });
    const { status, body } = await next(key);

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.decision).toBe("HOLD");
    expect(body.cr).toBe(HELD);
    expect(body.trigger).toEqual({ kind: "dead-dependency", cr: DEAD, state: "VOID" });
    expect(body.help).toEqual([
      "cr-depends --cr <cr> --on <a,b,c> --agent <agentId> — " +
        `re-point the dependsOn off it: ${DEAD} is VOID, so waiting will never clear this`,
      RE_SEQUENCE,
      "next",
    ]);
  });

  test("a SUPERSEDED dependency: help[] is cr-depends to re-point the dependsOn at its successor, wave-sequence, then next", async () => {
    const key = await boardHolding({ state: "SUPERSEDED", by: SUCCESSOR, at: Date.now() });
    const { status, body } = await next(key);

    expect(status).toBe(200);
    expect(body.decision).toBe("HOLD");
    expect(body.cr).toBe(HELD);
    expect(body.trigger).toEqual({ kind: "dead-dependency", cr: DEAD, state: "SUPERSEDED", by: SUCCESSOR });
    expect(body.help).toEqual([
      "cr-depends --cr <cr> --on <a,b,c> --agent <agentId> — " +
        `re-point the dependsOn at ${SUCCESSOR}: ${DEAD} is SUPERSEDED, so waiting will never clear this`,
      RE_SEQUENCE,
      "next",
    ]);
  });

  test("no step of either dead-dependency HOLD names a file or the retired queue-file verb", async () => {
    const lifecycles: QueueLifecycle[] = [
      { state: "VOID", reason: "not happening", at: Date.now() },
      { state: "SUPERSEDED", by: SUCCESSOR, at: Date.now() },
    ];
    for (const lifecycle of lifecycles) {
      const key = await boardHolding(lifecycle);
      const { body } = await next(key);
      expect(body.decision).toBe("HOLD");
      const help = body.help ?? [];
      expect(help.length).toBe(3);
      expect(help.filter((step) => step.includes("docs/changes/README.md"))).toEqual([]);
      expect(help.filter((step) => step.includes("queue-file"))).toEqual([]);
      expect(help.filter((step) => step.startsWith("cr-depends ")).length).toBe(1);
      expect(help.filter((step) => step.startsWith("wave-sequence ")).length).toBe(1);
      handle?.stop();
      handle = undefined;
    }
  });
});
