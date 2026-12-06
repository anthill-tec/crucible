// A store written before finished cycles freed their agents can still hold
// such bindings. Opening it with this build clears every binding to a cycle
// that is done, or whose plan is closed or aborted, and nothing else: a
// binding to a failed cycle of an open plan, or to an active cycle, is kept,
// and every other column of every agent row reads as it did. A freed agent's
// next run is stored; an agent still bound to its failed cycle is refused.
//
// The old store is built the way the other migration tests build one: a real
// board on a file store files the plans and binds the agents through the
// router, then a raw connection writes the bindings back as the old build left
// them (it never cleared one) and stamps `user_version` at the step that still
// has work on this file. That step is found by its own probe, never by its
// position or its wording. The board is then reopened on the file.
//
// SAFETY: every store is a file under a fresh OS tmpdir, removed after each
// test; every board is in process (no socket).
import { describe, test, expect, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { MIGRATIONS, SCHEMA_VERSION } from "../../src/store.ts";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";

const ORCH = "upgrade-orchestrator";

/** Each agent, by the cycle the old store left it bound to. */
const ON_DONE = "red-on-done";
const ON_CLOSED = "red-on-closed";
const ON_ABORTED = "red-on-aborted";
const ON_FAILED = "red-on-failed";
const ON_ACTIVE = "red-on-active";

const scratchDirs: string[] = [];
const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) fs.rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function boot(dbPath: string): BoardHandle {
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

function stop(h: BoardHandle): void {
  handles.splice(handles.indexOf(h), 1);
  h.stop();
}

async function patchJson(h: BoardHandle, route: string, body: unknown): Promise<Answer> {
  const res = await send(h, route, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function filePlan(h: BoardHandle, key: string, cr: string, cycles: number): Promise<{ planId: number; cycleIds: number[] }> {
  const filed = await postJson(h, `/api/v2/projects/${key}/plans`, {
    cr,
    cycles: Array.from({ length: cycles }, (_, i) => ({ label: `cycle-${i}`, kind: "red-green" })),
    agentId: ORCH,
  });
  expect(filed.status, JSON.stringify(filed.body)).toBe(201);
  return {
    planId: filed.body.planId as number,
    cycleIds: (filed.body.cycles as Array<{ id: number }>).map((c) => c.id),
  };
}

async function setCycle(h: BoardHandle, key: string, planId: number, cycleId: number, status: string): Promise<void> {
  const moved = await patchJson(h, `/api/v2/projects/${key}/plans/${planId}/cycles/${cycleId}`, {
    status,
    agentId: ORCH,
  });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
}

async function bind(h: BoardHandle, key: string, agentId: string, cycleId: number): Promise<void> {
  const reg = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId, role: "RED", cycleId });
  expect(reg.status, JSON.stringify(reg.body)).toBe(200);
}

interface OldStore {
  dbPath: string;
  key: string;
  /** The cycle each agent was left bound to. */
  boundTo: Record<string, number>;
  /** Every agent row as the old store holds it. */
  before: AgentRow[];
}

type AgentRow = Record<string, unknown> & { agent_id: string; bound_cycle_id: number | null };

function agentRows(dbPath: string): AgentRow[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.query<AgentRow, []>(`SELECT * FROM agents ORDER BY agent_id`).all();
  } finally {
    db.close();
  }
}

/** A store holding a binding to a cycle in each finished and unfinished state, as the old build left it. */
async function makeOldStore(): Promise<OldStore> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crucible-binding-upgrade-"));
  scratchDirs.push(dir);
  const dbPath = path.join(dir, "board.db");
  const h = boot(dbPath);
  const key = crypto.randomUUID();
  h.store.addProject({ key, name: "upgrade-subject", type: "backend", sutRoot: "/tmp/upgrade-subject" });
  const orch = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: ORCH, role: "ORCHESTRATOR" });
  expect(orch.status, JSON.stringify(orch.body)).toBe(200);
  const boundTo: Record<string, number> = {};

  // A plan closed over a failed cycle: only the close finishes it.
  const closed = await filePlan(h, key, "upgrade-closed", 1);
  boundTo[ON_CLOSED] = closed.cycleIds[0]!;
  await setCycle(h, key, closed.planId, boundTo[ON_CLOSED], "active");
  await bind(h, key, ON_CLOSED, boundTo[ON_CLOSED]);
  await setCycle(h, key, closed.planId, boundTo[ON_CLOSED], "failed");
  const close = await patchJson(h, `/api/v2/projects/${key}/plans/${closed.planId}`, {
    status: "closed",
    merge: { commit: "c0ffee1" },
    agentId: ORCH,
  });
  expect(close.status, JSON.stringify(close.body)).toBe(200);

  // A plan aborted while its cycle was active.
  const aborted = await filePlan(h, key, "upgrade-aborted", 1);
  boundTo[ON_ABORTED] = aborted.cycleIds[0]!;
  await setCycle(h, key, aborted.planId, boundTo[ON_ABORTED], "active");
  await bind(h, key, ON_ABORTED, boundTo[ON_ABORTED]);
  const abort = await postJson(h, `/api/v2/projects/${key}/plans/${aborted.planId}/abort`, {
    agentId: ORCH,
    userApproved: true,
    reason: "the subject plan was discarded before its cycle finished",
    cause: "gap-analysis",
    specRef: "the subject spec's gap analysis",
  });
  expect(abort.status, JSON.stringify(abort.body)).toBe(200);

  // An open plan holding a done cycle, a failed one and an active one.
  const open = await filePlan(h, key, "upgrade-open", 3);
  const [done, failed, active] = open.cycleIds as [number, number, number];
  boundTo[ON_DONE] = done;
  boundTo[ON_FAILED] = failed;
  boundTo[ON_ACTIVE] = active;
  await setCycle(h, key, open.planId, done, "active");
  await bind(h, key, ON_DONE, done);
  await setCycle(h, key, open.planId, done, "done");
  await setCycle(h, key, open.planId, failed, "active");
  await bind(h, key, ON_FAILED, failed);
  await setCycle(h, key, open.planId, failed, "failed");
  await setCycle(h, key, open.planId, active, "active");
  await bind(h, key, ON_ACTIVE, active);
  stop(h);

  const db = new Database(dbPath);
  try {
    // The old build never cleared a binding: write each one back.
    for (const [agentId, cycleId] of Object.entries(boundTo)) {
      db.query(`UPDATE agents SET bound_cycle_id = ? WHERE project_key = ? AND agent_id = ?`).run(cycleId, key, agentId);
    }
    // Stamp the version at the first step whose own probe says this file still owes it work.
    const owed = MIGRATIONS.find((step) => step.satisfiedBy !== undefined && !step.satisfiedBy(db));
    expect(owed).toBeDefined();
    db.exec(`PRAGMA user_version = ${owed!.from}`);
  } finally {
    db.close();
  }
  return { dbPath, key, boundTo, before: agentRows(dbPath) };
}

async function boundCycleOf(h: BoardHandle, key: string, agentId: string): Promise<number | undefined> {
  const agents = (await getJson(h, `/api/v2/agents?project=${key}`)).agents as Array<{
    agentId: string;
    boundCycleId?: number;
  }>;
  const agent = agents.find((a) => a.agentId === agentId);
  expect(agent).toBeDefined();
  return agent!.boundCycleId;
}

function ingest(h: BoardHandle, key: string, agentId: string): Promise<Answer> {
  return postJson(h, "/api/v2/runs/parsed", {
    projectKey: key,
    agentId,
    summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 4 },
    tree: [{ name: "suite", status: "pass", children: [{ name: "only", status: "pass", duration_ms: 4 }] }],
  });
}

describe("bindings stored before the upgrade to finished cycles are cleared when the store is opened", () => {
  test("the old store holds every binding before it is opened", async () => {
    const old = await makeOldStore();
    for (const [agentId, cycleId] of Object.entries(old.boundTo)) {
      expect(old.before.find((row) => row.agent_id === agentId)?.bound_cycle_id).toBe(cycleId);
    }
  });

  test("opening it migrates the store to this build's version", async () => {
    const old = await makeOldStore();
    const h = boot(old.dbPath);
    expect(h.store.migration).not.toBeNull();
    expect(h.store.schemaVersion).toBe(SCHEMA_VERSION);
  });

  test("bindings to a done cycle, and to a cycle of a closed or an aborted plan, are cleared", async () => {
    const old = await makeOldStore();
    const h = boot(old.dbPath);
    for (const agentId of [ON_DONE, ON_CLOSED, ON_ABORTED]) {
      expect(await boundCycleOf(h, old.key, agentId)).toBeUndefined();
    }
  });

  test("bindings to a failed cycle of an open plan and to an active cycle are kept", async () => {
    const old = await makeOldStore();
    const h = boot(old.dbPath);
    expect(await boundCycleOf(h, old.key, ON_FAILED)).toBe(old.boundTo[ON_FAILED]);
    expect(await boundCycleOf(h, old.key, ON_ACTIVE)).toBe(old.boundTo[ON_ACTIVE]);
  });

  test("every agent row is otherwise untouched", async () => {
    const old = await makeOldStore();
    stop(boot(old.dbPath));
    const after = agentRows(old.dbPath);
    const withoutBinding = (rows: AgentRow[]): Record<string, unknown>[] =>
      rows.map(({ bound_cycle_id: _binding, ...rest }) => rest);
    expect(withoutBinding(after)).toEqual(withoutBinding(old.before));
  });

  test("a freed agent's next run is stored, and an agent still bound to its failed cycle is refused", async () => {
    const old = await makeOldStore();
    const h = boot(old.dbPath);

    const freed = await ingest(h, old.key, ON_DONE);
    expect(freed.status, JSON.stringify(freed.body)).toBe(200);
    expect(freed.body.ok).toBe(true);

    const stale = await ingest(h, old.key, ON_FAILED);
    expect(stale.status).toBe(409);
    expect(stale.body.ok).toBe(false);
    const stored = ((await getJson(h, `/api/v2/events?project=${old.key}`)).events as Array<{
      kind: string;
      agentId: string;
    }>).filter((e) => e.kind === "test");
    expect(stored.map((e) => e.agentId)).toEqual([ON_DONE]);
  });
});
