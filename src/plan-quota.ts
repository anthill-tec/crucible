// A provider plan's quota, as a project's dispatcher reports it, and each
// window's figure split by project. The tables, the report's shape, the SQL
// and the split live here; `Store` (src/store.ts) owns the connection and the
// transactions, and the quota routes read and write through it.
//
// - `quota_reports`: every report, with the project and agent that sent it and
//   the board's time. A record: a project's deletion keeps the reports it sent.
// - `quota_plans`: one row per provider and plan, naming its last report, so
//   the board-wide read finds every plan without reading every report.
// - `quota_windows`: each window of each report, as reported, with the report
//   its current window began at (the plan's first report of it, or the first
//   after a reset) and the report of it before.
// - `quota_marks`: what the shares are weighed from, kept as reported facts.
//   At each report, every session on the plan's provider whose spend moved
//   since its last mark gets one: its tokens now and at its last mark, its
//   model and the plan its start named. No cost is stored: a mark is priced
//   when it is read, so a changed price changes a share as it changes a
//   session's cost.
//
// A window's shares are an estimate. What it grew by between two reports goes
// to the projects whose sessions on the plan spent in between, by their cost;
// growth with none is outside the tracked projects, as is what was used before
// the plan's first report and the part of a project since deleted. A window
// that reset starts again from nothing. A figure that falls without a reset
// scales every part down alike. The parts add up to the figure.
import type { Database } from "bun:sqlite";
import { deriveCost } from "./prices.ts";
import type { PriceTable } from "./prices.ts";
import type { SessionTokens } from "./agent-sessions.ts";
import { got, isCount, requiredWords, unknownField } from "./report-fields.ts";
import type { Parsed } from "./report-fields.ts";

/** One window of a plan, as reported. */
export interface QuotaWindow {
  name: string;
  usedPercent: number;
  resetsAt: number;
}

/** A report's facts, validated. */
export interface QuotaReport {
  agentId: string;
  provider: string;
  plan: string;
  windows: QuotaWindow[];
}

/** One project's part of a window's figure. */
export interface QuotaShare {
  projectKey: string;
  usedPercent: number;
}

/** A window's figure split by project: an estimate. */
export interface QuotaShares {
  estimate: true;
  projects: QuotaShare[];
  outside: number;
  unpriced: number;
}

/** A window as the read gives it: past its reset, its figure and shares are unknown, so absent. */
export interface QuotaWindowRead {
  name: string;
  usedPercent?: number;
  resetsAt: number;
  shares?: QuotaShares;
}

/** A plan as the read gives it. */
export interface QuotaPlanRead {
  provider: string;
  plan: string;
  reportedAt: number;
  projectKey: string;
  windows: QuotaWindowRead[];
}

const REPORT_FIELDS = ["projectKey", "agentId", "provider", "plan", "windows"] as const;
const WINDOW_FIELDS = ["name", "usedPercent", "resetsAt"] as const;

/** The token categories a mark holds: the spend's category and the columns of its value now and at the last mark. */
const MARK_CATEGORIES = [
  { name: "input", now: "tokens_input", prior: "prior_input" },
  { name: "output", now: "tokens_output", prior: "prior_output" },
  { name: "cacheRead", now: "tokens_cache_read", prior: "prior_cache_read" },
  { name: "cacheCreation", now: "tokens_cache_creation", prior: "prior_cache_creation" },
] as const;

type TokenColumn = (typeof MARK_CATEGORIES)[number]["now"];
type PriorColumn = (typeof MARK_CATEGORIES)[number]["prior"];

export function createQuotaTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quota_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      project_key TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      reported_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quota_plans (
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      last_report_id INTEGER NOT NULL,
      PRIMARY KEY (provider, plan)
    );

    CREATE TABLE IF NOT EXISTS quota_windows (
      report_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      used_percent REAL NOT NULL,
      resets_at INTEGER NOT NULL,
      began_report_id INTEGER NOT NULL,
      prior_report_id INTEGER,
      PRIMARY KEY (report_id, name)
    );

    CREATE INDEX IF NOT EXISTS idx_quota_windows_plan_name
      ON quota_windows (provider, plan, name, report_id);

    CREATE TABLE IF NOT EXISTS quota_marks (
      report_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      plan TEXT NOT NULL,
      session_id TEXT NOT NULL,
      project_key TEXT NOT NULL,
      model TEXT,
      session_plan TEXT,
      tokens_input INTEGER,
      tokens_output INTEGER,
      tokens_cache_read INTEGER,
      tokens_cache_creation INTEGER,
      prior_input INTEGER,
      prior_output INTEGER,
      prior_cache_read INTEGER,
      prior_cache_creation INTEGER,
      PRIMARY KEY (report_id, session_id)
    );

    CREATE INDEX IF NOT EXISTS idx_quota_marks_plan_report
      ON quota_marks (provider, plan, report_id);

    CREATE INDEX IF NOT EXISTS idx_quota_marks_plan_session
      ON quota_marks (provider, plan, session_id, report_id);
  `);
}

/** The tables `createQuotaTables` makes, and the indexes beside them. */
export const QUOTA_TABLES = ["quota_reports", "quota_plans", "quota_windows", "quota_marks"] as const;
export const QUOTA_INDEXES = [
  "idx_quota_windows_plan_name",
  "idx_quota_marks_plan_report",
  "idx_quota_marks_plan_session",
] as const;

// ── Parsing ─────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseWindow(raw: unknown, index: number, seen: Set<string>): Parsed<QuotaWindow> {
  const at = `windows[${index}].`;
  if (!isRecord(raw)) return { ok: false, error: `${at.slice(0, -1)} must be an object of ${WINDOW_FIELDS.join(", ")} (got ${got(raw)})` };
  const extra = unknownField(raw, WINDOW_FIELDS, at, "a window");
  if (extra !== null) return extra;
  const name = requiredWords(raw, "name");
  if (!name.ok) return { ok: false, error: at + name.error };
  if (seen.has(name.value)) return { ok: false, error: `${at}name ${got(name.value)} names a window the report already gave` };
  seen.add(name.value);
  const usedPercent = raw.usedPercent;
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0) {
    return { ok: false, error: `${at}usedPercent is required, the share of the window used in percent, 0 or more (got ${got(usedPercent)})` };
  }
  const resetsAt = raw.resetsAt;
  if (!isCount(resetsAt)) {
    return { ok: false, error: `${at}resetsAt is required, when the window resets as an instant in epoch milliseconds (got ${got(resetsAt)})` };
  }
  return { ok: true, value: { name: name.value, usedPercent, resetsAt } };
}

/** A report's body, every given fact checked before anything is stored. */
export function parseQuotaReport(body: Record<string, unknown>): Parsed<QuotaReport> {
  const extra = unknownField(body, REPORT_FIELDS, "", "a quota report");
  if (extra !== null) return extra;
  const agentId = requiredWords(body, "agentId");
  if (!agentId.ok) return agentId;
  const provider = requiredWords(body, "provider");
  if (!provider.ok) return provider;
  const plan = requiredWords(body, "plan");
  if (!plan.ok) return plan;
  const raw = body.windows;
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: `windows is required, a list of one window or more (got ${got(raw)})` };
  }
  const windows: QuotaWindow[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const window = parseWindow(entry, index, seen);
    if (!window.ok) return window;
    windows.push(window.value);
  }
  return { ok: true, value: { agentId: agentId.value, provider: provider.value, plan: plan.value, windows } };
}

// ── Writing ─────────────────────────────────────────────────────────────

type TokenFacts = Record<TokenColumn, number | null>;

interface CandidateRow extends TokenFacts {
  id: string;
  project_key: string;
  model: string | null;
  provider_plan: string | null;
}

/**
 * Keep a report at `at`: the report, each of its windows and the mark of each
 * session on the plan whose spend moved since its last one. A window reported
 * at or after its last reported reset starts again from this report.
 */
export function writeQuotaReport(db: Database, projectKey: string, report: QuotaReport, at: number): void {
  const { provider, plan } = report;
  const previous = db
    .query<{ reported_at: number }, [string, string]>(
      `SELECT r.reported_at FROM quota_plans AS p JOIN quota_reports AS r ON r.id = p.last_report_id
        WHERE p.provider = ? AND p.plan = ?`,
    )
    .get(provider, plan);
  const id = Number(
    db
      .query(`INSERT INTO quota_reports (provider, plan, project_key, agent_id, reported_at) VALUES (?, ?, ?, ?, ?)`)
      .run(provider, plan, projectKey, report.agentId, at).lastInsertRowid,
  );
  db.query(
    `INSERT INTO quota_plans (provider, plan, last_report_id) VALUES (?, ?, ?)
       ON CONFLICT (provider, plan) DO UPDATE SET last_report_id = excluded.last_report_id`,
  ).run(provider, plan, id);

  for (const [position, window] of report.windows.entries()) {
    const before = db
      .query<{ report_id: number; resets_at: number; began_report_id: number }, [string, string, string]>(
        `SELECT report_id, resets_at, began_report_id FROM quota_windows
          WHERE provider = ? AND plan = ? AND name = ? ORDER BY report_id DESC LIMIT 1`,
      )
      .get(provider, plan, window.name);
    const began = before !== null && at < before.resets_at ? before.began_report_id : id;
    db.query(
      `INSERT INTO quota_windows (report_id, provider, plan, name, position, used_percent, resets_at, began_report_id, prior_report_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, provider, plan, window.name, position, window.usedPercent, window.resetsAt, began, before?.report_id ?? null);
  }

  // The sessions on the provider whose spend moved since the plan's last
  // report, on this plan or naming none: the plan a session that names none
  // is weighed for is worked out when the shares are.
  const candidates = db
    .query<CandidateRow, [string, number, string]>(
      `SELECT id, project_key, model, provider_plan, tokens_input, tokens_output, tokens_cache_read, tokens_cache_creation FROM agent_sessions
        WHERE provider = ? AND spend_moved_at IS NOT NULL AND spend_moved_at >= ?
          AND (provider_plan = ? OR provider_plan IS NULL)
          AND (billing = 'plan' OR (billing IS NULL AND provider_plan IS NOT NULL))`,
    )
    .all(provider, previous?.reported_at ?? 0, plan);
  const lastMark = db.query<TokenFacts, [string, string, string]>(
    `SELECT tokens_input, tokens_output, tokens_cache_read, tokens_cache_creation FROM quota_marks WHERE provider = ? AND plan = ? AND session_id = ?
      ORDER BY report_id DESC LIMIT 1`,
  );
  const insertMark = db.query(
    `INSERT INTO quota_marks (report_id, provider, plan, session_id, project_key, model, session_plan,
       tokens_input, tokens_output, tokens_cache_read, tokens_cache_creation,
       prior_input, prior_output, prior_cache_read, prior_cache_creation)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const session of candidates) {
    const last = lastMark.get(provider, plan, session.id);
    if (last !== null && MARK_CATEGORIES.every(({ now }) => last[now] === session[now])) continue;
    insertMark.run(
      id,
      provider,
      plan,
      session.id,
      session.project_key,
      session.model,
      session.provider_plan,
      ...MARK_CATEGORIES.map(({ now }) => session[now]),
      ...MARK_CATEGORIES.map(({ now }) => last?.[now] ?? null),
    );
  }
}

// ── Reading ─────────────────────────────────────────────────────────────

interface PlanRow {
  provider: string;
  plan: string;
  project_key: string;
  reported_at: number;
  last_report_id: number;
}

interface WindowRow {
  report_id: number;
  name: string;
  used_percent: number;
  resets_at: number;
  began_report_id: number;
  prior_report_id: number | null;
}

type MarkRow = Record<TokenColumn | PriorColumn, number | null> & {
  report_id: number;
  session_id: string;
  project_key: string;
  model: string | null;
  session_plan: string | null;
  tracked: number;
};

/** The marker of the part outside the tracked projects in a running split. */
const OUTSIDE = "";

function tokensOf(row: MarkRow, side: "now" | "prior"): SessionTokens | null {
  const tokens: SessionTokens = {};
  let any = false;
  for (const category of MARK_CATEGORIES) {
    const value = row[category[side]];
    if (value !== null) {
      tokens[category.name] = value;
      any = true;
    }
  }
  return any ? tokens : null;
}

/** What a session spent between its last mark and this one, priced now; undefined when it cannot be priced. */
function spentSince(row: MarkRow, provider: string, prices: PriceTable): number | undefined {
  const now = tokensOf(row, "now");
  if (now === null) return undefined;
  const model = row.model ?? undefined;
  const cost = deriveCost({ provider, ...(model !== undefined ? { model } : {}), spend: { tokens: now } }, prices);
  if (cost === undefined) return undefined;
  const prior = tokensOf(row, "prior");
  if (prior === null) return cost.usd;
  const before = deriveCost(
    { provider, ...(model !== undefined ? { model } : {}), spend: { tokens: { ...prior, input: prior.input ?? 0, output: prior.output ?? 0 } } },
    prices,
  );
  return Math.max(0, cost.usd - (before?.usd ?? 0));
}

/**
 * A live window's shares: the reports of its current window, from the one it
 * began at, and the marks since the report of it before that one.
 */
function sharesOf(
  db: Database,
  plan: PlanRow,
  window: WindowRow,
  onlyPlanOfProvider: boolean,
  prices: PriceTable,
): QuotaShares {
  const reports = db
    .query<{ report_id: number; used_percent: number }, [string, string, string, number]>(
      `SELECT report_id, used_percent FROM quota_windows
        WHERE provider = ? AND plan = ? AND name = ? AND report_id >= ? ORDER BY report_id`,
    )
    .all(plan.provider, plan.plan, window.name, window.began_report_id);
  const prior = db
    .query<{ prior_report_id: number | null }, [number, string]>(
      `SELECT prior_report_id FROM quota_windows WHERE report_id = ? AND name = ?`,
    )
    .get(window.began_report_id, window.name)?.prior_report_id ?? null;
  // Before the plan's first report nothing is weighed: all it shows is outside.
  const firstEver = prior === null;
  const marks = db
    .query<MarkRow, [string, string, number, number]>(
      `SELECT m.*, (p.key IS NOT NULL) AS tracked FROM quota_marks AS m LEFT JOIN projects AS p ON p.key = m.project_key
        WHERE m.provider = ? AND m.plan = ? AND m.report_id > ? AND m.report_id <= ? ORDER BY m.report_id`,
    )
    .all(plan.provider, plan.plan, prior ?? window.began_report_id, plan.last_report_id);

  const parts = new Map<string, number>([[OUTSIDE, 0]]);
  const unpriced = new Set<string>();
  let next = 0;
  let previous: number | null = null;
  for (const report of reports) {
    const weights = new Map<string, number>();
    for (; next < marks.length && marks[next]!.report_id <= report.report_id; next += 1) {
      const mark = marks[next]!;
      const onPlan = mark.session_plan === plan.plan || (mark.session_plan === null && onlyPlanOfProvider);
      if (!onPlan) continue;
      const spent = spentSince(mark, plan.provider, prices);
      if (spent === undefined) {
        unpriced.add(mark.session_id);
        continue;
      }
      if (spent <= 0) continue;
      const key = mark.tracked ? mark.project_key : OUTSIDE;
      weights.set(key, (weights.get(key) ?? 0) + spent);
    }
    const figure = report.used_percent;
    if (previous === null && firstEver) {
      parts.set(OUTSIDE, figure);
    } else {
      const growth = previous === null ? figure : figure - previous;
      if (growth >= 0) {
        const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
        if (total <= 0) parts.set(OUTSIDE, parts.get(OUTSIDE)! + growth);
        else for (const [key, weight] of weights) parts.set(key, (parts.get(key) ?? 0) + (growth * weight) / total);
      } else {
        const scale = previous! > 0 ? figure / previous! : 0;
        for (const [key, part] of parts) parts.set(key, part * scale);
      }
    }
    previous = figure;
  }

  const projects = [...parts.entries()]
    .filter(([key, part]) => key !== OUTSIDE && part > 0)
    .map(([projectKey, usedPercent]) => ({ projectKey, usedPercent }))
    .sort((a, b) => b.usedPercent - a.usedPercent || a.projectKey.localeCompare(b.projectKey));
  return { estimate: true, projects, outside: parts.get(OUTSIDE)!, unpriced: unpriced.size };
}

/**
 * Every plan the board holds, by provider and name, each with its windows as
 * last reported. A window at or past its reset reads only its name and reset.
 */
export function readQuotaPlans(db: Database, prices: PriceTable, now: number): QuotaPlanRead[] {
  const plans = db
    .query<PlanRow, []>(
      `SELECT p.provider, p.plan, p.last_report_id, r.project_key, r.reported_at
         FROM quota_plans AS p JOIN quota_reports AS r ON r.id = p.last_report_id
        ORDER BY p.provider, p.plan`,
    )
    .all();
  const plansOfProvider = new Map<string, number>();
  for (const plan of plans) plansOfProvider.set(plan.provider, (plansOfProvider.get(plan.provider) ?? 0) + 1);
  const windowsOf = db.query<WindowRow, [number]>(
    `SELECT report_id, name, used_percent, resets_at, began_report_id, prior_report_id FROM quota_windows
      WHERE report_id = ? ORDER BY position`,
  );
  return plans.map((plan) => ({
    provider: plan.provider,
    plan: plan.plan,
    reportedAt: plan.reported_at,
    projectKey: plan.project_key,
    windows: windowsOf.all(plan.last_report_id).map((window): QuotaWindowRead =>
      now >= window.resets_at
        ? { name: window.name, resetsAt: window.resets_at }
        : {
            name: window.name,
            usedPercent: window.used_percent,
            resetsAt: window.resets_at,
            shares: sharesOf(db, plan, window, plansOfProvider.get(plan.provider) === 1, prices),
          },
    ),
  }));
}
