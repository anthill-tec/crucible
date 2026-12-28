// The workspace gains a Timeline tab beside Roadmap, Workflow and Runs, at an
// address of its own (/p/<key>/timeline) so it can be reloaded, shared and
// left with Back. It opens on the CR in progress; with several, on their wave;
// with none, on the latest wave; with neither on record, it says there is
// nothing yet. Its scope chips,
// the Indices tab's own, are shortcuts that fit the view to a CR, a wave or a
// release. A scope with no record says so, and a scope longer than the widest
// zoom shows its latest stretch.
//
// Design: storyboard F45 (`.lavish/crucible-v2-design.html`, `#f45`). The
// parts read here are in tests/helpers/timeline-tab-board.ts's header.
//
// Drives the REAL public/app.js under happy-dom through the shared mount, a
// fixture fetch answering the timeline's reads as the board does, and the
// shared fake EventSource. The clock is set, never slept for.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, settleReads, unmountUi, waitUntil } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  KEY,
  NOW,
  OLD_RELEASE,
  RELEASE,
  TIMELINE_PATH,
  WORKSPACE_PATH,
  all,
  bandNames,
  bandTab,
  choose,
  chipOf,
  chosenKind,
  defaultBoard,
  extentReads,
  idleQueue,
  optionsOf,
  showTab,
  squash,
  stretchReads,
  timelinePane,
  timelinePaneCount,
  view,
  mountTimeline,
} from "../helpers/timeline-tab-board";
import { DAY, MOST, T, defaultExtents } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** The view is fitted to [first, last]: it shows the whole of it, and not much more. */
function expectFitted(first: number, last: number, what: string): void {
  const shown = view();
  expect(shown.since, `${what}: the view begins at or before its first record`).toBeLessThanOrEqual(first);
  expect(shown.until, `${what}: the view ends at or after its last record`).toBeGreaterThanOrEqual(last);
  expect(shown.until - shown.since, `${what}: the view is fitted to it, not wider than twice its length`).toBeLessThanOrEqual(
    2 * (last - first),
  );
}

describe("the Timeline tab sits in the workspace band at an address of its own", () => {
  test("the band offers Timeline after Workflow, in the work group, and the other tabs as they were", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);

    expect(bandNames()).toEqual(["Roadmap", "Workflow", "Timeline", "Runs", "Coverage", "Compile", "BDD"]);
    expect(bandTab("Timeline").hasAttribute("disabled"), "the Timeline tab is never gated").toBe(false);
    expect(timelinePaneCount(), "the Timeline is not shown until it is chosen").toBe(0);
  });

  test("the Timeline tab moves to its own address and shows the timeline in place of the pane before it", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);
    await showTab("Timeline");

    expect(location.pathname).toBe(TIMELINE_PATH);
    expect(bandTab("Timeline").classList.contains("on")).toBe(true);
    expect(bandTab("Workflow").classList.contains("on")).toBe(false);
    expect(bandTab("Roadmap").classList.contains("on")).toBe(false);
    timelinePane();
  });

  test("the Timeline address, opened or reloaded, shows the Timeline tab", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(location.pathname).toBe(TIMELINE_PATH);
    expect(bandTab("Timeline").classList.contains("on")).toBe(true);
    timelinePane();
  });

  test("Back from the Timeline returns to the address before it and leaves the Timeline", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);
    await showTab("Timeline");
    expect(location.pathname).toBe(TIMELINE_PATH);

    await actThenSettle(() => history.back());
    await waitUntil(() => location.pathname === WORKSPACE_PATH, "Back reaches the workspace address");
    await settleReads();
    expect(timelinePaneCount()).toBe(0);
    expect(bandTab("Timeline").classList.contains("on")).toBe(false);
  });

  test("another tab chosen from the Timeline leaves its address, so the address never claims a pane not shown", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await showTab("Runs");

    expect(location.pathname).toBe(WORKSPACE_PATH);
    expect(timelinePaneCount()).toBe(0);
    expect(bandTab("Runs").classList.contains("on")).toBe(true);
  });

  test("the Roadmap chosen from the Timeline reaches the Roadmap's own address", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    timelinePane();
    await showTab("Roadmap");

    expect(location.pathname).toBe(`/p/${KEY}/roadmap`);
    expect(timelinePaneCount()).toBe(0);
  });
});

describe("the Timeline opens where the work is", () => {
  test("it opens on the CR in progress: that CR's extent is read once, its chip names it, and the view is fitted to it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(extentReads()).toEqual([{ cr: "CR-C" }]);
    expect(chosenKind()).toBe("cr");
    expect(squash(chipOf("cr"))).toContain("CR-C");
    const c = defaultExtents()["cr:CR-C"]!;
    expectFitted(c.first, c.last, "the CR in progress");
  });

  test("with several CRs in progress it opens on their wave, the current one, not the latest", async () => {
    const queue = defaultBoard().queue.map((r) =>
      r.cr === "CR-A" || r.cr === "CR-B" ? { ...r, status: "IN_PROGRESS" } : r.status === "IN_PROGRESS" ? { ...r, status: "PENDING" } : r,
    );
    expect(queue.filter((r) => r.status === "IN_PROGRESS").map((r) => [r.cr, r.wave])).toEqual([
      ["CR-A", "12"],
      ["CR-B", "12"],
    ]);
    await mountTimeline({ ...defaultBoard(), queue }, TIMELINE_PATH);

    expect(extentReads()).toEqual([{ release: RELEASE, wave: "12" }]);
    expect(chosenKind()).toBe("wave");
    expect(squash(chipOf("wave"))).toContain("12");
    const wave = defaultExtents()["release:1.1.0/wave:12"]!;
    expectFitted(wave.first, wave.last, "the current wave");
  });

  test("with no CR in progress it opens on the latest wave, its chip naming it", async () => {
    await mountTimeline({ ...defaultBoard(), queue: idleQueue() }, TIMELINE_PATH);

    expect(extentReads()).toEqual([{ release: RELEASE, wave: "13" }]);
    expect(chosenKind()).toBe("wave");
    expect(squash(chipOf("wave"))).toContain("13");
    const wave = defaultExtents()["release:1.1.0/wave:13"]!;
    expectFitted(wave.first, wave.last, "the latest wave");
  });

  test("with no CR and no wave on record it says there is nothing yet, and draws no lane", async () => {
    await mountTimeline({ ...defaultBoard(), queue: [] }, TIMELINE_PATH);

    expect(all("timeline-nothing", timelinePane())).toHaveLength(1);
    expect(extentReads(), "no scope to fit to is asked for").toEqual([]);
    expect(all("timeline-lane")).toHaveLength(0);
    expect(all("timeline-empty")).toHaveLength(0);
  });

  test("a project with work on record never says there is nothing yet", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(all("timeline-nothing")).toHaveLength(0);
    expect(all("timeline-lane").length).toBeGreaterThan(0);
  });
});

describe("the scope chips are shortcuts that fit the view to a CR, a wave or a release", () => {
  test("the CR chip offers the board's CRs, and the release chip its releases, as the Indices tab's chips do", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const crs = (await optionsOf("cr")).map((o) => o.getAttribute("data-value")).sort();
    expect(crs).toEqual(["CR-A", "CR-B", "CR-C", "CR-D", "CR-OLD"]);
    const releases = (await optionsOf("release")).map((o) => o.getAttribute("data-value")).sort();
    expect(releases).toEqual([OLD_RELEASE, RELEASE]);
  });

  test("choosing a CR reads its extent once and fits the view to it; the address does not change", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-B");

    expect(extentReads()).toEqual([{ cr: "CR-C" }, { cr: "CR-B" }]);
    expect(location.pathname).toBe(TIMELINE_PATH);
    expect(chosenKind()).toBe("cr");
    expect(squash(chipOf("cr"))).toContain("CR-B");
    const b = defaultExtents()["cr:CR-B"]!;
    expectFitted(b.first, b.last, "CR-B");
  });

  test("choosing a wave reads that wave's extent and fits the view to it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("wave", "12");

    expect(extentReads().at(-1)).toEqual({ release: RELEASE, wave: "12" });
    expect(chosenKind()).toBe("wave");
    const wave = defaultExtents()["release:1.1.0/wave:12"]!;
    expectFitted(wave.first, wave.last, "wave 12");
  });

  test("choosing a release reads that release's extent and fits the view to it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("release", RELEASE);

    expect(extentReads().at(-1)).toEqual({ release: RELEASE });
    expect(chosenKind()).toBe("release");
    expect(squash(chipOf("release"))).toContain(RELEASE);
    const release = defaultExtents()["release:1.1.0"]!;
    expectFitted(release.first, release.last, "release 1.1.0");
  });

  test("a scope with no record says so, and the chip still names it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-D");

    expect(extentReads().at(-1)).toEqual({ cr: "CR-D" });
    expect(all("timeline-empty", timelinePane())).toHaveLength(1);
    expect(squash(chipOf("cr"))).toContain("CR-D");
  });

  test("leaving a scope with no record for one with records no longer says it has none", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-D");
    await choose("cr", "CR-B");

    expect(all("timeline-empty")).toHaveLength(0);
    const b = defaultExtents()["cr:CR-B"]!;
    expectFitted(b.first, b.last, "CR-B after a scope with none");
  });

  test("a scope longer than the widest zoom shows its latest stretch, 31 days at most", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("release", OLD_RELEASE);

    const old = defaultExtents()["release:0.9.0"]!;
    expect(old.last - old.first, "the fixture's scope is longer than the widest zoom").toBeGreaterThan(MOST);
    const shown = view();
    expect(shown.until, "the view reaches the scope's last record").toBeGreaterThanOrEqual(old.last);
    expect(shown.until - shown.since, "the view is no wider than the widest zoom").toBeLessThanOrEqual(MOST);
    expect(shown.since, "the view shows the scope's latest stretch, not its first").toBeGreaterThan(old.first);
    expect(shown.since, "the view begins inside the scope").toBeLessThan(old.last);
    for (const s of stretchReads()) {
      expect(s.until - s.since, "no read asks for more than 31 days").toBeLessThanOrEqual(MOST);
    }
  });

  test("the view's stretch is the fitted scope's, nowhere near the CR shown before it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-A");

    const shown = view();
    expect(shown.until, "CR-A's view ends long before CR-C's work").toBeLessThan(T - DAY);
  });
});
