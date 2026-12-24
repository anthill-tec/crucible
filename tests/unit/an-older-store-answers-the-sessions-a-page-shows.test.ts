// A store an earlier build wrote opens on this build keeping every session it
// held, and answers the reads a page makes of only the sessions it shows: the
// newest session of each of several agents, the sessions of a cycle, and the
// sessions of a CR that name no cycle (the selections the sessions read takes:
// `newestOf`, `ofCycle`, `ofCr`). Whatever those reads need of the store, an
// older one gains it on opening.
//
// The old store is `tests/fixtures/store-before-interactions.sql`: CR
// `AGED-IX-1` whose plan holds active cycle 1, a RED session `aged-red` on
// that cycle, a session `aged-gap` naming only CR `AGED-IX-2`, and an open
// orchestrator's session `orchestrator-1`. It is that build's own schema and
// rows, loaded into a scratch file under a fresh OS tmpdir; no live store is
// read. Nothing here names where the store keeps anything: the facts are
// proved through the route.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import { listSessions } from "../helpers/agent-sessions.ts";

const FIXTURE = join(import.meta.dir, "../fixtures/store-before-interactions.sql");

/** The project the fixture holds. */
const AGED_KEY = "d15a7c40-0000-4000-8000-0000000e7e00";

/** The sessions the fixture holds. */
const AGED_RED = "ses-1031ccec-b287-4150-9648-3b00928790c6";
const AGED_GAP = "ses-6a8af7c6-d71a-4d96-8585-d11d3afbda59";
const AGED_ORCH = "ses-0ceedf95-178c-43fb-86e7-dd3459be46d1";

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

/** The old store, loaded from its fixture into a scratch file. */
function agedStore(): string {
  const dir = mkdtempSync(join(tmpdir(), "older-store-session-reads-"));
  scratchDirs.push(dir);
  const dbPath = join(dir, "aged.db");
  const raw = new Database(dbPath);
  try {
    raw.exec(readFileSync(FIXTURE, "utf8"));
  } finally {
    raw.close();
  }
  return dbPath;
}

function boot(dbPath: string): BoardHandle {
  const handle = bootInProcess(dbPath);
  handles.push(handle);
  return handle;
}

async function idsOf(h: BoardHandle, query: string): Promise<string[]> {
  return (await listSessions(h, AGED_KEY, query)).map((session) => session.id);
}

describe("a store from an earlier build", () => {
  test("keeps every session it held, and answers the newest of each agent, a cycle's, and a CR's outside its cycles", async () => {
    const h = boot(agedStore());

    expect((await idsOf(h, "")).sort()).toEqual([AGED_RED, AGED_GAP, AGED_ORCH].sort());

    expect(await idsOf(h, "newestOf=aged-gap")).toEqual([AGED_GAP]);
    expect((await idsOf(h, "newestOf=aged-red&newestOf=orchestrator-1")).sort()).toEqual([AGED_RED, AGED_ORCH].sort());
    expect(await idsOf(h, "ofCycle=1")).toEqual([AGED_RED]);
    expect(await idsOf(h, "ofCr=AGED-IX-2")).toEqual([AGED_GAP]);
    // AGED-IX-1's only session is on its cycle.
    expect(await idsOf(h, "ofCr=AGED-IX-1")).toEqual([]);
  });

  test("opened twice answers the same selections, every session still held", async () => {
    const dbPath = agedStore();
    const first = boot(dbPath);
    const before = await idsOf(first, "ofCycle=1&ofCr=AGED-IX-2");
    first.stop();
    handles.pop();

    const second = boot(dbPath);
    expect((await idsOf(second, "")).sort()).toEqual([AGED_RED, AGED_GAP, AGED_ORCH].sort());
    expect(await idsOf(second, "ofCycle=1&ofCr=AGED-IX-2")).toEqual(before);
    expect(before.sort()).toEqual([AGED_RED, AGED_GAP].sort());
  });
});
