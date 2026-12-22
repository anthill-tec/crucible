// A board booted in process for the tests of a CR's declarations — its goal,
// the CRs it corrects and its AC count — declared on `cr-plan` and read back
// through the queue, plans, history and analytics routes.
//
// Every board sits on its own scratch database under the system temp dir, and
// `stopAll` removes it; no live board, port or store is ever touched.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { QueueDeclaration } from "../../src/store.ts";
import type { CycleKind, CycleStatus } from "../../src/types.ts";
import { bootInProcess, send } from "./run-stream-harness.ts";
import { endSession, startedSession } from "./agent-sessions.ts";

/** The registered orchestrator every roadmap verb here is called as. */
export const ORCH = "orchestrator-1";

/** The release every fixture plans into unless it names another. */
export const RELEASE = "9.1.0";

/** A declared target for a release proposal; its value is no test's subject. */
const TARGET_AT = 1_788_220_800; // 2026-09-01T00:00:00Z

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** The fields a queue entry or a plan carries for the declarations. */
export interface DeclaredFacts {
  cr: string;
  goal?: unknown;
  corrects?: unknown;
  correctedBy?: unknown;
  acs?: unknown;
  points?: number;
  lifecycle?: { state: string };
  [key: string]: unknown;
}

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

/** A fresh scratch database path, removed by `stopAll`. */
export function scratchDbPath(prefix = "cr-declarations-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return join(dir, "crucible.db");
}

/** Boots a board over `dbPath` (a fresh scratch one when absent). */
export function bootBoard(dbPath = scratchDbPath()): BoardHandle {
  const handle = bootInProcess(dbPath);
  handles.push(handle);
  return handle;
}

/** Stops every board still running, removes the scratch dirs, restores the clock. */
export function stopAll(): void {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
}

/** Stops one board, keeping its scratch database for a reboot. */
export function stopBoard(handle: BoardHandle): void {
  const at = handles.indexOf(handle);
  if (at >= 0) handles.splice(at, 1);
  handle.stop();
}

export async function request(
  handle: BoardHandle,
  method: string,
  path: string,
  body?: unknown,
): Promise<Answer> {
  const res = await send(handle, path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

export function post(handle: BoardHandle, path: string, body: unknown): Promise<Answer> {
  return request(handle, "POST", path, body);
}

export function get(handle: BoardHandle, path: string): Promise<Answer> {
  return request(handle, "GET", path);
}

/** Proposes a release with a declared target, so a CR can be planned into it. */
export async function proposeRelease(handle: BoardHandle, key: string, label: string): Promise<void> {
  const proposed = await post(handle, `/api/v2/projects/${key}/release-proposals`, {
    label,
    targetAt: TARGET_AT,
    agentId: ORCH,
  });
  if (proposed.status !== 200) {
    throw new Error(`fixture: release ${label} not proposed: ${JSON.stringify(proposed.body)}`);
  }
}

/**
 * Creates a project through the route, registers the orchestrator, and
 * proposes each release (`RELEASE` when none is named). Returns its key.
 */
export async function seedProject(
  handle: BoardHandle,
  name: string,
  releases: string[] = [RELEASE],
): Promise<string> {
  const created = await post(handle, "/api/v2/projects", { name });
  const key = (created.body.project as { key: string }).key;
  const registered = await post(handle, "/api/v2/agents/register", {
    projectKey: key,
    agentId: ORCH,
    role: "ORCHESTRATOR",
  });
  if (registered.status !== 200) {
    throw new Error(`fixture: orchestrator not registered: ${JSON.stringify(registered.body)}`);
  }
  for (const label of releases) await proposeRelease(handle, key, label);
  return key;
}

/**
 * `cr-plan`: POST …/queue/plan for `cr`, in `RELEASE` wave "1" with a fixed
 * title unless `fields` overrides them; every other field rides as given, so
 * a test sends exactly the declarations it names (`null` included).
 */
export function planCr(
  handle: BoardHandle,
  key: string,
  cr: string,
  fields: Record<string, unknown> = {},
): Promise<Answer> {
  return post(handle, `/api/v2/projects/${key}/queue/plan`, {
    cr,
    release: RELEASE,
    wave: "1",
    title: `story for ${cr}`,
    agentId: ORCH,
    ...fields,
  });
}

/**
 * `cr-plan` on a CR by its name alone: POST …/queue/plan carrying `cr`, the
 * orchestrator and exactly `fields`, with no release, wave or title unless
 * `fields` gives one.
 */
export function declareByName(
  handle: BoardHandle,
  key: string,
  cr: string,
  fields: Record<string, unknown> = {},
): Promise<Answer> {
  return post(handle, `/api/v2/projects/${key}/queue/plan`, { cr, agentId: ORCH, ...fields });
}

/** The queue read's entries. */
export async function queueEntries(handle: BoardHandle, key: string): Promise<DeclaredFacts[]> {
  const read = await get(handle, `/api/v2/projects/${key}/queue`);
  if (read.status !== 200) throw new Error(`fixture: queue read answered ${read.status}`);
  return read.body.entries as DeclaredFacts[];
}

/** One CR's entry on the queue read; throws when the queue holds none. */
export async function queueEntry(handle: BoardHandle, key: string, cr: string): Promise<DeclaredFacts> {
  const entry = (await queueEntries(handle, key)).find((e) => e.cr === cr);
  if (entry === undefined) throw new Error(`no queue entry for ${cr}`);
  return entry;
}

/** The entry a `cr-plan` answer carries. */
export function answeredEntry(answer: Answer): DeclaredFacts {
  return answer.body.entry as DeclaredFacts;
}

/** A list compared as a set: sorted, so order never decides a test. */
export function asSet(value: unknown): unknown {
  return Array.isArray(value) ? [...value].sort() : value;
}

/** The declaration journal's rows for one CR, oldest first. */
export function journalFor(handle: BoardHandle, key: string, cr: string): QueueDeclaration[] {
  return handle.store.listQueueDeclarations(key).filter((row) => row.cr === cr);
}

/** Files a one-cycle plan for `cr` and returns its id. */
export function filePlan(handle: BoardHandle, key: string, cr: string): number {
  const plan = handle.store.filePlan(key, { cr, cycles: [{ label: "solo", kind: "red-green" }] });
  if ("error" in plan) throw new Error(`fixture: plan refused for ${cr}: ${plan.error}`);
  return plan.planId;
}

/** Activates the first cycle of `cr`'s plan: the work starts. */
export function activate(handle: BoardHandle, key: string, planId: number): void {
  const plan = handle.store.listPlans(key).find((p) => p.planId === planId)!;
  const active = handle.store.transitionCycle(key, planId, plan.cycles[0]!.id, "active");
  if ("error" in active) throw new Error(`fixture: activate refused: ${active.error}`);
}

/** Finishes the first cycle of the plan and closes it with a merge commit. */
export function merge(handle: BoardHandle, key: string, planId: number, commit: string): void {
  const plan = handle.store.listPlans(key).find((p) => p.planId === planId)!;
  const cycle = plan.cycles[0]!;
  if (cycle.status !== "active") activate(handle, key, planId);
  const done = handle.store.transitionCycle(key, planId, cycle.id, "done");
  if ("error" in done) throw new Error(`fixture: done refused: ${done.error}`);
  const closed = handle.store.closePlan(key, planId, { commit });
  if ("error" in closed) throw new Error(`fixture: close refused: ${closed.error}`);
}

/** Files, runs and merges `cr`'s plan in one step. */
export function mergeCr(handle: BoardHandle, key: string, cr: string, commit: string): number {
  const planId = filePlan(handle, key, cr);
  merge(handle, key, planId, commit);
  return planId;
}

/** Files a plan for `cr` whose cycles are of `kinds`, in order; answers its id and its cycles' ids. */
export function filePlanOf(
  handle: BoardHandle,
  key: string,
  cr: string,
  kinds: CycleKind[],
): { planId: number; cycleIds: number[] } {
  const plan = handle.store.filePlan(key, {
    cr,
    cycles: kinds.map((kind, index) => ({ label: `${kind} ${index + 1}`, kind })),
  });
  if ("error" in plan) throw new Error(`fixture: plan refused for ${cr}: ${plan.error}`);
  return { planId: plan.planId, cycleIds: plan.cycles.map((cycle) => cycle.id) };
}

/** Moves one cycle of a plan to `to`. */
export function moveCycle(
  handle: BoardHandle,
  key: string,
  planId: number,
  cycleId: number,
  to: CycleStatus,
): void {
  const moved = handle.store.transitionCycle(key, planId, cycleId, to);
  if ("error" in moved) throw new Error(`fixture: cycle ${cycleId} -> ${to} refused: ${moved.error}`);
}

/** Runs every cycle of the plan still pending or active to done, in order. */
export function finishCycles(handle: BoardHandle, key: string, planId: number): void {
  const plan = handle.store.listPlans(key).find((p) => p.planId === planId)!;
  for (const cycle of plan.cycles) {
    if (cycle.status === "pending") moveCycle(handle, key, planId, cycle.id, "active");
    if (cycle.status === "pending" || cycle.status === "active") moveCycle(handle, key, planId, cycle.id, "done");
  }
}

/** Aborts an open plan through the store, with its record. */
export function abortPlan(handle: BoardHandle, key: string, planId: number): void {
  const aborted = handle.store.abortPlan(key, planId, {
    reason: "the spec was wrong",
    cause: "spec-design",
    specRef: "spec section 2",
  });
  if ("error" in aborted) throw new Error(`fixture: abort refused: ${aborted.error}`);
}

/**
 * `cr-close`: PATCH …/plans/<id> with `status: "closed"`, as the registered
 * orchestrator; every other field rides as given (`merge`, `lateSpecEdits`).
 */
export function closePlanRoute(
  handle: BoardHandle,
  key: string,
  planId: number,
  fields: Record<string, unknown> = {},
): Promise<Answer> {
  return request(handle, "PATCH", `/api/v2/projects/${key}/plans/${planId}`, {
    status: "closed",
    agentId: ORCH,
    ...fields,
  });
}

/** One plan of a plans list's answer; throws when the list holds none with that id. */
export function planById(plans: unknown, planId: number): DeclaredFacts {
  const found = (plans as DeclaredFacts[]).find((plan) => plan.planId === planId);
  if (found === undefined) throw new Error(`no plan ${planId} in the list`);
  return found;
}

/** Every plans list a CR's plan is read on: the project's and the global, whole and by CR. */
export function plansReads(key: string, cr: string): Array<{ name: string; path: string }> {
  return [
    { name: "the project's plans", path: `/api/v2/projects/${key}/plans` },
    { name: "the project's plans by CR", path: `/api/v2/projects/${key}/plans?cr=${cr}` },
    { name: "the global plans by CR", path: `/api/v2/plans?cr=${cr}` },
    { name: "the global plans", path: `/api/v2/plans` },
  ];
}

/** What a session is started and ended with; `role` is VERIFY unless given. */
export interface EndedSession {
  agentId: string;
  role?: string;
  cycleId?: number;
  cr?: string;
  startedAt: number;
  endedAt: number;
  acsMet?: number;
}

/**
 * Starts a session at `startedAt` and ends it at `endedAt` (state `done`),
 * the board's clock set to each instant in turn; answers its id.
 */
export async function endedSession(handle: BoardHandle, key: string, session: EndedSession): Promise<string> {
  const id = await openSession(handle, key, session);
  setSystemTime(new Date(session.endedAt));
  const ended = await endSession(handle, {
    projectKey: key,
    session: id,
    endState: "done",
    endedAt: session.endedAt,
    ...(session.acsMet !== undefined ? { acsMet: session.acsMet } : {}),
  });
  if (ended.status !== 200) throw new Error(`fixture: session end refused: ${JSON.stringify(ended.body)}`);
  return id;
}

/** Starts a session at `startedAt` and leaves it open; answers its id. */
export async function openSession(
  handle: BoardHandle,
  key: string,
  session: Omit<EndedSession, "endedAt" | "acsMet">,
): Promise<string> {
  setSystemTime(new Date(session.startedAt));
  return startedSession(handle, {
    projectKey: key,
    agentId: session.agentId,
    role: session.role ?? "VERIFY",
    startedAt: session.startedAt,
    ...(session.cycleId !== undefined ? { cycleId: session.cycleId } : {}),
    ...(session.cr !== undefined ? { cr: session.cr } : {}),
  });
}

/** Records the release `label` as shipped at `atMs`. */
export function shipRelease(handle: BoardHandle, key: string, label: string, commit: string, atMs: number): void {
  handle.store.recordMilestoneEvent(key, ORCH, "release", {
    label,
    commit,
    deliveredAt: Math.floor(atMs / 1000),
  });
}
