// A store the build before close-out facts wrote opens on this build, keeps
// every row it had, and gains every table and column a new store has. Its
// closed plan reads no late spec edits, its CR's criteria met read the count
// its VERIFY session ended with, and from then on a plan's close keeps the
// late spec edits it is given.
//
// The old store is `tests/fixtures/store-before-close-out-facts.sql`: a
// project, CR `AGED-CO-1` (5 ACs declared) whose plan (id 1) ran a VERIFY
// session that ended with 4 met and closed with a merge, and CR `AGED-CO-2`
// whose plan (id 2) has its one cycle done and is still open. It is that
// build's own schema and rows, generated once through that build's `Store`
// and routes and dumped, and is loaded into a scratch file under a fresh OS
// tmpdir; no live store is read. Nothing here names where the new facts are
// kept: the gained schema is compared with a new store's, and the facts are
// proved through their routes.
//
// The ended VERIFY sessions that named only their CR are told on a second old
// store, built through this build's routes on a fixed clock and then brought
// back to that build's shape (the plan a session belongs to and a plan's late
// spec edits dropped, the index keyed by the plan dropped, the version one
// step back), so its rows are the ones the server writes. On the upgrade each
// such session belongs to the plan open when it ended, else to the CR's latest
// plan, else to the CR alone, as a live end does. A plan holds no time it was
// filed: it was open at an instant when one of its cycles had been activated
// by then and it had not yet closed (`closed_at`) or been aborted (the
// `done_at` its abort stamps on its active and pending cycles). Only cases the
// held times decide are built here. No route shows the plan a session that
// has not ended belongs to, so that one pin reads the stored session.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { MIGRATIONS, SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  ORCH,
  abortPlan,
  bootBoard,
  closePlanRoute,
  endedSession,
  filePlanOf,
  finishCycles,
  get,
  moveCycle,
  openSession,
  planById,
  planCr,
  plansReads,
  post,
  queueEntry,
  scratchDbPath,
  seedProject,
  stopAll,
  stopBoard,
} from "../helpers/cr-declaration-board.ts";
import { endSession } from "../helpers/agent-sessions.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-close-out-facts.sql");

/** The project the fixture holds, and its two plans. */
const AGED_KEY = "5e55107a-0000-4000-8000-00000c105e00";
const CLOSED_PLAN = 1;
const OPEN_PLAN = 2;

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-close-out-facts-"));
  scratchDirs.push(dir);
  return dir;
}

/** The old store, loaded from its fixture into a scratch file. */
function agedStore(): string {
  const dbPath = join(scratchDir(), "aged.db");
  const raw = new Database(dbPath);
  try {
    raw.exec(readFileSync(FIXTURE, "utf8"));
  } finally {
    raw.close();
  }
  return dbPath;
}

/** A table name read from `sqlite_master`, admitted only as a plain identifier and quoted. */
function tableIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected table name: ${name}`);
  return `"${name}"`;
}

interface Snapshot {
  userVersion: number;
  /** Each table's column names, in order. */
  columns: Record<string, string[]>;
  /** Each table's rows, as JSON over the given columns, sorted. */
  rows: Record<string, string[]>;
}

/** The store at `dbPath`, read raw; rows are read over `columnsOf` when given. */
function snapshot(dbPath: string, columnsOf?: Record<string, string[]>): Snapshot {
  const raw = new Database(dbPath, { readonly: true });
  try {
    const userVersion = raw.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    const tables = raw
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((entry) => entry.name);
    const columns: Record<string, string[]> = {};
    const rows: Record<string, string[]> = {};
    for (const table of tables) {
      columns[table] = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .all(table)
        .map((column) => column.name);
      const over = columnsOf?.[table] ?? columns[table]!;
      rows[table] = raw
        .query<Record<string, unknown>, []>("SELECT * FROM " + tableIdentifier(table))
        .all()
        .map((row) => JSON.stringify(over.map((column) => row[column])))
        .sort();
    }
    return { userVersion, columns, rows };
  } finally {
    raw.close();
  }
}

/** Opens the store at `dbPath` with this build's `Store`, and closes it again. */
function openAndClose(dbPath: string): void {
  const store = Store.open(dbPath);
  store.dispose();
  (store as unknown as { db: Database }).db.close();
}

/** Each table of a store this build creates, with its column names sorted. */
function newStoreTables(): Record<string, string[]> {
  const dbPath = join(scratchDir(), "new.db");
  openAndClose(dbPath);
  const columns = snapshot(dbPath).columns;
  return Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
}

function boot(dbPath: string): BoardHandle {
  const handle = bootInProcess(dbPath);
  handles.push(handle);
  return handle;
}

describe("a store from the build before close-out facts", () => {
  test("opens keeping every row, gains what a new store has, and reads its closed plan's edits as absent and its VERIFY count as met", async () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.plans!.length).toBe(2);
    expect(before.rows.agent_sessions!.length).toBe(1);

    openAndClose(dbPath);
    const after = snapshot(dbPath, before.columns);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    for (const table of Object.keys(before.rows)) {
      expect(after.rows[table], table).toEqual(before.rows[table]!);
    }
    const gained = Object.fromEntries(
      Object.entries(after.columns).map(([table, names]) => [table, [...names].sort()]),
    );
    for (const [table, names] of Object.entries(newStoreTables())) {
      expect(gained[table], table).toEqual(names);
    }

    const board = boot(dbPath);
    const plans = await get(board, `/api/v2/projects/${AGED_KEY}/plans`);
    expect(plans.status).toBe(200);
    const closed = planById(plans.body.plans, CLOSED_PLAN);
    expect(closed.status).toBe("closed");
    expect("lateSpecEdits" in closed).toBe(false);
    const entry = await queueEntry(board, AGED_KEY, "AGED-CO-1");
    expect(entry.acs).toBe(5);
    expect(entry.acsMet).toBe(4);
    expect("lateSpecEdits" in entry).toBe(false);
  });

  test("once opened, a plan's close keeps the late spec edits it is given, beside the plan closed before", async () => {
    const board = boot(agedStore());
    const registered = await post(board, "/api/v2/agents/register", {
      projectKey: AGED_KEY,
      agentId: ORCH,
      role: "ORCHESTRATOR",
    });
    expect(registered.status).toBe(200);

    const closed = await closePlanRoute(board, AGED_KEY, OPEN_PLAN, { merge: { commit: "a9ed002" }, lateSpecEdits: 3 });

    expect({ status: closed.status, error: closed.body.error }).toEqual({ status: 200, error: undefined });
    expect((closed.body.plan as { lateSpecEdits?: unknown }).lateSpecEdits).toBe(3);
    const plans = (await get(board, `/api/v2/projects/${AGED_KEY}/plans`)).body.plans;
    expect(planById(plans, OPEN_PLAN).lateSpecEdits).toBe(3);
    expect("lateSpecEdits" in planById(plans, CLOSED_PLAN)).toBe(false);
    expect((await queueEntry(board, AGED_KEY, "AGED-CO-2")).lateSpecEdits).toBe(3);
  });
});

// ── The ended VERIFYs that named only their CR ─────────────────────────────

afterEach(stopAll);

/** 2026-09-02T09:00:00Z; every instant of the old store is a minute past it. */
const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);
const at = (minute: number): number => T0 + minute * 60_000;

/** The CRs of the old store, one per case. */
const CR = {
  /** Ended while its first plan was open; that plan was aborted, a second filed. */
  aborted: "AG-ABORTED",
  /** Ended while its first plan was open; that plan was closed, a second filed. */
  closed: "AG-CLOSED",
  /** Ended last while its only plan was open, after a cycle-bound VERIFY of that plan. */
  reviewed: "AG-REVIEWED",
  /** Ended when no plan of it was open: both had ended. */
  noneOpen: "AG-NONE-OPEN",
  /** Has no plan. */
  noPlan: "AG-NO-PLAN",
  /** Its plan had closed when it ended, while the other project's CR of its name had one open. */
  same: "AG-SAME",
  /** Bound to its first plan's cycle, ended after that plan was aborted and a second opened. */
  cycleBound: "AG-CYCLE",
  /** Its sessions never ended. */
  unended: "AG-UNENDED",
} as const;

type Board = ReturnType<typeof bootBoard>;

interface AgedSessionsStore {
  dbPath: string;
  handle: Board;
  key: string;
  /** The other project, holding a CR named `CR.same`. */
  other: string;
  /** Each CR's plans, in the order filed. */
  plans: Record<string, number[]>;
  /** The other project's plan for `CR.same`. */
  otherPlan: number;
  /** The sessions of `CR.unended`, started and never ended. */
  unended: string[];
}

/**
 * Builds the old store's history through the routes, each step at its own
 * minute: the cases `CR` names, in turn.
 */
async function buildAgedSessionsStore(): Promise<AgedSessionsStore> {
  const dbPath = scratchDbPath("store-before-session-plans-");
  setSystemTime(new Date(at(0)));
  const handle = bootBoard(dbPath);
  const key = await seedProject(handle, "aged-session-plans");
  const other = await seedProject(handle, "aged-session-plans-other");
  for (const cr of Object.values(CR)) expect((await planCr(handle, key, cr)).status).toBe(200);
  expect((await planCr(handle, other, CR.same)).status).toBe(200);

  let minute = 0;
  const tick = (): number => {
    minute += 1;
    setSystemTime(new Date(at(minute)));
    return at(minute);
  };
  const plans: Record<string, number[]> = {};
  /** Files a plan of `kinds` and activates its first cycle; answers its ids. */
  const startPlan = (project: string, cr: string, kinds: Parameters<typeof filePlanOf>[3]) => {
    tick();
    const plan = filePlanOf(handle, project, cr, kinds);
    if (project === key) plans[cr] = [...(plans[cr] ?? []), plan.planId];
    tick();
    moveCycle(handle, project, plan.planId, plan.cycleIds[0]!, "active");
    return plan;
  };
  /** Runs every cycle left to done and closes the plan with a merge. */
  const closeWithMerge = (project: string, planId: number, commit: string) => {
    tick();
    finishCycles(handle, project, planId);
    const closed = handle.store.closePlan(project, planId, { commit });
    if ("error" in closed) throw new Error(`fixture: close refused: ${closed.error}`);
  };
  /** A VERIFY naming only `cr`, started and ended at the next two minutes. */
  const crOnlyVerify = async (project: string, cr: string, agentId: string, acsMet: number) => {
    const startedAt = tick();
    const endedAt = tick();
    await endedSession(handle, project, { agentId, cr, startedAt, endedAt, acsMet });
  };

  // Ended while the first plan was open; that plan then aborted or closed, and a second filed.
  for (const [cr, end] of [
    [CR.aborted, "abort"],
    [CR.closed, "close"],
  ] as const) {
    const first = startPlan(key, cr, ["red-green", "verify"]);
    tick();
    moveCycle(handle, key, first.planId, first.cycleIds[0]!, "done");
    moveCycle(handle, key, first.planId, first.cycleIds[1]!, "active");
    await crOnlyVerify(key, cr, `${cr}-verify`.toLowerCase(), 3);
    if (end === "abort") {
      tick();
      abortPlan(handle, key, first.planId);
    } else {
      closeWithMerge(key, first.planId, "a9ed101");
    }
    startPlan(key, cr, ["red-green"]);
  }

  // The reviewer's case: a cycle-bound VERIFY reported 4, then one naming only the CR reported 1.
  const reviewed = startPlan(key, CR.reviewed, ["red-green", "verify", "fix"]);
  tick();
  moveCycle(handle, key, reviewed.planId, reviewed.cycleIds[0]!, "done");
  moveCycle(handle, key, reviewed.planId, reviewed.cycleIds[1]!, "active");
  {
    const startedAt = tick();
    const endedAt = tick();
    await endedSession(handle, key, {
      agentId: "ag-reviewed-verify-cycle",
      cycleId: reviewed.cycleIds[1]!,
      startedAt,
      endedAt,
      acsMet: 4,
    });
  }
  tick();
  moveCycle(handle, key, reviewed.planId, reviewed.cycleIds[1]!, "done");
  moveCycle(handle, key, reviewed.planId, reviewed.cycleIds[2]!, "active");
  await crOnlyVerify(key, CR.reviewed, "ag-reviewed-verify-cr", 1);

  // No plan open when it ended: the first aborted, the second closed, both before.
  const noneOpenFirst = startPlan(key, CR.noneOpen, ["red-green"]);
  tick();
  abortPlan(handle, key, noneOpenFirst.planId);
  const noneOpenSecond = startPlan(key, CR.noneOpen, ["red-green"]);
  closeWithMerge(key, noneOpenSecond.planId, "a9ed102");
  await crOnlyVerify(key, CR.noneOpen, "ag-none-open-verify", 2);

  // No plan at all.
  await crOnlyVerify(key, CR.noPlan, "ag-no-plan-verify", 3);

  // Its own plan closed; the other project's CR of the same name has one open.
  const same = startPlan(key, CR.same, ["red-green"]);
  closeWithMerge(key, same.planId, "a9ed103");
  const otherPlan = startPlan(other, CR.same, ["red-green"]).planId;
  await crOnlyVerify(key, CR.same, "ag-same-verify", 2);

  // Bound to the first plan's VERIFY cycle; ended once that plan was aborted and a second opened.
  const cycleFirst = startPlan(key, CR.cycleBound, ["red-green", "verify"]);
  tick();
  moveCycle(handle, key, cycleFirst.planId, cycleFirst.cycleIds[0]!, "done");
  moveCycle(handle, key, cycleFirst.planId, cycleFirst.cycleIds[1]!, "active");
  const bound = await openSession(handle, key, {
    agentId: "ag-cycle-verify",
    cycleId: cycleFirst.cycleIds[1]!,
    startedAt: tick(),
  });
  tick();
  abortPlan(handle, key, cycleFirst.planId);
  startPlan(key, CR.cycleBound, ["red-green"]);
  {
    const endedAt = tick();
    const ended = await endSession(handle, { projectKey: key, session: bound, endState: "done", endedAt, acsMet: 5 });
    if (ended.status !== 200) throw new Error(`fixture: session end refused: ${JSON.stringify(ended.body)}`);
  }

  // Sessions that never ended, one naming only the CR and one bound to its open plan's cycle.
  const unendedPlan = startPlan(key, CR.unended, ["red-green"]);
  const unended = [
    await openSession(handle, key, { agentId: "ag-unended-cr", cr: CR.unended, startedAt: tick() }),
    await openSession(handle, key, { agentId: "ag-unended-cycle", cycleId: unendedPlan.cycleIds[0]!, startedAt: tick() }),
  ];

  return { dbPath, handle, key, other, plans, otherPlan, unended };
}

/** Stops a board and closes its store's database. */
function stopAndClose(handle: Board): void {
  stopBoard(handle);
  (handle.store as unknown as { db: Database }).db.close();
}

/**
 * The version the build before close-out facts wrote: the `from` of the one
 * migration step whose "already applied" probe turns true exactly when a plan
 * gains its late spec edits. A step added after it never moves it.
 */
function buildBeforeCloseOutVersion(): number {
  const probe = (step: (typeof MIGRATIONS)[number], withEdits: boolean): boolean | undefined => {
    const db = new Database(":memory:");
    try {
      db.run("CREATE TABLE plans (project_key TEXT NOT NULL)");
      if (withEdits) db.run("ALTER TABLE plans ADD COLUMN late_spec_edits INTEGER");
      return step.satisfiedBy?.(db);
    } catch {
      return undefined;
    } finally {
      db.close();
    }
  };
  const steps = MIGRATIONS.filter((step) => probe(step, false) === false && probe(step, true) === true);
  if (steps.length !== 1) throw new Error(`fixture: expected one close-out step, found ${steps.length}`);
  const version = steps[0]!.from;
  if (!Number.isSafeInteger(version) || version < 1 || version >= SCHEMA_VERSION) {
    throw new Error(`unexpected close-out version: ${version}`);
  }
  return version;
}

/**
 * Brings the stopped store back to the shape the build before close-out facts
 * wrote: no plan on a session, no late spec edits on a plan, no index keyed by
 * the plan, and that build's version. What later steps add is left in place:
 * each adds only where missing, so the upgrade needs none of it undone.
 */
function toTheBuildBefore(dbPath: string): void {
  const version = buildBeforeCloseOutVersion();
  const raw = new Database(dbPath);
  try {
    raw.run("DROP INDEX idx_agent_sessions_verify_counts");
    raw.run("ALTER TABLE agent_sessions DROP COLUMN plan_id");
    raw.run("ALTER TABLE plans DROP COLUMN late_spec_edits");
    // A pragma takes no binding: the version is a checked integer.
    raw.run("PRAGMA user_version = " + String(version));
  } finally {
    raw.close();
  }
}

/** The old store, built, brought back, and opened on this build. */
async function upgradedSessionsStore(): Promise<AgedSessionsStore> {
  const aged = await buildAgedSessionsStore();
  stopAndClose(aged.handle);
  toTheBuildBefore(aged.dbPath);
  setSystemTime(new Date(at(1000)));
  return { ...aged, handle: bootBoard(aged.dbPath) };
}

/**
 * Each listed plan's `acsMet` (undefined when absent) on every plans list of
 * `cr`; the lists must agree.
 */
async function plansAcsMet(handle: Board, key: string, cr: string, planIds: number[]): Promise<Array<number | undefined>> {
  let first: Array<number | undefined> | undefined;
  for (const read of plansReads(key, cr)) {
    const answer = await get(handle, read.path);
    expect(answer.status).toBe(200);
    const counts = planIds.map((planId) => {
      const plan = planById(answer.body.plans, planId);
      return "acsMet" in plan ? (plan.acsMet as number) : undefined;
    });
    if (first === undefined) first = counts;
    expect({ read: read.name, counts }).toEqual({ read: read.name, counts: first });
  }
  return first ?? [];
}

/** The CR's `acsMet` on its queue entry (undefined when absent). */
async function queueAcsMet(handle: Board, key: string, cr: string): Promise<number | undefined> {
  const entry = await queueEntry(handle, key, cr);
  return "acsMet" in entry ? (entry.acsMet as number) : undefined;
}

/** Each index of the store with its DDL. */
function indexesOf(dbPath: string): Record<string, string | null> {
  const raw = new Database(dbPath, { readonly: true });
  try {
    return Object.fromEntries(
      raw
        .query<{ name: string; sql: string | null }, []>(
          "SELECT name, sql FROM sqlite_master WHERE type = 'index' ORDER BY name",
        )
        .all()
        .map((index) => [index.name, index.sql]),
    );
  } finally {
    raw.close();
  }
}

describe("a store from the build before close-out facts, its ended VERIFYs that named only their CR", () => {
  for (const [end, cr] of [
    ["aborted", CR.aborted],
    ["closed", CR.closed],
  ] as const) {
    test(`one that ended while the CR's first plan was open, ${end} before a second was filed, counts for the first plan alone`, async () => {
      const { handle, key, plans } = await upgradedSessionsStore();

      expect(await plansAcsMet(handle, key, cr, plans[cr]!)).toEqual([3, undefined]);
      expect(await queueAcsMet(handle, key, cr)).toBeUndefined();
    });
  }

  test("one that ended last while the CR's only plan was open, after a cycle-bound VERIFY of that plan, is the count the plan and the CR read", async () => {
    const { handle, key, plans } = await upgradedSessionsStore();

    expect(await plansAcsMet(handle, key, CR.reviewed, plans[CR.reviewed]!)).toEqual([1]);
    expect(await queueAcsMet(handle, key, CR.reviewed)).toBe(1);
  });

  test("one that ended when no plan of the CR was open counts for the CR's latest plan, and the CR reads it", async () => {
    const { handle, key, plans } = await upgradedSessionsStore();

    expect(await plansAcsMet(handle, key, CR.noneOpen, plans[CR.noneOpen]!)).toEqual([undefined, 2]);
    expect(await queueAcsMet(handle, key, CR.noneOpen)).toBe(2);
  });

  test("one never takes another project's plan for a CR of the same name: it counts for its own CR's latest plan", async () => {
    const { handle, key, other, plans, otherPlan } = await upgradedSessionsStore();

    expect(await plansAcsMet(handle, key, CR.same, plans[CR.same]!)).toEqual([2]);
    expect(await queueAcsMet(handle, key, CR.same)).toBe(2);
    expect(await plansAcsMet(handle, other, CR.same, [otherPlan])).toEqual([undefined]);
    expect(await queueAcsMet(handle, other, CR.same)).toBeUndefined();
  });

  test("pin: one whose CR has no plan keeps its count on the CR alone", async () => {
    const { handle, key } = await upgradedSessionsStore();

    expect(await queueAcsMet(handle, key, CR.noPlan)).toBe(3);
  });

  test("pin: one bound to a cycle keeps its cycle's plan, though it ended while a later plan of the CR was open", async () => {
    const { handle, key, plans } = await upgradedSessionsStore();

    expect(await plansAcsMet(handle, key, CR.cycleBound, plans[CR.cycleBound]!)).toEqual([5, undefined]);
    expect(await queueAcsMet(handle, key, CR.cycleBound)).toBeUndefined();
  });

  test("pin: a session that has not ended belongs to no plan", async () => {
    const { handle, dbPath, unended } = await upgradedSessionsStore();
    stopAndClose(handle);

    const raw = new Database(dbPath, { readonly: true });
    try {
      const held = unended.map(
        (id) =>
          raw
            .query<{ plan_id: number | null; ended_at: number | null }, [string]>(
              "SELECT plan_id, ended_at FROM agent_sessions WHERE id = ?",
            )
            .get(id),
      );
      expect(held).toEqual([
        { plan_id: null, ended_at: null },
        { plan_id: null, ended_at: null },
      ]);
    } finally {
      raw.close();
    }
  });

  test("pin: the upgraded store has a new store's tables and indexes, and opening it again changes nothing", async () => {
    const { handle, dbPath } = await upgradedSessionsStore();
    stopAndClose(handle);
    const upgraded = snapshot(dbPath);
    const upgradedIndexes = indexesOf(dbPath);

    const fresh = join(scratchDir(), "new.db");
    openAndClose(fresh);
    const sorted = (columns: Record<string, string[]>) =>
      Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
    expect(upgraded.userVersion).toBe(SCHEMA_VERSION);
    expect(sorted(upgraded.columns)).toEqual(sorted(snapshot(fresh).columns));
    expect(upgradedIndexes).toEqual(indexesOf(fresh));

    openAndClose(dbPath);
    expect(snapshot(dbPath)).toEqual(upgraded);
    expect(indexesOf(dbPath)).toEqual(upgradedIndexes);
  });
});
