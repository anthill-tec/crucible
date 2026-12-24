// Wave budgets and spend, driven the way an orchestrator and a dispatcher
// drive them, and the reads the budget and spend suites share.
//
// The wire, as these suites pin it:
//
//   POST …/projects/<key>/queue/sequence {agentId, release, wave, crs?, budget?}
//        `wave-sequence --release <r> --wave <w> --budget <dollars>`, with or
//        without `crs`. `budget` is a number of US dollars, 0 or more; `null`
//        withdraws the wave's budget; absent leaves it as it is. A call carries
//        `crs`, `budget` or both.
//
//   GET  …/projects/<key>/queue → {ok, entries, tracks, waves}
//        - each entry carries its CR's `spend` (SpendWire): the sum of its
//          sessions' derived costs read against the sum of their dollar caps;
//        - `waves[]` holds one WaveWire per wave of a release that holds a CR
//          or has a budget journalled: its `budget` (absent when none stands),
//          its `budgetJournal` (every declaration and withdrawal, oldest first)
//          and its `spend`, the sum over the CRs it holds now, read against
//          its budget.
//
// A sum is never shown as the whole when a session in it is unpriced: `usd`
// is the priced part and `unpriced` counts the rest. Unknown is absent, never
// 0: no session, or none priced, carries no `usd`; no session with a dollar
// cap carries no `capUsd`. A CR's spend carries `cappedUsd` beside `usd`: the
// cost of its priced sessions that have a dollar cap, absent when none is.
// `over` is true when a wave's spend exceeds its budget, or when a CR's capped
// sessions cost more than their caps (`cappedUsd` > `capUsd`): a session
// without a cap counts in `usd`, never in whether the CR is over. `over` never
// refuses, stops or hides anything.
import { expect } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { getJson, postJson } from "./run-stream-harness.ts";
import type { Answer } from "./run-stream-harness.ts";
import { addProject, startedSession } from "./agent-sessions.ts";
import { bootInProcess, serverConfigDir, writeRaw } from "./server-limits-fixture.ts";

export const ORCH = "orchestrator-1";
export const ORCH_2 = "orchestrator-2";

/** A price invented for these suites: a dollar per million tokens, either way, so a session's cost is its tokens over a million. */
export const FLAT_PRICES = `
[prices.acme."flat"]
input = 1.0
output = 1.0
source = "https://prices.invalid/acme"
as_of = "2026-12-23"
note = "invented for the test"
`;

/** A CR's or a wave's spend, as the queue read carries it. */
export interface SpendWire {
  /** The sum of its priced sessions' derived costs, in US dollars; absent when none is priced. */
  usd?: number;
  /** A CR's: the sum of its sessions' dollar caps; absent when none has one. */
  capUsd?: number;
  /** A CR's: the sum of the derived costs of its priced sessions that have a dollar cap; absent when none is. */
  cappedUsd?: number;
  /** How many sessions the sum is over. */
  sessions?: number;
  /** How many of them it could not price. */
  unpriced?: number;
  /** How many of them it found without a dollar cap. */
  uncapped?: number;
  /** True when a CR's capped sessions cost more than their caps, or a wave's spend exceeds its budget. */
  over?: boolean;
  [key: string]: unknown;
}

/** A wave's budget as it stands. */
export interface BudgetWire {
  usd: number;
  author: string;
  at: number;
  [key: string]: unknown;
}

/** One row of a wave's budget journal: a declaration, or a withdrawal. */
export type BudgetJournalRow =
  | { usd: number; author: string; at: number; withdrawn?: undefined }
  | { withdrawn: true; author: string; at: number; usd?: undefined };

export interface WaveWire {
  release: string;
  wave: string;
  budget?: BudgetWire;
  budgetJournal: BudgetJournalRow[];
  spend?: SpendWire;
  [key: string]: unknown;
}

export interface EntryWire {
  cr: string;
  wave: string;
  release?: string;
  seq: number;
  points?: number;
  spend?: SpendWire;
  [key: string]: unknown;
}

export interface QueueRead {
  entries: EntryWire[];
  waves: WaveWire[];
}

export interface Board {
  h: BoardHandle;
  key: string;
}

/** A board in process whose own `crucible.toml` prices acme/flat, with a project and two orchestrators registered. */
export async function budgetBoard(name = "budget-subject"): Promise<Board> {
  writeRaw(serverConfigDir(), FLAT_PRICES);
  const h = bootInProcess();
  const key = addProject(h, name);
  for (const agentId of [ORCH, ORCH_2]) {
    const registered = await postJson(h, "/api/v2/agents/register", { projectKey: key, agentId, role: "ORCHESTRATOR" });
    expect(registered.status, `register ${agentId}: ${JSON.stringify(registered.body)}`).toBe(200);
  }
  return { h, key };
}

export async function propose(b: Board, label: string): Promise<void> {
  const res = await postJson(b.h, `/api/v2/projects/${b.key}/release-proposals`, {
    agentId: ORCH,
    label,
    targetAt: 1_798_761_600,
  });
  expect(res.status, `propose ${label}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
}

/** Plan `cr` into `release`/`wave`, which must be accepted. */
export async function plan(b: Board, cr: string, release: string, wave: string, points = 3): Promise<void> {
  const res = await postJson(b.h, `/api/v2/projects/${b.key}/queue/plan`, {
    agentId: ORCH,
    cr,
    release,
    wave,
    title: `${cr} title`,
    points,
  });
  expect(res.status, `plan ${cr}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
}

/** One `wave-sequence` call; the body's fields beside `agentId` are sent as given. */
export function sequence(b: Board, fields: Record<string, unknown>, agentId = ORCH): Promise<Answer> {
  return postJson(b.h, `/api/v2/projects/${b.key}/queue/sequence`, { agentId, ...fields });
}

/** A `wave-sequence` call that must be accepted. */
export async function sequenced(b: Board, fields: Record<string, unknown>, agentId = ORCH): Promise<Answer> {
  const res = await sequence(b, fields, agentId);
  expect(res.status, `wave-sequence ${JSON.stringify(fields)}: ${JSON.stringify(res.body)}`).toBe(200);
  expect(res.body.ok).toBe(true);
  return res;
}

/** The queue read's entries alone, for a test whose subject is not the waves. */
export async function readEntries(b: Board): Promise<Pick<QueueRead, "entries">> {
  const body = await getJson(b.h, `/api/v2/projects/${b.key}/queue`);
  expect(body.ok).toBe(true);
  expect(Array.isArray(body.entries)).toBe(true);
  return { entries: body.entries as EntryWire[] };
}

export async function readQueue(b: Board): Promise<QueueRead> {
  const body = await getJson(b.h, `/api/v2/projects/${b.key}/queue`);
  expect(body.ok).toBe(true);
  expect(Array.isArray(body.waves), `the queue read carries waves[]: ${JSON.stringify(body)}`).toBe(true);
  return body as unknown as QueueRead;
}

/** The wave `release`/`wave` as the queue read gives it, which must be there. */
export function waveOf(q: QueueRead, release: string, wave: string): WaveWire {
  const found = q.waves.filter((w) => w.release === release && w.wave === wave);
  expect(found.length, `exactly one wave ${release}/${wave} in ${JSON.stringify(q.waves)}`).toBe(1);
  return found[0]!;
}

export function entryOf(q: Pick<QueueRead, "entries">, cr: string): EntryWire {
  const found = q.entries.find((e) => e.cr === cr);
  expect(found, `the queue holds ${cr}`).toBeDefined();
  return found!;
}

/** A CR's spend, which the entry must carry. */
export function spendOf(q: Pick<QueueRead, "entries">, cr: string): SpendWire {
  const entry = entryOf(q, cr);
  expect(entry.spend, `${cr} carries its spend: ${JSON.stringify(entry)}`).toBeDefined();
  return entry.spend!;
}

let agentSeq = 0;

/** A session on `cr` whose derived cost is `usd` (acme/flat), with `fields` (a cap, say) beside it. Answers its id. */
export function pricedSession(b: Board, cr: string, usd: number, fields: Record<string, unknown> = {}): Promise<string> {
  agentSeq += 1;
  return startedSession(b.h, {
    projectKey: b.key,
    agentId: `spender-${agentSeq}`,
    role: "GREEN",
    cr,
    provider: "acme",
    model: "flat",
    spend: { tokens: { input: Math.round(usd * 1_000_000), output: 0 } },
    ...fields,
  });
}

/** A session on `cr` the table cannot price: a model it does not hold. */
export function unpricedSession(b: Board, cr: string, fields: Record<string, unknown> = {}): Promise<string> {
  agentSeq += 1;
  return startedSession(b.h, {
    projectKey: b.key,
    agentId: `unpriced-${agentSeq}`,
    role: "GREEN",
    cr,
    provider: "acme",
    model: "no-such-model",
    spend: { tokens: { input: 1_000_000, output: 1_000_000 } },
    ...fields,
  });
}
