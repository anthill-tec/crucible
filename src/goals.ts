// A project's goals: each with its id, its promise in one sentence and what
// belongs under it. The rules of the texts and of a write, the tables and the
// SQL live here; `Store` (src/store.ts) owns the connection, the transactions
// and the live feed, and the goals route (src/v2.ts) reads and writes through
// it.
//
// - `project_goals`: each goal of a project as it stands, one row per id, in
//   the order first registered. A withdrawn goal keeps its row, marked.
// - `project_goal_journal`: every change, the goal as it became, whole, with
//   its author and time. A row is never updated; only the project's deletion
//   removes the rows of either table.
// - An id is compared as it is written: `At-a-glance` is another goal than
//   `at-a-glance`. A CR's goal is never refused or changed by any of this.
import type { Database } from "bun:sqlite";

/** A goal as it stands. */
export interface Goal {
  id: string;
  promise: string;
  under?: string;
  withdrawn?: true;
  author: string;
  at: number;
}

/** One row of a goal's journal: the goal as that change left it, whole. */
export type GoalJournalRow = Omit<Goal, "id">;

/** A write the route has checked: a registration or change, or a withdrawal. */
export type GoalWrite =
  | { goal: string; promise?: string; under?: string }
  | { goal: string; withdraw: true };

/** What a write did: changed or not, or why it could not be made. */
export type GoalWriteOutcome =
  | { changed: boolean; goal: Goal }
  | { refused: "promise-required" | "not-registered" };

/** A write's refusal by field: the field and why. */
export interface GoalFieldRefusal {
  field: string;
  error: string;
}

const MAX_ID = 100;
const MAX_PROMISE = 200;
const MAX_UNDER = 400;

/** The fields a goals write takes. */
const WRITE_FIELDS: ReadonlySet<string> = new Set(["agentId", "goal", "promise", "under", "withdraw"]);

// U+0000–U+001F and U+007F.
const CONTROL = /[\u0000-\u001F\u007F]/u;
const BLANKS = /^\s*$/u;
// The breaks of a line besides CR and LF, which are control characters.
const LINE_BREAK = /[\u0085\u2028\u2029]/u;

function codePoints(text: string): number {
  return [...text].length;
}

/** The one rule of a goal's texts: 1 to `max` code points, not all blanks, with no control character, taken as written. */
function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && !BLANKS.test(value) && codePoints(value) <= max && !CONTROL.test(value);
}

/** Such a text on one line. */
function isLine(value: unknown, max: number): value is string {
  return isText(value, max) && !LINE_BREAK.test(value);
}

/** A goal's id: text of 1 to 100 characters, not all blanks, with no control character. */
export function isGoalId(value: unknown): value is string {
  return isText(value, MAX_ID);
}

/** A goal's promise: one line of 1 to 200 code points. */
export function isPromise(value: unknown): value is string {
  return isLine(value, MAX_PROMISE);
}

/** What belongs under a goal: one line of 1 to 400 code points. */
export function isUnder(value: unknown): value is string {
  return isLine(value, MAX_UNDER);
}

/** The shape of a goals write, every rule checked before anything is read or written. */
export function parseGoalWrite(body: Record<string, unknown>): GoalWrite | GoalFieldRefusal {
  const unknown = Object.keys(body).find((field) => !WRITE_FIELDS.has(field));
  if (unknown !== undefined) {
    return { field: unknown, error: `\`${unknown}\` is not a field of a goal — it takes goal, promise, under and withdraw` };
  }
  if (!isGoalId(body.goal)) {
    return {
      field: "goal",
      error: `\`goal\` must be the goal's id: text of 1 to ${MAX_ID} characters, not all blanks, with no control character`,
    };
  }
  const goal = body.goal;
  if (body.withdraw !== undefined) {
    if (body.withdraw !== true) return { field: "withdraw", error: "`withdraw` must be true, or left out" };
    if (body.promise !== undefined || body.under !== undefined) {
      return { field: "withdraw", error: "`withdraw` stands alone: a goal is withdrawn, or its promise and under are written" };
    }
    return { goal, withdraw: true };
  }
  if (body.promise !== undefined && !isPromise(body.promise)) {
    return { field: "promise", error: `\`promise\` must be one line of 1 to ${MAX_PROMISE} characters, not all blanks, with no control character` };
  }
  if (body.under !== undefined && !isUnder(body.under)) {
    return { field: "under", error: `\`under\` must be one line of 1 to ${MAX_UNDER} characters, not all blanks, with no control character` };
  }
  return {
    goal,
    ...(body.promise !== undefined ? { promise: body.promise } : {}),
    ...(body.under !== undefined ? { under: body.under } : {}),
  };
}

export function createGoalsTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      goal TEXT NOT NULL,
      promise TEXT NOT NULL,
      under TEXT,
      withdrawn INTEGER NOT NULL DEFAULT 0,
      author TEXT NOT NULL,
      at INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_goals_project_goal
      ON project_goals (project_key, goal);

    CREATE TABLE IF NOT EXISTS project_goal_journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      goal TEXT NOT NULL,
      promise TEXT NOT NULL,
      under TEXT,
      withdrawn INTEGER NOT NULL DEFAULT 0,
      author TEXT NOT NULL,
      at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_project_goal_journal_project_goal
      ON project_goal_journal (project_key, goal, id);
  `);
}

/** The tables and indexes `createGoalsTables` makes. */
export const GOALS_TABLES = ["project_goals", "project_goal_journal"] as const;
export const GOALS_INDEXES = ["idx_project_goals_project_goal", "idx_project_goal_journal_project_goal"] as const;

interface StoredGoal {
  goal: string;
  promise: string;
  under: string | null;
  withdrawn: number;
  author: string;
  at: number;
}

function journalRowOf(row: Omit<StoredGoal, "goal">): GoalJournalRow {
  return {
    promise: row.promise,
    ...(row.under !== null ? { under: row.under } : {}),
    ...(row.withdrawn === 1 ? { withdrawn: true as const } : {}),
    author: row.author,
    at: row.at,
  };
}

function goalOf(row: StoredGoal): Goal {
  return { id: row.goal, ...journalRowOf(row) };
}

/** Every goal of the project, withdrawn ones too, in the order first registered. */
export function goalRows(db: Database, projectKey: string): Goal[] {
  return db
    .query<StoredGoal, [string]>(
      `SELECT goal, promise, under, withdrawn, author, at FROM project_goals WHERE project_key = ? ORDER BY id ASC`,
    )
    .all(projectKey)
    .map(goalOf);
}

/** One goal of the project as it stands, or undefined when never registered. */
export function goalRow(db: Database, projectKey: string, id: string): Goal | undefined {
  const row = db
    .query<StoredGoal, [string, string]>(
      `SELECT goal, promise, under, withdrawn, author, at FROM project_goals WHERE project_key = ? AND goal = ?`,
    )
    .get(projectKey, id);
  return row === null ? undefined : goalOf(row);
}

/** One goal's journal, in the order written, newest last. */
export function goalJournal(db: Database, projectKey: string, id: string): GoalJournalRow[] {
  return db
    .query<Omit<StoredGoal, "goal">, [string, string]>(
      `SELECT promise, under, withdrawn, author, at FROM project_goal_journal
        WHERE project_key = ? AND goal = ? ORDER BY id ASC`,
    )
    .all(projectKey, id)
    .map(journalRowOf);
}

/**
 * Register, change or withdraw a goal, journalled whole with its author and
 * time. A write that leaves the goal as it stands writes nothing. Answers the
 * goal and whether it changed, or why it could not be made.
 */
export function writeGoal(
  db: Database,
  projectKey: string,
  write: GoalWrite,
  author: string,
  at: number,
): GoalWriteOutcome {
  const held = goalRow(db, projectKey, write.goal);
  let next: { promise: string; under: string | null; withdrawn: number };
  if ("withdraw" in write) {
    if (held === undefined) return { refused: "not-registered" };
    next = { promise: held.promise, under: held.under ?? null, withdrawn: 1 };
  } else {
    const promise = write.promise ?? held?.promise;
    if (promise === undefined) return { refused: "promise-required" };
    next = { promise, under: write.under ?? held?.under ?? null, withdrawn: 0 };
  }
  if (
    held !== undefined &&
    held.promise === next.promise &&
    (held.under ?? null) === next.under &&
    (held.withdrawn === true ? 1 : 0) === next.withdrawn
  ) {
    return { changed: false, goal: held };
  }
  if (held === undefined) {
    db.query(
      `INSERT INTO project_goals (project_key, goal, promise, under, withdrawn, author, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(projectKey, write.goal, next.promise, next.under, next.withdrawn, author, at);
  } else {
    db.query(
      `UPDATE project_goals SET promise = ?, under = ?, withdrawn = ?, author = ?, at = ? WHERE project_key = ? AND goal = ?`,
    ).run(next.promise, next.under, next.withdrawn, author, at, projectKey, write.goal);
  }
  db.query(
    `INSERT INTO project_goal_journal (project_key, goal, promise, under, withdrawn, author, at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(projectKey, write.goal, next.promise, next.under, next.withdrawn, author, at);
  return { changed: true, goal: goalOf({ goal: write.goal, ...next, author, at }) };
}

/** Remove every goal and journal row of the project: its deletion, and nothing else, does. */
export function deleteProjectGoals(db: Database, projectKey: string): void {
  db.query(`DELETE FROM project_goals WHERE project_key = ?`).run(projectKey);
  db.query(`DELETE FROM project_goal_journal WHERE project_key = ?`).run(projectKey);
}
