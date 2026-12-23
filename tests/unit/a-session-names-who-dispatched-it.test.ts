// A session names who dispatched it: `dispatchedBy`, an optional text on the
// start. Given, it reads back exactly as given on the read of the session just
// started, on one session's read and on the list; not given, it is absent from
// every read, never "", never the agent itself, never a guess from a
// registration. Any actor may be named, one the board has never seen
// included, and no agent row is made for it. An empty, blank or non-text value
// is refused with a 400 naming `dispatchedBy`, and nothing is stored. The
// dispatcher stays through the session's state, spend and end reports and a
// restart of the board; no later report carries it.
//
// Every board runs in process; a restart reopens a store file under a fresh OS
// tmpdir. The clock is fixed with bun:test's `setSystemTime`, which the
// in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, getJson, postJson } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import {
  activeCycle,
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

/** 2026-12-26T10:00:00Z. */
const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);

/** A dispatcher named as an address: spaces, capitals and a non-ASCII dash kept as given. */
const MAINLINE = "Mainline – Crucible";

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
  const dir = mkdtempSync(join(tmpdir(), "session-dispatcher-"));
  scratchDirs.push(dir);
  return join(dir, "crucible.db");
}

/** A 400 whose error names `field`. */
function expectRefusedNaming(res: Answer, field: string): void {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.ok).toBe(false);
  expect(errorOf(res)).toContain(field.toLowerCase());
}

/** Every agent row the project lists, by id. */
async function agentIds(h: BoardHandle, key: string): Promise<string[]> {
  const body = await getJson(h, `/api/v2/agents?project=${key}`);
  return (body.agents as Array<{ agentId: string }>).map((agent) => agent.agentId).sort();
}

describe("a session started with its dispatcher", () => {
  test("reads it back as given on the session just started, one session's read, and the list, filtered or not", async () => {
    const h = boot();
    const key = addProject(h);
    const { cycleId } = activeCycle(h, key, "ALPHA-1");

    const id = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-red",
      role: "RED",
      cycleId,
      startedAt: T0,
      dispatchedBy: MAINLINE,
    });

    const read = await readSession(h, key, id);
    expect(read.dispatchedBy).toBe(MAINLINE);
    expect(read.agentId).toBe("alpha-red");
    const listed = await listSessions(h, key);
    expect(listed.map((entry) => [entry.id, entry.dispatchedBy])).toEqual([[id, MAINLINE]]);
    const filtered = await listSessions(h, key, `cycleId=${cycleId}&agentId=alpha-red`);
    expect(filtered.map((entry) => [entry.id, entry.dispatchedBy])).toEqual([[id, MAINLINE]]);
  });

  test("reads it beside a session started without one, which reads none: not empty, not its agent, not a registered orchestrator", async () => {
    const h = boot();
    const key = addProject(h);
    // An orchestrator registered on the project is no reason to guess it dispatched anything.
    const registered = await postJson(h, "/api/v2/agents/register", {
      projectKey: key,
      agentId: "mainline",
      role: "ORCHESTRATOR",
    });
    expect(registered.status).toBe(200);

    const dispatched = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-red",
      role: "RED",
      startedAt: T0,
      dispatchedBy: "mainline",
    });
    const undispatched = await startedSession(h, { projectKey: key, agentId: "beta-green", role: "GREEN", startedAt: T0 + 1 });

    expect((await readSession(h, key, dispatched)).dispatchedBy).toBe("mainline");
    const unknown = await readSession(h, key, undispatched);
    expect(unknown).not.toHaveProperty("dispatchedBy");
    const listed = await listSessions(h, key);
    expect(listed.map((entry) => entry.id)).toEqual([undispatched, dispatched]);
    expect(listed[0]).not.toHaveProperty("dispatchedBy");
    expect(listed[1]!.dispatchedBy).toBe("mainline");
  });

  test("may name an actor the board has never seen, and no agent row is made for it", async () => {
    const h = boot();
    const key = addProject(h);

    const id = await startedSession(h, {
      projectKey: key,
      agentId: "alpha-red",
      role: "RED",
      startedAt: T0,
      dispatchedBy: "track-7 of another tool",
    });

    expect((await readSession(h, key, id)).dispatchedBy).toBe("track-7 of another tool");
    expect(await liveAgent(h, key, "track-7 of another tool")).toBeUndefined();
    expect(await agentIds(h, key)).toEqual(["alpha-red"]);
  });
});

describe("a start naming a dispatcher that is not a text", () => {
  const cases: Array<[string, unknown]> = [
    ["an empty text", ""],
    ["a blank text", "   "],
    ["a number", 42],
    ["null", null],
    ["a list", ["mainline"]],
    ["an object", { address: "mainline" }],
    ["a boolean", true],
  ];
  for (const [name, value] of cases) {
    test(`is refused with a 400 naming dispatchedBy for ${name}, storing nothing, while a text dispatcher on the same start is kept`, async () => {
      const h = boot();
      const key = addProject(h);

      const refused = await startSession(h, {
        projectKey: key,
        agentId: "typo-red",
        role: "RED",
        startedAt: T0,
        dispatchedBy: value,
      });

      expectRefusedNaming(refused, "dispatchedBy");
      expect(await listSessions(h, key)).toEqual([]);
      expect(await liveAgent(h, key, "typo-red")).toBeUndefined();

      // The refusal is the value's, not the field's: the same start naming a text is kept.
      const id = await startedSession(h, {
        projectKey: key,
        agentId: "typo-red",
        role: "RED",
        startedAt: T0,
        dispatchedBy: "mainline",
      });
      expect((await listSessions(h, key)).map((entry) => [entry.id, entry.dispatchedBy])).toEqual([[id, "mainline"]]);
    });
  }
});

describe("a session's dispatcher stays", () => {
  test("through its state, spend and end reports and a restart of the board, and no later report carries one", async () => {
    const dbPath = scratchDb();
    const first = boot(dbPath);
    const key = addProject(first);
    const id = await startedSession(first, {
      projectKey: key,
      agentId: "alpha-green",
      role: "GREEN",
      startedAt: T0,
      dispatchedBy: MAINLINE,
    });

    // A later report naming a dispatcher is refused as a field it does not have, and changes nothing.
    setSystemTime(new Date(T0 + 1_000));
    const before = await readSession(first, key, id);
    const later: Array<[string, (h: BoardHandle, body: Record<string, unknown>) => Promise<Answer>, Record<string, unknown>]> = [
      ["state", reportState, { state: "working" }],
      ["spend", reportSpend, { spend: { costUsd: 0.2 } }],
      ["end", endSession, { endState: "done" }],
    ];
    for (const [verb, send, fields] of later) {
      const res = await send(first, { projectKey: key, session: id, ...fields, dispatchedBy: "someone else" });
      expect(res.status, `${verb}: ${JSON.stringify(res.body)}`).toBe(400);
      expect(errorOf(res), verb).toContain("dispatchedby");
    }
    expect(await readSession(first, key, id)).toEqual(before);

    setSystemTime(new Date(T0 + 2_000));
    expect((await reportState(first, { projectKey: key, session: id, state: "working", message: "on it" })).status).toBe(200);
    setSystemTime(new Date(T0 + 3_000));
    expect((await reportSpend(first, { projectKey: key, session: id, spend: { costUsd: 0.4 } })).status).toBe(200);
    setSystemTime(new Date(T0 + 4_000));
    expect((await endSession(first, { projectKey: key, session: id, endState: "done", endedAt: T0 + 4_000 })).status).toBe(200);

    const ended = await readSession(first, key, id);
    expect(ended.endState).toBe("done");
    expect(ended.dispatchedBy).toBe(MAINLINE);
    handles.pop()!.stop();

    setSystemTime(new Date(T0 + 5_000));
    const second = bootInProcess(dbPath);
    handles.push(second);
    const restarted = await readSession(second, key, id);
    expect(restarted).toEqual(ended);
    expect(restarted.dispatchedBy).toBe(MAINLINE);
    expect((await listSessions(second, key)).map((entry) => entry.dispatchedBy)).toEqual([MAINLINE]);
  });
});
