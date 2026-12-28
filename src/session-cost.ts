// What work costs: one rule, read the same way by the queue, the waves and the
// indices, and the page's own (`sessionCost`, public/app-logic.mjs) follows it.
//
// A session's cost is the board's own price when it has one, else the figure
// its harness reported, said to be the harness's. A board's price on a plan is
// notional, one billed pay-per-token is not, and one for a session that never
// said how it is billed carries no `notional` key: neither, unknown. A session
// with neither a board's price nor a harness's figure has no cost: it is
// counted as unpriced, never priced at 0.
//
// Costs of different kinds are never added together: a sum is one cost per
// kind, board billed first, then board notional, board unsaid, and the
// harness's. Only a judgement against dollars (a cap, a budget) adds the kinds
// up, through `dollarsOf`; no read gives that total.
import type { SessionTokens } from "./agent-sessions.ts";
import { deriveCost } from "./prices.ts";
import type { PriceTable, PricedSession } from "./prices.ts";

/** One kind of cost, or a session's own: whose figure it is, whether it is notional, and the dollars. */
export interface Cost {
  source: "board" | "harness";
  /** True on a plan, false pay-per-token (and on every harness figure); absent when the billing was never said. */
  notional?: boolean;
  usd: number;
}

/** What a session's cost is read from: its pricing facts, and the figure its harness reported. */
export interface CostedSession extends PricedSession {
  spend?: { tokens?: SessionTokens; contextTokens?: number; costUsd?: number };
}

/** The session's cost by the one rule, or undefined when it has none. */
export function sessionCost(session: CostedSession, table: PriceTable): Cost | undefined {
  const derived = deriveCost(session, table);
  if (derived !== undefined) {
    return derived.notional === undefined
      ? { source: "board", usd: derived.usd }
      : { source: "board", notional: derived.notional, usd: derived.usd };
  }
  const reported = session.spend?.costUsd;
  if (reported !== undefined && Number.isFinite(reported)) return { source: "harness", notional: false, usd: reported };
  return undefined;
}

/** A kind's place in a sum: board billed, board notional, board unsaid, the harness's. */
function rankOf(cost: Cost): number {
  if (cost.source === "harness") return 3;
  if (cost.notional === undefined) return 2;
  return cost.notional ? 1 : 0;
}

function sameKind(a: Cost, b: Cost): boolean {
  return a.source === b.source && a.notional === b.notional;
}

/** A copy of `cost` of `usd` dollars, its kind kept, with no `notional` key when it has none. */
function costOfKind(cost: Cost, usd: number): Cost {
  return cost.notional === undefined
    ? { source: cost.source, usd }
    : { source: cost.source, notional: cost.notional, usd };
}

/** Adds `cost` into `costs`, a sum per kind kept in order, never into another kind. */
export function addCost(costs: Cost[], cost: Cost): void {
  const held = costs.find((c) => sameKind(c, cost));
  if (held !== undefined) {
    held.usd += cost.usd;
    return;
  }
  costs.push(costOfKind(cost, cost.usd));
  costs.sort((a, b) => rankOf(a) - rankOf(b));
}

/** Adds every kind of `from` into `into`. */
export function addCosts(into: Cost[], from: readonly Cost[]): void {
  for (const cost of from) addCost(into, cost);
}

/** Each kind divided by `by` on its own; `[]` when `by` is unknown or 0, never infinite. */
export function divideCosts(costs: readonly Cost[], by: number | undefined): Cost[] {
  if (by === undefined || by === 0) return [];
  return costs.map((cost) => costOfKind(cost, cost.usd / by));
}

/** Every dollar of every kind: for judging against a cap or a budget alone, never given as a read's total. */
export function dollarsOf(costs: readonly Cost[]): number {
  return costs.reduce((sum, cost) => sum + cost.usd, 0);
}
