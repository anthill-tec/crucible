// View codecs live in a registry of their own, beside the report codecs
// (CR-CRU-201 §S1, AC1). A view codec fills an open run's live state from its
// held stream and is never the run's record.
//
// The view registry's own contents and health's codec lists are read by the
// codecs they name, driven through the ingest in
// tests/unit/health-names-the-codecs-it-decodes.test.ts.
//
// What is held here:
//  - the refusals: `bun-console`, which the stream route takes as a view
//    stream, is unknown to every report route — sent as a body report, a raw
//    report (`dataPath`), or as a close's codec, it is a 400 naming it as an
//    unknown codec, nothing stored and the run left open.
//
// SAFETY: every board is in process (no socket) on ":memory:".
import { describe, test, expect, afterEach } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import {
  bootInProcess,
  openRun,
  postJson,
  readyProject,
  sendBatch,
  utf8,
  type Answer,
} from "../helpers/run-stream-harness.ts";
import { PLAIN_RUN } from "../fixtures/bun-console-live-captures.ts";

const handles: BoardHandle[] = [];

afterEach(() => {
  while (handles.length > 0) handles.pop()?.stop();
});

function boot(): BoardHandle {
  const handle = bootInProcess();
  handles.push(handle);
  return handle;
}

/** The view codec this CR registers. */
const VIEW_CODEC = "bun-console";

// ── The refusals ────────────────────────────────────────────────────────────

const AGENT = "view-refused";

interface Subject {
  handle: BoardHandle;
  key: string;
  runId: string;
}

/** An open run that holds a bun-console view stream: the route takes it first, so a refusal below is about the report routes. */
async function viewStreamingRun(): Promise<Subject> {
  const handle = boot();
  const key = await readyProject(handle, [AGENT], "view-refusals");
  const runId = await openRun(handle, key, AGENT, { stack: "bun", tier: "unit" });
  const head = PLAIN_RUN.slice(0, PLAIN_RUN.indexOf("(skip)"));
  const res = await sendBatch(handle, runId, { projectKey: key, agentId: AGENT, from: 0, data: head, codec: VIEW_CODEC });
  expect(res.status, `the view stream batch: ${JSON.stringify(res.body)}`).toBe(200);
  expect(res.body.held).toBe(utf8(head));
  return { handle, key, runId };
}

function eventIds(s: Subject): string[] {
  return s.handle.store.listEvents(s.key, Number.MAX_SAFE_INTEGER).map((e) => e.id);
}

/** A 400 naming bun-console as an unknown codec, nothing stored, the run still open. */
function expectUnknownCodec(s: Subject, res: Answer, before: string[]): void {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.ok).toBe(false);
  expect(String(res.body.error)).toContain(`unknown codec: ${VIEW_CODEC}`);
  expect(eventIds(s)).toEqual(before);
  expect(s.handle.store.getRun(s.runId)?.state).toBe("open");
}

describe("bun-console, taken by the stream route as a view stream, is unknown to every report route", () => {
  test("sent as a body report (`data`) on POST /api/v2/runs: a 400 naming it an unknown codec, nothing stored", async () => {
    const s = await viewStreamingRun();
    const before = eventIds(s);
    const res = await postJson(s.handle, "/api/v2/runs", {
      projectKey: s.key,
      agentId: AGENT,
      codec: VIEW_CODEC,
      data: PLAIN_RUN,
    });
    expectUnknownCodec(s, res, before);
  });

  test("sent as a raw report (`dataPath`) on POST /api/v2/runs: a 400 naming it an unknown codec, nothing stored", async () => {
    const s = await viewStreamingRun();
    const before = eventIds(s);
    const res = await postJson(s.handle, "/api/v2/runs", {
      projectKey: s.key,
      agentId: AGENT,
      codec: VIEW_CODEC,
      dataPath: "/tmp/no-such-bun-console.log",
    });
    expectUnknownCodec(s, res, before);
  });

  test("named as the close's codec for the run holding its view stream: a 400 naming it an unknown codec, the run left open", async () => {
    const s = await viewStreamingRun();
    const before = eventIds(s);
    const res = await postJson(s.handle, "/api/v2/runs", {
      projectKey: s.key,
      agentId: AGENT,
      runId: s.runId,
      codec: VIEW_CODEC,
    });
    expectUnknownCodec(s, res, before);
    // The view stream is still held: the live state was not touched by the refusal.
    expect(s.handle.store.runLive(s.runId)?.completed).toBe(2);
  });
});
