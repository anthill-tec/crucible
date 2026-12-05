// Health (`/api/health`, `/api/v2/health`) carries
// `codecs: {test: [...], coverage: [...], view: [...], stream: [...]}` — the
// names this board decodes — so a client can check a codec before it sends.
// What a client acts on is that every name health lists is one the board's
// ingest takes, and a name it does not list is refused: that is what is driven
// here, through the real production HTTP surface (`bootInProcess`, in-memory
// store), never a typed copy of the lists.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()?.stop();
});

type Body = Record<string, unknown>;

async function post(handle: BoardHandle, path: string, body: unknown): Promise<{ status: number; body: Body }> {
  const res = await send(handle, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Body };
}

describe("health names the codecs the board decodes", () => {
  test("every codec GET /api/v2/health lists under test is taken by the run ingest, every one under stream opens and closes a streamed run, and an unlisted name is refused", async () => {
    const handle = bootInProcess();
    handles.push(handle);
    const res = await send(handle, "/api/v2/health");
    expect(res.status).toBe(200);
    const health = (await res.json()) as { ok?: unknown; codecs?: { test?: string[]; stream?: string[] } };
    expect(health.ok).toBe(true);
    const testCodecs = health.codecs?.test ?? [];
    const streamCodecs = health.codecs?.stream ?? [];
    expect(testCodecs.length).toBeGreaterThan(0);
    expect(streamCodecs.length).toBeGreaterThan(0);

    const project = await post(handle, "/api/v2/projects", { name: "health-codecs" });
    const projectKey = (project.body.project as { key: string }).key;
    const agentId = "codec-prober";
    const registered = await post(handle, "/api/v2/agents/register", { projectKey, agentId, role: "report" });
    expect(registered.status).toBe(200);

    // A report codec the board knows gets as far as reading its report: sent
    // with none, the refusal asks for the report, never names the codec unknown.
    for (const codec of testCodecs.filter((name) => !streamCodecs.includes(name))) {
      const sent = await post(handle, "/api/v2/runs", { projectKey, agentId, codec });
      expect({ codec, status: sent.status, error: sent.body.error }).toEqual({
        codec,
        status: 400,
        error: "either data or dataPath is required",
      });
    }

    // A stream codec opens a run, holds its batch and closes it: the close is
    // stored as a run event.
    for (const codec of streamCodecs) {
      const started = await post(handle, "/api/v2/runs/start", { projectKey, agentId });
      expect(started.status).toBe(202);
      const runId = started.body.runId as string;
      const batch = await post(handle, `/api/v2/runs/${runId}/stream`, { projectKey, agentId, codec, from: 0, data: "\n" });
      expect({ codec, status: batch.status }).toEqual({ codec, status: 200 });
      const closed = await post(handle, "/api/v2/runs", { projectKey, agentId, codec, runId, runnerExit: 1 });
      expect({ codec, status: closed.status, ok: closed.body.ok }).toEqual({ codec, status: 200, ok: true });
      expect(typeof closed.body.event).toBe("string");
    }

    // NEGATIVE — a name health does not list is refused, and nothing is stored.
    const unlisted = "not-a-listed-codec";
    expect(testCodecs).not.toContain(unlisted);
    const refused = await post(handle, "/api/v2/runs", { projectKey, agentId, codec: unlisted, data: "x" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe(`unknown codec: ${unlisted}`);
    expect(refused.body.event).toBeUndefined();
  });
});
