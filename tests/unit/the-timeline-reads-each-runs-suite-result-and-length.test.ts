// What the Timeline draws close in and on an event's flag comes from its one
// read of a stretch (storyboard F45, points 16 and 20): close in, a run is a
// bar as long as it took, with its suite and its result in words (unit: 2 of
// 37 failed); a run whose length nobody reported stays a tick; and an event's
// flag carries what the orchestrator reported.
//
// So each test run on the read carries, beside what it already did:
//   tier        the tier the board filed it under (its suite)
//   total       how many tests it ran, and
//   failed      how many of them failed, as its summary holds them
//   durationMs  how long it took, as its runner reported it (the summary's
//               `duration_ms`); absent on a run with no such report, a
//               compile's included
// and each orchestrator event carries `text`, its words as reported.
//
// The wire is described in tests/helpers/timeline-board.ts. Every board runs
// in process on a scratch store; the clock is set for every record.
import { afterEach, describe, expect, test } from "bun:test";
import { recordedEvent } from "../helpers/orchestrator-events.ts";
import { MINUTE, ORCH, T0, clock, compileAt, runOf, stopTimelineBoards, timeline, timelineBoard } from "../helpers/timeline-board.ts";
import type { Board } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

/** A test run of `tier` filed at `ms`: `total` tests, `failed` of them failed, in `durationMs`. */
function runOfTier(b: Board, agentId: string, ms: number, tier: string, total: number, failed: number, durationMs: number): string {
  clock(ms);
  return b.h.store.recordTestEvent(
    b.key,
    agentId,
    {
      summary: { total, passed: total - failed, failed, pending: 0, duration_ms: durationMs },
      tree: [],
      raw: "runner output the timeline never shows",
    },
    { tier: tier as never },
  ).id;
}

describe("each test run on the read carries its suite, its result and how long it took", () => {
  test("a unit run of 37 tests, 2 failed, in 90 s reads tier unit, 37 and 2, and 90000 ms", async () => {
    const b = await timelineBoard("timeline-run-length");
    const id = runOfTier(b, "coder-1", m(20), "unit", 37, 2, 90_000);

    const run = runOf(await timeline(b, m(0), m(60)), id);
    expect(run).toMatchObject({ outcome: "failed", tier: "unit", total: 37, failed: 2, durationMs: 90_000 });
  });

  test("each run keeps its own figures: an integration run beside a unit run reads its own tier, tests and length", async () => {
    const b = await timelineBoard("timeline-run-lengths");
    const unit = runOfTier(b, "coder-1", m(10), "unit", 12, 0, 4_000);
    const integration = runOfTier(b, "coder-1", m(30), "integration", 5, 1, 61_500);

    const read = await timeline(b, m(0), m(60));
    expect(runOf(read, unit)).toMatchObject({ outcome: "passed", tier: "unit", total: 12, failed: 0, durationMs: 4_000 });
    expect(runOf(read, integration)).toMatchObject({ outcome: "failed", tier: "integration", total: 5, failed: 1, durationMs: 61_500 });
  });

  test("beside a run that reported its length, a compile, whose length nobody reports, carries none", async () => {
    const b = await timelineBoard("timeline-compile-length");
    const id = compileAt(b, "coder-1", m(15));
    const timed = runOfTier(b, "coder-1", m(25), "unit", 3, 0, 2_500);

    const read = await timeline(b, m(0), m(60));
    expect(runOf(read, timed)).toMatchObject({ tier: "unit", durationMs: 2_500 });
    const compile = runOf(read, id);
    expect(compile).toMatchObject({ kind: "compile", outcome: "failed" });
    expect("durationMs" in compile, "a compile stays a tick").toBe(false);
  });
});

describe("each orchestrator event on the read carries what it reported", () => {
  test("an event's words are given as the orchestrator wrote them, beside its type", async () => {
    const b = await timelineBoard("timeline-event-words");
    clock(m(25));
    const id = await recordedEvent(b.h, {
      projectKey: b.key,
      type: "ruling-asked",
      reporter: ORCH,
      text: "which cap holds <b>for</b> the fix",
      cr: "CR-A",
    });

    const read = await timeline(b, m(0), m(60));
    expect(read.events).toHaveLength(1);
    expect(String(read.events[0]!.id)).toBe(String(id));
    expect(read.events[0]).toMatchObject({ type: "ruling-asked", text: "which cap holds <b>for</b> the fix", at: m(25) });
  });
});
