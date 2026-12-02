// CR-CRU-024 §S7 — Ingest cycle-reference validity (user ruling 2026-07-17).
//
// Spec (verbatim, docs/changes/CR-CRU-024-patch-cycle-activation-guards.md):
//
//   "It should infact be a validty check on the client side API request ...
//   Crucible should be the source of truth not a client agent request!" — a
//   run ingest carrying `context.cycleId` is VALIDATED against stored plan
//   state, never stored on trust:
//   1. A `cycleId` that matches no cycle in ANY of the project's plans ->
//      400 + AXI help[] naming the project's open plan and its cycle ids
//      (the ingest is refused -- an unlinkable reference must never enter
//      the timeline).
//   2. A `cycleId` referencing a TERMINAL (done/skipped/failed) cycle is
//      ACCEPTED (late ingests are legal) but the response help[] notes the
//      cycle is closed (the agent likely exported a stale
//      WORKFLOW_CYCLE_ID).
//   3. `context.cycle` (the label string) remains free-form display
//      metadata -- no validation.
//
// AC (verbatim):
//   - ingest with context.cycleId = 9999 (no such cycle) -> 400 whose error
//     names the unknown reference and help[] lists the open plan's cycle
//     ids; no event stored (GET events count unchanged).
//   - ingest with a terminal cycle's id -> 200, event stored and linked,
//     help[] mentions the closed cycle; ingest with the ACTIVE cycle's id ->
//     200 with no such note (happy path byte-unchanged apart from additive
//     help).
//   - (guard) a run ingest with NO context.cycleId at all -> unchanged 200,
//     no new validation error -- don't regress plain ingests.
//
// RED phase: NONE of this exists in production yet. src/v2.ts's
// handleRunsParsed (and handleRuns) pass `context` straight to
// store.recordTestEvent() via runMeta() with no cycleId lookup at all --
// types.ts even documents the CURRENT (pre-S7) contract at RunContext.cycleId
// as "Stored verbatim; unknown ids tolerated." Every assertion below that
// expects a 400 refusal or a closed-cycle note will fail against today's
// trust-it-verbatim behavior (an unknown or stale cycleId currently ingests
// 200 with no complaint).
//
// Harness: reuses the EXACT bootInProcess/postJson/getJson/createProject/
// plansPath/filePlanAB/activate conventions from tests/unit/plan-abort.test.ts,
// and the parsedRunBody shape from tests/unit/axi-negotiation.test.ts.

import { describe, test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { hints, cycleHints, authHints } from "../../src/hints.ts";
import type { RunSummary, SuiteNode } from "../../src/types.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";

interface PlanCyclePayload {
  id: number;
  label: string;
  kind: string;
  status: string;
}

interface PlanFileResponse {
  planId: number | string;
  cr: string;
  status: string;
  cycles: PlanCyclePayload[];
  [key: string]: unknown;
}

interface RunsPostResponse {
  ok: boolean;
  changed?: boolean;
  event?: string;
  verdict?: string;
  help?: string[];
  error?: string;
  [key: string]: unknown;
}

interface EventsListResponse {
  ok: true;
  events: Array<{ id: string; context?: { cycleId?: number; cycle?: string }; [key: string]: unknown }>;
}

let servers: BoardHandle[] = [];

function boot(): BoardHandle {
  const handle = bootInProcess();
  servers.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of servers) {
    handle.stop();
  }
  servers = [];
});

// CR-CRU-056 §S2b fixture-repair (C3): mutating v2 workflow verbs
// (plan-file, cycle transitions) and run ingest now refuse an unregistered
// caller (409) — merge a live-registered agentId into any JSON body lacking
// one.
function withFixtureAgent(body: unknown): unknown {
  if (body !== null && typeof body === "object" && !Array.isArray(body) && !("agentId" in (body as Record<string, unknown>))) {
    return { ...(body as Record<string, unknown>), agentId: "fixture-orch" };
  }
  return body;
}

async function postJson(handle: BoardHandle, urlPath: string, body: unknown): Promise<Response> {
  return send(handle, `${urlPath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(withFixtureAgent(body)),
  });
}

async function patchJson(handle: BoardHandle, urlPath: string, body: unknown): Promise<Response> {
  return send(handle, `${urlPath}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(withFixtureAgent(body)),
  });
}

async function getJson(handle: BoardHandle, urlPath: string): Promise<Response> {
  return send(handle, `${urlPath}`);
}

async function registerOrchestrator(handle: BoardHandle, key: string, agentId: string): Promise<void> {
  const res = await postJson(handle, "/api/v2/agents/register", { projectKey: key, agentId, role: "ORCHESTRATOR" });
  expect(res.status).toBe(200);
}

async function createProject(handle: BoardHandle): Promise<string> {
  const res = await postJson(handle, "/api/v2/projects", { name: `ingest-cycle-${crypto.randomUUID()}` });
  const body = (await res.json()) as { ok: true; project: { key: string } };
  await registerOrchestrator(handle, body.project.key, "fixture-orch");
  // parsedRunBody defaults to this agentId for ingest calls in this file.
  await registerOrchestrator(handle, body.project.key, "ingest-cycle-agent");
  return body.project.key;
}

function plansPath(key: string, suffix = ""): string {
  return `/api/v2/projects/${key}/plans${suffix}`;
}

async function filePlanAB(
  handle: BoardHandle,
  key: string,
  cr: string,
): Promise<{ planId: number | string; a: number; b: number }> {
  const res = await postJson(handle, plansPath(key), {
    cr,
    cycles: [{ label: "A" }, { label: "B" }],
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as PlanFileResponse;
  return { planId: body.planId, a: body.cycles[0]!.id, b: body.cycles[1]!.id };
}

async function transition(
  handle: BoardHandle,
  key: string,
  planId: number | string,
  cycleId: number,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const res = await patchJson(handle, plansPath(key, `/${planId}/cycles/${cycleId}`), { status, ...extra });
  expect(res.status).toBe(200);
}

/** Builds a passing-summary parsed-run body (never triggers the unrelated afterRed help). */
function parsedRunBody(overrides: {
  projectKey: string;
  agentId?: string;
  context?: Record<string, unknown>;
  summary?: Partial<RunSummary>;
}) {
  return {
    projectKey: overrides.projectKey,
    agentId: overrides.agentId ?? "ingest-cycle-agent",
    summary: {
      total: 3,
      passed: 3,
      failed: 0,
      pending: 0,
      duration_ms: 42,
      ...overrides.summary,
    },
    tree: [
      {
        name: "suite",
        status: "pass",
        children: [{ name: "t1", status: "pass", duration_ms: 10 }],
      },
    ] as SuiteNode[],
    ...(overrides.context !== undefined ? { context: overrides.context } : {}),
  };
}

async function postParsedRun(
  handle: BoardHandle,
  projectKey: string,
  context?: Record<string, unknown>,
): Promise<Response> {
  return postJson(handle, "/api/v2/runs/parsed", parsedRunBody({ projectKey, context }));
}

async function eventsForProject(handle: BoardHandle, key: string): Promise<EventsListResponse["events"]> {
  const res = await getJson(handle, `/api/v2/events?project=${key}`);
  const body = (await res.json()) as EventsListResponse;
  // CR-CRU-056 §S2b fixture-repair: createProject() now registers two
  // fixture agents, each journaling its own "lifecycle" event (CR-CRU-011
  // §S1) — not one of this file's ingest-under-test events. Filter those
  // out; every assertion here is about the RUN ingest, not registration.
  return body.events.filter((e) => (e as { kind?: string }).kind !== "lifecycle");
}

/**
 * §S7's stale-cycle note, ID-AGNOSTICALLY, read from the declaration that
 * ships it (`cycleHints.staleCycle`) rather than retyped: the lines two
 * different cycle ids produce identically are the ones that carry no id, so
 * they identify the note whatever cycle it was raised for.
 *
 * Needed because CR-CRU-140 §S1 made `help` UNCONDITIONAL on every reply that
 * hands back an `event: <id>` — "S7 added no note" can no longer be spelled
 * "the reply carries no help at all", and pinning the whole array instead
 * would break on the next unconditional hint anyone adds.
 */
function s7NoteLines(): string[] {
  const first = cycleHints.staleCycle(11111);
  const second = cycleHints.staleCycle(22222);
  const idAgnostic = first.filter((line, i) => line === second[i]);
  expect(idAgnostic.length).toBeGreaterThan(0);
  return idAgnostic;
}

/** No line of §S7's stale-cycle note appears in this reply's help[]. */
function expectNoStaleCycleNote(help: string[] | undefined, cycleId?: number): void {
  const lines = [...s7NoteLines(), ...(cycleId === undefined ? [] : cycleHints.staleCycle(cycleId))];
  for (const line of lines) {
    expect(help ?? []).not.toContain(line);
  }
}

describe("§S7.1 — run ingest with an unknown context.cycleId is REFUSED (400), never stored on trust", () => {
  test("context.cycleId=9999 (no such cycle in any plan) -> 400, error names the unknown reference, help[] lists the open plan's cycle ids; no event stored", async () => {
    const handle = boot();
    const key = await createProject(handle);
    const { a, b } = await filePlanAB(handle, key, "CR-INGEST-CYCLE-UNKNOWN");

    const before = await eventsForProject(handle, key);
    expect(before.length).toBe(0);

    const res = await postParsedRun(handle, key, { cycleId: 9999 });

    expect(res.status).toBe(400);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(false);
    // "error names the unknown reference" — the refused cycleId itself.
    expect(body.error).toContain("9999");
    // "help[] lists the open plan's cycle ids" — both A and B.
    expect(Array.isArray(body.help)).toBe(true);
    const help = body.help as string[];
    expect(help.length).toBeGreaterThan(0);
    expect(help.some((h) => h.includes(String(a)))).toBe(true);
    expect(help.some((h) => h.includes(String(b)))).toBe(true);

    // "no event stored (GET events count unchanged)".
    const after = await eventsForProject(handle, key);
    expect(after.length).toBe(0);
  });

  test("context.cycleId that exists in a SIBLING project but not THIS one -> 400 (validation is per-project, not global)", async () => {
    // One server, two projects in the SAME store. Cycle ids are allocated
    // PER PROJECT (store.nextCycleId scopes MAX(cycle_id) by project_key), so
    // A and B both start at 1 and their id spaces overlap — two isolated
    // servers could therefore never prove scoping (any id absent in B is just
    // the unknown-id case). To actually prove the ingest lookup is scoped to
    // THIS project, give project A a cycle id that B never mints (A files a
    // SECOND plan -> ids 3,4), then ingest that A-only id into B: B owns only
    // [1,2], so the reference is unlinkable HERE even though it is a live
    // cycle in project A. This fails unless findCycle filters by project_key.
    const handle = boot();
    const keyA = await createProject(handle);
    const firstA = await filePlanAB(handle, keyA, "CR-INGEST-CYCLE-SIBLING-A1"); // A: cycles 1,2
    // One lane holds one open cr: the first plan is aborted before the second
    // is filed. Its cycle ids stay allocated, so A2 still mints 3,4.
    const abortedA1 = await postJson(handle, plansPath(keyA, `/${firstA.planId}/abort`), {
      userApproved: true,
      reason: "spaces project A's cycle ids past project B's",
      cause: "gap-analysis",
      specRef: "a design note",
    });
    expect(abortedA1.status).toBe(200);
    const { a: aOnly } = await filePlanAB(handle, keyA, "CR-INGEST-CYCLE-SIBLING-A2"); // A: cycles 3,4 -> aOnly=3

    const keyB = await createProject(handle);
    await filePlanAB(handle, keyB, "CR-INGEST-CYCLE-SIBLING-B"); // B: cycles 1,2 (never 3)

    const res = await postParsedRun(handle, keyB, { cycleId: aOnly });
    expect(res.status).toBe(400);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(false);
    expect(Array.isArray(body.help)).toBe(true);
    expect((body.help as string[]).length).toBeGreaterThan(0);

    const events = await eventsForProject(handle, keyB);
    expect(events.length).toBe(0);
  });
});

describe("§S7.2 — run ingest with a TERMINAL cycle's id is accepted (late ingests are legal) but flagged", () => {
  test("cycleId of a DONE cycle -> 200, event stored and linked, help[] mentions the closed cycle", async () => {
    const handle = boot();
    const key = await createProject(handle);
    const { planId, a } = await filePlanAB(handle, key, "CR-INGEST-CYCLE-TERMINAL");
    await transition(handle, key, planId, a, "active");
    await transition(handle, key, planId, a, "done");

    const res = await postParsedRun(handle, key, { cycleId: a });

    expect(res.status).toBe(200);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(true);
    expect(body.changed).toBe(true);
    expect(typeof body.event).toBe("string");

    // "help[] notes the cycle is closed" — must reference the DONE cycle's id.
    expect(Array.isArray(body.help)).toBe(true);
    const help = (body.help as string[]).map((h) => h.toLowerCase());
    expect(help.length).toBeGreaterThan(0);
    expect(help.some((h) => h.includes(String(a)))).toBe(true);

    // "event stored and linked" — the event round-trips with context.cycleId.
    const events = await eventsForProject(handle, key);
    expect(events.length).toBe(1);
    expect(events[0]!.context?.cycleId).toBe(a);
  });

  test("cycleId of a SKIPPED cycle -> 200, event stored and linked, help[] mentions the closed cycle", async () => {
    const handle = boot();
    const key = await createProject(handle);
    const { planId, a } = await filePlanAB(handle, key, "CR-INGEST-CYCLE-SKIPPED");
    // pending -> skipped is the one sanctioned shortcut transition.
    await transition(handle, key, planId, a, "skipped", {
      reason: "the spec no longer needs this cycle",
      cause: "spec-design",
      specRef: "CR-CRU-165 \u00a7S2",
    });

    const res = await postParsedRun(handle, key, { cycleId: a });

    expect(res.status).toBe(200);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.help)).toBe(true);
    expect((body.help as string[]).some((h) => h.includes(String(a)))).toBe(true);

    const events = await eventsForProject(handle, key);
    expect(events.length).toBe(1);
    expect(events[0]!.context?.cycleId).toBe(a);
  });

  test("cycleId of a FAILED cycle -> 200, event stored and linked, help[] mentions the closed cycle", async () => {
    const handle = boot();
    const key = await createProject(handle);
    const { planId, a } = await filePlanAB(handle, key, "CR-INGEST-CYCLE-FAILED");
    await transition(handle, key, planId, a, "active");
    await transition(handle, key, planId, a, "failed");

    const res = await postParsedRun(handle, key, { cycleId: a });

    expect(res.status).toBe(200);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.help)).toBe(true);
    expect((body.help as string[]).some((h) => h.includes(String(a)))).toBe(true);

    const events = await eventsForProject(handle, key);
    expect(events.length).toBe(1);
    expect(events[0]!.context?.cycleId).toBe(a);
  });
});

describe("§S7 — happy path with the ACTIVE cycle's id stays byte-unchanged apart from additive help", () => {
  test("cycleId of the ACTIVE cycle -> 200, event stored and linked, NO closed-cycle note (help absent, same as pre-S7 behavior for a passing run)", async () => {
    const handle = boot();
    const key = await createProject(handle);
    const { planId, a, b } = await filePlanAB(handle, key, "CR-INGEST-CYCLE-ACTIVE");
    await transition(handle, key, planId, a, "active");
    await transition(handle, key, planId, a, "done");
    await transition(handle, key, planId, b, "active");

    const res = await postParsedRun(handle, key, { cycleId: b });

    expect(res.status).toBe(200);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(true);
    expect(body.changed).toBe(true);
    expect(typeof body.event).toBe("string");
    // The S7 closed-cycle note must NOT appear for the currently-active
    // cycle — neither its id-bearing line for cycle `b`, nor its id-free one.
    expectNoStaleCycleNote(body.help, b);

    const events = await eventsForProject(handle, key);
    expect(events.length).toBe(1);
    expect(events[0]!.context?.cycleId).toBe(b);
  });
});

describe("§S7.3 — context.cycle (the free-form label) is NEVER validated; cycleId absence is a no-op guard", () => {
  test("guard: a run ingest with NO context.cycleId at all -> unchanged 200, no new validation error, no help added by S7", async () => {
    const handle = boot();
    const key = await createProject(handle);
    // No plan filed at all for this project — proves the absence of ANY
    // cycle data never trips the new validation for a context-less ingest.
    const res = await postParsedRun(handle, key, undefined);

    expect(res.status).toBe(200);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(true);
    expect(body.changed).toBe(true);
    expectNoStaleCycleNote(body.help);

    const events = await eventsForProject(handle, key);
    expect(events.length).toBe(1);
  });

  test("guard: context.cycle (free-form label string) with no cycleId, referencing a project that HAS a plan -> unchanged 200, label stored verbatim, no S7 validation error", async () => {
    const handle = boot();
    const key = await createProject(handle);
    await filePlanAB(handle, key, "CR-INGEST-CYCLE-LABEL-ONLY");

    // "totally-made-up-label" resolves to no real cycle id anywhere — if this
    // were validated like cycleId, it would 400. It must not.
    const res = await postParsedRun(handle, key, { cycle: "totally-made-up-label" });

    expect(res.status).toBe(200);
    const body = (await res.json()) as RunsPostResponse;
    expect(body.ok).toBe(true);
    expectNoStaleCycleNote(body.help);

    const events = await eventsForProject(handle, key);
    expect(events.length).toBe(1);
    expect(events[0]!.context?.cycle).toBe("totally-made-up-label");
  });
});

// ── CR-CRU-056 C5 — no shipped help[] string may name a DEAD mechanism ─────
//
// CR-CRU-036 deleted the `WORKFLOW_CYCLE_ID` env var in July 2026 and
// CR-CRU-056 deleted its last client-side resolver; attachment now comes
// from the REGISTRATION BINDING the server stamps (`register --cycle <id>`).
// The §S7 hints above still told agents to "export a WORKFLOW_CYCLE_ID" —
// AXI help[] must name a CONCRETE, CURRENTLY-VALID next action, so this
// sweep pins the purge and stops the drift returning silently.
//
// Every exported hint is invoked with a representative argument vector; the
// arg table is asserted COMPLETE against the modules' keys, so a newly added
// hint fails this suite until it is swept too.
describe("CR-CRU-056 — shipped help[] strings name no dead mechanism", () => {
  const cycleHintArgs: Record<keyof typeof cycleHints, unknown[][]> = {
    outOfOrder: [[7]],
    alreadyActive: [[7]],
    insertBeforeActive: [[7]],
    unknownCycle: [["CR-CRU-999", [7, 8]]],
    staleCycle: [[7]],
    bindPendingCycle: [[7, 3]],
    bindTerminalCycle: [[7, "done"]],
    bindClosedPlan: [["CR-CRU-999", 3, "closed"]],
    // Both branches: with active cycles, and with none.
    unboundTddRole: [["RED", [7, 8]], ["RED", []]],
    bindingConflict: [[7, 8]],
    staleBinding: [[7, "done"]],
  };
  const authHintArgs: Record<keyof typeof authHints, unknown[][]> = {
    // Both branches: an agentId was sent, and none was.
    unregisteredCaller: [["CR-CRU-999-C1-RED"], [undefined]],
  };

  /** Every string this module can ship to an agent, statics + invoked. */
  function allShippedHelpStrings(): string[] {
    const out: string[] = [];
    for (const lines of Object.values(hints)) out.push(...lines);
    for (const [name, argVectors] of Object.entries(cycleHintArgs)) {
      const fn = cycleHints[name as keyof typeof cycleHints] as (...a: unknown[]) => string[];
      for (const args of argVectors) out.push(...fn(...args));
    }
    for (const [name, argVectors] of Object.entries(authHintArgs)) {
      const fn = authHints[name as keyof typeof authHints] as (...a: unknown[]) => string[];
      for (const args of argVectors) out.push(...fn(...args));
    }
    return out;
  }

  test("the sweep's arg table covers EVERY exported hint (a new hint cannot slip past it)", () => {
    expect(Object.keys(cycleHintArgs).sort()).toEqual(Object.keys(cycleHints).sort());
    expect(Object.keys(authHintArgs).sort()).toEqual(Object.keys(authHints).sort());
    // Guard the sweep itself: it must actually produce strings to inspect.
    const shipped = allShippedHelpStrings();
    expect(shipped.length).toBeGreaterThan(40);
    expect(shipped.every((s) => typeof s === "string" && s.length > 0)).toBe(true);
  });

  test("NO shipped help string mentions WORKFLOW_CYCLE_ID — the env var is gone from the system", () => {
    const offenders = allShippedHelpStrings().filter((s) => s.includes("WORKFLOW_CYCLE_ID"));
    expect(offenders).toEqual([]);
  });

  test("src/hints.ts carries no WORKFLOW_CYCLE_ID reference at all (doc comments included)", () => {
    const source = readFileSync(join(import.meta.dir, "../../src/hints.ts"), "utf-8");
    expect(source).not.toMatch(/WORKFLOW_CYCLE_ID/);
  });

  test("the §S7 hints name the CURRENT mechanism — a cycle-bound registration", () => {
    const unknown = cycleHints.unknownCycle("CR-CRU-999", [7, 8]);
    expect(unknown.some((h) => h.includes("--cycle"))).toBe(true);
    // State-derived: the real ids still ride in the text.
    expect(unknown.some((h) => h.includes("7") && h.includes("8"))).toBe(true);

    const stale = cycleHints.staleCycle(7);
    expect(stale.some((h) => h.includes("--cycle"))).toBe(true);
    expect(stale.some((h) => h.includes("7"))).toBe(true);
  });
});
