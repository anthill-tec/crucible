// An orchestrator's event is a record: a type the reporter names, its
// reporter, a short text, and a cycle, a CR or neither, at a moment. The board
// keeps the type byte for byte and attaches no meaning to it; it checks every
// field before it stores anything; the cycle must be the project's, in any
// state, of a plan in any state; the reporter needs no registration and no
// agent row is made or kept alive by it. Each post is one event, never changed
// or removed by a later one or by any retention setting; deleting the project
// removes them. Recording one announces a change on the stream the session
// routes announce on.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess, send } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeConfig } from "../helpers/server-limits-fixture.ts";
import { activeCycle, addProject, errorOf, liveAgent, pendingCycle, setLiveness, startedSession } from "../helpers/agent-sessions.ts";
import { postEvent, readEvents, recordedEvent } from "../helpers/orchestrator-events.ts";
import type { ChangeRecord } from "../../src/types.ts";

/** 2026-12-27T09:00:00Z. */
const T0 = Date.UTC(2026, 11, 27, 9, 0, 0);

const handles: BoardHandle[] = [];

afterEach(() => {
  setSystemTime();
  while (handles.length > 0) handles.pop()!.stop();
  restoreServerLimitsFixture();
});

function project(): { h: BoardHandle; key: string } {
  setSystemTime(new Date(T0));
  const h = bootInProcess();
  handles.push(h);
  return { h, key: addProject(h) };
}

/** An event body the board must accept, `fields` laid over it. */
function event(key: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { projectKey: key, type: "ruling asked", reporter: "mainline", text: "which route reads the events?", ...fields };
}

/** A 400 whose error names `field`, the project holding no event after it. */
async function expectRefusedNaming(h: BoardHandle, key: string, res: Answer, field: string): Promise<void> {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.ok).toBe(false);
  expect(errorOf(res)).toContain(field.toLowerCase());
  const page = await readEvents(h, key);
  expect(page.events).toEqual([]);
  expect(page.totalCount).toBe(0);
}

const ABORT: ChangeRecord = { reason: "superseded", cause: "spec-design", specRef: "fixture-spec" };

describe("an orchestrator event", () => {
  test("is recorded and read back with its id, type, reporter, text, cycle, CR and time", async () => {
    const { h, key } = project();
    const { cycleId } = activeCycle(h, key, "ALPHA-1");

    const res = await postEvent(h, event(key, { cycleId, cr: "ALPHA-1", at: T0 - 60_000 }));

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.ok).toBe(true);
    const page = await readEvents(h, key);
    expect(page.events).toEqual([
      {
        id: res.body.id,
        type: "ruling asked",
        reporter: "mainline",
        text: "which route reads the events?",
        at: T0 - 60_000,
        cycleId,
        cr: "ALPHA-1",
      },
    ]);
    expect(page.totalCount).toBe(1);
  });

  const types = [
    "override consented",
    "Gap Analysis Started",
    "routing-change",
    "  padded type  ",
    "ruling asked — über straße ✓",
    "a type no tool has named before",
  ];
  for (const type of types) {
    test(`keeps a reporter-named type byte for byte: ${JSON.stringify(type)}`, async () => {
      const { h, key } = project();
      const id = await recordedEvent(h, event(key, { type }));
      const page = await readEvents(h, key);
      expect(page.events).toEqual([
        { id, type, reporter: "mainline", text: "which route reads the events?", at: T0 },
      ]);
    });
  }

  test("is timed the moment it is received when it gives no time", async () => {
    const { h, key } = project();
    setSystemTime(new Date(T0 + 1_234));
    await recordedEvent(h, event(key));
    expect((await readEvents(h, key)).events.map((entry) => entry.at)).toEqual([T0 + 1_234]);
  });

  test("answers with the status a session start answers", async () => {
    const { h, key } = project();
    const started = await send(h, "/api/v2/sessions/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectKey: key, agentId: "alpha-red", role: "RED" }),
    });
    const posted = await postEvent(h, event(key));
    expect(posted.status).toBe(started.status);
    expect(posted.status).toBe(201);
  });
});

describe("an orchestrator event's cycle and CR", () => {
  test("a cycle of the project in any state, of a plan in any state, is accepted and reads its CR", async () => {
    const { h, key } = project();
    // Open plans: a pending cycle and an active one.
    const pending = pendingCycle(h, key, "OPEN-PENDING");
    const active = activeCycle(h, key, "OPEN-ACTIVE");
    // A closed plan: its cycle done.
    const closed = activeCycle(h, key, "CLOSED-DONE");
    const doneMove = h.store.transitionCycle(key, closed.planId, closed.cycleId, "done");
    if ("error" in doneMove) throw new Error(`fixture: cycle -> done refused: ${doneMove.error}`);
    const closing = h.store.closePlan(key, closed.planId, { commit: "c105ed0" });
    if ("error" in closing) throw new Error(`fixture: close refused: ${closing.error}`);
    // An aborted plan: its active cycle done by the abort, its pending one skipped.
    const filed = h.store.filePlan(key, {
      cr: "ABORTED",
      cycles: [
        { label: "first", kind: "red-green" },
        { label: "second", kind: "red-green" },
      ],
    });
    if ("error" in filed) throw new Error(`fixture: filePlan refused: ${filed.error}`);
    const [abortedActive, abortedPending] = filed.cycles.map((cycle) => cycle.id) as [number, number];
    const started = h.store.transitionCycle(key, filed.planId, abortedActive, "active");
    if ("error" in started) throw new Error(`fixture: cycle -> active refused: ${started.error}`);
    const aborted = h.store.abortPlan(key, filed.planId, ABORT);
    if ("error" in aborted) throw new Error(`fixture: abort refused: ${aborted.error}`);
    const states = new Map(aborted.cycles.map((cycle) => [cycle.id, cycle.status]));
    expect(states.get(abortedPending)).toBe("skipped");

    const cases: Array<[number, string]> = [
      [pending.cycleId, "OPEN-PENDING"],
      [active.cycleId, "OPEN-ACTIVE"],
      [closed.cycleId, "CLOSED-DONE"],
      [abortedActive, "ABORTED"],
      [abortedPending, "ABORTED"],
    ];
    const ids: unknown[] = [];
    for (const [index, [cycleId]] of cases.entries()) {
      setSystemTime(new Date(T0 + index + 1));
      ids.push(await recordedEvent(h, event(key, { cycleId, at: T0 + index + 1 })));
    }

    const page = await readEvents(h, key);
    expect(page.events.map((entry) => [entry.id, entry.cycleId, entry.cr])).toEqual(
      cases.map(([cycleId, cr], index) => [ids[index], cycleId, cr]).reverse(),
    );
  });

  test("a cycle unknown to the project is refused with a 400 naming cycleId, another project's included", async () => {
    const { h, key } = project();
    const other = addProject(h, "other-subject");
    // Cycle ids are numbered within each project: the other project files one
    // cycle more than this one, so its active cycle's id is one this project lacks.
    pendingCycle(h, other, "THEIRS-0");
    const theirs = activeCycle(h, other, "THEIRS-1");
    activeCycle(h, key, "OURS-1");
    expect(h.store.findCyclePlanEntry(other, theirs.cycleId)?.id).toBe(theirs.cycleId);
    expect(h.store.findCyclePlanEntry(key, theirs.cycleId)).toBeNull();

    await expectRefusedNaming(h, key, await postEvent(h, event(key, { cycleId: 987_654_321 })), "cycleId");
    await expectRefusedNaming(h, key, await postEvent(h, event(key, { cycleId: theirs.cycleId })), "cycleId");
  });

  test("a cycle id that is not an integer is refused with a 400 naming cycleId", async () => {
    const { h, key } = project();
    const { cycleId } = activeCycle(h, key, "OURS-1");
    for (const bad of [String(cycleId), cycleId + 0.5, null, true]) {
      await expectRefusedNaming(h, key, await postEvent(h, event(key, { cycleId: bad })), "cycleId");
    }
  });

  test("a CR contradicting its cycle's is refused, and nothing is stored", async () => {
    const { h, key } = project();
    const { cycleId } = activeCycle(h, key, "ALPHA-1");

    const res = await postEvent(h, event(key, { cycleId, cr: "BETA-2" }));

    // The status is not named for this refusal; a refusal it must be, naming the CR.
    expect([400, 409], JSON.stringify(res.body)).toContain(res.status);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain("beta-2");
    expect((await readEvents(h, key)).events).toEqual([]);
  });

  test("a CR alone needs no plan and no queue entry, and an event may name neither", async () => {
    const { h, key } = project();
    setSystemTime(new Date(T0 + 1));
    const alone = await recordedEvent(h, event(key, { type: "gap analysis started", cr: "NEVER-PLANNED-9" }));
    setSystemTime(new Date(T0 + 2));
    const neither = await recordedEvent(h, event(key, { type: "routing change", text: "track 2 takes the next CR" }));

    expect((await readEvents(h, key)).events).toEqual([
      { id: neither, type: "routing change", reporter: "mainline", text: "track 2 takes the next CR", at: T0 + 2 },
      { id: alone, type: "gap analysis started", reporter: "mainline", text: "which route reads the events?", at: T0 + 1, cr: "NEVER-PLANNED-9" },
    ]);
  });
});

describe("an orchestrator event's reporter", () => {
  test("needs no registration, and no agent row is made for it", async () => {
    const { h, key } = project();
    await recordedEvent(h, event(key, { reporter: "an orchestrator never registered" }));

    expect((await readEvents(h, key)).events.map((entry) => entry.reporter)).toEqual(["an orchestrator never registered"]);
    expect(await liveAgent(h, key, "an orchestrator never registered")).toBeUndefined();
  });

  test("keeps no registered agent alive: its row ages as it would with no event", async () => {
    const { h, key } = project();
    await setLiveness(h, key, { t1_ms: 500, t2_ms: 1_000, t3_ms: 60_000 });
    await startedSession(h, { projectKey: key, agentId: "mainline", role: "ORCHESTRATOR", actor: "orchestrator", startedAt: T0 });
    expect((await liveAgent(h, key, "mainline"))?.liveness).toBe("online");

    setSystemTime(new Date(T0 + 700));
    const before = await liveAgent(h, key, "mainline");
    expect(before?.liveness).toBe("stale");
    await recordedEvent(h, event(key, { reporter: "mainline" }));

    expect(await liveAgent(h, key, "mainline")).toEqual(before);
  });
});

describe("an orchestrator event's time", () => {
  const cases: Array<[string, unknown]> = [
    ["a negative instant", -1],
    ["a fraction", T0 + 0.5],
    ["a text", String(T0)],
    ["null", null],
    ["more than five minutes ahead of the board's clock", T0 + 5 * 60_000 + 1],
  ];
  for (const [name, at] of cases) {
    test(`is refused with a 400 naming at for ${name}, as a session's startedAt is`, async () => {
      const { h, key } = project();
      await expectRefusedNaming(h, key, await postEvent(h, event(key, { at })), "at");
    });
  }

  test("a little ahead of the board's clock is accepted as given", async () => {
    const { h, key } = project();
    await recordedEvent(h, event(key, { at: T0 + 60_000 }));
    expect((await readEvents(h, key)).events.map((entry) => entry.at)).toEqual([T0 + 60_000]);
  });
});

describe("an orchestrator event refused before anything is stored", () => {
  for (const field of ["type", "reporter", "text"]) {
    const bad: Array<[string, unknown]> = [
      ["missing", undefined],
      ["empty", ""],
      ["given as a number", 7],
      ["given as null", null],
      ["given as a list", ["x"]],
    ];
    for (const [name, value] of bad) {
      test(`${field} ${name} is refused with a 400 naming ${field}`, async () => {
        const { h, key } = project();
        const body = event(key);
        if (value === undefined) delete body[field];
        else body[field] = value;
        await expectRefusedNaming(h, key, await postEvent(h, body), field);
      });
    }
  }

  for (const extra of ["bogus", "agentId", "session", "body"]) {
    test(`a field the event does not have is refused with a 400 naming it: ${extra}`, async () => {
      const { h, key } = project();
      await expectRefusedNaming(h, key, await postEvent(h, event(key, { [extra]: "x" })), extra);
    });
  }

  test("an unknown project is refused as the session routes refuse it, and the project's events stay empty", async () => {
    const { h, key } = project();
    const unknown = crypto.randomUUID();

    const res = await postEvent(h, event(unknown));
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.ok).toBe(false);
    expect(errorOf(res)).toContain(`unknown project: ${unknown}`);

    const malformed = await postEvent(h, event("not-a-key"));
    expect(malformed.status, JSON.stringify(malformed.body)).toBe(400);
    expect(errorOf(malformed)).toContain("projectkey must be a uuid");

    // A refusal of a stranger's key writes nothing under any project.
    await recordedEvent(h, event(key, { text: "the only one" }));
    expect((await readEvents(h, key)).events.map((entry) => entry.text)).toEqual(["the only one"]);
  });
});

describe("orchestrator events are a record", () => {
  test("each post is one event: two alike are two, and a later one changes no earlier one", async () => {
    const { h, key } = project();
    const first = await recordedEvent(h, event(key, { at: T0 - 2 }));
    const second = await recordedEvent(h, event(key, { at: T0 - 2 }));
    expect(second).not.toEqual(first);
    const before = (await readEvents(h, key)).events;
    expect(before.length).toBe(2);

    await recordedEvent(h, event(key, { type: "ruling given", text: "the board's own reads", at: T0 - 1 }));

    const after = await readEvents(h, key);
    expect(after.totalCount).toBe(3);
    expect(after.events.slice(1)).toEqual(before);
    expect(after.events.map((entry) => entry.id)).toEqual([after.events[0]!.id, second, first]);
  });

  test("no retention setting evicts one: neither the project's run cap nor the telemetry cap", async () => {
    writeConfig(serverConfigDir(), {
      telemetry_retention: {
        description: "Session state and spend reports kept per project.",
        recommended: 10_000,
        min: 1,
        max: 1_000_000,
        value: 1,
      },
    });
    const { h, key } = project();
    const capped = await send(h, `/api/v2/projects/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ retention: 2 }),
    });
    expect(capped.status, await capped.clone().text()).toBe(200);

    const ids: unknown[] = [];
    for (let n = 0; n < 6; n++) {
      setSystemTime(new Date(T0 + n));
      ids.push(await recordedEvent(h, event(key, { text: `event ${n}` })));
      h.store.recordTestEvent(key, "beta-green", {
        summary: { total: 1, passed: 1, failed: 0, pending: 0, duration_ms: 1 },
        tree: [],
      });
    }
    const id = await startedSession(h, { projectKey: key, agentId: "alpha-green", role: "GREEN", startedAt: T0 });
    for (let n = 0; n < 3; n++) {
      setSystemTime(new Date(T0 + 10 + n));
      const res = await send(h, "/api/v2/sessions/state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectKey: key, session: id, state: n % 2 === 0 ? "working" : "blocked" }),
      });
      expect(res.status).toBe(200);
    }

    const page = await readEvents(h, key);
    expect(page.totalCount).toBe(6);
    expect(page.events.map((entry) => entry.id)).toEqual([...ids].reverse());
  });

  test("deleting the project removes its events", async () => {
    const { h, key } = project();
    await recordedEvent(h, event(key));
    expect(h.store.archiveProject(key)).toBe(true);

    const deleted = await send(h, `/api/v2/projects/${key}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userApproved: true }),
    });
    expect(deleted.status).toBe(200);

    // The same key, added again, holds no event of the deleted project.
    h.store.addProject({ key, name: "session-subject", type: "backend", sutRoot: "/tmp/session-subject" });
    const page = await readEvents(h, key);
    expect(page.events).toEqual([]);
    expect(page.totalCount).toBe(0);
  });
});

describe("recording an orchestrator event", () => {
  test("announces a change on the project's events stream, for its project only", async () => {
    const { h, key } = project();
    const heard: Array<[string, string | undefined]> = [];
    const stop = h.store.onChange((kind, projectKey) => heard.push([kind, projectKey]));
    try {
      await startedSession(h, { projectKey: key, agentId: "alpha-red", role: "RED" });
      // A start announces its session as a `sessions` change (and its agent's row on `agents`), never on `events`.
      expect(heard).toContainEqual(["sessions", key]);
      expect(heard).not.toContainEqual(["events", key]);
      heard.length = 0;

      await recordedEvent(h, event(key));

      // The event is announced on the `events` stream, once, and touches no agent row.
      expect(heard).toEqual([["events", key]]);
    } finally {
      stop();
    }
  });
});
