// The board refuses a field a session report does not have, at any depth of
// any of the four reports (start, state, spend and end), with a 400 naming the
// field by its path, and stores nothing. A spend that gives no category at
// all reports nothing, and is refused too.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import {
  addProject,
  endSession,
  errorOf,
  listSessions,
  liveAgent,
  readSession,
  reportSpend,
  reportState,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-24T13:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 13, 0, 0);

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
});

function project(): { h: BoardHandle; key: string } {
  setSystemTime(new Date(T0));
  const h = bootInProcess();
  handles.push(h);
  return { h, key: addProject(h) };
}

/** A 400 whose error names `path`. */
function expectRefusedNaming(res: Answer, path: string): void {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.ok).toBe(false);
  expect(errorOf(res)).toContain(path.toLowerCase());
}

describe("a start with a field it does not have", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["bogus", { bogus: 1 }],
    ["session", { session: "ses-made-up" }],
    ["cap.dollars", { cap: { costUsd: 4.5, dollars: 4.5 } }],
    ["spend.cost", { spend: { costUsd: 0.2, cost: 0.2 } }],
    ["spend.tokens.cache_read", { spend: { tokens: { input: 10, cache_read: 500 } } }],
  ];
  for (const [path, extra] of cases) {
    test(`is refused with a 400 naming ${path}, and neither a session nor a live row is stored`, async () => {
      const { h, key } = project();

      const res = await startSession(h, { projectKey: key, agentId: "typo-red", role: "RED", ...extra });

      expectRefusedNaming(res, path);
      expect(await listSessions(h, key)).toEqual([]);
      expect(await liveAgent(h, key, "typo-red")).toBeUndefined();
    });
  }
});

describe("a later report with a field it does not have", () => {
  const cases: Array<[string, string, (h: BoardHandle, body: Record<string, unknown>) => Promise<Answer>, Record<string, unknown>]> = [
    ["state", "mood", reportState, { state: "working", mood: "calm" }],
    ["spend", "note", reportSpend, { spend: { costUsd: 0.2 }, note: "from the harness" }],
    ["spend", "spend.bogus", reportSpend, { spend: { costUsd: 0.2, bogus: 1 } }],
    ["spend", "spend.tokens.cache_read", reportSpend, { spend: { tokens: { input: 10, cache_read: 500 } } }],
    ["end", "reason", endSession, { endState: "done", reason: "all green" }],
    ["end", "spend.tokens.reasoning", endSession, { endState: "done", spend: { tokens: { reasoning: 70 } } }],
  ];
  for (const [verb, path, send, fields] of cases) {
    test(`a ${verb} report is refused with a 400 naming ${path}, and the session is unchanged`, async () => {
      const { h, key } = project();
      const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });
      const before = await readSession(h, key, id);

      const res = await send(h, { projectKey: key, session: id, ...fields });

      expectRefusedNaming(res, path);
      const after = await readSession(h, key, id);
      expect(after).toEqual(before);
      expect(after.status).toBe("open");
      expect(after).not.toHaveProperty("spend");
      expect(after).not.toHaveProperty("latestState");
      expect(after.telemetry).toEqual([]);
    });
  }
});

describe("a spend that gives no category", () => {
  for (const [name, spend] of [
    ["an empty spend", {}],
    ["an empty token count", { tokens: {} }],
  ] as const) {
    test(`reports nothing and is refused with a 400 naming spend: ${name}`, async () => {
      const { h, key } = project();
      const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });

      const res = await reportSpend(h, { projectKey: key, session: id, spend });

      expectRefusedNaming(res, "spend");
      const after = await readSession(h, key, id);
      expect(after).not.toHaveProperty("spend");
      expect(after.telemetry).toEqual([]);
    });
  }
});
