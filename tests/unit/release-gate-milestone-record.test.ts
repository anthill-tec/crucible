// A release gate's record: the reserved `release-gate` milestone type.
//
// `release-gate` files one record per gate run under its release, through
// `POST /api/v2/milestones {projectKey, agentId, type: "release-gate", label,
// releaseGate}`. The board:
//
//   - accepts `release-gate` for every project, declared or not, and refuses a
//     project that tries to declare it as its own, naming what the server
//     derives from it (the History's and the roadmap's release gate);
//   - stores a well-formed `releaseGate` and serves it back unchanged on
//     `GET /api/v2/projects/<key>/milestones?type=release-gate`, as the record's
//     `releaseGate` field, and narrows that read to one release's records by
//     `&label=<release>` (an empty `label` narrows nothing);
//   - validates the object WHOLE: any ill-formed field is refused with 400, a
//     help naming the shape, and nothing stored;
//   - refuses a `label` it holds no release for (neither proposed nor shipped)
//     with 404, and stores nothing.
//
// The `releaseGate` object:
//   gateRun        a non-empty string
//   base           a non-empty string
//   baseTag?       a string
//   noMistakesRun? a string
//   outcome        "running" | "passed" | "stopped"
//   stages         [{stage, status, durationMs?, detail?}] — stage one of the
//                  eight, in order, no repeat; status "passed" | "failed" |
//                  "skipped" | "running"; durationMs a non-negative integer.
//                  push, pr and ci are never stages.
//   fixes          [{sha, subject}], both non-empty strings
//   stopped        [{id, step, severity, file, description}], all strings;
//                  file may be empty
//
// Every refusal case first files a well-formed record under the same release,
// so "nothing stored" is measured against a held record and the refusal can
// never be the type being refused as unknown.
//
// Each test boots its own in-process board over a `:memory:` store, with no
// socket; nothing reads an operator's board or configuration.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const CALLER = "release-gate-recorder";
const TYPE = "release-gate";
/** The release every record in this file is filed under, proposed in `seedProject`. */
const LABEL = "0.9.0";
const TARGET_AT = 1_797_768_000; // 2026-12-20
const RELEASED_AT = 1_797_900_000;

interface Answer {
  status: number;
  body: {
    ok?: boolean;
    error?: string;
    help?: string[];
    changed?: boolean;
    project?: { key: string };
    milestones?: MilestoneWire[];
    totalCount?: number;
    [key: string]: unknown;
  };
}

interface MilestoneWire {
  id: string;
  type?: string;
  label?: string;
  releaseGate?: unknown;
  [key: string]: unknown;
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

async function call(board: BoardHandle, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await send(board, path, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  return { status: res.status, body: (await res.json()) as Answer["body"] };
}

/** A project with the recorder registered and `LABEL` proposed. */
async function seedProject(board: BoardHandle, name: string): Promise<string> {
  const created = await call(board, "POST", "/api/v2/projects", { name });
  const key = created.body.project?.key;
  if (typeof key !== "string") throw new Error(`project ${name} was not created: ${JSON.stringify(created.body)}`);
  const registered = await call(board, "POST", "/api/v2/agents/register", {
    projectKey: key,
    agentId: CALLER,
    role: "ORCHESTRATOR",
  });
  expect(registered.status).toBe(200);
  await propose(board, key, LABEL);
  return key;
}

async function propose(board: BoardHandle, key: string, label: string): Promise<void> {
  const proposed = await call(board, "POST", `/api/v2/projects/${key}/release-proposals`, {
    agentId: CALLER,
    label,
    targetAt: TARGET_AT,
  });
  expect(proposed.status).toBe(200);
}

async function ship(board: BoardHandle, key: string, label: string, commit: string): Promise<void> {
  const shipped = await call(board, "POST", "/api/v2/milestones", {
    projectKey: key,
    agentId: CALLER,
    type: "release",
    label,
    commit,
    releasedAt: RELEASED_AT,
  });
  expect([200, 201]).toContain(shipped.status);
}

function fileReleaseGate(
  board: BoardHandle,
  key: string,
  fields: Record<string, unknown>,
): Promise<Answer> {
  return call(board, "POST", "/api/v2/milestones", { projectKey: key, agentId: CALLER, type: TYPE, ...fields });
}

async function releaseGateRecords(board: BoardHandle, key: string): Promise<MilestoneWire[]> {
  const read = await call(board, "GET", `/api/v2/projects/${key}/milestones?type=${TYPE}`);
  expect(read.status).toBe(200);
  return read.body.milestones ?? [];
}

/** A stopped gate with every field the record holds, `file` empty on one finding. */
function stoppedGate(): Record<string, unknown> {
  return {
    gateRun: "gr-20261216T023000Z-7f3a",
    base: "8b7a736f0c1d2e3f",
    baseTag: "v0.8.2",
    noMistakesRun: "nm-01JF3QZ8W4",
    outcome: "stopped",
    stages: [
      { stage: "intent", status: "passed", durationMs: 4200 },
      { stage: "rebase", status: "skipped", durationMs: 0 },
      { stage: "review", status: "failed", durationMs: 224_000, detail: "2 findings need the user" },
    ],
    fixes: [
      { sha: "a1b2c3d4", subject: "docs: correct the release notes' install line" },
      { sha: "e5f6a7b8", subject: "docs: name the new flag in the CLI reference" },
    ],
    stopped: [
      {
        id: "F-1",
        step: "review",
        severity: "error",
        file: "src/release.ts",
        description: "the tag is computed before the version bump is committed",
      },
      { id: "F-2", step: "review", severity: "warning", file: "", description: "the changelog names no date" },
    ],
  };
}

/** A gate in progress at its last stage: all eight stages in order, no base tag or run id. */
function runningGate(): Record<string, unknown> {
  return {
    gateRun: "gr-20261216T050000Z-91c0",
    base: "c0ffee12",
    outcome: "running",
    stages: [
      { stage: "intent", status: "passed", durationMs: 3900 },
      { stage: "rebase", status: "passed", durationMs: 1500 },
      { stage: "review", status: "passed", durationMs: 198_000 },
      { stage: "test", status: "passed", durationMs: 412_000 },
      { stage: "document", status: "skipped" },
      { stage: "lint", status: "passed", durationMs: 22_000 },
      { stage: "release-checks", status: "passed", durationMs: 61_000 },
      { stage: "verification", status: "running" },
    ],
    fixes: [],
    stopped: [],
  };
}

describe("release-gate is a reserved milestone type", () => {
  test("a project that declared nothing and a project that declared its own vocabulary both file a release-gate record", async () => {
    const board = boot();
    const plain = await seedProject(board, "release-gate-undeclared");
    const declaring = await seedProject(board, "release-gate-declared");
    const declared = await call(board, "PATCH", `/api/v2/projects/${declaring}`, { milestoneTypes: ["risk-review"] });
    expect(declared.status).toBe(200);

    const fromPlain = await fileReleaseGate(board, plain, { label: LABEL, releaseGate: stoppedGate() });
    const fromDeclaring = await fileReleaseGate(board, declaring, { label: LABEL, releaseGate: runningGate() });

    expect(fromPlain.status).toBe(201);
    expect(fromPlain.body.ok).toBe(true);
    expect(fromDeclaring.status).toBe(201);
    expect(fromDeclaring.body.ok).toBe(true);
    expect((await releaseGateRecords(board, plain)).map((r) => r.releaseGate)).toEqual([stoppedGate()]);
    expect((await releaseGateRecords(board, declaring)).map((r) => r.releaseGate)).toEqual([runningGate()]);
  });

  test("a project declaring release-gate as its own type is refused 400 as reserved, the help naming what the server derives from it, and nothing is declared", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-reserved");

    const refused = await call(board, "PATCH", `/api/v2/projects/${key}`, {
      milestoneTypes: ["risk-review", "release-gate"],
    });

    expect(refused.status).toBe(400);
    expect(refused.body.ok).toBe(false);
    expect(refused.body.error).toContain('"release-gate" is a RESERVED milestone type');
    const help = (refused.body.help ?? []).join("\n");
    expect(help).toContain("release-gate is a RESERVED milestone type");
    expect(help).toContain("History");
    expect(help).toContain("roadmap");
    expect(help).toContain("release gate");
    // Refused whole: the legitimate type beside it was not declared either.
    const undeclared = await fileReleaseGate(board, key, { type: "risk-review", label: "never-declared" });
    expect(undeclared.status).toBe(400);
    expect(undeclared.body.error).toContain("type must be one of:");
  });
});

describe("a well-formed release-gate record is stored and read back", () => {
  test("a stopped gate with every field reads back under its label with its releaseGate exactly as posted", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-round-trip");

    const filed = await fileReleaseGate(board, key, { label: LABEL, releaseGate: stoppedGate() });

    expect(filed.status).toBe(201);
    expect(filed.body.ok).toBe(true);
    const records = await releaseGateRecords(board, key);
    expect(records.length).toBe(1);
    expect(records[0]!.type).toBe(TYPE);
    expect(records[0]!.label).toBe(LABEL);
    expect(records[0]!.releaseGate).toEqual(stoppedGate());
  });

  test("a gate running at verification, with all eight stages in order and no base tag or run id, reads back as posted", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-running");

    const filed = await fileReleaseGate(board, key, { label: LABEL, releaseGate: runningGate() });

    expect(filed.status).toBe(201);
    const records = await releaseGateRecords(board, key);
    expect(records.length).toBe(1);
    expect(records[0]!.releaseGate).toEqual(runningGate());
    expect(records[0]!.releaseGate).not.toHaveProperty("baseTag");
    expect(records[0]!.releaseGate).not.toHaveProperty("noMistakesRun");
  });

  test("a record carrying the commit it ran on reads back with its head, beside a record filed with none", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-head");
    const headed = gateWith({ head: "3f9c2a17e4b05d6c8a91f2e3d4c5b6a7f8e9d0c1" });

    expect((await fileReleaseGate(board, key, { label: LABEL, releaseGate: runningGate() })).status).toBe(201);
    const filed = await fileReleaseGate(board, key, { label: LABEL, releaseGate: headed });

    expect(filed.status).toBe(201);
    const records = await releaseGateRecords(board, key);
    expect(records.map((r) => r.releaseGate)).toEqual([headed, runningGate()]);
    expect(records[1]!.releaseGate).not.toHaveProperty("head");
  });

  test("two snapshots of one gate run are both held, each with its own outcome", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-snapshots");
    const first = { ...stoppedGate(), outcome: "running", stages: [{ stage: "intent", status: "running" }], fixes: [], stopped: [] };

    expect((await fileReleaseGate(board, key, { label: LABEL, releaseGate: first })).status).toBe(201);
    expect((await fileReleaseGate(board, key, { label: LABEL, releaseGate: stoppedGate() })).status).toBe(201);

    const outcomes = (await releaseGateRecords(board, key)).map((r) => (r.releaseGate as { outcome: string }).outcome);
    expect(outcomes.sort()).toEqual(["running", "stopped"]);
  });
});

/** A copy of `stoppedGate()` with `edit` applied: `undefined` removes the key. */
function gateWith(edit: Record<string, unknown>): Record<string, unknown> {
  const gate: Record<string, unknown> = { ...stoppedGate(), ...edit };
  for (const [field, value] of Object.entries(edit)) if (value === undefined) delete gate[field];
  return gate;
}

function stage(entry: Record<string, unknown>): Record<string, unknown> {
  return { ...gateWith({}), stages: [entry] };
}

function stopFinding(edit: Record<string, unknown>): Record<string, unknown> {
  const finding: Record<string, unknown> = {
    id: "F-9",
    step: "review",
    severity: "error",
    file: "src/a.ts",
    description: "a finding",
    ...edit,
  };
  for (const [field, value] of Object.entries(edit)) if (value === undefined) delete finding[field];
  return gateWith({ stopped: [finding] });
}

interface Malformed {
  scenario: string;
  /** The field the refusal is about, which a help naming the shape names. */
  field: string;
  /** The post's extra fields: `releaseGate` replaced (or removed, as `undefined`). */
  releaseGate: unknown;
}

const MALFORMED: Malformed[] = [
  { scenario: "releaseGate missing", field: "releaseGate", releaseGate: undefined },
  { scenario: "releaseGate a string", field: "releaseGate", releaseGate: "stopped" },
  { scenario: "releaseGate an array", field: "releaseGate", releaseGate: [stoppedGate()] },
  { scenario: "releaseGate null", field: "releaseGate", releaseGate: null },
  { scenario: "gateRun missing", field: "gateRun", releaseGate: gateWith({ gateRun: undefined }) },
  { scenario: "gateRun empty", field: "gateRun", releaseGate: gateWith({ gateRun: "" }) },
  { scenario: "base missing", field: "base", releaseGate: gateWith({ base: undefined }) },
  { scenario: "baseTag a number", field: "baseTag", releaseGate: gateWith({ baseTag: 82 }) },
  { scenario: "noMistakesRun an object", field: "noMistakesRun", releaseGate: gateWith({ noMistakesRun: { id: "nm-1" } }) },
  { scenario: "outcome failed", field: "outcome", releaseGate: gateWith({ outcome: "failed" }) },
  { scenario: "outcome missing", field: "outcome", releaseGate: gateWith({ outcome: undefined }) },
  { scenario: "a stage outside the eight", field: "stage", releaseGate: stage({ stage: "deploy", status: "passed" }) },
  {
    scenario: "stages out of order",
    field: "stage",
    releaseGate: gateWith({
      stages: [
        { stage: "review", status: "passed" },
        { stage: "intent", status: "passed" },
      ],
    }),
  },
  {
    scenario: "a stage repeated",
    field: "stage",
    releaseGate: gateWith({
      stages: [
        { stage: "intent", status: "passed" },
        { stage: "intent", status: "failed" },
      ],
    }),
  },
  { scenario: "a status outside the four", field: "status", releaseGate: stage({ stage: "intent", status: "fixing" }) },
  { scenario: "a stage with no status", field: "status", releaseGate: stage({ stage: "intent" }) },
  { scenario: "durationMs negative", field: "durationMs", releaseGate: stage({ stage: "intent", status: "passed", durationMs: -1 }) },
  { scenario: "durationMs not an integer", field: "durationMs", releaseGate: stage({ stage: "intent", status: "passed", durationMs: 1.5 }) },
  { scenario: "durationMs a string", field: "durationMs", releaseGate: stage({ stage: "intent", status: "passed", durationMs: "4200" }) },
  { scenario: "a fixes entry missing sha", field: "sha", releaseGate: gateWith({ fixes: [{ subject: "docs: a fix" }] }) },
  { scenario: "a fixes entry missing subject", field: "subject", releaseGate: gateWith({ fixes: [{ sha: "a1b2c3d4" }] }) },
  { scenario: "a fixes entry with an empty sha", field: "sha", releaseGate: gateWith({ fixes: [{ sha: "", subject: "docs: a fix" }] }) },
  { scenario: "a stopped entry missing description", field: "description", releaseGate: stopFinding({ description: undefined }) },
  { scenario: "a stopped entry missing file", field: "file", releaseGate: stopFinding({ file: undefined }) },
  { scenario: "a stopped entry whose severity is not a string", field: "severity", releaseGate: stopFinding({ severity: 2 }) },
  { scenario: "push listed as a stage", field: "stage", releaseGate: stage({ stage: "push", status: "skipped" }) },
  { scenario: "pr listed as a stage", field: "stage", releaseGate: stage({ stage: "pr", status: "skipped" }) },
  { scenario: "ci listed as a stage", field: "stage", releaseGate: stage({ stage: "ci", status: "skipped" }) },
  { scenario: "an empty head", field: "head", releaseGate: gateWith({ head: "" }) },
  { scenario: "a head that is a number", field: "head", releaseGate: gateWith({ head: 40 }) },
  { scenario: "a head that is null", field: "head", releaseGate: gateWith({ head: null }) },
];

describe("a malformed releaseGate is refused whole, and nothing is stored", () => {
  for (const malformed of MALFORMED) {
    test(`${malformed.scenario}: 400 with a help naming the releaseGate shape and ${malformed.field}, and the held records unchanged`, async () => {
      const board = boot();
      const key = await seedProject(board, `release-gate-malformed-${malformed.field}`);
      const held = await fileReleaseGate(board, key, { label: LABEL, releaseGate: runningGate() });
      expect(held.status).toBe(201);

      const refused = await fileReleaseGate(board, key, {
        label: LABEL,
        ...(malformed.releaseGate !== undefined ? { releaseGate: malformed.releaseGate } : {}),
      });

      expect(refused.status).toBe(400);
      expect(refused.body.ok).toBe(false);
      const help = (refused.body.help ?? []).join("\n");
      expect(help).toContain("releaseGate");
      expect(help).toContain(malformed.field);
      const records = await releaseGateRecords(board, key);
      expect(records.map((r) => r.releaseGate)).toEqual([runningGate()]);
    });
  }
});

describe("a release-gate record is filed only under a release the board holds", () => {
  test("a label neither proposed nor shipped is refused 404, and nothing is stored", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-unknown-label");

    const refused = await fileReleaseGate(board, key, { label: "7.7.7", releaseGate: stoppedGate() });

    expect(refused.status).toBe(404);
    expect(refused.body.ok).toBe(false);
    expect(await releaseGateRecords(board, key)).toEqual([]);
  });

  test("a proposed label and a shipped label are both accepted, each record under its own label", async () => {
    const board = boot();
    const key = await seedProject(board, "release-gate-known-labels");
    await propose(board, key, "0.8.0");
    await ship(board, key, "0.8.0", "5a5a5a5a");

    const onShipped = await fileReleaseGate(board, key, { label: "0.8.0", releaseGate: runningGate() });
    const onProposed = await fileReleaseGate(board, key, { label: LABEL, releaseGate: stoppedGate() });

    expect(onShipped.status).toBe(201);
    expect(onProposed.status).toBe(201);
    const byLabel = Object.fromEntries((await releaseGateRecords(board, key)).map((r) => [r.label, r.releaseGate]));
    expect(byLabel).toEqual({ "0.8.0": runningGate(), [LABEL]: stoppedGate() });
  });
});

describe("the milestones read narrows release-gate records to one label", () => {
  /** Two releases, each with a gate filed, `LABEL`'s twice: stopped, then running. */
  async function twoReleasesGated(board: BoardHandle, name: string): Promise<string> {
    const key = await seedProject(board, name);
    await propose(board, key, "0.8.0");
    for (const [label, releaseGate] of [
      ["0.8.0", stoppedGate()],
      [LABEL, stoppedGate()],
      [LABEL, runningGate()],
    ] as const) {
      expect((await fileReleaseGate(board, key, { label, releaseGate })).status).toBe(201);
    }
    return key;
  }

  test("type=release-gate&label=X answers X's release-gate records alone, newest first, and no other type under X", async () => {
    const board = boot();
    const key = await twoReleasesGated(board, "release-gate-by-label");

    const read = await call(board, "GET", `/api/v2/projects/${key}/milestones?type=${TYPE}&label=${LABEL}`);

    expect(read.status).toBe(200);
    expect(read.body.totalCount).toBe(2);
    expect(read.body.milestones?.map((r) => [r.type, r.label, r.releaseGate])).toEqual([
      [TYPE, LABEL, runningGate()],
      [TYPE, LABEL, stoppedGate()],
    ]);
  });

  test("a label no record is filed under answers an empty list", async () => {
    const board = boot();
    const key = await twoReleasesGated(board, "release-gate-by-unfiled-label");

    const read = await call(board, "GET", `/api/v2/projects/${key}/milestones?type=${TYPE}&label=7.7.7`);

    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ ok: true, milestones: [], totalCount: 0 });
  });

  test("an empty label narrows nothing: every release's records are answered", async () => {
    const board = boot();
    const key = await twoReleasesGated(board, "release-gate-empty-label");

    const read = await call(board, "GET", `/api/v2/projects/${key}/milestones?type=${TYPE}&label=`);

    expect(read.status).toBe(200);
    expect(read.body.milestones?.map((r) => [r.label, r.releaseGate])).toEqual([
      [LABEL, runningGate()],
      [LABEL, stoppedGate()],
      ["0.8.0", stoppedGate()],
    ]);
  });
});
