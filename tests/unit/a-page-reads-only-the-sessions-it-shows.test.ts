// A page reads only the sessions it shows, in one request, however many the
// project holds. The sessions read takes three selections, each repeatable,
// and answers their union in the read's own shape, newest start first, each
// session once:
//
//   GET /api/v2/projects/<key>/sessions?newestOf=<agentId>&ofCycle=<cycleId>&ofCr=<cr>
//                                                  → 200 {ok, sessions, totalCount}
//
//   newestOf=<agentId>  the newest session of that agent, by its start: an
//                       agent id used again by a later agent never shows its
//                       older session in the newest one's place; an agent
//                       with no session adds none (an agent card);
//   ofCycle=<cycleId>   every session of that cycle (a cycle's row in
//                       Workflow, Now or History);
//   ofCr=<cr>           every session that names that CR and no cycle, its
//                       attribution `{scope: "cr", cr}` (a CR's work outside
//                       its cycles).
//
// A selection never adds a session it does not name, and a value that names
// nothing adds nothing. `ofCycle` is an integer as `cycleId` is, refused 400
// as the read refuses `cycleId`. The read's plain filters keep answering as
// they do (their own suite pins them).
//
// A session whose agent was pruned from the rail is still read by its cycle,
// as abandoned when nobody ended it.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the board reads too.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import {
  activeCycle,
  addProject,
  listSessions,
  liveAgent,
  reportSpend,
  setLiveness,
  startedSession,
} from "../helpers/agent-sessions.ts";
import type { SessionWire } from "../helpers/agent-sessions.ts";

/** 2026-12-24T08:00:00Z; the sessions below start a minute apart. */
const T0 = Date.UTC(2026, 11, 24, 8, 0, 0);
const MINUTE = 60_000;

/** Stale after 30 s, tombstoned after 60 s, pruned after 120 s. */
const WINDOW = { t1_ms: 30_000, t2_ms: 60_000, t3_ms: 120_000 };

interface Board {
  key: string;
  alphaCycle: number;
  betaCycle: number;
  gammaCycle: number;
  /** red-1, RED, on ALPHA-1's cycle: red-1's older session. */
  a1: string;
  /** green-1, GREEN, on ALPHA-1's cycle. */
  a2: string;
  /** red-1 again, RED, on BETA-2's cycle: red-1's newest session. */
  b1: string;
  /** gap-alpha, VERIFY, naming ALPHA-1 and no cycle. */
  g1: string;
  /** gap-beta, VERIFY, naming BETA-2 and no cycle. */
  g2: string;
  /** gap-gamma, VERIFY, naming GAMMA-3 and no cycle. */
  g3: string;
  /** red-3, RED, on GAMMA-3's cycle. */
  c1: string;
  /** mainline, ORCHESTRATOR, naming neither. */
  m: string;
}

let handle: BoardHandle | undefined;
let board: Board;

beforeEach(async () => {
  handle = bootInProcess();
  const h = handle;
  const key = addProject(h);
  const alphaCycle = activeCycle(h, key, "ALPHA-1").cycleId;
  const betaCycle = activeCycle(h, key, "BETA-2").cycleId;
  const gammaCycle = activeCycle(h, key, "GAMMA-3").cycleId;
  const at = (n: number): number => T0 + n * MINUTE;
  // Started out of time order, so the read's order is its own.
  const g2 = await startedSession(h, { projectKey: key, agentId: "gap-beta", role: "VERIFY", cr: "BETA-2", startedAt: at(5) });
  const a1 = await startedSession(h, { projectKey: key, agentId: "red-1", role: "RED", cycleId: alphaCycle, startedAt: at(1) });
  const m = await startedSession(h, { projectKey: key, agentId: "mainline", role: "ORCHESTRATOR", actor: "orchestrator", startedAt: at(8) });
  const a2 = await startedSession(h, { projectKey: key, agentId: "green-1", role: "GREEN", cycleId: alphaCycle, startedAt: at(2) });
  const g1 = await startedSession(h, { projectKey: key, agentId: "gap-alpha", role: "VERIFY", cr: "ALPHA-1", startedAt: at(4) });
  const b1 = await startedSession(h, { projectKey: key, agentId: "red-1", role: "RED", cycleId: betaCycle, startedAt: at(3) });
  const c1 = await startedSession(h, { projectKey: key, agentId: "red-3", role: "RED", cycleId: gammaCycle, startedAt: at(7) });
  const g3 = await startedSession(h, { projectKey: key, agentId: "gap-gamma", role: "VERIFY", cr: "GAMMA-3", startedAt: at(6) });
  board = { key, alphaCycle, betaCycle, gammaCycle, a1, a2, b1, g1, g2, g3, c1, m };
});

afterEach(() => {
  setSystemTime();
  handle?.stop();
  handle = undefined;
  restoreServerLimitsFixture();
});

/** The query of `pairs`, each value encoded; a name may repeat. */
function query(pairs: Array<[string, string | number]>): string {
  return pairs.map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`).join("&");
}

/** The ids the sessions read answers for `pairs`, in its order. */
async function idsOf(pairs: Array<[string, string | number]>, h = handle!, key = board.key): Promise<string[]> {
  return (await listSessions(h, key, query(pairs))).map((session) => session.id);
}

describe("the newest session of each of several agents", () => {
  test("is read in one request, newest start first, and an agent's older session never shows", async () => {
    const ids = await idsOf([
      ["newestOf", "red-1"],
      ["newestOf", "gap-alpha"],
      ["newestOf", "mainline"],
    ]);
    expect(ids).toEqual([board.m, board.g1, board.b1]);
    expect(ids).not.toContain(board.a1);
  });

  test("leaves out an agent with no session, and answers nothing when none of them has one", async () => {
    expect(await idsOf([["newestOf", "nobody"], ["newestOf", "red-3"]])).toEqual([board.c1]);
    expect(await idsOf([["newestOf", "nobody"]])).toEqual([]);
  });

  test("of an agent id used again is the one with the newest start, not the one reported last", async () => {
    const h = handle!;
    const key = board.key;
    const later = await startedSession(h, {
      projectKey: key,
      agentId: "fix-1",
      role: "FIX",
      cycleId: board.alphaCycle,
      startedAt: T0 + 20 * MINUTE,
    });
    // A session of the same id reported after it, but started before it.
    const earlier = await startedSession(h, {
      projectKey: key,
      agentId: "fix-1",
      role: "FIX",
      cycleId: board.betaCycle,
      startedAt: T0 + 10 * MINUTE,
    });

    expect(await idsOf([["newestOf", "fix-1"]])).toEqual([later]);
    expect(await idsOf([["newestOf", "fix-1"]])).not.toContain(earlier);

    // A still later agent under the same id takes the card from it.
    const latest = await startedSession(h, {
      projectKey: key,
      agentId: "fix-1",
      role: "FIX",
      cycleId: board.gammaCycle,
      startedAt: T0 + 30 * MINUTE,
    });
    expect(await idsOf([["newestOf", "fix-1"]])).toEqual([latest]);
  });
});

describe("the sessions of several cycles", () => {
  test("are read in one request, every session of each, and none of another cycle or of no cycle", async () => {
    expect(await idsOf([["ofCycle", board.alphaCycle], ["ofCycle", board.gammaCycle]])).toEqual([
      board.c1,
      board.a2,
      board.a1,
    ]);
    expect(await idsOf([["ofCycle", board.betaCycle]])).toEqual([board.b1]);
  });

  test("a cycle the project does not hold adds nothing", async () => {
    expect(await idsOf([["ofCycle", 987654321]])).toEqual([]);
    expect(await idsOf([["ofCycle", 987654321], ["ofCycle", board.betaCycle]])).toEqual([board.b1]);
  });

  test("a cycle id that is not an integer is refused 400, as the read refuses one by cycleId", async () => {
    const res = await send(handle!, `/api/v2/projects/${board.key}/sessions?ofCycle=abc`);
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error).toBe('ofCycle must be an integer cycle id (got "abc")');
    expect(body).not.toHaveProperty("sessions");
  });
});

describe("the sessions of several CRs that name no cycle", () => {
  test("are read in one request, and a session on one of the CR's cycles is not among them", async () => {
    const sessions = await listSessions(handle!, board.key, query([["ofCr", "ALPHA-1"], ["ofCr", "GAMMA-3"]]));
    expect(sessions.map((session) => session.id)).toEqual([board.g3, board.g1]);
    expect(sessions.map((session) => session.attribution)).toEqual([
      { scope: "cr", cr: "GAMMA-3" },
      { scope: "cr", cr: "ALPHA-1" },
    ]);
  });

  test("a CR with no session outside its cycles adds nothing", async () => {
    expect(await idsOf([["ofCr", "NOWHERE-9"]])).toEqual([]);
    const plain = await startedSession(handle!, {
      projectKey: board.key,
      agentId: "red-4",
      role: "RED",
      cycleId: activeCycle(handle!, board.key, "DELTA-4").cycleId,
      startedAt: T0 + 9 * MINUTE,
    });
    expect(await idsOf([["ofCr", "DELTA-4"]])).toEqual([]);
    expect(await idsOf([["ofCr", "DELTA-4"]])).not.toContain(plain);
  });
});

describe("one request for what one surface shows", () => {
  test("a cycle and its CR's work outside it come back together, newest start first", async () => {
    expect(await idsOf([["ofCycle", board.alphaCycle], ["ofCr", "ALPHA-1"]])).toEqual([board.g1, board.a2, board.a1]);
  });

  test("a session two selections name is answered once, and the count is the sessions answered", async () => {
    const body = (await (
      await send(handle!, `/api/v2/projects/${board.key}/sessions?${query([["ofCycle", board.alphaCycle], ["newestOf", "green-1"]])}`)
    ).json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect((body.sessions as SessionWire[]).map((session) => session.id)).toEqual([board.a2, board.a1]);
    expect(body.totalCount).toBe(2);
  });

  test("every selection together answers each session it names and no other", async () => {
    const ids = await idsOf([
      ["newestOf", "mainline"],
      ["ofCycle", board.gammaCycle],
      ["ofCr", "BETA-2"],
    ]);
    expect(ids).toEqual([board.m, board.c1, board.g2]);
  });

  test("each session is answered as the project's plain read answers it", async () => {
    const all = await listSessions(handle!, board.key);
    const byId = new Map(all.map((session) => [session.id, session]));
    const selected = await listSessions(
      handle!,
      board.key,
      query([["newestOf", "red-1"], ["ofCycle", board.alphaCycle], ["ofCr", "GAMMA-3"]]),
    );
    expect(selected.map((session) => session.id)).toEqual([board.g3, board.b1, board.a2, board.a1]);
    for (const session of selected) expect(session, session.id).toEqual(byId.get(session.id)!);
  });

  test("leaves out another project's sessions of the same agent and CR", async () => {
    const other = addProject(handle!, "other-subject");
    const foreignCycle = activeCycle(handle!, other, "ALPHA-1").cycleId;
    const foreign = await startedSession(handle!, {
      projectKey: other,
      agentId: "red-1",
      role: "RED",
      cycleId: foreignCycle,
      startedAt: T0 + 40 * MINUTE,
    });
    const foreignGap = await startedSession(handle!, {
      projectKey: other,
      agentId: "gap-alpha",
      role: "VERIFY",
      cr: "ALPHA-1",
      startedAt: T0 + 41 * MINUTE,
    });

    expect(await idsOf([["newestOf", "red-1"], ["ofCr", "ALPHA-1"]])).toEqual([board.g1, board.b1]);
    expect(await idsOf([["newestOf", "red-1"], ["ofCr", "ALPHA-1"]], handle!, other)).toEqual([foreignGap, foreign]);
  });
});

describe("a session whose agent was pruned from the rail", () => {
  test("is still read by its cycle, as abandoned, with its last spend and when that was reported", async () => {
    serverConfigDir();
    setSystemTime(new Date(T0));
    const h = bootInProcess();
    const key = addProject(h, "pruned-subject");
    try {
      await setLiveness(h, key, WINDOW);
      const crashed = activeCycle(h, key, "CRASH-1").cycleId;
      const elsewhere = activeCycle(h, key, "OTHER-2").cycleId;
      const id = await startedSession(h, { projectKey: key, agentId: "crash-red", role: "RED", cycleId: crashed, startedAt: T0 });
      await startedSession(h, { projectKey: key, agentId: "other-red", role: "RED", cycleId: elsewhere, startedAt: T0 });
      const spend = { tokens: { input: 4_200, output: 910 }, contextTokens: 18_000, costUsd: 0.42 };
      const spentAt = T0 + 5_000;
      setSystemTime(new Date(spentAt));
      expect((await reportSpend(h, { projectKey: key, session: id, spend })).status).toBe(200);

      setSystemTime(new Date(spentAt + WINDOW.t3_ms + 1_000));
      expect(await liveAgent(h, key, "crash-red")).toBeUndefined();

      const sessions = await listSessions(h, key, query([["ofCycle", crashed]]));
      expect(sessions.map((session) => session.id)).toEqual([id]);
      const [session] = sessions;
      expect(session!.status).toBe("abandoned");
      expect(session!.lastSeen).toBe(spentAt);
      expect(session!.spend).toEqual(spend);
      expect(session).not.toHaveProperty("endState");
      expect(session).not.toHaveProperty("endedAt");
      expect(session!.attribution).toEqual({ scope: "cycle", cycleId: crashed, cr: "CRASH-1" });
    } finally {
      h.stop();
    }
  });
});
