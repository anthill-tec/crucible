// A project's goals, registered, changed, withdrawn and read the way an
// orchestrator and any reader drive them, and the reads the goals suites share.
//
// The wire, as these suites pin it:
//
//   POST …/projects/<key>/goals {agentId, goal, promise?, under?}
//        registers a goal or changes it. `promise` (one line, 1–200 code
//        points) is required the first time and may be left out after;
//        `under` (one line, 1–400 code points) may be left out and stays as
//        held. A field given as it stands changes nothing.
//   POST …/projects/<key>/goals {agentId, goal, withdraw: true}
//        withdraws a registered goal; it keeps its promise and what is under it.
//        Both answer 200 {ok: true, changed, goal: GoalWire}.
//
//   GET  …/projects/<key>/goals → {ok, goals: GoalWire[], undescribed: string[]}
//        every registered goal, withdrawn ones too, in the order first
//        registered; `undescribed` the ids CRs of the queue name that nobody
//        registered.
//   GET  …/projects/<key>/goals/<id> → {ok, goal: GoalWire, journal: GoalJournalRow[]}
//        one goal and its journal, newest last; a goal only named by a CR
//        answers `{id}` alone and an empty journal; any other id is 404.
//
// Registering, changing and withdrawing are an orchestrator's, under its own
// live registered id, by the one rule `cr-plan` has. A refusal is `{ok: false,
// error}`; a refusal of a field names the field in its `error`.
import { expect } from "bun:test";
import { getJson, postJson, send } from "./run-stream-harness.ts";
import type { Answer } from "./run-stream-harness.ts";
import { ORCH } from "./wave-budgets.ts";
import type { Board } from "./wave-budgets.ts";

/** A goal as the board answers it. */
export interface GoalWire {
  id: string;
  promise?: string;
  under?: string;
  withdrawn?: true;
  author?: string;
  at?: number;
  [key: string]: unknown;
}

/** One row of a goal's journal: the goal as that change left it, whole. */
export interface GoalJournalRow {
  promise?: string;
  under?: string;
  withdrawn?: true;
  author: string;
  at: number;
  [key: string]: unknown;
}

export interface GoalsRead {
  goals: GoalWire[];
  undescribed: string[];
}

export interface GoalRead {
  goal: GoalWire;
  journal: GoalJournalRow[];
}

function goalsRoute(b: Board): string {
  return `/api/v2/projects/${b.key}/goals`;
}

/** One goals POST; the body's fields beside `agentId` are sent as given. */
export function postGoal(b: Board, fields: Record<string, unknown>, agentId: string | undefined = ORCH): Promise<Answer> {
  return postJson(b.h, goalsRoute(b), agentId === undefined ? fields : { agentId, ...fields });
}

/** A goals POST that must be accepted: 200, ok. */
export async function postedGoal(b: Board, fields: Record<string, unknown>, agentId = ORCH): Promise<Answer> {
  const res = await postGoal(b, fields, agentId);
  expect(res.status, `POST goals ${JSON.stringify(fields)}: ${JSON.stringify(res.body)}`).toBe(200);
  expect(res.body.ok).toBe(true);
  return res;
}

/** The answer's goal. */
export function answeredGoal(res: Answer): GoalWire {
  expect(typeof res.body.goal, `the answer carries its goal: ${JSON.stringify(res.body)}`).toBe("object");
  return res.body.goal as GoalWire;
}

/** `GET …/goals`, which must answer. */
export async function readGoals(b: Board): Promise<GoalsRead> {
  const body = await getJson(b.h, goalsRoute(b));
  expect(body.ok).toBe(true);
  expect(Array.isArray(body.goals), `the read carries goals[]: ${JSON.stringify(body)}`).toBe(true);
  expect(Array.isArray(body.undescribed), `the read carries undescribed[]: ${JSON.stringify(body)}`).toBe(true);
  return body as unknown as GoalsRead;
}

/** `GET …/goals/<id>`, answered raw. */
export async function readGoalRaw(b: Board, id: string): Promise<Answer> {
  const res = await send(b.h, `${goalsRoute(b)}/${encodeURIComponent(id)}`);
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsed: text };
  }
  return { status: res.status, body };
}

/** `GET …/goals/<id>`, which must answer 200. */
export async function readGoal(b: Board, id: string): Promise<GoalRead> {
  const res = await readGoalRaw(b, id);
  expect(res.status, `GET goals/${id}: ${JSON.stringify(res.body)}`).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(Array.isArray(res.body.journal), `the read carries its journal: ${JSON.stringify(res.body)}`).toBe(true);
  return res.body as unknown as GoalRead;
}

/** The goal `id` of the list, which must be there exactly once. */
export function goalOf(read: GoalsRead, id: string): GoalWire {
  const found = read.goals.filter((goal) => goal.id === id);
  expect(found.length, `exactly one goal ${id} in ${JSON.stringify(read.goals)}`).toBe(1);
  return found[0]!;
}

/** Plan `cr` into `release`/`wave` naming `goal`, which `cr-plan` must accept. */
export async function planNaming(b: Board, cr: string, goal: string, release = "1.1.0", wave = "13"): Promise<Answer> {
  const res = await postJson(b.h, `/api/v2/projects/${b.key}/queue/plan`, {
    agentId: ORCH,
    cr,
    release,
    wave,
    title: `${cr} title`,
    points: 3,
    goal,
  });
  expect(res.status, `plan ${cr} naming ${goal}: ${JSON.stringify(res.body)}`).toBe(200);
  return res;
}

/** A refusal: the status, `ok: false`, and an `error` that names `field` when given. */
export function expectRefused(res: Answer, status: number, field?: string): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.ok).toBe(false);
  expect(typeof res.body.error, `a refusal carries its error: ${JSON.stringify(res.body)}`).toBe("string");
  if (field !== undefined) expect(String(res.body.error)).toContain(field);
}

/** `n` code points of `unit`, one code point each. */
export function codePoints(unit: string, n: number): string {
  expect([...unit].length).toBe(1);
  return unit.repeat(n);
}
