// What work costs is one rule on every read: the board's own price; without
// one, the figure the harness reported, said to be the harness's; notional and
// billed never added together; what has neither is counted as unknown. So the
// same work costs the same on the agent's card (`sessionCost`), its cycle
// (`sumSessionSpend` over the cycle's sessions), its CR and its wave on the
// queue read, and the indices.
//
// How a cost is billed is what its sessions said: on a plan it is notional,
// pay-per-token it is billed, and when nobody said it is unknown — the
// board's price with no `notional` key, summed apart from both and never
// added to either. A harness's own figure is `notional: false`.
//
// A CR's spend is read against its sessions' dollar caps, and a wave's against
// its budget, in dollars. Over is judged on every dollar, of whatever kind: a
// CR's every capped session's dollars against the sum of their caps, a wave's
// every dollar against its budget. Only that judgement adds the kinds up; no
// read gives the total.
//
// The wires are described in tests/helpers/activity-board.ts and
// tests/helpers/wave-budgets.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { sessionCost, sumSessionSpend } from "../../public/app-logic.mjs";
import type { SessionSpendLike } from "../../public/app-logic.mjs";
import { listSessions, readSession } from "../helpers/agent-sessions.ts";
import { get, post, ORCH } from "../helpers/cr-declaration-board.ts";
import {
  M,
  activity,
  activityBoard,
  billed,
  flat,
  harnessCost,
  notional,
  planned,
  spentSession,
  stopActivityBoards,
  unsaid,
  unsaidFlat,
  workedPlan,
} from "../helpers/activity-board.ts";
import type { Board, CostWire, SessionSpec } from "../helpers/activity-board.ts";
import type { QueueRead, SpendWire } from "../helpers/wave-budgets.ts";

afterEach(stopActivityBoards);

/** A session's cost as the page reads it; `notional` is absent when nobody said how the session is billed. */
interface PageCost {
  usd: number;
  source: "board" | "harness";
  notional?: boolean;
  over: boolean;
}

/** The card's rule (`sessionCost`), read without assuming every cost says how it is billed. */
function cardCost(session: SessionSpendLike): PageCost | null {
  return sessionCost(session) as PageCost | null;
}

/** The cycle's rule (`sumSessionSpend`), read without assuming every cost says how it is billed. */
function pageSum(sessions: SessionSpendLike[]): { tokens: number | null; costs: CostWire[]; unpriced: number } {
  return sumSessionSpend(sessions) as { tokens: number | null; costs: CostWire[]; unpriced: number };
}

/** The sessions of a cycle, as the page reads them for the cycle's spend. */
async function cycleSessions(b: Board, cycleId: number): Promise<SessionSpendLike[]> {
  return (await listSessions(b.h, b.key, `cycleId=${cycleId}`)) as unknown as SessionSpendLike[];
}

async function queueOf(b: Board): Promise<QueueRead> {
  const read = await get(b.h, `/api/v2/projects/${b.key}/queue`);
  expect(read.status).toBe(200);
  return read.body as unknown as QueueRead;
}

function crSpend(q: QueueRead, cr: string): SpendWire {
  const entry = q.entries.find((e) => e.cr === cr);
  expect(entry?.spend, `${cr} carries its spend: ${JSON.stringify(entry)}`).toBeDefined();
  return entry!.spend!;
}

function waveSpend(q: QueueRead, release: string, wave: string): SpendWire {
  const found = q.waves.find((w) => w.release === release && w.wave === wave);
  expect(found?.spend, `wave ${release}/${wave} carries its spend: ${JSON.stringify(q.waves)}`).toBeDefined();
  return found!.spend!;
}

/** A session its harness alone prices: zeta/z1 has no price, and its harness reported `usd`. */
function harnessOnly(role: string, usd: number, more: Partial<SessionSpec> = {}): SessionSpec {
  return { role, provider: "zeta", model: "z1", input: M, costUsd: usd, ...more };
}

describe("the same work costs the same on every read", () => {
  /**
   * CR-R in wave 1 of release 9.1.0, one red-green cycle and five sessions:
   * the board's billed $1, its notional $2, the harness's own $0.75 for a
   * model with no price, the board's $1 for a session that never said how it
   * is billed, where the harness also reported $9, and one with neither.
   */
  async function oneRuleBoard(): Promise<{ b: Board; cycleId: number; ids: string[] }> {
    const b = await activityBoard("activity-one-rule", ["9.1.0"]);
    await planned(b, "CR-R", { release: "9.1.0", wave: "1", points: 2 });
    const plan = await workedPlan(b, "CR-R", [
      {
        kind: "red-green",
        sessions: [
          flat("GREEN", 1, { billing: "pay-per-token", cap: { costUsd: 2 } }),
          flat("GREEN", 2, { billing: "plan", cap: { costUsd: 3 } }),
          harnessOnly("RED", 0.75, { cap: { costUsd: 1 } }),
          unsaidFlat("VERIFY", 1, { costUsd: 9 }),
          { role: "FIX" },
        ],
      },
    ]);
    const sessions = await listSessions(b.h, b.key, `cycleId=${plan.cycleIds[0]}`);
    return { b, cycleId: plan.cycleIds[0]!, ids: sessions.map((s) => s.id) };
  }

  const EXPECTED = [billed(1), notional(2), unsaid(1), harnessCost(0.75)];

  test("the card's and the cycle's rule read $1 billed, $2 notional, $1 whose billing nobody said and the harness's $0.75 apart, one session unpriced", async () => {
    const { b, cycleId, ids } = await oneRuleBoard();
    expect(ids.length).toBe(5);
    const cycle = pageSum(await cycleSessions(b, cycleId));
    expect(cycle.costs).toEqual(EXPECTED);
    expect(cycle.costs[2], "billing never said is neither billed nor notional").not.toHaveProperty("notional");
    expect(cycle.unpriced).toBe(1);
    expect(cycle.tokens).toBe(5 * M);
    const cards = await Promise.all(ids.map(async (id) => cardCost((await readSession(b.h, b.key, id)) as unknown as SessionSpendLike)));
    expect(cards.filter((cost) => cost === null).length).toBe(1);
    expect(cards.filter((cost) => cost?.source === "harness").map((cost) => cost?.usd)).toEqual([0.75]);
    const said = cards.filter((cost) => cost?.source === "board" && cost.notional !== undefined);
    expect(said.map((cost) => cost?.notional).sort()).toEqual([false, true]);
    const unsaidCards = cards.filter((cost) => cost?.source === "board" && !("notional" in cost));
    expect(unsaidCards).toEqual([{ usd: expect.closeTo(1, 9), source: "board", over: false }]);
  });

  test("the CR's spend on the queue read is the cycle's: the same kinds, the same sums, the same unpriced count", async () => {
    const { b, cycleId } = await oneRuleBoard();
    const cycle = pageSum(await cycleSessions(b, cycleId));
    const spend = crSpend(await queueOf(b), "CR-R");
    expect(spend.costs).toEqual(EXPECTED);
    expect(spend.costs?.[2]).not.toHaveProperty("notional");
    expect(spend.costs).toEqual(cycle.costs);
    expect(spend.unpriced).toBe(1);
    expect(spend.sessions).toBe(5);
  });

  test("the wave's spend on the queue read is its CR's, by the same rule", async () => {
    const { b } = await oneRuleBoard();
    const spend = waveSpend(await queueOf(b), "9.1.0", "1");
    expect(spend.costs).toEqual(EXPECTED);
    expect(spend.costs?.[2]).not.toHaveProperty("notional");
    expect(spend.unpriced).toBe(1);
    expect(spend.sessions).toBe(5);
  });

  test("the indices' spend for the CR, its wave and its release is the cycle's, by the same rule", async () => {
    const { b, cycleId } = await oneRuleBoard();
    const cycle = pageSum(await cycleSessions(b, cycleId));
    for (const query of ["cr=CR-R", "release=9.1.0&wave=1", "release=9.1.0"]) {
      const read = await activity(b, query);
      expect({ query, costs: read.spend.costs, unpriced: read.spend.unpriced, tokens: read.spend.tokens }).toEqual({
        query,
        costs: EXPECTED,
        unpriced: 1,
        tokens: 5 * M,
      });
      expect(read.spend.costs).toEqual(cycle.costs);
      expect(read.spend.costs[2], query).not.toHaveProperty("notional");
      expect(read.spend.parts.build?.costs, query).toEqual(EXPECTED);
    }
  });
});

describe("the page's rule: a cost whose billing nobody said is unknown", () => {
  test("sessionCost gives the board's price of a session that never said how it is billed with no notional key", () => {
    expect(cardCost({ derivedCost: { usd: 1.5 }, cap: { costUsd: 1 } })).toEqual({ usd: 1.5, source: "board", over: true });
    expect(cardCost({ derivedCost: { usd: 1.5 } })).not.toHaveProperty("notional");
    expect(cardCost({ derivedCost: { usd: 1.5, notional: false } })).toEqual({ usd: 1.5, source: "board", notional: false, over: false });
    expect(cardCost({ derivedCost: { usd: 1.5, notional: true } })).toEqual({ usd: 1.5, source: "board", notional: true, over: false });
    expect(cardCost({ spend: { costUsd: 0.25 } })).toEqual({ usd: 0.25, source: "harness", notional: false, over: false });
  });

  test("sumSessionSpend sums the unsaid apart from billed and notional, never adding it to either", () => {
    const sum = pageSum([
      { derivedCost: { usd: 1, notional: false } },
      { derivedCost: { usd: 2 } },
      { derivedCost: { usd: 4, notional: true } },
      { derivedCost: { usd: 0.5 } },
      { spend: { costUsd: 8 } },
      {},
    ]);
    expect(sum.costs).toEqual([billed(1), notional(4), unsaid(2.5), harnessCost(8)]);
    expect(sum.costs[2]).not.toHaveProperty("notional");
    expect(sum.unpriced).toBe(1);
  });

  test("sumSessionSpend over sessions none of which said how it is billed holds one unsaid sum alone", () => {
    const sum = pageSum([{ derivedCost: { usd: 1 } }, { derivedCost: { usd: 2 } }]);
    expect(sum.costs).toEqual([unsaid(3)]);
    expect(sum.costs[0]).not.toHaveProperty("notional");
  });
});

describe("over a cap or a budget, by the one rule", () => {
  test("a CR whose capped session only its harness priced, at $3 against a $2 cap, reads over; at $1 it does not", async () => {
    const b = await activityBoard("activity-over-harness", ["9.1.0"]);
    await planned(b, "CR-H", { release: "9.1.0", wave: "1" });
    await planned(b, "CR-H2", { release: "9.1.0", wave: "1" });
    await spentSession(b, { cr: "CR-H" }, harnessOnly("GREEN", 3, { cap: { costUsd: 2 } }));
    await spentSession(b, { cr: "CR-H2" }, harnessOnly("GREEN", 1, { cap: { costUsd: 2 } }));

    const q = await queueOf(b);
    const over = crSpend(q, "CR-H");
    expect(over.costs).toEqual([harnessCost(3)]);
    expect(over.capped).toEqual([harnessCost(3)]);
    expect(over.capUsd).toBeCloseTo(2, 9);
    expect(over.unpriced).toBe(0);
    expect(over.over).toBe(true);
    const under = crSpend(q, "CR-H2");
    expect(under.capped).toEqual([harnessCost(1)]);
    expect(under.unpriced).toBe(0);
    expect(under.over).toBe(false);
  });

  test("a CR whose capped session is notional, $3 at list price against a $2 cap, reads over, its cost marked notional", async () => {
    const b = await activityBoard("activity-over-notional", ["9.1.0"]);
    await planned(b, "CR-N", { release: "9.1.0", wave: "1" });
    await spentSession(b, { cr: "CR-N" }, flat("GREEN", 3, { billing: "plan", cap: { costUsd: 2 } }));

    const spend = crSpend(await queueOf(b), "CR-N");
    expect(spend.costs).toEqual([notional(3)]);
    expect(spend.capped).toEqual([notional(3)]);
    expect(spend.over).toBe(true);
  });

  test("a wave whose only spend its harness priced, $3 against a $2 budget, reads over", async () => {
    const b = await activityBoard("activity-over-budget", ["9.1.0"]);
    await planned(b, "CR-W", { release: "9.1.0", wave: "2" });
    await spentSession(b, { cr: "CR-W" }, harnessOnly("GREEN", 3));
    const budget = await post(b.h, `/api/v2/projects/${b.key}/queue/sequence`, {
      agentId: ORCH,
      release: "9.1.0",
      wave: "2",
      budget: 2,
    });
    expect(budget.status, JSON.stringify(budget.body)).toBe(200);

    const spend = waveSpend(await queueOf(b), "9.1.0", "2");
    expect(spend.costs).toEqual([harnessCost(3)]);
    expect(spend.unpriced).toBe(0);
    expect(spend.over).toBe(true);
  });
});

describe("over, with more than one kind of cost, is judged on every dollar", () => {
  /** A capped and an uncapped mix of every kind on one CR. */
  async function mixedCr(b: Board, cr: string, sessions: SessionSpec[]): Promise<void> {
    await planned(b, cr, { release: "9.1.0", wave: "1" });
    for (const session of sessions) await spentSession(b, { cr }, session);
  }

  test("a CR whose capped sessions, of every kind, cost $4 against $3.50 of caps reads over, though no one kind exceeds them", async () => {
    const b = await activityBoard("activity-over-mixed", ["9.1.0"]);
    await mixedCr(b, "CR-M2", [
      flat("GREEN", 1, { cap: { costUsd: 1 } }),
      flat("GREEN", 1, { billing: "plan", cap: { costUsd: 1 } }),
      harnessOnly("RED", 1.5, { cap: { costUsd: 1 } }),
      unsaidFlat("VERIFY", 0.5, { cap: { costUsd: 0.5 } }),
      flat("FIX", 10),
    ]);
    const spend = crSpend(await queueOf(b), "CR-M2");
    expect(spend.costs).toEqual([billed(11), notional(1), unsaid(0.5), harnessCost(1.5)]);
    expect(spend.capped).toEqual([billed(1), notional(1), unsaid(0.5), harnessCost(1.5)]);
    expect(spend.capUsd).toBeCloseTo(3.5, 9);
    expect(spend.uncapped).toBe(1);
    expect(spend.unpriced).toBe(0);
    expect(spend.over).toBe(true);
    expect(spend, "no read gives the kinds' total").not.toHaveProperty("usd");
    expect(spend).not.toHaveProperty("cappedUsd");
  });

  test("a CR whose capped sessions cost $3 against $4 of caps is not over, though its harness's figure exceeds that session's cap and its uncapped work is $5", async () => {
    const b = await activityBoard("activity-under-mixed", ["9.1.0"]);
    await mixedCr(b, "CR-M1", [
      flat("GREEN", 1, { cap: { costUsd: 2 } }),
      harnessOnly("RED", 1.5, { cap: { costUsd: 1 } }),
      unsaidFlat("VERIFY", 0.5, { cap: { costUsd: 1 } }),
      flat("FIX", 5),
    ]);
    const spend = crSpend(await queueOf(b), "CR-M1");
    expect(spend.costs).toEqual([billed(6), unsaid(0.5), harnessCost(1.5)]);
    expect(spend.capped).toEqual([billed(1), unsaid(0.5), harnessCost(1.5)]);
    expect(spend.capUsd).toBeCloseTo(4, 9);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(false);
  });

  test("a wave whose $3.50 of billed, notional and harness dollars exceeds its $3 budget reads over; the same spend under a $4 budget does not", async () => {
    const b = await activityBoard("activity-over-budget-mixed", ["9.1.0"]);
    const mix = (): SessionSpec[] => [flat("GREEN", 1), flat("VERIFY", 1, { billing: "plan" }), harnessOnly("RED", 1.5)];
    for (const [cr, wave, budget] of [
      ["CR-W3", "3", 3],
      ["CR-W4", "4", 4],
    ] as const) {
      await planned(b, cr, { release: "9.1.0", wave });
      for (const session of mix()) await spentSession(b, { cr }, session);
      const declared = await post(b.h, `/api/v2/projects/${b.key}/queue/sequence`, { agentId: ORCH, release: "9.1.0", wave, budget });
      expect(declared.status, JSON.stringify(declared.body)).toBe(200);
    }
    const q = await queueOf(b);
    const over = waveSpend(q, "9.1.0", "3");
    expect(over.costs).toEqual([billed(1), notional(1), harnessCost(1.5)]);
    expect(over.over).toBe(true);
    expect(over, "no read gives the kinds' total").not.toHaveProperty("usd");
    const under = waveSpend(q, "9.1.0", "4");
    expect(under.costs).toEqual([billed(1), notional(1), harnessCost(1.5)]);
    expect(under.over).toBe(false);
  });
});
