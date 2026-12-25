// The Roadmap's analytics pane gains a row of two tabs, Burndown and Indices.
// Burndown is what /p/<key>/roadmap/analytics opens, as it did; Indices is at
// /p/<key>/roadmap/analytics/indices, so it can be reloaded or shared, and
// Back and the way to the Roadmap work as they do. The Indices tab opens on
// the release in focus, its scope chips choose a CR, a wave or a release from
// what the board holds, and the choice is kept while the page is open, never
// in the address. It reads when it is shown: once for a scope, again when
// what it shows may have changed, never for a tab nobody opened; a late
// answer for a scope left behind never lands on the one shown, and a failed
// read says so and leaves the rest of the page.
//
// Design: storyboard F33 (`.lavish/crucible-v2-design.html`, `#f33`), less its
// "since…" chip. The parts read here, and the read the page makes, are in
// tests/helpers/indices-tab-board.ts's header.
//
// Drives the REAL public/app.js under happy-dom through the shared mount, a
// fixture fetch answering in the board's own activity shape, and the shared
// fake EventSource. A late answer is held open by hand; nothing sleeps.
import { describe, test, expect, afterEach } from "bun:test";
import { actThenSettle, settleReads, unmountUi, waitUntil } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  ANALYTICS_PATH,
  INDICES_PATH,
  KEY,
  NEXT_RELEASE,
  QUEUE,
  RELEASE,
  activityReads,
  analyticsPane,
  answered,
  choose,
  chooseNow,
  chipOf,
  chosenKind,
  crRead,
  defaultBoard,
  errorCount,
  figure,
  frame,
  indexOf,
  indicesPane,
  indicesPaneCount,
  json,
  mountIndices,
  optionsOf,
  readFor,
  releaseRead,
  restsOn,
  scopeOf,
  showTab,
  squash,
  tabOf,
  tabs,
  type IndicesBoard,
} from "../helpers/indices-tab-board";

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
});

const releaseOnly = { release: RELEASE };

describe("the analytics pane shows Burndown and Indices as two tabs", () => {
  test("the analytics address opens on Burndown, its chart and forecast as they were, and reads no indices", async () => {
    await mountIndices(defaultBoard(), ANALYTICS_PATH);

    expect(tabs().map((t) => t.getAttribute("data-tab"))).toEqual(["burndown", "indices"]);
    expect(analyticsPane().querySelectorAll('[data-testid="analytics-tabs"]')).toHaveLength(1);
    expect(squash(tabOf("burndown"))).toBe("Burndown");
    expect(squash(tabOf("indices"))).toBe("Indices");
    expect(tabOf("burndown").getAttribute("aria-selected")).toBe("true");
    expect(tabOf("indices").getAttribute("aria-selected")).toBe("false");
    expect(document.querySelectorAll('[data-testid="burndown-chart"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="analytics-forecast"]')).toHaveLength(1);
    expect(indicesPaneCount()).toBe(0);
    expect(activityReads(), "a tab nobody opened is never read").toEqual([]);
  });

  test("once the Indices tab is left for the Roadmap, a frame reads no indices", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    expect(activityReads().map(scopeOf), "the Indices tab read its release").toEqual([releaseOnly]);
    const back = Array.from(analyticsPane().querySelectorAll<HTMLElement>("button")).find((b) =>
      squash(b).includes("roadmap"),
    );
    await actThenSettle(() => back!.click());
    expect(location.pathname).toBe(`/p/${KEY}/roadmap`);

    await frame("events");
    await frame("sessions");
    expect(activityReads().map(scopeOf), "no read for a tab no longer shown").toEqual([releaseOnly]);
  });

  test("the Indices tab moves to its own address, shows the indices in place of the chart, and reads the release in focus once", async () => {
    await mountIndices(defaultBoard(), ANALYTICS_PATH);
    await showTab("indices");

    expect(location.pathname).toBe(INDICES_PATH);
    expect(tabOf("indices").getAttribute("aria-selected")).toBe("true");
    expect(tabOf("burndown").getAttribute("aria-selected")).toBe("false");
    indicesPane();
    expect(document.querySelectorAll('[data-testid="burndown-chart"]'), "the chart is not shown beside the indices").toHaveLength(0);
    expect(activityReads().map(scopeOf)).toEqual([releaseOnly]);
    expect(chosenKind()).toBe("release");
    expect(squash(chipOf("release"))).toContain(RELEASE);
    expect(figure(indexOf("acsDelivered"), "met")).toBe("31");
  });

  test("the Indices address, opened or reloaded, shows the Indices tab on the release in focus", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);

    expect(tabOf("indices").getAttribute("aria-selected")).toBe("true");
    expect(chosenKind()).toBe("release");
    expect(activityReads().map(scopeOf)).toEqual([releaseOnly]);
    expect(restsOn(indexOf("acsDelivered"))).toEqual([4, 5]);
  });

  test("Back from the Indices tab returns to Burndown, at the analytics address", async () => {
    await mountIndices(defaultBoard(), ANALYTICS_PATH);
    await showTab("indices");
    expect(location.pathname).toBe(INDICES_PATH);

    await actThenSettle(() => history.back());
    await waitUntil(() => location.pathname === ANALYTICS_PATH, "Back reaches the analytics address");
    await settleReads();
    expect(tabOf("burndown").getAttribute("aria-selected")).toBe("true");
    expect(indicesPaneCount()).toBe(0);
    expect(document.querySelectorAll('[data-testid="burndown-chart"]')).toHaveLength(1);
  });

  test("the Burndown tab goes back to the analytics address and its chart", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await showTab("burndown");

    expect(location.pathname).toBe(ANALYTICS_PATH);
    expect(tabOf("burndown").getAttribute("aria-selected")).toBe("true");
    expect(indicesPaneCount()).toBe(0);
    expect(document.querySelectorAll('[data-testid="burndown-chart"]')).toHaveLength(1);
  });

  test("the way to the Roadmap from the Indices tab reaches the Roadmap", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const back = Array.from(analyticsPane().querySelectorAll<HTMLElement>("button")).find((b) =>
      squash(b).includes("roadmap"),
    );
    expect(back, "the analytics pane keeps its way to the Roadmap").toBeDefined();
    await actThenSettle(() => back!.click());

    expect(location.pathname).toBe(`/p/${KEY}/roadmap`);
    expect(document.querySelectorAll('[data-testid="analytics-pane"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid="roadmap-zones"]').length).toBeGreaterThan(0);
  });
});

describe("the scope chips choose a CR, a wave or a release the board holds", () => {
  test("the CR chip offers the board's CRs, and the release chip its releases, and no other", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);

    const crs = (await optionsOf("cr")).map((o) => o.getAttribute("data-value")).sort();
    expect(crs).toEqual(QUEUE.map((r) => r.cr).sort());
    const releases = (await optionsOf("release")).map((o) => o.getAttribute("data-value")).sort();
    expect(releases).toEqual([RELEASE, NEXT_RELEASE]);
  });

  test("the wave chip offers the waves of the release in focus, each a wave the board holds", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);

    const waves = (await optionsOf("wave")).map((o) => `${o.getAttribute("data-release")}/${o.getAttribute("data-value")}`);
    const held = new Set(QUEUE.map((r) => `${r.release}/${r.wave}`));
    expect(waves).toContain(`${RELEASE}/12`);
    expect(waves).toContain(`${RELEASE}/13`);
    expect(waves.filter((w) => !held.has(w)), "no wave the board does not hold").toEqual([]);
    expect(new Set(waves).size, "each wave offered once").toBe(waves.length);
  });

  test("choosing a CR reads that CR once and shows its figures, and the address does not change", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("cr", "CR-B");

    expect(activityReads().map(scopeOf)).toEqual([releaseOnly, { cr: "CR-B" }]);
    expect(chosenKind()).toBe("cr");
    expect(squash(chipOf("cr"))).toContain("CR-B");
    expect(figure(indexOf("acsDelivered"), "met")).toBe("4");
    expect(restsOn(indexOf("acsDelivered"))).toEqual([1, 1]);
    expect(location.pathname).toBe(INDICES_PATH);
    expect(location.search).toBe("");
  });

  test("choosing a wave reads that wave of its release once and shows its figures", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("wave", "13", RELEASE);

    expect(activityReads().map(scopeOf)).toEqual([releaseOnly, { release: RELEASE, wave: "13" }]);
    expect(chosenKind()).toBe("wave");
    expect(squash(chipOf("wave"))).toContain("13");
    expect(figure(indexOf("acsDelivered"), "met")).toBe("12");
    expect(location.pathname).toBe(INDICES_PATH);
    expect(location.search).toBe("");
  });

  test("choosing another release reads it whole, with no wave, once", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("release", NEXT_RELEASE);

    expect(activityReads().map(scopeOf)).toEqual([releaseOnly, { release: NEXT_RELEASE }]);
    expect(chosenKind()).toBe("release");
    expect(squash(chipOf("release"))).toContain(NEXT_RELEASE);
    expect(restsOn(indexOf("acsDelivered"))).toEqual([0, 1]);
  });

  test("the choice is kept while the page is open: Burndown and back shows the same CR, never the release again", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("cr", "CR-B");
    await showTab("burndown");
    await showTab("indices");

    expect(chosenKind()).toBe("cr");
    expect(squash(chipOf("cr"))).toContain("CR-B");
    expect(figure(indexOf("acsDelivered"), "met")).toBe("4");
    const reads = activityReads().map(scopeOf);
    expect(reads.slice(2).filter((s) => s.cr !== "CR-B"), "no read of another scope after the choice").toEqual([]);
    expect(location.search).toBe("");
  });
});

describe("the Indices tab reads when it is shown, and only then", () => {
  test("an events frame reads the shown scope again, once", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("cr", "CR-B");
    const before = activityReads().length;

    await frame("events");
    expect(activityReads().slice(before).map(scopeOf)).toEqual([{ cr: "CR-B" }]);
  });

  test("a sessions frame, which may change the scope's spend, reads the shown scope again, once", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const before = activityReads().length;

    await frame("sessions");
    expect(activityReads().slice(before).map(scopeOf)).toEqual([releaseOnly]);
  });

  test("an agents frame, a heartbeat, reads no indices", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    expect(activityReads().map(scopeOf), "the Indices tab read its release").toEqual([releaseOnly]);

    await frame("agents");
    expect(activityReads().map(scopeOf)).toEqual([releaseOnly]);
    expect(figure(indexOf("acsDelivered"), "met")).toBe("31");
  });

  test("once the Indices tab is left for Burndown, no frame reads the indices", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await showTab("burndown");
    const before = activityReads().length;
    expect(before, "the Indices tab read its release").toBe(1);

    await frame("events");
    await frame("sessions");
    expect(activityReads().length, "no read for a tab no longer shown").toBe(before);
    expect(document.querySelectorAll('[data-testid="burndown-chart"]')).toHaveLength(1);
  });

  test("a late answer for the release left behind never lands on the CR shown", async () => {
    let releaseHeld: (() => void) | null = null;
    const board: IndicesBoard = {
      activity: (url) => {
        if (url.searchParams.get("release") === RELEASE && url.searchParams.get("cr") === null) {
          return new Promise<Response>((resolve) => {
            releaseHeld = () => resolve(answered(releaseRead()));
          });
        }
        return answered(readFor(url));
      },
    };
    await mountIndices(board, ANALYTICS_PATH);

    tabOf("indices").click();
    await waitUntil(() => releaseHeld !== null, "the Indices tab reads the release in focus");
    await waitUntil(() => indicesPaneCount() === 1, "the Indices tab is shown");
    await chooseNow("cr", "CR-B");
    await waitUntil(
      () => activityReads().some((u) => u.searchParams.get("cr") === "CR-B"),
      "the CR is read",
    );
    await waitUntil(
      () => document.querySelector('[data-testid="indices-index"][data-index="acsDelivered"]') !== null &&
        squash(indexOf("acsDelivered").querySelector('[data-figure="met"]')) === "4",
      "the CR's figures are shown",
    );

    releaseHeld!();
    await settleReads();
    expect(chosenKind()).toBe("cr");
    expect(figure(indexOf("acsDelivered"), "met"), "the release's 31 never replaces the CR's 4").toBe("4");
    expect(restsOn(indexOf("acsDelivered"))).toEqual([1, 1]);
  });

  test("a failed read says so, keeps the tabs and the chips, and the next choice reads and shows its figures", async () => {
    let fail = true;
    const board: IndicesBoard = {
      activity: (url) => (fail ? json(500, { ok: false, error: "the board failed the read" }) : answered(readFor(url))),
    };
    await mountIndices(board, INDICES_PATH);

    expect(errorCount()).toBe(1);
    expect(tabs()).toHaveLength(2);
    expect(tabOf("indices").getAttribute("aria-selected")).toBe("true");
    expect(chosenKind()).toBe("release");
    expect(indicesPane().querySelectorAll('[data-testid="indices-scope-chip"]')).toHaveLength(3);
    expect(squash(indicesPane()), "a failed read claims no figure").not.toContain("31");

    fail = false;
    await choose("cr", "CR-B");
    expect(errorCount()).toBe(0);
    expect(figure(indexOf("acsDelivered"), "met")).toBe(String(crRead().indices.acsDelivered.met));
  });
});
