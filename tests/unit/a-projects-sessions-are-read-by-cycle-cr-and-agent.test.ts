// The sessions read: a project's sessions, newest first, filtered by cycle, by
// CR and by agent, the filters combined, and one session by its id. By CR
// includes the sessions of that CR's cycles. An unknown filter value answers
// an empty list, and an unknown session id a 404.
//
// Every board runs in process on a ":memory:" store.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  activeCycle,
  addProject,
  listSessions,
  readSession,
  readSessionStatus,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-22T08:00:00Z; each session below starts a minute after the last. */
const T0 = Date.UTC(2026, 11, 22, 8, 0, 0);
const MINUTE = 60_000;

interface Board {
  key: string;
  alphaCycle: number;
  betaCycle: number;
  /** alpha-red, RED, on ALPHA-1's cycle. */
  s1: string;
  /** gap-alpha, VERIFY, naming only ALPHA-1. */
  s2: string;
  /** mainline, ORCHESTRATOR, naming neither. */
  s3: string;
  /** beta-red, RED, on BETA-2's cycle. */
  s4: string;
  /** alpha-green, GREEN, on ALPHA-1's cycle. */
  s5: string;
}

let handle: BoardHandle | undefined;
let board: Board;

beforeEach(async () => {
  handle = bootInProcess();
  const h = handle;
  const key = addProject(h);
  const alphaCycle = activeCycle(h, key, "ALPHA-1").cycleId;
  const betaCycle = activeCycle(h, key, "BETA-2").cycleId;
  const at = (n: number): number => T0 + n * MINUTE;
  // Started out of time order, so the read's order is its own.
  const s4 = await startedSession(h, { projectKey: key, agentId: "beta-red", role: "RED", cycleId: betaCycle, startedAt: at(4) });
  const s1 = await startedSession(h, { projectKey: key, agentId: "alpha-red", role: "RED", cycleId: alphaCycle, startedAt: at(1) });
  const s3 = await startedSession(h, { projectKey: key, agentId: "mainline", role: "ORCHESTRATOR", actor: "orchestrator", startedAt: at(3) });
  const s2 = await startedSession(h, { projectKey: key, agentId: "gap-alpha", role: "VERIFY", cr: "ALPHA-1", startedAt: at(2) });
  const s5 = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", cycleId: alphaCycle, startedAt: at(5) });
  board = { key, alphaCycle, betaCycle, s1, s2, s3, s4, s5 };
});

afterEach(() => {
  handle?.stop();
  handle = undefined;
});

async function idsOf(query = ""): Promise<string[]> {
  return (await listSessions(handle!, board.key, query)).map((session) => session.id);
}

describe("a project's sessions", () => {
  test("are read newest first", async () => {
    expect(await idsOf()).toEqual([board.s5, board.s4, board.s3, board.s2, board.s1]);
  });

  test("leave out another project's sessions", async () => {
    const other = addProject(handle!, "other-subject");
    const foreign = await startedSession(handle!, { projectKey: other, agentId: "alpha-red", role: "ORCHESTRATOR" });

    expect(await idsOf()).not.toContain(foreign);
    expect(await idsOf()).toEqual([board.s5, board.s4, board.s3, board.s2, board.s1]);
    expect((await listSessions(handle!, other)).map((session) => session.id)).toEqual([foreign]);
  });

  test("filtered by cycle are that cycle's sessions only", async () => {
    expect(await idsOf(`cycleId=${board.alphaCycle}`)).toEqual([board.s5, board.s1]);
    expect(await idsOf(`cycleId=${board.betaCycle}`)).toEqual([board.s4]);
  });

  test("filtered by CR include the sessions of that CR's cycles beside those naming the CR alone", async () => {
    expect(await idsOf("cr=ALPHA-1")).toEqual([board.s5, board.s2, board.s1]);
    expect(await idsOf("cr=BETA-2")).toEqual([board.s4]);
  });

  test("filtered by agent are that agent's sessions only", async () => {
    expect(await idsOf("agentId=beta-red")).toEqual([board.s4]);
    expect(await idsOf("agentId=mainline")).toEqual([board.s3]);
  });

  test("filters combine", async () => {
    expect(await idsOf("cr=ALPHA-1&agentId=gap-alpha")).toEqual([board.s2]);
    expect(await idsOf(`cycleId=${board.alphaCycle}&agentId=alpha-green`)).toEqual([board.s5]);
    expect(await idsOf(`cycleId=${board.alphaCycle}&agentId=beta-red`)).toEqual([]);
    expect(await idsOf(`cr=BETA-2&cycleId=${board.alphaCycle}`)).toEqual([]);
  });

  test("an unknown filter value answers an empty list", async () => {
    expect(await idsOf("cycleId=987654321")).toEqual([]);
    expect(await idsOf("cr=NOWHERE-9")).toEqual([]);
    expect(await idsOf("agentId=nobody")).toEqual([]);
  });
});

describe("one session by its id", () => {
  test("is the session the list holds, with its telemetry added", async () => {
    const listed = (await listSessions(handle!, board.key, "agentId=gap-alpha"))[0];
    const read = await readSession(handle!, board.key, board.s2);
    // With no reports, its count is 0, nothing older remains and no next page is named.
    const { telemetry, telemetryCount, ...entry } = read;
    expect(telemetry).toEqual([]);
    expect(telemetryCount).toBe(0);
    expect(read).not.toHaveProperty("telemetryNext");
    expect(entry).toEqual(listed!);
    expect(listed).not.toHaveProperty("telemetry");
    expect(listed).not.toHaveProperty("telemetryCount");
    expect(read.id).toBe(board.s2);
    expect(read.agentId).toBe("gap-alpha");
    expect(read.role).toBe("VERIFY");
    expect(read.startedAt).toBe(T0 + 2 * MINUTE);
    expect(read.attribution).toEqual({ scope: "cr", cr: "ALPHA-1" });
  });

  test("an id the project does not hold answers 404", async () => {
    expect(await readSessionStatus(handle!, board.key, board.s1)).toBe(200);
    expect(await readSessionStatus(handle!, board.key, "no-such-session")).toBe(404);
  });

  test("another project's session is not read through this project", async () => {
    const other = addProject(handle!, "other-subject");
    expect(await readSessionStatus(handle!, board.key, board.s2)).toBe(200);
    expect(await readSessionStatus(handle!, other, board.s2)).toBe(404);
  });
});
