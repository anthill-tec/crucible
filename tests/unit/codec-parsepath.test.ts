// CR-CRU-010 §S1 — Path-capable Codec interface: `Codec` gains optional
// `parsePath?(path: string): Promise<RunSchema>`; the `junit` registry entry
// registers `parseJunitPath`. Both ingest routes resolve `dataPath` THROUGH
// the registry entry — `parseRunBody` (src/codecs/index.ts) calls
// `codec.parsePath` instead of special-casing `parseJunitPath`. A codec
// without `parsePath` given a `dataPath` request → 400 naming the codec.
//
// RED phase: `codecs.get("junit")!.parsePath` does not exist yet (Codec only
// has `parse` today) and `parseRunBody` still calls `parseJunitPath` directly
// regardless of which codec was resolved — every test below is expected to
// FAIL until GREEN implements §S1. Accesses to the not-yet-existing
// `parsePath` field go through an `unknown`-cast helper so this file stays
// tsc-clean both before and after GREEN (the Codec interface itself is
// production code and is not touched here).
import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { codecs } from "../../src/codecs/index.ts";
import type { Codec } from "../../src/codecs/index.ts";
import type { RunSchema } from "../../src/types.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

/** Runtime-only view of a codec's optional parsePath — avoids depending on
 * the Codec interface already declaring `parsePath` (that's GREEN's job),
 * so this file type-checks cleanly in both RED and GREEN. */
function parsePathOf(codec: Codec | undefined): ((path: string) => Promise<RunSchema>) | undefined {
  return (codec as unknown as { parsePath?: (path: string) => Promise<RunSchema> } | undefined)
    ?.parsePath;
}

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), "codec-parsepath-"));
}

const JUNIT_2CASE_ALLPASS = [
  '<testsuite name="SuiteA" tests="2">',
  '<testcase name="a1" time="0.1"/>',
  '<testcase name="a2" time="0.1"/>',
  "</testsuite>",
].join("\n");

describe("Codec.parsePath interface — CR-CRU-010 §S1", () => {
  let handle: BoardHandle | undefined;
  let tmpDirs: string[] = [];

  afterEach(() => {
    handle?.stop();
    handle = undefined;
    for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
    tmpDirs = [];
    codecs.delete("stub-nopath");
  });

  async function postJson(path: string, body: unknown): Promise<Response> {
    return send(handle!, `${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function createProjectV2(name: string): Promise<string> {
    const res = await postJson("/api/v2/projects", { name });
    const body = (await res.json()) as { ok: true; project: { key: string } };
    return body.project.key;
  }

  test("junit codec's parsePath(dir) resolves the same RunSchema as parsing the file directly (delegate check)", async () => {
    const dir = freshDir();
    tmpDirs.push(dir);
    writeFileSync(join(dir, "TEST-a.xml"), JUNIT_2CASE_ALLPASS);

    const junitCodec = codecs.get("junit");
    expect(junitCodec).toBeDefined();
    const parsePathFn = parsePathOf(junitCodec);
    expect(typeof parsePathFn).toBe("function");

    const run = await parsePathFn!(dir);
    expect(run.summary).toEqual({ total: 2, passed: 2, failed: 0, pending: 0, duration_ms: 200 });
  });

  // CR-CRU-008 §S4: the v1-route sibling of this test ("400: dataPath
  // request through a codec without parsePath names the codec (v1 POST
  // /api/ingest)") had the v1 route as its actual subject — moved to
  // tests/archive/v1-sections.test.ts on shim retirement. The v2 test below
  // already exercises the exact same shared parseRunBody/registry logic.
  test("400: dataPath request through a codec without parsePath names the codec (v2 POST /api/v2/runs)", async () => {
    handle = bootInProcess();
    const key = await createProjectV2("parsepath-stub-v2");
    const dir = freshDir();
    tmpDirs.push(dir);
    writeFileSync(join(dir, "TEST-a.xml"), JUNIT_2CASE_ALLPASS);

    codecs.set("stub-nopath", { parse: (data: string) => JSON.parse(data) as RunSchema });

    const res = await postJson("/api/v2/runs", {
      projectKey: key,
      codec: "stub-nopath",
      dataPath: dir,
      agentId: "a1",
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: false; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("stub-nopath");
  });
});
