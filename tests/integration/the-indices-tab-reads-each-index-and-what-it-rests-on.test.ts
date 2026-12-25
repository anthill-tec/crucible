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
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  INDICES_PATH,
  NEXT_RELEASE,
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
