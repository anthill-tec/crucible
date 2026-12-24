// A change to a session is announced as a change kind of its own, `sessions`,
// for its project: its start, a state, a spend and its end, each once, after
// it is stored. A report that changes nothing announces nothing of it.
//
// A page re-reads nothing else for a session: a session's report is announced
// as `events` only where a run changed, and none does, so never; and as
// `agents` only where its agent's own row changed. A live agent's card still
// hears that its agent was seen, so a report on a live agent's session is
// heard on `agents` too; a report on a session whose agent was pruned from
// the rail is heard on `sessions` alone.
//
// The SSE feed forwards each change as `{type: <kind>, projectKey}`, so the
// kind is what a page hears. Changes are read on `Store#onChange`.
//
// Every board runs in process on a ":memory:" store.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import {
  activeCycle,
  addProject,
  endSession,
  reportSpend,
  reportState,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";

const SPEND = {
  tokens: { input: 3_100, output: 780, cacheRead: 64_000 },
  contextTokens: 17_500,
  costUsd: 0.66,
};

type Heard = Array<[string, string | undefined]>;

let handle: BoardHandle | undefined;
let key: string;
let cycleId: number;
let heard: Heard;
let stop: (() => void) | undefined;

beforeEach(() => {
  handle = bootInProcess();
  key = addProject(handle);
  cycleId = activeCycle(handle, key, "ALPHA-1").cycleId;
  heard = [];
  stop = handle.store.onChange((kind, projectKey) => heard.push([kind, projectKey]));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  handle?.stop();
  handle = undefined;
});

/** What was heard, in a fixed order, so the order two kinds went out in is not pinned. */
function sorted(list: Heard): Heard {
  return [...list].sort((a, b) => `${a[0]}|${a[1]}`.localeCompare(`${b[0]}|${b[1]}`));
}

/** A session on the active cycle, started for a live agent; nothing heard of its start is kept. */
async function openSession(agentId = "alpha-green"): Promise<string> {
  const id = await startedSession(handle!, { projectKey: key, agentId, role: "GREEN", cycleId });
  heard.length = 0;
  return id;
}

describe("a session's start", () => {
  test("is announced once as a sessions change, beside its agent's row, and never as events", async () => {
    await startedSession(handle!, { projectKey: key, agentId: "alpha-red", role: "RED", cycleId });

    expect(sorted(heard)).toEqual([
      ["agents", key],
      ["sessions", key],
    ]);
  });

  test("that is refused announces nothing", async () => {
    const refused = await startSession(handle!, { projectKey: key, agentId: "alpha-red", role: "NOT-A-ROLE" });
    expect(refused.status).toBe(400);
    expect(heard).toEqual([]);
  });
});

describe("a spend report", () => {
  test("that moves a figure is announced once as a sessions change, and as events never", async () => {
    const id = await openSession();
    expect((await reportSpend(handle!, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);

    expect(sorted(heard)).toEqual([
      ["agents", key],
      ["sessions", key],
    ]);
  });

  test("that repeats the figures held announces no sessions change and no events", async () => {
    const id = await openSession();
    expect((await reportSpend(handle!, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);
    expect(heard.filter(([kind]) => kind === "sessions")).toEqual([["sessions", key]]);
    heard.length = 0;

    const repeat = await reportSpend(handle!, { projectKey: key, session: id, spend: SPEND });
    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
    expect(heard.filter(([kind]) => kind === "sessions")).toEqual([]);
    expect(heard.filter(([kind]) => kind === "events")).toEqual([]);
  });

  test("is announced after it is stored: a read on hearing it finds the new figures", async () => {
    const id = await openSession();
    const seen: unknown[] = [];
    const off = handle!.store.onChange((kind, projectKey) => {
      if (kind !== ("sessions" as never) || projectKey !== key) return;
      seen.push(handle!.store.listAgentSessions(key, {}).find((session) => session.id === id)?.spend);
    });
    try {
      expect((await reportSpend(handle!, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);
    } finally {
      off();
    }

    expect(seen).toEqual([SPEND]);
  });

  test("on a session whose agent was pruned from the rail is announced as a sessions change alone", async () => {
    const id = await openSession("crash-green");
    handle!.store.removeAgent(key, "crash-green");
    heard.length = 0;

    expect((await reportSpend(handle!, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);

    expect(heard).toEqual([["sessions", key]]);
  });
});

describe("a state report", () => {
  test("that moves the state is announced once as a sessions change, beside its live agent's row, and never as events", async () => {
    const id = await openSession();
    expect((await reportState(handle!, { projectKey: key, session: id, state: "working", message: "writing" })).status).toBe(200);

    expect(sorted(heard)).toEqual([
      ["agents", key],
      ["sessions", key],
    ]);
  });

  test("that repeats the state held announces no sessions change, while its live agent is still seen", async () => {
    const id = await openSession();
    expect((await reportState(handle!, { projectKey: key, session: id, state: "working" })).status).toBe(200);
    expect(heard.filter(([kind]) => kind === "sessions")).toEqual([["sessions", key]]);
    heard.length = 0;

    const repeat = await reportState(handle!, { projectKey: key, session: id, state: "working" });
    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
    expect(heard).toEqual([["agents", key]]);
  });
});

describe("a session's end", () => {
  test("is announced once as a sessions change, beside its live agent's row, and never as events", async () => {
    const id = await openSession();
    const ended = await endSession(handle!, { projectKey: key, session: id, endState: "done", verdict: "green", spend: SPEND });
    expect(ended.status).toBe(200);

    expect(sorted(heard)).toEqual([
      ["agents", key],
      ["sessions", key],
    ]);
  });

  test("repeated as stored announces nothing, and a differing end that is refused announces nothing", async () => {
    const id = await openSession();
    const end = { projectKey: key, session: id, endState: "done", verdict: "green", endedAt: Date.now() + 1_000 };
    expect((await endSession(handle!, end)).status).toBe(200);
    expect(heard.filter(([kind]) => kind === "sessions")).toEqual([["sessions", key]]);
    heard.length = 0;

    const repeat = await endSession(handle!, end);
    expect(repeat.status).toBe(200);
    expect(repeat.body.changed).toBe(false);
    expect(heard).toEqual([]);

    const differing = await endSession(handle!, { ...end, verdict: "red" });
    expect(differing.status).toBe(409);
    expect(heard).toEqual([]);
  });
});

describe("a session's change", () => {
  test("is announced for its own project only", async () => {
    const other = addProject(handle!, "other-subject");
    heard.length = 0;
    const id = await openSession();
    expect((await reportSpend(handle!, { projectKey: key, session: id, spend: SPEND })).status).toBe(200);

    expect(heard.some(([, projectKey]) => projectKey === other)).toBe(false);
    expect(heard.filter(([kind]) => kind === "sessions")).toEqual([["sessions", key]]);
  });
});
