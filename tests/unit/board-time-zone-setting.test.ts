// The board's time zone is configuration: `time_zone` in the `[server]` table
// of the board's own `crucible.toml` (the file beside its database), an IANA
// name. The board tells its pages which zone it reads in `GET /api/v2/health`,
// as `timeZone`; unset, or set to a name that is no time zone, it reads `UTC`.
//
// The zone decides only what the pages print. The API's answers and the times
// the store keeps are the same with the setting and without it.
//
// The board here is the in-process router (`createBoard`, no socket) over a
// ":memory:" store; its configuration directory is a scratch directory that
// `CRUCIBLE_DB` points at, restored after every test.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { Store } from "../../src/store.ts";
import { createBoard, type BoardHandle } from "../../src/server.ts";
import {
  bootInProcess,
  restoreServerLimitsFixture,
  serverConfigDir,
  writeRaw,
} from "../helpers/server-limits-fixture.ts";
import {
  SHIPPED_RELEASE,
  SHIPPED_RELEASE_SHIPPED_AT_MS,
  SHIPPED_RELEASE_TARGET_AT,
  seedShippedRelease,
} from "../helpers/shipped-release-fixture.ts";

const ORIGIN = "http://board.invalid";

afterEach(() => {
  setSystemTime();
  restoreServerLimitsFixture();
});

async function read(board: BoardHandle, route: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await board.fetch(new Request(`${ORIGIN}${route}`));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** A board whose own `crucible.toml` holds `serverTable` as its `[server]` table. */
function boardWithServerTable(serverTable: string): BoardHandle {
  const dir = serverConfigDir();
  writeRaw(dir, `[server]\n${serverTable}`);
  return bootInProcess();
}

describe("the board answers its time zone in GET /api/v2/health", () => {
  test("a board whose crucible.toml sets time_zone = \"Asia/Kolkata\" answers timeZone \"Asia/Kolkata\"", async () => {
    const board = boardWithServerTable('time_zone = "Asia/Kolkata"\n');
    const { status, body } = await read(board, "/api/v2/health");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.timeZone).toBe("Asia/Kolkata");
  });

  test("a zone west of UTC is answered as set: time_zone = \"America/Los_Angeles\"", async () => {
    const board = boardWithServerTable('time_zone = "America/Los_Angeles"\n');
    const { body } = await read(board, "/api/v2/health");
    expect(body.timeZone).toBe("America/Los_Angeles");
  });

  test("a [server] table with no time_zone answers timeZone \"UTC\"", async () => {
    const board = boardWithServerTable('host = "127.0.0.1"\n');
    const { body } = await read(board, "/api/v2/health");
    expect(body.timeZone).toBe("UTC");
  });

  test("a board with no crucible.toml at all answers timeZone \"UTC\"", async () => {
    serverConfigDir();
    const board = bootInProcess();
    const { status, body } = await read(board, "/api/v2/health");
    expect(status).toBe(200);
    expect(body.timeZone).toBe("UTC");
  });

  test.each([
    ["a name that is no time zone", 'time_zone = "Not/A_Zone"\n'],
    ["an empty name", 'time_zone = ""\n'],
    ["a number", "time_zone = 330\n"],
    ["a list", 'time_zone = ["Asia/Kolkata"]\n'],
  ])("%s: the board still answers, and reads timeZone \"UTC\"", async (_what, line) => {
    const board = boardWithServerTable(line);
    const { status, body } = await read(board, "/api/v2/health");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.timeZone).toBe("UTC");
  });
});

// ── The API's answers do not move with the zone ────────────────────────────

const READ_AT_MS = Date.UTC(2026, 11, 22, 9, 0);

describe("the zone changes no API answer and no stored time", () => {
  test("history, releases, release proposals, plans, the queue and the events read the same with time_zone = \"Asia/Kolkata\" as with none", async () => {
    const dir = serverConfigDir();
    const store = Store.open(":memory:");
    const key = seedShippedRelease(store);
    setSystemTime(READ_AT_MS);

    const routes = [
      `/api/v2/projects/${key}/history`,
      `/api/v2/projects/${key}/releases`,
      `/api/v2/projects/${key}/release-proposals`,
      `/api/v2/projects/${key}/plans`,
      `/api/v2/projects/${key}/queue`,
      `/api/v2/events?project=${key}`,
    ];
    const boardOf = (): BoardHandle =>
      createBoard({ store, storeResolution: { path: ":memory:", rule: "explicit" }, listener: () => null });

    writeRaw(dir, '[server]\nhost = "127.0.0.1"\n');
    const unset = boardOf();
    const before = await Promise.all(routes.map((route) => read(unset, route)));
    const unsetZone = (await read(unset, "/api/v2/health")).body.timeZone;

    writeRaw(dir, '[server]\nhost = "127.0.0.1"\ntime_zone = "Asia/Kolkata"\n');
    const zoned = boardOf();
    try {
      const after = await Promise.all(routes.map((route) => read(zoned, route)));
      const zonedZone = (await read(zoned, "/api/v2/health")).body.timeZone;

      for (const answer of before) expect(answer.status).toBe(200);
      expect(after).toEqual(before);

      // The stored instants are the ones written, in UTC seconds, never a local reading of them.
      const history = after[0]!.body as { releases: Array<{ labels: string[]; shippedAt?: number; targetAt?: number }> };
      const shipped = history.releases.filter((r) => r.labels.includes(SHIPPED_RELEASE));
      expect(shipped).toHaveLength(1);
      expect(shipped[0]!.shippedAt).toBe(SHIPPED_RELEASE_SHIPPED_AT_MS / 1000);
      expect(shipped[0]!.targetAt).toBe(SHIPPED_RELEASE_TARGET_AT);

      // Last, so the answers above are compared on today's code too: the two
      // boards really did read different zones.
      expect(unsetZone).toBe("UTC");
      expect(zonedZone).toBe("Asia/Kolkata");
    } finally {
      zoned.stop();
    }
  });
});
