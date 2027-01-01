// The Timeline's address carries what is on show: `?cr=…`, `?release=…&wave=…`
// or `?release=…` while a scope is fitted, `?since=<ms>&until=<ms>` once the
// reader has moved from the fit. It is replaced while the view moves, never
// pushed (no entry in the history for each scroll), and at most four times a
// second. Opened at such an address the Timeline shows what it names; an
// address of nonsense opens it as if it had none, or cut to what is allowed.
// A link to another project's Timeline carries the stretch on show; opened
// there, no scope is lit, and it follows now only if the stretch holds now.
//
// The parts read are tests/helpers/timeline-tab-board.ts's (`timeline-now`,
// the button offered only while the view does not reach now, says whether
// the view follows now) and, for another project's name,
// tests/integration/the-timeline-tab-draws-links-and-other-projects-lanes.test.ts's
// `timeline-project-name`. Drives the REAL public/app.js under happy-dom, the
// clock set.
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { actThenSettle, settleReads, unmountUi, waitUntil } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  KEY,
  NOW,
  RELEASE,
  TIMELINE_PATH,
  all,
  choose,
  defaultBoard,
  defaultQueue,
  mountTimeline,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { DAY, HOUR, MINUTE, T, defaultExtents } from "../helpers/timeline-tab-records";
import { MODELB, MODELB_KEY, P1_KEY, linkRecords, ownMetadata } from "../helpers/timeline-links-records";
import { press, tabStops } from "../helpers/timeline-tab-marks";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const params = (): Record<string, string> => Object.fromEntries(new URLSearchParams(location.search));
/** Whether a scope's chip is lit. */
const litScope = (): string | null => all("timeline-scope-chip").find((c) => c.getAttribute("aria-pressed") === "true")?.getAttribute("data-scope-kind") ?? null;
const follows = (): boolean => all("timeline-now").length === 0;
const cExtent = defaultExtents()["cr:CR-C"]!;

async function openAt(search: string, board: TimelineBoard = defaultBoard()): Promise<void> {
  await mountTimeline(board, `${TIMELINE_PATH}${search}`);
  await settleReads();
}

/** The address as the page keeps it once the view has stood still. */
async function addressSettles(what: string, check: () => boolean): Promise<void> {
  await waitUntil(check, what, 1_500);
}

describe("the address says what is on show", () => {
  test("opened where the work is, the address names the CR fitted, and no stretch", async () => {
    await openAt("");
    await addressSettles("the address names CR-C", () => params().cr === "CR-C");
    expect(location.pathname).toBe(TIMELINE_PATH);
    expect(params().since).toBeUndefined();
    expect(params().until).toBeUndefined();
  });

  test("a wave and a release fitted are named by the address", async () => {
    await openAt("");
    await choose("wave", "13");
    await addressSettles("the address names wave 13", () => params().wave === "13" && params().release === RELEASE);
    await choose("release", RELEASE);
    await addressSettles("the address names the release", () => params().release === RELEASE && params().wave === undefined);
    expect(params().cr).toBeUndefined();
  });

  test("moved from the fit, the address carries the stretch on show, to the millisecond", async () => {
    await openAt("");
    await actThenSettle(() => zoomButton("in").click());
    const v = view();
    await addressSettles("the address carries the view", () => Number(params().since) === Math.round(v.since) && Number(params().until) === Math.round(v.until));
    expect(params().cr).toBeUndefined();
  });

  test("while the view moves the address is replaced, never pushed, at most four times a second, and lands on where it stopped", async () => {
    await openAt("");
    await addressSettles("the address names CR-C", () => params().cr === "CR-C");
    const pushes = spyOn(history, "pushState");
    const replaces = spyOn(history, "replaceState");
    const length = history.length;
    const stops = tabStops();
    expect(stops).toHaveLength(1);
    stops[0]!.focus();
    const started = performance.now();
    for (let i = 0; i < 24; i++) await press(i % 2 === 0 ? "PageDown" : "PageUp");
    await press("PageDown");
    const v = view();
    await addressSettles("the address lands on the stretch the view stopped at", () => Number(params().since) === Math.round(v.since) && Number(params().until) === Math.round(v.until));
    const seconds = (performance.now() - started) / 1_000;
    const timelineReplaces = replaces.mock.calls.filter((c) => String(c[2] ?? "").includes("/timeline"));
    expect(pushes.mock.calls.filter((c) => String(c[2] ?? "").includes("/timeline"))).toHaveLength(0);
    expect(history.length).toBe(length);
    expect(timelineReplaces.length).toBeGreaterThan(0);
    expect(timelineReplaces.length, `${timelineReplaces.length} replaces over ${seconds.toFixed(2)} s`).toBeLessThanOrEqual(Math.ceil(seconds * 4) + 1);
    pushes.mockRestore();
    replaces.mockRestore();
  });
});

describe("opened at an address, the Timeline shows what it names", () => {
  test("a CR: fitted to it, its chip lit", async () => {
    await openAt("?cr=CR-B");
    const b = defaultExtents()["cr:CR-B"]!;
    const v = view();
    expect(litScope()).toBe("cr");
    expect(v.since).toBeLessThanOrEqual(b.first);
    expect(v.until).toBeGreaterThanOrEqual(b.last);
    expect(v.until - v.since).toBeLessThan(3 * (b.last - b.first));
  });

  test("a wave and a release: fitted to each, its chip lit", async () => {
    await openAt(`?release=${RELEASE}&wave=12`);
    expect(litScope()).toBe("wave");
    const w = defaultExtents()[`release:${RELEASE}/wave:12`]!;
    expect(view().since).toBeLessThanOrEqual(w.first);
    expect(view().until).toBeGreaterThanOrEqual(w.last);
    await unmountUi();
    await openAt(`?release=${RELEASE}`);
    expect(litScope()).toBe("release");
  });

  test("a stretch: the view is that stretch, to the millisecond", async () => {
    const since = T + 17 * MINUTE;
    const until = since + 40 * MINUTE;
    await openAt(`?since=${since}&until=${until}`);
    expect(view()).toEqual({ since, until });
  });
});

describe("an address of nonsense opens the Timeline as if it had none, or cut to what is allowed", () => {
  /** Where the Timeline opens with no address: CR-C, in progress, fitted. */
  async function opensAsWithNone(search: string): Promise<void> {
    await openAt(search);
    expect(litScope(), search).toBe("cr");
    const v = view();
    expect(v.since, search).toBeLessThanOrEqual(cExtent.first);
    expect(v.until, search).toBeGreaterThanOrEqual(cExtent.last);
    expect(v.until - v.since, search).toBeLessThan(3 * (cExtent.last - cExtent.first));
    await unmountUi();
    restoreEventSource();
  }

  test("letters, since after until, half a stretch, a CR, a wave or a release the board doesn't hold", async () => {
    for (const search of [`?since=abc&until=${T}`, `?since=${T + HOUR}&until=${T}`, `?since=${T}`, "?cr=CR-NONE", `?release=${RELEASE}&wave=99`, "?release=9.9.9"]) {
      await opensAsWithNone(search);
    }
  });

  test("a stretch over 31 days is cut to 31, one under five minutes widened to five", async () => {
    await openAt(`?since=${T - 40 * DAY}&until=${T}`);
    expect(view().until - view().since).toBe(31 * DAY);
    await unmountUi();
    restoreEventSource();
    await openAt(`?since=${T + 10 * MINUTE}&until=${T + 10 * MINUTE + 20_000}`);
    expect(view().until - view().since).toBe(5 * MINUTE);
  });
});

describe("a link to another project's Timeline carries the stretch on show", () => {
  function linksBoard(): TimelineBoard {
    return { records: linkRecords(KEY), extents: defaultExtents(), queue: defaultQueue(), metadata: ownMetadata(), otherProjects: [MODELB_KEY, P1_KEY] };
  }

  test("the name of a project of this board links to its Timeline at the stretch on show, and follows the view as it moves", async () => {
    await mountTimeline(linksBoard(), TIMELINE_PATH, { "crucible.timeline.projects": "open" });
    await choose("cr", "CR-C");
    const hrefOf = (): URL => {
      const name = all("timeline-project-name").find((n) => n.closest(`[data-lane="project:${MODELB.address}"]`) !== null);
      expect(name, "ModelB's name").toBeDefined();
      return new URL(name!.getAttribute("href") ?? "", "http://localhost");
    };
    let v = view();
    expect(hrefOf().pathname).toBe(`/p/${MODELB_KEY}/timeline`);
    expect([Number(hrefOf().searchParams.get("since")), Number(hrefOf().searchParams.get("until"))]).toEqual([Math.round(v.since), Math.round(v.until)]);
    await actThenSettle(() => zoomButton("in").click());
    v = view();
    expect([Number(hrefOf().searchParams.get("since")), Number(hrefOf().searchParams.get("until"))]).toEqual([Math.round(v.since), Math.round(v.until)]);
  });

  test("opened there at a stretch before now: that stretch, no scope lit, not following now", async () => {
    const since = T + 20 * MINUTE;
    const until = T + 80 * MINUTE;
    await openAt(`?since=${since}&until=${until}`);
    expect(view()).toEqual({ since, until });
    expect(litScope()).toBeNull();
    expect(follows(), "a stretch that doesn't hold now doesn't follow it").toBe(false);
  });

  test("opened there at a stretch that holds now: that stretch, no scope lit, following now", async () => {
    const since = NOW - 30 * MINUTE;
    const until = NOW + 10 * MINUTE;
    await openAt(`?since=${since}&until=${until}`);
    expect(view()).toEqual({ since, until });
    expect(litScope()).toBeNull();
    expect(follows(), "a stretch that holds now follows it").toBe(true);
  });
});
