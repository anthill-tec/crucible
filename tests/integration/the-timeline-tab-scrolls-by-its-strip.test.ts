// Under the chart, a strip runs from the first day on record to now
// (storyboard F45, point 12): its days named, its handle the part on show.
// Dragging the handle, clicking a day, and the strip's arrows move the view,
// reading what it comes to; the strip follows when the view is moved otherwise.
// (Dragging, and the handle's size, are the browser's: the e2e feature
// the-timeline-tab-is-pulled-dragged-and-zoomed-by-hand pins them.)
//
// The page is the real one under happy-dom; the timeline's reads are answered
// from tests/helpers/timeline-tab-records.ts, whose records begin on 12-26 in
// the board's zone (Asia/Kolkata), two days before the clock's 12-28. The
// contract is tests/helpers/timeline-tab-board.ts's header.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  choose,
  covers,
  defaultBoard,
  handle,
  mountTimeline,
  numberAttr,
  says,
  strip,
  stripPart,
  stretchReads,
  timelinePane,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { DAY, dayIn } from "../helpers/timeline-tab-records";
import { farExtents, farRecords } from "../helpers/timeline-far-release";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** 00:00 on 2026-12-<day> in the board's zone (+05:30). */
const midnight = (month: number, day: number): number => Date.UTC(2026, month - 1, day, 0, 0) - (5 * 60 + 30) * 60_000;

const span = (): number => view().until - view().since;
const middle = (): number => (view().since + view().until) / 2;

function days(): HTMLElement[] {
  return all("timeline-strip-day", strip());
}

describe("the strip runs from the first day on record to now", () => {
  test("it stands under the chart, from the start of the records' first day to now, one day for each of the board's days, each saying its day", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const s = strip();
    const chart = all("timeline-view", timelinePane())[0]!;
    expect(chart.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING, "the strip comes after the chart").toBeTruthy();
    expect(numberAttr(s, "data-since")).toBe(midnight(12, 26));
    expect(numberAttr(s, "data-until")).toBe(NOW);
    expect(days().map((d) => numberAttr(d, "data-at"))).toEqual([midnight(12, 26), midnight(12, 27), midnight(12, 28)]);
    for (const d of days()) expect(says(d)).toContain(dayIn(numberAttr(d, "data-at")!));
  });

  test("records that begin weeks back give a strip of every day since, the first the day they begin", async () => {
    const board: TimelineBoard = { ...defaultBoard(), records: farRecords(), extents: { ...defaultBoard().extents, ...farExtents() } };
    await mountTimeline(board, TIMELINE_PATH);

    expect(numberAttr(strip(), "data-since")).toBe(midnight(12, 1));
    const at = days().map((d) => numberAttr(d, "data-at")!);
    expect(at).toHaveLength(28);
    expect(at[0]).toBe(midnight(12, 1));
    expect(at.at(-1)).toBe(midnight(12, 28));
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!, "a day apart, oldest first").toBe(DAY);
  });
});

describe("its handle is the part on show, and follows the view", () => {
  test("the handle stands for the view as it opens, and again once the view is zoomed and fitted to another scope", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(handle()).toEqual(view());

    await actThenSettle(() => zoomButton("in").click());
    expect(handle(), "after a zoom").toEqual(view());

    await choose("wave", "12");
    expect(handle(), "after a fit to another scope").toEqual(view());
  });
});

describe("the strip moves the view, and what it comes to is read", () => {
  test("a click on a day brings that day to the middle of the view at the zoom it has, and reads the time it comes to", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const width = span();
    const day = days().find((d) => numberAttr(d, "data-at") === midnight(12, 27));
    expect(day).toBeDefined();

    await actThenSettle(() => day!.click());
    expect(span(), "the zoom is kept").toBe(width);
    expect(middle()).toBeGreaterThanOrEqual(midnight(12, 27));
    expect(middle()).toBeLessThan(midnight(12, 28));
    expect(covers(stretchReads(), view().since, view().until), "the time it comes to is read").toBe(true);
    expect(handle()).toEqual(view());
  });

  test("its arrows move the view back and then on, each at the zoom it has, the handle following", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const opened = view();
    const width = span();

    await actThenSettle(() => stripPart("timeline-strip-back").click());
    const back = view();
    expect(back.since, "back shows earlier time").toBeLessThan(opened.since);
    expect(span()).toBe(width);
    expect(handle()).toEqual(back);
    expect(covers(stretchReads(), back.since, back.until)).toBe(true);

    await actThenSettle(() => stripPart("timeline-strip-on").click());
    const on = view();
    expect(on.since, "on shows later time").toBeGreaterThan(back.since);
    expect(span()).toBe(width);
    expect(handle()).toEqual(on);
  });
});
