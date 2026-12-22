// An open session silent for its project's tombstone time reads `abandoned`,
// with its last spend and the time of its last sign of life. No end is
// stored: it is a reading, not an end.
//
// - Silence counts from the latest of the session's own reports and anything
//   its agent did on the board: a run, a gate, a registration, a heartbeat.
// - The reading holds after the agent's live row is unregistered or pruned,
//   and after a restart; the project's own liveness setting moves it.
// - A later report on the session, or its agent's activity, brings it back as
//   open; a later end is stored as reported; a reported end always stands.
// - An orchestrator's session is never abandoned for silence, whether its role
//   or its actor kind says so.
// - An agent starting a new session ends its earlier open one: as `abandoned`
//   at its last sign of life when it already reads so, else as `unknown` at
//   the new start.
//
// Every board runs in process; a restart reopens a store file under a fresh OS
// tmpdir. The server's configuration directory is an empty scratch one. The
// clock is fixed with bun:test's `setSystemTime`, which the board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";
import {
  activeCycle,
  addProject,
  endSession,
  listSessions,
  liveAgent,
  readSession,
  reportSpend,
  reportState,
  setLiveness,
  startedSession,
} from "../helpers/agent-sessions.ts";
import type { SessionWire } from "../helpers/agent-sessions.ts";

/** 2026-12-23T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 23, 9, 0, 0);

/** Stale after 30 s, tombstoned after 60 s, pruned after 120 s. */
const WINDOW = { t1_ms: 30_000, t2_ms: 60_000, t3_ms: 120_000 };

const SPEND = {
  tokens: { input: 3_100, output: 780, cacheRead: 64_000, cacheCreation: 2_500, thinking: 450 },
  contextTokens: 17_500,
  costUsd: 0.66,
};

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
  restoreServerLimitsFixture();
});

function boot(dbPath = ":memory:"): BoardHandle {
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

function scratchDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-session-abandoned-"));
  scratchDirs.push(dir);
  return join(dir, "crucible.db");
}

/** The clock at `ms` after T0. */
function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

interface Subject {
  h: BoardHandle;
  key: string;
  cycleId: number;
  id: string;
}

/** A project on WINDOW, with a GREEN session on an active cycle started at T0. */
async function greenSession(dbPath = ":memory:"): Promise<Subject> {
  serverConfigDir();
  at(0);
  const h = boot(dbPath);
  const key = addProject(h);
  await setLiveness(h, key, WINDOW);
  const { cycleId } = activeCycle(h, key, "ALPHA-1");
  const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", cycleId, startedAt: T0 });
  return { h, key, cycleId, id };
}

/** The session reads abandoned: no end stored, its last sign of life at `lastSeen`. */
function expectAbandoned(session: SessionWire, lastSeen: number): void {
  expect(session.status).toBe("abandoned");
  expect(session.lastSeen).toBe(lastSeen);
  expect(session).not.toHaveProperty("endState");
  expect(session).not.toHaveProperty("endedAt");
}

/** The session reads open, its last sign of life at `lastSeen`. */
function expectOpen(session: SessionWire, lastSeen: number): void {
  expect(session.status).toBe("open");
  expect(session.lastSeen).toBe(lastSeen);
  expect(session).not.toHaveProperty("endState");
  expect(session).not.toHaveProperty("endedAt");
}

describe("an open session silent for its project's tombstone time", () => {
  test("reads abandoned, with its last spend and the time of its last sign of life, and no end is stored", async () => {
    const { h, key, id } = await greenSession();
    const spentAt = at(5_000);
    expect((await reportSpend(h, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);

    at(5_000 + WINDOW.t2_ms - 1_000);
    expectOpen(await readSession(h, key, id), spentAt);

    at(5_000 + WINDOW.t2_ms + 1_000);
    const session = await readSession(h, key, id);
    expectAbandoned(session, spentAt);
    expect(session.spend).toEqual(SPEND);
    const listed = (await listSessions(h, key)).find((entry) => entry.id === id)!;
    expect(listed.status).toBe("abandoned");
    expect(listed.lastSeen).toBe(spentAt);
    expect(listed.spend).toEqual(SPEND);
  });

  const activities: Array<[string, (s: Subject) => Promise<void>]> = [
    [
      "a run",
      async ({ h, key }) => {
        h.store.recordTestEvent(key, "alpha-green", {
          summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 2 },
          tree: [],
        });
      },
    ],
    [
      "a gate",
      async ({ h, key }) => {
        const res = await postJson(h, "/api/v2/gates", {
          projectKey: key,
          agentId: "alpha-green",
          gate: { intent: "verify", outcome: "passed", steps: [] },
        });
        // A new gate is created: 201.
        expect(res.status, JSON.stringify(res.body)).toBe(201);
      },
    ],
    [
      "a registration",
      async ({ h, key, cycleId }) => {
        const res = await postJson(h, "/api/v2/agents/register", {
          projectKey: key,
          agentId: "alpha-green",
          role: "GREEN",
          cycleId,
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      },
    ],
    [
      "a heartbeat",
      async ({ h, key }) => {
        const res = await postJson(h, "/api/v2/agents/heartbeat", { projectKey: key, agentId: "alpha-green" });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      },
    ],
  ];

  for (const [name, act] of activities) {
    test(`counts its silence from its agent's latest activity on the board: ${name}`, async () => {
      const subject = await greenSession();
      const { h, key, id } = subject;

      const actedAt = at(40_000);
      await act(subject);

      // Silent 50 s since the activity, 90 s since the start: still open.
      at(40_000 + 50_000);
      expectOpen(await readSession(h, key, id), actedAt);

      at(40_000 + WINDOW.t2_ms + 1_000);
      expectAbandoned(await readSession(h, key, id), actedAt);
    });
  }

  test("still reads abandoned after its agent unregisters", async () => {
    const { h, key, id } = await greenSession();
    const gone = await postJson(h, "/api/v2/agents/unregister", { projectKey: key, agentId: "alpha-green" });
    expect(gone.status).toBe(200);
    expect(await liveAgent(h, key, "alpha-green")).toBeUndefined();

    at(WINDOW.t2_ms - 1_000);
    expectOpen(await readSession(h, key, id), T0);

    at(WINDOW.t2_ms + 1_000);
    expectAbandoned(await readSession(h, key, id), T0);
  });

  test("still reads abandoned after its agent is pruned for silence", async () => {
    const { h, key, id } = await greenSession();

    at(WINDOW.t3_ms + 1_000);
    expect(await liveAgent(h, key, "alpha-green")).toBeUndefined();

    expectAbandoned(await readSession(h, key, id), T0);
  });

  test("still reads abandoned after a restart of the board on the same store", async () => {
    const dbPath = scratchDb();
    const { h, key, id } = await greenSession(dbPath);
    const spentAt = at(5_000);
    expect((await reportSpend(h, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);
    handles.splice(handles.indexOf(h), 1);
    h.stop();

    at(5_000 + WINDOW.t2_ms + 1_000);
    const again = boot(dbPath);
    const session = await readSession(again, key, id);
    expectAbandoned(session, spentAt);
    expect(session.spend).toEqual(SPEND);
  });

  test("the project's own liveness setting moves when it reads abandoned", async () => {
    const { h, key, id } = await greenSession();

    at(90_000);
    expectAbandoned(await readSession(h, key, id), T0);

    await setLiveness(h, key, { t1_ms: 60_000, t2_ms: 120_000, t3_ms: 300_000 });
    expectOpen(await readSession(h, key, id), T0);

    await setLiveness(h, key, { t1_ms: 10_000, t2_ms: 20_000, t3_ms: 600_000 });
    expectAbandoned(await readSession(h, key, id), T0);
  });
});

describe("abandoned is a reading, not an end", () => {
  test("a later spend report brings the session back as open, with the new spend", async () => {
    const { h, key, id } = await greenSession();
    at(WINDOW.t2_ms + 1_000);
    expectAbandoned(await readSession(h, key, id), T0);

    const reportedAt = at(WINDOW.t2_ms + 2_000);
    const res = await reportSpend(h, { projectKey: key, session: id, spend: SPEND });

    expect(res.status).toBe(200);
    const session = await readSession(h, key, id);
    expectOpen(session, reportedAt);
    expect(session.spend).toEqual(SPEND);
  });

  test("a later state report brings the session back as open, with its state", async () => {
    const { h, key, id } = await greenSession();
    at(WINDOW.t2_ms + 1_000);
    expectAbandoned(await readSession(h, key, id), T0);

    const reportedAt = at(WINDOW.t2_ms + 2_000);
    const res = await reportState(h, { projectKey: key, session: id, state: "working", message: "back at it" });

    expect(res.status).toBe(200);
    const session = await readSession(h, key, id);
    expectOpen(session, reportedAt);
    expect(session.latestState).toEqual({ state: "working", message: "back at it", at: reportedAt });
  });

  test("its agent's later heartbeat brings the session back as open", async () => {
    const { h, key, id } = await greenSession();
    at(WINDOW.t2_ms + 1_000);
    expectAbandoned(await readSession(h, key, id), T0);

    const beatAt = at(WINDOW.t2_ms + 2_000);
    const beat = await postJson(h, "/api/v2/agents/heartbeat", { projectKey: key, agentId: "alpha-green" });
    expect(beat.status).toBe(200);

    expectOpen(await readSession(h, key, id), beatAt);
  });

  test("a later end is stored as reported", async () => {
    const { h, key, id } = await greenSession();
    at(WINDOW.t2_ms + 1_000);
    expectAbandoned(await readSession(h, key, id), T0);

    at(WINDOW.t2_ms + 2_000);
    const res = await endSession(h, {
      projectKey: key,
      session: id,
      endedAt: T0 + 3_000,
      endState: "done",
      verdict: "green, reported late",
    });

    expect(res.status).toBe(200);
    const session = await readSession(h, key, id);
    expect(session.status).toBe("ended");
    expect(session.endState).toBe("done");
    expect(session.endedAt).toBe(T0 + 3_000);
    expect(session.verdict).toBe("green, reported late");
  });

  test("a session with a reported end never reads otherwise, however long it is silent", async () => {
    const { h, key, id } = await greenSession();
    at(1_000);
    expect((await endSession(h, { projectKey: key, session: id, endedAt: T0 + 1_000, endState: "done" })).status).toBe(200);

    for (const later of [WINDOW.t2_ms + 1_000, WINDOW.t3_ms + 1_000, 10 * WINDOW.t3_ms]) {
      at(later);
      const session = await readSession(h, key, id);
      expect(session.status).toBe("ended");
      expect(session.endState).toBe("done");
      expect(session.endedAt).toBe(T0 + 1_000);
    }
  });
});

describe("an orchestrator's session", () => {
  test("is never abandoned for silence when its role is ORCHESTRATOR", async () => {
    const { h, key } = await greenSession();
    const id = await startedSession(h, { projectKey: key, agentId: "mainline", role: "ORCHESTRATOR", startedAt: T0 });

    for (const later of [WINDOW.t2_ms + 1_000, 10 * WINDOW.t3_ms]) {
      at(later);
      expectOpen(await readSession(h, key, id), T0);
    }
  });

  test("is never abandoned for silence when its actor kind is orchestrator, while an agent's session of the same role is", async () => {
    const { h, key } = await greenSession();
    const orchestrator = await startedSession(h, {
      projectKey: key,
      agentId: "track-1",
      role: "report",
      actor: "orchestrator",
      startedAt: T0,
    });
    const agent = await startedSession(h, { projectKey: key, agentId: "reporter", role: "report", actor: "agent", startedAt: T0 });

    at(WINDOW.t2_ms + 1_000);
    expectOpen(await readSession(h, key, orchestrator), T0);
    expectAbandoned(await readSession(h, key, agent), T0);
  });
});

describe("an earlier open session, when its agent starts another", () => {
  test("already reading abandoned, it ends as abandoned at its last sign of life, its spend kept", async () => {
    const { h, key, cycleId, id: earlier } = await greenSession();
    const spentAt = at(5_000);
    expect((await reportSpend(h, { projectKey: key, session: earlier, spend: SPEND })).status).toBe(200);

    const restartAt = at(5_000 + WINDOW.t2_ms + 5_000);
    const later = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-green",
      role: "GREEN",
      cycleId,
      startedAt: restartAt,
    });

    const ended = await readSession(h, key, earlier);
    expect(ended.status).toBe("ended");
    expect(ended.endState).toBe("abandoned");
    expect(ended.endedAt).toBe(spentAt);
    expect(ended.spend).toEqual(SPEND);
    expectOpen(await readSession(h, key, later), restartAt);
  });

  test("not reading abandoned, it ends as unknown at the new start", async () => {
    const { h, key, cycleId, id: earlier } = await greenSession();

    const restartAt = at(WINDOW.t2_ms - 30_000);
    const later = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-green",
      role: "GREEN",
      cycleId,
      startedAt: restartAt,
    });

    const ended = await readSession(h, key, earlier);
    expect(ended.status).toBe("ended");
    expect(ended.endState).toBe("unknown");
    expect(ended.endedAt).toBe(restartAt);
    expectOpen(await readSession(h, key, later), restartAt);
  });
});
