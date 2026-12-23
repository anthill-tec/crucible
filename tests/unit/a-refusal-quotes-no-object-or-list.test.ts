// A refusal of a reported body names the field it refuses, and never repeats
// what an object or a list sent in that field held: it may quote a short
// plain value, never a container's contents. The orchestrator event's route
// and the four session routes are held to it as the Sandesh message route is
// (its own suite pins that one), since their fields are checked by the same
// code. Each refusal stores nothing.
//
// Every board runs in process on a ":memory:" store; the clock is fixed with
// bun:test's `setSystemTime`, which the in-process board reads too.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { bootInProcess } from "../helpers/run-stream-harness.ts";
import type { Answer } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture } from "../helpers/server-limits-fixture.ts";
import {
  addProject,
  endSession,
  errorOf,
  listSessions,
  readSession,
  reportSpend,
  reportState,
  startSession,
  startedSession,
} from "../helpers/agent-sessions.ts";
import { postEvent, readEvents } from "../helpers/orchestrator-events.ts";

/** 2026-12-28T10:00:00Z. */
const T0 = Date.UTC(2026, 11, 28, 10, 0, 0);

/** A value no refusal may repeat: it is only ever put inside an object or a list. */
const MARKER = "marker-held-inside-5e92";

/** An object or a list holding the marker, each a shape a text or number field may be sent in. */
const CONTAINERS: Array<[string, unknown]> = [
  ["an object", { note: MARKER }],
  ["a list", [MARKER]],
  ["a nested list", [[MARKER]]],
  ["a nested object", { outer: { inner: MARKER } }],
  ["a list holding an object", [{ note: MARKER }]],
];

/** A list holding the marker, each a shape an object field may be sent in. */
const LISTS = CONTAINERS.filter(([, value]) => Array.isArray(value));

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

/** The answer is a refusal (`status`) naming each of `names`, and repeats nothing the marker's container held. */
function expectQuietRefusal(res: Answer, status: number, names: string[], sent: string): void {
  expect(res.status, `${sent}: ${JSON.stringify(res.body)}`).toBe(status);
  expect(res.body.ok).toBe(false);
  for (const name of names) expect(errorOf(res), `${sent}: ${JSON.stringify(res.body)}`).toContain(name.toLowerCase());
  expect(JSON.stringify(res.body), sent).not.toContain(MARKER);
}

describe("a refusal of an orchestrator event", () => {
  const event = (key: string, fields: Record<string, unknown>): Record<string, unknown> => ({
    projectKey: key,
    type: "ruling asked",
    reporter: "mainline",
    text: "which route reads the events?",
    ...fields,
  });

  for (const field of ["type", "reporter", "text", "cycleId", "cr", "at", "projectKey"]) {
    test(`repeats nothing an object or a list held in place of ${field}, still naming it, and records nothing`, async () => {
      const { h, key } = project();
      for (const [shape, value] of CONTAINERS) {
        const res = await postEvent(h, event(key, { [field]: value }));
        expectQuietRefusal(res, 400, [field], `${field} sent as ${shape}`);
      }
      const page = await readEvents(h, key);
      expect(page.events).toEqual([]);
      expect(page.totalCount).toBe(0);
    });
  }

  test("still quotes a short plain value it refuses", async () => {
    const { h, key } = project();

    const res = await postEvent(h, event(key, { cycleId: "seven-ish" }));

    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(String(res.body.error)).toContain("seven-ish");
  });
});

describe("a refusal of a session start", () => {
  const start = (key: string, fields: Record<string, unknown>): Record<string, unknown> => ({
    projectKey: key,
    agentId: "quiet-red",
    role: "RED",
    ...fields,
  });

  /** Each field, the names its refusal carries, the shapes it is sent in, and the start holding a value in its place. */
  const cases: Array<[string, string[], Array<[string, unknown]>, (key: string, value: unknown) => Record<string, unknown>]> = [
    ...["agentId", "role", "actor", "billing", "harness", "provider", "model", "effort", "cr", "startedAt", "cycleId", "dispatchedBy", "plan"].map(
      (field): [string, string[], Array<[string, unknown]>, (key: string, value: unknown) => Record<string, unknown>] => [
        field,
        [field],
        CONTAINERS,
        (key, value) => start(key, { [field]: value }),
      ],
    ),
    ["cap", ["cap"], LISTS, (key, value) => start(key, { cap: value })],
    ["cap.costUsd", ["cap.costUsd"], CONTAINERS, (key, value) => start(key, { cap: { costUsd: value } })],
    ["cap.tokens", ["cap.tokens"], CONTAINERS, (key, value) => start(key, { cap: { tokens: value } })],
    ["spend", ["spend"], LISTS, (key, value) => start(key, { spend: value })],
    ["spend.tokens", ["spend.tokens"], LISTS, (key, value) => start(key, { spend: { tokens: value } })],
    ["spend.tokens.input", ["spend.tokens.input"], CONTAINERS, (key, value) => start(key, { spend: { tokens: { input: value } } })],
    ["spend.contextTokens", ["spend.contextTokens"], CONTAINERS, (key, value) => start(key, { spend: { contextTokens: value } })],
    ["spend.costUsd", ["spend.costUsd"], CONTAINERS, (key, value) => start(key, { spend: { costUsd: value } })],
  ];

  for (const [field, names, shapes, body] of cases) {
    test(`repeats nothing an object or a list held in place of ${field}, still naming it, and starts nothing`, async () => {
      const { h, key } = project();
      for (const [shape, value] of shapes) {
        const res = await startSession(h, body(key, value));
        expectQuietRefusal(res, 400, names, `${field} sent as ${shape}`);
      }
      expect(await listSessions(h, key)).toEqual([]);
    });
  }

  test("still quotes a short plain value it refuses", async () => {
    const { h, key } = project();

    const res = await startSession(h, start(key, { role: "REDDISH" }));

    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(String(res.body.error)).toContain("REDDISH");
  });
});

describe("a refusal of a report on an open session", () => {
  /** Each report, its route, and a well-formed body naming the session. */
  const reports: Array<[string, (h: BoardHandle, body: Record<string, unknown>) => Promise<Answer>, Record<string, unknown>]> = [
    ["a spend report", reportSpend, { spend: { costUsd: 1.25 } }],
    ["a state report", reportState, { state: "working" }],
    ["an end", endSession, { endState: "done" }],
  ];

  /** Each report's own fields, the names its refusal carries, the shapes it is sent in, and where the value goes. */
  const fieldCases: Array<[string, string, string[], Array<[string, unknown]>, (value: unknown) => Record<string, unknown>]> = [
    ["a spend report", "spend", ["spend"], LISTS, (value) => ({ spend: value })],
    ["a spend report", "spend.tokens", ["spend.tokens"], LISTS, (value) => ({ spend: { tokens: value } })],
    ["a spend report", "spend.tokens.output", ["spend.tokens.output"], CONTAINERS, (value) => ({ spend: { tokens: { output: value } } })],
    ["a spend report", "spend.costUsd", ["spend.costUsd"], CONTAINERS, (value) => ({ spend: { costUsd: value } })],
    ["a state report", "state", ["state"], CONTAINERS, (value) => ({ state: value })],
    ["a state report", "message", ["message"], CONTAINERS, (value) => ({ state: "working", message: value })],
    ["an end", "endState", ["endState"], CONTAINERS, (value) => ({ endState: value })],
    ["an end", "endedAt", ["endedAt"], CONTAINERS, (value) => ({ endState: "done", endedAt: value })],
    ["an end", "verdict", ["verdict"], CONTAINERS, (value) => ({ endState: "done", verdict: value })],
    ["an end", "acsMet", ["acsMet"], CONTAINERS, (value) => ({ endState: "done", acsMet: value })],
  ];

  for (const [report, field, names, shapes, fields] of fieldCases) {
    test(`${report} repeats nothing an object or a list held in place of ${field}, still naming it, and changes nothing`, async () => {
      const { h, key } = project();
      const session = await startedSession(h, { projectKey: key, agentId: "quiet-red", role: "RED" });
      const before = await readSession(h, key, session);
      const send = reports.find(([name]) => name === report)![1];
      for (const [shape, value] of shapes) {
        const res = await send(h, { projectKey: key, session, ...fields(value) });
        expectQuietRefusal(res, 400, names, `${field} sent as ${shape}`);
      }
      expect(await readSession(h, key, session)).toEqual(before);
    });
  }

  for (const [report, send, wellFormed] of reports) {
    test(`${report} repeats nothing an object or a list held in place of the session it names, still naming it, and changes nothing`, async () => {
      const { h, key } = project();
      const session = await startedSession(h, { projectKey: key, agentId: "quiet-red", role: "RED" });
      const before = await readSession(h, key, session);
      for (const [shape, value] of CONTAINERS) {
        const res = await send(h, { projectKey: key, ...wellFormed, session: value });
        expectQuietRefusal(res, 400, ["session"], `session sent as ${shape}`);
      }
      expect(await readSession(h, key, session)).toEqual(before);
    });

    test(`${report} repeats nothing an object or a list held in place of the agent beside the session it names, and changes nothing`, async () => {
      const { h, key } = project();
      const session = await startedSession(h, { projectKey: key, agentId: "quiet-red", role: "RED" });
      const before = await readSession(h, key, session);
      for (const [shape, value] of CONTAINERS) {
        const res = await send(h, { projectKey: key, ...wellFormed, session, agentId: value });
        const sent = `agentId sent as ${shape}`;
        expect([400, 409], `${sent}: ${JSON.stringify(res.body)}`).toContain(res.status);
        expect(res.body.ok).toBe(false);
        expect(errorOf(res), sent).toContain("agent");
        expect(JSON.stringify(res.body), sent).not.toContain(MARKER);
      }
      expect(await readSession(h, key, session)).toEqual(before);
    });
  }
});
