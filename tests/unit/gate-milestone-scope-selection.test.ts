// A `pre-merge-gate` milestone keeps the gate's scope selection: a gate asked
// to scope itself posts `scopeSelection`, and a full gate in a project that
// declares a scope map posts `wouldScope`, each the object
// `{scope, reason, base, changedPaths, suites, full, unmapped}`. The board
// stores either beside the verdict and serves it back unchanged on the
// milestone reads (`GET /api/v2/projects/<key>/milestones?type=` and
// `GET /api/v2/events/<id>`); refuses a malformed one as it refuses a
// malformed `scope` (400 naming the field, nothing recorded); keeps a
// milestone that carries neither exactly as before; and names both in
// health's `milestones.gate`.
//
// Well-formed: `scope` is "scoped" or "full"; `reason` is "full-glob",
// "unmapped" or null; `base` is a non-empty string; `changedPaths` is a whole
// number; `suites` maps each suite name to a list of strings (the globs that
// selected it); `full` and `unmapped` are lists of strings.
//
// Driven through the real production HTTP surface (`bootInProcess`, in-memory
// store) with a registered caller, as the gate-milestone scope-and-suites
// tests are.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const CALLER = "orchestrator-1";
/** The label every gate milestone in this file is posted under. */
const LABEL = "CR-XYZ-001";

type SelectionField = "scopeSelection" | "wouldScope";
const SELECTION_FIELDS: SelectionField[] = ["scopeSelection", "wouldScope"];

interface MilestoneRecord {
  id: string;
  kind: string;
  type?: string;
  label?: string;
  outcome?: string;
  passed?: number;
  failed?: number;
  failingTests?: string[];
  scope?: unknown;
  suites?: unknown;
  scopeSelection?: unknown;
  wouldScope?: unknown;
  [key: string]: unknown;
}

interface MilestonesResponse {
  ok: boolean;
  milestones: MilestoneRecord[];
  totalCount: number;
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

async function postJson(base: BoardHandle, path: string, body: unknown): Promise<Response> {
  return send(base, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function getJson<T>(base: BoardHandle, path: string): Promise<T> {
  const res = await send(base, path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

/** A project with the milestone caller registered, as the gate-milestone tests set one up. */
async function createProject(base: BoardHandle, name: string): Promise<string> {
  const res = await postJson(base, "/api/v2/projects", { name });
  expect(res.ok).toBe(true);
  const key = ((await res.json()) as { project: { key: string } }).project.key;
  const reg = await postJson(base, "/api/v2/agents/register", {
    projectKey: key,
    agentId: CALLER,
    role: "ORCHESTRATOR",
  });
  expect(reg.status).toBe(200);
  return key;
}

/** A well-formed red verdict, today's fields only. */
function redVerdict(): Record<string, unknown> {
  return { outcome: "fail", passed: 8634, failed: 1, failingTests: ["python::test_setup_defect"] };
}

function gateMilestone(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectKey: key,
    agentId: CALLER,
    type: "pre-merge-gate",
    label: LABEL,
    ...redVerdict(),
    ...extra,
  };
}

/** Two well-formed entries: a passing suite and a failing one with its failing test. */
function wellFormedSuites(): Record<string, unknown>[] {
  return [
    { target: "bun", outcome: "pass", passed: 4111, failed: 0 },
    {
      target: "python",
      outcome: "fail",
      passed: 4522,
      failed: 1,
      failingTests: ["python::test_setup_defect"],
    },
  ];
}

/** A selection that ran scoped: two suites, each with the globs that selected it. */
function scopedSelection(): Record<string, unknown> {
  return {
    scope: "scoped",
    reason: null,
    base: "origin/develop",
    changedPaths: 3,
    suites: {
      "bun/unit": ["src/**"],
      "python/client": ["clients/**", "src/crucible.toml"],
    },
    full: [],
    unmapped: [],
  };
}

/** A selection that fell back to full because a change matched no suite. */
function unmappedFallbackSelection(): Record<string, unknown> {
  return {
    scope: "full",
    reason: "unmapped",
    base: "origin/develop",
    changedPaths: 2,
    suites: { "bun/unit": ["src/**"] },
    full: [],
    unmapped: ["notes/plan.txt"],
  };
}

/** A selection that fell back to full because a change matched a `full` glob. */
function fullGlobFallbackSelection(): Record<string, unknown> {
  return {
    scope: "full",
    reason: "full-glob",
    base: "9f2c1e7",
    changedPaths: 1,
    suites: {},
    full: ["package.json"],
    unmapped: [],
  };
}

/** The top-level `scope` a gate posting `field` states: a scoped ask, or a full gate. */
function gateScopeFor(field: SelectionField): "scoped" | "full" {
  return field === "scopeSelection" ? "scoped" : "full";
}

async function preMergeGateMilestones(base: BoardHandle, key: string): Promise<MilestonesResponse> {
  return getJson<MilestonesResponse>(base, `/api/v2/projects/${key}/milestones?type=pre-merge-gate`);
}

async function milestoneEventCount(base: BoardHandle, key: string): Promise<number> {
  const body = await getJson<{ events: { kind: string }[] }>(base, `/api/v2/events?project=${key}`);
  return body.events.filter((e) => e.kind === "milestone").length;
}

describe("a pre-merge-gate milestone keeps the gate's scope selection", () => {
  for (const field of SELECTION_FIELDS) {
    test(`a well-formed ${field} reads back unchanged through the milestone read, beside today's verdict, scope and suites`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-stored`);
      const selection = field === "scopeSelection" ? scopedSelection() : unmappedFallbackSelection();
      const suites = wellFormedSuites();

      const res = await postJson(
        base,
        "/api/v2/milestones",
        gateMilestone(key, { scope: gateScopeFor(field), suites, [field]: selection }),
      );
      expect(res.status).toBe(201);
      const posted = (await res.json()) as { ok: boolean; event: string };
      expect(posted.ok).toBe(true);

      const read = await preMergeGateMilestones(base, key);
      expect(read.totalCount).toBe(1);
      const record = read.milestones[0]!;
      expect(record.id).toBe(posted.event);
      expect(record[field]).toEqual(selection);
      expect(record.outcome).toBe("fail");
      expect(record.passed).toBe(8634);
      expect(record.failed).toBe(1);
      expect(record.failingTests).toEqual(["python::test_setup_defect"]);
      expect(record.scope).toBe(gateScopeFor(field));
      expect(record.suites).toEqual(suites);
    });

    test(`the event read of the posted milestone serves the same ${field}`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-event-read`);
      const selection = fullGlobFallbackSelection();

      const res = await postJson(
        base,
        "/api/v2/milestones",
        gateMilestone(key, { scope: "full", suites: wellFormedSuites(), [field]: selection }),
      );
      expect(res.status).toBe(201);
      const eventId = ((await res.json()) as { event: string }).event;

      const body = await getJson<{ ok: boolean; event: MilestoneRecord }>(base, `/api/v2/events/${eventId}`);
      expect(body.event.kind).toBe("milestone");
      expect(body.event.type).toBe("pre-merge-gate");
      expect(body.event.outcome).toBe("fail");
      expect(body.event[field]).toEqual(selection);
    });
  }

  test("a scoped selection's null reason and empty full and unmapped lists survive the read as stated, not dropped", async () => {
    const base = boot();
    const key = await createProject(base, "gate-scopeSelection-null-reason");

    const res = await postJson(
      base,
      "/api/v2/milestones",
      gateMilestone(key, { scope: "scoped", suites: wellFormedSuites(), scopeSelection: scopedSelection() }),
    );
    expect(res.status).toBe(201);

    const read = await preMergeGateMilestones(base, key);
    expect(read.totalCount).toBe(1);
    const record = read.milestones[0]!;
    expect("scopeSelection" in record).toBe(true);
    const selection = record.scopeSelection as Record<string, unknown>;
    expect(selection.reason).toBeNull();
    expect("reason" in selection).toBe(true);
    expect(selection.full).toEqual([]);
    expect(selection.unmapped).toEqual([]);
    expect(selection.changedPaths).toBe(3);
  });

  test("a full gate's wouldScope is stored without a scopeSelection the gate never posted", async () => {
    const base = boot();
    const key = await createProject(base, "gate-wouldScope-alone");
    const selection = scopedSelection();

    const res = await postJson(
      base,
      "/api/v2/milestones",
      gateMilestone(key, { scope: "full", suites: wellFormedSuites(), wouldScope: selection }),
    );
    expect(res.status).toBe(201);

    const read = await preMergeGateMilestones(base, key);
    expect(read.totalCount).toBe(1);
    const record = read.milestones[0]!;
    expect(record.wouldScope).toEqual(selection);
    expect("scopeSelection" in record).toBe(false);
  });

  test("a scoped gate's scopeSelection is stored without a wouldScope the gate never posted", async () => {
    const base = boot();
    const key = await createProject(base, "gate-scopeSelection-alone");
    const selection = scopedSelection();

    const res = await postJson(
      base,
      "/api/v2/milestones",
      gateMilestone(key, { scope: "scoped", suites: wellFormedSuites(), scopeSelection: selection }),
    );
    expect(res.status).toBe(201);

    const read = await preMergeGateMilestones(base, key);
    expect(read.totalCount).toBe(1);
    const record = read.milestones[0]!;
    expect(record.scopeSelection).toEqual(selection);
    expect("wouldScope" in record).toBe(false);
  });
});

describe("a pre-merge-gate milestone without a scope selection is kept as before", () => {
  test("scope and suites posted without scopeSelection or wouldScope read back as today, with neither selection key", async () => {
    const base = boot();
    const key = await createProject(base, "gate-selection-absent");
    const suites = wellFormedSuites();

    const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, { scope: "full", suites }));
    expect(res.status).toBe(201);

    const read = await preMergeGateMilestones(base, key);
    expect(read.totalCount).toBe(1);
    const record = read.milestones[0]!;
    expect(record.type).toBe("pre-merge-gate");
    expect(record.label).toBe(LABEL);
    expect(record.outcome).toBe("fail");
    expect(record.passed).toBe(8634);
    expect(record.failed).toBe(1);
    expect(record.failingTests).toEqual(["python::test_setup_defect"]);
    expect(record.scope).toBe("full");
    expect(record.suites).toEqual(suites);
    expect("scopeSelection" in record).toBe(false);
    expect("wouldScope" in record).toBe(false);
  });

  test("a bare gate verdict without scope, suites or a selection reads back as today, with none of those keys", async () => {
    const base = boot();
    const key = await createProject(base, "gate-selection-bare");

    const res = await postJson(base, "/api/v2/milestones", gateMilestone(key));
    expect(res.status).toBe(201);
    const eventId = ((await res.json()) as { event: string }).event;

    const body = await getJson<{ ok: boolean; event: MilestoneRecord }>(base, `/api/v2/events/${eventId}`);
    expect(body.event.outcome).toBe("fail");
    expect(body.event.passed).toBe(8634);
    expect(body.event.failed).toBe(1);
    expect("scope" in body.event).toBe(false);
    expect("suites" in body.event).toBe(false);
    expect("scopeSelection" in body.event).toBe(false);
    expect("wouldScope" in body.event).toBe(false);
  });
});

// Each ill-formed case changes ONE thing in an otherwise well-formed
// selection, posted beside a well-formed verdict, scope and suites, so the
// only defect in the body is the one the case names.
function selectionWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...scopedSelection(), ...overrides };
}

const ILL_FORMED_SELECTIONS: [string, unknown][] = [
  ["a selection that is a string, not an object", "scoped"],
  ["a selection that is a list, not an object", [scopedSelection()]],
  ["a null selection", null],
  ["a selection whose scope is neither scoped nor full (partial)", selectionWith({ scope: "partial" })],
  ["a selection whose scope is null", selectionWith({ scope: null })],
  ["a selection whose scope is a number", selectionWith({ scope: 1 })],
  ["a selection whose reason is none of full-glob, unmapped or null (empty)", selectionWith({ scope: "full", reason: "empty" })],
  ["a selection whose reason is an empty string", selectionWith({ scope: "full", reason: "" })],
  ["a selection whose reason is a number", selectionWith({ scope: "full", reason: 1 })],
  ["a selection whose changedPaths is a fraction", selectionWith({ changedPaths: 1.5 })],
  ["a selection whose changedPaths is negative", selectionWith({ changedPaths: -1 })],
  ["a selection whose changedPaths is given as a string", selectionWith({ changedPaths: "3" })],
  ["a selection whose suites is a list, not a map", selectionWith({ suites: ["bun/unit"] })],
  ["a selection whose suites is a string", selectionWith({ suites: "bun/unit" })],
  ["a selection whose suite maps to a string, not a list", selectionWith({ suites: { "bun/unit": "src/**" } })],
  ["a selection whose suite's globs hold a non-string", selectionWith({ suites: { "bun/unit": ["src/**", 7] } })],
  ["a selection whose full is a string, not a list", selectionWith({ scope: "full", reason: "full-glob", full: "package.json" })],
  ["a selection whose full holds a non-string", selectionWith({ scope: "full", reason: "full-glob", full: [1] })],
  ["a selection whose unmapped is a string, not a list", selectionWith({ scope: "full", reason: "unmapped", unmapped: "notes/plan.txt" })],
  ["a selection whose unmapped holds a non-string", selectionWith({ scope: "full", reason: "unmapped", unmapped: [null] })],
  ["a selection whose base is an empty string", selectionWith({ base: "" })],
  ["a selection whose base is a number", selectionWith({ base: 7 })],
];

async function expectRefusedNamingAndNothingRecorded(
  base: BoardHandle,
  key: string,
  field: SelectionField,
  body: Record<string, unknown>,
) {
  const res = await postJson(base, "/api/v2/milestones", body);
  expect(res.status).toBe(400);
  const err = (await res.json()) as { ok: boolean; error?: unknown };
  expect(err.ok).toBe(false);
  expect(typeof err.error).toBe("string");
  expect(err.error as string).toContain(field);

  const read = await preMergeGateMilestones(base, key);
  expect(read.totalCount).toBe(0);
  expect(read.milestones).toEqual([]);
  expect(await milestoneEventCount(base, key)).toBe(0);
}

for (const field of SELECTION_FIELDS) {
  describe(`a pre-merge-gate milestone with an ill-formed ${field} is refused with 400 naming it, and nothing recorded`, () => {
    for (const [name, selection] of ILL_FORMED_SELECTIONS) {
      test(`${name} is refused and no milestone is recorded`, async () => {
        const base = boot();
        const key = await createProject(base, `gate-${field}-ill-formed`);
        await expectRefusedNamingAndNothingRecorded(
          base,
          key,
          field,
          gateMilestone(key, { scope: gateScopeFor(field), suites: wellFormedSuites(), [field]: selection }),
        );
      });
    }
  });
}

describe("health states that the board records a gate's scope selection", () => {
  for (const route of ["/api/health", "/api/v2/health"]) {
    test(`GET ${route} names scopeSelection and wouldScope in milestones.gate, beside scope and suites`, async () => {
      const base = boot();
      const body = await getJson<{ ok: boolean; milestones: { gate: unknown } }>(base, route);
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.milestones.gate)).toBe(true);
      expect(body.milestones.gate).toEqual(
        expect.arrayContaining(["scope", "suites", "scopeSelection", "wouldScope"]),
      );
    });
  }
});
