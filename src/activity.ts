// The indices the SCRUM reads, for one scope at a time — a CR, a wave of a
// release, or a release — and the scope's spend, whole, by part and by
// grouping. Pure: the queue, and the scope's plans, sessions and events, are
// read by the caller once; nothing is stored.
//
// - The scope's CRs are the queue's, a voided or superseded CR left out (it is
//   no work delivered). What is said of merged CRs counts an unmerged CR
//   towards nothing; its spend is still the scope's.
// - Each index carries its inputs, how many CRs it rests on (`restsOn`) of how
//   many it could (`of`), and, where an input can be unknown, the CRs left out
//   for it (`leftOut`). A figure over no CR is absent: unknown, never 0. There
//   is no target, threshold or ranking.
// - What work costs is the one rule (`sessionCost`, src/session-cost.ts); the
//   kinds of cost are never added together, and a figure per accepted AC or
//   per point divides each kind on its own.
import type { CrFacts, CycleKind, QueueEntry } from "./types.ts";
import { isDeadCr } from "./types.ts";
import type { PriceTable } from "./prices.ts";
import { addCost, addCosts, divideCosts, sessionCost } from "./session-cost.ts";
import type { Cost, CostedSession } from "./session-cost.ts";

/** One scope, as asked. */
export type ActivityScope = { cr: string } | { release: string; wave?: string };

/** The groupings a scope's spend is read by. */
export const ACTIVITY_GROUPINGS = ["role", "harness", "provider", "model"] as const;
export type ActivityGrouping = (typeof ACTIVITY_GROUPINGS)[number];

/** A queue entry with the facts the queue read carries for it. */
export type ActivityEntry = QueueEntry & CrFacts;

/** One plan of a scope's CR: whether it merged, and how many fix cycles were worked on it. */
export interface ActivityPlan {
  cr: string;
  merged: boolean;
  fixCyclesWorked: number;
}

/** One session of a scope's CR: what its cost is read from, its attribution, and its cycle's kind. */
export interface ActivitySession extends CostedSession {
  cr: string;
  role: string;
  harness?: string;
  /** Its cycle's kind; absent for a session on the CR outside any cycle. */
  cycleKind?: CycleKind;
}

/** How many orchestrator events of one type a scope's CR has. */
export interface ActivityEventCount {
  cr: string;
  type: string;
  count: number;
}

/** A spend: its sessions, their tokens (absent when none was reported), one cost per kind, and those unpriced. */
export interface SpendSum {
  sessions: number;
  tokens?: number;
  costs: Cost[];
  unpriced: number;
}

const SPEND_PARTS = ["build", "check", "rework", "outside"] as const;
type SpendPart = (typeof SPEND_PARTS)[number];

/** The scope's spend, and the same split into build, check, rework and work outside any cycle. */
export interface ScopeSpend extends SpendSum {
  parts: Record<SpendPart, SpendSum>;
}

/**
 * A spend per accepted AC: its tokens (absent when unknown), its costs (`[]`
 * when unknown), and how many of the sessions it is summed over are unpriced
 * (`activityRead` always writes it; a fixture of the read may leave it out).
 */
interface PerAc {
  tokensPerAc?: number;
  costsPerAc: Cost[];
  unpriced?: number;
}

/** A spend per accepted AC as `activityRead` writes it: its unpriced sessions counted. */
type PerAcFigures = PerAc & { unpriced: number };

/**
 * One group of a scope's spend: its sessions, tokens, costs and unpriced
 * sessions are all the scope's; its figures per accepted AC count only the
 * sessions spend per accepted AC rests on, `perAcUnpriced` those of them
 * unpriced.
 */
export interface SpendGroup extends SpendSum {
  key: string | null;
  tokensPerAc?: number;
  costsPerAc: Cost[];
  /** `activityRead` always writes it; a fixture of the read may leave it out. */
  perAcUnpriced?: number;
}

/** The read the activity route answers, `ok` aside. */
export interface ActivityRead {
  scope: ActivityScope;
  crs: string[];
  merged: string[];
  indices: {
    acsDelivered: { met?: number; approved?: number; restsOn: number; of: number; leftOut: string[] };
    firstPassYield: { firstPass?: number; restsOn: number; of: number; leftOut: string[] };
    repairRate: { repaired?: number; restsOn: number; of: number };
    spendPerAcceptedAc: PerAc & {
      acceptedAcs?: number;
      parts: Record<SpendPart, PerAc>;
      costsPerPoint: Cost[];
      /** The CRs it rests on that declare no points; `activityRead` always writes it, a fixture may leave it out. */
      pointsLeftOut?: string[];
      restsOn: number;
      of: number;
      leftOut: string[];
    };
    eventsPerCr: { byType?: Record<string, number>; perCr: Record<string, number>; restsOn: number; of: number };
    pointsAgainstAcs: { rows: Array<{ cr: string; points?: number; acs?: number }>; restsOn: number; of: number };
    workByGoal: { byGoal: Record<string, number>; noGoal?: number; restsOn: number; of: number };
  };
  spend: ScopeSpend;
  by?: ActivityGrouping;
  groups?: SpendGroup[];
}

/**
 * The CRs `scope` holds, by the queue's order, a voided or superseded CR left
 * out; or what it names that no CR was ever planned into (a CR the queue does
 * not hold, a release, or a wave of the release).
 */
export function scopeCrs(entries: readonly ActivityEntry[], scope: ActivityScope): { crs: ActivityEntry[] } | { missing: string } {
  if ("cr" in scope) {
    const held = entries.filter((entry) => entry.cr === scope.cr);
    if (held.length === 0) return { missing: `the queue holds no CR ${scope.cr}` };
    return { crs: held.filter((entry) => !isDeadCr(entry)) };
  }
  const inRelease = entries.filter((entry) => entry.release === scope.release);
  if (inRelease.length === 0) return { missing: `no CR was ever planned into release ${scope.release}` };
  const held = scope.wave === undefined ? inRelease : inRelease.filter((entry) => entry.wave === scope.wave);
  if (held.length === 0) return { missing: `no CR was ever planned into wave ${scope.wave} of release ${scope.release}` };
  return { crs: held.filter((entry) => !isDeadCr(entry)) };
}

/** Which part of a CR's spend a session is, by its cycle's kind. */
function partOf(session: ActivitySession): SpendPart {
  if (session.cycleKind === undefined) return "outside";
  if (session.cycleKind === "verify") return "check";
  if (session.cycleKind === "fix") return "rework";
  return "build";
}

/** Every token count a session reported, the start-of-session context included; undefined when none was. */
function tokensOf(session: ActivitySession): number | undefined {
  const counts = Object.values(session.spend?.tokens ?? {}).filter((n): n is number => typeof n === "number");
  const context = session.spend?.contextTokens;
  if (counts.length === 0 && context === undefined) return undefined;
  return counts.reduce((sum, n) => sum + n, 0) + (context ?? 0);
}

function emptySum(): SpendSum {
  return { sessions: 0, costs: [], unpriced: 0 };
}

/** Adds one session, priced through `prices`, into `sum`. */
function addSession(sum: SpendSum, session: ActivitySession, prices: PriceTable): void {
  sum.sessions += 1;
  const tokens = tokensOf(session);
  if (tokens !== undefined) sum.tokens = (sum.tokens ?? 0) + tokens;
  const cost = sessionCost(session, prices);
  if (cost === undefined) sum.unpriced += 1;
  else addCost(sum.costs, cost);
}

function addSum(into: SpendSum, from: SpendSum): void {
  into.sessions += from.sessions;
  if (from.tokens !== undefined) into.tokens = (into.tokens ?? 0) + from.tokens;
  addCosts(into.costs, from.costs);
  into.unpriced += from.unpriced;
}

/**
 * A spend per accepted AC: unknown (`tokensPerAc` absent, `costsPerAc` `[]`)
 * with no AC accepted; none (`tokensPerAc` 0, no cost) over no session.
 */
function perAcOf(sum: SpendSum, acceptedAcs: number | undefined): PerAcFigures {
  const known = acceptedAcs !== undefined && acceptedAcs > 0;
  if (known && sum.sessions === 0) return { tokensPerAc: 0, costsPerAc: [], unpriced: 0 };
  return {
    ...(known && sum.tokens !== undefined ? { tokensPerAc: sum.tokens / acceptedAcs } : {}),
    costsPerAc: divideCosts(sum.costs, known ? acceptedAcs : undefined),
    unpriced: sum.unpriced,
  };
}

function emptyParts(): Record<SpendPart, SpendSum> {
  return { build: emptySum(), check: emptySum(), rework: emptySum(), outside: emptySum() };
}

/** The indices of the scope's CRs, and its spend, from rows read once. */
export function activityRead(input: {
  scope: ActivityScope;
  crs: readonly ActivityEntry[];
  plans: readonly ActivityPlan[];
  sessions: readonly ActivitySession[];
  events: readonly ActivityEventCount[];
  prices: PriceTable;
  by?: ActivityGrouping;
}): ActivityRead {
  const { crs, prices } = input;
  const names = crs.map((entry) => entry.cr);
  const inScope = new Set(names);

  const mergedSet = new Set<string>();
  const fixWorked = new Set<string>();
  for (const plan of input.plans) {
    if (!inScope.has(plan.cr)) continue;
    if (plan.merged) mergedSet.add(plan.cr);
    if (plan.fixCyclesWorked > 0) fixWorked.add(plan.cr);
  }
  const merged = crs.filter((entry) => mergedSet.has(entry.cr));

  // Each CR's spend by part, and the scope's.
  const byCr = new Map<string, Record<SpendPart, SpendSum>>();
  const sessions = input.sessions.filter((session) => inScope.has(session.cr));
  for (const session of sessions) {
    const parts = byCr.get(session.cr) ?? emptyParts();
    addSession(parts[partOf(session)], session, prices);
    byCr.set(session.cr, parts);
  }
  const spendOver = (of: readonly ActivityEntry[]): ScopeSpend => {
    const parts = emptyParts();
    for (const entry of of) {
      const held = byCr.get(entry.cr);
      if (held === undefined) continue;
      for (const part of SPEND_PARTS) addSum(parts[part], held[part]);
    }
    const whole = emptySum();
    for (const part of SPEND_PARTS) addSum(whole, parts[part]);
    return { ...whole, parts };
  };
  const spend = spendOver(crs);

  // ACs delivered: merged CRs carrying both their approved ACs and their ACs met.
  const acsRest = merged.filter((entry) => entry.acs !== undefined && entry.acsMet !== undefined);
  const acsDelivered = {
    ...(acsRest.length > 0
      ? {
          met: acsRest.reduce((sum, entry) => sum + (entry.acsMet ?? 0), 0),
          approved: acsRest.reduce((sum, entry) => sum + (entry.acs ?? 0), 0),
        }
      : {}),
    restsOn: acsRest.length,
    of: merged.length,
    leftOut: merged.filter((entry) => !acsRest.includes(entry)).map((entry) => entry.cr),
  };

  // First-pass yield: merged CRs whose late spec edits were reported.
  const editsRest = merged.filter((entry) => entry.lateSpecEdits !== undefined);
  const firstPassYield = {
    ...(editsRest.length > 0
      ? { firstPass: editsRest.filter((entry) => entry.lateSpecEdits === 0 && !fixWorked.has(entry.cr)).length }
      : {}),
    restsOn: editsRest.length,
    of: merged.length,
    leftOut: merged.filter((entry) => entry.lateSpecEdits === undefined).map((entry) => entry.cr),
  };

  // Spend per accepted AC: merged CRs carrying their ACs met, with a session.
  const spendRest = merged.filter((entry) => entry.acsMet !== undefined && byCr.has(entry.cr));
  const restSpend = spendOver(spendRest);
  const acceptedAcs = spendRest.length > 0 ? spendRest.reduce((sum, entry) => sum + (entry.acsMet ?? 0), 0) : undefined;
  const points = spendRest.every((entry) => entry.points !== undefined)
    ? spendRest.reduce((sum, entry) => sum + (entry.points ?? 0), 0)
    : undefined;
  const spendPerAcceptedAc = {
    ...(acceptedAcs !== undefined ? { acceptedAcs } : {}),
    ...perAcOf(restSpend, acceptedAcs),
    parts: {
      build: perAcOf(restSpend.parts.build, acceptedAcs),
      check: perAcOf(restSpend.parts.check, acceptedAcs),
      rework: perAcOf(restSpend.parts.rework, acceptedAcs),
      outside: perAcOf(restSpend.parts.outside, acceptedAcs),
    },
    costsPerPoint: divideCosts(restSpend.costs, spendRest.length > 0 ? points : undefined),
    pointsLeftOut: spendRest.filter((entry) => entry.points === undefined).map((entry) => entry.cr),
    restsOn: spendRest.length,
    of: merged.length,
    leftOut: merged.filter((entry) => !spendRest.includes(entry)).map((entry) => entry.cr),
  };

  // Events per CR, by the type they were reported with.
  const byType: Record<string, number> = {};
  for (const event of input.events) {
    if (inScope.has(event.cr)) byType[event.type] = (byType[event.type] ?? 0) + event.count;
  }
  const perCr: Record<string, number> = {};
  if (crs.length > 0) for (const [type, count] of Object.entries(byType)) perCr[type] = count / crs.length;
  // A count over no CR is left out: unknown, never 0.
  const overAny = crs.length > 0;

  const byGoal: Record<string, number> = {};
  for (const entry of crs) if (entry.goal !== undefined) byGoal[entry.goal] = (byGoal[entry.goal] ?? 0) + 1;

  const read: ActivityRead = {
    scope: input.scope,
    crs: names,
    merged: merged.map((entry) => entry.cr),
    indices: {
      acsDelivered,
      firstPassYield,
      repairRate: {
        ...(overAny ? { repaired: crs.filter((entry) => (entry.correctedBy ?? []).length > 0).length } : {}),
        restsOn: crs.length,
        of: crs.length,
      },
      spendPerAcceptedAc,
      eventsPerCr: { ...(overAny ? { byType } : {}), perCr, restsOn: crs.length, of: crs.length },
      pointsAgainstAcs: {
        rows: crs.map((entry) => ({
          cr: entry.cr,
          ...(entry.points !== undefined ? { points: entry.points } : {}),
          ...(entry.acs !== undefined ? { acs: entry.acs } : {}),
        })),
        restsOn: crs.filter((entry) => entry.points !== undefined && entry.acs !== undefined).length,
        of: crs.length,
      },
      workByGoal: {
        byGoal,
        ...(overAny ? { noGoal: crs.filter((entry) => entry.goal === undefined).length } : {}),
        restsOn: crs.length,
        of: crs.length,
      },
    },
    spend,
  };
  if (input.by === undefined) return read;

  // Each group holds the scope's sessions; its figures per accepted AC, the
  // sessions of the CRs spend per accepted AC rests on, so they add up to it.
  const grouping = input.by;
  const restCrs = new Set(spendRest.map((entry) => entry.cr));
  const groups = new Map<string | null, { sum: SpendSum; rest: SpendSum }>();
  for (const session of sessions) {
    const key = session[grouping] ?? null;
    const held = groups.get(key) ?? { sum: emptySum(), rest: emptySum() };
    addSession(held.sum, session, prices);
    if (restCrs.has(session.cr)) addSession(held.rest, session, prices);
    groups.set(key, held);
  }
  return {
    ...read,
    by: grouping,
    groups: [...groups].map(([key, { sum, rest }]) => {
      const { unpriced: perAcUnpriced, ...perAc } = perAcOf(rest, acceptedAcs);
      return { key, ...sum, ...perAc, perAcUnpriced };
    }),
  };
}
