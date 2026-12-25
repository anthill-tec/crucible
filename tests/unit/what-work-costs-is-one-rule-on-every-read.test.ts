// What work costs is one rule on every read: the board's own price; without
// one, the figure the harness reported, said to be the harness's; notional and
// billed never added together; what has neither is counted as unknown. So the
// same work costs the same on the agent's card (`sessionCost`), its cycle
// (`sumSessionSpend` over the cycle's sessions), its CR and its wave on the
// queue read, and the indices.
//
// A CR's spend is read against its sessions' dollar caps, and a wave's against
// its budget, in dollars. These tests pin `over` only where the sum holds one
// kind of cost: a session the harness alone priced is over its cap when its
// figure is, as a notional one is.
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
  workedPlan,
} from "../helpers/activity-board.ts";
import type { Board, SessionSpec } from "../helpers/activity-board.ts";
import type { QueueRead, SpendWire } from "../helpers/wave-budgets.ts";

afterEach(stopActivityBoards);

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
   * model with no price, the board's $1 where the harness also reported $9,
   * and one with neither.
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
          flat("VERIFY", 1, { costUsd: 9 }),
          { role: "FIX" },
        ],
      },
    ]);
    const sessions = await listSessions(b.h, b.key, `cycleId=${plan.cycleIds[0]}`);
    return { b, cycleId: plan.cycleIds[0]!, ids: sessions.map((s) => s.id) };
  }

  const EXPECTED = [billed(2), notional(2), harnessCost(0.75)];

  test("the card's and the cycle's rule read $2 billed, $2 notional and the harness's $0.75 apart, one session unpriced", async () => {
    const { b, cycleId, ids } = await oneRuleBoard();
    expect(ids.length).toBe(5);
    const cycle = sumSessionSpend(await cycleSessions(b, cycleId));
    expect(cycle.costs).toEqual(EXPECTED);
    expect(cycle.unpriced).toBe(1);
    expect(cycle.tokens).toBe(5 * M);
    const cards = await Promise.all(ids.map(async (id) => sessionCost((await readSession(b.h, b.key, id)) as unknown as SessionSpendLike)));
    expect(cards.filter((cost) => cost === null).length).toBe(1);
    expect(cards.filter((cost) => cost?.source === "harness").map((cost) => cost?.usd)).toEqual([0.75]);
  });

  test("the CR's spend on the queue read is the cycle's: the same kinds, the same sums, the same unpriced count", async () => {
    const { b, cycleId } = await oneRuleBoard();
    const cycle = sumSessionSpend(await cycleSessions(b, cycleId));
    const spend = crSpend(await queueOf(b), "CR-R");
    expect(spend.costs).toEqual(EXPECTED);
    expect(spend.costs).toEqual(cycle.costs);
    expect(spend.unpriced).toBe(1);
    expect(spend.sessions).toBe(5);
  });

  test("the wave's spend on the queue read is its CR's, by the same rule", async () => {
    const { b } = await oneRuleBoard();
    const spend = waveSpend(await queueOf(b), "9.1.0", "1");
    expect(spend.costs).toEqual(EXPECTED);
    expect(spend.unpriced).toBe(1);
    expect(spend.sessions).toBe(5);
  });

  test("the indices' spend for the CR, its wave and its release is the cycle's, by the same rule", async () => {
    const { b, cycleId } = await oneRuleBoard();
    const cycle = sumSessionSpend(await cycleSessions(b, cycleId));
    for (const query of ["cr=CR-R", "release=9.1.0&wave=1", "release=9.1.0"]) {
      const read = await activity(b, query);
      expect({ query, costs: read.spend.costs, unpriced: read.spend.unpriced, tokens: read.spend.tokens }).toEqual({
        query,
        costs: cycle.costs,
        unpriced: 1,
        tokens: 5 * M,
      });
    }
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
