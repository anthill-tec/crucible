// The indices and a scope's spend, read the way the SCRUM reads them, and the
// fixtures the activity suites share: a board in process whose own
// `crucible.toml` prices acme/flat, CRs planned, worked through their cycles
// by sessions that report spend, closed with their facts, and events.
//
// The wire, as the activity suites pin it:
//
//   GET …/projects/<key>/analytics/activity?cr=<cr>
//   GET …/projects/<key>/analytics/activity?release=<r>&wave=<w>
//   GET …/projects/<key>/analytics/activity?release=<r>
//       each with an optional `&by=role|harness|provider|model`
//
//   One scope at a time, beside the other analytics reads: `cr` alone, or
//   `release` with or without `wave`. A wave's name alone says no release's,
//   so `wave` without `release` is refused 400, as is `cr` beside `release` or
//   `wave`, neither scope given, or a `by` none of the four names. A CR the
//   queue does not hold, or a release or wave no CR was ever planned into,
//   answers 404.
//
//   200 {ok: true, scope, crs, merged, indices, spend, by?, groups?}
//     scope   {cr} | {release, wave} | {release}, as asked;
//     crs     the scope's CRs, as the board's other reads hold them, a voided
//             or superseded CR left out (it is no work delivered);
//     merged  those of them merged.
//     indices — each says how many CRs it rests on (`restsOn`) of how many it
//     could (`of`), and lists by id the ones left out because an input is
//     unknown (`leftOut`). A figure over no CR is absent: unknown, never 0.
//       acsDelivered       {met?, approved?, restsOn, of, leftOut}: over the
//                          merged CRs; one rests on it when it carries both
//                          its approved `acs` and its `acsMet` (its latest
//                          plan's, the figure the board already keeps).
//       firstPassYield     {firstPass?, restsOn, of, leftOut}: over the merged
//                          CRs; one rests on it when its late spec edits were
//                          reported; a first pass is no late edit and no fix
//                          cycle worked, an aborted plan's counting as its
//                          re-filed plan's do, a skipped one not counting.
//       repairRate         {repaired?, restsOn, of}: over every CR of the
//                          scope; repaired is one a CR declares it corrects,
//                          the corrector inside the scope or out of it. Over
//                          no CR (`of` 0) `repaired` is absent: unknown.
//       spendPerAcceptedAc {acceptedAcs?, tokensPerAc?, costsPerAc, unpriced,
//                          parts, costsPerPoint, pointsLeftOut, restsOn, of,
//                          leftOut}: over the merged CRs that carry their
//                          `acsMet` and have a session; `unpriced` counts the
//                          sessions among theirs with no price, the sessions
//                          the cost beside it is summed over;
//                          `parts.build|check|rework|outside` each
//                          `{tokensPerAc?, costsPerAc, unpriced}`, work
//                          outside any cycle per accepted AC beside the other
//                          three. A part with no session among those CRs, ACs
//                          accepted, is none, not unknown: `tokensPerAc` 0,
//                          `costsPerAc` `[]`, `unpriced` 0; one whose sessions
//                          reported no tokens still has `tokensPerAc` absent.
//                          `pointsLeftOut` names the CRs it rests on that
//                          declare no points, cost per point being left out
//                          for want of them. With no AC accepted (0 met) every
//                          figure per accepted AC is unknown: `tokensPerAc`
//                          absent and `costsPerAc` `[]`, never infinite, never
//                          0.
//       eventsPerCr        {byType?, perCr, restsOn, of}: the orchestrator's
//                          events attributed to the scope's CRs, counted by the
//                          type they were reported with, over every CR of it.
//                          Over no CR `byType` is absent: unknown.
//       pointsAgainstAcs   {rows: [{cr, points?, acs?}], restsOn, of}: every
//                          CR of the scope; it rests on those with both.
//       workByGoal         {byGoal: {goal: count}, noGoal?, restsOn, of}:
//                          every CR of the scope. Over no CR `noGoal` is
//                          absent: unknown.
//     spend  {sessions, tokens?, costs, unpriced, parts}: every session of
//            every CR of the scope, an unmerged one's included; `parts` splits
//            it into build (red-green cycles), check (verify), rework (fix)
//            and outside (a session on the CR outside any cycle), each
//            `{sessions, tokens?, costs, unpriced}`.
//     by, groups — only with `by`: the scope's spend grouped by that field of
//            each session, `[{key, sessions, tokens?, costs, unpriced,
//            tokensPerAc?, costsPerAc, perAcUnpriced}]`. `sessions`,
//            `tokens`, `costs` and `unpriced` are all the scope's work; the
//            figures per accepted AC count, as spend per accepted AC does,
//            only the work of the merged CRs it rests on, so the groups'
//            figures per AC add up to its own. `perAcUnpriced` counts the
//            sessions with no price among those the group's cost per AC is
//            summed over.
//            A session that never reported the field is in the group whose
//            `key` is `null` (unknown), apart from one that reported the
//            word "unknown", whose key is that string.
//
//   A spend's figures follow the page's rule (`sumSessionSpend`, public/
//   app-logic.mjs): `tokens` every token count reported, the start-of-session
//   context included, absent when none was; `costs` one sum per kind of cost
//   `{source: "board"|"harness", notional?, usd}`, never added together. How
//   a session is billed is what it said: `notional: true` on a plan,
//   `notional: false` pay-per-token; a board's price for a session that never
//   said carries no `notional` key — neither billed nor notional, unknown —
//   and is summed apart from both. A harness's own figure is
//   `notional: false`. The order is board billed, board notional, board
//   unsaid, then the harness's. A session with neither a board's price nor a
//   harness's figure is counted in `unpriced`. A per-AC or per-point figure
//   divides each kind on its own. No read adds the kinds into one total.
//
// Every board runs in process on a scratch store under the OS temp dir; the
// price file sits in a scratch config dir. Nothing live is touched.
import { expect, setSystemTime } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import type { CycleKind } from "../../src/types.ts";
import { endSession, startedSession } from "./agent-sessions.ts";
import {
  ORCH,
  bootBoard,
  closePlanRoute,
  filePlanOf,
  get,
  moveCycle,
  planCr,
  post,
  seedProject,
  stopAll,
  type Answer,
} from "./cr-declaration-board.ts";
import { restoreServerLimitsFixture, serverConfigDir, writeRaw } from "./server-limits-fixture.ts";

export { ORCH };

/** acme/flat: a dollar per million tokens either way, so a priced session costs its tokens over a million. */
export const ACTIVITY_PRICES = `
[prices.acme."flat"]
input = 1.0
output = 1.0
source = "https://prices.invalid/acme"
as_of = "2026-12-23"
note = "invented for the test"
`;

/** 2026-09-02T09:00:00Z, the instant every fixture starts at. */
export const T0 = Date.UTC(2026, 8, 2, 9, 0, 0);

/** A million tokens. */
export const M = 1_000_000;

export interface CostWire {
  source: "board" | "harness";
  /** Present only when the sessions said how they are billed; a harness's own figure is `false`. */
  notional?: boolean;
  usd: number;
}

export interface SpendSumWire {
  sessions: number;
  tokens?: number;
  costs: CostWire[];
  unpriced: number;
  [key: string]: unknown;
}

export interface ActivityWire {
  ok: boolean;
  scope: Record<string, unknown>;
  crs: string[];
  merged: string[];
  indices: Record<string, Record<string, unknown>>;
  spend: SpendSumWire & { parts: Record<string, SpendSumWire> };
  by?: string;
  groups?: Array<
    SpendSumWire & { key: string | null; tokensPerAc?: number; costsPerAc: CostWire[]; perAcUnpriced?: number }
  >;
  [key: string]: unknown;
}

export interface Board {
  h: BoardHandle;
  key: string;
}

/** A board whose own file prices acme/flat, with a project, its orchestrator, and each release proposed. */
export async function activityBoard(name: string, releases: string[]): Promise<Board> {
  writeRaw(serverConfigDir(), ACTIVITY_PRICES);
  setSystemTime(new Date(T0));
  const h = bootBoard();
  const key = await seedProject(h, name, releases);
  return { h, key };
}

/** Every board stopped, scratch dirs removed, the clock and the environment restored. */
export function stopActivityBoards(): void {
  stopAll();
  restoreServerLimitsFixture();
}

/** `cr-plan` that must be accepted; `fields` carries release, wave, points, acs, goal, corrects. */
export async function planned(b: Board, cr: string, fields: Record<string, unknown>): Promise<void> {
  const answer = await planCr(b.h, b.key, cr, fields);
  expect(answer.status, `cr-plan ${cr}: ${JSON.stringify(answer.body)}`).toBe(200);
}

/** What a session reports: its role and attribution beside its spend. */
export interface SessionSpec {
  role: string;
  harness?: string;
  provider?: string;
  model?: string;
  billing?: "plan" | "pay-per-token";
  /** Input tokens; output is reported as 0 whenever input is given. */
  input?: number;
  contextTokens?: number;
  /** The harness's own cost, in US dollars. */
  costUsd?: number;
  cap?: { costUsd?: number };
  /** Ends the session reporting its ACs met (a VERIFY's). */
  acsMet?: number;
}

let agentSeq = 0;

/** Starts a session bound to `cycleId`, or to `cr` outside any cycle, reporting `spec`'s spend; answers its id. */
export async function spentSession(
  b: Board,
  binding: { cycleId: number } | { cr: string },
  spec: SessionSpec,
): Promise<string> {
  agentSeq += 1;
  const spend: Record<string, unknown> = {};
  if (spec.input !== undefined) spend.tokens = { input: spec.input, output: 0 };
  if (spec.contextTokens !== undefined) spend.contextTokens = spec.contextTokens;
  if (spec.costUsd !== undefined) spend.costUsd = spec.costUsd;
  const id = await startedSession(b.h, {
    projectKey: b.key,
    agentId: `activity-${spec.role.toLowerCase()}-${agentSeq}`,
    role: spec.role,
    ...binding,
    ...(spec.harness !== undefined ? { harness: spec.harness } : {}),
    ...(spec.provider !== undefined ? { provider: spec.provider } : {}),
    ...(spec.model !== undefined ? { model: spec.model } : {}),
    ...(spec.billing !== undefined ? { billing: spec.billing } : {}),
    ...(Object.keys(spend).length > 0 ? { spend } : {}),
    ...(spec.cap !== undefined ? { cap: spec.cap } : {}),
  });
  if (spec.acsMet !== undefined) {
    const ended = await endSession(b.h, {
      projectKey: b.key,
      session: id,
      endState: "done",
      endedAt: Date.now(),
      acsMet: spec.acsMet,
    });
    expect(ended.status, `session end: ${JSON.stringify(ended.body)}`).toBe(200);
  }
  return id;
}

/** acme/flat, said to be billed pay-per-token (unless `more` says otherwise): the board's billed price, `millions` dollars. */
export function flat(role: string, millions: number, more: Partial<SessionSpec> = {}): SessionSpec {
  return { role, provider: "acme", model: "flat", input: millions * M, billing: "pay-per-token", ...more };
}

/** acme/flat, its billing never said: the board's price, `millions` dollars, neither billed nor notional. */
export function unsaidFlat(role: string, millions: number, more: Partial<SessionSpec> = {}): SessionSpec {
  return { role, provider: "acme", model: "flat", input: millions * M, ...more };
}

/** One cycle of a plan: its kind, the sessions worked in it, and whether it is skipped instead. */
export interface CycleSpec {
  kind: CycleKind;
  sessions?: SessionSpec[];
  skip?: boolean;
}

const SKIP = { reason: "not needed", cause: "spec-design" as const, specRef: "spec section 3" };

/**
 * Files a plan for `cr` of `cycles`, and works each in order: activated, its
 * sessions started while it is active, then done (or skipped instead).
 * Answers the plan's id and its cycles' ids.
 */
export async function workedPlan(b: Board, cr: string, cycles: CycleSpec[]): Promise<{ planId: number; cycleIds: number[] }> {
  const filed = filePlanOf(
    b.h,
    b.key,
    cr,
    cycles.map((cycle) => cycle.kind),
  );
  for (const [index, cycle] of cycles.entries()) {
    const cycleId = filed.cycleIds[index]!;
    if (cycle.skip === true) {
      const skipped = b.h.store.transitionCycle(b.key, filed.planId, cycleId, "skipped", SKIP);
      if ("error" in skipped) throw new Error(`fixture: skip refused: ${skipped.error}`);
      continue;
    }
    moveCycle(b.h, b.key, filed.planId, cycleId, "active");
    for (const session of cycle.sessions ?? []) await spentSession(b, { cycleId }, session);
    moveCycle(b.h, b.key, filed.planId, cycleId, "done");
  }
  return filed;
}

/** Closes the plan merged, with its late spec edits when given. */
export async function mergedPlan(b: Board, planId: number, commit: string, lateSpecEdits?: number): Promise<void> {
  const closed = await closePlanRoute(b.h, b.key, planId, {
    merge: { commit },
    ...(lateSpecEdits !== undefined ? { lateSpecEdits } : {}),
  });
  expect(closed.status, `cr-close: ${JSON.stringify(closed.body)}`).toBe(200);
}

/** An orchestrator event of `type`, attributed to `cr` when given. */
export async function event(b: Board, type: string, cr?: string): Promise<void> {
  const res = await post(b.h, "/api/v2/orchestrator-events", {
    projectKey: b.key,
    type,
    reporter: ORCH,
    text: `${type} on ${cr ?? "the project"}`,
    ...(cr !== undefined ? { cr } : {}),
  });
  expect(res.status, `event: ${JSON.stringify(res.body)}`).toBe(201);
}

/** Voids `cr` through the route. */
export async function voided(b: Board, cr: string): Promise<void> {
  const res = await post(b.h, `/api/v2/projects/${b.key}/queue/${cr}/void`, { agentId: ORCH, reason: "not happening" });
  expect(res.status, `void ${cr}: ${JSON.stringify(res.body)}`).toBe(200);
}

/** Supersedes `cr` by `by` through the route. */
export async function superseded(b: Board, cr: string, by: string): Promise<void> {
  const res = await post(b.h, `/api/v2/projects/${b.key}/queue/${cr}/supersede`, { agentId: ORCH, by });
  expect(res.status, `supersede ${cr}: ${JSON.stringify(res.body)}`).toBe(200);
}

/** The raw answer of the activity read under `query`. */
export function activityRaw(b: Board, query: string): Promise<Answer> {
  return get(b.h, `/api/v2/projects/${b.key}/analytics/activity?${query}`);
}

/** The activity read under `query`, which must answer 200. */
export async function activity(b: Board, query: string): Promise<ActivityWire> {
  const answer = await activityRaw(b, query);
  expect(answer.status, `activity?${query}: ${JSON.stringify(answer.body)}`).toBe(200);
  expect(answer.body.ok).toBe(true);
  return answer.body as unknown as ActivityWire;
}

/** One index of a read, which it must carry. */
export function indexOf(read: ActivityWire, name: string): Record<string, unknown> {
  const index = read.indices?.[name];
  expect(index, `the read carries the ${name} index: ${JSON.stringify(read.indices)}`).toBeDefined();
  return index!;
}

/** A cost of `usd` of one kind, its dollars compared to nine places (an asymmetric matcher, typed as the cost it matches). */
function costMatching(source: CostWire["source"], isNotional: boolean | undefined, usd: number): CostWire {
  const close = expect.closeTo(usd, 9) as unknown as number;
  return isNotional === undefined ? { source, usd: close } : { source, notional: isNotional, usd: close };
}

/** A board-billed cost of `usd`. */
export function billed(usd: number): CostWire {
  return costMatching("board", false, usd);
}

/** A board-notional cost of `usd`. */
export function notional(usd: number): CostWire {
  return costMatching("board", true, usd);
}

/**
 * The board's price of `usd` for sessions that never said how they are
 * billed: no `notional` key. Compare it with `toEqual`, never inside
 * `toMatchObject`, whose subset match would let a `notional` key through.
 */
export function unsaid(usd: number): CostWire {
  return costMatching("board", undefined, usd);
}

/** The harness's own cost of `usd`. */
export function harnessCost(usd: number): CostWire {
  return costMatching("harness", false, usd);
}
