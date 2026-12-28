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
import { MINUTE, T } from "../helpers/timeline-tab-records";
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
