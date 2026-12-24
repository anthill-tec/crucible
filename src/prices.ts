// The price table: US dollars per million tokens, per provider and model, in
// configuration. The distribution ships a default table beside its limits, in
// its own `crucible.toml` (`SHIPPED_DATA_FILE`, src/limits.ts), and the board's
// own `crucible.toml` (the file beside its database, `serverConfigPath`)
// overrides it field by field and adds models and providers:
//
//   [prices.<provider>."<model>"]
//   input = 4.0          # per million input tokens
//   output = 20.0        # per million output tokens (thinking is part of it)
//   cache_read = 0.20    # per million cache-read tokens
//   cache_write = 5.0    # per million cache-creation tokens
//   source = "https://…" # for the reader; prices nothing
//   as_of = "2026-12-23" # for the reader; prices nothing
//   note = "…"           # for the reader; prices nothing
//
// A session's cost is derived from its tokens when it is read, and never
// stored. Read at the point of use, like the limits: every read of a session
// reads both files again, so a changed price needs no restart.
//
// A price is a number of 0 or more. Anything else in the board's file is
// refused: that field keeps its shipped price, or has none, and the board
// names the file, the entry, the field and the value at boot.

import { readFileSync } from "node:fs";
import { SHIPPED_DATA_FILE, serverConfigPath } from "./limits.ts";
import type { SessionBilling, SessionTokens } from "./agent-sessions.ts";

/** The token categories a price applies to: the table's field and the spend's category. */
const PRICED_CATEGORIES = [
  { field: "input", category: "input" },
  { field: "output", category: "output" },
  { field: "cache_read", category: "cacheRead" },
  { field: "cache_write", category: "cacheCreation" },
] as const;

type PricedCategory = (typeof PRICED_CATEGORIES)[number]["category"];

/** One model's prices, per million tokens, by category; a category without a price is absent. */
export type PriceEntry = Partial<Record<PricedCategory, number>>;

/** Provider → model → its prices. */
export type PriceTable = Map<string, Map<string, PriceEntry>>;

/** A session's cost, derived from its tokens through the table. */
export interface DerivedCost {
  usd: number;
  /** True on a plan, false on pay-per-token; absent when the session's billing was never said. */
  notional?: boolean;
}

/** What a session's cost is derived from. */
export interface PricedSession {
  provider?: string;
  model?: string;
  billing?: SessionBilling;
  spend?: { tokens?: SessionTokens };
}

/** A `[prices]` field the board's file sets to something that is no price. */
interface RefusedPrice {
  provider: string;
  model: string;
  field: string;
  value: unknown;
}

const TOKENS_PER_PRICE = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function isPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The `[prices]` table a file holds; null when the file is absent or does not parse. */
function readPricesTable(file: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  let parsed: { prices?: unknown };
  try {
    parsed = Bun.TOML.parse(text) as { prices?: unknown };
  } catch {
    return null;
  }
  return isRecord(parsed?.prices) ? parsed.prices : {};
}

/**
 * Lay one file's `[prices]` over `table`: every price it sets replaces that
 * field's, and every field it sets to something that is no price is refused
 * and left as it was.
 */
function layPrices(table: PriceTable, prices: Record<string, unknown>, refused: RefusedPrice[]): void {
  for (const [provider, models] of Object.entries(prices)) {
    if (!isRecord(models)) continue;
    for (const [model, entry] of Object.entries(models)) {
      if (!isRecord(entry)) continue;
      const byModel = table.get(provider) ?? new Map<string, PriceEntry>();
      const priced: PriceEntry = { ...byModel.get(model) };
      for (const { field, category } of PRICED_CATEGORIES) {
        if (!(field in entry)) continue;
        const value = entry[field];
        if (isPrice(value)) priced[category] = value;
        else refused.push({ provider, model, field, value });
      }
      byModel.set(model, priced);
      table.set(provider, byModel);
    }
  }
}

/** Both files, read once: the shipped table with the board's file laid over it, and what the board's file had refused. */
function readPrices(): { table: PriceTable; file: string; refused: RefusedPrice[] } {
  const table: PriceTable = new Map();
  const shipped = readPricesTable(SHIPPED_DATA_FILE);
  if (shipped !== null) layPrices(table, shipped, []);
  const file = serverConfigPath();
  const refused: RefusedPrice[] = [];
  const own = readPricesTable(file);
  if (own !== null) layPrices(table, own, refused);
  return { table, file, refused };
}

/** The price table the board prices sessions by now: the shipped table, the board's own file laid over it. */
export function resolvePrices(): PriceTable {
  return readPrices().table;
}

/**
 * A session's cost through `table`, or undefined when it is unknown: no
 * provider or model, no entry for both as written, an entry without an input
 * or output price, input or output not reported, or more than 0 tokens of a
 * category its entry has no price for. Thinking tokens are part of output and
 * are never added to it.
 */
export function deriveCost(session: PricedSession, table: PriceTable): DerivedCost | undefined {
  const { provider, model } = session;
  if (provider === undefined || model === undefined) return undefined;
  const entry = table.get(provider)?.get(model);
  if (entry === undefined || entry.input === undefined || entry.output === undefined) return undefined;
  const tokens = session.spend?.tokens;
  if (tokens === undefined || tokens.input === undefined || tokens.output === undefined) return undefined;
  let usd = 0;
  for (const { category } of PRICED_CATEGORIES) {
    const count = tokens[category];
    if (count === undefined || count === 0) continue;
    const price = entry[category];
    if (price === undefined) return undefined;
    usd += (count * price) / TOKENS_PER_PRICE;
  }
  if (session.billing === undefined) return { usd };
  return { usd, notional: session.billing === "plan" };
}

/** The session with its cost through `table` beside its spend; as it was when the cost is unknown. */
export function withDerivedCost<T extends PricedSession>(session: T, table: PriceTable): T & { derivedCost?: DerivedCost } {
  const derivedCost = deriveCost(session, table);
  return derivedCost === undefined ? session : { ...session, derivedCost };
}

/**
 * The boot lines the board's file owes its operator: one per `[prices]` field
 * set to something that is no price, naming the file, the entry, the field and
 * the value. Silent when every price is good.
 */
export function priceDisclosures(): string[] {
  const { file, refused } = readPrices();
  return refused.map(
    ({ provider, model, field, value }) =>
      `[crucible] WARNING: ${file} sets \`${field}\` of [prices.${provider}.${JSON.stringify(model)}] to ` +
      `${JSON.stringify(value)}, which is no price — the value is REFUSED, so that field keeps its shipped ` +
      `price, or has none, until the file is corrected.`,
  );
}
