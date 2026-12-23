// A project's interactions: the records other tools report of who did what,
// kept apart from the board's own facts. The tables, the shapes a report must
// have, and the SQL live here; `Store` (src/store.ts) owns the connection and
// the transactions, and calls these inside them.
//
// - `orchestrator_events`: one row per event an orchestrator reports. Its
//   type is the reporter's own name for it, kept byte for byte; the board
//   attaches no meaning to it. The CR it reads is fixed when it is recorded:
//   the one it named, else its cycle's. A record: retention never reaches
//   this table; only the project's deletion removes its rows.
// - Each read is served by an index: the project's events in time order, and
//   by cycle or by CR in time order. A page's cursor is an event's id, and the
//   page holds the events ordered after it by (at, id), newest first.
import type { Database } from "bun:sqlite";
import { optionalInstant, optionalInteger, optionalText, present, requiredWords, unknownField } from "./report-fields.ts";
import type { Parsed } from "./report-fields.ts";

/** The fields an orchestrator's event has. */
const EVENT_FIELDS = ["projectKey", "type", "reporter", "text", "cycleId", "cr", "at"] as const;

/** An orchestrator's event, validated; its CR is resolved from its cycle by the route. */
export interface OrchestratorEventReport {
  type: string;
  reporter: string;
  text: string;
  cycleId?: number;
  cr?: string;
  at?: number;
}

/** One orchestrator event as the read answers it; a fact never given is absent. */
export interface OrchestratorEvent {
  id: number;
  type: string;
  reporter: string;
  text: string;
  at: number;
  cycleId?: number;
  cr?: string;
}

/** The filters the events read combines: `since` inclusive, `until` exclusive. */
export interface OrchestratorEventFilter {
  cycleId?: number;
  cr?: string;
  since?: number;
  until?: number;
}

/** One page of a project's orchestrator events, and how many the filters match in all. */
export interface OrchestratorEventsPage {
  events: OrchestratorEvent[];
  totalCount: number;
  /** The cursor the next, older page is read from; absent on the last page. */
  next?: string;
}

interface EventRow {
  id: number;
  type: string;
  reporter: string;
  text: string;
  at: number;
  cycle_id: number | null;
  cr: string | null;
}

/** Create the events table in its current shape (the migration step and the base pass alike). */
export function createOrchestratorEventsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS orchestrator_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_key TEXT NOT NULL,
      type TEXT NOT NULL,
      reporter TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      cycle_id INTEGER,
      cr TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_orchestrator_events_project_at
      ON orchestrator_events (project_key, at);

    CREATE INDEX IF NOT EXISTS idx_orchestrator_events_project_cycle
      ON orchestrator_events (project_key, cycle_id, at);

    CREATE INDEX IF NOT EXISTS idx_orchestrator_events_project_cr
      ON orchestrator_events (project_key, cr, at);
  `);
}

/** An event's body, every given fact checked before anything is stored. */
export function parseOrchestratorEvent(body: Record<string, unknown>): Parsed<OrchestratorEventReport> {
  const extra = unknownField(body, EVENT_FIELDS, "", "an orchestrator event");
  if (extra !== null) return extra;
  const type = requiredWords(body, "type");
  if (!type.ok) return type;
  const reporter = requiredWords(body, "reporter");
  if (!reporter.ok) return reporter;
  const text = requiredWords(body, "text");
  if (!text.ok) return text;
  const report: OrchestratorEventReport = { type: type.value, reporter: reporter.value, text: text.value };
  const cycleId = optionalInteger(body, "cycleId", "cycle id");
  if (!cycleId.ok) return cycleId;
  if (cycleId.value !== undefined) report.cycleId = cycleId.value;
  const cr = optionalText(body, "cr");
  if (!cr.ok) return cr;
  if (cr.value !== undefined) report.cr = cr.value;
  const at = optionalInstant(body, "at");
  if (!at.ok) return at;
  if (at.value !== undefined) report.at = at.value;
  return { ok: true, value: report };
}

/** Store one event, its time resolved; answers its id. */
export function insertOrchestratorEvent(
  db: Database,
  projectKey: string,
  report: OrchestratorEventReport & { at: number },
): number {
  return db
    .query<{ id: number }, [string, string, string, string, number, number | null, string | null]>(
      `INSERT INTO orchestrator_events (project_key, type, reporter, text, at, cycle_id, cr)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(projectKey, report.type, report.reporter, report.text, report.at, report.cycleId ?? null, report.cr ?? null)!
    .id;
}

function eventOf(row: EventRow): OrchestratorEvent {
  return {
    id: row.id,
    type: row.type,
    reporter: row.reporter,
    text: row.text,
    at: row.at,
    ...present("cycleId", row.cycle_id),
    ...present("cr", row.cr),
  };
}

/** The columns an event is read over. */
const EVENT_COLUMNS = "id, type, reporter, text, at, cycle_id, cr";

/**
 * The read's statements, literal, one for each way it is asked: by cycle, by
 * CR, by both, or by neither, each seeking the index that serves it. Every
 * statement bounds the time by `since` and `until` and the page by its
 * cursor, all bound: one left out binds the bound that holds every event.
 * Each one's index serves both its seek and its order (the id is every
 * index's tail), so no read sorts.
 */
const EVENT_READS = {
  neither: {
    page: `SELECT ${EVENT_COLUMNS} FROM orchestrator_events
            WHERE project_key = ? AND at >= ? AND at < ? AND (at, id) < (?, ?)
            ORDER BY at DESC, id DESC LIMIT ?`,
    count: `SELECT COUNT(*) AS n FROM orchestrator_events WHERE project_key = ? AND at >= ? AND at < ?`,
  },
  cycle: {
    page: `SELECT ${EVENT_COLUMNS} FROM orchestrator_events
            WHERE project_key = ? AND cycle_id = ? AND at >= ? AND at < ? AND (at, id) < (?, ?)
            ORDER BY at DESC, id DESC LIMIT ?`,
    count: `SELECT COUNT(*) AS n FROM orchestrator_events
             WHERE project_key = ? AND cycle_id = ? AND at >= ? AND at < ?`,
  },
  cr: {
    page: `SELECT ${EVENT_COLUMNS} FROM orchestrator_events
            WHERE project_key = ? AND cr = ? AND at >= ? AND at < ? AND (at, id) < (?, ?)
            ORDER BY at DESC, id DESC LIMIT ?`,
    count: `SELECT COUNT(*) AS n FROM orchestrator_events WHERE project_key = ? AND cr = ? AND at >= ? AND at < ?`,
  },
  both: {
    page: `SELECT ${EVENT_COLUMNS} FROM orchestrator_events
            WHERE project_key = ? AND cycle_id = ? AND cr = ? AND at >= ? AND at < ? AND (at, id) < (?, ?)
            ORDER BY at DESC, id DESC LIMIT ?`,
    count: `SELECT COUNT(*) AS n FROM orchestrator_events
             WHERE project_key = ? AND cycle_id = ? AND cr = ? AND at >= ? AND at < ?`,
  },
} as const;

/** The bound past every instant and every id: what an open time or a first page binds. */
const UNBOUNDED = Number.MAX_SAFE_INTEGER;

/**
 * The project's events under `filter`, ordered after the cursor `before` (the
 * newest when it is null), at most `limit`, newest first by time, a tie the
 * later recorded first. A cursor no page answered reads none.
 */
export function orchestratorEventsPage(
  db: Database,
  projectKey: string,
  filter: OrchestratorEventFilter,
  page: { before: number | null; limit: number },
): OrchestratorEventsPage {
  const way =
    filter.cycleId !== undefined
      ? filter.cr !== undefined
        ? "both"
        : "cycle"
      : filter.cr !== undefined
        ? "cr"
        : "neither";
  const keys: Array<string | number> = [projectKey];
  if (filter.cycleId !== undefined) keys.push(filter.cycleId);
  if (filter.cr !== undefined) keys.push(filter.cr);
  const window = [filter.since ?? 0, filter.until ?? UNBOUNDED];
  const totalCount = db
    .query<{ n: number }, Array<string | number>>(EVENT_READS[way].count)
    .get(...keys, ...window)!.n;
  const cursor =
    page.before === null
      ? { at: UNBOUNDED, id: UNBOUNDED }
      : db
          .query<{ at: number; id: number }, [string, number]>(
            `SELECT at, id FROM orchestrator_events WHERE project_key = ? AND id = ?`,
          )
          .get(projectKey, page.before);
  // One row past the page says whether an older page follows.
  const rows =
    cursor === null
      ? []
      : db
          .query<EventRow, Array<string | number>>(EVENT_READS[way].page)
          .all(...keys, ...window, cursor.at, cursor.id, page.limit + 1);
  const kept = rows.slice(0, page.limit);
  return {
    events: kept.map(eventOf),
    totalCount,
    ...(rows.length > page.limit ? { next: String(kept[kept.length - 1]!.id) } : {}),
  };
}

/** Remove every interaction of the project: its deletion, and nothing else, does. */
export function deleteProjectInteractions(db: Database, projectKey: string): void {
  db.query(`DELETE FROM orchestrator_events WHERE project_key = ?`).run(projectKey);
}
