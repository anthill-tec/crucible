// The timeline's one read of a stretch gives each gate's outcome, passed or
// failed, with its time, its CR and its lane, as the board's gate milestones
// have it; and each orchestrator's events stand on the lane of the
// orchestrator that reported them, a track's own included, never on the
// project's one.
//
// A gate on the read: {id, at, outcome: "passed" | "failed", cr, lane}. `id`
// is the milestone's event id, `at` the instant the board recorded it, `cr`
// the CR the milestone is labelled with, `lane` the lane of the orchestrator
// that posted it. A gate is a point record: in the stretch when its time is,
// `since` inclusive and `until` exclusive. A lane a gate stands on is one of
// the read's lanes.
//
// The wire is described in tests/helpers/timeline-board.ts. Every board runs
// in process on a scratch store; the clock is set for every record.
import { afterEach, describe, expect, test } from "bun:test";
import { recordedEvent } from "../helpers/orchestrator-events.ts";
import { postJson } from "../helpers/run-stream-harness.ts";
import { MINUTE, ORCH, T0, clock, stopTimelineBoards, timeline, timelineBoard } from "../helpers/timeline-board.ts";
import type { Board } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

const ORCH_LANE = `orchestrator:${ORCH}`;
/** A track's own orchestrator, beside the project's. */
const TRACK = "track-2-orchestrator";
const TRACK_LANE = `orchestrator:${TRACK}`;

interface GateWire {
  id: unknown;
  at: number;
  outcome: string;
  cr?: string;
  lane: string;
  [key: string]: unknown;
}

function gatesOf(read: unknown): GateWire[] {
  const gates = (read as { gates?: unknown }).gates;
  expect(Array.isArray(gates), `the read carries its gates: ${JSON.stringify(Object.keys(read as object))}`).toBe(true);
  return gates as GateWire[];
}

async function registerTrack(b: Board): Promise<void> {
  const res = await postJson(b.h, "/api/v2/agents/register", { projectKey: b.key, agentId: TRACK, role: "ORCHESTRATOR" });
  expect(res.status, `register: ${JSON.stringify(res.body)}`).toBe(200);
}

/** A pre-merge gate on `cr` posted by `agentId` at `ms`; answers its event id. */
async function gateAt(b: Board, agentId: string, ms: number, cr: string, outcome: "pass" | "fail"): Promise<unknown> {
  clock(ms);
  const res = await postJson(b.h, "/api/v2/milestones", {
    projectKey: b.key,
    agentId,
    type: "pre-merge-gate",
    label: cr,
    outcome,
    passed: outcome === "pass" ? 120 : 119,
    failed: outcome === "pass" ? 0 : 1,
    ...(outcome === "fail" ? { failingTests: ["bun > the gate's one failure"] } : {}),
  });
  expect(res.status, `gate: ${JSON.stringify(res.body)}`).toBe(201);
  return res.body.event;
}

async function eventAt(b: Board, reporter: string, ms: number, type: string, cr: string): Promise<unknown> {
  clock(ms);
  return recordedEvent(b.h, { projectKey: b.key, type, reporter, text: `${type} on ${cr}`, cr });
}

describe("the read gives each gate's outcome, with its time, its CR and its lane", () => {
  test("a failed and then a passed gate in the stretch are given oldest first, each as passed or failed, at its time, on its CR, on its orchestrator's lane", async () => {
    const b = await timelineBoard("timeline-gates");
    const failed = await gateAt(b, ORCH, m(20), "CR-A", "fail");
    const passed = await gateAt(b, ORCH, m(40), "CR-A", "pass");

    const read = await timeline(b, m(0), m(60));
    const gates = gatesOf(read);
    expect(gates).toHaveLength(2);
    expect(gates[0]).toMatchObject({ at: m(20), outcome: "failed", cr: "CR-A", lane: ORCH_LANE });
    expect(String(gates[0]!.id)).toBe(String(failed));
    expect(gates[1]).toMatchObject({ at: m(40), outcome: "passed", cr: "CR-A", lane: ORCH_LANE });
    expect(String(gates[1]!.id)).toBe(String(passed));
    expect(read.lanes.map((l) => l.id), "the gates' lane is one of the read's lanes").toContain(ORCH_LANE);
  });

  test("a gate is a point record: one at the stretch's start is in it, one at its end is not, and one before it is not", async () => {
    const b = await timelineBoard("timeline-gates-edges");
    await gateAt(b, ORCH, m(5), "CR-A", "fail");
    const atStart = await gateAt(b, ORCH, m(10), "CR-A", "pass");
    await gateAt(b, ORCH, m(30), "CR-B", "pass");

    const gates = gatesOf(await timeline(b, m(10), m(30)));
    expect(gates.map((g) => String(g.id))).toEqual([String(atStart)]);
  });

  test("a track's gate stands on the track's own orchestrator's lane, never on the project's one, and that lane is read even with nothing else on it", async () => {
    const b = await timelineBoard("timeline-gates-track");
    await registerTrack(b);
    await gateAt(b, ORCH, m(15), "CR-A", "pass");
    await gateAt(b, TRACK, m(25), "CR-T", "fail");

    const read = await timeline(b, m(0), m(60));
    const gates = gatesOf(read);
    expect(gates.map((g) => [g.cr, g.outcome, g.lane])).toEqual([
      ["CR-A", "passed", ORCH_LANE],
      ["CR-T", "failed", TRACK_LANE],
    ]);
    const lanes = read.lanes.map((l) => l.id);
    expect(lanes).toContain(TRACK_LANE);
    expect(read.lanes.find((l) => l.id === TRACK_LANE)).toMatchObject({ kind: "orchestrator", orchestrator: TRACK });
  });

  test("a stretch with no gate gives an empty list, never a missing one", async () => {
    const b = await timelineBoard("timeline-no-gates");
    await gateAt(b, ORCH, m(90), "CR-A", "pass");

    expect(gatesOf(await timeline(b, m(0), m(60)))).toEqual([]);
  });
});

describe("each orchestrator's events stand on its own lane", () => {
  test("a track's own event stands on the track's orchestrator's lane, and the project's on the project's, neither on the other's", async () => {
    const b = await timelineBoard("timeline-track-events");
    await registerTrack(b);
    const mainline = await eventAt(b, ORCH, m(10), "ruling-asked", "CR-A");
    const track = await eventAt(b, TRACK, m(20), "ruling-asked", "CR-T");

    const read = await timeline(b, m(0), m(60));
    expect(read.events.map((e) => [String(e.id), e.reporter, e.lane])).toEqual([
      [String(mainline), ORCH, ORCH_LANE],
      [String(track), TRACK, TRACK_LANE],
    ]);
    expect(read.lanes.map((l) => l.id)).toEqual(expect.arrayContaining([ORCH_LANE, TRACK_LANE]));
  });
});
