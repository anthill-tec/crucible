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
// - `sandesh_messages`: one row per message Sandesh carries, board-level, kept
//   once as sent and keyed by its `(store, id)`; it holds the fields the
//   contract names and no other. `sandesh_message_projects` indexes it by
//   each Sandesh project it names, in time order: a project's messages are
//   read through it, however many other projects have. Which board project a
//   Sandesh project is, is worked out from the metadata when read, and never
//   stored. A record: neither retention nor any project's deletion reaches
//   these tables.
import type { Database } from "bun:sqlite";
import {
  got,
  optionalInstant,
  optionalInteger,
  optionalText,
  present,
  REPORT_CLOCK_SKEW_MS,
  requiredWords,
  unknownField,
} from "./report-fields.ts";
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

/** A read's window in time, epoch milliseconds: `since` inclusive, `until` exclusive. */
export interface TimeWindow {
  since?: number;
  until?: number;
}

/** The filters the events read combines: `since` inclusive, `until` exclusive. */
export interface OrchestratorEventFilter extends TimeWindow {
  cycleId?: number;
  cr?: string;
}

/** One page of a project's orchestrator events, and how many the filters match in all. */
export interface OrchestratorEventsPage {
  events: OrchestratorEvent[];
  totalCount: number;
  /** The cursor the next, older page is read from; absent on the last page. */
  next?: string;
}

/** One orchestrator event's row as stored. */
export interface EventRow {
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

/** How many events of each type each of the CRs named has: one statement, seeking each CR's events alone. */
export function eventCountsByCr(
  db: Database,
  projectKey: string,
  crs: readonly string[],
): Array<{ cr: string; type: string; count: number }> {
  return db
    .query<{ cr: string; type: string; count: number }, [string, string]>(
      `SELECT cr, type, COUNT(*) AS count FROM orchestrator_events
        WHERE project_key = ? AND cr IN (SELECT value FROM json_each(?))
        GROUP BY cr, type`,
    )
    .all(projectKey, JSON.stringify(crs));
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

/** A stored orchestrator event as the reads answer it. */
export function eventOf(row: EventRow): OrchestratorEvent {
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

/** The window's bounds as a statement binds them, an open side bound past every instant. */
function windowBounds(window: TimeWindow): [number, number] {
  return [window.since ?? -UNBOUNDED, window.until ?? UNBOUNDED];
}

/**
 * A page cut from `rows`, read one past `limit`: the row past it says an older
 * page follows, and `next` is the cursor of the last row kept.
 */
function pageCut<R, T>(
  rows: R[],
  limit: number,
  read: (row: R) => T,
  cursor: (row: R) => number,
): { items: T[]; next?: string } {
  const kept = rows.slice(0, limit);
  return {
    items: kept.map(read),
    ...(rows.length > limit ? { next: String(cursor(kept[kept.length - 1]!)) } : {}),
  };
}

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
  const window = windowBounds(filter);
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
  const { items, next } = pageCut(rows, page.limit, eventOf, (row) => row.id);
  return { events: items, totalCount, ...(next !== undefined ? { next } : {}) };
}

// ── Sandesh's messages ──────────────────────────────────────────────────────

/** The kinds a message may be of. */
const MESSAGE_KINDS = ["request", "directive", "fyi", "reply"] as const;

/** The roles a recipient may have. */
const RECIPIENT_ROLES = ["to", "cc"] as const;

/** A time as Sandesh writes it: UTC, to the second. */
const SENT_AT_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// A message is never deleted, so what one keeps is bounded. Characters are
// counted as code points.
/** The most characters a message's subject holds. */
export const MESSAGE_SUBJECT_MAX = 1_000;
/** The most recipients a message names. */
export const MESSAGE_RECIPIENTS_MAX = 100;
/** The most characters each other text a message keeps holds: its store, and each party's address and project. */
export const MESSAGE_TEXT_MAX = 500;

/** A party of a message as sent: an address and the Sandesh project it is of. */
export interface SandeshParty {
  address: string;
  project: string;
}

/** A recipient as sent. */
export interface SandeshRecipient extends SandeshParty {
  role: (typeof RECIPIENT_ROLES)[number];
}

/** A message Sandesh reported, validated; only the fields its contract names. */
export interface SandeshMessageReport {
  store: string;
  id: number;
  inReplyTo?: number;
  /** As sent. */
  sentAt: string;
  /** `sentAt` in epoch milliseconds: what the reads filter and order by. */
  sentMs: number;
  kind?: (typeof MESSAGE_KINDS)[number];
  subject: string;
  from: SandeshParty;
  recipients: SandeshRecipient[];
}

/** A party as a project reads it: mapped through the board's metadata when read. */
export interface MessageParty {
  address: string;
  project: string;
  role?: string;
  external: boolean;
  projectKey?: string;
  orchestrator?: string;
}

/** A message as a project reads it; a fact never given is absent. */
export interface SandeshMessage {
  store: string;
  id: number;
  inReplyTo?: number;
  sentAt: string;
  kind?: string;
  subject: string;
  from: MessageParty;
  recipients: MessageParty[];
}

/** One page of a project's messages, and how many the window matches in all. */
export interface SandeshMessagesPage {
  messages: SandeshMessage[];
  totalCount: number;
  /** The cursor the next, older page is read from; absent on the last page. */
  next?: string;
}

interface MessageRow {
  seq: number;
  store: string;
  id: number;
  in_reply_to: number | null;
  sent_at: string;
  kind: string | null;
  subject: string;
  from_address: string;
  from_project: string;
  recipients: string;
}

/** Create the messages table and its index by project (the migration step and the base pass alike). */
export function createSandeshMessagesTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sandesh_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      store TEXT NOT NULL,
      id INTEGER NOT NULL,
      in_reply_to INTEGER,
      sent_at TEXT NOT NULL,
      sent_ms INTEGER NOT NULL,
      kind TEXT,
      subject TEXT NOT NULL,
      from_address TEXT NOT NULL,
      from_project TEXT NOT NULL,
      recipients TEXT NOT NULL,
      UNIQUE (store, id)
    );

    CREATE TABLE IF NOT EXISTS sandesh_message_projects (
      project TEXT NOT NULL,
      sent_ms INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      PRIMARY KEY (project, sent_ms, seq)
    ) WITHOUT ROWID;
  `);
  createSandeshReplyIndex(db);
}

/** The index a message's answers are found by: those of its own store that name it. */
export const SANDESH_REPLY_INDEX = "idx_sandesh_messages_store_reply";

/** Create the index of the messages by what they answer, in their own store. */
export function createSandeshReplyIndex(db: Database): void {
  db.exec("CREATE INDEX IF NOT EXISTS idx_sandesh_messages_store_reply ON sandesh_messages (store, in_reply_to)");
}

/** A field holding a whole number above 0, or absent when `required` is false. */
function positiveWhole(body: Record<string, unknown>, field: string, required: boolean): Parsed<number | undefined> {
  const value = body[field];
  if (value === undefined && !required) return { ok: true, value: undefined };
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    return { ok: false, error: `${field} must be a whole number above 0 (got ${got(value)})` };
  }
  return { ok: true, value };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A required text field holding more than blanks and at most `max` characters; kept as given. */
function boundedWords(body: Record<string, unknown>, field: string, max: number): Parsed<string> {
  const parsed = requiredWords(body, field);
  if (!parsed.ok) return parsed;
  const length = [...parsed.value].length;
  if (length > max) {
    return { ok: false, error: `${field} holds at most ${max} characters (got ${length})` };
  }
  return parsed;
}

/** A party at `path` (`from`, `recipients[1]`): an object with an address and a project. */
function partyOf(value: unknown, path: string): Parsed<SandeshParty> {
  if (!isObject(value)) return { ok: false, error: `${path} must be an object {address, project} (got ${got(value)})` };
  const address = boundedWords(value, "address", MESSAGE_TEXT_MAX);
  if (!address.ok) return { ok: false, error: `${path}.${address.error}` };
  const project = boundedWords(value, "project", MESSAGE_TEXT_MAX);
  if (!project.ok) return { ok: false, error: `${path}.${project.error}` };
  return { ok: true, value: { address: address.value, project: project.value } };
}

/**
 * `sentAt`: a real UTC instant written to the second, no further ahead of the
 * board's clock than any reported time may be; answers it in epoch milliseconds.
 */
function sentAtOf(value: unknown): Parsed<number> {
  const ms = typeof value === "string" && SENT_AT_SHAPE.test(value) ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString() !== (value as string).replace(/Z$/, ".000Z")) {
    return { ok: false, error: `sentAt must be a UTC time to the second, as 2026-12-19T03:22:56Z (got ${got(value)})` };
  }
  const now = Date.now();
  if (ms > now + REPORT_CLOCK_SKEW_MS) {
    return {
      ok: false,
      error:
        `sentAt ${value as string} is more than ${REPORT_CLOCK_SKEW_MS / 60_000} minutes ahead of the board's clock ` +
        `(${new Date(now).toISOString()}); send it on a clock within that of the board's`,
    };
  }
  return { ok: true, value: ms };
}

/**
 * A Sandesh message, every field the contract names checked before anything
 * is stored. A field it doesn't name is passed over: kept nowhere.
 */
export function parseSandeshMessage(body: Record<string, unknown>): Parsed<SandeshMessageReport> {
  if (body.version !== 1) return { ok: false, error: `version must be 1 (got ${got(body.version)})` };
  const store = boundedWords(body, "store", MESSAGE_TEXT_MAX);
  if (!store.ok) return store;
  const id = positiveWhole(body, "id", true);
  if (!id.ok) return id;
  const inReplyTo = positiveWhole(body, "inReplyTo", false);
  if (!inReplyTo.ok) return inReplyTo;
  const sentMs = sentAtOf(body.sentAt);
  if (!sentMs.ok) return sentMs;
  const kind = body.kind;
  if (kind !== undefined && !MESSAGE_KINDS.includes(kind as (typeof MESSAGE_KINDS)[number])) {
    return { ok: false, error: `kind must be one of ${MESSAGE_KINDS.join(", ")} (got ${got(kind)})` };
  }
  const subject = boundedWords(body, "subject", MESSAGE_SUBJECT_MAX);
  if (!subject.ok) return subject;
  const from = partyOf(body.from, "from");
  if (!from.ok) return from;
  const recipients = recipientsOf(body.recipients);
  if (!recipients.ok) return recipients;
  return {
    ok: true,
    value: {
      store: store.value,
      id: id.value!,
      ...(inReplyTo.value !== undefined ? { inReplyTo: inReplyTo.value } : {}),
      sentAt: body.sentAt as string,
      sentMs: sentMs.value,
      ...(kind !== undefined ? { kind: kind as SandeshMessageReport["kind"] } : {}),
      subject: subject.value,
      from: from.value,
      recipients: recipients.value,
    },
  };
}

/** `recipients`: a list of one to the most a message names, each a party with a role. */
function recipientsOf(raw: unknown): Parsed<SandeshRecipient[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: `recipients must be a list of at least one {address, project, role} (got ${got(raw)})` };
  }
  if (raw.length > MESSAGE_RECIPIENTS_MAX) {
    return { ok: false, error: `recipients holds at most ${MESSAGE_RECIPIENTS_MAX} recipients (got ${raw.length})` };
  }
  const recipients: SandeshRecipient[] = [];
  for (const [index, entry] of raw.entries()) {
    const path = `recipients[${index}]`;
    const party = partyOf(entry, path);
    if (!party.ok) return party;
    const role = (entry as Record<string, unknown>).role;
    if (!RECIPIENT_ROLES.includes(role as SandeshRecipient["role"])) {
      return { ok: false, error: `${path}.role must be one of ${RECIPIENT_ROLES.join(", ")} (got ${got(role)})` };
    }
    recipients.push({ ...party.value, role: role as SandeshRecipient["role"] });
  }
  return { ok: true, value: recipients };
}

/** The Sandesh projects a message names, each once, the sender's first. */
export function projectsNamed(message: { from: SandeshParty; recipients: SandeshParty[] }): string[] {
  return [...new Set([message.from.project, ...message.recipients.map((party) => party.project)])];
}

/**
 * File a message, and index it by each Sandesh project it names. A repeat of
 * its `(store, id)` adds nothing, the first standing whole: answers whether it
 * was filed. The caller holds the transaction.
 */
export function insertSandeshMessage(db: Database, message: SandeshMessageReport): boolean {
  const filed = db
    .query<
      { seq: number },
      [string, number, number | null, string, number, string | null, string, string, string, string]
    >(
      `INSERT INTO sandesh_messages
         (store, id, in_reply_to, sent_at, sent_ms, kind, subject, from_address, from_project, recipients)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (store, id) DO NOTHING RETURNING seq`,
    )
    .get(
      message.store,
      message.id,
      message.inReplyTo ?? null,
      message.sentAt,
      message.sentMs,
      message.kind ?? null,
      message.subject,
      message.from.address,
      message.from.project,
      JSON.stringify(message.recipients.map(({ address, project, role }) => ({ address, project, role }))),
    );
  if (filed === null) return false;
  const index = db.query(`INSERT INTO sandesh_message_projects (project, sent_ms, seq) VALUES (?, ?, ?)`);
  for (const project of projectsNamed(message)) index.run(project, message.sentMs, filed.seq);
  return true;
}

/** A board project a Sandesh project maps to, by its metadata. */
export interface MappedProject {
  key: string;
  address: string | null;
  orchestrator: string | null;
}

/**
 * The board projects each of `names` maps to, by `SANDESH_PROJECT` as written,
 * in the order they were added: one read of the metadata for them all.
 */
export function sandeshMapping(db: Database, names: string[]): Map<string, MappedProject[]> {
  const mapping = new Map<string, MappedProject[]>();
  if (names.length === 0) return mapping;
  const rows = db
    .query<{ project: string; key: string; address: string | null; orchestrator: string | null }, [string]>(
      `SELECT sp.meta_value AS project, sp.project_key AS key, ad.meta_value AS address, wo.meta_value AS orchestrator
         FROM project_metadata sp
         JOIN projects p ON p.key = sp.project_key
         LEFT JOIN project_metadata ad ON ad.project_key = sp.project_key AND ad.meta_key = 'SANDESH_ADDRESS'
         LEFT JOIN project_metadata wo ON wo.project_key = sp.project_key AND wo.meta_key = 'WORKFLOW_ORCHESTRATOR'
        WHERE sp.meta_key = 'SANDESH_PROJECT' AND sp.meta_value IN (SELECT value FROM json_each(?))
        ORDER BY p.created_at, p.rowid`,
    )
    .all(JSON.stringify(names));
  for (const row of rows) {
    const mapped = mapping.get(row.project) ?? [];
    mapped.push({ key: row.key, address: row.address, orchestrator: row.orchestrator });
    mapping.set(row.project, mapped);
  }
  return mapping;
}

/**
 * A party as `readerKey` reads it. Of a Sandesh project two board projects
 * name, it is the reader's own when the reader is one of them, else the one
 * added first; its orchestrator shows at that project's own address.
 */
export function partyRead(
  party: SandeshParty & { role?: string },
  mapping: Map<string, MappedProject[]>,
  readerKey: string,
): MessageParty {
  const base = { address: party.address, project: party.project, ...(party.role !== undefined ? { role: party.role } : {}) };
  const candidates = mapping.get(party.project);
  if (candidates === undefined) return { ...base, external: true };
  const mapped = candidates.find((candidate) => candidate.key === readerKey) ?? candidates[0]!;
  return {
    ...base,
    external: false,
    projectKey: mapped.key,
    ...(mapped.address === party.address ? present("orchestrator", mapped.orchestrator) : {}),
  };
}

/**
 * The messages naming the reader's `SANDESH_PROJECT`, in `window` (against
 * when each was sent), ordered after the cursor `before` (the newest when it
 * is null), at most `limit`, newest first, a tie the later recorded first.
 * A reader with no `SANDESH_PROJECT` reads none; so does a cursor no page
 * of its answered. Each party is mapped by one read of the metadata.
 */
export function sandeshMessagesPage(
  db: Database,
  readerKey: string,
  window: TimeWindow,
  page: { before: number | null; limit: number },
): SandeshMessagesPage {
  const own = db
    .query<{ meta_value: string }, [string]>(
      `SELECT meta_value FROM project_metadata WHERE project_key = ? AND meta_key = 'SANDESH_PROJECT'`,
    )
    .get(readerKey);
  if (own === null) return { messages: [], totalCount: 0 };
  const bounds = windowBounds(window);
  const totalCount = db
    .query<{ n: number }, [string, number, number]>(
      `SELECT COUNT(*) AS n FROM sandesh_message_projects WHERE project = ? AND sent_ms >= ? AND sent_ms < ?`,
    )
    .get(own.meta_value, ...bounds)!.n;
  const cursor =
    page.before === null
      ? { sent_ms: UNBOUNDED, seq: UNBOUNDED }
      : db
          .query<{ sent_ms: number; seq: number }, [string, number, number]>(
            `SELECT sent_ms, seq FROM sandesh_message_projects
              WHERE project = ? AND sent_ms = (SELECT sent_ms FROM sandesh_messages WHERE seq = ?) AND seq = ?`,
          )
          .get(own.meta_value, page.before, page.before);
  // One row past the page says whether an older page follows.
  const rows =
    cursor === null
      ? []
      : db
          .query<MessageRow, [string, number, number, number, number, number]>(
            `SELECT m.seq, m.store, m.id, m.in_reply_to, m.sent_at, m.kind, m.subject,
                    m.from_address, m.from_project, m.recipients
               FROM sandesh_message_projects p JOIN sandesh_messages m ON m.seq = p.seq
              WHERE p.project = ? AND p.sent_ms >= ? AND p.sent_ms < ? AND (p.sent_ms, p.seq) < (?, ?)
              ORDER BY p.sent_ms DESC, p.seq DESC LIMIT ?`,
          )
          .all(own.meta_value, ...bounds, cursor.sent_ms, cursor.seq, page.limit + 1);
  const kept = rows.slice(0, page.limit);
  const sent = kept.map((row) => ({
    row,
    from: { address: row.from_address, project: row.from_project },
    recipients: JSON.parse(row.recipients) as SandeshRecipient[],
  }));
  const mapping = sandeshMapping(db, [...new Set(sent.flatMap((message) => projectsNamed(message)))]);
  const read = new Map(
    sent.map(({ row, from, recipients }) => [
      row.seq,
      {
        store: row.store,
        id: row.id,
        ...present("inReplyTo", row.in_reply_to),
        sentAt: row.sent_at,
        ...present("kind", row.kind),
        subject: row.subject,
        from: partyRead(from, mapping, readerKey),
        recipients: recipients.map((party) => partyRead(party, mapping, readerKey)),
      },
    ]),
  );
  const { items, next } = pageCut(rows, page.limit, (row) => read.get(row.seq)!, (row) => row.seq);
  return { messages: items, totalCount, ...(next !== undefined ? { next } : {}) };
}

/** Remove every interaction of the project: its deletion, and nothing else, does. */
export function deleteProjectInteractions(db: Database, projectKey: string): void {
  db.query(`DELETE FROM orchestrator_events WHERE project_key = ?`).run(projectKey);
}
