// The Timeline zooms from some minutes to the whole release, and no further
// either way.
// Its time axis reads in the project's time zone (the board's), in units that
// suit the zoom: the clock across a CR, the day across a month, and the day
// wherever the clock alone is ambiguous. While one CR is fitted, every tick
// reads the time since the CR began over the clock (0:10 over 14:21,
// storyboard F45), those just past its end included: the minutes run all the
// way across. Zoomed or scrolled off the fit past its edges, and for a wave or
// a release, a tick outside the CR reads the clock and the day.
//
// The parts read here are in tests/helpers/timeline-tab-board.ts's header.
// Drives the REAL public/app.js under happy-dom through the shared mount and a
// fixture fetch answering the timeline's reads as the board does; the board's
// health read names its zone, Asia/Kolkata (+05:30), so a reading in UTC or in
// the test host's zone is caught. The clock is set.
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
  mountTimeline,
  numberAttr,
  squash,
  stretchReads,
  timelinePane,
  view,
  zoomButton,
} from "../helpers/timeline-tab-board";
import { HOUR, MINUTE, MOST, clockIn, dayIn, defaultExtents } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const span = (): number => {
  const v = view();
  return v.until - v.since;
};

/** The axis's ticks, in time order: [instant, text]. */
function ticks(): Array<[number, string]> {
  return all("timeline-axis-tick", timelinePane())
    .map((t) => [numberAttr(t, "data-at")!, squash(t)] as [number, string])
    .sort((a, b) => a[0] - b[0]);
}

/** The axis's ticks, in time order: [instant, the time since the CR began it says (or null), its whole text]. */
function elapsedTicks(): Array<[number, string | null, string]> {
  return all("timeline-axis-tick", timelinePane())
    .map((t) => {
      const elapsed = all("timeline-axis-elapsed", t);
      expect(elapsed.length, "a tick says the time since the CR began at most once").toBeLessThanOrEqual(1);
      return [numberAttr(t, "data-at")!, elapsed.length === 1 ? squash(elapsed[0]!) : null, squash(t)] as [number, string | null, string];
    })
    .sort((a, b) => a[0] - b[0]);
}

/** The one fit button: `aria-pressed` "true" while the view is fitted. */
function fitButton(): HTMLElement {
  const fit = all("timeline-fit", timelinePane());
  expect(fit, "one fit button").toHaveLength(1);
  return fit[0]!;
}

/** `ms` as F45's axis says the time since a CR began: H:MM. */
function hMm(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Press a zoom button until it is disabled, at most `most` times; answers every span the view showed. */
async function zoomToBound(which: "in" | "out", most = 60): Promise<number[]> {
  const spans: number[] = [span()];
  for (let i = 0; i < most && !isDisabled(zoomButton(which)); i++) {
    await actThenSettle(() => zoomButton(which).click());
    spans.push(span());
  }
  return spans;
}

describe("the zoom is bounded: from some minutes to the whole release", () => {
  test("zooming out widens the view to the whole release the CR is in, and no further; zoom-out is then disabled", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const fitted = span();
    const release = defaultExtents()["release:1.1.0"]!;

    const spans = await zoomToBound("out");
    expect(spans[1]!, "one zoom out widens the view").toBeGreaterThan(fitted);
    expect(isDisabled(zoomButton("out")), "zoom-out stops at the whole release").toBe(true);
    expect(isDisabled(zoomButton("in"))).toBe(false);
    const shown = view();
    expect(shown.since, "the widest view begins at or before the release's first record").toBeLessThanOrEqual(release.first);
    expect(shown.until, "and ends at or after its last").toBeGreaterThanOrEqual(release.last);
    expect(shown.until - shown.since, "the release, some two days, not 31 days").toBeLessThanOrEqual(2 * (release.last - release.first));
    for (const s of spans) expect(s, "the view never shows more than the release").toBeLessThanOrEqual(shown.until - shown.since);
    for (const s of stretchReads()) expect(s.until - s.since, "no read asks for more than 31 days").toBeLessThanOrEqual(MOST);
  });

  test("zooming in narrows the view to some minutes, and no further; zoom-in is then disabled", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const fitted = span();

    const spans = await zoomToBound("in");
    expect(spans[1]!, "one zoom in narrows the view").toBeLessThan(fitted);
    const narrowest = spans.at(-1)!;
    expect(isDisabled(zoomButton("in")), "zoom-in stops at its bound").toBe(true);
    expect(narrowest, "the narrowest zoom is at least a minute").toBeGreaterThanOrEqual(MINUTE);
    expect(narrowest, "the narrowest zoom is some minutes, under an hour").toBeLessThan(HOUR);
    for (const s of spans) expect(s).toBeGreaterThanOrEqual(narrowest);
    expect(isDisabled(zoomButton("out"))).toBe(false);
  });
});

describe("the time axis reads the board's clock in units that suit the zoom", () => {
  test("across a CR the ticks read the clock in the board's zone, at most an hour apart", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const shown = view();

    const read = ticks();
    expect(read.length, "the axis has ticks across the CR").toBeGreaterThan(1);
    for (const [at, text] of read) {
      expect(at).toBeGreaterThanOrEqual(shown.since);
      expect(at).toBeLessThanOrEqual(shown.until);
      expect(text, `the tick at ${new Date(at).toISOString()} reads the board's clock`).toContain(clockIn(at));
    }
    for (let i = 1; i < read.length; i++) {
      const gap = read[i]![0] - read[i - 1]![0];
      expect(gap, "the ticks across a CR are at most an hour apart").toBeLessThanOrEqual(HOUR);
      expect(gap, "and at least a minute apart").toBeGreaterThanOrEqual(MINUTE);
    }
  });

  test("across a month the ticks read days in the board's zone, at least half a day apart", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    // Release 0.9.0 is 40 days long: fitted to it, the view shows more than a month.
    await choose("release", "0.9.0");
    expect(span(), "a month and more on show").toBeGreaterThan(30 * 24 * HOUR);

    const read = ticks();
    expect(read.length, "the axis has ticks across the month").toBeGreaterThan(1);
    for (const [at, text] of read) expect(text, `the tick at ${new Date(at).toISOString()} reads its day`).toContain(dayIn(at));
    for (let i = 1; i < read.length; i++) {
      expect(read[i]![0] - read[i - 1]![0], "days, not hours").toBeGreaterThanOrEqual(12 * HOUR);
    }
  });

  test("zoomed off the fit, a tick within the CR says the time since it began over its clock; past the CR's edges it says the clock and the day", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await actThenSettle(() => zoomButton("out").click());
    const cr = defaultExtents()["cr:CR-C"]!;

    const read = elapsedTicks();
    const inside = read.filter(([at]) => at >= cr.first && at <= cr.last);
    const outside = read.filter(([at]) => at < cr.first || at > cr.last);
    expect(inside.length, "ticks within the CR").toBeGreaterThan(1);
    expect(outside.length, "ticks past its edges, the view zoomed out from it").toBeGreaterThan(0);
    for (const [at, elapsed, text] of inside) {
      expect(elapsed, `the tick at ${new Date(at).toISOString()} says the time since the CR began`).toBe(hMm(at - cr.first));
      expect(text, "over the board's clock").toContain(clockIn(at));
    }
    for (const [at, elapsed, text] of outside) {
      expect(elapsed, `the tick at ${new Date(at).toISOString()}, past the CR's edges, claims no time since it began`).toBeNull();
      expect(text).toContain(clockIn(at));
      expect(text, "and its day").toContain(dayIn(at));
    }
  });

  test("while one CR is fitted, every tick says the time since the CR began, those just past its end included; zoomed off the fit they say the clock and the day; fitted again, the minutes run across once more", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-A");
    const cr = defaultExtents()["cr:CR-A"]!;
    expect(fitButton().getAttribute("aria-pressed"), "the view is fitted to CR-A").toBe("true");

    const fitted = elapsedTicks();
    const pastEnd = fitted.filter(([at]) => at > cr.last);
    expect(pastEnd.length, "the fitted view has a tick just past CR-A's end").toBeGreaterThan(0);
    for (const [at] of pastEnd) expect(at, "just past it, within the fitted view").toBeLessThanOrEqual(view().until);
    const fromStart = fitted.filter(([at]) => at >= cr.first);
    expect(fromStart.length, "ticks across CR-A").toBeGreaterThan(2);
    for (const [at, elapsed, text] of fromStart) {
      expect(elapsed, `fitted, the tick at ${new Date(at).toISOString()} says the time since CR-A began`).toBe(hMm(at - cr.first));
      expect(text, "over the board's clock").toContain(clockIn(at));
    }

    await actThenSettle(() => zoomButton("out").click());
    expect(fitButton().getAttribute("aria-pressed"), "zoomed off the fit").toBe("false");
    const outside = elapsedTicks().filter(([at]) => at < cr.first || at > cr.last);
    expect(outside.filter(([at]) => at > cr.last).length, "zoomed off the fit, ticks past CR-A's end").toBeGreaterThan(0);
    for (const [at, elapsed, text] of outside) {
      expect(elapsed, `off the fit, the tick at ${new Date(at).toISOString()} past CR-A's edges claims no time since it began`).toBeNull();
      expect(text).toContain(clockIn(at));
      expect(text, "and its day").toContain(dayIn(at));
    }

    await actThenSettle(() => fitButton().click());
    expect(
      elapsedTicks().map(([at, elapsed]) => [at, elapsed]),
      "fitted again, the minutes run across as before",
    ).toEqual(fitted.map(([at, elapsed]) => [at, elapsed]));
  });

  test("for a wave, no tick says a time since a CR began", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("wave", "12");

    const read = elapsedTicks();
    expect(read.length).toBeGreaterThan(1);
    expect(read.filter(([, elapsed]) => elapsed !== null)).toEqual([]);
  });

  test("across more than a day, each of the board's days shown is named on a tick of that day", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("wave", "12");
    const shown = view();

    const read = ticks();
    const days = new Set(read.map(([at]) => dayIn(at)));
    expect(days.size, "the wave runs across more than one of the board's days").toBeGreaterThan(1);
    for (const day of days) {
      const named = read.filter(([at, text]) => dayIn(at) === day && text.includes(day));
      expect(named.length, `the board's day ${day} is named where the clock alone is ambiguous`).toBeGreaterThan(0);
    }
    expect(shown.until - shown.since).toBeLessThanOrEqual(MOST);
  });
});
