// A provider plan's quota, reported the way a project's dispatcher reports it,
// and the board-wide read the quota suites share.
//
// The wire, as these suites pin it:
//
//   POST /api/v2/quota {projectKey, agentId, provider, plan,
//        windows: [{name, usedPercent, resetsAt}]}      → 201 {ok: true, …}
//        `quota`, the client verb: a plan's windows as the dispatcher read
//        them. `usedPercent` is the share of the window used, in percent, 0 or
//        more; `resetsAt` is when the window resets, epoch milliseconds. The
//        board stamps the report with its own clock. Every report is kept.
//
//   GET  /api/v2/quota → 200 {ok, plans: [PlanWire]}
//        Board-wide: no project key. One PlanWire per (provider, plan),
//        whichever projects reported it, with:
//        - `reportedAt` and `projectKey`: when it was last reported, and by
//          which project;
//        - `windows[]`: each window as last reported, `resetsAt` always, and
//          `usedPercent` and `shares` only while the window has not reset
//          since (past its reset both are unknown, so absent);
//        - `shares` (SharesWire): the window's figure split by project, an
//          estimate and marked `estimate: true`. `projects[]` holds each
//          project's part as `{projectKey, usedPercent}`, `outside` the part
//          outside the tracked projects, and `unpriced` how many sessions it
//          could not weigh because they could not be priced. The parts add up
//          to the window's `usedPercent`.
//
//   POST /api/v2/sessions/start {…, plan?}: the plan a session uses, a
//        non-empty text, read back as `plan` on the session's reads.
//
// A report is announced on the store's change stream as kind `quota`, with no
// project: every live page hears it, whichever project it shows.
import { expect } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { getJson, postJson, send } from "./run-stream-harness.ts";
import type { Answer } from "./run-stream-harness.ts";
import { addProject, startedSession, reportSpend } from "./agent-sessions.ts";

export const QUOTA_ROUTE = "/api/v2/quota";

/** The dispatcher each project registers and reports quota as. */
export const DISPATCHER = "dispatcher-1";

/** acme/flat: a dollar per million tokens, either way, so a session's cost is its tokens over a million. */
export { FLAT_PRICES } from "./wave-budgets.ts";

export interface WindowReport {
  name: string;
  usedPercent: number;
  resetsAt: number;
}

export interface ShareWire {
  projectKey: string;
  usedPercent: number;
  [key: string]: unknown;
}

export interface SharesWire {
  estimate: boolean;
  projects: ShareWire[];
  outside: number;
  unpriced: number;
  [key: string]: unknown;
}

export interface WindowWire {
  name: string;
  usedPercent?: number;
  resetsAt: number;
  shares?: SharesWire;
  [key: string]: unknown;
}

export interface PlanWire {
  provider: string;
  plan: string;
  reportedAt: number;
  projectKey: string;
  windows: WindowWire[];
  [key: string]: unknown;
}

/** A project added straight to the store, with the dispatcher registered on it. */
export async function quotaProject(h: BoardHandle, name: string): Promise<string> {
  const key = addProject(h, name);
  const registered = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId: DISPATCHER, role: "ORCHESTRATOR" });
  expect(registered.status, `register ${DISPATCHER} on ${name}: ${JSON.stringify(registered.body)}`).toBe(200);
  return key;
}

/** One quota report, the body sent as given. */
export function postQuota(h: BoardHandle, body: Record<string, unknown>): Promise<Answer> {
  return postJson(h, QUOTA_ROUTE, body);
}

/** A report of `provider`/`plan`'s windows by `projectKey`'s dispatcher, which must be accepted. */
export async function reportQuota(
  h: BoardHandle,
  projectKey: string,
  provider: string,
  plan: string,
  windows: WindowReport[],
): Promise<Answer> {
  const res = await postQuota(h, { projectKey, agentId: DISPATCHER, provider, plan, windows });
  expect(res.status, `quota ${provider}/${plan}: ${JSON.stringify(res.body)}`).toBe(201);
  expect(res.body.ok).toBe(true);
  return res;
}

/** The status and body of the board-wide quota read, whatever they are. */
export async function readQuotaRaw(h: BoardHandle): Promise<Answer> {
  const res = await send(h, QUOTA_ROUTE);
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsed: text };
  }
  return { status: res.status, body };
}

/** Every plan the board holds, read board-wide. */
export async function readPlans(h: BoardHandle): Promise<PlanWire[]> {
  const body = await getJson(h, QUOTA_ROUTE);
  expect(body.ok).toBe(true);
  expect(Array.isArray(body.plans), `the quota read carries plans[]: ${JSON.stringify(body)}`).toBe(true);
  return body.plans as PlanWire[];
}

/** The plan `provider`/`plan`, which must be read exactly once. */
export function planOf(plans: PlanWire[], provider: string, plan: string): PlanWire {
  const found = plans.filter((entry) => entry.provider === provider && entry.plan === plan);
  expect(found.length, `exactly one plan ${provider}/${plan} in ${JSON.stringify(plans)}`).toBe(1);
  return found[0]!;
}

/** The window `name` of a plan, which must be read exactly once. */
export function windowOf(plan: PlanWire, name: string): WindowWire {
  expect(Array.isArray(plan.windows), `the plan carries windows[]: ${JSON.stringify(plan)}`).toBe(true);
  const found = plan.windows.filter((entry) => entry.name === name);
  expect(found.length, `exactly one window ${name} in ${JSON.stringify(plan.windows)}`).toBe(1);
  return found[0]!;
}

/** The window's shares, which must be there and marked an estimate. */
export function sharesOf(window: WindowWire): SharesWire {
  expect(window.shares, `window ${window.name} carries its shares: ${JSON.stringify(window)}`).toBeDefined();
  const shares = window.shares!;
  expect(shares.estimate).toBe(true);
  expect(Array.isArray(shares.projects), `shares carry projects[]: ${JSON.stringify(shares)}`).toBe(true);
  expect(typeof shares.outside, `shares carry outside: ${JSON.stringify(shares)}`).toBe("number");
  return shares;
}

/** A project's part of the shares; a project not listed has none. */
export function partOf(shares: SharesWire, projectKey: string): number {
  const found = shares.projects.filter((entry) => entry.projectKey === projectKey);
  expect(found.length, `at most one part for ${projectKey} in ${JSON.stringify(shares.projects)}`).toBeLessThanOrEqual(1);
  return found[0]?.usedPercent ?? 0;
}

/** The projects with a part above nothing, sorted. */
export function projectsWithAPart(shares: SharesWire): string[] {
  return shares.projects
    .filter((entry) => entry.usedPercent > 1e-9)
    .map((entry) => entry.projectKey)
    .sort();
}

/** The parts add up to the window's figure, and none is negative. */
export function expectPartsAddUp(window: WindowWire): void {
  const shares = sharesOf(window);
  expect(typeof window.usedPercent).toBe("number");
  const parts = [...shares.projects.map((entry) => entry.usedPercent), shares.outside];
  for (const part of parts) expect(part, `no part is negative: ${JSON.stringify(shares)}`).toBeGreaterThanOrEqual(0);
  expect(parts.reduce((sum, part) => sum + part, 0)).toBeCloseTo(window.usedPercent!, 9);
}

let agentSeq = 0;

/**
 * A session in `projectKey` on acme/flat, billed on a plan, which has spent
 * `usd` so far (its tokens over a million); `plan` names its plan when given.
 * Answers its id.
 */
export function planSession(
  h: BoardHandle,
  projectKey: string,
  usd: number,
  fields: Record<string, unknown> = {},
): Promise<string> {
  agentSeq += 1;
  return startedSession(h, {
    projectKey,
    agentId: `planned-${agentSeq}`,
    role: "GREEN",
    provider: "acme",
    model: "flat",
    billing: "plan",
    spend: { tokens: { input: Math.round(usd * 1_000_000), output: 0 } },
    ...fields,
  });
}

/** A session on a plan the table cannot price: a model it does not hold. */
export function unpricedPlanSession(h: BoardHandle, projectKey: string, plan: string): Promise<string> {
  agentSeq += 1;
  return startedSession(h, {
    projectKey,
    agentId: `unpriced-${agentSeq}`,
    role: "GREEN",
    provider: "acme",
    model: "no-such-model",
    billing: "plan",
    plan,
    spend: { tokens: { input: 1_000_000, output: 1_000_000 } },
  });
}

/** Report that the session has now spent `usd` in all (its running total). */
export async function spentInAll(h: BoardHandle, projectKey: string, session: string, usd: number): Promise<void> {
  const res = await reportSpend(h, {
    projectKey,
    session,
    spend: { tokens: { input: Math.round(usd * 1_000_000), output: 0 } },
  });
  expect(res.status, `spend: ${JSON.stringify(res.body)}`).toBe(200);
}
