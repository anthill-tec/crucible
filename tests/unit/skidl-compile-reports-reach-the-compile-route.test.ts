// A SKiDL ERC report posted to `POST /api/v2/runs/compile` with
// `format: "skidl"` is decoded by the board and stored as a compile record of
// format `skidl`: the record names the format and carries the ERC diagnostics,
// and a report with no ERC error (a clean ERC summary, which the client only
// files when the script failed) is stored as a failed compile with one error —
// never `COMPILE OK`.
//
// Driven through the real production HTTP surface (`bootInProcess`, an
// in-memory store), the register and compile routes a client uses; the stored
// record is read back through `GET /api/v2/events/<id>`. The inputs are the
// SKiDL 3.0.0 captures under tests/fixtures/skidl/ (see its README).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const FIXTURE_DIR = join(import.meta.dir, "../fixtures", "skidl");

function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), "utf8");
}

const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()?.stop();
});

function boot(): BoardHandle {
  const handle = bootInProcess();
  handles.push(handle);
  return handle;
}

async function postJson(handle: BoardHandle, route: string, body: unknown): Promise<Response> {
  return send(handle, `${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function seedProject(handle: BoardHandle): string {
  const key = crypto.randomUUID();
  handle.store.addProject({ key, name: "controller-board", type: "backend", sutRoot: "/tmp/controller-board" });
  return key;
}

async function registerAgent(handle: BoardHandle, key: string, agentId: string): Promise<void> {
  const res = await postJson(handle, "/api/v2/agents/register", {
    projectKey: key,
    agentId,
    role: "ORCHESTRATOR",
  });
  expect(res.status).toBe(200);
}

interface CompileAnswer {
  ok: boolean;
  event: string;
  errors: number;
  warnings: number;
  verdict: string;
}

interface StoredCompile {
  kind: string;
  codec?: string;
  compile: {
    format: string;
    errorCount: number;
    warningCount: number;
    diagnostics: Array<Record<string, unknown>>;
    raw: string;
  };
}

async function postSkidlCompile(
  handle: BoardHandle,
  key: string,
  agentId: string,
  errors: string,
): Promise<{ answer: CompileAnswer; stored: StoredCompile }> {
  const res = await postJson(handle, "/api/v2/runs/compile", {
    projectKey: key,
    agentId,
    format: "skidl",
    errors,
  });
  expect(res.status).toBe(200);
  const answer = (await res.json()) as CompileAnswer;
  const read = await send(handle, `/api/v2/events/${answer.event}`);
  expect(read.status).toBe(200);
  const stored = ((await read.json()) as { event: StoredCompile }).event;
  return { answer, stored };
}

describe("a skidl ERC report posted to the compile route is stored as format skidl", () => {
  test("the 1-error capture is stored as a compile record of format `skidl` with 1 error and 17 warnings", async () => {
    const handle = boot();
    const key = seedProject(handle);
    await registerAgent(handle, key, "erc-checker");
    const errors = fixture("erc-1-error-17-warnings.txt");

    const { answer, stored } = await postSkidlCompile(handle, key, "erc-checker", errors);

    expect(answer.errors).toBe(1);
    expect(answer.warnings).toBe(17);
    expect(answer.verdict.startsWith("COMPILE FAILED")).toBe(true);

    expect(stored.kind).toBe("compile");
    expect(stored.codec).toBe("skidl");
    expect(stored.compile.format).toBe("skidl");
    expect(stored.compile.errorCount).toBe(1);
    expect(stored.compile.warningCount).toBe(17);
    expect(stored.compile.diagnostics).toHaveLength(18);
    // The error record survives the store round trip field for field: no file, line or code.
    expect(stored.compile.diagnostics[0]).toStrictEqual({
      message:
        "Pin conflict on net SHARED, POWER-OUT pin 2/VO of AMS1117-3.3/U1 <==> " +
        "POWER-OUT pin 5/VOUT of AP2112K-3.3/U2 (POWER-OUT connected to POWER-OUT)",
      level: "error",
    });
    expect(stored.compile.diagnostics[1]).toStrictEqual({
      message: "Unconnected pin: INPUT pin 3/EN of AP2112K-3.3/U2.",
      level: "warning",
    });
    expect(stored.compile.raw).toBe(errors);
  });

  test("the clean capture is stored as a failed compile with one error, not `COMPILE OK`", async () => {
    const handle = boot();
    const key = seedProject(handle);
    await registerAgent(handle, key, "erc-checker");

    const { answer, stored } = await postSkidlCompile(handle, key, "erc-checker", fixture("erc-clean.txt"));

    expect(answer.errors).toBe(1);
    expect(answer.warnings).toBe(0);
    expect(answer.verdict.startsWith("COMPILE FAILED")).toBe(true);
    expect(answer.verdict).not.toContain("COMPILE OK");

    expect(stored.codec).toBe("skidl");
    expect(stored.compile.format).toBe("skidl");
    expect(stored.compile.errorCount).toBe(1);
    expect(stored.compile.diagnostics).toHaveLength(1);
    const only = stored.compile.diagnostics[0] ?? {};
    expect(only.level).toBe("error");
    expect("file" in only).toBe(false);
    expect("line" in only).toBe(false);
    expect(String(only.message).replace(/\s+/g, " ").trim()).toBe(
      "ERC INFO: No errors or warnings found while running ERC.",
    );
  });

  test("the crashed-script capture is stored as a failed compile naming the exception", async () => {
    const handle = boot();
    const key = seedProject(handle);
    await registerAgent(handle, key, "erc-checker");

    const { answer, stored } = await postSkidlCompile(
      handle,
      key,
      "erc-checker",
      fixture("crash-bad-pin-name.txt"),
    );

    expect(answer.errors).toBe(1);
    expect(answer.verdict.startsWith("COMPILE FAILED")).toBe(true);
    expect(stored.compile.format).toBe("skidl");
    expect(stored.compile.diagnostics).toStrictEqual([
      {
        file: "/home/user/hardware/controller-board/board.py",
        line: 22,
        message: "TypeError: unsupported operand type(s) for +=: 'NoneType' and 'Net'",
        level: "error",
      },
    ]);
  });
});
