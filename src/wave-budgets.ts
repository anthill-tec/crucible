// A wave's budget and the spend the queue read shows against it. The table,
// the SQL and the sums live here; `Store` (src/store.ts) owns the connection
// and the transactions, and the queue route reads the sums.
//
// - `wave_budgets`: the journal of every budget declared on a wave of a
//   release, and of every withdrawal (a row whose `usd` is NULL). A row is
//   never updated; only the project's deletion removes its rows. The budget
//   that stands is the wave's latest row, when that row is a declaration.
// - No sum is stored. A CR's spend is the sum of its sessions' costs, each by
//   the one rule (`sessionCost`, src/session-cost.ts) when it is read, one sum
//   per kind of cost; the sessions that have a dollar cap are read against the
//   sum of those caps, every capped dollar of whatever kind, and a session
//   without one counts in the spend, never in whether it is over. A wave's is
//   the sum over the CRs it holds now, every dollar against its budget.
// - A budget is shown, never enforced: spend past it reads `over`, and nothing
//   is refused or stopped.
import type { Database } from "bun:sqlite";
import type { SessionCostFacts } from "./agent-sessions.ts";
import type { PriceTable } from "./prices.ts";
import { addCost, addCosts, dollarsOf, sessionCost } from "./session-cost.ts";
import type { Cost } from "./session-cost.ts";
import type { QueueEntry } from "./types.ts";

/** A wave's budget as it stands. */
export interface WaveBudget {
  usd: number;
  author: string;
  at: number;
}

/** One row of a wave's budget journal: a declaration, or a withdrawal. */
export type BudgetJournalRow = WaveBudget | { withdrawn: true; author: string; at: number };

/** A CR's or a wave's spend. Unknown is absent, never 0. */
export interface Spend {
  /** Its priced sessions' costs, one sum per kind; `[]` when none is priced. */
  costs: Cost[];
  /** A CR's: the sum of its sessions' dollar caps; absent when none has one. */
  capUsd?: number;
  /** A CR's: its priced capped sessions' costs, one sum per kind; `[]` when none is both. */
  capped?: Cost[];
  sessions: number;
  unpriced: number;
  uncapped: number;
  /** True when every capped dollar exceeds `capUsd` (a CR), or every dollar the budget (a wave). */
  over: boolean;
}

/** One wave of a release, as the queue read gives it. */
export interface WaveRead {
  release: string;
  wave: string;
  budget?: WaveBudget;
  budgetJournal: BudgetJournalRow[];
  spend: Spend;
}

/** A journal row as stored, with the wave it belongs to. */
export interface StoredBudgetRow {
  release: string;
  wave: string;
  usd: number | null;
  author: string;
  at: number;
}

/** A budget's figure: a finite number of US dollars, 0 or more. */
export function isBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function createWaveBudgetsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wave_budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      release TEXT NOT NULL,
      wave TEXT NOT NULL,
      usd REAL,
      author TEXT NOT NULL,
      at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_wave_budgets_project_wave
      ON wave_budgets (project_key, release, wave, id);
  `);
}

/** Every budget row of the project, oldest first: one statement. */
export function budgetRows(db: Database, projectKey: string): StoredBudgetRow[] {
  return db
    .query<StoredBudgetRow, [string]>(
      `SELECT release, wave, usd, author, at FROM wave_budgets WHERE project_key = ? ORDER BY id ASC`,
    )
    .all(projectKey);
}

/** The usd of the wave's latest row: a number for a standing budget, null for none. */
function standingUsd(db: Database, projectKey: string, release: string, wave: string): number | null {
  return (
    db
      .query<{ usd: number | null }, [string, string, string]>(
        `SELECT usd FROM wave_budgets WHERE project_key = ? AND release = ? AND wave = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(projectKey, release, wave)?.usd ?? null
  );
}

/**
 * Declare the wave's budget, or withdraw it with `usd` null. Journals a row
 * only when it changes what stands: the same figure again, or a withdrawal
 * with none standing, writes nothing. Answers whether a row was written.
 */
export function writeBudget(
  db: Database,
  projectKey: string,
  budget: { release: string; wave: string; usd: number | null; author: string; at: number },
): boolean {
  if (standingUsd(db, projectKey, budget.release, budget.wave) === budget.usd) return false;
  db.query(
    `INSERT INTO wave_budgets (project_key, release, wave, usd, author, at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(projectKey, budget.release, budget.wave, budget.usd, budget.author, budget.at);
  return true;
}

/** Remove every budget row of the project: its deletion, and nothing else, does. */
export function deleteProjectWaveBudgets(db: Database, projectKey: string): void {
  db.query(`DELETE FROM wave_budgets WHERE project_key = ?`).run(projectKey);
}

/** A running sum of sessions' costs and caps. */
interface Tally {
  costs: Cost[];
  capUsd?: number;
  capped: Cost[];
  sessions: number;
  unpriced: number;
  uncapped: number;
}

function emptyTally(): Tally {
  return { costs: [], capped: [], sessions: 0, unpriced: 0, uncapped: 0 };
}

function addTally(into: Tally, from: Tally): void {
  addCosts(into.costs, from.costs);
  if (from.capUsd !== undefined) into.capUsd = (into.capUsd ?? 0) + from.capUsd;
  addCosts(into.capped, from.capped);
  into.sessions += from.sessions;
  into.unpriced += from.unpriced;
  into.uncapped += from.uncapped;
}

/** A CR's spend: its capped sessions' cost read against their caps. */
function crSpendOf(tally: Tally): Spend {
  return {
    costs: tally.costs,
    ...(tally.capUsd !== undefined ? { capUsd: tally.capUsd } : {}),
    capped: tally.capped,
    sessions: tally.sessions,
    unpriced: tally.unpriced,
    uncapped: tally.uncapped,
    over: tally.capped.length > 0 && tally.capUsd !== undefined && dollarsOf(tally.capped) > tally.capUsd,
  };
}

/** A wave's spend: its whole cost read against its budget. */
function waveSpendOf(tally: Tally, budget: number | undefined): Spend {
  return {
    costs: tally.costs,
    sessions: tally.sessions,
    unpriced: tally.unpriced,
    uncapped: tally.uncapped,
    over: tally.costs.length > 0 && budget !== undefined && dollarsOf(tally.costs) > budget,
  };
}

/** What a session's cost and cap are read from, whatever it is counted towards. */
type CappedSession = Omit<SessionCostFacts, "cr">;

/** Counts one session into `tally`: its cost by the one rule, and its dollar cap. */
function addSession(tally: Tally, session: CappedSession, prices: PriceTable): void {
  tally.sessions += 1;
  const cost = sessionCost(session, prices);
  if (cost === undefined) tally.unpriced += 1;
  else addCost(tally.costs, cost);
  if (session.capUsd === undefined) tally.uncapped += 1;
  else {
    tally.capUsd = (tally.capUsd ?? 0) + session.capUsd;
    if (cost !== undefined) addCost(tally.capped, cost);
  }
}

/** The spend of any set of sessions, read as a CR's is: their capped sessions' cost against their caps. */
export function sessionsSpend(sessions: readonly CappedSession[], prices: PriceTable): Spend {
  const tally = emptyTally();
  for (const session of sessions) addSession(tally, session, prices);
  return crSpendOf(tally);
}

function waveKey(release: string, wave: string): string {
  return JSON.stringify([release, wave]);
}

/**
 * Each entry with its CR's spend, and each wave of a release that holds a CR
 * or has a budget journalled, with its budget, its journal and its spend.
 * Pure: every session and every journal row is read by the caller once.
 */
export function queueSpend<E extends QueueEntry>(
  entries: readonly E[],
  sessions: readonly SessionCostFacts[],
  journal: readonly StoredBudgetRow[],
  prices: PriceTable,
): { entries: Array<E & { spend: Spend }>; waves: WaveRead[] } {
  const byCr = new Map<string, Tally>();
  for (const session of sessions) {
    const tally = byCr.get(session.cr) ?? emptyTally();
    addSession(tally, session, prices);
    byCr.set(session.cr, tally);
  }

  const waves = new Map<string, { release: string; wave: string; tally: Tally; journal: StoredBudgetRow[] }>();
  const waveOf = (release: string, wave: string): { tally: Tally; journal: StoredBudgetRow[] } => {
    const key = waveKey(release, wave);
    let held = waves.get(key);
    if (held === undefined) {
      held = { release, wave, tally: emptyTally(), journal: [] };
      waves.set(key, held);
    }
    return held;
  };

  const spent = entries.map((entry) => {
    const tally = byCr.get(entry.cr) ?? emptyTally();
    if (entry.release !== undefined) addTally(waveOf(entry.release, entry.wave).tally, tally);
    return { ...entry, spend: crSpendOf(tally) };
  });
  for (const row of journal) waveOf(row.release, row.wave).journal.push(row);

  const read = [...waves.values()].map(({ release, wave, tally, journal: rows }): WaveRead => {
    const latest = rows[rows.length - 1];
    const budget =
      latest !== undefined && latest.usd !== null ? { usd: latest.usd, author: latest.author, at: latest.at } : undefined;
    return {
      release,
      wave,
      ...(budget !== undefined ? { budget } : {}),
      budgetJournal: rows.map((row) =>
        row.usd === null
          ? { withdrawn: true as const, author: row.author, at: row.at }
          : { usd: row.usd, author: row.author, at: row.at },
      ),
      spend: waveSpendOf(tally, budget?.usd),
    };
  });
  return { entries: spent, waves: read };
}
