// A `pre-merge-gate` milestone's scope selection keeps the reason
// `all-ignored`: every path the change touched matched an `ignore` glob, so
// nothing selected a suite and the gate ran in full.
//
// The board stores it on `scopeSelection` and `wouldScope` and serves it back
// on the milestone reads, as it does the other reasons; still refuses a reason
// it does not know (400 naming the field, nothing recorded); and its refusal
// teaches the reason.
//
// Driven through the real production HTTP surface (`bootInProcess`, in-memory
// store) with a registered caller, as the other gate-milestone tests are.
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

const CALLER = "orchestrator-1";
const LABEL = "docs-only-change";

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

function gateMilestone(key: string, field: SelectionField, selection: unknown): Record<string, unknown> {
  return {
    projectKey: key,
    agentId: CALLER,
    type: "pre-merge-gate",
    label: LABEL,
    outcome: "pass",
    passed: 40,
    failed: 0,
    scope: "full",
    suites: [{ target: "test:unit", outcome: "pass", passed: 40, failed: 0 }],
    [field]: selection,
  };
}

/** A full selection over a change whose every path an `ignore` glob matched: no suite selected, nothing unmapped. */
function allIgnoredSelection(): Record<string, unknown> {
  return {
    scope: "full",
    reason: "all-ignored",
    base: "develop",
    changedPaths: 2,
    suites: {},
    full: [],
    unmapped: [],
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
async function expectRefused(field: SelectionField, selection: unknown): Promise<Refusal> {
  const base = boot();
  const key = await createProject(base, `gate-${field}-refused`);

  const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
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
  describe(`a gate milestone's ${field} keeps the all-ignored reason`, () => {
    test(`a full selection with reason all-ignored is recorded and reads back with it`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-all-ignored`);
      const selection = allIgnoredSelection();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
      expect(res.status).toBe(201);

      const stored = await storedSelection(base, key, field);
      expect(stored).toEqual(selection);
      expect(stored.reason).toBe("all-ignored");
    });

    test(`the event read of the posted milestone serves the all-ignored reason`, async () => {
      const base = boot();
      const key = await createProject(base, `gate-${field}-all-ignored-event`);
      const selection = allIgnoredSelection();

      const res = await postJson(base, "/api/v2/milestones", gateMilestone(key, field, selection));
      expect(res.status).toBe(201);
      const eventId = ((await res.json()) as { event: string }).event;

      const body = await getJson<{ event: MilestoneRecord }>(base, `/api/v2/events/${eventId}`);
      expect(body.event[field]).toEqual(selection);
    });

    for (const reason of ["ignored", "all_ignored", "all-ignore", "ALL-IGNORED"]) {
      test(`a reason it does not know (${reason}) is still refused, and nothing recorded`, async () => {
        await expectRefused(field, { ...allIgnoredSelection(), reason });
      });
    }

    test(`the refusal of an unknown reason teaches the all-ignored reason`, async () => {
      const err = await expectRefused(field, { ...allIgnoredSelection(), reason: "everything-skipped" });
      expect(Array.isArray(err.help)).toBe(true);
      const help = (err.help as string[]).join("\n");
      expect(help).toContain("all-ignored");
    });
  });
}
