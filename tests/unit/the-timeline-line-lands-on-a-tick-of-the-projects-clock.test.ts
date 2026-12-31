// The orange line's moment, as pure arithmetic: the tick a drag and the left
// and right keys move it by, the whole ticks of the project's clock a drag
// lands on, the bounds it never passes, and the day, hour and minute its row
// shows and takes.
//
// The pure functions of public/app-logic.mjs (the contract this suite sets):
//
//   timelineLineTick(viewMs, widthPx)
//     the smallest of 1 s, 10 s, 1 min, 15 min and 1 h that is at least three
//     quarters of a pixel wide on a chart `widthPx` wide showing `viewMs`;
//     1 h when none is.
//   timelineLineSnap(at, tickMs, timeZone)
//     the whole tick of the project's clock nearest `at`: a tick of an hour
//     starts on the zone's own hour (in Asia/Kolkata, :30 of UTC).
//   timelineLineClamp(at, first, now)
//     `at` held between the board's first record and now.
//   timelineLineParts(at, timeZone)
//     { day: "YYYY-MM-DD", hour, minute } of `at` on the zone's clock.
//   timelineLineFromParts({ day, hour, minute }, timeZone)
//     the moment the row's three boxes name, at its minute's first second:
//     of an hour that comes twice, the first of the two; of an hour that
//     doesn't come, the next hour that does, at the same minute.
//   timelineLineStep(at, unit, by, timeZone)
//     one arrow of the row: `unit` "day" | "hour" | "minute", `by` 1 (on) or
//     -1 (back); an hour and a minute are their own length of time, so the on
//     arrow of the minute goes through both of an hour that comes twice.
import { describe, expect, test } from "bun:test";
import * as logic from "../../public/app-logic.mjs";

interface LineParts {
  day: string;
  hour: number;
  minute: number;
}
/** The contract above, looked up by name so each test fails on its own while a function is missing. */
interface LineLogic {
  timelineLineTick(viewMs: number, widthPx: number): number;
  timelineLineSnap(at: number, tickMs: number, timeZone: string): number;
  timelineLineClamp(at: number, first: number, now: number): number;
  timelineLineParts(at: number, timeZone: string): LineParts;
  timelineLineFromParts(parts: LineParts, timeZone: string): number;
  timelineLineStep(at: number, unit: "day" | "hour" | "minute", by: 1 | -1, timeZone: string): number;
}
const L = logic as unknown as LineLogic;
const timelineLineTick: LineLogic["timelineLineTick"] = (...a) => L.timelineLineTick(...a);
const timelineLineSnap: LineLogic["timelineLineSnap"] = (...a) => L.timelineLineSnap(...a);
const timelineLineClamp: LineLogic["timelineLineClamp"] = (...a) => L.timelineLineClamp(...a);
const timelineLineParts: LineLogic["timelineLineParts"] = (...a) => L.timelineLineParts(...a);
const timelineLineFromParts: LineLogic["timelineLineFromParts"] = (...a) => L.timelineLineFromParts(...a);
const timelineLineStep: LineLogic["timelineLineStep"] = (...a) => L.timelineLineStep(...a);

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KOLKATA = "Asia/Kolkata";
const BERLIN = "Europe/Berlin";

describe("a tick is the smallest round step a pixel can show at that zoom", () => {
  // The spec's five examples, on the narrowest and the widest desktop chart.
  const EXAMPLES: Array<[string, number, number]> = [
    ["five minutes", 5 * MINUTE, SECOND],
    ["a CR of 40 minutes", 40 * MINUTE, 10 * SECOND],
    ["a wave of five hours", 5 * HOUR, MINUTE],
    ["a release of nine days", 9 * DAY, 15 * MINUTE],
    ["a release of a month", 31 * DAY, HOUR],
  ];
  for (const width of [760, 1_100]) {
    for (const [name, viewMs, tick] of EXAMPLES) {
      test(`at ${name} on a chart ${width} px wide the tick is ${tick / SECOND} s`, () => {
        expect(timelineLineTick(viewMs, width)).toBe(tick);
      });
    }
  }

  test("a step exactly three quarters of a pixel wide is taken, and one a hair narrower is not", () => {
    // 10 s on 750 px over 10,000,000 ms is 0.75 px.
    expect(timelineLineTick(10_000_000, 750)).toBe(10 * SECOND);
    expect(timelineLineTick(10_000_001, 750)).toBe(MINUTE);
  });

  test("the same view on a wider chart takes a finer tick", () => {
    // 40 minutes: 1 s is 0.32 px at 760 and 0.75 px at 1,800.
    expect(timelineLineTick(40 * MINUTE, 760)).toBe(10 * SECOND);
    expect(timelineLineTick(40 * MINUTE, 1_800)).toBe(SECOND);
  });

  test("past a month the tick stays an hour, and under five minutes a second", () => {
    expect(timelineLineTick(62 * DAY, 760)).toBe(HOUR);
    expect(timelineLineTick(MINUTE, 1_100)).toBe(SECOND);
  });
});

describe("a drag lands on whole ticks of the project's clock", () => {
  // 2026-12-28 08:40:00 UTC is 14:10 in Kolkata (+05:30).
  const AT = Date.UTC(2026, 11, 28, 8, 40, 0);

  test("a second's and ten seconds' ticks round to the nearest whole one", () => {
    expect(timelineLineSnap(AT + 12_400, SECOND, KOLKATA)).toBe(AT + 12_000);
    expect(timelineLineSnap(AT + 12_600, SECOND, KOLKATA)).toBe(AT + 13_000);
    expect(timelineLineSnap(AT + 14_000, 10 * SECOND, KOLKATA)).toBe(AT + 10_000);
    expect(timelineLineSnap(AT + 16_000, 10 * SECOND, KOLKATA)).toBe(AT + 20_000);
  });

  test("a minute's and a quarter's ticks round to the nearest whole one", () => {
    expect(timelineLineSnap(AT + 29 * SECOND, MINUTE, KOLKATA)).toBe(AT);
    expect(timelineLineSnap(AT + 31 * SECOND, MINUTE, KOLKATA)).toBe(AT + MINUTE);
    // 14:16 → 14:15, 14:23 → 14:30 on the project's clock.
    expect(timelineLineSnap(AT + 6 * MINUTE, 15 * MINUTE, KOLKATA)).toBe(AT + 5 * MINUTE);
    expect(timelineLineSnap(AT + 13 * MINUTE, 15 * MINUTE, KOLKATA)).toBe(AT + 20 * MINUTE);
  });

  test("an hour's tick lands on the zone's own hour, not UTC's: in Kolkata at half past the UTC hour", () => {
    // 14:10 IST → 14:00 IST (08:30 UTC); 14:35 IST → 15:00 IST (09:30 UTC).
    expect(timelineLineSnap(AT, HOUR, KOLKATA)).toBe(Date.UTC(2026, 11, 28, 8, 30, 0));
    expect(timelineLineSnap(AT + 25 * MINUTE, HOUR, KOLKATA)).toBe(Date.UTC(2026, 11, 28, 9, 30, 0));
    // Berlin's hours are UTC's: 09:40 CET → 10:00 CET (09:00 UTC).
    expect(timelineLineSnap(AT + 20 * MINUTE, HOUR, BERLIN)).toBe(Date.UTC(2026, 11, 28, 9, 0, 0));
  });

  test("a moment already on a whole tick stays where it is", () => {
    const quarter = Date.UTC(2026, 11, 28, 8, 45, 0);
    expect(timelineLineSnap(quarter, 15 * MINUTE, KOLKATA)).toBe(quarter);
    expect(timelineLineSnap(Date.UTC(2026, 11, 28, 8, 30, 0), HOUR, KOLKATA)).toBe(Date.UTC(2026, 11, 28, 8, 30, 0));
  });
});

describe("the line never goes before the board's first record or past now", () => {
  const FIRST = Date.UTC(2026, 11, 26, 6, 0, 0);
  const NOW = Date.UTC(2026, 11, 28, 10, 0, 0);

  test("a moment between the two is kept as it is", () => {
    expect(timelineLineClamp(FIRST + HOUR, FIRST, NOW)).toBe(FIRST + HOUR);
  });

  test("a moment before the first record is held at it, and one past now at now", () => {
    expect(timelineLineClamp(FIRST - SECOND, FIRST, NOW)).toBe(FIRST);
    expect(timelineLineClamp(NOW + DAY, FIRST, NOW)).toBe(NOW);
  });

  test("the first record and now themselves are within", () => {
    expect(timelineLineClamp(FIRST, FIRST, NOW)).toBe(FIRST);
    expect(timelineLineClamp(NOW, FIRST, NOW)).toBe(NOW);
  });
});

describe("a moment reads as the day, hour and minute of the project's clock, and back", () => {
  test("in Kolkata a moment reads on its own clock, half an hour off UTC's", () => {
    // 2026-12-28 18:45 UTC is 00:15 on the 29th in Kolkata.
    expect(timelineLineParts(Date.UTC(2026, 11, 28, 18, 45, 0), KOLKATA)).toEqual({ day: "2026-12-29", hour: 0, minute: 15 });
    expect(timelineLineParts(Date.UTC(2026, 11, 28, 8, 48, 37), KOLKATA)).toEqual({ day: "2026-12-28", hour: 14, minute: 18 });
  });

  test("the row's three boxes name the moment at its minute's first second", () => {
    expect(timelineLineFromParts({ day: "2026-12-28", hour: 14, minute: 18 }, KOLKATA)).toBe(Date.UTC(2026, 11, 28, 8, 48, 0));
    expect(timelineLineFromParts({ day: "2026-12-29", hour: 0, minute: 15 }, KOLKATA)).toBe(Date.UTC(2026, 11, 28, 18, 45, 0));
  });

  test("every minute of a Kolkata day goes there and back unchanged", () => {
    for (let m = 0; m < 24 * 60; m += 7) {
      const parts = { day: "2026-12-28", hour: Math.floor(m / 60), minute: m % 60 };
      expect(timelineLineParts(timelineLineFromParts(parts, KOLKATA), KOLKATA)).toEqual(parts);
    }
  });

  test("of an hour that comes twice, Berlin's 02:30 on 2026-10-25, the first of the two is taken", () => {
    // 02:30 CEST is 00:30 UTC; the second 02:30, CET, is 01:30 UTC.
    expect(timelineLineFromParts({ day: "2026-10-25", hour: 2, minute: 30 }, BERLIN)).toBe(Date.UTC(2026, 9, 25, 0, 30, 0));
    expect(timelineLineParts(Date.UTC(2026, 9, 25, 0, 30, 0), BERLIN)).toEqual({ day: "2026-10-25", hour: 2, minute: 30 });
    expect(timelineLineParts(Date.UTC(2026, 9, 25, 1, 30, 0), BERLIN)).toEqual({ day: "2026-10-25", hour: 2, minute: 30 });
  });

  test("of an hour that doesn't come, Berlin's 02:30 on 2026-03-29, the next hour that does is taken, at the same minute", () => {
    // 01:59 CET is followed by 03:00 CEST; 03:30 CEST is 01:30 UTC.
    expect(timelineLineFromParts({ day: "2026-03-29", hour: 2, minute: 30 }, BERLIN)).toBe(Date.UTC(2026, 2, 29, 1, 30, 0));
    expect(timelineLineParts(Date.UTC(2026, 2, 29, 1, 30, 0), BERLIN)).toEqual({ day: "2026-03-29", hour: 3, minute: 30 });
  });

  test("the hours either side of Berlin's changes read as they are", () => {
    expect(timelineLineFromParts({ day: "2026-03-29", hour: 1, minute: 59 }, BERLIN)).toBe(Date.UTC(2026, 2, 29, 0, 59, 0));
    expect(timelineLineFromParts({ day: "2026-03-29", hour: 3, minute: 0 }, BERLIN)).toBe(Date.UTC(2026, 2, 29, 1, 0, 0));
    expect(timelineLineFromParts({ day: "2026-10-25", hour: 3, minute: 0 }, BERLIN)).toBe(Date.UTC(2026, 9, 25, 2, 0, 0));
  });
});

describe("an arrow of the row moves the line by one of its own", () => {
  // 2026-12-28 23:59 in Kolkata.
  const LATE = Date.UTC(2026, 11, 28, 18, 29, 0);

  test("the minute's on arrow over an hour's and a day's end: 23:59 becomes 00:00 of the next day", () => {
    const on = timelineLineStep(LATE, "minute", 1, KOLKATA);
    expect(on).toBe(LATE + MINUTE);
    expect(timelineLineParts(on, KOLKATA)).toEqual({ day: "2026-12-29", hour: 0, minute: 0 });
  });

  test("the hour's on arrow at 23 gives 0 of the next day, the minute kept, and its back arrow undoes it", () => {
    const on = timelineLineStep(LATE, "hour", 1, KOLKATA);
    expect(timelineLineParts(on, KOLKATA)).toEqual({ day: "2026-12-29", hour: 0, minute: 59 });
    expect(timelineLineStep(on, "hour", -1, KOLKATA)).toBe(LATE);
  });

  test("the day's arrows move a day, at the same hour and minute", () => {
    expect(timelineLineParts(timelineLineStep(LATE, "day", 1, KOLKATA), KOLKATA)).toEqual({ day: "2026-12-29", hour: 23, minute: 59 });
    expect(timelineLineStep(LATE, "day", -1, KOLKATA)).toBe(LATE - DAY);
  });

  test("a seconds part a drag left stays: the minute's arrow moves the moment, not to the minute's start", () => {
    expect(timelineLineStep(LATE + 37 * SECOND, "minute", -1, KOLKATA)).toBe(LATE - MINUTE + 37 * SECOND);
  });

  test("the minute's on arrow goes through both of Berlin's 02:00 hours on 2026-10-25", () => {
    const firstLast = Date.UTC(2026, 9, 25, 0, 59, 0); // 02:59 CEST
    const on = timelineLineStep(firstLast, "minute", 1, BERLIN);
    expect(on).toBe(Date.UTC(2026, 9, 25, 1, 0, 0));
    expect(timelineLineParts(on, BERLIN), "the second 02:00, CET").toEqual({ day: "2026-10-25", hour: 2, minute: 0 });
    const secondLast = Date.UTC(2026, 9, 25, 1, 59, 0); // 02:59 CET
    expect(timelineLineParts(timelineLineStep(secondLast, "minute", 1, BERLIN), BERLIN)).toEqual({ day: "2026-10-25", hour: 3, minute: 0 });
  });

  test("the minute's on arrow steps over Berlin's missing hour on 2026-03-29: 01:59 then 03:00", () => {
    const before = Date.UTC(2026, 2, 29, 0, 59, 0);
    expect(timelineLineParts(timelineLineStep(before, "minute", 1, BERLIN), BERLIN)).toEqual({ day: "2026-03-29", hour: 3, minute: 0 });
  });
});
