// A kicad-cli DRC or ERC report posted to `POST /api/v2/runs/compile` with
// `format: "kicad"` and the declared project-relative path in `source` is
// decoded by the board and stored as a compile record of format `kicad`: one
// error diagnostic per error item, each filed under the declared path. A
// failure post (kicad-cli exited neither 0 nor 5) is one message-only error
// naming the failure line. A `source` that is not a non-empty string is refused
// with 400 and nothing is stored; a post of any other format ignores `source`.
//
// Driven through the real production HTTP surface (`bootInProcess`, an
// in-memory store), the register and compile routes a client uses; the stored
// record is read back through `GET /api/v2/events/<id>`. The inputs are the
// kicad-cli 10.0.8 captures under tests/fixtures/kicad/ (see its README).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const FIXTURE_DIR = join(import.meta.dir, "../fixtures", "kicad");

function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), "utf8");
}

const PCB_PATH = "boards/main.kicad_pcb";
const SCH_PATH = "boards/main.kicad_sch";
const AGENT = "drc-checker";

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
  return send(handle, route, {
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

async function registerAgent(handle: BoardHandle, key: string): Promise<void> {
  const res = await postJson(handle, "/api/v2/agents/register", {
    projectKey: key,
    agentId: AGENT,
    role: "ORCHESTRATOR",
  });
  expect(res.status).toBe(200);
}

/** A board with one project and one registered poster. */
async function subject(): Promise<{ handle: BoardHandle; key: string }> {
  const handle = boot();
  const key = seedProject(handle);
  await registerAgent(handle, key);
  return { handle, key };
}

function eventIds(handle: BoardHandle, key: string): string[] {
  return handle.store.listEvents(key, Number.MAX_SAFE_INTEGER).map((e) => e.id);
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

async function postCompile(
  handle: BoardHandle,
  key: string,
  fields: Record<string, unknown>,
): Promise<{ answer: CompileAnswer; stored: StoredCompile }> {
  const res = await postJson(handle, "/api/v2/runs/compile", { projectKey: key, agentId: AGENT, ...fields });
  expect(res.status).toBe(200);
  const answer = (await res.json()) as CompileAnswer;
  const read = await send(handle, `/api/v2/events/${answer.event}`);
  expect(read.status).toBe(200);
  const stored = ((await read.json()) as { event: StoredCompile }).event;
  return { answer, stored };
}

describe("a kicad report posted to the compile route is stored as format kicad under the declared path", () => {
  test("the exit-5 pcb drc capture is stored with errorCount 8, each diagnostic filed under the declared path", async () => {
    const { handle, key } = await subject();
    const errors = fixture("arduino-mega-pcb-drc.json");

    const { answer, stored } = await postCompile(handle, key, { format: "kicad", source: PCB_PATH, errors });

    expect(answer.errors).toBe(8);
    expect(answer.warnings).toBe(0);
    expect(answer.verdict.startsWith("COMPILE FAILED")).toBe(true);

    expect(stored.kind).toBe("compile");
    expect(stored.codec).toBe("kicad");
    expect(stored.compile.format).toBe("kicad");
    expect(stored.compile.errorCount).toBe(8);
    expect(stored.compile.warningCount).toBe(0);
    expect(stored.compile.diagnostics).toHaveLength(8);
    for (const diagnostic of stored.compile.diagnostics) {
      expect(diagnostic.file).toBe(PCB_PATH);
      expect(diagnostic.code).toBe("unconnected_items");
      expect(diagnostic.level).toBe("error");
    }
    // The first diagnostic survives the store round trip field for field.
    expect(stored.compile.diagnostics[0]).toEqual({
      file: PCB_PATH,
      code: "unconnected_items",
      message:
        "Missing connection between items; PTH pad 4 [GND] of J2 @ (126.416, 49.2) mm; " +
        "PTH pad 6 [GND] of J1 @ (140.64, 97.46) mm",
      level: "error",
    });
    expect(stored.compile.raw).toBe(errors);
  });

  test("the exit-5 sch erc capture is stored with 4 errors, each filed under the declared path", async () => {
    const { handle, key } = await subject();

    const { answer, stored } = await postCompile(handle, key, {
      format: "kicad",
      source: SCH_PATH,
      errors: fixture("arduino-mega-sch-erc.json"),
    });

    expect(answer.errors).toBe(4);
    expect(answer.verdict.startsWith("COMPILE FAILED")).toBe(true);
    expect(stored.compile.format).toBe("kicad");
    expect(stored.compile.errorCount).toBe(4);
    expect(stored.compile.diagnostics).toHaveLength(4);
    for (const diagnostic of stored.compile.diagnostics) {
      expect(diagnostic.file).toBe(SCH_PATH);
      expect(diagnostic.code).toBe("power_pin_not_driven");
      expect(diagnostic.level).toBe("error");
    }
    expect(stored.compile.diagnostics[3]?.message).toBe(
      "Input Power pin not driven by any Output Power pins; Symbol #PWR04 Pin 1 [Power input, Line] @ (31.75, 52.07) mm",
    );
  });

  test("a schematic item on a non-root sheet is stored under the declared path, a colon and the sheet's path", async () => {
    const { handle, key } = await subject();
    const report = JSON.parse(fixture("arduino-mega-sch-erc.json"));
    const root = report.sheets[0];
    report.sheets.push({
      path: "/power/",
      uuid_path: `${root.uuid_path}/0b5e1a3c-2f4d-4e6a-9c8b-7d1e2f3a4b5c`,
      violations: [structuredClone(root.violations[0])],
    });

    const { stored } = await postCompile(handle, key, {
      format: "kicad",
      source: SCH_PATH,
      errors: JSON.stringify(report, null, 4),
    });

    expect(stored.compile.errorCount).toBe(5);
    expect(stored.compile.diagnostics.map((d) => d.file)).toEqual([
      SCH_PATH,
      SCH_PATH,
      SCH_PATH,
      SCH_PATH,
      `${SCH_PATH}:/power/`,
    ]);
  });

  test("a failure post is stored as one message-only error whose message is its failure line", async () => {
    const { handle, key } = await subject();
    const line = `kicad-cli pcb drc exited 3 on ${PCB_PATH} (error)`;
    const errors = `${line}\n${fixture("missing-pcb-exit-3.txt")}`;

    const { answer, stored } = await postCompile(handle, key, { format: "kicad", source: PCB_PATH, errors });

    expect(answer.errors).toBe(1);
    expect(answer.warnings).toBe(0);
    expect(answer.verdict.startsWith("COMPILE FAILED")).toBe(true);
    expect(stored.compile.format).toBe("kicad");
    expect(stored.compile.errorCount).toBe(1);
    expect(stored.compile.diagnostics).toEqual([{ message: line, level: "error" }]);
    expect(stored.compile.raw).toBe(errors);
  });

  test("the clean pcb drc capture is stored as a failed compile with one error, the no-error-item line, never COMPILE OK", async () => {
    const { handle, key } = await subject();

    const { answer, stored } = await postCompile(handle, key, {
      format: "kicad",
      source: PCB_PATH,
      errors: fixture("eurocard-pcb-drc.json"),
    });

    expect(answer.errors).toBe(1);
    expect(answer.verdict).not.toContain("COMPILE OK");
    expect(stored.compile.format).toBe("kicad");
    expect(stored.compile.errorCount).toBe(1);
    expect(stored.compile.diagnostics).toEqual([{ message: "kicad report holds no error item", level: "error" }]);
  });
});

describe("the compile route's source", () => {
  const BAD_SOURCES: Array<[string, unknown]> = [
    ["a number", 42],
    ["an empty string", ""],
    ["null", null],
    ["an array", [PCB_PATH]],
    ["an object", { path: PCB_PATH }],
    ["a boolean", true],
  ];

  for (const [label, source] of BAD_SOURCES) {
    test(`a source that is ${label} is refused with 400 and nothing is stored`, async () => {
      const { handle, key } = await subject();
      const before = eventIds(handle, key);

      const res = await postJson(handle, "/api/v2/runs/compile", {
        projectKey: key,
        agentId: AGENT,
        format: "kicad",
        source,
        errors: fixture("arduino-mega-pcb-drc.json"),
      });

      expect(res.status).toBe(400);
      expect(eventIds(handle, key)).toEqual(before);
    });
  }

  test("a post of another format ignores source: its diagnostics keep their own file", async () => {
    const { handle, key } = await subject();
    const errors = "src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n";

    const { answer, stored } = await postCompile(handle, key, { format: "tsc", source: PCB_PATH, errors });

    expect(answer.errors).toBe(1);
    expect(stored.compile.format).toBe("tsc");
    expect(stored.compile.diagnostics).toEqual([
      {
        file: "src/app.ts",
        line: 3,
        col: 7,
        code: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
        level: "error",
      },
    ]);
  });
});
