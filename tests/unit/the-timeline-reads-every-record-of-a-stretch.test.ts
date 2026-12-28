// The timeline's one read of a stretch of time gives every session, run, state
// change, cycle, merge, orchestrator event and message the board holds of it,
// each at the time the board orders it by, with its CR where it has one, and
// on its own lane:
//
//   - a session from its start to its end, saying whether it is running,
//     done, abandoned or of unknown end, its cost by the one rule, and its
//     spend over time from the reports still kept, led by the last report
//     before the stretch, which says where the spend stood;
//   - every kind of run by its outcome, at its filed time, on the lane of its
//     agent's session that stood then, else its recorded role's, else the
//     lane for the unknown — never by what its agent's id reads like;
//   - a state change at its report, a cycle from its activation to its end, a
//     merge at its plan's close, an event at its `at`, a message at its
//     `sentAt`;
//   - a voided or superseded CR's work too: it happened;
//   - a lane's spend read as the queue reads a CR's, the kinds of cost never
//     added together, and what is unknown read unknown.
//
// A stretch has two ends: a span is in it when any part of it is, a point
// when its time is, `since` inclusive and `until` exclusive, so two stretches
// side by side miss nothing and say no point twice.
//
// The wire is described in tests/helpers/timeline-board.ts. Every board runs
// in process on a scratch store; the clock is set for every record.
import { afterEach, describe, expect, test } from "bun:test";
import { M, billed, harnessCost, mergedPlan, planned, superseded, unsaid, voided } from "../helpers/activity-board.ts";
import { endSession, reportSpend, reportState, setLiveness, startedSession } from "../helpers/agent-sessions.ts";
import { filePlanOf, moveCycle } from "../helpers/cr-declaration-board.ts";
import { recordedEvent } from "../helpers/orchestrator-events.ts";
import { SANDESH_STORE, filedMessage, sandeshMetadata, sandeshRecord, sentAtOf } from "../helpers/sandesh-messages.ts";
import {
  HOUR,
  MINUTE,
  ORCH,
  T0,
  abortedRunAt,
  clock,
  compileAt,
  laneOf,
  runAt,
  runOf,
  sessionOf,
  stopTimelineBoards,
  timeline,
  timelineBoard,
} from "../helpers/timeline-board.ts";
import type { Board } from "../helpers/timeline-board.ts";

afterEach(stopTimelineBoards);

/** `n` minutes after T0. */
function m(n: number): number {
  return T0 + n * MINUTE;
}

const ORCH_LANE = `orchestrator:${ORCH}`;

/** A board whose project Sandesh knows as Crucible, its orchestrator at `Mainline - Crucible`; sessions tombstone after 6 hours. */
async function mappedBoard(name: string): Promise<Board> {
  const b = await timelineBoard(name, ["9.1.0"]);
  await setLiveness(b.h, b.key, { t1_ms: HOUR, t2_ms: 6 * HOUR, t3_ms: 12 * HOUR });
  b.h.store.applyProjectMetadata(b.key, {
    set: sandeshMetadata("Crucible", "Mainline - Crucible", ORCH),
    unset: [],
  });
  return b;
}

/** A message from Sandesh's orchestrator to this project's, sent at `ms`. */
async function messageAt(b: Board, id: number, ms: number): Promise<void> {
  clock(ms);
  await filedMessage(
    b.h,
    sandeshRecord({
      id,
      sentAt: sentAtOf(ms),
      subject: `message ${id}`,
      from: { address: "Mainline - Sandesh", project: "Sandesh" },
      recipients: [{ address: "Mainline - Crucible", project: "Crucible", role: "to" }],
    }),
  );
}

async function spendAt(b: Board, session: string, ms: number, spend: Record<string, unknown>): Promise<void> {
  clock(ms);
  const res = await reportSpend(b.h, { projectKey: b.key, session, spend });
  expect(res.status, `spend: ${JSON.stringify(res.body)}`).toBe(200);
}

async function endAt(b: Board, session: string, ms: number, endState: string): Promise<void> {
  clock(ms);
  const res = await endSession(b.h, { projectKey: b.key, session, endState, endedAt: ms });
  expect(res.status, `end: ${JSON.stringify(res.body)}`).toBe(200);
}

async function startAt(b: Board, ms: number, body: Record<string, unknown>): Promise<string> {
  clock(ms);
  return startedSession(b.h, { projectKey: b.key, ...body });
}

async function eventAt(b: Board, ms: number, type: string, cr?: string): Promise<unknown> {
  clock(ms);
  return recordedEvent(b.h, {
    projectKey: b.key,
    type,
    reporter: ORCH,
    text: `${type} on ${cr ?? "the project"}`,
    ...(cr !== undefined ? { cr } : {}),
  });
}

/** A pay-per-token acme/flat RED session's tokens: `millions` dollars billed. */
function tokens(millions: number): Record<string, unknown> {
  return { tokens: { input: millions * M, output: 0 } };
}

interface Busy {
  b: Board;
  planId: number;
  c1: number;
  c2: number;
  ids: Record<string, string>;
  events: { onA: unknown; onS: unknown };
}

/**
 * The stretch [T0+60m, T0+180m) of a busy CR, CR-A (wave 1 of 9.1.0): its
 * red-green cycle from 30m to 105m, its verify cycle from 110m to 170m, merged
 * at 175m; CR-V voided and CR-S superseded, each with work in the stretch.
 *
 *   orchestrator  its session from 0m, running.
 *   old RED       5m–20m, and GREEN 10m–60m: both over before the stretch.
 *   RED red-one   40m–100m on the red-green cycle, acme/flat pay-per-token,
 *                 cap $5; spend reports at 50m ($1), 55m ($2) and 90m ($3); a
 *                 state `working` at 45m and `blocked` at 70m; a passing run
 *                 at 45m (before), a passing one at 60m, and at 80m a failing
 *                 one filed with no role.
 *   VERIFY        verify-one from 110m, running, no price: the harness's
 *                 $0.50 at 115m; a failed compile at 120m, a run opened at
 *                 162m and aborted at 165m, and a run at 180m (after).
 *   FIX fix-one   on CR-V, 125m–135m, abandoned, no spend reported.
 *   events        ruling-asked on CR-A at 130m, override-consented on CR-S at
 *                 145m; another at 180m and 190m (after).
 *   message       7001 from Sandesh at 140m.
 *   runs          loose-green, registered GREEN with no session, at 150m; a
 *                 run at 160m by `agent-RED-7`, with no role and no session.
 */
async function busyStretch(): Promise<Busy> {
  const b = await mappedBoard("timeline-busy");
  await planned(b, "CR-A", { wave: "1" });
  await planned(b, "CR-V", { wave: "1" });
  await planned(b, "CR-S", { wave: "2" });
  const { planId, cycleIds } = filePlanOf(b.h, b.key, "CR-A", ["red-green", "verify"]);
  const [c1, c2] = cycleIds as [number, number];
  const ids: Record<string, string> = {};

  ids.orch = await startAt(b, m(0), { agentId: ORCH, role: "ORCHESTRATOR", actor: "orchestrator" });
  ids.oldRed = await startAt(b, m(5), { agentId: "old-red", role: "RED", cr: "CR-A" });
  ids.seamGreen = await startAt(b, m(10), { agentId: "seam-green", role: "GREEN", cr: "CR-A" });
  await endAt(b, ids.oldRed, m(20), "done");
  clock(m(30));
  moveCycle(b.h, b.key, planId, c1, "active");
  ids.red = await startAt(b, m(40), {
    agentId: "red-one",
    role: "RED",
    cycleId: c1,
    provider: "acme",
    model: "flat",
    billing: "pay-per-token",
    cap: { costUsd: 5 },
    dispatchedBy: ORCH,
  });
  clock(m(45));
  await reportState(b.h, { projectKey: b.key, session: ids.red, state: "working" });
  ids.runBefore = runAt(b, "red-one", m(45), { role: "RED", cycleId: c1 });
  await spendAt(b, ids.red, m(50), tokens(1));
  await spendAt(b, ids.red, m(55), tokens(2));
  await endAt(b, ids.seamGreen, m(60), "done");
  ids.runPassed = runAt(b, "red-one", m(60), { role: "RED", cycleId: c1 });
  clock(m(70));
  await reportState(b.h, { projectKey: b.key, session: ids.red, state: "blocked" });
  ids.runFailed = runAt(b, "red-one", m(80), { failed: true, cycleId: c1 });
  await spendAt(b, ids.red, m(90), tokens(3));
  await endAt(b, ids.red, m(100), "done");
  clock(m(105));
  moveCycle(b.h, b.key, planId, c1, "done");
  clock(m(110));
  moveCycle(b.h, b.key, planId, c2, "active");
  ids.verify = await startAt(b, m(110), { agentId: "verify-one", role: "VERIFY", cycleId: c2 });
  await spendAt(b, ids.verify, m(115), { costUsd: 0.5 });
  ids.compile = compileAt(b, "verify-one", m(120), c2);
  ids.fix = await startAt(b, m(125), { agentId: "fix-one", role: "FIX", cr: "CR-V" });
  const onA = await eventAt(b, m(130), "ruling-asked", "CR-A");
  await endAt(b, ids.fix, m(135), "abandoned");
  await messageAt(b, 7001, m(140));
  const onS = await eventAt(b, m(145), "override-consented", "CR-S");
  clock(m(146));
  await superseded(b, "CR-S", "CR-A");
  clock(m(147));
  await voided(b, "CR-V");
  ids.runGreen = runAt(b, "loose-green", m(150), { role: "GREEN" });
  ids.runUnknown = runAt(b, "agent-RED-7", m(160));
  ids.runAborted = abortedRunAt(b, "verify-one", m(162), m(165), c2);
  clock(m(170));
  moveCycle(b.h, b.key, planId, c2, "done");
  clock(m(175));
  await mergedPlan(b, planId, "a1b2c3d");
  ids.runAfter = runAt(b, "verify-one", m(180), { role: "VERIFY", cycleId: c2 });
  await eventAt(b, m(180), "routing-changed", "CR-A");
  await eventAt(b, m(190), "routing-changed", "CR-A");
  clock(m(200));
  return { b, planId, c1, c2, ids, events: { onA, onS } };
}

function sorted(values: readonly unknown[]): string[] {
  return values.map((value) => String(value)).sort();
}

describe("the timeline gives every record of a stretch, at its own time and on its own lane", () => {
  test("it gives exactly the sessions any part of which falls in the stretch, each with its lane, its end and its attribution", async () => {
    const { b, c1, c2, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    expect(read).toMatchObject({ ok: true, since: m(60), until: m(180) });
    expect(sorted(read.sessions.map((s) => s.id))).toEqual(sorted([ids.orch, ids.red, ids.verify, ids.fix]));
    expect(sessionOf(read, ids.orch)).toMatchObject({
      agentId: ORCH,
      role: "ORCHESTRATOR",
      lane: ORCH_LANE,
      startedAt: m(0),
      status: "running",
    });
    expect(sessionOf(read, ids.orch).endedAt).toBeUndefined();
    expect(sessionOf(read, ids.red)).toMatchObject({
      agentId: "red-one",
      role: "RED",
      lane: "role:RED",
      startedAt: m(40),
      endedAt: m(100),
      status: "done",
      cr: "CR-A",
      cycleId: c1,
      dispatchedBy: ORCH,
      cap: { costUsd: 5 },
    });
    expect(sessionOf(read, ids.verify)).toMatchObject({
      agentId: "verify-one",
      role: "VERIFY",
      lane: "role:VERIFY",
      startedAt: m(110),
      status: "running",
      cr: "CR-A",
      cycleId: c2,
    });
    expect(sessionOf(read, ids.verify).endedAt).toBeUndefined();
    // The voided CR's session is shown: its work happened.
    expect(sessionOf(read, ids.fix)).toMatchObject({
      agentId: "fix-one",
      role: "FIX",
      lane: "role:FIX",
      startedAt: m(125),
      endedAt: m(135),
      status: "abandoned",
      cr: "CR-V",
    });
  });

  test("a session reported of unknown end reads unknown, and one still open reads running", async () => {
    const b = await mappedBoard("timeline-ends");
    const lost = await startAt(b, m(10), { agentId: "lost-red", role: "RED" });
    const open = await startAt(b, m(20), { agentId: "open-red", role: "RED" });
    await endAt(b, lost, m(30), "unknown");
    clock(m(40));
    const read = await timeline(b, m(0), m(60));

    expect(sessionOf(read, lost)).toMatchObject({ status: "unknown", startedAt: m(10), endedAt: m(30) });
    expect(sessionOf(read, open)).toMatchObject({ status: "running", startedAt: m(20) });
  });

  test("each session carries the model it was started on, and one started on none carries no model", async () => {
    const b = await mappedBoard("timeline-models");
    const named = await startAt(b, m(10), { agentId: "red-opus", role: "RED", provider: "acme", model: "opus" });
    const unnamed = await startAt(b, m(20), { agentId: "red-none", role: "RED" });
    clock(m(40));
    const read = await timeline(b, m(0), m(60));

    expect(sessionOf(read, named).model).toBe("opus");
    expect("model" in sessionOf(read, unnamed), "a model nobody reported is not made up").toBe(false);
  });

  test("each session carries its cost by the one rule, and its spend over time from its kept reports, led by the last one before the stretch", async () => {
    const { b, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    const red = sessionOf(read, ids.red);
    expect(red.cost).toEqual(billed(3));
    // The report at 50m is not needed: the one at 55m already says where the spend stood at 60m.
    expect(red.spend.map((point) => ({ at: point.at, cost: point.cost }))).toEqual([
      { at: m(55), cost: billed(2) },
      { at: m(90), cost: billed(3) },
    ]);

    const verify = sessionOf(read, ids.verify);
    expect(verify.cost).toEqual(harnessCost(0.5));
    expect(verify.spend.map((point) => ({ at: point.at, cost: point.cost }))).toEqual([
      { at: m(115), cost: harnessCost(0.5) },
    ]);

    // No price and no figure of the harness's: no cost, never 0, and no spend over time.
    const fix = sessionOf(read, ids.fix);
    expect("cost" in fix).toBe(false);
    expect(fix.spend).toEqual([]);
  });

  test("a spend report after the stretch is not in it", async () => {
    const { b, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(80));

    expect(sessionOf(read, ids.red).spend.map((point) => point.at)).toEqual([m(55)]);
  });

  test("it gives every kind of run of the stretch at its filed time, by its outcome, with its CR and cycle", async () => {
    const { b, c1, c2, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    expect(sorted(read.runs.map((r) => r.id))).toEqual(
      sorted([ids.runPassed, ids.runFailed, ids.compile, ids.runGreen, ids.runUnknown, ids.runAborted]),
    );
    expect(runOf(read, ids.runPassed)).toMatchObject({
      agentId: "red-one",
      kind: "test",
      at: m(60),
      outcome: "passed",
      cr: "CR-A",
      cycleId: c1,
    });
    expect(runOf(read, ids.runFailed)).toMatchObject({ kind: "test", at: m(80), outcome: "failed", cr: "CR-A" });
    expect(runOf(read, ids.compile)).toMatchObject({
      agentId: "verify-one",
      kind: "compile",
      at: m(120),
      outcome: "failed",
      cr: "CR-A",
      cycleId: c2,
    });
    expect(runOf(read, ids.runAborted)).toMatchObject({ kind: "test", at: m(165), outcome: "aborted" });
    expect(runOf(read, ids.runGreen)).toMatchObject({ kind: "test", at: m(150), outcome: "passed" });
  });

  test("a run stands on its agent's session's lane when one stood, else on its recorded role's, else on the lane for the unknown", async () => {
    const { b, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    // Filed with no role, but its agent's RED session stood at 80m.
    expect(runOf(read, ids.runFailed)).toMatchObject({ lane: "role:RED", session: ids.red });
    expect(runOf(read, ids.runPassed)).toMatchObject({ lane: "role:RED", session: ids.red });
    expect(runOf(read, ids.compile)).toMatchObject({ lane: "role:VERIFY", session: ids.verify });
    expect(runOf(read, ids.runAborted)).toMatchObject({ lane: "role:VERIFY", session: ids.verify });
    // No session stood: the role the board recorded places it.
    expect(runOf(read, ids.runGreen).lane).toBe("role:GREEN");
    expect("session" in runOf(read, ids.runGreen)).toBe(false);
    // No session and no role: the unknown, whatever its agent's id reads like.
    expect(runOf(read, ids.runUnknown).lane).toBe("unknown");
    expect("session" in runOf(read, ids.runUnknown)).toBe(false);
  });

  test("it gives the state changes, cycles and merges of the stretch, each at the time the board holds", async () => {
    const { b, planId, c1, c2, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    expect(read.states.map(({ session, lane, at, state }) => ({ session, lane, at, state }))).toEqual([
      { session: ids.red, lane: "role:RED", at: m(70), state: "blocked" },
    ]);
    expect(read.cycles.map(({ cycleId, planId: plan, cr, kind, startedAt, endedAt }) => ({
      cycleId,
      planId: plan,
      cr,
      kind,
      startedAt,
      endedAt,
    }))).toEqual([
      { cycleId: c1, planId, cr: "CR-A", kind: "red-green", startedAt: m(30), endedAt: m(105) },
      { cycleId: c2, planId, cr: "CR-A", kind: "verify", startedAt: m(110), endedAt: m(170) },
    ]);
    expect(read.merges.map(({ cr, planId: plan, commit, at }) => ({ cr, planId: plan, commit, at }))).toEqual([
      { cr: "CR-A", planId, commit: "a1b2c3d", at: m(175) },
    ]);
  });

  test("it gives the orchestrator's events, a superseded CR's included, on the orchestrator's lane, and the messages the project's metadata maps", async () => {
    const { b, events } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    expect(sorted(read.events.map((e) => e.id))).toEqual(sorted([events.onA, events.onS]));
    const onA = read.events.find((e) => String(e.id) === String(events.onA))!;
    const onS = read.events.find((e) => String(e.id) === String(events.onS))!;
    expect(onA).toMatchObject({ type: "ruling-asked", reporter: ORCH, lane: ORCH_LANE, at: m(130), cr: "CR-A" });
    expect(onS).toMatchObject({ type: "override-consented", reporter: ORCH, lane: ORCH_LANE, at: m(145), cr: "CR-S" });

    expect(read.messages).toHaveLength(1);
    expect(read.messages[0]).toMatchObject({
      store: SANDESH_STORE,
      id: 7001,
      at: m(140),
      subject: "message 7001",
      lane: ORCH_LANE,
      from: { address: "Mainline - Sandesh", project: "Sandesh" },
      recipients: [{ address: "Mainline - Crucible", project: "Crucible", orchestrator: ORCH }],
    });
  });

  test("it gives one lane per role and per orchestrator, and one for the unknown, each with the spend of its sessions shown", async () => {
    const { b } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    expect(sorted(read.lanes.map((lane) => lane.id))).toEqual(
      sorted([ORCH_LANE, "role:RED", "role:VERIFY", "role:FIX", "role:GREEN", "unknown"]),
    );
    expect(laneOf(read, ORCH_LANE)).toMatchObject({ kind: "orchestrator", orchestrator: ORCH });
    expect(laneOf(read, "role:RED")).toMatchObject({ kind: "role", role: "RED" });
    expect(laneOf(read, "unknown").kind).toBe("unknown");

    expect(laneOf(read, "role:RED").spend).toEqual({
      sessions: 1,
      costs: [billed(3)],
      unpriced: 0,
      capUsd: 5,
      capped: [billed(3)],
      uncapped: 0,
      over: false,
    });
    expect(laneOf(read, "role:VERIFY").spend).toEqual({
      sessions: 1,
      costs: [harnessCost(0.5)],
      unpriced: 0,
      capped: [],
      uncapped: 1,
      over: false,
    });
    // A session of unknown cost is counted, never priced at 0.
    expect(laneOf(read, "role:FIX").spend).toEqual({
      sessions: 1,
      costs: [],
      unpriced: 1,
      capped: [],
      uncapped: 1,
      over: false,
    });
    // A lane of runs alone shows no session's spend.
    expect(laneOf(read, "role:GREEN").spend).toEqual({
      sessions: 0,
      costs: [],
      unpriced: 0,
      capped: [],
      uncapped: 0,
      over: false,
    });
  });

  test("a lane's spend keeps each kind of cost apart and reads over its caps by every capped dollar", async () => {
    const b = await mappedBoard("timeline-kinds");
    const billedOne = await startAt(b, m(10), {
      agentId: "red-billed",
      role: "RED",
      provider: "acme",
      model: "flat",
      billing: "pay-per-token",
      cap: { costUsd: 1.5 },
    });
    await spendAt(b, billedOne, m(11), tokens(2));
    const harnessOne = await startAt(b, m(20), { agentId: "red-harness", role: "RED", cap: { costUsd: 3 } });
    await spendAt(b, harnessOne, m(21), { costUsd: 4 });
    const unsaidOne = await startAt(b, m(30), { agentId: "red-unsaid", role: "RED", provider: "acme", model: "flat" });
    await spendAt(b, unsaidOne, m(31), tokens(1));
    clock(m(40));
    const read = await timeline(b, m(0), m(60));

    expect(laneOf(read, "role:RED").spend).toEqual({
      sessions: 3,
      costs: [billed(2), unsaid(1), harnessCost(4)],
      unpriced: 0,
      capUsd: 4.5,
      capped: [billed(2), harnessCost(4)],
      uncapped: 1,
      over: true,
    });
    expect(sessionOf(read, unsaidOne).cost).toEqual(unsaid(1));
  });

  test("records before or after the stretch are not in it", async () => {
    const { b, ids } = await busyStretch();
    const read = await timeline(b, m(60), m(180));

    const shown = new Set<string>([...read.sessions.map((s) => s.id), ...read.runs.map((r) => r.id)]);
    for (const outside of [ids.oldRed, ids.seamGreen, ids.runBefore, ids.runAfter]) {
      expect(shown.has(outside), `${outside} is outside the stretch`).toBe(false);
    }
    expect(read.events.every((e) => e.at >= m(60) && e.at < m(180))).toBe(true);
    expect(read.states.map((s) => s.state)).not.toContain("working");
  });
});

describe("two stretches side by side miss nothing and say no point twice", () => {
  interface Seam {
    b: Board;
    ids: Record<string, string>;
    cycles: Record<string, number>;
    event: unknown;
  }

  /**
   * The seam at T0+60m: runs at 59m, 60m and 61m; an event, a message and a
   * state at 60m; a session from 30m to 90m with spend reports at 50m and
   * 70m, one from 10m ending at 60m, and one starting at 60m; a cycle from 30m
   * to 90m, one from 10m to 60m, and one from 60m.
   */
  async function seam(): Promise<Seam> {
    const b = await mappedBoard("timeline-seam");
    await planned(b, "CR-X", { wave: "1" });
    await planned(b, "CR-Y", { wave: "1" });
    const x = filePlanOf(b.h, b.key, "CR-X", ["red-green"]);
    const y = filePlanOf(b.h, b.key, "CR-Y", ["red-green", "verify"]);
    const cycles = { crossing: x.cycleIds[0]!, endsAtSeam: y.cycleIds[0]!, startsAtSeam: y.cycleIds[1]! };
    const ids: Record<string, string> = {};

    clock(m(10));
    moveCycle(b.h, b.key, y.planId, cycles.endsAtSeam, "active");
    ids.endsAtSeam = await startAt(b, m(10), { agentId: "early-green", role: "GREEN" });
    clock(m(30));
    moveCycle(b.h, b.key, x.planId, cycles.crossing, "active");
    ids.crossing = await startAt(b, m(30), {
      agentId: "crossing-red",
      role: "RED",
      provider: "acme",
      model: "flat",
      billing: "pay-per-token",
    });
    await spendAt(b, ids.crossing, m(50), tokens(1));
    ids.run59 = runAt(b, "seam-runner", m(59), { role: "FIX" });
    await endAt(b, ids.endsAtSeam, m(60), "done");
    clock(m(60));
    moveCycle(b.h, b.key, y.planId, cycles.endsAtSeam, "done");
    moveCycle(b.h, b.key, y.planId, cycles.startsAtSeam, "active");
    ids.startsAtSeam = await startAt(b, m(60), { agentId: "late-verify", role: "VERIFY" });
    ids.run60 = runAt(b, "seam-runner", m(60), { role: "FIX" });
    const event = await eventAt(b, m(60), "ruling-asked", "CR-X");
    await messageAt(b, 7100, m(60));
    clock(m(60));
    await reportState(b.h, { projectKey: b.key, session: ids.crossing, state: "blocked" });
    ids.run61 = runAt(b, "seam-runner", m(61), { role: "FIX" });
    await spendAt(b, ids.crossing, m(70), tokens(2));
    await endAt(b, ids.crossing, m(90), "done");
    clock(m(90));
    moveCycle(b.h, b.key, x.planId, cycles.crossing, "done");
    clock(m(150));
    return { b, ids, cycles, event };
  }

  test("each point falls in exactly one of the two stretches: `since` inclusive, `until` exclusive", async () => {
    const { b, ids, event } = await seam();
    const before = await timeline(b, m(0), m(60));
    const after = await timeline(b, m(60), m(120));

    expect(before.runs.map((r) => r.id)).toEqual([ids.run59]);
    expect(sorted(after.runs.map((r) => r.id))).toEqual(sorted([ids.run60, ids.run61]));
    expect(before.events).toEqual([]);
    expect(after.events.map((e) => String(e.id))).toEqual([String(event)]);
    expect(before.messages).toEqual([]);
    expect(after.messages.map((msg) => msg.id)).toEqual([7100]);
    expect(before.states).toEqual([]);
    expect(after.states.map((s) => ({ session: s.session, at: s.at }))).toEqual([{ session: ids.crossing, at: m(60) }]);
  });

  test("a span across the seam is in both; one that ended at the seam is the earlier stretch's, one that began there the later's", async () => {
    const { b, ids, cycles } = await seam();
    const before = await timeline(b, m(0), m(60));
    const after = await timeline(b, m(60), m(120));

    expect(sorted(before.sessions.map((s) => s.id))).toEqual(sorted([ids.crossing, ids.endsAtSeam]));
    expect(sorted(after.sessions.map((s) => s.id))).toEqual(sorted([ids.crossing, ids.startsAtSeam]));
    expect(sorted(before.cycles.map((c) => c.cycleId))).toEqual(sorted([cycles.crossing, cycles.endsAtSeam]));
    expect(sorted(after.cycles.map((c) => c.cycleId))).toEqual(sorted([cycles.crossing, cycles.startsAtSeam]));
  });

  test("the later stretch's spend of a session across the seam starts where the earlier one's left it", async () => {
    const { b, ids } = await seam();
    const before = await timeline(b, m(0), m(60));
    const after = await timeline(b, m(60), m(120));

    expect(sessionOf(before, ids.crossing).spend.map((p) => ({ at: p.at, cost: p.cost }))).toEqual([
      { at: m(50), cost: billed(1) },
    ]);
    expect(sessionOf(after, ids.crossing).spend.map((p) => ({ at: p.at, cost: p.cost }))).toEqual([
      { at: m(50), cost: billed(1) },
      { at: m(70), cost: billed(2) },
    ]);
  });
});
