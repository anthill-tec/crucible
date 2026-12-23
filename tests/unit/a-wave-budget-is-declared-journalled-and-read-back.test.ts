// A wave's budget, in US dollars, is declared through `wave-sequence`, with or
// without the wave's CRs: `wave-sequence --release <r> --wave <w> --budget
// <dollars>`. It is journalled with its author and time, can be changed or
// withdrawn, and is read back on the queue read's `waves[]`. It is shown and
// never enforced.
//
//   - A budget alone leaves the wave's order as it is, and an order alone
//     leaves its budget.
//   - A budget belongs to that wave of that release.
//   - The burndown and the points don't move: a budget is no CR declaration.
//
// The wire these tests pin is described in tests/helpers/wave-budgets.ts.
// Every board runs in process on a ":memory:" store; its configuration is read
// beside `$CRUCIBLE_DB`, which the limits fixture points at a fresh OS tmpdir.
import { afterEach, describe, expect, test } from "bun:test";
import { getJson } from "../helpers/run-stream-harness.ts";
import { restoreServerLimitsFixture } from "../helpers/server-limits-fixture.ts";
import {
  ORCH,
  ORCH_2,
  budgetBoard,
  entryOf,
  plan,
  propose,
  readEntries,
  readQueue,
  sequence,
  sequenced,
  waveOf,
} from "../helpers/wave-budgets.ts";
import type { Board, QueueRead } from "../helpers/wave-budgets.ts";

afterEach(() => {
  restoreServerLimitsFixture();
});

/** A board with release 1.1.0 proposed and CRs W-A, W-B, W-C planned into its wave 13. */
async function waveBoard(): Promise<Board> {
  const b = await budgetBoard();
  await propose(b, "1.1.0");
  for (const cr of ["W-A", "W-B", "W-C"]) await plan(b, cr, "1.1.0", "13");
  return b;
}

function seqByCr(q: Pick<QueueRead, "entries">): Record<string, number> {
  return Object.fromEntries(q.entries.map((e) => [e.cr, e.seq]));
}

describe("a wave's budget is declared through wave-sequence", () => {
  test("declared alone, with no crs, it is read back as $40.00 with its author and time, and journalled once", async () => {
    const b = await waveBoard();
    const before = Date.now();
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });
    const after = Date.now();

    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(wave.budget?.usd).toBe(40);
    expect(wave.budget?.author).toBe(ORCH);
    expect(wave.budget!.at).toBeGreaterThanOrEqual(before);
    expect(wave.budget!.at).toBeLessThanOrEqual(after);
    expect(wave.budgetJournal).toEqual([{ usd: 40, author: ORCH, at: wave.budget!.at }]);
  });

  test("declared with the wave's crs, the order and the budget both land", async () => {
    const b = await waveBoard();
    await sequenced(b, { release: "1.1.0", wave: "13", crs: ["W-C", "W-A", "W-B"], budget: 25.5 });

    const q = await readQueue(b);
    const order = q.entries.filter((e) => e.wave === "13").sort((x, y) => x.seq - y.seq).map((e) => e.cr);
    expect(order).toEqual(["W-C", "W-A", "W-B"]);
    const wave = waveOf(q, "1.1.0", "13");
    expect(wave.budget?.usd).toBe(25.5);
    expect(wave.budgetJournal.map((row) => row.usd)).toEqual([25.5]);
  });

  test("a budget alone leaves the wave's order as it was, and an order alone leaves its budget and journal", async () => {
    const b = await waveBoard();
    await sequenced(b, { release: "1.1.0", wave: "13", crs: ["W-C", "W-A", "W-B"] });
    const ordered = seqByCr(await readEntries(b));

    await sequenced(b, { release: "1.1.0", wave: "13", budget: 10 });
    const budgeted = await readQueue(b);
    expect(seqByCr(budgeted)).toEqual(ordered);
    expect(waveOf(budgeted, "1.1.0", "13").budget?.usd).toBe(10);

    await sequenced(b, { release: "1.1.0", wave: "13", crs: ["W-A", "W-B", "W-C"] });
    const reordered = await readQueue(b);
    expect(entryOf(reordered, "W-A").seq).toBeLessThan(entryOf(reordered, "W-B").seq);
    expect(entryOf(reordered, "W-B").seq).toBeLessThan(entryOf(reordered, "W-C").seq);
    const wave = waveOf(reordered, "1.1.0", "13");
    expect(wave.budget?.usd).toBe(10);
    expect(wave.budget?.author).toBe(ORCH);
    expect(wave.budgetJournal.length).toBe(1);
  });

  test("changed by a second orchestrator, the new figure and its author are read, and the journal keeps both in order", async () => {
    const b = await waveBoard();
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 55 }, ORCH_2);

    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(wave.budget?.usd).toBe(55);
    expect(wave.budget?.author).toBe(ORCH_2);
    expect(wave.budgetJournal.map((row) => [row.usd, row.author])).toEqual([
      [40, ORCH],
      [55, ORCH_2],
    ]);
    expect(wave.budgetJournal[0]!.at).toBeLessThanOrEqual(wave.budgetJournal[1]!.at);
    expect(wave.budget?.at).toBe(wave.budgetJournal[1]!.at);
  });

  test("withdrawn with budget null, no budget stands, and the journal records the withdrawal with its author and time", async () => {
    const b = await waveBoard();
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });
    const before = Date.now();
    await sequenced(b, { release: "1.1.0", wave: "13", budget: null }, ORCH_2);
    const after = Date.now();

    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(wave).not.toHaveProperty("budget");
    expect(wave.budgetJournal.length).toBe(2);
    expect(wave.budgetJournal[0]).toMatchObject({ usd: 40, author: ORCH });
    const withdrawal = wave.budgetJournal[1]!;
    expect(withdrawal.withdrawn).toBe(true);
    expect(withdrawal).not.toHaveProperty("usd");
    expect(withdrawal.author).toBe(ORCH_2);
    expect(withdrawal.at).toBeGreaterThanOrEqual(before);
    expect(withdrawal.at).toBeLessThanOrEqual(after);
  });

  test("the same figure declared again changes nothing: converged, and the journal does not grow", async () => {
    const b = await waveBoard();
    const first = await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });
    expect(first.body.converged).toBe(false);
    const again = await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });
    expect(again.body.converged).toBe(true);
    expect(waveOf(await readQueue(b), "1.1.0", "13").budgetJournal.length).toBe(1);
  });

  test("a budget belongs to that wave of that release: wave 13 of 1.2.0 and wave 14 of 1.1.0 have none", async () => {
    const b = await waveBoard();
    await propose(b, "1.2.0");
    await plan(b, "W-OTHER-REL", "1.2.0", "13");
    await plan(b, "W-OTHER-WAVE", "1.1.0", "14");
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });

    const q = await readQueue(b);
    expect(waveOf(q, "1.1.0", "13").budget?.usd).toBe(40);
    for (const [release, wave] of [
      ["1.2.0", "13"],
      ["1.1.0", "14"],
    ] as const) {
      const other = waveOf(q, release, wave);
      expect(other, `${release}/${wave}`).not.toHaveProperty("budget");
      expect(other.budgetJournal).toEqual([]);
    }
  });

  test("a wave of a proposed release that holds no CR yet takes a budget, and it is read back", async () => {
    const b = await waveBoard();
    await sequenced(b, { release: "1.1.0", wave: "15", budget: 30 });
    const wave = waveOf(await readQueue(b), "1.1.0", "15");
    expect(wave.budget?.usd).toBe(30);
    expect(wave.spend?.usd).toBeUndefined();
  });
});

describe("a budget that is no budget is refused, and nothing is written", () => {
  test("a negative budget is refused 400 naming `budget`, and no budget is journalled", async () => {
    const b = await waveBoard();
    const res = await sequence(b, { release: "1.1.0", wave: "13", budget: -5 });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("budget");
    const wave = waveOf(await readQueue(b), "1.1.0", "13");
    expect(wave).not.toHaveProperty("budget");
    expect(wave.budgetJournal).toEqual([]);
  });

  test("a budget sent as a string is refused 400 naming `budget`, never coerced", async () => {
    const b = await waveBoard();
    const res = await sequence(b, { release: "1.1.0", wave: "13", budget: "40" });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("budget");
    expect(waveOf(await readQueue(b), "1.1.0", "13").budgetJournal).toEqual([]);
  });

  test("a bad budget beside crs refuses the whole call: the order is not applied either", async () => {
    const b = await waveBoard();
    const before = seqByCr(await readEntries(b));
    const res = await sequence(b, { release: "1.1.0", wave: "13", crs: ["W-C", "W-B", "W-A"], budget: -1 });
    expect(res.status).toBe(400);
    expect(String(res.body.error)).toContain("budget");
    const q = await readQueue(b);
    expect(seqByCr(q)).toEqual(before);
    expect(waveOf(q, "1.1.0", "13").budgetJournal).toEqual([]);
  });

  test("a budget alone on a wave of a release nobody proposed is refused 404 naming the release", async () => {
    const b = await waveBoard();
    const res = await sequence(b, { release: "9.9.9", wave: "1", budget: 40 });
    expect(res.status).toBe(404);
    expect(String(res.body.error)).toContain("9.9.9");
    const q = await readQueue(b);
    expect(q.waves.filter((w) => w.release === "9.9.9")).toEqual([]);
  });
});

describe("a budget moves no burndown and no points", () => {
  test("declaring, changing and withdrawing a budget leave the release's burndown, its points and its declaration journal as they were", async () => {
    const b = await waveBoard();
    const burndownPath = `/api/v2/projects/${b.key}/analytics/burndown?release=1.1.0`;
    const burndownBefore = await getJson(b.h, burndownPath);
    const journalBefore = b.h.store.listQueueDeclarations(b.key);
    const pointsBefore = (await readEntries(b)).entries.map((e) => [e.cr, e.points]);

    await sequenced(b, { release: "1.1.0", wave: "13", budget: 40 });
    await sequenced(b, { release: "1.1.0", wave: "13", budget: 80 });
    await sequenced(b, { release: "1.1.0", wave: "13", budget: null });

    expect(await getJson(b.h, burndownPath)).toEqual(burndownBefore);
    expect(b.h.store.listQueueDeclarations(b.key)).toEqual(journalBefore);
    expect((await readEntries(b)).entries.map((e) => [e.cr, e.points])).toEqual(pointsBefore);
  });
});
