// A scope's spend grouped by the role, harness, provider or model of each
// session: sessions, tokens and cost of all the scope's work, and each per
// accepted AC, counting, as spend per accepted AC does, only the work of the
// merged CRs whose accepted ACs it divides by, with the unpriced sessions
// under it counted. The grouping is of spend alone; the indices belong to CRs,
// never to a model.
//
// One CR of 5 points merged in release 9.1.0 with 2 ACs met, its four sessions:
//   GREEN   claude-code, acme/flat, 2M tokens and 0.5M of context: the board's
//           billed $2, 2.5M tokens;
//   RED     claude-code, acme/flat, nothing reported: no cost, counted;
//   VERIFY  codex, acme/flat on a plan, 1M: the board's notional $1;
//   FIX     claude-code, zeta/z1 (no price), 1M, its harness reporting $0.50:
//           the harness's own $0.50.
//
// A session that never reported the field a grouping asks for is in the group
// whose key is `null`, unknown, apart from one that reported the word
// "unknown".
//
// The wire is described in tests/helpers/activity-board.ts.
import { afterEach, describe, expect, test } from "bun:test";
import {
  M,
  activity,
  activityBoard,
  billed,
  flat,
  harnessCost,
  indexOf,
  mergedPlan,
  notional,
  planned,
  stopActivityBoards,
  workedPlan,
} from "../helpers/activity-board.ts";
import type { ActivityWire, Board } from "../helpers/activity-board.ts";

afterEach(stopActivityBoards);

async function groupedBoard(): Promise<Board> {
  const b = await activityBoard("activity-groups", ["9.1.0"]);
  await planned(b, "CR-G1", { release: "9.1.0", wave: "1", points: 5, acs: 2 });
  const plan = await workedPlan(b, "CR-G1", [
    {
      kind: "red-green",
      sessions: [
        flat("GREEN", 2, { harness: "claude-code", contextTokens: M / 2 }),
        { role: "RED", harness: "claude-code", provider: "acme", model: "flat" },
      ],
    },
    { kind: "verify", sessions: [flat("VERIFY", 1, { harness: "codex", billing: "plan", acsMet: 2 })] },
    {
      kind: "fix",
      sessions: [{ role: "FIX", harness: "claude-code", provider: "zeta", model: "z1", input: M, costUsd: 0.5 }],
    },
  ]);
  await mergedPlan(b, plan.planId, "a0a0a01", 0);
  return b;
}

type Group = NonNullable<ActivityWire["groups"]>[number];

/** The read's groups, which it must carry, by key. */
function groupsOf(read: ActivityWire): Map<string | null, Group> {
  expect(Array.isArray(read.groups), `the read carries groups: ${JSON.stringify(read)}`).toBe(true);
  return new Map(read.groups!.map((group) => [group.key, group]));
}

describe("a scope's spend, grouped", () => {
  test("by role: each role's sessions, tokens and costs, and each per the scope's 2 accepted ACs", async () => {
    const read = await activity(await groupedBoard(), "release=9.1.0&by=role");
    expect(read.by).toBe("role");
    const groups = groupsOf(read);
    expect([...groups.keys()].sort()).toEqual(["FIX", "GREEN", "RED", "VERIFY"]);
    expect(groups.get("GREEN")).toMatchObject({ sessions: 1, tokens: 2.5 * M, costs: [billed(2)], unpriced: 0, costsPerAc: [billed(1)] });
    expect(groups.get("GREEN")?.tokensPerAc).toBeCloseTo(1.25 * M, 6);
    expect(groups.get("VERIFY")).toMatchObject({ sessions: 1, tokens: M, costs: [notional(1)], unpriced: 0, costsPerAc: [notional(0.5)] });
    expect(groups.get("FIX")).toMatchObject({ sessions: 1, tokens: M, costs: [harnessCost(0.5)], unpriced: 0, costsPerAc: [harnessCost(0.25)] });
    const red = groups.get("RED");
    expect(red).toMatchObject({ sessions: 1, costs: [], unpriced: 1, costsPerAc: [] });
    expect(red).not.toHaveProperty("tokens");
    expect(red).not.toHaveProperty("tokensPerAc");
  });

  test("by harness: claude-code's billed and harness costs kept apart, beside codex's notional", async () => {
    const groups = groupsOf(await activity(await groupedBoard(), "release=9.1.0&by=harness"));
    expect([...groups.keys()].sort()).toEqual(["claude-code", "codex"]);
    expect(groups.get("claude-code")).toMatchObject({
      sessions: 3,
      tokens: 3.5 * M,
      costs: [billed(2), harnessCost(0.5)],
      unpriced: 1,
      costsPerAc: [billed(1), harnessCost(0.25)],
    });
    expect(groups.get("claude-code")?.tokensPerAc).toBeCloseTo(1.75 * M, 6);
    expect(groups.get("codex")).toMatchObject({ sessions: 1, tokens: M, costs: [notional(1)], unpriced: 0 });
  });

  test("by provider and by model: acme's billed and notional never added together", async () => {
    const b = await groupedBoard();
    const providers = groupsOf(await activity(b, "release=9.1.0&by=provider"));
    expect([...providers.keys()].sort()).toEqual(["acme", "zeta"]);
    expect(providers.get("acme")).toMatchObject({ sessions: 3, tokens: 3.5 * M, costs: [billed(2), notional(1)], unpriced: 1 });
    expect(providers.get("zeta")).toMatchObject({ sessions: 1, tokens: M, costs: [harnessCost(0.5)], unpriced: 0 });
    const models = groupsOf(await activity(b, "release=9.1.0&by=model"));
    expect([...models.keys()].sort()).toEqual(["flat", "z1"]);
    expect(models.get("flat")).toMatchObject({ sessions: 3, costs: [billed(2), notional(1)], costsPerAc: [billed(1), notional(0.5)] });
    expect(models.get("z1")).toMatchObject({ sessions: 1, costs: [harnessCost(0.5)], costsPerAc: [harnessCost(0.25)] });
  });

  test("the whole scope's spend and its cost per accepted AC hold every kind apart; with no `by` there are no groups", async () => {
    const read = await activity(await groupedBoard(), "cr=CR-G1");
    expect(read).not.toHaveProperty("groups");
    expect(read).not.toHaveProperty("by");
    expect(read.spend).toMatchObject({
      sessions: 4,
      tokens: 4.5 * M,
      costs: [billed(2), notional(1), harnessCost(0.5)],
      unpriced: 1,
    });
    const perAc = indexOf(read, "spendPerAcceptedAc");
    expect(perAc).toMatchObject({
      acceptedAcs: 2,
      costsPerAc: [billed(1), notional(0.5), harnessCost(0.25)],
      costsPerPoint: [billed(0.4), notional(0.2), harnessCost(0.1)],
    });
    expect(perAc.tokensPerAc).toBeCloseTo(2.25 * M, 6);
  });
});

describe("a session that never reported the grouped field", () => {
  /**
   * CR-U, merged with 2 ACs met, five sessions:
   *   GREEN   claude-code, acme/flat, $2;
   *   VERIFY  harness "unknown", acme/flat, $1;
   *   FIX     no harness, acme/flat, $1;
   *   RED     claude-code, provider and model "unknown", 1M, no price: unpriced;
   *   RED     claude-code, no provider, no model, nothing reported: unpriced.
   */
  async function unknownFieldBoard(): Promise<Board> {
    const b = await activityBoard("activity-unknown-field", ["9.1.0"]);
    await planned(b, "CR-U", { release: "9.1.0", wave: "1", points: 3, acs: 2 });
    const plan = await workedPlan(b, "CR-U", [
      {
        kind: "red-green",
        sessions: [
          flat("GREEN", 2, { harness: "claude-code" }),
          { role: "RED", harness: "claude-code", provider: "unknown", model: "unknown", input: M },
          { role: "RED", harness: "claude-code" },
        ],
      },
      { kind: "verify", sessions: [flat("VERIFY", 1, { harness: "unknown", acsMet: 2 })] },
      { kind: "fix", sessions: [flat("FIX", 1)] },
    ]);
    await mergedPlan(b, plan.planId, "e0e0e01", 0);
    return b;
  }

  test("by harness: the session with no harness is in the null group, apart from the one that reported \"unknown\"", async () => {
    const groups = groupsOf(await activity(await unknownFieldBoard(), "cr=CR-U&by=harness"));
    expect(groups.size).toBe(3);
    expect(groups.get("claude-code")).toMatchObject({ sessions: 3, tokens: 3 * M, costs: [billed(2)], unpriced: 2 });
    expect(groups.get("unknown")).toMatchObject({ sessions: 1, tokens: M, costs: [billed(1)], unpriced: 0, costsPerAc: [billed(0.5)] });
    expect(groups.has(null), `a null-keyed group: ${JSON.stringify([...groups.keys()])}`).toBe(true);
    expect(groups.get(null)).toMatchObject({ key: null, sessions: 1, tokens: M, costs: [billed(1)], unpriced: 0, costsPerAc: [billed(0.5)] });
  });

  test("by provider and by model: the session that reported neither is in the null group, apart from the one that reported \"unknown\"", async () => {
    const b = await unknownFieldBoard();
    for (const [by, priced] of [
      ["provider", "acme"],
      ["model", "flat"],
    ] as const) {
      const groups = groupsOf(await activity(b, `cr=CR-U&by=${by}`));
      expect({ by, size: groups.size }).toEqual({ by, size: 3 });
      expect(groups.get(priced), by).toMatchObject({ sessions: 3, tokens: 4 * M, costs: [billed(4)], unpriced: 0 });
      expect(groups.get("unknown"), by).toMatchObject({ sessions: 1, tokens: M, costs: [], unpriced: 1 });
      const missing = groups.get(null);
      expect(missing, `${by}: a null-keyed group`).toMatchObject({ key: null, sessions: 1, costs: [], unpriced: 1 });
      expect(missing, by).not.toHaveProperty("tokens");
    }
  });
});

describe("a group's figures per accepted AC count only the merged CRs' work, as the headline's do", () => {
  /**
   * Release 9.1.0, a release still in progress:
   *   CR-M  5 points, 4 ACs, merged with 4 met:
   *           GREEN   claude-code, acme/flat, 2M: the board's billed $2;
   *           RED     claude-code, nothing reported: unpriced;
   *           VERIFY  codex, acme/flat, 0.5M: the board's billed $0.50.
   *   CR-W  3 points, 2 ACs, worked and never merged:
   *           GREEN   claude-code, acme/flat, 3M: the board's billed $3;
   *           RED     claude-code, nothing reported: unpriced;
   *           FIX     pi, zeta/z1, 1M, its harness reporting $0.40.
   *
   * Spend per accepted AC rests on CR-M alone: $2.50 and 2.5M over its 4 ACs,
   * one of its sessions unpriced. The groups' sessions, tokens and costs are
   * the whole scope's, CR-W's included.
   */
  async function inProgressBoard(): Promise<Board> {
    const b = await activityBoard("activity-in-progress", ["9.1.0"]);
    await planned(b, "CR-M", { release: "9.1.0", wave: "1", points: 5, acs: 4 });
    await planned(b, "CR-W", { release: "9.1.0", wave: "1", points: 3, acs: 2 });
    const m = await workedPlan(b, "CR-M", [
      {
        kind: "red-green",
        sessions: [flat("GREEN", 2, { harness: "claude-code" }), { role: "RED", harness: "claude-code" }],
      },
      { kind: "verify", sessions: [flat("VERIFY", 0.5, { harness: "codex", acsMet: 4 })] },
    ]);
    await mergedPlan(b, m.planId, "f0f0f01", 0);
    await workedPlan(b, "CR-W", [
      {
        kind: "red-green",
        sessions: [flat("GREEN", 3, { harness: "claude-code" }), { role: "RED", harness: "claude-code" }],
      },
      { kind: "fix", sessions: [{ role: "FIX", harness: "pi", provider: "zeta", model: "z1", input: M, costUsd: 0.4 }] },
    ]);
    return b;
  }

  /** Every kind of cost the groups' costs per AC hold, summed across the groups, keyed by its kind. */
  function summedCostsPerAc(groups: Group[]): Record<string, number> {
    const sums: Record<string, number> = {};
    for (const group of groups) {
      for (const cost of group.costsPerAc) {
        const kind = `${cost.source}/${String(cost.notional)}`;
        sums[kind] = (sums[kind] ?? 0) + cost.usd;
      }
    }
    return sums;
  }

  test("spend per accepted AC rests on the merged CR alone: $0.625 and 625k tokens per AC, and says its 1 unpriced session", async () => {
    const read = await activity(await inProgressBoard(), "release=9.1.0");
    expect([...read.merged]).toEqual(["CR-M"]);
    expect(read.spend).toMatchObject({
      sessions: 6,
      tokens: 6.5 * M,
      costs: [billed(5.5), harnessCost(0.4)],
      unpriced: 2,
    });
    const perAc = indexOf(read, "spendPerAcceptedAc");
    expect(perAc).toMatchObject({ acceptedAcs: 4, costsPerAc: [billed(0.625)], restsOn: 1, of: 1, leftOut: [] });
    expect(perAc.tokensPerAc).toBeCloseTo(0.625 * M, 6);
    expect(perAc.unpriced, "the unpriced sessions among the merged CR's, CR-W's RED not among them").toBe(1);
  });

  test("by role: each group's sessions, tokens and costs are the scope's, its figures per AC the merged CR's alone", async () => {
    const groups = groupsOf(await activity(await inProgressBoard(), "release=9.1.0&by=role"));
    expect([...groups.keys()].sort()).toEqual(["FIX", "GREEN", "RED", "VERIFY"]);

    const green = groups.get("GREEN");
    expect(green).toMatchObject({ sessions: 2, tokens: 5 * M, costs: [billed(5)], unpriced: 0 });
    expect(green?.costsPerAc, "CR-M's $2 over its 4 ACs, never CR-W's $3 beside it").toEqual([billed(0.5)]);
    expect(green?.tokensPerAc).toBeCloseTo(0.5 * M, 6);
    expect(green?.perAcUnpriced).toBe(0);

    const verify = groups.get("VERIFY");
    expect(verify).toMatchObject({ sessions: 1, tokens: 0.5 * M, costs: [billed(0.5)], unpriced: 0, costsPerAc: [billed(0.125)] });
    expect(verify?.tokensPerAc).toBeCloseTo(0.125 * M, 6);
    expect(verify?.perAcUnpriced).toBe(0);

    const red = groups.get("RED");
    expect(red).toMatchObject({ sessions: 2, costs: [], unpriced: 2, costsPerAc: [] });
    expect(red?.perAcUnpriced, "CR-M's RED alone is under the figure per AC").toBe(1);
    expect(red).not.toHaveProperty("tokens");
    expect(red).not.toHaveProperty("tokensPerAc");

    const fix = groups.get("FIX");
    expect(fix).toMatchObject({ sessions: 1, tokens: M, costs: [harnessCost(0.4)], unpriced: 0 });
    expect(fix?.costsPerAc, "the unmerged CR's fix costs nothing per accepted AC").toEqual([]);
    expect(fix?.perAcUnpriced).toBe(0);
  });

  test("by harness: claude-code's per-AC cost is CR-M's $2 over 4 ACs; pi, only the unmerged CR's work, has none per AC", async () => {
    const groups = groupsOf(await activity(await inProgressBoard(), "release=9.1.0&by=harness"));
    expect([...groups.keys()].sort()).toEqual(["claude-code", "codex", "pi"]);
    const claude = groups.get("claude-code");
    expect(claude).toMatchObject({ sessions: 4, tokens: 5 * M, costs: [billed(5)], unpriced: 2, costsPerAc: [billed(0.5)] });
    expect(claude?.tokensPerAc).toBeCloseTo(0.5 * M, 6);
    expect(claude?.perAcUnpriced).toBe(1);
    expect(groups.get("codex")).toMatchObject({ sessions: 1, costs: [billed(0.5)], costsPerAc: [billed(0.125)], perAcUnpriced: 0 });
    expect(groups.get("pi")).toMatchObject({ sessions: 1, costs: [harnessCost(0.4)], costsPerAc: [], perAcUnpriced: 0 });
  });

  test("by every grouping, the groups' costs and tokens per AC, and their unpriced sessions, add up to spend per accepted AC's", async () => {
    const b = await inProgressBoard();
    for (const by of ["role", "harness", "provider", "model"]) {
      const read = await activity(b, `release=9.1.0&by=${by}`);
      const perAc = indexOf(read, "spendPerAcceptedAc");
      const groups = read.groups ?? [];
      expect({ by, costsPerAc: summedCostsPerAc(groups) }).toEqual({
        by,
        costsPerAc: { "board/false": expect.closeTo(0.625, 9) },
      });
      const tokens = groups.reduce((sum, group) => sum + (group.tokensPerAc ?? 0), 0);
      expect({ by, tokensPerAc: tokens }).toEqual({ by, tokensPerAc: expect.closeTo(0.625 * M, 6) });
      const unpriced = groups.reduce((sum, group) => sum + (group.perAcUnpriced ?? 0), 0);
      expect({ by, perAcUnpriced: unpriced }).toEqual({ by, perAcUnpriced: 1 });
      expect({ by, headline: perAc.unpriced }).toEqual({ by, headline: 1 });
    }
  });
});
