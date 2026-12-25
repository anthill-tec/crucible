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
// The scope's spend table is grouped as the reader chooses: by role, harness,
// provider or model, as the read takes one (`by`). It opens on role, and the
// choice is kept while the page is open, across a change of scope and of tab,
// never in the address. Each scope and grouping is one read, carrying the
// indices and the groups together; a late answer for a grouping left behind
// never lands; and which grouping is chosen is said to assistive technology.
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
  askedOf,
  byOf,
  choose,
  chooseGrouping,
  chooseGroupingNow,
  chosenGrouping,
  groupingChipOf,
  groupingChips,
  groupKeys,
  groups,
  keyOf,
  rowKeyed,
  rowsOf,
  readsTokens,
  GROUPINGS,
  type Grouping,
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

// The rows the spend table shows for each grouping, from the fake's reads.
const RELEASE_KEYS: Record<Grouping, string[]> = {
  role: ["FIX", "GREEN", "VERIFY", "unknown"],
  harness: ["claude-code", "pi", "unknown"],
  provider: ["anthropic", "openai", "unknown"],
  model: ["claude-opus-4", "claude-sonnet-4", "gpt-5", "unknown"],
};
const CR_KEYS: Record<Grouping, string[]> = {
  role: ["GREEN", "VERIFY"],
  harness: ["pi"],
  provider: ["openai"],
  model: ["gpt-5"],
};

/** Every grouping chip's state: pressed on `by` alone, as assistive technology is told it. */
function expectPressedOnly(by: Grouping): void {
  for (const g of GROUPINGS) {
    expect(groupingChipOf(g).getAttribute("aria-pressed"), `the ${g} chip says whether it is chosen`).toBe(
      g === by ? "true" : "false",
    );
  }
  expect(chosenGrouping()).toBe(by);
}

describe("the scope's spend is grouped as the reader chooses: by role, harness, provider or model", () => {
  test("the Indices tab opens on role: one read by role carries the indices and the groups, and only the role chip is pressed", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);

    expect(activityReads().map(askedOf), "one read, of the release in focus, by role").toEqual([
      { release: RELEASE, by: "role" },
    ]);
    expect(groupingChips().map((c) => c.getAttribute("data-grouping")).sort()).toEqual([...GROUPINGS].sort());
    for (const g of GROUPINGS) {
      const chip = groupingChipOf(g);
      expect(chip.tagName === "BUTTON" || chip.getAttribute("role") === "button", `the ${g} chip is a button`).toBe(true);
      expect(squash(chip).toLowerCase(), `the ${g} chip names its grouping`).toContain(g);
    }
    expectPressedOnly("role");
    expect(groupKeys()).toEqual(RELEASE_KEYS.role);
    expect(figure(indexOf("acsDelivered"), "met"), "the indices are the same read's").toBe("31");
  });

  test("choosing harness, provider, model and role again each reads the shown scope by it once, and the table shows its groups beside that read's indices", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);

    for (const by of ["harness", "provider", "model", "role"] as const) {
      const before = activityReads().length;
      await chooseGrouping(by);
      expect(activityReads().slice(before).map(askedOf), `choosing ${by} reads the release by ${by}, once`).toEqual([
        { release: RELEASE, by },
      ]);
      expectPressedOnly(by);
      expect(groupKeys(), `the table is grouped by ${by}`).toEqual(RELEASE_KEYS[by]);
      expect(figure(indexOf("acsDelivered"), "met"), "the indices stay the scope's").toBe("31");
      expect(location.pathname).toBe(INDICES_PATH);
      expect(location.search, "the grouping is never in the address").toBe("");
    }
  });

  test("a group of the chosen grouping reads its sessions, tokens and tokens per AC, a group of no key unknown", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await chooseGrouping("harness");

    const pi = rowKeyed(groups(), "pi");
    expect(figure(pi, "sessions")).toBe("6");
    expect(readsTokens(figure(pi, "tokens"), 930_000), `pi's tokens read 930k: ${figure(pi, "tokens")}`).toBe(true);
    expect(readsTokens(figure(pi, "tokensPerAc"), 30_000), `pi's tokens per AC read 30k: ${figure(pi, "tokensPerAc")}`).toBe(true);
    const none = rowKeyed(groups(), "unknown");
    expect(figure(none, "sessions")).toBe("1");
    expect(figure(none, "tokens")).toBe("unknown");
    expect(rowsOf(groups()).map(keyOf), "no role is left in a table grouped by harness").not.toContain("GREEN");
  });

  test("the grouping is kept across a change of scope: a CR, a wave and another release are each read by it, once", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await chooseGrouping("harness");

    let before = activityReads().length;
    await choose("cr", "CR-B");
    expect(activityReads().slice(before).map(askedOf)).toEqual([{ cr: "CR-B", by: "harness" }]);
    expectPressedOnly("harness");
    expect(groupKeys(), "the CR's spend, by harness").toEqual(CR_KEYS.harness);
    expect(figure(indexOf("acsDelivered"), "met"), "the CR's indices, from the same read").toBe("4");

    before = activityReads().length;
    await choose("wave", "13", RELEASE);
    expect(activityReads().slice(before).map(askedOf)).toEqual([{ release: RELEASE, wave: "13", by: "harness" }]);
    expectPressedOnly("harness");
    expect(groupKeys()).toEqual(RELEASE_KEYS.harness);
    expect(figure(indexOf("acsDelivered"), "met")).toBe("12");

    before = activityReads().length;
    await choose("release", NEXT_RELEASE);
    expect(activityReads().slice(before).map(askedOf)).toEqual([{ release: NEXT_RELEASE, by: "harness" }]);
    expectPressedOnly("harness");
    expect(location.search).toBe("");
  });

  test("the grouping is kept across a change of tab: Burndown and back keeps model, and every read after the choice is by model", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await chooseGrouping("model");
    const chosenAt = activityReads().length;
    await showTab("burndown");
    await showTab("indices");

    expectPressedOnly("model");
    expect(groupKeys()).toEqual(RELEASE_KEYS.model);
    expect(activityReads().slice(chosenAt - 1).map(byOf).filter((b) => b !== "model"), "no read by another grouping").toEqual([]);
    expect(location.pathname).toBe(INDICES_PATH);
    expect(location.search).toBe("");
  });

  test("an events or a sessions frame reads the shown scope again by the chosen grouping, once each", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("cr", "CR-B");
    await chooseGrouping("provider");

    let before = activityReads().length;
    await frame("events");
    expect(activityReads().slice(before).map(askedOf)).toEqual([{ cr: "CR-B", by: "provider" }]);
    before = activityReads().length;
    await frame("sessions");
    expect(activityReads().slice(before).map(askedOf)).toEqual([{ cr: "CR-B", by: "provider" }]);
    expect(groupKeys()).toEqual(CR_KEYS.provider);
  });

  test("the grouping is kept only while the page is open: a fresh page at the Indices address opens on role again", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await chooseGrouping("model");
    expect(location.href, "the choice is not in the address").not.toContain("model");

    await mountIndices(defaultBoard(), INDICES_PATH);
    expect(activityReads().map(askedOf)).toEqual([{ release: RELEASE, by: "role" }]);
    expectPressedOnly("role");
    expect(groupKeys()).toEqual(RELEASE_KEYS.role);
  });

  test("a late answer for a grouping left behind never lands on the one chosen", async () => {
    let harnessHeld: (() => void) | null = null;
    const board: IndicesBoard = {
      activity: (url) => {
        if (byOf(url) === "harness") {
          return new Promise<Response>((resolve) => {
            harnessHeld = () => resolve(answered(readFor(url)));
          });
        }
        return answered(readFor(url));
      },
    };
    await mountIndices(board, INDICES_PATH);

    chooseGroupingNow("harness");
    await waitUntil(() => harnessHeld !== null, "the release is read by harness");
    chooseGroupingNow("model");
    await waitUntil(
      () => activityReads().some((u) => byOf(u) === "model"),
      "the release is read by model",
    );
    await waitUntil(
      () => {
        const table = document.querySelectorAll('[data-testid="indices-groups"]');
        return table.length === 1 && Array.from(table[0]!.querySelectorAll('[data-testid="indices-row-key"]')).some(
          (k) => squash(k) === "gpt-5",
        );
      },
      "the table is grouped by model",
    );

    harnessHeld!();
    await settleReads();
    expectPressedOnly("model");
    expect(groupKeys(), "the late harness groups never replace the model's").toEqual(RELEASE_KEYS.model);
  });
});
