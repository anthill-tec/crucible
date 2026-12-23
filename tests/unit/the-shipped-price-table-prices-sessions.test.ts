// The distribution ships a default price table beside its limits, in its own
// `src/crucible.toml` (`SHIPPED_DATA_FILE`, src/limits.ts): US dollars per
// million tokens, under `[prices.<provider>."<model>"]`, each entry the
// vendor's published price with its source and the date it was read.
//
// What ships, as a board with no file of its own meets it: every entry has an
// input and an output price, both positive, a source and a date; the table
// holds Anthropic, OpenAI and Google; and each entry prices a session. One
// figure is pinned: `anthropic` / `claude-opus-5-5` prices 1,000,000 tokens of
// each of input, output, cache read and cache creation at $29.20. The list of
// models and every other vendor figure are left free.
//
// Every board runs in process on a ":memory:" store; `$CRUCIBLE_DB` points at a
// fresh OS tmpdir holding no `crucible.toml`, so the shipped table alone prices.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SHIPPED_DATA_FILE } from "../../src/limits.ts";
import { addProject, readSession, startedSession } from "../helpers/agent-sessions.ts";
import { bootInProcess, restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture.ts";

const MILLION = 1_000_000;

afterEach(() => {
  restoreServerLimitsFixture();
});

/** The shipped `[prices]` table, provider → model → entry. */
function shippedPrices(): Record<string, Record<string, Record<string, unknown>>> {
  const parsed = Bun.TOML.parse(readFileSync(SHIPPED_DATA_FILE, "utf8")) as { prices?: unknown };
  expect(typeof parsed.prices, `${SHIPPED_DATA_FILE} ships a [prices] table`).toBe("object");
  return parsed.prices as Record<string, Record<string, Record<string, unknown>>>;
}

/** Every shipped entry, as [provider, model, entry]. */
function shippedEntries(): Array<[string, string, Record<string, unknown>]> {
  return Object.entries(shippedPrices()).flatMap(([provider, models]) =>
    Object.entries(models).map(([model, entry]): [string, string, Record<string, unknown>] => [provider, model, entry]),
  );
}

describe("the shipped price table", () => {
  test("holds Anthropic, OpenAI and Google", () => {
    const providers = Object.keys(shippedPrices());
    expect(providers).toContain("anthropic");
    expect(providers).toContain("openai");
    expect(providers).toContain("google");
  });

  test("every entry has a positive input and output price, a source and a date", () => {
    const entries = shippedEntries();
    expect(entries.length).toBeGreaterThan(0);
    for (const [provider, model, entry] of entries) {
      const name = `${provider}/${model}`;
      expect(typeof entry.input, `${name} input`).toBe("number");
      expect(entry.input as number, `${name} input`).toBeGreaterThan(0);
      expect(typeof entry.output, `${name} output`).toBe("number");
      expect(entry.output as number, `${name} output`).toBeGreaterThan(0);
      expect(typeof entry.source, `${name} source`).toBe("string");
      expect((entry.source as string).trim().length, `${name} source`).toBeGreaterThan(0);
      expect(String(entry.as_of), `${name} as_of`).toMatch(/^\d{4}-\d{2}-\d{2}/);
      expect(Number.isNaN(Date.parse(String(entry.as_of).slice(0, 10))), `${name} as_of is a date`).toBe(false);
    }
  });

  test("every entry prices a session on a board with no file of its own: 1,000,000 input and output tokens cost its input plus its output price", async () => {
    serverConfigDir();
    const h = bootInProcess();
    const key = addProject(h, "shipped-prices");
    const entries = shippedEntries();
    expect(entries.length).toBeGreaterThan(0);
    let seq = 0;
    for (const [provider, model, entry] of entries) {
      seq += 1;
      const id = await startedSession(h, {
        projectKey: key,
        agentId: `shipped-${seq}`,
        role: "GREEN",
        provider,
        model,
        spend: { tokens: { input: MILLION, output: MILLION } },
      });
      const read = await readSession(h, key, id);
      const cost = read.derivedCost as { usd: number } | undefined;
      expect(cost, `${provider}/${model}: ${JSON.stringify(read)}`).toBeDefined();
      expect(cost!.usd, `${provider}/${model}`).toBeCloseTo((entry.input as number) + (entry.output as number), 9);
    }
  });

  test("anthropic claude-opus-5-5 prices 1,000,000 of each of input, output, cache read and cache creation at $29.20", async () => {
    serverConfigDir();
    const h = bootInProcess();
    const key = addProject(h, "shipped-opus");
    const id = await startedSession(h, {
      projectKey: key,
      agentId: "opus-green",
      role: "GREEN",
      provider: "anthropic",
      model: "claude-opus-5-5",
      spend: { tokens: { input: MILLION, output: MILLION, cacheRead: MILLION, cacheCreation: MILLION } },
    });
    const read = await readSession(h, key, id);
    expect(read, JSON.stringify(read)).toHaveProperty("derivedCost");
    expect((read.derivedCost as { usd: number }).usd).toBeCloseTo(29.2, 9);
  });
});
