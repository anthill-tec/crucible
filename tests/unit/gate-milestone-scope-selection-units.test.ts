// A `pre-merge-gate` milestone's scope selection keeps the units a stack's
// dependency graph derived and the suites that ran whole: a selection
// (`scopeSelection` or `wouldScope`) may carry `units`, mapping each narrowed
// suite to its units and each unit to the changed paths that led to it, and
// `ranWhole`, mapping each suite that ran whole though the change narrowed it
// to why. The board stores both beside the rest of the selection and serves
// them back on the milestone reads; refuses a malformed one as it refuses any
// other malformed selection field (400 naming the field, nothing recorded);
// and keeps a selection that carries neither exactly as before.
//
// Driven through the real production HTTP surface (`bootInProcess`, in-memory
// store) with a registered caller, as the other gate-milestone tests are.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const CALLER = "orchestrator-1";
const LABEL = "CR-XYZ-001";

type SelectionField = "scopeSelection" | "wouldScope";
const SELECTION_FIELDS: SelectionField[] = ["scopeSelection", "wouldScope"];

interface MilestoneRecord {
  id: string;
  kind: string;
  type?: string;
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

function gateScopeFor(field: SelectionField): "scoped" | "full" {
  return field === "scopeSelection" ? "scoped" : "full";
}

function gateMilestone(key: string, field: SelectionField, selection: unknown): Record<string, unknown> {
  return {
    projectKey: key,
    agentId: CALLER,
    type: "pre-merge-gate",
    label: LABEL,
    outcome: "pass",
    passed: 412,
    failed: 0,
    scope: gateScopeFor(field),
    suites: [
      { target: "rust", outcome: "pass", passed: 300, failed: 0 },
      { target: "go", outcome: "pass", passed: 112, failed: 0 },
    ],
    [field]: selection,
  };
}

/** A selection with no table: the graph scoped it, so each suite was selected with no glob. */
function selectionWithoutUnits(): Record<string, unknown> {
  return {
    scope: "scoped",
    reason: null,
    base: "develop",
    changedPaths: 3,
    suites: { rust: [], go: [] },
    full: [],
    unmapped: [],
  };
}

/** The same selection, naming the units the change reached and the suite that ran whole. */
function selectionWithUnits(): Record<string, unknown> {
  return {
    ...selectionWithoutUnits(),
    units: {
      rust: {
        nxa: ["crates/nxa/src/lib.rs"],
        nxb: ["crates/nxa/src/lib.rs"],
        nxc: ["crates/nxc/src/main.rs", "crates/nxc/tests/it.rs"],
      },
      go: { "example.com/graph/a": ["a/a.go"] },
    },
    ranWhole: { go: "the packages the change reaches hold no test" },
  };
}

async function preMergeGateMilestones(base: BoardHandle, key: string): Promise<MilestonesResponse> {
  return getJson<MilestonesResponse>(base, `/api/v2/projects/${key}/milestones?type=pre-merge-gate`);
}

/** The one pre-merge-gate milestone's `field`, failing the test when there is not exactly one. */
async function storedSelection(
  base: BoardHandle,
  key: string,
  field: SelectionField,
): Promise<Record<string, unknown>> {
  const read = await preMergeGateMilestones(base, key);
  expect(read.totalCount).toBe(1);
  const record = read.milestones[0];
  if (record === undefined) throw new Error("no pre-merge-gate milestone was read back");
  return record[field] as Record<string, unknown>;
}

async function milestoneEventCount(base: BoardHandle, key: string): Promise<number> {
  const body = await getJson<{ events: { kind: string }[] }>(base, `/api/v2/events?project=${key}`);
  return body.events.filter((e) => e.kind === "milestone").length;
}

for (const field of SELECTION_FIELDS) {
  describe(`a gate milestone's ${field} keeps its units and run-whole reasons`, () => {
    test(`units and ranWhole read back through the milestone read as posted`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-units`);
      const selection = selectionWithUnits();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect(stored.units).toEqual(selection.units);
      expect(stored.ranWhole).toEqual(selection.ranWhole);
    });

    test(`the event read of the posted milestone serves the same units and ranWhole`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-units-event`);
      const selection = selectionWithUnits();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
      expect(res.status).toBe(201);
      const eventId = ((await res.json()) as { event: string }).event;

      const body = await getJson<{ event: MilestoneRecord }>(base, `/api/v2/events/${eventId}`);
      expect(body.event[field]).toEqual(selection);
    });

    test(`units without ranWhole read back with units alone`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-units-only`);
      const { ranWhole: _ranWhole, ...selection } = selectionWithUnits();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect("ranWhole" in stored).toBe(false);
    });

    test(`a selection without units or ranWhole reads back as before, with neither key`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-no-units`);
      const selection = selectionWithoutUnits();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect("units" in stored).toBe(false);
      expect("ranWhole" in stored).toBe(false);
    });
  });
}

function withUnitsReplaced(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...selectionWithUnits(), ...overrides };
}

const MALFORMED: [string, Record<string, unknown>][] = [
  ["units that is a list, not a map", withUnitsReplaced({ units: ["nxa"] })],
  ["units that is null", withUnitsReplaced({ units: null })],
  ["units whose suite maps to a list, not a map of units", withUnitsReplaced({ units: { rust: ["nxa"] } })],
  ["units whose suite maps to a string", withUnitsReplaced({ units: { rust: "nxa" } })],
  ["units whose unit maps to a string, not a list of paths", withUnitsReplaced({ units: { rust: { nxa: "crates/nxa/src/lib.rs" } } })],
  ["units whose unit's paths hold a non-string", withUnitsReplaced({ units: { rust: { nxa: ["crates/nxa/src/lib.rs", 3] } } })],
  ["ranWhole that is a list, not a map", withUnitsReplaced({ ranWhole: ["go"] })],
  ["ranWhole that is null", withUnitsReplaced({ ranWhole: null })],
  ["ranWhole whose reason is not a string", withUnitsReplaced({ ranWhole: { go: 1 } })],
  ["ranWhole whose reason is an empty string", withUnitsReplaced({ ranWhole: { go: "" } })],
];

for (const field of SELECTION_FIELDS) {
  describe(`a gate milestone whose ${field} carries malformed units or ranWhole is refused, and nothing recorded`, () => {
    for (const [name, selection] of MALFORMED) {
      test(`${name} is refused with 400 naming ${field}`, async () => {
        const base = boot();
        const key = await createProject(base, `gate-${field}-units-malformed`);

        const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
        expect(res.status).toBe(400);
        const err = (await res.json()) as { ok: boolean; error?: unknown };
        expect(err.ok).toBe(false);
        expect(typeof err.error).toBe("string");
        expect(err.error as string).toContain(field);

        const read = await preMergeGateMilestones(base, key);
        expect(read.totalCount).toBe(0);
        expect(await milestoneEventCount(base, key)).toBe(0);
      });
    }
  });
}
