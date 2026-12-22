// A store the build before agent sessions wrote opens on this build, keeps
// every row it had, gains every table a new store has, and from then on
// records sessions; a new store records them from the start.
//
// The old store is `tests/fixtures/store-before-agent-sessions.sql`: that
// build's own schema and a few real rows (a project, an orchestrator and a RED
// agent bound to an active cycle, a run), generated once through that build's
// `Store` and dumped. It is loaded into a scratch file under a fresh OS tmpdir;
// no live store is read. Nothing here names a table the sessions are kept in:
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
import { listSessions, readSession, startedSession } from "../helpers/agent-sessions.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-agent-sessions.sql");

/** The project the fixture holds. */
const AGED_KEY = "5e55107a-0000-4000-8000-00000000a6ed";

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

/** The old store, loaded from the fixture into a scratch file. */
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

/** Each table of a store this build creates, with its column names sorted. */
function newStoreTables(): Record<string, string[]> {
  const dbPath = join(scratchDir(), "new.db");
  const store = Store.open(dbPath);
  store.dispose();
  (store as unknown as { db: Database }).db.close();
  const columns = snapshot(dbPath).columns;
  return Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
}

describe("a store from the build before agent sessions", () => {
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
