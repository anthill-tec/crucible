// Close in, down to five minutes (storyboard F45, point 20): a run is a bar as
// long as it took, under its lane, with its suite and its result in words
// (unit: 2 of 37 failed); a run whose length no one reported stays a tick; and
// each spend report is a point on the spend with its amount. And the way back
// to now (point 9): now →, before the −, only while the view doesn't reach
// now.
//
// The page is the real one under happy-dom; the timeline's reads are answered
// from tests/helpers/timeline-tab-records.ts. The tab opens fitted to CR-C,
// whose middle is T + 85 min; zoomed in as far as it goes, the view shows the
// five minutes about it, where these tests put a run of 90 s, a run of no
// reported length and two of GREEN's spend reports. The contract is
// tests/helpers/timeline-tab-board.ts's header.
//
// Close in too, the summary says what is on show (how much of the CR's
// length, its runs in view and the agents at work in it: 5 minutes of 37,
// 2 runs, 2 agents at work); a lane's label gives its models and its spend
// against its caps for the CR fitted, whether or not a session of it is in
// view, and never says no session shown of a role that has one on the CR;
// and an orchestrator idle reads idle, by the same rule as fitted.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  choose,
  defaultBoard,
  isDisabled,
  laneHolding,
  laneLabel,
  mark,
  mountTimeline,
  numberAttr,
  says,
  squash,
  timelinePane,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MINUTE, ORCH_LANE, T, harness } from "../helpers/timeline-tab-records";
import { closeRecords } from "../helpers/timeline-close-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** The default board, with a run of 90 s, one of no reported length, and two of GREEN's spend reports about T + 85 min. */
function closeBoard(): TimelineBoard {
  return { ...defaultBoard(), records: closeRecords() };
}

/**
 * The close board, its orchestrator idle about T + 85: started at T − 20 min
 * (after spend reports are whole), its spend reported at T+10 ($0.50) and
 * T+20 ($0.60), standing still to T+90 ($0.60), then rising to T+120
 * ($1.10). Agents it started work all through T+40–90, so it is idle there.
 */
function idleOrchestratorBoard(): TimelineBoard {
  const board = closeBoard();
  const orch = board.records.sessions.find((s) => s.id === "s-orch")!;
  orch.startedAt = T - 20 * MINUTE;
  orch.spend = ([[10, 0.5], [20, 0.6], [90, 0.6], [120, 1.1]] as const).map(([m, usd]) => ({ at: T + m * MINUTE, cost: harness(usd) }));
  orch.cost = harness(1.1);
  return board;
}

/** The close board with the models said: RED on opus, FIX on sonnet. */
function modelCloseBoard(): TimelineBoard {
  const board = closeBoard();
  for (const s of board.records.sessions) {
    if (s.lane === "role:RED") s.model = "opus";
    if (s.lane === "role:FIX") s.model = "sonnet";
  }
  return board;
}

async function zoomAllTheWayIn(): Promise<void> {
  for (let i = 0; i < 40 && !isDisabled(zoomButton("in")); i++) await actThenSettle(() => zoomButton("in").click());
  expect(view().until - view().since, "zoomed in as far as it goes: five minutes").toBe(5 * MINUTE);
  expect(view().since).toBeLessThanOrEqual(T + 84 * MINUTE);
  expect(view().until).toBeGreaterThan(T + 87 * MINUTE);
}

describe("close in, a run is a bar as long as it took", () => {
  test("at five minutes, a run of 90 s is a bar from its start to its finish under its lane, saying its suite and its result", async () => {
    await mountTimeline(closeBoard(), TIMELINE_PATH);
    await zoomAllTheWayIn();

    const bar = mark("timeline-run", "data-run-id", "r-close-bar");
    expect(laneHolding(bar)).toBe("role:GREEN");
    expect(numberAttr(bar, "data-at")).toBe(T + 86 * MINUTE);
    expect(numberAttr(bar, "data-duration-ms")).toBe(90_000);
    expect(numberAttr(bar, "data-start")).toBe(T + 84.5 * MINUTE);
    const said = says(bar);
    expect(said).toContain("unit");
    expect(said).toContain("2 of 37 failed");
  });

  test("at five minutes, a run whose length nobody reported stays a tick: no start and no length", async () => {
    await mountTimeline(closeBoard(), TIMELINE_PATH);
    await zoomAllTheWayIn();

    const bar = mark("timeline-run", "data-run-id", "r-close-bar");
    expect(numberAttr(bar, "data-duration-ms"), "the run beside it is a bar").toBe(90_000);
    const tick = mark("timeline-run", "data-run-id", "r-close-tick");
    expect(numberAttr(tick, "data-at")).toBe(T + 84 * MINUTE);
    expect(tick.hasAttribute("data-duration-ms")).toBe(false);
    expect(tick.hasAttribute("data-start")).toBe(false);
  });
});

describe("close in, each spend report is a point with its amount", () => {
  test("at five minutes, each of GREEN's spend reports in view is a point on its session's spend, at its time, saying its amount", async () => {
    await mountTimeline(closeBoard(), TIMELINE_PATH);
    await zoomAllTheWayIn();

    const points = all("timeline-spend-point", timelinePane());
    expect(points.map((p) => [p.getAttribute("data-session-id"), numberAttr(p, "data-at"), laneHolding(p)])).toEqual([
      ["s-green-2", T + 84.5 * MINUTE, "role:GREEN"],
      ["s-green-2", T + 86.5 * MINUTE, "role:GREEN"],
    ]);
    expect(says(points[0]!)).toContain("$0.30");
    expect(says(points[1]!)).toContain("$0.90");
  });

  test("fitted to the whole CR, no spend report is drawn as a point", async () => {
    await mountTimeline(closeBoard(), TIMELINE_PATH);
    await zoomAllTheWayIn();
    expect(all("timeline-spend-point", timelinePane()).length, "close in, the points are drawn").toBe(2);

    await choose("cr", "CR-C");
    expect(all("timeline-spend-point", timelinePane())).toHaveLength(0);
  });
});

describe("close in, the summary says what is on show", () => {
  test("at five minutes of a CR 37 minutes long, it says 5 minutes of 37, the 2 runs in view and the 2 agents at work, the idle orchestrator not counted", async () => {
    const board = idleOrchestratorBoard();
    // CR-C made 37 minutes long (T+67 to T+104), its middle T+85:30; GREEN's
    // first session runs on to T+95, beside its second.
    board.extents = { ...board.extents, "cr:CR-C": { first: T + 67 * MINUTE, last: T + 104 * MINUTE } };
    board.records.sessions.find((s) => s.id === "s-green-1")!.endedAt = T + 95 * MINUTE;
    await mountTimeline(board, TIMELINE_PATH);
    await zoomAllTheWayIn();
    const shown = view();
    const runsInView = board.records.runs.filter((r) => r.at >= shown.since && r.at < shown.until).map((r) => r.id);
    expect(runsInView.sort(), "the fixture: two runs in view").toEqual(["r-close-bar", "r-close-tick"]);

    const lines = all("timeline-summary", timelinePane());
    expect(lines, "one summary line").toHaveLength(1);
    const said = squash(lines[0]!);
    expect(said).toMatch(/(^|\D)5 minutes of 37\b/);
    expect(said).toMatch(/(^|\D)2 runs\b/);
    expect(said).toMatch(/(^|\D)2 agents at work\b/);
  });
});

describe("close in, a lane's label still gives its models and its spend on the CR fitted", () => {
  test("at five minutes, with no session of RED, VERIFY or FIX in view, their labels read their models and their spend against their caps, and none says no session shown", async () => {
    await mountTimeline(modelCloseBoard(), TIMELINE_PATH);
    await zoomAllTheWayIn();
    const shown = view();
    const inView = modelCloseBoard().records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since);
    expect(inView.map((s) => s.lane).filter((l) => ["role:RED", "role:VERIFY", "role:FIX"].includes(l)), "the fixture: none of theirs in view").toEqual([]);

    expect(squash(laneLabel("role:RED"))).toMatch(/^RED.*opus\s*·\s*\$2\.00\s*\/\s*\$4\.00/);
    expect(squash(laneLabel("role:VERIFY"))).toMatch(/^VERIFY.*\$1\.20[^/]*\/\s*\$1\.50/);
    const fix = squash(laneLabel("role:FIX"));
    expect(fix).toMatch(/^FIX.*sonnet\s*·\s*\$3\.38[^/$]*\/\s*\$2\.50/);
    expect(fix).toContain("over");
    for (const label of all("timeline-lane-label", timelinePane())) {
      expect(squash(label), `${label.getAttribute("data-lane")}'s label`).not.toContain("no session shown");
    }
  });
});

describe("close in, an orchestrator idle still reads idle", () => {
  test("at five minutes inside its idle spell, the orchestrator's lane shows the spell T+40 to T+90 saying idle", async () => {
    await mountTimeline(idleOrchestratorBoard(), TIMELINE_PATH);
    const fitted = all("timeline-idle", timelinePane()).filter((m) => laneHolding(m) === ORCH_LANE);
    expect(fitted.map((m) => [numberAttr(m, "data-start"), numberAttr(m, "data-end")]), "fitted, the rule's spells").toContainEqual([T + 40 * MINUTE, T + 90 * MINUTE]);

    await zoomAllTheWayIn();
    const idle = all("timeline-idle", timelinePane()).filter((m) => laneHolding(m) === ORCH_LANE);
    expect(idle.map((m) => [numberAttr(m, "data-start"), numberAttr(m, "data-end")]), "close in, the same spell").toEqual([[T + 40 * MINUTE, T + 90 * MINUTE]]);
    expect(says(idle[0]!)).toContain("idle");
  });
});

describe("the way back to now", () => {
  test("away from now, now → stands before the −; it brings now back into the view, and is then offered no more", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("wave", "12");

    const now = all("timeline-now", timelinePane());
    expect(now, "the view doesn't reach now: the way back is offered").toHaveLength(1);
    expect(squash(now[0]!)).toBe("now →");
    expect(now[0]!.compareDocumentPosition(zoomButton("out")) & Node.DOCUMENT_POSITION_FOLLOWING, "now → stands before the −").toBeTruthy();

    await actThenSettle(() => now[0]!.click());
    expect(view().since).toBeLessThanOrEqual(NOW);
    expect(view().until).toBeGreaterThanOrEqual(NOW);
    expect(all("timeline-now", timelinePane())).toHaveLength(0);
  });
});
