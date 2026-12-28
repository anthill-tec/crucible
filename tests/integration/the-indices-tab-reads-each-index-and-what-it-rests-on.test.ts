// The Indices tab draws the answer the activity read gives for its scope:
// each index with its figures and how many CRs it rests on, of how many; an
// unknown figure reads unknown, never 0 and never blank, so a release where
// nothing is known is a page of unknowns; four kinds of cost stay apart —
// billed, notional, the harness's own, and one whose billing nobody said —
// and are never added together; nothing is judged: a grouping is in the
// board's order or by name, never best first; and goals, event types and
// roles are drawn as text, however odd.
//
// Design: storyboard F33 (`.lavish/crucible-v2-design.html`, `#f33`), with
// events where it says rulings. What each index means: "Reading the indices"
// in docs/RUNBOOK.md. The parts read here, and the read the page makes, are
// in tests/helpers/indices-tab-board.ts's header.
import { describe, test, expect, afterEach } from "bun:test";
import type { ActivityRead } from "../../src/activity.ts";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  INDICES_PATH,
  NEXT_RELEASE,
  RELEASE,
  answered,
  billed,
  choose,
  costsIn,
  crRead,
  defaultBoard,
  figure,
  figureEl,
  groups,
  harness,
  indexOf,
  indicesPane,
  keyOf,
  mountIndices,
  notional,
  numbersIn,
  partOf,
  readFor,
  readsTokens,
  releaseRead,
  restsOn,
  rowKeyed,
  rowsOf,
  squash,
  unsaid,
  type IndicesBoard,
} from "../helpers/indices-tab-board";

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
});

const INDICES = [
  "acsDelivered",
  "firstPassYield",
  "repairRate",
  "spendPerAcceptedAc",
  "eventsPerCr",
  "pointsAgainstAcs",
  "workByGoal",
] as const;

describe("each index reads its figures and what it rests on", () => {
  test("every index of the release says how many CRs it rests on, of how many", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const said = Object.fromEntries(INDICES.map((name) => [name, restsOn(indexOf(name))]));
    expect(said).toEqual({
      acsDelivered: [4, 5],
      firstPassYield: [4, 5],
      repairRate: [7, 7],
      spendPerAcceptedAc: [4, 5],
      eventsPerCr: [7, 7],
      pointsAgainstAcs: [4, 7],
      workByGoal: [7, 7],
    });
  });

  test("ACs delivered, first-pass yield and repair rate read the read's figures", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    expect(figure(indexOf("acsDelivered"), "met")).toBe("31");
    expect(figure(indexOf("acsDelivered"), "approved")).toBe("33");
    expect(figure(indexOf("firstPassYield"), "firstPass")).toBe("3");
    expect(figure(indexOf("repairRate"), "repaired")).toBe("1");
  });

  test("spend per accepted AC reads its tokens and each kind of cost per AC, per point, and by build, check, rework and outside", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const spend = indexOf("spendPerAcceptedAc");

    expect(figure(spend, "acceptedAcs")).toBe("31");
    expect(readsTokens(figure(spend, "tokensPerAc"), 58_000), figure(spend, "tokensPerAc")).toBe(true);
    expect(costsIn(figureEl(spend, "costsPerPoint")).map((c) => [c.source, c.notional, c.text.includes("$1.60")])).toEqual([
      ["board", "false", true],
    ]);
    expect(readsTokens(figure(partOf(spend, "build"), "tokensPerAc"), 36_000)).toBe(true);
    expect(readsTokens(figure(partOf(spend, "check"), "tokensPerAc"), 14_000)).toBe(true);
    expect(readsTokens(figure(partOf(spend, "rework"), "tokensPerAc"), 8_000)).toBe(true);
    expect(costsIn(figureEl(partOf(spend, "build"), "costsPerAc")).map((c) => c.text.includes("$0.38"))).toEqual([true]);
    expect(figure(partOf(spend, "outside"), "tokensPerAc"), "outside has no tokens per AC: unknown").toBe("unknown");
    expect(figure(partOf(spend, "outside"), "costsPerAc")).toBe("unknown");
  });

  test("the four kinds of cost per accepted AC stay apart, the notional one and the unsaid one each said, and are never added together", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const spend = indexOf("spendPerAcceptedAc");
    const costs = costsIn(figureEl(spend, "costsPerAc"));

    expect(costs.map((c) => ({ source: c.source, notional: c.notional, dollars: c.text.match(/\$\d+\.\d\d/g) }))).toEqual([
      { source: "board", notional: "false", dollars: ["$0.62"] },
      { source: "board", notional: "true", dollars: ["$0.40"] },
      { source: "board", notional: "unknown", dollars: ["$0.10"] },
      { source: "harness", notional: "false", dollars: ["$0.05"] },
    ]);
    const [billedCost, notionalCost, unsaidCost] = costs;
    expect(notionalCost!.text).toContain("notional");
    expect(unsaidCost!.text, "a billing nobody said reads unknown").toContain("unknown");
    expect(unsaidCost!.text, "and never notional").not.toContain("notional");
    expect(billedCost!.text).not.toContain("unknown");
    expect(billedCost!.text).not.toContain("notional");
    for (const sum of ["$1.17", "$1.12", "$1.02", "$0.72"]) {
      expect(squash(spend), `no figure adds kinds of cost together (${sum})`).not.toContain(sum);
    }
  });

  test("events per CR read each type's count and its share per CR", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const events = indexOf("eventsPerCr");
    expect(numbersIn(figure(rowKeyed(events, "ruling"), "count"))).toEqual([28]);
    expect(numbersIn(figure(rowKeyed(events, "ruling"), "perCr"))).toEqual([4]);
    expect(numbersIn(figure(rowKeyed(events, "override"), "count"))).toEqual([14]);
    expect(numbersIn(figure(rowKeyed(events, "routing"), "perCr"))).toEqual([1]);
  });

  test("points against ACs reads CR by CR, in the board's order, what is undeclared unknown", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const sizing = indexOf("pointsAgainstAcs");
    expect(rowsOf(sizing).map(keyOf)).toEqual(["CR-A", "CR-B", "CR-C", "CR-D", "CR-E", "CR-F", "CR-G"]);
    expect(figure(rowKeyed(sizing, "CR-A"), "points")).toBe("2");
    expect(figure(rowKeyed(sizing, "CR-A"), "acs")).toBe("9");
    expect(figure(rowKeyed(sizing, "CR-D"), "acs")).toBe("unknown");
    expect(figure(rowKeyed(sizing, "CR-E"), "points")).toBe("unknown");
    expect(figure(rowKeyed(sizing, "CR-F"), "points")).toBe("unknown");
  });

  test("work by goal counts each goal and, apart, the CRs with no goal", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const value = indexOf("workByGoal");
    expect(numbersIn(figure(rowKeyed(value, "honest board"), "count"))).toEqual([3]);
    expect(numbersIn(figure(rowKeyed(value, "repair"), "count"))).toEqual([2]);
    const noGoal = rowsOf(value).filter((r) => r.getAttribute("data-no-goal") === "true");
    expect(noGoal, "the CRs with no goal are counted once, as such").toHaveLength(1);
    expect(numbersIn(figure(noGoal[0]!, "count"))).toEqual([1]);
  });

  test("the scope's spend by grouping reads each group's sessions, tokens and tokens per AC, a group of no key unknown", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    const green = rowKeyed(groups(), "GREEN");
    expect(numbersIn(figure(green, "sessions"))).toEqual([7]);
    expect(readsTokens(figure(green, "tokens"), 1_891_000), figure(green, "tokens")).toBe(true);
    expect(readsTokens(figure(green, "tokensPerAc"), 61_000), figure(green, "tokensPerAc")).toBe(true);
    const unknownGroup = rowKeyed(groups(), "unknown");
    expect(numbersIn(figure(unknownGroup, "sessions"))).toEqual([1]);
    expect(figure(unknownGroup, "tokens")).toBe("unknown");
    expect(figure(unknownGroup, "tokensPerAc")).toBe("unknown");
  });
});

describe("an unknown figure reads unknown, never 0 and never blank", () => {
  test("a release where nothing is known reads unknown for each figure it rests on no CR for, a real 0 as 0, and how few CRs each rests on", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    await choose("release", NEXT_RELEASE);

    expect(figure(indexOf("acsDelivered"), "met")).toBe("unknown");
    expect(figure(indexOf("acsDelivered"), "approved")).toBe("unknown");
    expect(figure(indexOf("firstPassYield"), "firstPass")).toBe("unknown");
    const spend = indexOf("spendPerAcceptedAc");
    expect(figure(spend, "acceptedAcs")).toBe("unknown");
    expect(figure(spend, "tokensPerAc")).toBe("unknown");
    expect(figure(spend, "costsPerAc")).toBe("unknown");
    expect(costsIn(figureEl(spend, "costsPerAc"))).toEqual([]);
    expect(figure(spend, "costsPerPoint")).toBe("unknown");
    expect(figure(rowKeyed(indexOf("pointsAgainstAcs"), "CR-H"), "points")).toBe("unknown");
    expect(figure(rowKeyed(indexOf("pointsAgainstAcs"), "CR-H"), "acs")).toBe("unknown");
    expect(figure(indexOf("repairRate"), "repaired"), "the board's 0 is a real 0").toBe("0");

    expect(restsOn(indexOf("acsDelivered"))).toEqual([0, 1]);
    expect(restsOn(indexOf("firstPassYield"))).toEqual([0, 1]);
    expect(restsOn(indexOf("spendPerAcceptedAc"))).toEqual([0, 1]);
    expect(restsOn(indexOf("pointsAgainstAcs"))).toEqual([0, 1]);

    const text = squash(indicesPane());
    for (const word of ["NaN", "undefined", "Infinity", "null", "$0.00"]) {
      expect(text, `an unknown never reads ${word}`).not.toContain(word);
    }
    const blank = Array.from(indicesPane().querySelectorAll('[data-testid="indices-figure"]')).filter((f) => squash(f) === "");
    expect(blank.map((f) => f.getAttribute("data-figure")), "no figure is blank").toEqual([]);
  });
});

describe("nothing is judged: groupings are in the board's order or by name, never best first", () => {
  test("event types, goals and groups read in name order, whatever their counts", async () => {
    await mountIndices(defaultBoard(), INDICES_PATH);
    expect(rowsOf(indexOf("eventsPerCr")).map(keyOf)).toEqual(["override", "routing", "ruling"]);
    expect(
      rowsOf(indexOf("workByGoal"))
        .filter((r) => r.getAttribute("data-no-goal") !== "true")
        .map(keyOf),
    ).toEqual(["accuracy", "honest board", "repair"]);
    expect(rowsOf(groups()).map(keyOf)).toEqual(["FIX", "GREEN", "VERIFY", "unknown"]);
  });
});

describe("what was reported is drawn as text, however odd", () => {
  test("an event type, a goal and a group's key made of markup read as their own text and make no element", async () => {
    const odd = releaseRead();
    odd.indices.eventsPerCr.byType = { '<img src="x" data-odd="type">': 3 };
    odd.indices.eventsPerCr.perCr = { '<img src="x" data-odd="type">': 0.5 };
    odd.indices.workByGoal.byGoal = { "<b data-odd=\"goal\">bold</b> & so on": 2 };
    odd.groups = [{ key: '<i data-odd="role">GREEN</i>', sessions: 1, tokens: 10, costs: [], unpriced: 1, costsPerAc: [] }];
    const board: IndicesBoard = { activity: () => answered(odd) };
    await mountIndices(board, INDICES_PATH);

    expect(indicesPane().querySelectorAll("[data-odd]"), "no reported text became an element").toHaveLength(0);
    expect(rowsOf(indexOf("eventsPerCr")).map(keyOf)).toEqual(['<img src="x" data-odd="type">']);
    expect(rowsOf(indexOf("workByGoal")).filter((r) => r.getAttribute("data-no-goal") !== "true").map(keyOf)).toEqual([
      '<b data-odd="goal">bold</b> & so on',
    ]);
    expect(rowsOf(groups()).map(keyOf)).toEqual(['<i data-odd="role">GREEN</i>']);
  });
});

describe("the same work costs the same on the indices as on the card and the cycle", () => {
  test("a CR's one accepted AC reads its billed, notional, unsaid and harness costs as the card and the cycle say them", async () => {
    const read = crRead("CR-B");
    read.indices.spendPerAcceptedAc.acceptedAcs = 1;
    read.indices.spendPerAcceptedAc.costsPerAc = [billed(1), notional(2), unsaid(1), harness(0.75)];
    const board: IndicesBoard = {
      activity: (url) => (url.searchParams.get("cr") === "CR-B" ? answered(read) : answered(readFor(url))),
    };
    await mountIndices(board, INDICES_PATH);
    await choose("cr", "CR-B");

    const costs = costsIn(figureEl(indexOf("spendPerAcceptedAc"), "costsPerAc"));
    expect(costs.map((c) => [c.source, c.notional, c.text.match(/\$\d+\.\d\d/g)?.[0]])).toEqual([
      ["board", "false", "$1.00"],
      ["board", "true", "$2.00"],
      ["board", "unknown", "$1.00"],
      ["harness", "false", "$0.75"],
    ]);
    expect(costs[2]!.text).toContain("unknown");
    expect(costs[0]!.text).not.toContain("unknown");
  });
});

// ── unpriced sessions, a part with no work, and a count over no CR ────────

/**
 * CR-B's read with 2 of the sessions under its cost per AC unpriced: one in
 * build, one outside any cycle, whose session reported nothing; no rework at
 * all; by role, GREEN priced and RED unpriced.
 */
function unpricedRead(): ActivityRead {
  const read = crRead("CR-B");
  read.indices.spendPerAcceptedAc = {
    ...read.indices.spendPerAcceptedAc,
    unpriced: 2,
    parts: {
      build: { tokensPerAc: 20_000, costsPerAc: [billed(0.5)], unpriced: 1 },
      check: { tokensPerAc: 5_000, costsPerAc: [billed(0.25)], unpriced: 0 },
      rework: { tokensPerAc: 0, costsPerAc: [], unpriced: 0 },
      outside: { costsPerAc: [], unpriced: 1 },
    },
  };
  read.groups = [
    { key: "GREEN", sessions: 1, tokens: 80_000, costs: [billed(2)], unpriced: 0, tokensPerAc: 20_000, costsPerAc: [billed(0.5)], perAcUnpriced: 0 },
    { key: "RED", sessions: 1, costs: [], unpriced: 1, costsPerAc: [], perAcUnpriced: 1 },
  ];
  return read;
}

/** The board answering `read` for CR-B, and the shared reads for every other scope. */
function crBoard(read: ActivityRead): IndicesBoard {
  return { activity: (url) => (url.searchParams.get("cr") === "CR-B" ? answered(read) : answered(readFor(url))) };
}

/** The numbers each `indices-unpriced` of `root` holds, those of a part or row inside it left out unless `root` is one. */
function unpricedOf(root: HTMLElement): number[][] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-testid="indices-unpriced"]'))
    .filter((el) => {
      const holder = el.closest('[data-testid="indices-part"], [data-testid="indices-row"]');
      return holder === null || holder === root || !root.contains(holder);
    })
    .map((el) => numbersIn(squash(el)));
}

describe("a cost per AC says how many of its sessions are unpriced", () => {
  test("spend per accepted AC says its 2 unpriced sessions beside its cost, build and outside 1 each, check and rework nothing", async () => {
    await mountIndices(crBoard(unpricedRead()), INDICES_PATH);
    await choose("cr", "CR-B");
    const spend = indexOf("spendPerAcceptedAc");

    expect(unpricedOf(spend), "the headline's own count, once").toEqual([[2]]);
    expect(unpricedOf(partOf(spend, "build"))).toEqual([[1]]);
    expect(unpricedOf(partOf(spend, "outside"))).toEqual([[1]]);
    expect(unpricedOf(partOf(spend, "check")), "nothing unpriced, nothing said").toEqual([]);
    expect(unpricedOf(partOf(spend, "rework"))).toEqual([]);
  });

  test("each group's cost per AC says its unpriced sessions: RED 1, GREEN nothing", async () => {
    await mountIndices(crBoard(unpricedRead()), INDICES_PATH);
    await choose("cr", "CR-B");

    expect(unpricedOf(rowKeyed(groups(), "RED"))).toEqual([[1]]);
    expect(unpricedOf(rowKeyed(groups(), "GREEN"))).toEqual([]);
  });
});

describe("a part with no work reads none, never unknown", () => {
  test("rework, with no session, reads none; outside, whose one session reported nothing, still reads unknown", async () => {
    await mountIndices(crBoard(unpricedRead()), INDICES_PATH);
    await choose("cr", "CR-B");
    const spend = indexOf("spendPerAcceptedAc");

    const rework = partOf(spend, "rework");
    expect(rework.getAttribute("data-part-state")).toBe("none");
    expect(squash(rework), "no rework at all is not rework of unknown cost").not.toContain("unknown");

    const outside = partOf(spend, "outside");
    expect(outside.getAttribute("data-part-state")).not.toBe("none");
    expect(figure(outside, "tokensPerAc")).toBe("unknown");
    expect(figure(outside, "costsPerAc")).toBe("unknown");

    expect(partOf(spend, "build").getAttribute("data-part-state")).not.toBe("none");
  });
});

/**
 * 1.1.0's read, by role, with a group made only of unmerged work (FIX: its
 * sessions and tokens, and none per AC), one whose merged sessions reported
 * no price (VERIFY) and one whose merged session reported nothing (RED).
 */
function unmergedGroupRead(): ActivityRead {
  const read = releaseRead();
  read.groups = [
    { key: "FIX", sessions: 2, tokens: 40_000, costs: [billed(1.2)], unpriced: 0, tokensPerAc: 0, costsPerAc: [], perAcUnpriced: 0 },
    { key: "GREEN", sessions: 7, tokens: 1_891_000, costs: [billed(11.8)], unpriced: 0, tokensPerAc: 61_000, costsPerAc: [billed(0.38)], perAcUnpriced: 0 },
    { key: "RED", sessions: 1, costs: [], unpriced: 1, costsPerAc: [], perAcUnpriced: 1 },
    { key: "VERIFY", sessions: 2, tokens: 31_000, costs: [], unpriced: 2, tokensPerAc: 1_000, costsPerAc: [], perAcUnpriced: 2 },
  ];
  return read;
}

/** The board answering `read` for 1.1.0 whole, and the shared reads for every other scope. */
function releaseBoard(read: ActivityRead): IndicesBoard {
  return {
    activity: (url) =>
      url.searchParams.get("cr") === null && url.searchParams.get("release") === RELEASE && url.searchParams.get("wave") === null
        ? answered(read)
        : answered(readFor(url)),
  };
}

/** The texts of `row`'s figures per AC, tokens and cost. */
function perAcTexts(row: HTMLElement): string[] {
  return Array.from(row.querySelectorAll<HTMLElement>('[data-testid="indices-figure"]'))
    .filter((f) => f.getAttribute("data-figure") === "tokensPerAc" || f.getAttribute("data-figure") === "costsPerAc")
    .map(squash);
}

describe("a group made only of unmerged work reads none per AC, never unknown", () => {
  test("the group's row reads none per AC, no unknown and no $0.00, its sessions and tokens still drawn", async () => {
    await mountIndices(releaseBoard(unmergedGroupRead()), INDICES_PATH);
    const fix = rowKeyed(groups(), "FIX");

    expect(fix.getAttribute("data-group-state"), "the state the parts use for no work").toBe("none");
    expect(numbersIn(figure(fix, "sessions"))).toEqual([2]);
    expect(readsTokens(figure(fix, "tokens"), 40_000), figure(fix, "tokens")).toBe(true);
    expect(squash(fix), "none per AC is said").toContain("none");
    expect(squash(fix), "no work per AC is not work of unknown cost").not.toContain("unknown");
    expect(squash(fix), "no cost per AC is not a cost of $0.00").not.toContain("$0.00");
    expect(
      perAcTexts(fix).filter((t) => t !== "none"),
      "a figure per AC on the row, if drawn, reads none: never 0 tokens, never unknown",
    ).toEqual([]);
    expect(unpricedOf(fix), "none unpriced, nothing said").toEqual([]);
  });

  test("a group whose merged sessions reported no price or no tokens still reads unknown per AC, with its unpriced count", async () => {
    await mountIndices(releaseBoard(unmergedGroupRead()), INDICES_PATH);

    const verify = rowKeyed(groups(), "VERIFY");
    expect(verify.getAttribute("data-group-state")).not.toBe("none");
    expect(readsTokens(figure(verify, "tokensPerAc"), 1_000), figure(verify, "tokensPerAc")).toBe(true);
    expect(figure(verify, "costsPerAc"), "merged sessions with no price: unknown").toBe("unknown");
    expect(unpricedOf(verify)).toEqual([[2]]);

    const red = rowKeyed(groups(), "RED");
    expect(red.getAttribute("data-group-state")).not.toBe("none");
    expect(figure(red, "tokensPerAc"), "a merged session that reported no tokens: unknown").toBe("unknown");
    expect(figure(red, "costsPerAc")).toBe("unknown");
    expect(unpricedOf(red)).toEqual([[1]]);

    const green = rowKeyed(groups(), "GREEN");
    expect(green.getAttribute("data-group-state")).not.toBe("none");
    expect(squash(green)).not.toContain("none");
  });
});

describe("a count over no CR reads unknown", () => {
  /** A scope of no CR at all: a voided CR's, or a wave whose CRs were all voided. */
  function noCrRead(url: URL): ActivityRead {
    const read = releaseRead();
    return {
      ...read,
      scope: url.searchParams.get("cr") !== null ? { cr: url.searchParams.get("cr")! } : { release: url.searchParams.get("release") ?? "" },
      crs: [],
      merged: [],
      indices: {
        acsDelivered: { restsOn: 0, of: 0, leftOut: [] },
        firstPassYield: { restsOn: 0, of: 0, leftOut: [] },
        repairRate: { restsOn: 0, of: 0 },
        spendPerAcceptedAc: {
          costsPerAc: [],
          unpriced: 0,
          parts: {
            build: { costsPerAc: [], unpriced: 0 },
            check: { costsPerAc: [], unpriced: 0 },
            rework: { costsPerAc: [], unpriced: 0 },
            outside: { costsPerAc: [], unpriced: 0 },
          },
          costsPerPoint: [],
          pointsLeftOut: [],
          restsOn: 0,
          of: 0,
          leftOut: [],
        },
        eventsPerCr: { perCr: {}, restsOn: 0, of: 0 },
        pointsAgainstAcs: { rows: [], restsOn: 0, of: 0 },
        workByGoal: { byGoal: {}, restsOn: 0, of: 0 },
      },
      spend: { sessions: 0, costs: [], unpriced: 0, parts: releaseRead().spend.parts },
      by: "role",
      groups: [],
    };
  }

  test("repairs, events and the CRs with no goal each read unknown, and no event count reads 0", async () => {
    await mountIndices({ activity: (url) => answered(noCrRead(url)) }, INDICES_PATH);

    expect(figure(indexOf("repairRate"), "repaired")).toBe("unknown");
    const events = indexOf("eventsPerCr");
    const counts = Array.from(events.querySelectorAll<HTMLElement>('[data-testid="indices-figure"][data-figure="count"]'));
    expect(counts.map(squash), "the events over no CR: one count, unknown").toEqual(["unknown"]);
    expect(rowsOf(events), "no type of event is drawn").toEqual([]);
    const noGoal = rowsOf(indexOf("workByGoal")).filter((r) => r.getAttribute("data-no-goal") === "true");
    expect(noGoal).toHaveLength(1);
    expect(figure(noGoal[0]!, "count")).toBe("unknown");
  });
});
