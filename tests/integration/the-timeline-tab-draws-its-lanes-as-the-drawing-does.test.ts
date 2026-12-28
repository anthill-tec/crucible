// The Timeline's lanes as storyboard F32 draws them, where the drawing shows
// it: a session is its rising spend, with no bar bearing its agent's id; a
// lane says in words what it did within the scope picked (*idle* between its
// sessions, *not started* before a role's first, *done* after its last) and
// claims nothing past the scope's edges; its label gives the role, then the
// model and the spend against the cap (*opus · $1.40 / $2.00*), its costs of
// different kinds set apart as the agent's card sets them apart, never joined
// by a plus; the cycles are named above the lanes (*1309 red-green*); and a
// line above the lanes sums up the spend on show against its caps.
//
// The parts read here beyond tests/helpers/timeline-tab-board.ts's header, by
// `data-testid` (places, figures and states, never whole sentences, colours or
// pixels):
//   timeline-not-started   inside a lane: `data-start`/`data-end`, the scope's
//                          start to the role's first session; says "not started"
//   timeline-done          inside a lane: `data-start`/`data-end`, the role's
//                          last session's end to the scope's end; says "done"
//   timeline-summary       one, above the lanes (inside no lane), holding
//     timeline-summary-cost  one per kind of cost of the sessions on show, in
//                          the board's order, `data-cost-source`,
//                          `data-notional` as the card says it; its dollars
//     timeline-summary-cap   the sum of their caps ($0.00)
//
// Drives the REAL public/app.js under happy-dom through the shared mount and a
// fixture fetch answering the timeline's reads as the board does. The clock is
// set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  defaultBoard,
  laneHolding,
  laneLabel,
  mark,
  mountTimeline,
  numberAttr,
  says,
  squash,
  timelinePane,
  view,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MINUTE, ORCH_LANE, T, laneSpend, notional } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** CR-C's scope: its first and last instant of record. */
const SCOPE = { first: T + 5 * MINUTE, last: T + 165 * MINUTE };

/** The default board, its RED sessions started on opus and FIX's on sonnet. */
function modelBoard(): TimelineBoard {
  const board = defaultBoard();
  for (const s of board.records.sessions) {
    if (s.lane === "role:RED") s.model = "opus";
    if (s.lane === "role:FIX") s.model = "sonnet";
  }
  return board;
}

function inLane(testid: string, lane: string): HTMLElement[] {
  return all(testid).filter((el) => laneHolding(el) === lane);
}

const span = (el: HTMLElement): [number | null, number | null] => [numberAttr(el, "data-start"), numberAttr(el, "data-end")];

describe("a session is its rising spend, with no bar bearing its agent's id", () => {
  test("RED's and FIX's priced sessions show no agent's id as text on the lane", async () => {
    const board = defaultBoard();
    await mountTimeline(board, TIMELINE_PATH);

    for (const id of ["s-red-1", "s-red-2", "s-fix-1"]) {
      const record = board.records.sessions.find((s) => s.id === id)!;
      const drawn = mark("timeline-session", "data-session-id", id);
      expect(squash(drawn), `${id} bears no agent's id`).not.toContain(record.agentId);
      expect(all("timeline-spend", document).filter((a) => a.getAttribute("data-session-id") === id), `${id} is drawn as its rising spend`).toHaveLength(1);
    }
  });
});

describe("a lane says in words what it did within the scope picked", () => {
  test("RED is done from its last session's end to the scope's end, idle between its sessions, and never not started, its first session opening the scope", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const done = inLane("timeline-done", "role:RED");
    expect(done.map(span)).toEqual([[T + 70 * MINUTE, SCOPE.last]]);
    expect(says(done[0]!)).toContain("done");
    expect(inLane("timeline-not-started", "role:RED"), "RED's first session opens the scope").toHaveLength(0);
    const idle = inLane("timeline-idle", "role:RED");
    expect(idle.map(span)).toEqual([[T + 35 * MINUTE, T + 50 * MINUTE]]);
    expect(says(idle[0]!)).toContain("idle");
  });

  test("FIX is not started from the scope's start to its first session and done from its end to the scope's end, nothing claimed past the scope's edges", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const shown = view();
    expect(shown.since, "the view reaches past the scope's start").toBeLessThan(SCOPE.first);
    expect(shown.until, "and past its end").toBeGreaterThan(SCOPE.last);

    const notStarted = inLane("timeline-not-started", "role:FIX");
    expect(notStarted.map(span), "from the scope's start, not the view's").toEqual([[SCOPE.first, T + 110 * MINUTE]]);
    expect(says(notStarted[0]!)).toContain("not started");
    expect(inLane("timeline-done", "role:FIX").map(span), "to the scope's end, not the view's").toEqual([[T + 160 * MINUTE, SCOPE.last]]);
    expect(inLane("timeline-not-started", ORCH_LANE), "the orchestrator, whose session runs through the scope, is not 'not started'").toHaveLength(0);
    expect(inLane("timeline-done", ORCH_LANE), "nor done").toHaveLength(0);
  });
});

describe("a lane's label gives its role, then the model and the spend against the cap", () => {
  test("RED reads its role, then opus, then $2.00 / $4.00", async () => {
    await mountTimeline(modelBoard(), TIMELINE_PATH);

    expect(squash(laneLabel("role:RED"))).toMatch(/^RED\b.*\bopus\s*·\s*\$2\.00\s*\/\s*\$4\.00/);
  });

  test("FIX reads its role, then sonnet, then its notional $3.38 against $2.50, and over", async () => {
    await mountTimeline(modelBoard(), TIMELINE_PATH);

    const label = squash(laneLabel("role:FIX"));
    expect(label).toMatch(/^FIX\b.*\bsonnet\s*·\s*\$3\.38[^/$]*\/\s*\$2\.50/);
    expect(label).toContain("over");
  });

  test("a lane's costs of different kinds are set apart by the card's · and never joined by a plus", async () => {
    const board = defaultBoard();
    board.records.sessions.find((s) => s.id === "s-red-2")!.cost = notional(0.6);
    await mountTimeline(board, TIMELINE_PATH);

    const label = laneLabel("role:RED");
    const costs = all("timeline-lane-cost", label).map(squash);
    expect(costs, "billed, then notional, in the board's order").toEqual([expect.stringContaining("$1.40"), expect.stringContaining("$0.60")]);
    const text = squash(label);
    expect(text, "no plus joins them").not.toContain("+");
    const from = text.indexOf(costs[0]!) + costs[0]!.length;
    expect(text.slice(from, text.indexOf(costs[1]!, from)).trim(), "the card's separator stands between them").toBe("·");
  });
});

describe("above the lanes", () => {
  test("each cycle is named by its id, then its kind: 1309 red-green, 1311 verify, 1312 fix", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(squash(mark("timeline-cycle", "data-cycle-id", "1309"))).toContain("1309 red-green");
    expect(squash(mark("timeline-cycle", "data-cycle-id", "1311"))).toContain("1311 verify");
    expect(squash(mark("timeline-cycle", "data-cycle-id", "1312"))).toContain("1312 fix");
  });

  test("one line sums up the spend of the sessions on show against their caps, each kind apart, by the one cost rule", async () => {
    const board = defaultBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const shown = view();
    const sum = laneSpend(board.records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since));

    const lines = all("timeline-summary", timelinePane());
    expect(lines, "one line sums up what is on show").toHaveLength(1);
    expect(laneHolding(lines[0]!), "above the lanes, in none of them").toBeNull();
    const costs = all("timeline-summary-cost", lines[0]!);
    expect(costs.map((c) => [c.getAttribute("data-cost-source"), c.getAttribute("data-notional")])).toEqual(
      sum.costs.map((c) => [c.source, c.source === "harness" || c.notional === false ? "false" : c.notional === true ? "true" : "unknown"]),
    );
    expect(costs.map(squash)).toEqual(sum.costs.map((c) => expect.stringContaining(`$${c.usd.toFixed(2)}`)));
    expect(all("timeline-summary-cap", lines[0]!).map(squash)).toEqual([expect.stringContaining(`$${sum.capUsd!.toFixed(2)}`)]);
    expect(squash(lines[0]!), "no plus joins its kinds").not.toContain("+");
  });
});
