// A session's cost is derived from its tokens through a price table: US
// dollars per million tokens, per provider and model, in configuration. The
// distribution ships a default table beside its limits, and the board's own
// `crucible.toml` overrides it field by field and adds models and providers:
//
//   [prices.<provider>."<model>"]
//   input = 4.0
//   output = 20.0
//   cache_read = 0.20
//   cache_write = 5.0
//   source = "https://…"   # for the reader; prices nothing
//   as_of = "2026-12-23"   # for the reader; prices nothing
//   note = "…"             # for the reader; prices nothing
//
// Every session read (one session's, and the list) carries
// `derivedCost: {usd, notional?}` beside its `spend`, derived when it is read:
//
//   - `usd` is each category's tokens (input, output, cache read, cache
//     creation) times its price, summed. Thinking tokens are part of output and
//     are never added to it.
//   - On billing `plan` the cost is notional (`notional: true`), on
//     `pay-per-token` it is not (`notional: false`); when nobody said how the
//     session is billed, `notional` is absent and the cost is still derived.
//   - Unknown is absent, never 0: no provider, no model, a model the table
//     lacks, no tokens, input or output not reported, or more than 0 tokens of
//     a category its entry has no price for.
//   - Provider and model match as written, both together.
//   - A bad entry in the board's file prices nothing: the shipped price of that
//     field stands, and the board keeps answering.
//   - The board's file is read at the point of use, as the limits are
//     (`resolveLimit`, src/limits.ts): a change needs no restart.
//   - `spend.costUsd` stays the harness's own figure, and no derived figure is
//     ever stored.
//
// Every board runs in process on a ":memory:" store. The configuration is read
// beside `$CRUCIBLE_DB`, which the limits fixture points at a fresh OS tmpdir,
// so the operator's own file is never read.
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { BoardHandle } from "../../src/server.ts";
import {
  addProject,
  endSession,
  listSessions,
  readSession,
  reportSpend,
  startedSession,
} from "../helpers/agent-sessions.ts";
import type { SessionWire, Spend } from "../helpers/agent-sessions.ts";
import {
  bootInProcess,
  restoreServerLimitsFixture,
  serverConfigDir,
  writeRaw,
} from "../helpers/server-limits-fixture.ts";

const MILLION = 1_000_000;

/** A cost as a session read carries it. */
interface DerivedCost {
  usd: number;
  notional?: boolean;
}

/** Prices invented for these tests, under an invented provider. */
const ACME_TABLE = `
[prices.acme."test-model"]
input = 3.0
output = 15.0
cache_read = 0.30
cache_write = 3.75
source = "https://prices.invalid/acme"
as_of = "2026-12-23"
note = "invented for the test"

[prices.acme."no-cache"]
input = 2.0
output = 8.0
source = "https://prices.invalid/acme"
as_of = "2026-12-23"
`;

afterEach(() => {
  restoreServerLimitsFixture();
});

interface Board {
  h: BoardHandle;
  key: string;
  dir: string;
}

/** A board whose own `crucible.toml` holds `toml`, or no file at all when null. */
function board(toml: string | null = ACME_TABLE): Board {
  const dir = serverConfigDir();
  if (toml !== null) writeRaw(dir, toml);
  const h = bootInProcess();
  return { h, key: addProject(h, "priced-subject"), dir };
}

let agentSeq = 0;

/** Start a session on acme/test-model unless `fields` say otherwise; a field
 *  given as undefined is left out of the start. Answers its id. */
function session(b: Board, fields: Record<string, unknown>): Promise<string> {
  agentSeq += 1;
  return startedSession(b.h, {
    projectKey: b.key,
    agentId: `priced-green-${agentSeq}`,
    role: "GREEN",
    provider: "acme",
    model: "test-model",
    ...fields,
  });
}

/** The session as one session's read and the list each answer it. */
async function bothReads(b: Board, id: string): Promise<[SessionWire, SessionWire]> {
  const one = await readSession(b.h, b.key, id);
  const listed = (await listSessions(b.h, b.key)).find((entry) => entry.id === id);
  expect(listed, `the list holds session ${id}`).toBeDefined();
  return [one, listed!];
}

/** The derived cost, present and the same on both reads. */
async function costOf(b: Board, id: string): Promise<DerivedCost> {
  const [one, listed] = await bothReads(b, id);
  expect(one, `session ${id} read: ${JSON.stringify(one)}`).toHaveProperty("derivedCost");
  expect(listed.derivedCost).toEqual(one.derivedCost);
  return one.derivedCost as DerivedCost;
}

/** The cost of a session derived from `tokens` alone, on both reads. */
async function costOfTokens(b: Board, tokens: Spend["tokens"], fields: Record<string, unknown> = {}): Promise<number> {
  const id = await session(b, { spend: { tokens }, ...fields });
  return (await costOf(b, id)).usd;
}

/** Neither read carries a derived cost: unknown, never 0. */
async function expectNoCost(b: Board, id: string): Promise<void> {
  const [one, listed] = await bothReads(b, id);
  expect(one, JSON.stringify(one)).not.toHaveProperty("derivedCost");
  expect(listed, JSON.stringify(listed)).not.toHaveProperty("derivedCost");
}

/** The raw row the store holds for a session. */
function storedRow(b: Board, id: string): Record<string, unknown> {
  const db = (b.h.store as unknown as { db: { query(sql: string): { get(...args: unknown[]): unknown } } }).db;
  return db.query("SELECT * FROM agent_sessions WHERE id = ?").get(id) as Record<string, unknown>;
}

describe("a session's cost is derived from its tokens", () => {
  test("input alone: 2,000,000 input tokens at $3.00 a million cost $6.00", async () => {
    const b = board();
    expect(await costOfTokens(b, { input: 2_000_000, output: 0, cacheRead: 0, cacheCreation: 0 })).toBeCloseTo(6.0, 9);
  });

  test("output alone: 300,000 output tokens at $15.00 a million cost $4.50", async () => {
    const b = board();
    expect(await costOfTokens(b, { input: 0, output: 300_000 })).toBeCloseTo(4.5, 9);
  });

  test("cache read alone: 1,000,000 cache-read tokens at $0.30 a million cost $0.30", async () => {
    const b = board();
    expect(await costOfTokens(b, { input: 0, output: 0, cacheRead: 1_000_000 })).toBeCloseTo(0.3, 9);
  });

  test("cache creation alone: 400,000 cache-creation tokens at $3.75 a million cost $1.50", async () => {
    const b = board();
    expect(await costOfTokens(b, { input: 0, output: 0, cacheCreation: 400_000 })).toBeCloseTo(1.5, 9);
  });

  test("all four: $3.60 input + $3.75 output + $1.50 cache read + $0.30 cache creation is $9.15", async () => {
    const b = board();
    const usd = await costOfTokens(b, { input: 1_200_000, output: 250_000, cacheRead: 5_000_000, cacheCreation: 80_000 });
    expect(usd).toBeCloseTo(9.15, 9);
  });

  test("a session of 0 tokens in every category costs 0, and the cost is present", async () => {
    const b = board();
    const id = await session(b, { spend: { tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, thinking: 0 } } });
    expect((await costOf(b, id)).usd).toBe(0);
  });

  test("thinking is part of output: the same session with and without 150,000 thinking tokens costs $6.00 both ways", async () => {
    const b = board();
    const without = await costOfTokens(b, { input: 1_000_000, output: 200_000 });
    const withThinking = await costOfTokens(b, { input: 1_000_000, output: 200_000, thinking: 150_000 });
    expect(without).toBeCloseTo(6.0, 9);
    expect(withThinking).toBeCloseTo(6.0, 9);
  });

  test("the sum of large counts is right to a millionth of a dollar", async () => {
    const b = board();
    // 123,456,789 × 3.00 + 98,765,432 × 15.00 + 1,234,567,891 × 0.30 + 55,555,555 × 3.75, per million:
    // 370.370367 + 1481.48148 + 370.3703673 + 208.33333125 = 2430.55554555.
    const usd = await costOfTokens(b, {
      input: 123_456_789,
      output: 98_765_432,
      cacheRead: 1_234_567_891,
      cacheCreation: 55_555_555,
    });
    expect(Math.abs(usd - 2430.55554555)).toBeLessThan(0.000001);
  });

  test("the harness's own costUsd stays in spend, untouched, beside the derived cost", async () => {
    const b = board();
    const spend = { tokens: { input: MILLION, output: MILLION }, costUsd: 0.42 };
    const id = await session(b, { spend });
    const [one, listed] = await bothReads(b, id);
    expect(one.spend).toEqual(spend);
    expect(listed.spend).toEqual(spend);
    expect((await costOf(b, id)).usd).toBeCloseTo(18.0, 9);
  });

  test("the harness's own costUsd stays in spend when no cost can be derived, while the same spend on a priced model is priced", async () => {
    const b = board();
    const spend = { tokens: { input: MILLION, output: MILLION }, costUsd: 0.42 };
    const id = await session(b, { model: "unpriced-model", spend });
    expect((await readSession(b.h, b.key, id)).spend).toEqual(spend);
    await expectNoCost(b, id);
    // The control: the same spend on a model the table holds.
    const priced = await session(b, { spend });
    expect((await readSession(b.h, b.key, priced)).spend).toEqual(spend);
    expect((await costOf(b, priced)).usd).toBeCloseTo(18.0, 9);
  });
});

describe("a session's cost is marked notional by how it is billed", () => {
  const tokens = { input: MILLION, output: 100_000 };

  test("billing plan: notional true, at list price", async () => {
    const b = board();
    const id = await session(b, { billing: "plan", spend: { tokens } });
    const cost = await costOf(b, id);
    expect(cost.usd).toBeCloseTo(4.5, 9);
    expect(cost.notional).toBe(true);
  });

  test("billing pay-per-token: notional false", async () => {
    const b = board();
    const id = await session(b, { billing: "pay-per-token", spend: { tokens } });
    const cost = await costOf(b, id);
    expect(cost.usd).toBeCloseTo(4.5, 9);
    expect(cost.notional).toBe(false);
  });

  test("billing not said: notional is absent, and the cost is still derived", async () => {
    const b = board();
    const id = await session(b, { spend: { tokens } });
    const cost = await costOf(b, id);
    expect(cost.usd).toBeCloseTo(4.5, 9);
    expect(cost).not.toHaveProperty("notional");
  });
});

describe("an unknown cost is absent, never 0", () => {
  const priced = { input: MILLION, output: MILLION };
  const allFour = { input: MILLION, output: MILLION, cacheRead: MILLION, cacheCreation: MILLION };

  // Each case beside its control: the same board prices acme/test-model, so the
  // absence is the case's, never a board that prices nothing.
  async function expectControlPriced(b: Board): Promise<void> {
    expect(await costOfTokens(b, priced)).toBeCloseTo(18.0, 9);
  }

  test("a session that names no provider", async () => {
    const b = board();
    await expectNoCost(b, await session(b, { provider: undefined, spend: { tokens: priced } }));
    await expectControlPriced(b);
  });

  test("a session that names no model", async () => {
    const b = board();
    await expectNoCost(b, await session(b, { model: undefined, spend: { tokens: priced } }));
    await expectControlPriced(b);
  });

  test("a model the table lacks", async () => {
    const b = board();
    await expectNoCost(b, await session(b, { model: "test-model-unlisted", spend: { tokens: priced } }));
    await expectControlPriced(b);
  });

  test("a session that reported no tokens: no spend at all, a spend of costUsd alone, or of contextTokens alone", async () => {
    const b = board();
    await expectNoCost(b, await session(b, {}));
    await expectNoCost(b, await session(b, { spend: { costUsd: 1.25 } }));
    await expectNoCost(b, await session(b, { spend: { contextTokens: 19_400 } }));
    await expectControlPriced(b);
  });

  test("input not reported, while the same session with input reported costs $22.05", async () => {
    const b = board();
    await expectNoCost(b, await session(b, { spend: { tokens: { output: MILLION, cacheRead: MILLION, cacheCreation: MILLION } } }));
    expect(await costOfTokens(b, allFour)).toBeCloseTo(22.05, 9);
  });

  test("output not reported, while the same session with output reported costs $22.05", async () => {
    const b = board();
    await expectNoCost(b, await session(b, { spend: { tokens: { input: MILLION, cacheRead: MILLION, cacheCreation: MILLION } } }));
    expect(await costOfTokens(b, allFour)).toBeCloseTo(22.05, 9);
  });

  test("more than 0 tokens of a category the entry has no price for, while 0 of it costs $10.00", async () => {
    const b = board();
    await expectNoCost(b, await session(b, { model: "no-cache", spend: { tokens: { ...priced, cacheRead: 1 } } }));
    await expectNoCost(b, await session(b, { model: "no-cache", spend: { tokens: { ...priced, cacheCreation: 10 } } }));
    expect(await costOfTokens(b, { ...priced, cacheRead: 0 }, { model: "no-cache" })).toBeCloseTo(10.0, 9);
  });

  test("0 tokens of an unpriced category, or a cache category not reported, still price: $10.00", async () => {
    const b = board();
    expect(await costOfTokens(b, { ...priced, cacheRead: 0, cacheCreation: 0 }, { model: "no-cache" })).toBeCloseTo(10.0, 9);
    expect(await costOfTokens(b, priced, { model: "no-cache" })).toBeCloseTo(10.0, 9);
  });
});

describe("provider and model match as written, both together", () => {
  const SHARED = `
[prices.acme."shared-model"]
input = 1.0
output = 2.0
source = "https://prices.invalid/acme"
as_of = "2026-12-23"

[prices.globex."shared-model"]
input = 10.0
output = 20.0
source = "https://prices.invalid/globex"
as_of = "2026-12-23"
`;
  const tokens = { input: MILLION, output: MILLION };

  test("one model name under two providers has two prices: $3.00 under acme, $30.00 under globex", async () => {
    const b = board(SHARED);
    expect(await costOfTokens(b, tokens, { provider: "acme", model: "shared-model" })).toBeCloseTo(3.0, 9);
    expect(await costOfTokens(b, tokens, { provider: "globex", model: "shared-model" })).toBeCloseTo(30.0, 9);
  });

  test("a model priced under one provider is unknown under another", async () => {
    const b = board(`${SHARED}${ACME_TABLE}`);
    await expectNoCost(b, await session(b, { provider: "globex", model: "test-model", spend: { tokens } }));
    await expectNoCost(b, await session(b, { provider: "initech", model: "shared-model", spend: { tokens } }));
    // The controls: each name under the provider the table writes it under is priced.
    expect(await costOfTokens(b, tokens, { provider: "acme", model: "test-model" })).toBeCloseTo(18.0, 9);
    expect(await costOfTokens(b, tokens, { provider: "globex", model: "shared-model" })).toBeCloseTo(30.0, 9);
  });

  test("a provider or model written otherwise than the table writes it is unknown", async () => {
    const b = board(SHARED);
    await expectNoCost(b, await session(b, { provider: "Acme", model: "shared-model", spend: { tokens } }));
    await expectNoCost(b, await session(b, { provider: "acme", model: "Shared-Model", spend: { tokens } }));
    await expectNoCost(b, await session(b, { provider: "acme", model: "shared-model ", spend: { tokens } }));
    // The control: written as the table writes it, it is priced.
    expect(await costOfTokens(b, tokens, { provider: "acme", model: "shared-model" })).toBeCloseTo(3.0, 9);
  });
});

describe("the board's own file over the shipped table", () => {
  const OPUS = { provider: "anthropic", model: "claude-opus-5-5" };

  /** One session per category, 1,000,000 tokens of it and 0 of input and output otherwise. */
  async function perCategory(b: Board): Promise<Record<"input" | "output" | "cacheRead" | "cacheCreation", string>> {
    return {
      input: await session(b, { ...OPUS, spend: { tokens: { input: MILLION, output: 0 } } }),
      output: await session(b, { ...OPUS, spend: { tokens: { input: 0, output: MILLION } } }),
      cacheRead: await session(b, { ...OPUS, spend: { tokens: { input: 0, output: 0, cacheRead: MILLION } } }),
      cacheCreation: await session(b, { ...OPUS, spend: { tokens: { input: 0, output: 0, cacheCreation: MILLION } } }),
    };
  }

  test("with no file of its own the shipped price reads; a file overrides one field and keeps the others, with no restart", async () => {
    const b = board(null);
    const ids = await perCategory(b);
    const shipped = {
      input: (await costOf(b, ids.input)).usd,
      output: (await costOf(b, ids.output)).usd,
      cacheRead: (await costOf(b, ids.cacheRead)).usd,
      cacheCreation: (await costOf(b, ids.cacheCreation)).usd,
    };
    expect(shipped.input + shipped.output + shipped.cacheRead + shipped.cacheCreation).toBeCloseTo(29.2, 6);
    expect(shipped.input).not.toBeCloseTo(8.0, 6);

    // The same board, the file written under it: the limits are read at the point of use, and so are the prices.
    writeRaw(b.dir, `[prices.anthropic."claude-opus-5-5"]\ninput = 8.0\n`);
    expect((await costOf(b, ids.input)).usd).toBeCloseTo(8.0, 9);
    expect((await costOf(b, ids.output)).usd).toBeCloseTo(shipped.output, 9);
    expect((await costOf(b, ids.cacheRead)).usd).toBeCloseTo(shipped.cacheRead, 9);
    expect((await costOf(b, ids.cacheCreation)).usd).toBeCloseTo(shipped.cacheCreation, 9);

    // The file removed, the shipped price reads again.
    rmSync(`${b.dir}/crucible.toml`);
    expect((await costOf(b, ids.input)).usd).toBeCloseTo(shipped.input, 9);
  });

  test("a file adds a model to a shipped provider, and adds a provider", async () => {
    const b = board(`
[prices.anthropic."claude-test-added"]
input = 1.0
output = 2.0
source = "https://prices.invalid/anthropic"
as_of = "2026-12-23"

${ACME_TABLE}`);
    const tokens = { input: MILLION, output: MILLION };
    expect(await costOfTokens(b, tokens, { provider: "anthropic", model: "claude-test-added" })).toBeCloseTo(3.0, 9);
    expect(await costOfTokens(b, tokens, { provider: "acme", model: "test-model" })).toBeCloseTo(18.0, 9);
  });

  test("source, as_of and note price nothing", async () => {
    const b = board(`
[prices.acme."documented"]
input = 1.0
output = 2.0
source = "https://prices.invalid/acme"
as_of = "2026-12-23"
note = "cache write is the 5-minute price"
`);
    expect(await costOfTokens(b, { input: MILLION, output: MILLION }, { model: "documented" })).toBeCloseTo(3.0, 9);
  });

  const BAD_VALUES: Array<[string, string]> = [
    ["a negative price", "-8.0"],
    ["a text", `"8.0"`],
    ["a table where a number belongs", "{ usd = 8.0 }"],
  ];
  for (const [name, bad] of BAD_VALUES) {
    test(`${name} for a shipped field never prices: the shipped price of that field stands, a good field beside it applies, and the board answers`, async () => {
      const b = board(null);
      const ids = await perCategory(b);
      const shippedInput = (await costOf(b, ids.input)).usd;
      const shippedCacheRead = (await costOf(b, ids.cacheRead)).usd;

      writeRaw(b.dir, `[prices.anthropic."claude-opus-5-5"]\ninput = ${bad}\noutput = 40.0\n`);
      expect((await costOf(b, ids.input)).usd).toBeCloseTo(shippedInput, 9);
      expect((await costOf(b, ids.output)).usd).toBeCloseTo(40.0, 9);
      expect((await costOf(b, ids.cacheRead)).usd).toBeCloseTo(shippedCacheRead, 9);
      // The board still takes reports.
      expect((await costOf(b, await session(b, { ...OPUS, spend: { tokens: { input: MILLION, output: 0 } } }))).usd).toBeCloseTo(
        shippedInput,
        9,
      );
    });

    test(`${name} for a model the shipped table lacks prices nothing: the session's cost is unknown, while a good entry beside it prices`, async () => {
      const b = board(
        `[prices.acme."bad-model"]\ninput = ${bad}\noutput = 2.0\nsource = "https://prices.invalid/acme"\nas_of = "2026-12-23"\n\n` +
          `[prices.acme."good-model"]\ninput = 1.0\noutput = 2.0\nsource = "https://prices.invalid/acme"\nas_of = "2026-12-23"\n`,
      );
      const tokens = { input: MILLION, output: MILLION };
      await expectNoCost(b, await session(b, { model: "bad-model", spend: { tokens } }));
      expect(await costOfTokens(b, tokens, { model: "good-model" })).toBeCloseTo(3.0, 9);
    });
  }
});

describe("a cost is derived when it is read", () => {
  test("changing a price changes what an ended session reads, and the store's row does not change", async () => {
    const b = board();
    const id = await session(b, { spend: { tokens: { input: MILLION, output: MILLION } } });
    const ended = await endSession(b.h, { projectKey: b.key, session: id, endState: "done" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect((await costOf(b, id)).usd).toBeCloseTo(18.0, 9);
    const before = storedRow(b, id);
    expect(Object.values(before)).not.toContain(18);

    writeRaw(b.dir, ACME_TABLE.replace("input = 3.0", "input = 6.0"));
    expect((await costOf(b, id)).usd).toBeCloseTo(21.0, 9);
    const after = storedRow(b, id);
    expect(after).toEqual(before);
    expect(Object.values(after)).not.toContain(21);
  });

  test("a later spend report changes it at once", async () => {
    const b = board();
    const id = await session(b, { spend: { tokens: { input: MILLION, output: 0 } } });
    expect((await costOf(b, id)).usd).toBeCloseTo(3.0, 9);

    const more = await reportSpend(b.h, { projectKey: b.key, session: id, spend: { tokens: { output: 200_000 } } });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    // Input is kept at 1,000,000 by the running totals: $3.00 + $3.00.
    expect((await costOf(b, id)).usd).toBeCloseTo(6.0, 9);

    const later = await reportSpend(b.h, { projectKey: b.key, session: id, spend: { tokens: { input: 2 * MILLION } } });
    expect(later.status, JSON.stringify(later.body)).toBe(200);
    expect((await costOf(b, id)).usd).toBeCloseTo(9.0, 9);
  });

  test("a spend that first reports tokens turns an unknown cost into a derived one", async () => {
    const b = board();
    const id = await session(b, { billing: "plan" });
    await expectNoCost(b, id);
    const res = await reportSpend(b.h, { projectKey: b.key, session: id, spend: { tokens: { input: MILLION, output: MILLION } } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const cost = await costOf(b, id);
    expect(cost.usd).toBeCloseTo(18.0, 9);
    expect(cost.notional).toBe(true);
  });
});
