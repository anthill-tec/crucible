// A wave's budget and the spend the queue read shows against it. The table,
// the SQL and the sums live here; `Store` (src/store.ts) owns the connection
// and the transactions, and the queue route reads the sums.
//
// - `wave_budgets`: the journal of every budget declared on a wave of a
//   release, and of every withdrawal (a row whose `usd` is NULL). A row is
//   never updated; only the project's deletion removes its rows. The budget
//   that stands is the wave's latest row, when that row is a declaration.
// - No sum is stored. A CR's spend is the sum of its sessions' costs, derived
//   when it is read through the price table; the sessions that have a dollar
//   cap are read against the sum of those caps, and a session without one
//   counts in the spend, never in whether it is over. A wave's is the sum
//   over the CRs it holds now, against its budget.
// - A budget is shown, never enforced: spend past it reads `over`, and nothing
//   is refused or stopped.
import type { Database } from "bun:sqlite";
import type { SessionCostFacts } from "./agent-sessions.ts";
import { deriveCost } from "./prices.ts";
import type { PriceTable } from "./prices.ts";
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
  /** The sum of its priced sessions' derived costs; absent when none is priced. */
  usd?: number;
  /** A CR's: the sum of its sessions' dollar caps; absent when none has one. */
  capUsd?: number;
  /** A CR's: the sum of its priced capped sessions' costs; absent when none is both. */
  cappedUsd?: number;
  sessions: number;
  unpriced: number;
  uncapped: number;
  /** True when `cappedUsd` exceeds `capUsd` (a CR), or `usd` the budget (a wave). */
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
  usd?: number;
  capUsd?: number;
  cappedUsd?: number;
  sessions: number;
  unpriced: number;
  uncapped: number;
}

function emptyTally(): Tally {
  return { sessions: 0, unpriced: 0, uncapped: 0 };
}

function addTally(into: Tally, from: Tally): void {
  if (from.usd !== undefined) into.usd = (into.usd ?? 0) + from.usd;
  if (from.capUsd !== undefined) into.capUsd = (into.capUsd ?? 0) + from.capUsd;
  if (from.cappedUsd !== undefined) into.cappedUsd = (into.cappedUsd ?? 0) + from.cappedUsd;
  into.sessions += from.sessions;
  into.unpriced += from.unpriced;
  into.uncapped += from.uncapped;
}

/** A CR's spend: its capped sessions' cost read against their caps. */
function crSpendOf(tally: Tally): Spend {
  return {
    ...(tally.usd !== undefined ? { usd: tally.usd } : {}),
    ...(tally.capUsd !== undefined ? { capUsd: tally.capUsd } : {}),
    ...(tally.cappedUsd !== undefined ? { cappedUsd: tally.cappedUsd } : {}),
    sessions: tally.sessions,
    unpriced: tally.unpriced,
    uncapped: tally.uncapped,
    over: tally.cappedUsd !== undefined && tally.capUsd !== undefined && tally.cappedUsd > tally.capUsd,
  };
}

/** A wave's spend: its whole cost read against its budget. */
function waveSpendOf(tally: Tally, budget: number | undefined): Spend {
  return {
    ...(tally.usd !== undefined ? { usd: tally.usd } : {}),
    sessions: tally.sessions,
    unpriced: tally.unpriced,
    uncapped: tally.uncapped,
    over: tally.usd !== undefined && budget !== undefined && tally.usd > budget,
  };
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
    tally.sessions += 1;
    const cost = deriveCost(session, prices);
    if (cost === undefined) tally.unpriced += 1;
    else tally.usd = (tally.usd ?? 0) + cost.usd;
    if (session.capUsd === undefined) tally.uncapped += 1;
    else {
      tally.capUsd = (tally.capUsd ?? 0) + session.capUsd;
      if (cost !== undefined) tally.cappedUsd = (tally.cappedUsd ?? 0) + cost.usd;
    }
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
