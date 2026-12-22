// The board's shared date and clock functions print an instant in the board's
// own time zone — the IANA name its `crucible.toml` sets as `[server]
// time_zone`, which the pages read from `GET /api/v2/health`'s `timeZone`.
//
// The two functions every page prints a date or a clock through,
// `formatReleaseDate` and `clockTime` (public/app-logic.mjs), take that zone as
// a trailing argument. Without one they read UTC, as they always have.
//
// Three zones are pinned: one ahead of UTC (Asia/Kolkata, +05:30), one behind
// it (America/Los_Angeles, −08:00 in December) and one across a daylight-saving
// change (America/New_York, which moves from −05:00 to −04:00 at 07:00 UTC on
// 2026-03-08). The process's own zone — the browser's, on a page — is changed
// in some tests and never moves the answer; each such test restores it.
import { describe, test, expect, afterEach } from "bun:test";
import * as AppLogic from "../../public/app-logic.mjs";

const formatReleaseDate = AppLogic.formatReleaseDate as (
  epochSeconds: number | null | undefined,
  timeZone?: string,
) => string;
const clockTime = AppLogic.clockTime as (ts: number, now: number, timeZone?: string) => string;

const DAY_MS = 86_400_000;

/** 2026-12-19 21:49 UTC — 2026-12-20 03:19 in Asia/Kolkata. */
const AHEAD_INSTANT = Date.UTC(2026, 11, 19, 21, 49);
/** 2026-12-20 05:30 UTC — 2026-12-19 21:30 in America/Los_Angeles. */
const BEHIND_INSTANT = Date.UTC(2026, 11, 20, 5, 30);
/** 2026-03-08 06:30 UTC — 01:30 EST, half an hour before New York's clocks go forward. */
const BEFORE_DST = Date.UTC(2026, 2, 8, 6, 30);
/** 2026-03-08 07:30 UTC — 03:30 EDT, half an hour after. */
const AFTER_DST = Date.UTC(2026, 2, 8, 7, 30);
/** 2026-03-09 04:30 UTC — 00:30 EDT on 03-09; a fixed −05:00 would read 23:30 on 03-08. */
const FIRST_MIDNIGHT_AFTER_DST = Date.UTC(2026, 2, 9, 4, 30);
/** 2026-03-08 04:30 UTC — 23:30 EST on 03-07. */
const LAST_EVENING_BEFORE_DST = Date.UTC(2026, 2, 8, 4, 30);

const ORIGINAL_TZ = process.env.TZ;

/** Put the process in `zone`, as a browser in that zone would be. */
function browserZone(zone: string): void {
  process.env.TZ = zone;
}

afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("formatReleaseDate prints an instant's day in the board's time zone", () => {
  test("a zone ahead of UTC: 21:49 UTC on 12-19 is 12-20 in Asia/Kolkata", () => {
    expect(formatReleaseDate(AHEAD_INSTANT / 1000, "Asia/Kolkata")).toBe("2026-12-20");
  });

  test("a zone behind UTC: 05:30 UTC on 12-20 is still 12-19 in America/Los_Angeles", () => {
    expect(formatReleaseDate(BEHIND_INSTANT / 1000, "America/Los_Angeles")).toBe("2026-12-19");
  });

  test("across a daylight-saving change: New York's first midnight after it falls at 04:00 UTC, not 05:00", () => {
    expect(formatReleaseDate(LAST_EVENING_BEFORE_DST / 1000, "America/New_York")).toBe("2026-03-07");
    expect(formatReleaseDate(FIRST_MIDNIGHT_AFTER_DST / 1000, "America/New_York")).toBe("2026-03-09");
  });

  test("with no zone, or UTC, the day is UTC's, as it is today", () => {
    expect(formatReleaseDate(AHEAD_INSTANT / 1000)).toBe("2026-12-19");
    expect(formatReleaseDate(AHEAD_INSTANT / 1000, "UTC")).toBe("2026-12-19");
    expect(formatReleaseDate(BEHIND_INSTANT / 1000, "UTC")).toBe("2026-12-20");
  });

  test("an absent value still prints nothing, whatever the zone", () => {
    expect(formatReleaseDate(undefined, "Asia/Kolkata")).toBe("");
    expect(formatReleaseDate(null, "America/Los_Angeles")).toBe("");
  });

  test("the browser's own zone changes nothing: a browser in Pacific/Kiritimati still reads the board's day", () => {
    browserZone("Pacific/Kiritimati");
    // Kiritimati (+14:00) has 12-20 19:30 for this instant; the board says Los Angeles.
    expect(formatReleaseDate(BEHIND_INSTANT / 1000, "America/Los_Angeles")).toBe("2026-12-19");
    // And with no zone the answer stays UTC's, never the browser's.
    expect(formatReleaseDate(AHEAD_INSTANT / 1000)).toBe("2026-12-19");
  });
});

describe("clockTime prints an instant's clock in the board's time zone, dated when it is not the board's today", () => {
  test("a zone ahead of UTC: 21:49 UTC reads 03:19 in Asia/Kolkata", () => {
    expect(clockTime(AHEAD_INSTANT, AHEAD_INSTANT, "Asia/Kolkata")).toBe("03:19");
  });

  test("a zone ahead of UTC: an instant from another local day is dated with the local day", () => {
    expect(clockTime(AHEAD_INSTANT, AHEAD_INSTANT + 3 * DAY_MS, "Asia/Kolkata")).toBe("2026-12-20 03:19");
  });

  test("'today' is the board's day: two instants either side of UTC midnight on one Kolkata day print the bare clock", () => {
    // 02:00 UTC on 12-20 is 07:30 on 12-20 in Kolkata — the same local day as 03:19.
    expect(clockTime(AHEAD_INSTANT, Date.UTC(2026, 11, 20, 2, 0), "Asia/Kolkata")).toBe("03:19");
  });

  test("a zone behind UTC: 05:30 UTC on 12-20 reads 21:30, dated 12-19 from another day", () => {
    expect(clockTime(BEHIND_INSTANT, BEHIND_INSTANT, "America/Los_Angeles")).toBe("21:30");
    expect(clockTime(BEHIND_INSTANT, BEHIND_INSTANT + 2 * DAY_MS, "America/Los_Angeles")).toBe(
      "2026-12-19 21:30",
    );
  });

  test("across a daylight-saving change: New York reads 01:30 before it and 03:30 after it, an hour of UTC apart", () => {
    expect(clockTime(BEFORE_DST, BEFORE_DST, "America/New_York")).toBe("01:30");
    expect(clockTime(AFTER_DST, AFTER_DST, "America/New_York")).toBe("03:30");
  });

  test("with no zone, or UTC, the clock is UTC's, as it is today", () => {
    expect(clockTime(AHEAD_INSTANT, AHEAD_INSTANT)).toBe("21:49");
    expect(clockTime(AHEAD_INSTANT, AHEAD_INSTANT, "UTC")).toBe("21:49");
    expect(clockTime(AHEAD_INSTANT, Date.UTC(2026, 11, 20, 2, 0), "UTC")).toBe("2026-12-19 21:49");
  });

  test("the browser's own zone changes nothing: a browser in America/Los_Angeles still reads Kolkata's clock", () => {
    browserZone("America/Los_Angeles");
    expect(clockTime(AHEAD_INSTANT, AHEAD_INSTANT, "Asia/Kolkata")).toBe("03:19");
    expect(clockTime(AHEAD_INSTANT, AHEAD_INSTANT)).toBe("21:49");
  });
});
