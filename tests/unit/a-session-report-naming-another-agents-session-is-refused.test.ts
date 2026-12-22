// A state, spend or end report that names a session and an agent which is not
// the session's own is refused with a 409 naming both, and changes neither the
// named session nor the agent's own; naming the session's own agent is
// accepted.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too, and moved
// before each report so a touch would show in a session's `lastSeen`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import {
  addProject,
  endSession,
  errorOf,
  liveAgent,
  readSession,
  reportSpend,
  reportState,
  startedSession,
} from "../helpers/agent-sessions.ts";
import type { SessionWire } from "../helpers/agent-sessions.ts";

/** 2026-12-24T11:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 11, 0, 0);

const SPEND = { tokens: { input: 4_200, output: 610 }, costUsd: 0.31 };

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
});

function at(ms: number): number {
  setSystemTime(new Date(T0 + ms));
  return T0 + ms;
}

interface Pair {
  h: BoardHandle;
  key: string;
  alpha: string;
  beta: string;
}

/** Two agents, each with its own open session, both started at T0. */
async function twoSessions(): Promise<Pair> {
  at(0);
  const h = bootInProcess();
  handles.push(h);
  const key = addProject(h);
  const alpha = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });
  const beta = await startedSession(h, { projectKey: key, agentId: "beta-red", role: "RED", startedAt: T0 });
  return { h, key, alpha, beta };
}

type Report = (h: BoardHandle, body: Record<string, unknown>) => Promise<Answer>;

const REPORTS: Array<{ verb: string; send: Report; fields: Record<string, unknown>; applied: (s: SessionWire) => void }> = [
  {
    verb: "state",
    send: reportState,
    fields: { state: "blocked", message: "waiting on a ruling" },
    applied: (s) => expect(s.latestState).toEqual({ state: "blocked", message: "waiting on a ruling", at: T0 + 20_000 }),
  },
  {
    verb: "spend",
    send: reportSpend,
    fields: { spend: SPEND },
    applied: (s) => expect(s.spend).toEqual(SPEND),
  },
  {
    verb: "end",
    send: endSession,
    fields: { endState: "done", verdict: "green", endedAt: T0 + 5_000 },
    applied: (s) => {
      expect(s.status).toBe("ended");
      expect(s.endState).toBe("done");
      expect(s.endedAt).toBe(T0 + 5_000);
    },
  },
];

describe("a report naming a session and an agent", () => {
  for (const { verb, send, fields, applied } of REPORTS) {
    test(`a ${verb} report naming another agent's session is refused with a 409 naming both, and changes neither session; naming its own agent is accepted`, async () => {
      const { h, key, alpha, beta } = await twoSessions();
      const alphaBefore = await readSession(h, key, alpha);
      const betaBefore = await readSession(h, key, beta);
      const alphaRowSeen = (await liveAgent(h, key, "alpha-green"))?.lastSeen;
      const betaRowSeen = (await liveAgent(h, key, "beta-red"))?.lastSeen;

      at(10_000);
      const refused = await send(h, { projectKey: key, session: alpha, agentId: "beta-red", ...fields });

      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.ok).toBe(false);
      expect(errorOf(refused)).toContain(alpha.toLowerCase());
      expect(errorOf(refused)).toContain("beta-red");
      expect(await readSession(h, key, alpha)).toEqual(alphaBefore);
      expect(await readSession(h, key, beta)).toEqual(betaBefore);
      expect((await liveAgent(h, key, "alpha-green"))?.lastSeen).toBe(alphaRowSeen);
      expect((await liveAgent(h, key, "beta-red"))?.lastSeen).toBe(betaRowSeen);

      at(20_000);
      const accepted = await send(h, { projectKey: key, session: alpha, agentId: "alpha-green", ...fields });

      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      expect(accepted.body.session).toBe(alpha);
      applied(await readSession(h, key, alpha));
      expect(await readSession(h, key, beta)).toEqual(betaBefore);
    });
  }
});
