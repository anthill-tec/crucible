// A store the build before agent sessions wrote opens on this build, keeps
// every row it had, gains every table a new store has, and from then on
// records sessions, their states and their telemetry; a new store records
// them from the start. A store the build that first kept sessions wrote does
// the same: its sessions stand, and take state reports and telemetry.
//
// The old stores are `tests/fixtures/store-before-agent-sessions.sql` (a
// project, an orchestrator and a RED agent bound to an active cycle, a run)
// and `tests/fixtures/store-with-agent-sessions.sql` (the same, with an ended
// VERIFY session and an open RED session with its spend): each that build's
// own schema and a few real rows, generated once through that build's `Store`
// and dumped. Each is loaded into a scratch file under a fresh OS tmpdir; no
// live store is read. Nothing here names a table the sessions are kept in:
// the gained schema is compared with a new store's, and the sessions are
// proved through their routes.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess, getJson } from "../helpers/run-stream-harness.ts";
import { listSessions, readSession, reportState, startedSession } from "../helpers/agent-sessions.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-agent-sessions.sql");

/** The project the fixture holds. */
const AGED_KEY = "5e55107a-0000-4000-8000-00000000a6ed";

const BUILT_FIXTURE = join(import.meta.dir, "../fixtures/store-with-agent-sessions.sql");

/** The project, and its two sessions, the store with sessions holds. */
const BUILT_KEY = "5e55107a-0000-4000-8000-0000000b1278";
const BUILT_ENDED = "ses-337fe376-24e4-49e8-aa1f-fc791f5d18f3";
const BUILT_OPEN = "ses-d5e7631f-18d7-4b58-8f3c-2a4a84a48434";

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-sessions-"));
  scratchDirs.push(dir);
  return dir;
}

/** An old store, loaded from its fixture into a scratch file. */
function agedStore(fixture = FIXTURE): string {
  const dbPath = join(scratchDir(), "aged.db");
  const raw = new Database(dbPath);
  try {
    raw.exec(readFileSync(fixture, "utf8"));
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

/** Each table of a store this build creates, with its column names sorted. */
function newStoreTables(): Record<string, string[]> {
  const dbPath = join(scratchDir(), "new.db");
  const store = Store.open(dbPath);
  store.dispose();
  (store as unknown as { db: Database }).db.close();
  const columns = snapshot(dbPath).columns;
  return Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
}

/** The old store at `dbPath`, opened by this build: every row it had kept, at this build's version and tables. */
function expectUpgradedKeepingEveryRow(dbPath: string, before: Snapshot): void {
  const store = Store.open(dbPath);
  store.dispose();
  (store as unknown as { db: Database }).db.close();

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
}

describe("a store from the build before agent sessions", () => {
  test("once opened, takes a session's state report and gives its telemetry", async () => {
    const h = bootInProcess(agedStore());
    handles.push(h);
    const id = await startedSession(h, { projectKey: AGED_KEY, agentId: "aged-orchestrator", role: "ORCHESTRATOR" });

    const res = await reportState(h, { projectKey: AGED_KEY, session: id, state: "blocked", message: "waiting on the user" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const session = await readSession(h, AGED_KEY, id);
    expect(session.latestState?.state).toBe("blocked");
    expect(session.latestState?.message).toBe("waiting on the user");
    expect(session.telemetry?.map((entry) => entry.kind)).toEqual(["state"]);
  });

  test("opens with every row it had, at this build's schema version, holding every table a new store holds", () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.projects!.length).toBe(1);
    expect(before.rows.agents!.length).toBe(2);

    const store = Store.open(dbPath);
    store.dispose();
    (store as unknown as { db: Database }).db.close();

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
  });

  test("once opened, records a session for its own project and cycle and reads it back", async () => {
    const h = bootInProcess(agedStore());
    handles.push(h);
    const plans = await getJson(h, `/api/v2/projects/${AGED_KEY}/plans`);
    const plan = (plans.plans as Array<{ cr: string; cycles: Array<{ id: number; status: string }> }>)[0]!;
    const cycleId = plan.cycles.find((cycle) => cycle.status === "active")!.id;

    const id = await startedSession(h, {
      projectKey: AGED_KEY,
      agentId: "aged-red",
      role: "RED",
      model: "claude-opus-4-5",
      cycleId,
    });

    const session = await readSession(h, AGED_KEY, id);
    expect(session.agentId).toBe("aged-red");
    expect(session.model).toBe("claude-opus-4-5");
    expect(session.attribution).toEqual({ scope: "cycle", cycleId, cr: plan.cr });
    expect((await listSessions(h, AGED_KEY)).map((entry) => entry.id)).toEqual([id]);
  });
});

describe("a store from the build that first kept agent sessions", () => {
  test("opens with every row it had, its sessions included, at this build's schema version, holding every table a new store holds", () => {
    const dbPath = agedStore(BUILT_FIXTURE);
    const before = snapshot(dbPath);
    expect(before.rows.projects!.length).toBe(1);
    expect(Object.values(before.rows).some((rows) => rows.some((row) => row.includes(BUILT_OPEN)))).toBe(true);

    expectUpgradedKeepingEveryRow(dbPath, before);
  });

  test("once opened, its sessions read as they were, and its open session takes a state report and gives its telemetry", async () => {
    const h = bootInProcess(agedStore(BUILT_FIXTURE));
    handles.push(h);

    const ended = await readSession(h, BUILT_KEY, BUILT_ENDED);
    expect(ended.agentId).toBe("built-verify");
    expect(ended.endState).toBe("done");
    expect(ended.verdict).toBe("PASS");
    expect(ended.acsMet).toBe(3);
    expect(ended.status).toBe("ended");
    expect(ended.telemetry).toEqual([]);
    const before = await readSession(h, BUILT_KEY, BUILT_OPEN);
    expect(before.spend).toEqual({ tokens: { input: 1_500, output: 420 }, costUsd: 0.31 });

    const res = await reportState(h, { projectKey: BUILT_KEY, agentId: "built-red", state: "working", message: "after the upgrade" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.session).toBe(BUILT_OPEN);
    const open = await readSession(h, BUILT_KEY, BUILT_OPEN);
    expect(open.status).toBe("open");
    expect(open.spend).toEqual({ tokens: { input: 1_500, output: 420 }, costUsd: 0.31 });
    expect(open.latestState?.message).toBe("after the upgrade");
    expect(open.telemetry?.map((entry) => entry.kind)).toEqual(["state"]);
  });
});

describe("a new store", () => {
  test("records a session from the start", async () => {
    const h = bootInProcess(join(scratchDir(), "fresh.db"));
    handles.push(h);
    const key = crypto.randomUUID();
    h.store.addProject({ key, name: "fresh", type: "backend", sutRoot: "/tmp/fresh" });

    const id = await startedSession(h, { projectKey: key, agentId: "first", role: "ORCHESTRATOR" });

    expect((await listSessions(h, key)).map((entry) => entry.id)).toEqual([id]);
  });
});
