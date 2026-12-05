// A `pre-merge-gate` milestone's scope selection keeps two more facts a
// client states about how its gate scoped:
//
// - the reason `no-narrowable-suite`: a stack's dependency graph scoped the
//   gate with no scope table, but the project declares no suite of that stack
//   to narrow, so the gate ran in full;
// - `upstream`: beside `units`, in the same shape (each narrowed suite mapped
//   to the modules its build also ran because the reached modules depend on
//   them, each module to the changed paths that led to it).
//
// The board stores both on `scopeSelection` and `wouldScope` and serves them
// back on the milestone reads; refuses a malformed `upstream` as it refuses a
// malformed `units` (400 naming the field, nothing recorded); still refuses a
// reason it does not know; and its refusal teaches both facts.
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

interface Refusal {
  ok: boolean;
  error?: unknown;
  help?: unknown;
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

function gateMilestone(
  key: string,
  field: SelectionField,
  scope: "scoped" | "full",
  selection: unknown,
): Record<string, unknown> {
  return {
    projectKey: key,
    agentId: CALLER,
    type: "pre-merge-gate",
    label: LABEL,
    outcome: "pass",
    passed: 212,
    failed: 0,
    scope,
    suites: [{ target: "maven", outcome: "pass", passed: 212, failed: 0 }],
    [field]: selection,
  };
}

/** A full selection: the graph placed the change, but no declared suite of its stack could be narrowed. */
function noNarrowableSuiteSelection(): Record<string, unknown> {
  return {
    scope: "full",
    reason: "no-narrowable-suite",
    base: "develop",
    changedPaths: 2,
    suites: {},
    full: [],
    unmapped: ["docs/notes.md"],
  };
}

/** A scoped Maven selection: the change reached `b` and `d`, and `-am` also built `a` and `x` upstream of them. */
function selectionWithUpstream(): Record<string, unknown> {
  return {
    scope: "scoped",
    reason: null,
    base: "develop",
    changedPaths: 2,
    suites: { maven: [] },
    full: [],
    unmapped: [],
    units: { maven: { b: ["b/src/main/java/B.java"], d: ["d/src/main/java/D.java"] } },
    upstream: {
      maven: {
        a: ["b/src/main/java/B.java", "d/src/main/java/D.java"],
        x: ["d/src/main/java/D.java"],
      },
    },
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

/** Posts `selection` on `field`, expects a 400 naming the field, and that nothing was recorded. */
async function expectRefused(field: SelectionField, scope: "scoped" | "full", selection: unknown): Promise<Refusal> {
  const base = boot();
  const key = await createProject(base, `gate-${field}-refused`);

  const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, scope, selection));
  expect(res.status).toBe(400);
  const err = (await res.json()) as Refusal;
  expect(err.ok).toBe(false);
  expect(typeof err.error).toBe("string");
  expect(err.error as string).toContain(field);

  const read = await preMergeGateMilestones(base, key);
  expect(read.totalCount).toBe(0);
  expect(await milestoneEventCount(base, key)).toBe(0);
  return err;
}

for (const field of SELECTION_FIELDS) {
  describe(`a gate milestone's ${field} keeps the no-narrowable-suite reason`, () => {
    test(`a full selection with reason no-narrowable-suite is recorded and reads back with it`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-no-narrowable`);
      const selection = noNarrowableSuiteSelection();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, "full", selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect(stored.reason).toBe("no-narrowable-suite");
    });

    for (const reason of ["no-narrowable", "no-narrowable-suites", "graph", "NO-NARROWABLE-SUITE"]) {
      test(`a reason it does not know (${reason}) is still refused, and nothing recorded`, async () => {
        await expectRefused(field, "full", { ...noNarrowableSuiteSelection(), reason });
      });
    }
  });

  describe(`a gate milestone's ${field} keeps the upstream modules its build also ran`, () => {
    test(`upstream reads back through the milestone read as posted, beside units`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-upstream`);
      const selection = selectionWithUpstream();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, "scoped", selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect(stored.upstream).toEqual(selection.upstream);
      expect(stored.units).toEqual(selection.units);
    });

    test(`the event read of the posted milestone serves the same upstream`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-upstream-event`);
      const selection = selectionWithUpstream();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, "scoped", selection));
      expect(res.status).toBe(201);
      const eventId = ((await res.json()) as { event: string }).event;

      const body = await getJson<{ event: MilestoneRecord }>(base, `/api/v2/events/${eventId}`);
      expect(body.event[field]).toEqual(selection);
    });

    test(`a suite with nothing upstream reads back with its empty map`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-upstream-empty`);
      const selection = { ...selectionWithUpstream(), upstream: { maven: {} } };

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, "scoped", selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
    });

    test(`a selection without upstream reads back with no upstream key`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-no-upstream`);
      const { upstream: _upstream, ...selection } = selectionWithUpstream();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, "scoped", selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect("upstream" in stored).toBe(false);
    });
  });
}

function withUpstream(upstream: unknown): Record<string, unknown> {
  return { ...selectionWithUpstream(), upstream };
}

const MALFORMED_UPSTREAM: [string, Record<string, unknown>][] = [
  ["upstream that is a list, not a map", withUpstream(["a"])],
  ["upstream that is null", withUpstream(null)],
  ["upstream that is a string", withUpstream("a")],
  ["upstream whose suite maps to a list, not a map of modules", withUpstream({ maven: ["a"] })],
  ["upstream whose suite maps to a string", withUpstream({ maven: "a" })],
  ["upstream whose suite maps to null", withUpstream({ maven: null })],
  ["upstream whose module maps to a string, not a list of paths", withUpstream({ maven: { a: "b/src/main/java/B.java" } })],
  ["upstream whose module's paths hold a non-string", withUpstream({ maven: { a: ["b/src/main/java/B.java", 3] } })],
];

for (const field of SELECTION_FIELDS) {
  describe(`a gate milestone whose ${field} carries a malformed upstream is refused, and nothing recorded`, () => {
    for (const [name, selection] of MALFORMED_UPSTREAM) {
      test(`${name} is refused with 400 naming ${field}.upstream`, async () => {
        const err = await expectRefused(field, "scoped", selection);
        expect(err.error as string).toContain(`${field}.upstream`);
      });
    }

    test(`the refusal's help teaches upstream and the no-narrowable-suite reason`, async () => {
      const err = await expectRefused(field, "scoped", withUpstream(null));
      expect(Array.isArray(err.help)).toBe(true);
      const help = (err.help as string[]).join("\n");
      expect(help).toContain("upstream");
      expect(help).toContain("no-narrowable-suite");
    });
  });
}
