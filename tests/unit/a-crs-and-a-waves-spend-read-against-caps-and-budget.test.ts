// A CR's spend is the sum of its sessions' derived costs, read against the sum
// of their dollar caps (the cap the dispatcher reports with each session); a
// wave's is the sum over the CRs it holds now, read against its budget. Each
// says how many sessions it could not price and how many it found without a
// dollar cap.
//
//   - A sum with an unpriced session in it is never shown as the whole:
//     `costs` is the priced part, and `unpriced` says how many are missing
//     from it.
//   - No session at all, or none priced, is unknown (no cost in `costs`),
//     never 0; no dollar cap at all is no `capUsd`, never 0.
//   - Over a cap or a budget reads `over: true`; at it, not. Nothing is ever
//     refused, stopped or hidden because it is over.
//   - A CR is over when the sessions that have a dollar cap cost more than
//     their caps. A session without one counts in the CR's spend (`costs`),
//     never in whether it is over; the read gives the capped sessions' cost
//     (`capped`) beside the whole.
//
// Every session here is acme/flat with no billing said, so each sum holds the
// board's price alone, neither billed nor notional: no `notional` key
// (`boardUsd`, `cappedBoardUsd`).
//   - A CR moved to another wave takes its spend with it; a wave's spend
//     belongs to that wave of that release.
//
// The wire these tests pin is described in tests/helpers/wave-budgets.ts.
// Sessions are priced on acme/flat, a dollar per million tokens, from the
// board's own `crucible.toml` in a fresh OS tmpdir. Every board runs in
// process on a ":memory:" store.
import { afterEach, describe, expect, test } from "bun:test";
import { activeCycle, endSession, listSessions, reportSpend, startedSession } from "../helpers/agent-sessions.ts";
import { postJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture } from "../helpers/server-limits-fixture.ts";
import {
  boardUsd,
  budgetBoard,
  cappedBoardUsd,
  entryOf,
  plan,
  pricedSession,
  propose,
  readEntries,
  readQueue,
  sequenced,
  spendOf,
  unpricedSession,
  waveOf,
} from "../helpers/wave-budgets.ts";
import type { Board } from "../helpers/wave-budgets.ts";

afterEach(() => {
  restoreServerLimitsFixture();
});

/** A board with release 1.1.0 proposed and `crs` planned into its wave 13. */
async function board(crs: string[]): Promise<Board> {
  const b = await budgetBoard("spend-subject");
  await propose(b, "1.1.0");
  for (const cr of crs) await plan(b, cr, "1.1.0", "13");
  return b;
}

describe("a CR's spend reads against the sum of its sessions' caps", () => {
  test("two priced sessions, one bound to the CR's cycle: $2.00 spent against $5.00 of caps, not over", async () => {
    const b = await board(["S-A", "S-B"]);
    const { cycleId } = activeCycle(b.h, b.key, "S-A");
    await pricedSession(b, "S-A", 1.5, { cap: { costUsd: 2 } });
    await pricedSession(b, "S-A", 0.5, { cr: undefined, cycleId, role: "RED", cap: { costUsd: 3 } });

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(2.0, 9);
    expect(spend.capUsd).toBeCloseTo(5.0, 9);
    expect(spend.sessions).toBe(2);
    expect(spend.unpriced).toBe(0);
    expect(spend.uncapped).toBe(0);
    expect(spend.over).toBe(false);
  });

  test("a CR's spend counts its own sessions only: another CR's and a session naming no CR are not in it", async () => {
    const b = await board(["S-A", "S-B"]);
    await pricedSession(b, "S-A", 1, { cap: { costUsd: 4 } });
    await pricedSession(b, "S-B", 7, { cap: { costUsd: 9 } });
    await pricedSession(b, "S-ELSEWHERE", 11, { cap: { costUsd: 20 } });

    const q = await readEntries(b);
    expect(boardUsd(spendOf(q, "S-A"))).toBeCloseTo(1, 9);
    expect(spendOf(q, "S-A").capUsd).toBeCloseTo(4, 9);
    expect(spendOf(q, "S-A").sessions).toBe(1);
    expect(boardUsd(spendOf(q, "S-B"))).toBeCloseTo(7, 9);
    expect(spendOf(q, "S-B").sessions).toBe(1);
  });

  test("unpriced sessions are counted and left out of the sum: $1.00 over one priced session, two unpriced", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 1, { cap: { costUsd: 2 } });
    await unpricedSession(b, "S-A", { cap: { costUsd: 2 } });
    await startedSession(b.h, { projectKey: b.key, agentId: "no-tokens", role: "VERIFY", cr: "S-A", cap: { costUsd: 2 } });

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(1, 9);
    expect(spend.sessions).toBe(3);
    expect(spend.unpriced).toBe(2);
    expect(spend.capUsd).toBeCloseTo(6, 9);
    expect(spend.uncapped).toBe(0);
  });

  test("a CR with no session, and a CR whose sessions are all unpriced, have an unknown spend, never $0", async () => {
    const b = await board(["S-NONE", "S-UNPRICED", "S-PRICED"]);
    await unpricedSession(b, "S-UNPRICED", { cap: { costUsd: 1 } });
    await pricedSession(b, "S-PRICED", 1, { cap: { costUsd: 1 } });

    const q = await readEntries(b);
    // The read carries spend on its entries: the priced CR proves it.
    expect(boardUsd(spendOf(q, "S-PRICED"))).toBeCloseTo(1, 9);

    const none = entryOf(q, "S-NONE").spend;
    expect(none?.costs).toEqual([]);
    expect(none?.over).not.toBe(true);

    const unpriced = spendOf(q, "S-UNPRICED");
    expect(unpriced.costs).toEqual([]);
    expect(unpriced.sessions).toBe(1);
    expect(unpriced.unpriced).toBe(1);
    expect(unpriced.over).not.toBe(true);
  });

  test("a session with no dollar cap, or a token cap alone, is counted uncapped; with none capped in dollars there is no capUsd", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 1, { cap: { tokens: 500_000 } });
    await pricedSession(b, "S-A", 1);

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(2, 9);
    expect(spend.sessions).toBe(2);
    expect(spend.uncapped).toBe(2);
    expect(spend).not.toHaveProperty("capUsd");
    expect(spend.over).not.toBe(true);
  });

  test("a CR spent past its caps reads over; one spent exactly to them does not", async () => {
    const b = await board(["S-OVER", "S-AT"]);
    await pricedSession(b, "S-OVER", 3, { cap: { costUsd: 2 } });
    await pricedSession(b, "S-AT", 2, { cap: { costUsd: 2 } });

    const q = await readEntries(b);
    expect(spendOf(q, "S-OVER").over).toBe(true);
    expect(spendOf(q, "S-AT").over).toBe(false);
  });

  test("a CR whose priced part alone is past its caps reads over, though one session is unpriced", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 3, { cap: { costUsd: 2 } });
    await unpricedSession(b, "S-A", { cap: { costUsd: 0.5 } });

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(3, 9);
    expect(spend.capUsd).toBeCloseTo(2.5, 9);
    expect(spend.unpriced).toBe(1);
    expect(spend.over).toBe(true);
  });
});

describe("a CR is over only when its capped sessions cost more than their caps", () => {
  test("$0.50 of a $1.00 cap beside an uncapped $5.00 session reads $5.50 spent and $0.50 of it capped, not over", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 0.5, { cap: { costUsd: 1 } });
    await pricedSession(b, "S-A", 5);

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(5.5, 9);
    expect(cappedBoardUsd(spend)).toBeCloseTo(0.5, 9);
    expect(spend.capUsd).toBeCloseTo(1, 9);
    expect(spend.sessions).toBe(2);
    expect(spend.unpriced).toBe(0);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(false);
  });

  test("$1.50 of a $1.00 cap beside an uncapped $0.20 session reads over, its capped cost $1.50 of the $1.70 spent", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 1.5, { cap: { costUsd: 1 } });
    await pricedSession(b, "S-A", 0.2);

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(1.7, 9);
    expect(cappedBoardUsd(spend)).toBeCloseTo(1.5, 9);
    expect(spend.capUsd).toBeCloseTo(1, 9);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(true);
  });

  test("capped sessions spent exactly to their caps are not tipped over by an uncapped one: $1.00 of $1.00 and an uncapped $0.01", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 1, { cap: { costUsd: 1 } });
    await pricedSession(b, "S-A", 0.01, { cap: { tokens: 500_000 } });

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(1.01, 9);
    expect(cappedBoardUsd(spend)).toBeCloseTo(1, 9);
    expect(spend.capUsd).toBeCloseTo(1, 9);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(false);
  });

  test("a capped session that can't be priced adds its cap and no cost: $0.50 capped of $2.00 of caps, an uncapped $3.00 beside, not over", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 0.5, { cap: { costUsd: 1 } });
    await unpricedSession(b, "S-A", { cap: { costUsd: 1 } });
    await pricedSession(b, "S-A", 3);

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(3.5, 9);
    expect(cappedBoardUsd(spend)).toBeCloseTo(0.5, 9);
    expect(spend.capUsd).toBeCloseTo(2, 9);
    expect(spend.sessions).toBe(3);
    expect(spend.unpriced).toBe(1);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(false);
  });

  test("a CR whose only capped session can't be priced has no capped cost and is not over, whatever its uncapped sessions spent", async () => {
    const b = await board(["S-A"]);
    await unpricedSession(b, "S-A", { cap: { costUsd: 1 } });
    await pricedSession(b, "S-A", 5);

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(5, 9);
    expect(spend.capUsd).toBeCloseTo(1, 9);
    expect(spend.capped).toEqual([]);
    expect(spend.unpriced).toBe(1);
    expect(spend.uncapped).toBe(1);
    expect(spend.over).toBe(false);
  });

  test("with every session capped, the capped cost is the whole spend: $2.00 of $5.00 of caps", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 1.5, { cap: { costUsd: 2 } });
    await pricedSession(b, "S-A", 0.5, { cap: { costUsd: 3 } });

    const spend = spendOf(await readEntries(b), "S-A");
    expect(boardUsd(spend)).toBeCloseTo(2, 9);
    expect(cappedBoardUsd(spend)).toBeCloseTo(2, 9);
    expect(spend.capUsd).toBeCloseTo(5, 9);
    expect(spend.over).toBe(false);
  });
});

describe("a wave's spend is its CRs', against its budget", () => {
  test("wave 13's spend sums the CRs it holds: $2.00 over three sessions, one unpriced and one uncapped, against $10.00, not over", async () => {
    const b = await board(["S-A", "S-B"]);
    await propose(b, "1.2.0");
    await plan(b, "S-NEXT-WAVE", "1.1.0", "14");
    await pricedSession(b, "S-A", 1.5, { cap: { costUsd: 2 } });
    await pricedSession(b, "S-B", 0.5);
    await unpricedSession(b, "S-B", { cap: { costUsd: 1 } });
    await pricedSession(b, "S-NEXT-WAVE", 9, { cap: { costUsd: 9 } });
    await pricedSession(b, "S-NOT-QUEUED", 7, { cap: { costUsd: 7 } });
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 10 });

    const q = await readQueue(b);
    const spend = waveOf(q, "1.1.0", "13").spend;
    expect(spend, JSON.stringify(waveOf(q, "1.1.0", "13"))).toBeDefined();
    expect(boardUsd(spend)).toBeCloseTo(2, 9);
    expect(spend!.sessions).toBe(3);
    expect(spend!.unpriced).toBe(1);
    expect(spend!.uncapped).toBe(1);
    expect(spend!.over).toBe(false);
    expect(boardUsd(waveOf(q, "1.1.0", "14").spend)).toBeCloseTo(9, 9);
  });

  test("a wave spent past its budget reads over, and changing the budget above the spend reads it back under", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 2, { cap: { costUsd: 5 } });
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 1 });
    expect(waveOf(await readQueue(b), "1.1.0", "13").spend?.over).toBe(true);

    await sequenced(b, { release: "1.1.0", wave: "13", budget: 5 });
    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(boardUsd(wave.spend)).toBeCloseTo(2, 9);
    expect(wave.spend?.over).toBe(false);
  });

  test("a wave with spend and no budget is never over", async () => {
    const b = await board(["S-A"]);
    await pricedSession(b, "S-A", 2, { cap: { costUsd: 1 } });
    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(boardUsd(wave.spend)).toBeCloseTo(2, 9);
    expect(wave.spend?.over).not.toBe(true);
  });

  test("a CR moved to another wave takes its spend with it", async () => {
    const b = await board(["S-MOVER", "S-STAYER"]);
    await pricedSession(b, "S-MOVER", 2, { cap: { costUsd: 3 } });
    await pricedSession(b, "S-STAYER", 1, { cap: { costUsd: 3 } });
    expect(boardUsd(waveOf(await readQueue(b), "1.1.0", "13").spend)).toBeCloseTo(3, 9);

    await plan(b, "S-MOVER", "1.1.0", "14");
    const q = await readQueue(b);
    expect(boardUsd(waveOf(q, "1.1.0", "13").spend)).toBeCloseTo(1, 9);
    expect(waveOf(q, "1.1.0", "13").spend?.sessions).toBe(1);
    expect(boardUsd(waveOf(q, "1.1.0", "14").spend)).toBeCloseTo(2, 9);
    expect(boardUsd(spendOf(q, "S-MOVER"))).toBeCloseTo(2, 9);
  });

  test("a wave's spend belongs to its release: wave 13 of 1.1.0 and wave 13 of 1.2.0 are summed apart", async () => {
    const b = await board(["S-A"]);
    await propose(b, "1.2.0");
    await plan(b, "S-LATER", "1.2.0", "13");
    await pricedSession(b, "S-A", 2, { cap: { costUsd: 2 } });
    await pricedSession(b, "S-LATER", 5, { cap: { costUsd: 5 } });

    const q = await readQueue(b);
    expect(boardUsd(waveOf(q, "1.1.0", "13").spend)).toBeCloseTo(2, 9);
    expect(boardUsd(waveOf(q, "1.2.0", "13").spend)).toBeCloseTo(5, 9);
  });
});

describe("nothing is refused, stopped or hidden because it is over", () => {
  test("past its caps and its wave's budget, a CR's sessions still report and start, the wave still takes a budget and a CR, and every read still shows them", async () => {
    const b = await board(["S-A"]);
    const first = await pricedSession(b, "S-A", 3, { cap: { costUsd: 1 } });
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 1 });

    const spent = await reportSpend(b.h, {
      projectKey: b.key,
      session: first,
      spend: { tokens: { input: 5_000_000, output: 0 } },
    });
    expect(spent.status, JSON.stringify(spent.body)).toBe(200);
    const second = await pricedSession(b, "S-A", 1, { cap: { costUsd: 1 } });
    const ended = await endSession(b.h, { projectKey: b.key, session: second, endState: "done" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 0.5 });
    const planned = await postJson(b.h, `/api/v2/projects/${b.key}/queue/plan`, {
      agentId: "orchestrator-1",
      cr: "S-LATE",
      release: "1.1.0",
      wave: "13",
      title: "S-LATE title",
    });
    expect(planned.status, JSON.stringify(planned.body)).toBeLessThan(300);

    const sessions = await listSessions(b.h, b.key, "cr=S-A");
    expect(sessions.map((s) => s.id).sort()).toEqual([first, second].sort());

    const q = await readQueue(b);
    expect(q.entries.map((e) => e.cr).sort()).toEqual(["S-A", "S-LATE"]);
    const spend = spendOf(q, "S-A");
    expect(boardUsd(spend)).toBeCloseTo(6, 9);
    expect(spend.capUsd).toBeCloseTo(2, 9);
    expect(spend.over).toBe(true);
    const wave = waveOf(q, "1.1.0", "13");
    expect(wave.budget?.usd).toBe(0.5);
    expect(boardUsd(wave.spend)).toBeCloseTo(6, 9);
    expect(wave.spend?.over).toBe(true);
  });
});
