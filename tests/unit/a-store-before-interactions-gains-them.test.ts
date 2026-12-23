// A store the build before interactions wrote opens on this build, keeps
// every row it had, and gains every table, column and index a new store has.
// Its sessions read no dispatcher; from then on a session keeps who dispatched
// it, the project records its orchestrator's events, and the board files
// Sandesh's messages, which the project reads once its metadata maps it. A
// second open changes nothing.
//
// The old store is `tests/fixtures/store-before-interactions.sql`: a project,
// an orchestrator's live row, CR `AGED-IX-1` whose plan holds an active cycle,
// a RED session on that cycle that reported its state and spend and ended
// done, a session naming only CR `AGED-IX-2` that reported a state, an open
// orchestrator's session and one run. It is that build's own schema and rows,
// generated once through that build's `Store` and dumped, and is loaded into a
// scratch file under a fresh OS tmpdir; no live store is read. Nothing here
// names where the new facts are kept: the gained schema is compared with a new
// store's, and the facts are proved through their routes.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { SCHEMA_VERSION, Store } from "../../src/store.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { listSessions, readSession, startedSession } from "../helpers/agent-sessions.ts";
import { readEvents, recordedEvent } from "../helpers/orchestrator-events.ts";
import { SANDESH_STORE, filedMessage, readMessages, sandeshMetadata, sandeshRecord } from "../helpers/sandesh-messages.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-interactions.sql");

/** The project the fixture holds. */
const AGED_KEY = "d15a7c40-0000-4000-8000-0000000e7e00";

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-before-interactions-"));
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

/** A schema object's name read from `sqlite_master`, admitted only as a plain identifier and quoted. */
function identifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`unexpected schema name: ${name}`);
  return `"${name}"`;
}

interface Snapshot {
  userVersion: number;
  /** Each table's column names, in order. */
  columns: Record<string, string[]>;
  /** Each named index: its table, its columns in order, and whether it is unique or partial. */
  indexes: Record<string, string>;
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
    const indexes: Record<string, string> = {};
    for (const table of tables) {
      columns[table] = raw
        .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?) ORDER BY cid")
        .all(table)
        .map((column) => column.name);
      const over = columnsOf?.[table] ?? columns[table]!;
      rows[table] = raw
        .query<Record<string, unknown>, []>("SELECT * FROM " + identifier(table))
        .all()
        .map((row) => JSON.stringify(over.map((column) => row[column])))
        .sort();
      const listed = raw
        .query<{ name: string; unique: number; partial: number }, [string]>(
          "SELECT name, \"unique\", partial FROM pragma_index_list(?)",
        )
        .all(table)
        .filter((index) => !index.name.startsWith("sqlite_autoindex_"));
      for (const index of listed) {
        const on = raw
          .query<{ name: string | null }, [string]>("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
          .all(index.name)
          .map((column) => column.name ?? "<expression>");
        indexes[index.name] = JSON.stringify({ table, on, unique: index.unique, partial: index.partial });
      }
    }
    return { userVersion, columns, indexes, rows };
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

/** Each table's column names sorted. */
function sortedColumns(columns: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(columns).map(([table, names]) => [table, [...names].sort()]));
}

/** A store this build creates, read raw. */
function newStore(): Snapshot {
  const dbPath = join(scratchDir(), "new.db");
  openAndClose(dbPath);
  return snapshot(dbPath);
}

function boot(dbPath: string): BoardHandle {
  const handle = bootInProcess(dbPath);
  handles.push(handle);
  return handle;
}

describe("a store from the build before interactions", () => {
  test("opens keeping every row, gains a new store's tables and indexes, a second open changes nothing, and then records dispatchers, events and messages", async () => {
    const dbPath = agedStore();
    const before = snapshot(dbPath);
    expect(before.rows.agent_sessions!.length).toBe(3);

    openAndClose(dbPath);
    const after = snapshot(dbPath, before.columns);
    expect(after.userVersion).toBe(SCHEMA_VERSION);
    for (const table of Object.keys(before.rows)) {
      expect(after.rows[table], table).toEqual(before.rows[table]!);
    }
    const fresh = newStore();
    expect(sortedColumns(after.columns)).toEqual(sortedColumns(fresh.columns));
    expect(after.indexes).toEqual(fresh.indexes);

    const opened = snapshot(dbPath);
    openAndClose(dbPath);
    expect(snapshot(dbPath)).toEqual(opened);

    // Once opened, its sessions read no dispatcher, a new session keeps the
    // one it names, and an event is recorded and read back.
    const board = boot(dbPath);

    const aged = await listSessions(board, AGED_KEY);
    expect(aged.map((session) => session.agentId).sort()).toEqual(["aged-gap", "aged-red", "orchestrator-1"]);
    for (const session of aged) expect(session, session.agentId).not.toHaveProperty("dispatchedBy");

    const id = await startedSession(board, {
      projectKey: AGED_KEY,
      agentId: "aged-green",
      role: "GREEN",
      cr: "AGED-IX-1",
      dispatchedBy: "orchestrator-1",
    });
    expect((await readSession(board, AGED_KEY, id)).dispatchedBy).toBe("orchestrator-1");

    const eventId = await recordedEvent(board, {
      projectKey: AGED_KEY,
      type: "ruling asked",
      reporter: "orchestrator-1",
      text: "after the upgrade",
      cr: "AGED-IX-2",
      at: 1_000,
    });
    expect((await readEvents(board, AGED_KEY)).events).toEqual([
      { id: eventId, type: "ruling asked", reporter: "orchestrator-1", text: "after the upgrade", at: 1_000, cr: "AGED-IX-2" },
    ]);

    // A Sandesh message is filed, and the project reads it once its metadata maps it.
    await filedMessage(board, sandeshRecord());
    expect((await readMessages(board, AGED_KEY)).messages).toEqual([]);
    board.store.applyProjectMetadata(AGED_KEY, {
      set: sandeshMetadata("Crucible", "Mainline - Crucible", "orchestrator-1"),
      unset: [],
    });
    const messages = (await readMessages(board, AGED_KEY)).messages;
    expect(messages.map((message) => [message.store, message.id])).toEqual([[SANDESH_STORE, 1890]]);
    expect(messages[0]!.recipients).toEqual([
      {
        address: "Mainline - Crucible",
        project: "Crucible",
        role: "to",
        external: false,
        projectKey: AGED_KEY,
        orchestrator: "orchestrator-1",
      },
    ]);
  });
});

describe("a new store", () => {
  test("records a session's dispatcher, an orchestrator's event and a Sandesh message from the start", async () => {
    const board = boot(join(scratchDir(), "fresh.db"));
    const key = crypto.randomUUID();
    board.store.addProject({ key, name: "fresh", type: "backend", sutRoot: "/tmp/fresh" });

    const id = await startedSession(board, { projectKey: key, agentId: "first", role: "RED", dispatchedBy: "mainline" });
    expect((await readSession(board, key, id)).dispatchedBy).toBe("mainline");
    const eventId = await recordedEvent(board, { projectKey: key, type: "t", reporter: "mainline", text: "x", at: 5 });
    expect((await readEvents(board, key)).events).toEqual([{ id: eventId, type: "t", reporter: "mainline", text: "x", at: 5 }]);
    board.store.applyProjectMetadata(key, { set: { SANDESH_PROJECT: "Crucible" }, unset: [] });
    await filedMessage(board, sandeshRecord());
    expect((await readMessages(board, key)).messages.map((message) => message.id)).toEqual([1890]);
  });
});
