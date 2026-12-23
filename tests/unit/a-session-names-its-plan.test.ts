// A session names the provider plan it uses at its start: `plan`, an optional
// text (`session-start --plan <name>`). Given, it reads back exactly as given
// on one session's read and on the list, and stays through the session's
// spend and end reports and a restart of the board. An empty, blank or
// non-text value is refused with a 400 naming `plan`, and nothing is stored.
//
// Every board runs in process; a restart reopens a store file under a fresh OS
// tmpdir. The clock is fixed with bun:test's `setSystemTime`.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  addProject,
  endSession,
  errorOf,
  listSessions,
  readSession,
  reportSpend,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";

/** 2026-12-24T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 24, 9, 0, 0);

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function boot(dbPath = ":memory:"): BoardHandle {
  setSystemTime(new Date(T0));
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

function scratchDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "session-plan-"));
  scratchDirs.push(dir);
  return join(dir, "crucible.db");
}

describe("a session started with its plan", () => {
  test("reads it back as given on one session's read and on the list", async () => {
    const h = boot();
    const key = addProject(h);

    const id = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-red",
      role: "RED",
      provider: "anthropic",
      model: "claude-opus-5-5",
      billing: "plan",
      plan: "Max 20x",
      startedAt: T0,
    });
    const other = await startedSession(h, { projectKey: key, agentId: "beta-green", role: "GREEN", plan: "pro", startedAt: T0 + 1 });

    expect((await readSession(h, key, id)).plan).toBe("Max 20x");
    const listed = await listSessions(h, key);
    expect(listed.map((entry) => [entry.id, entry.plan])).toEqual([
      [other, "pro"],
      [id, "Max 20x"],
    ]);
  });

  test("keeps it through its spend and end reports and a restart of the board", async () => {
    const dbPath = scratchDb();
    const first = boot(dbPath);
    const key = addProject(first);
    const id = await startedSession(first, { projectKey: key, agentId: "alpha-red", role: "RED", plan: "max", startedAt: T0 });
    const spent = await reportSpend(first, { projectKey: key, session: id, spend: { tokens: { input: 10, output: 2 } } });
    expect(spent.status, JSON.stringify(spent.body)).toBe(200);
    const ended = await endSession(first, { projectKey: key, session: id, endState: "done", endedAt: T0 + 1_000 });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect((await readSession(first, key, id)).plan).toBe("max");
    first.stop();
    handles.splice(handles.indexOf(first), 1);

    const second = bootInProcess(dbPath);
    handles.push(second);
    const read = await readSession(second, key, id);
    expect(read.plan).toBe("max");
    expect(read.endState).toBe("done");
  });
});

describe("a session start with a bad plan", () => {
  for (const [scenario, value] of [
    ["an empty plan", ""],
    ["a blank plan", "   "],
    ["a plan that is a number", 20],
    ["a plan that is null", null],
  ] as Array<[string, unknown]>) {
    test(`with ${scenario} is refused naming plan and stores nothing, where a good plan is taken`, async () => {
      const h = boot();
      const key = addProject(h);
      const res = await startSession(h, { projectKey: key, agentId: "alpha-red", role: "RED", plan: value });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(errorOf(res)).toContain("plan");
      expect(await listSessions(h, key)).toEqual([]);

      // The same start with a good plan is taken, and is the only session held.
      const id = await startedSession(h, { projectKey: key, agentId: "alpha-red", role: "RED", plan: "max" });
      const listed = await listSessions(h, key);
      expect(listed.map((entry) => [entry.id, entry.plan])).toEqual([[id, "max"]]);
    });
  }
});
