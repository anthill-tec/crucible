// A row under the chart says where the orange line stands, and moves it: the
// day (the browser's own date control), the hour and the minute, each with a
// back and an on arrow, in the project's time zone. The row and the line
// always agree. An arrow moves the line at once by one of its own, over a
// day's or an hour's end too; one that would pass the board's first record or
// now is off. A day picked moves the line at once, at the same hour and
// minute; the control's min and max are the first record's day and today. A
// typed hour or minute takes effect on Enter or on leaving its box, never
// while typing; what isn't one puts the box back and moves nothing. A moment
// off the screen slides the view to it, in its middle, at the same zoom; one
// on the screen moves no view. (The clock's changes are the pure functions'
// suite, the-timeline-line-lands-on-a-tick-of-the-projects-clock.)
//
// The page is the real one under happy-dom, its chart measured by
// tests/helpers/timeline-line.ts (whose header holds the row's contract); the
// reads are answered from tests/helpers/timeline-tab-records.ts. The board's
// zone is Asia/Kolkata: T is 11:30 on 2026-12-28, the first record T − 2 d
// (11:30 on 12-26), now T + 4 h (15:30 on 12-28).
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  T,
  TIMELINE_PATH,
  all,
  covers,
  defaultBoard,
  mountTimeline,
  says,
  stretchReads,
  timelinePane,
  timelineReadCount,
  view,
} from "../helpers/timeline-tab-board";
import { DAY, HOUR, MINUTE } from "../helpers/timeline-tab-records";
import {
  dragHandle,
  enterIn,
  hover,
  isPut,
  leaveBox,
  lineAt,
  lineRow,
  measureTheView,
  partsIn,
  pickDay,
  putByRow,
  rowArrow,
  rowBox,
  rowReads,
  typeInto,
  type Unit,
} from "../helpers/timeline-line";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const at = (m: number): number => T + m * MINUTE;
const FIRST = T - 2 * DAY;
const open = (): Promise<void> => mountTimeline(defaultBoard(), TIMELINE_PATH, {}, measureTheView);
const span = (): number => view().until - view().since;
const press = (unit: Unit, which: "back" | "on"): Promise<void> => actThenSettle(() => rowArrow(unit, which).click());

/** The line put at 12:30 (T + 60 min) by its handle. */
async function putAtHalfPastTwelve(): Promise<void> {
  await hover(at(50));
  await dragHandle([at(60)]);
}

describe("the row stands under the chart, its boxes labelled, its calendar bounded", () => {
  test("it comes after the chart and before the strip, says what it is, and labels each box and arrow", async () => {
    await open();
    const row = lineRow();
    const chart = all("timeline-view", timelinePane())[0]!;
    const strip = all("timeline-strip", timelinePane())[0]!;
    expect(chart.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING, "after the chart").toBeTruthy();
    expect(row.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING, "before the strip").toBeTruthy();
    expect(says(row)).toContain("orange line at");
    for (const unit of ["day", "hour", "minute"] as const) {
      expect(rowBox(unit).getAttribute("aria-label")?.toLowerCase()).toContain(unit);
      for (const which of ["back", "on"] as const) expect(rowArrow(unit, which).getAttribute("aria-label")?.toLowerCase()).toContain(unit);
    }
  });

  test("the day is the browser's own date control, from the first record's day to today", async () => {
    await open();
    const day = rowBox("day");
    expect(day.tagName).toBe("INPUT");
    expect(day.getAttribute("type")).toBe("date");
    expect(day.getAttribute("min")).toBe("2026-12-26");
    expect(day.getAttribute("max")).toBe("2026-12-28");
    expect(rowReads()).toEqual({ day: "2026-12-28", hour: 15, minute: 30 });
  });
});

describe("each arrow moves the line at once by one of its own, the row with it", () => {
  test("from 12:30: the minute's, the hour's and the day's arrows, on and back", async () => {
    await open();
    await putAtHalfPastTwelve();
    const steps: Array<[Unit, "back" | "on", number]> = [
      ["minute", "on", at(61)],
      ["minute", "back", at(60)],
      ["hour", "on", at(120)],
      ["hour", "back", at(60)],
      ["day", "back", at(60) - DAY],
      ["day", "on", at(60)],
    ];
    for (const [unit, which, expected] of steps) {
      await press(unit, which);
      expect(lineAt(), `${unit} ${which}`).toBe(expected);
      expect(rowReads(), `the row agrees after ${unit} ${which}`).toEqual(partsIn(expected));
      expect(isPut()).toBe(true);
    }
  });

  test("over a day's end: 23:59 on the minute's on arrow is 00:00 of the next day, and back again", async () => {
    await open();
    await putByRow({ day: "2026-12-27", hour: 23, minute: 59 });
    expect(rowReads()).toEqual({ day: "2026-12-27", hour: 23, minute: 59 });
    await press("minute", "on");
    expect(rowReads()).toEqual({ day: "2026-12-28", hour: 0, minute: 0 });
    await press("minute", "back");
    expect(rowReads()).toEqual({ day: "2026-12-27", hour: 23, minute: 59 });
  });

  test("over a day's end by the hour: 23 on is 0 of the next day, the minute kept", async () => {
    await open();
    await putByRow({ day: "2026-12-27", hour: 23, minute: 59 });
    const from = lineAt();
    await press("hour", "on");
    expect(lineAt()).toBe(from + HOUR);
    expect(rowReads()).toEqual({ day: "2026-12-28", hour: 0, minute: 59 });
  });
});

describe("an arrow that would pass the first record or now is off", () => {
  test("on the first record's day, the day's back arrow is off; the hour's is on while an hour back is still on record", async () => {
    await open();
    await putByRow({ day: "2026-12-26", hour: 12, minute: 30 });
    expect(rowArrow("day", "back").disabled).toBe(true);
    expect(rowArrow("hour", "back").disabled).toBe(false);
    expect(rowArrow("minute", "back").disabled).toBe(false);
    await press("hour", "back");
    expect(lineAt(), "an hour back lands on the first record itself").toBe(FIRST);
    expect(rowArrow("hour", "back").disabled).toBe(true);
    expect(rowArrow("minute", "back").disabled).toBe(true);
  });

  test("today the day's on arrow is off; at now the hour's and the minute's on arrows are off too", async () => {
    await open();
    await putByRow({ day: "2026-12-28", hour: 15, minute: 0 });
    expect(rowArrow("day", "on").disabled).toBe(true);
    expect(rowArrow("hour", "on").disabled, "16:00 is past now").toBe(true);
    expect(rowArrow("minute", "on").disabled).toBe(false);
    await putByRow({ day: "2026-12-28", hour: 15, minute: 30 });
    expect(lineAt()).toBe(NOW);
    expect(rowArrow("minute", "on").disabled).toBe(true);
    expect(rowArrow("day", "back").disabled).toBe(false);
  });

  test("a moment typed before the first record is held at it", async () => {
    await open();
    await putByRow({ day: "2026-12-26", hour: 10, minute: 0 });
    expect(lineAt()).toBe(FIRST);
    expect(rowReads()).toEqual({ day: "2026-12-26", hour: 11, minute: 30 });
  });
});

describe("a number typed takes effect on Enter or on leaving its box, never while typing", () => {
  test("an hour typed moves nothing until Enter, then the line goes to it, the minute kept", async () => {
    await open();
    await putAtHalfPastTwelve();
    await typeInto(rowBox("hour"), "14");
    expect(lineAt(), "nothing moves while typing").toBe(at(60));
    expect(rowBox("hour").value, "what was typed stays in the box").toBe("14");
    await enterIn(rowBox("hour"));
    expect(lineAt()).toBe(at(180));
    expect(rowReads()).toEqual({ day: "2026-12-28", hour: 14, minute: 30 });
  });

  test("a minute typed takes effect on leaving its box", async () => {
    await open();
    await putAtHalfPastTwelve();
    await typeInto(rowBox("minute"), "45");
    expect(lineAt()).toBe(at(60));
    await leaveBox(rowBox("minute"));
    expect(lineAt()).toBe(at(75));
    expect(rowReads()).toEqual({ day: "2026-12-28", hour: 12, minute: 45 });
  });

  for (const [unit, typed] of [
    ["hour", "99"],
    ["hour", ""],
    ["hour", "ab"],
    ["minute", "75"],
    ["minute", "x1"],
  ] as const) {
    test(`"${typed}" typed as the ${unit} and given puts the box back as it was and moves nothing`, async () => {
      await open();
      await putAtHalfPastTwelve();
      const before = rowReads();
      await typeInto(rowBox(unit), typed);
      await enterIn(rowBox(unit));
      expect(lineAt()).toBe(at(60));
      expect(rowReads()).toEqual(before);
    });
  }
});

describe("a day picked in the calendar moves the line at once, at the same hour and minute", () => {
  test("picking 12-27 from 12:30 on 12-28 puts the line at 12:30 on 12-27", async () => {
    await open();
    await putAtHalfPastTwelve();
    await pickDay("2026-12-27");
    expect(lineAt()).toBe(at(60) - DAY);
    expect(rowReads()).toEqual({ day: "2026-12-27", hour: 12, minute: 30 });
    expect(isPut()).toBe(true);
  });

  test("a day picked while the line follows now puts it there at now's hour and minute", async () => {
    await open();
    await pickDay("2026-12-27");
    expect(lineAt()).toBe(NOW - DAY);
    expect(isPut()).toBe(true);
  });
});

describe("a moment off the screen slides the view to it, at the same zoom; one on the screen moves no view", () => {
  test("a day back slides the view so the line stands in its middle, at the same width, and reads what it comes to", async () => {
    await open();
    await putAtHalfPastTwelve();
    const width = span();
    await press("day", "back");
    const v = view();
    expect(v.until - v.since, "the zoom is kept").toBe(width);
    expect(Math.abs((v.since + v.until) / 2 - (at(60) - DAY)), "the line in the middle").toBeLessThanOrEqual(1);
    expect(covers(stretchReads(), v.since, v.until), "what it comes to is read").toBe(true);
  });

  test("an hour on, still on the screen, moves no view and makes no read", async () => {
    await open();
    await putAtHalfPastTwelve();
    const before = view();
    const reads = timelineReadCount();
    await press("hour", "on");
    expect(lineAt()).toBe(at(120));
    expect(view()).toEqual(before);
    expect(timelineReadCount()).toBe(reads);
  });
});
