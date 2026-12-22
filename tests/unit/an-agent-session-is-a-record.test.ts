// A session is a record: it outlasts its agent's live row (unregistered or
// pruned for silence), a restart of the board, and the eviction of the
// project's runs by retention. Deleting the project deletes its sessions; an
// archived project refuses new sessions and still answers the read.
//
// Every board runs in process; a restart reopens a store file under a fresh OS
// tmpdir. The clock is moved with bun:test's `setSystemTime`, which the
// in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, postJson, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import {
  activeCycle,
  addProject,
  endSession,
  listSessions,
  liveAgent,
  readSession,
  reportSpend,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";
import type { SessionWire } from "../helpers/agent-sessions.ts";

/** 2026-12-22T11:00:00Z. */
const T0 = Date.UTC(2026, 11, 22, 11, 0, 0);

/** A short liveness window: an agent silent for 2 s is pruned. */
const SHORT_WINDOW = { t1_ms: 500, t2_ms: 1_000, t3_ms: 2_000 };

const SPEND = {
  tokens: { input: 4_000, output: 900, cacheRead: 70_000, cacheCreation: 2_000, thinking: 300 },
  contextTokens: 21_000,
  costUsd: 0.77,
};

const handles: BoardHandle[] = [];
const scratchDirs: string[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  while (scratchDirs.length > 0) rmSync(scratchDirs.pop()!, { recursive: true, force: true });
});

function boot(dbPath = ":memory:"): BoardHandle {
  const h = bootInProcess(dbPath);
  handles.push(h);
  return h;
}

function scratchDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-session-record-"));
  scratchDirs.push(dir);
  return join(dir, "crucible.db");
}

async function patchProject(h: BoardHandle, key: string, body: unknown): Promise<Answer> {
  const res = await send(h, `/api/v2/projects/${key}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** A RED session on an active cycle, with its spend, read back as it stands. */
async function recordedSession(h: BoardHandle, key: string): Promise<SessionWire> {
  const { cycleId } = activeCycle(h, key, "ALPHA-1");
  const id = await startedSession(h, {
    projectKey: key,
    agentId: "alpha-red",
    role: "RED",
    actor: "agent",
    harness: "pi",
    provider: "anthropic",
    model: "claude-opus-4-5",
    effort: "high",
    billing: "pay-per-token",
    cap: { costUsd: 3 },
    cycleId,
    startedAt: T0,
  });
  const spent = await reportSpend(h, { projectKey: key, session: id, spend: SPEND });
  expect(spent.status).toBe(200);
  const session = await readSession(h, key, id);
  expect(session.spend).toEqual(SPEND);
  expect(session.attribution).toEqual({ scope: "cycle", cycleId, cr: "ALPHA-1" });
  return session;
}

describe("a session outlasts its agent's live row", () => {
  test("its agent unregistering leaves the session in place, every field as it was", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const key = addProject(h);
    const session = await recordedSession(h, key);

    setSystemTime(new Date(T0 + 5_000));
    const gone = await postJson(h, "/api/v2/agents/unregister", { projectKey: key, agentId: "alpha-red" });
    expect(gone.status).toBe(200);
    expect(await liveAgent(h, key, "alpha-red")).toBeUndefined();

    expect(await readSession(h, key, session.id)).toEqual(session);
    expect((await listSessions(h, key)).map((entry) => entry.id)).toEqual([session.id]);
  });

  test("its agent pruned for silence leaves the session in place, every field as it was, now reading abandoned", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const key = addProject(h);
    const windowSet = await patchProject(h, key, { liveness: SHORT_WINDOW });
    expect(windowSet.status, JSON.stringify(windowSet.body)).toBe(200);
    const session = await recordedSession(h, key);

    setSystemTime(new Date(T0 + SHORT_WINDOW.t3_ms + 1_000));
    expect(await liveAgent(h, key, "alpha-red")).toBeUndefined();

    // Silent past its tombstone, the open session reads abandoned; every
    // field it was given stands as it was.
    const pruned = await readSession(h, key, session.id);
    expect(session.status).toBe("open");
    expect(pruned.status).toBe("abandoned");
    const asGiven: SessionWire = { ...pruned, status: session.status };
    expect(asGiven).toEqual(session);
  });
});

describe("a session outlasts the board and its runs", () => {
  test("a restart of the board on the same store keeps the session, ended, with its spend", async () => {
    setSystemTime(new Date(T0));
    const dbPath = scratchDb();
    const first = boot(dbPath);
    const key = addProject(first);
    const recorded = await recordedSession(first, key);
    setSystemTime(new Date(T0 + 300_000));
    const ended = await endSession(first, {
      projectKey: key,
      session: recorded.id,
      endedAt: T0 + 300_000,
      endState: "done",
      verdict: "red as required",
    });
    expect(ended.status).toBe(200);
    const before = await readSession(first, key, recorded.id);
    handles.pop()!.stop();
    setSystemTime(new Date(T0 + 305_000));

    const second = boot(dbPath);
    const after = await readSession(second, key, recorded.id);
    expect(after).toEqual(before);
    expect(after.endState).toBe("done");
    expect(after.verdict).toBe("red as required");
    expect(after.spend).toEqual(SPEND);
  });

  test("retention evicting the project's runs leaves the session in place", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const key = addProject(h);
    const capped = await patchProject(h, key, { retention: 2 });
    expect(capped.status, JSON.stringify(capped.body)).toBe(200);
    const cap = h.store.getProject(key)?.retention;
    expect(typeof cap).toBe("number");
    const session = await recordedSession(h, key);

    setSystemTime(new Date(T0 + 5_000));
    let firstRun = "";
    for (let i = 0; i < (cap as number) * 3; i++) {
      // Another agent's runs: a run by the session's own agent is a sign of life and moves its lastSeen.
      const run = h.store.recordTestEvent(key, "beta-green", {
        summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
        tree: [],
      });
      if (i === 0) firstRun = run.id;
    }
    // The sweep ran: the first run is gone.
    expect(h.store.getEvent(firstRun)).toBeNull();

    expect(await readSession(h, key, session.id)).toEqual(session);
  });
});

describe("a session goes with its project", () => {
  test("deleting the project deletes its sessions", async () => {
    const h = boot();
    const key = addProject(h);
    await recordedSession(h, key);
    expect(h.store.archiveProject(key)).toBe(true);

    const deleted = await send(h, `/api/v2/projects/${key}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status).toBe(200);

    // The same key, added again, holds no session of the deleted project.
    h.store.addProject({ key, name: "session-subject", type: "backend", sutRoot: "/tmp/session-subject" });
    expect(await listSessions(h, key)).toEqual([]);
  });

  test("an archived project refuses a new session and still answers the read", async () => {
    setSystemTime(new Date(T0));
    const h = boot();
    const key = addProject(h);
    const session = await recordedSession(h, key);
    expect(h.store.archiveProject(key)).toBe(true);

    setSystemTime(new Date(T0 + 5_000));
    const refused = await startSession(h, { projectKey: key, agentId: "late-red", role: "ORCHESTRATOR" });
    expect(refused.status).toBe(404);
    expect(String(refused.body.error)).toContain("archived");

    expect((await listSessions(h, key)).map((entry) => entry.id)).toEqual([session.id]);
    expect(await readSession(h, key, session.id)).toEqual(session);
  });
});
