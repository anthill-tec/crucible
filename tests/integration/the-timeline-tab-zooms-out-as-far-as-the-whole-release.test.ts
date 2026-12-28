// The widest view is the whole release (storyboard F45, point 20, and the
// spec's "one zoom, from a whole release to five minutes"): − goes back as far
// as the whole release the view is in, however long it is, and is then off;
// fitted to a release, − is off at once and fit is lit. A release over 31 days
// is shown whole and read in stretches of 31 days at most. Scrolled into the
// release before, the widest view is that release's. A CR of no release has
// today's widest, 31 days.
//
// The page is the real one under happy-dom; the timeline's reads are answered
// from the far release (tests/helpers/timeline-far-release.ts, release 1.1.0,
// some 24 days long) and, before it, release 1.0.0 of 39 days, with a CR of no
// release between them. The contract is tests/helpers/timeline-tab-board.ts's
// header.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  RELEASE,
  TIMELINE_PATH,
  all,
  choose,
  covers,
  isDisabled,
  mountTimeline,
  numberAttr,
  strip,
  stretchReads,
  timelinePane,
  view,
  zoomButton,
  type QueueRow,
  type Stretch,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { DAY, HOUR, MOST, ORCH, T, billed, type SessionRec } from "../helpers/timeline-tab-records";
import { FAR_QUEUE, farExtents, farRecords } from "../helpers/timeline-far-release";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const EARLIER = "1.0.0";
/** Release 1.0.0: CR-M at its start, CR-N at its end, 39 days apart. */
const M0 = T - 75 * DAY;
const N0 = T - 36 * DAY;
const EARLIER_EXTENT = { first: M0, last: N0 + HOUR };
/** CR-Z, of no release, between the two releases. */
const Z0 = T - 30 * DAY;
const LATER_EXTENT = farExtents()["release:1.1.0"]!;

function coder(id: string, cr: string, startedAt: number): SessionRec {
  return {
    id,
    agentId: id.slice(2),
    role: "CODER",
    lane: "role:CODER",
    startedAt,
    endedAt: startedAt + HOUR,
    status: "done",
    cr,
    dispatchedBy: ORCH,
    cap: { costUsd: 2 },
    cost: billed(0.5),
    spend: [],
  };
}

const queueRow = (cr: string, release: string | null, wave: string, seq: number): QueueRow => ({
  cr,
  title: `the ${cr} work`,
  wave,
  dependsOn: [],
  status: "COMPLETED",
  seq,
  release,
  points: 3,
});

/** Two releases a few days apart, the earlier over 31 days, and a CR of no release between them. */
function twoReleases(): TimelineBoard {
  const records = farRecords();
  records.reach.first = M0 - HOUR;
  const orch = records.sessions.find((s) => s.id === "s-orch")!;
  orch.startedAt = M0 - HOUR;
  records.sessions.push(coder("s-m-code", "CR-M", M0), coder("s-n-code", "CR-N", N0), coder("s-z-code", "CR-Z", Z0));
  return {
    records,
    extents: {
      ...farExtents(),
      "cr:CR-M": { first: M0, last: M0 + HOUR },
      "cr:CR-N": { first: N0, last: N0 + HOUR },
      "cr:CR-Z": { first: Z0, last: Z0 + HOUR },
      [`release:${EARLIER}/wave:11`]: EARLIER_EXTENT,
      [`release:${EARLIER}`]: EARLIER_EXTENT,
    },
    queue: [
      queueRow("CR-M", EARLIER, "11", 1),
      queueRow("CR-N", EARLIER, "11", 2),
      queueRow("CR-Z", null, "", 3),
      ...FAR_QUEUE.map(([cr, wave], i) => queueRow(cr, RELEASE, wave, 10 * (i + 1))),
    ],
  };
}

/** The figure the summary's one `testid` part carries: its length's `data-ms`, else its `data-count`. */
function summaryPart(testid: string): number {
  const lines = all("timeline-summary", timelinePane());
  expect(lines, "one summary line").toHaveLength(1);
  const parts = all(testid, lines[0]!);
  expect(parts, `exactly one ${testid}`).toHaveLength(1);
  const figure = numberAttr(parts[0]!, "data-ms") ?? numberAttr(parts[0]!, "data-count");
  expect(figure, `${testid} carries its figure`).not.toBeNull();
  return figure!;
}

function fitButton(): HTMLElement {
  const fit = all("timeline-fit", timelinePane());
  expect(fit, "one fit button").toHaveLength(1);
  return fit[0]!;
}

/** Press − until it is off, at most `most` times. */
async function zoomAllTheWayOut(most = 60): Promise<void> {
  for (let i = 0; i < most && !isDisabled(zoomButton("out")); i++) await actThenSettle(() => zoomButton("out").click());
  expect(isDisabled(zoomButton("out")), "− is off at the widest view").toBe(true);
}

function expectWhole(extent: { first: number; last: number }, what: string): Stretch {
  const shown = view();
  expect(shown.since, `${what}: the view begins at or before its first record`).toBeLessThanOrEqual(extent.first);
  expect(shown.until, `${what}: the view ends at or after its last record`).toBeGreaterThanOrEqual(extent.last);
  return shown;
}

function expectReadsWithin31Days(): void {
  const reads = stretchReads();
  expect(reads.length).toBeGreaterThan(0);
  for (const s of reads) expect(s.until - s.since, "no read asks for more than 31 days").toBeLessThanOrEqual(MOST);
}

describe("the widest view is the whole release, however long", () => {
  test("fitted to a release of 39 days, the view shows the whole of it, − is off and fit lit, read in stretches of 31 days at most", async () => {
    await mountTimeline(twoReleases(), TIMELINE_PATH);
    await choose("release", EARLIER);

    const shown = expectWhole(EARLIER_EXTENT, `release ${EARLIER}`);
    expect(shown.until - shown.since, "longer than 31 days").toBeGreaterThan(MOST);
    expect(isDisabled(zoomButton("out")), "the whole release is the widest view: − is off").toBe(true);
    expect(isDisabled(zoomButton("in"))).toBe(false);
    expect(fitButton().getAttribute("aria-pressed"), "fit is lit").toBe("true");
    expectReadsWithin31Days();
    expect(covers(stretchReads(), shown.since, shown.until), "every part of the view is read").toBe(true);
  });

  test("fitted to a release of 24 days, − is off at once; zoomed out from one of its CRs, the view stops at that release whole", async () => {
    await mountTimeline(twoReleases(), TIMELINE_PATH);
    await choose("release", RELEASE);
    const fitted = expectWhole(LATER_EXTENT, `release ${RELEASE}`);
    expect(isDisabled(zoomButton("out")), "− is off at the release's fit").toBe(true);
    expect(fitButton().getAttribute("aria-pressed")).toBe("true");

    await choose("cr", "CR-Q");
    await zoomAllTheWayOut();
    const widest = expectWhole(LATER_EXTENT, "zoomed out from CR-Q");
    expect(widest.until - widest.since, "no wider than the release fitted").toBeLessThanOrEqual(fitted.until - fitted.since);
    expect(widest.until - widest.since, "the release, not 31 days").toBeLessThan(MOST);
    expectReadsWithin31Days();
  });

  test("zoomed out from one of its CRs to the whole release, the summary gives the release's length and CRs, as fitted to the release, never the CR's", async () => {
    await mountTimeline(twoReleases(), TIMELINE_PATH);
    await choose("release", RELEASE);
    const releaseLength = summaryPart("timeline-summary-length");
    const releaseCrs = summaryPart("timeline-summary-crs");
    expect(releaseLength, "fitted to the release, its own length").toBe(LATER_EXTENT.last - LATER_EXTENT.first);

    await choose("cr", "CR-Q");
    const crLength = summaryPart("timeline-summary-length");
    expect(crLength, "fitted to CR-Q, its own length").toBeLessThan(releaseLength);
    await zoomAllTheWayOut();

    expect(summaryPart("timeline-summary-length"), "the release on show, not CR-Q").toBe(releaseLength);
    expect(summaryPart("timeline-summary-crs"), "the release's CRs on show").toBe(releaseCrs);
  });

  test("scrolled into the release before, − is on again and the widest view is that release whole", async () => {
    await mountTimeline(twoReleases(), TIMELINE_PATH);
    await choose("release", RELEASE);
    expect(isDisabled(zoomButton("out"))).toBe(true);

    const middle = Math.round((EARLIER_EXTENT.first + EARLIER_EXTENT.last) / 2);
    const day = all("timeline-strip-day", strip())
      .filter((d) => numberAttr(d, "data-at")! <= middle)
      .at(-1);
    expect(day, "the strip names a day in the middle of release 1.0.0").toBeDefined();
    await actThenSettle(() => day!.click());
    const moved = view();
    const at = (moved.since + moved.until) / 2;
    expect(at > EARLIER_EXTENT.first && at < EARLIER_EXTENT.last, "the view's middle is in release 1.0.0").toBe(true);

    expect(isDisabled(zoomButton("out")), "release 1.0.0 is wider than the view: − is on").toBe(false);
    await zoomAllTheWayOut();
    const widest = expectWhole(EARLIER_EXTENT, `release ${EARLIER}, scrolled into`);
    expect(widest.until - widest.since, "release 1.0.0 is longer than 31 days").toBeGreaterThan(MOST);
    expectReadsWithin31Days();
  });

  test("a CR of no release zooms out to 31 days, and no further", async () => {
    await mountTimeline(twoReleases(), TIMELINE_PATH);
    await choose("cr", "CR-Z");

    await zoomAllTheWayOut();
    const widest = view();
    expect(widest.until - widest.since, "the widest view of a CR of no release is 31 days").toBe(MOST);
    expect(widest.since).toBeLessThanOrEqual(Z0);
    expect(widest.until).toBeGreaterThanOrEqual(Z0 + HOUR);
    expectReadsWithin31Days();
  });
});
