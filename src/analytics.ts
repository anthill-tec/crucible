// CR-CRU-022 §S2–§S4 — roadmap analytics: velocity, burndown and forecast.
//
// Design: docs/research/DN-crucible-analytics.md §3 (the two clocks, "flow"),
// §5 (velocity), §6 (burndown), §7 (forecast) and §8 (schedule health). Pure
// derivations over what the board already holds — plans, cycle-linked runs,
// the queue, its internal `filed_at`, the declaration journal and the
// release's declared target. Nothing here writes, and nothing is persisted:
// every answer is recomputed per request (§S4 "Nothing is persisted").
import type { QueueDeclaration } from "./store.ts";
import { isDeadCr } from "./types.ts";
import type { Plan, QueueEntry } from "./types.ts";

const DAY_MS = 86_400_000;
/** DN §7 — the Monte Carlo's draw count. */
export const FORECAST_DRAWS = 1000;
/**
 * A draw's safety stop, in simulated days. Unreachable while the release's
 * history holds a positive day — every such draw terminates — but a loop over
 * sampled values must never be able to spin forever.
 */
const MAX_SIMULATED_DAYS = 100_000;

const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** The calendar date an instant falls on in `timeZone` (an IANA name), as `YYYY-MM-DD`. */
function localDate(ts: number, timeZone: string): string {
  let format = dateFormats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dateFormats.set(timeZone, format);
  }
  const parts = format.formatToParts(ts);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * The calendar date `days` after `date` (`YYYY-MM-DD`): a step by calendar
 * day, so a 23-hour or a 25-hour local day is still one day.
 */
function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (both `YYYY-MM-DD`); negative when `to` comes first. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/**
 * Each cr's merge instant: when its plan CLOSED WITH A MERGE (DN §5). A cr
 * refiled after an abort merges once; the earliest merged close is the one
 * that counts, so it is never counted twice.
 */
export function mergedAtByCr(plans: Plan[]): Map<string, number> {
  const merged = new Map<string, number>();
  for (const plan of plans) {
    if (plan.status !== "closed" || plan.merge === undefined || plan.closedAt === undefined) {
      continue;
    }
    const held = merged.get(plan.cr);
    if (held === undefined || plan.closedAt < held) merged.set(plan.cr, plan.closedAt);
  }
  return merged;
}

/**
 * The crs ever planned into `release`: its present members, plus every cr a
 * journalled release move took into or out of it (DN §6).
 */
export function releaseMembers(release: string, entries: QueueEntry[], journal: QueueDeclaration[]): Set<string> {
  const members = new Set<string>();
  for (const entry of entries) {
    if (entry.release === release) members.add(entry.cr);
  }
  for (const row of journal) {
    const moved = releaseChange(row);
    if (moved !== undefined && (moved.from === release || moved.to === release)) {
      members.add(row.cr);
    }
  }
  return members;
}

/** What the release clock reads: the release's records, the read's instant and its ship. */
export interface ReleaseClockInput {
  release: string;
  entries: QueueEntry[];
  filedAt: Map<string, number>;
  journal: QueueDeclaration[];
  plans: Plan[];
  now: number;
  /** The release's ship date, epoch SECONDS. Absent while unshipped. */
  deliveredAt?: number;
}

/** A release's clock (DN §5), as velocity, burndown and forecast read it. */
export interface ReleaseClock {
  /** When the release started, epoch ms. Absent while it has not started. */
  startTs?: number;
  /** The cr whose activated cycle or merge started the release. */
  startCr?: string;
  /** Where the clock stops, epoch ms: the ship, else now. */
  endTs: number;
}

/**
 * DN §5 — the release's clock: it starts at the first activated cycle of a cr
 * in the release, or at the release's first merge where that comes first (a
 * backfilled plan can merge with no activated cycle), and stops at the ship,
 * else now. A cr counts its cycles and its merge only while it is in the
 * release: one begun before the cr joined counts from when it joined. With no
 * activated cycle and no merge the release has not started.
 */
export function releaseClock(input: ReleaseClockInput): ReleaseClock {
  const endTs = input.deliveredAt !== undefined ? input.deliveredAt * 1000 : input.now;
  const spans = membershipSpans(releaseReplay(input));
  const merged = mergedAtByCr(input.plans);
  const instantsByCr = new Map<string, number[]>();
  for (const plan of input.plans) {
    const instants = instantsByCr.get(plan.cr) ?? [];
    for (const cycle of plan.cycles) {
      if (cycle.activatedAt !== undefined) instants.push(cycle.activatedAt);
    }
    instantsByCr.set(plan.cr, instants);
  }
  for (const [cr, at] of merged) {
    const instants = instantsByCr.get(cr) ?? [];
    instants.push(at);
    instantsByCr.set(cr, instants);
  }

  let start: { ts: number; cr: string } | undefined;
  for (const [cr, crSpans] of spans) {
    for (const instant of instantsByCr.get(cr) ?? []) {
      for (const span of crSpans) {
        if (instant >= span.to) continue;
        const ts = Math.max(instant, span.from);
        if (ts > endTs) continue;
        if (start === undefined || ts < start.ts) start = { ts, cr };
      }
    }
  }
  return start === undefined ? { endTs } : { startTs: start.ts, startCr: start.cr, endTs };
}

/** Each cr's stretches in the release, `from` inclusive and `to` exclusive, walked from the replay. */
function membershipSpans(replay: ReleaseReplay): Map<string, Array<{ from: number; to: number }>> {
  const spans = new Map<string, Array<{ from: number; to: number }>>();
  for (const ev of replay.events) {
    const standing = replay.standings.get(ev.cr)!;
    const before = standing.inRelease;
    ev.apply(standing);
    if (before === standing.inRelease) continue;
    const crSpans = spans.get(ev.cr) ?? [];
    if (standing.inRelease) crSpans.push({ from: ev.ts, to: Number.POSITIVE_INFINITY });
    else crSpans[crSpans.length - 1]!.to = ev.ts;
    spans.set(ev.cr, crSpans);
  }
  return spans;
}

/** The release's pointed throughput per local day, over its clock. */
interface ReleaseDays {
  /** One entry per local calendar day from the start's day to the end's day inclusive; a day with no merge is 0. */
  days: Array<{ day: string; points: number }>;
  /** How many of the release's pointed crs have merged inside `days`. */
  pointedMerges: number;
}

/**
 * DN §5/§7 — the release's daily series: each pointed cr of the release
 * counts its points on the local calendar day (in `timeZone`) its plan closed
 * with a merge, up to the clock's end. Unpointed crs never count, and neither
 * does another release's merge. Empty while the release has not started.
 */
function releaseDays(
  release: string,
  entries: QueueEntry[],
  plans: Plan[],
  clock: ReleaseClock,
  timeZone: string,
): ReleaseDays {
  if (clock.startTs === undefined) return { days: [], pointedMerges: 0 };
  const merged = mergedAtByCr(plans);
  const firstDay = localDate(clock.startTs, timeZone);
  const lastDay = localDate(clock.endTs, timeZone);
  const byDay = new Map<string, number>();
  let pointedMerges = 0;
  for (const entry of entries) {
    if (entry.release !== release || entry.points === undefined) continue;
    const at = merged.get(entry.cr);
    if (at === undefined || at > clock.endTs) continue;
    const day = localDate(at, timeZone);
    if (day < firstDay) continue;
    byDay.set(day, (byDay.get(day) ?? 0) + entry.points);
    pointedMerges += 1;
  }
  const days: Array<{ day: string; points: number }> = [];
  for (let day = firstDay; day <= lastDay; day = addDays(day, 1)) {
    days.push({ day, points: byDay.get(day) ?? 0 });
  }
  return { days, pointedMerges };
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// ── §S2 — velocity ────────────────────────────────────────────────────────

export interface VelocityInput {
  release: string;
  plans: Plan[];
  entries: QueueEntry[];
  /** Each queued cr's internal `filed_at` (epoch ms) — when a cr held before the journal joined the release. */
  filedAt: Map<string, number>;
  /** The declaration journal — the release's membership, as `burndown` reads it. Absent: the present queue only. */
  journal?: QueueDeclaration[];
  /** `exec(c)` per cycle id — Σ duration_ms of its cycle-linked runs. */
  execByCycle: Map<number, number>;
  now: number;
  /** The release's ship date, epoch SECONDS. Absent while unshipped. */
  deliveredAt?: number;
  /** The board's time zone (an IANA name), where its days begin. Absent: UTC. */
  timeZone?: string;
}

export interface VelocityPayload {
  release: string;
  /** The release's start: its first activated cycle, or its first merge where that comes first. Absent while not started. */
  startTs?: number;
  /** Absent while the series covers no day — never a fabricated 0. */
  pointsPerDay?: number;
  days: Array<{ day: string; points: number }>;
  sampleDays: number;
  flow: { execMsPerCycle?: number; gateMsPerCycle?: number; sampleCycles: number };
}

/**
 * DN §5 — the release's pace: its pointed points merged over its clock,
 * divided by the local days from its start to its ship, else today, both
 * included (`pointsPerDay`), with the per-day series (`days`, zero-filled)
 * and how many days it covers (`sampleDays`). A release that has not started
 * answers no start, no pace and no days. `flow` keeps DN §3's two
 * clocks per sealed cycle, project-level — exec = Σ its cycle-linked runs,
 * gate = loop − exec floored at 0 — reported beside velocity, never summed
 * into it. `null` when no cr was ever planned into the release.
 */
export function velocity(input: VelocityInput): VelocityPayload | null {
  const members = releaseMembers(input.release, input.entries, input.journal ?? []);
  if (members.size === 0) return null;
  const clock = releaseClock({ ...input, journal: input.journal ?? [] });
  const { startTs } = clock;
  const { days } = releaseDays(input.release, input.entries, input.plans, clock, input.timeZone ?? "UTC");
  const merged = days.reduce((sum, day) => sum + day.points, 0);

  const execs: number[] = [];
  const gates: number[] = [];
  for (const plan of input.plans) {
    for (const cycle of plan.cycles) {
      if (cycle.activatedAt === undefined || cycle.doneAt === undefined) continue;
      const exec = input.execByCycle.get(cycle.id) ?? 0;
      execs.push(exec);
      gates.push(Math.max(0, cycle.doneAt - cycle.activatedAt - exec));
    }
  }

  return {
    release: input.release,
    ...(startTs !== undefined ? { startTs } : {}),
    ...(days.length > 0 ? { pointsPerDay: merged / days.length } : {}),
    days,
    sampleDays: days.length,
    flow: {
      ...(execs.length > 0
        ? {
            execMsPerCycle: Math.round(mean(execs)),
            gateMsPerCycle: Math.round(mean(gates)),
          }
        : {}),
      sampleCycles: execs.length,
    },
  };
}

// ── §S3 — burndown ────────────────────────────────────────────────────────

export interface BurndownInput {
  release: string;
  entries: QueueEntry[];
  filedAt: Map<string, number>;
  journal: QueueDeclaration[];
  plans: Plan[];
  /** The release's declared target (CR-CRU-091), epoch SECONDS. */
  targetAt?: number;
  now: number;
  /** The release's ship date, epoch SECONDS. Absent while unshipped. */
  deliveredAt?: number;
}

export interface BurndownStep {
  ts: number;
  remaining: number;
  event: string;
  cr: string;
  /** The verb that moved it. Absent only for a pre-journal fact no verb recorded. */
  verb?: string;
  delta: number;
}

export interface BurndownPayload {
  release: string;
  committedPoints: number;
  /** The release's live total: the current points of its live crs, merged and pending. */
  totalPoints: number;
  target?: number;
  ideal?: Array<{ ts: number; remaining: number }>;
  points: BurndownStep[];
  unpointed: string[];
}

/** One cr's standing in the release at a point of the replay. */
interface CrStanding {
  inRelease: boolean;
  alive: boolean;
  merged: boolean;
  points?: number;
}

/** What one cr contributes to the release's remaining total. */
function contribution(standing: CrStanding): number {
  return standing.inRelease && standing.alive && !standing.merged && standing.points !== undefined
    ? standing.points
    : 0;
}

interface ReplayEvent {
  ts: number;
  cr: string;
  event: string;
  verb?: string;
  apply: (standing: CrStanding) => void;
}

function releaseChange(row: QueueDeclaration): { from: unknown; to: unknown } | undefined {
  return row.change.release;
}

/** The journal row's own lifecycle `to` value, judged by the ONE dead-CR predicate. */
function rowKillsCr(row: QueueDeclaration): boolean {
  const to = row.change.lifecycle?.to;
  const state =
    typeof to === "object" && to !== null && "state" in to ? (to as { state: unknown }).state : null;
  return isDeadCr({
    lifecycle: state === "VOID" || state === "SUPERSEDED" ? { state } : null,
  });
}

function planEventName(row: QueueDeclaration, release: string): string {
  const moved = releaseChange(row);
  if (moved !== undefined) return moved.to === release ? "planned" : "moved-out";
  return "repointed";
}

/**
 * §S3 — the release's SCRUM burndown, replayed from the declaration journal,
 * the merges and each cr's internal `filed_at`.
 *
 * - The release starts on its clock (`releaseClock`); everything declared
 *   before that instant folds into `committedPoints`, the points of its live
 *   crs then. A merge at the start is the first step down. Nothing after the
 *   ship moves it.
 * - A release that has not started answers the points planned so far as
 *   `committedPoints`, with no steps and no ideal line.
 * - A cr's FIRST points declaration is its estimate and applies from when it
 *   entered the release (DN §4: points are declared once, at design); every
 *   LATER points declaration is a re-point, journalled and shown as a step.
 * - Steps: `merged` (verb `cr-close`) when its plan closes with a merge;
 *   `planned`/`moved-out`/`repointed` (verb `cr-plan`); `voided`/`superseded`
 *   (verb `cr-void`/`cr-supersede`). Each names its cr; a zero-delta event
 *   is not a step.
 * - A dead cr contributes nothing (`isDeadCr`); an unpointed cr is named in
 *   `unpointed` and contributes to no total.
 *
 * `null` when no cr was ever planned into the release.
 */
export function burndown(input: BurndownInput): BurndownPayload | null {
  const { release } = input;
  const { members, standings, events } = releaseReplay(input);
  if (members.size === 0) return null;

  const clock = releaseClock(input);
  const start = clock.startTs ?? Number.POSITIVE_INFINITY;

  let running = 0;
  let committed = 0;
  const steps: BurndownStep[] = [];
  const shippedAt = input.deliveredAt !== undefined ? input.deliveredAt * 1000 : Number.POSITIVE_INFINITY;
  for (const ev of events) {
    if (ev.ts > shippedAt) break;
    const standing = standings.get(ev.cr)!;
    const before = contribution(standing);
    ev.apply(standing);
    const delta = contribution(standing) - before;
    running += delta;
    if (ev.ts < start || (ev.ts === start && ev.event !== "merged")) {
      committed = running;
      continue;
    }
    if (delta === 0) continue;
    steps.push({
      ts: ev.ts,
      remaining: running,
      event: ev.event,
      cr: ev.cr,
      ...(ev.verb !== undefined ? { verb: ev.verb } : {}),
      delta,
    });
  }

  const unpointed = input.entries
    .filter((entry) => entry.release === release && !isDeadCr(entry) && entry.points === undefined)
    .map((entry) => entry.cr);
  const totalPoints = input.entries
    .filter((entry) => entry.release === release && !isDeadCr(entry) && entry.points !== undefined)
    .reduce((sum, entry) => sum + (entry.points ?? 0), 0);

  if (clock.startTs === undefined) {
    return { release, committedPoints: committed, totalPoints, ...(input.targetAt !== undefined ? { target: input.targetAt } : {}), points: [], unpointed };
  }

  const points: BurndownStep[] = [
    { ts: start, remaining: committed, event: "start", cr: clock.startCr!, delta: 0 },
    ...steps,
  ];

  return {
    release,
    committedPoints: committed,
    totalPoints,
    ...(input.targetAt !== undefined
      ? {
          target: input.targetAt,
          ideal: [
            { ts: start, remaining: committed },
            { ts: input.targetAt * 1000, remaining: 0 },
          ],
        }
      : {}),
    points,
    unpointed,
  };
}

/** The burndown's replay of a release: every cr ever in it, each one's opening standing, and its events in time order. */
interface ReleaseReplay {
  members: Set<string>;
  standings: Map<string, CrStanding>;
  events: ReplayEvent[];
}

/**
 * The release's replay, as `burndown` reads it: its members, each one's
 * standing before any event, and the events (journal rows, lifecycle stamps
 * no row recorded, merges) sorted by instant. Applying the events in order to
 * the standings walks the release through its history.
 */
function releaseReplay(input: {
  release: string;
  entries: QueueEntry[];
  filedAt: Map<string, number>;
  journal: QueueDeclaration[];
  plans: Plan[];
}): ReleaseReplay {
  const { release } = input;
  const entryByCr = new Map(input.entries.map((entry) => [entry.cr, entry]));
  const rowsByCr = new Map<string, QueueDeclaration[]>();
  for (const row of input.journal) {
    const rows = rowsByCr.get(row.cr) ?? [];
    rows.push(row);
    rowsByCr.set(row.cr, rows);
  }
  const members = releaseMembers(release, input.entries, input.journal);
  const merged = mergedAtByCr(input.plans);
  const standings = new Map<string, CrStanding>();
  const events: ReplayEvent[] = [];

  for (const cr of members) {
    const entry = entryByCr.get(cr);
    const rows = rowsByCr.get(cr) ?? [];
    const filedAt = input.filedAt.get(cr);
    const firstPointed = rows.find((row) => row.points !== undefined);
    standings.set(cr, {
      inRelease: false,
      alive: true,
      merged: false,
      ...(firstPointed?.points !== undefined ? { points: firstPointed.points } : {}),
    });

    // Membership that predates the journal: the cr sat in this release
    // before any journalled release move, so it entered when it was filed.
    const firstMove = rows.find((row) => releaseChange(row) !== undefined);
    const heldBeforeJournal =
      firstMove !== undefined ? releaseChange(firstMove)!.from === release : entry?.release === release;
    if (heldBeforeJournal) {
      events.push({
        ts: filedAt ?? Number.NEGATIVE_INFINITY,
        cr,
        event: "filed",
        apply: (standing) => {
          standing.inRelease = true;
        },
      });
    }

    for (const row of rows) {
      if (row.verb === "cr-plan") {
        events.push({
          ts: row.at,
          cr,
          event: planEventName(row, release),
          verb: row.verb,
          apply: (standing) => {
            const moved = releaseChange(row);
            if (moved !== undefined) standing.inRelease = moved.to === release;
            if (row.points !== undefined && row !== firstPointed) standing.points = row.points;
          },
        });
      } else {
        const kills = rowKillsCr(row);
        events.push({
          ts: row.at,
          cr,
          event: row.verb === "cr-void" ? "voided" : "superseded",
          verb: row.verb,
          apply: (standing) => {
            standing.alive = !kills;
          },
        });
      }
    }

    // A lifecycle no journal row recorded (declared before the journal, or
    // through the migration door): still dead, from its own stamp.
    const journalledLifecycle = rows.some((row) => row.verb !== "cr-plan");
    if (entry !== undefined && isDeadCr(entry) && !journalledLifecycle) {
      events.push({
        ts: entry.lifecycle!.at,
        cr,
        event: entry.lifecycle!.state === "VOID" ? "voided" : "superseded",
        apply: (standing) => {
          standing.alive = false;
        },
      });
    }

    const mergedAt = merged.get(cr);
    if (mergedAt !== undefined) {
      events.push({
        ts: mergedAt,
        cr,
        event: "merged",
        verb: "cr-close",
        apply: (standing) => {
          standing.merged = true;
        },
      });
    }
  }

  // Stable: a cr's own events keep their push order at an equal instant.
  events.sort((a, b) => a.ts - b.ts);
  return { members, standings, events };
}

/**
 * A shipped release's remaining work as of its ship instant (epoch ms): the
 * crs that were in the release then, alive and not merged by then, replayed
 * as `burndown` replays them. A cr planned in afterwards changes neither.
 */
function remainingAtShip(input: ForecastInput, shipMs: number): { remainingPoints: number; unpointed: string[] } {
  const { members, standings, events } = releaseReplay({ ...input, journal: input.journal ?? [] });
  for (const ev of events) {
    if (ev.ts > shipMs) break;
    ev.apply(standings.get(ev.cr)!);
  }
  let remainingPoints = 0;
  const unpointed: string[] = [];
  for (const cr of members) {
    const standing = standings.get(cr)!;
    if (!standing.inRelease || !standing.alive || standing.merged) continue;
    if (standing.points === undefined) unpointed.push(cr);
    else remainingPoints += standing.points;
  }
  return { remainingPoints, unpointed };
}

// ── §S4 — forecast ────────────────────────────────────────────────────────

/**
 * mulberry32 — a small, well-distributed 32-bit PRNG, used ONLY when the
 * caller passes the test-only seed (DN §7 "Determinism for tests"). Unseeded
 * draws use `Math.random`.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface ForecastInput {
  release: string;
  entries: QueueEntry[];
  plans: Plan[];
  /** Each queued cr's internal `filed_at` (epoch ms) — when a cr held before the journal joined the release. */
  filedAt: Map<string, number>;
  /** The declaration journal — the release's membership, as `burndown` reads it. Absent: the present queue only. */
  journal?: QueueDeclaration[];
  now: number;
  /** The release's declared target (CR-CRU-091), epoch SECONDS. */
  targetAt?: number;
  /** The release's ship date, epoch SECONDS: the earliest `deliveredAt` among its delivered records. Absent while unshipped. */
  deliveredAt?: number;
  /** The board's time zone (an IANA name), where its days begin. Absent: UTC. */
  timeZone?: string;
  random: () => number;
}

export type ScheduleHealth = "ahead" | "at-risk" | "behind";

/** How a shipped release met its declared target, by calendar day. */
type ShipOutcome = "ahead" | "on-time" | "behind";

export interface ForecastPayload {
  release: string;
  remainingPoints: number;
  p50Ts?: number;
  p80Ts?: number;
  scheduleHealth?: ScheduleHealth;
  /** How many days of the release's history the forecast rests on. */
  sampleDays: number;
  status: "ok" | "insufficient_history" | "unpointed" | "shipped";
  /** The release's live, unmerged crs that carry no points. Absent when none. */
  unpointed?: string[];
  /** A shipped release's ship date, epoch SECONDS. */
  deliveredAt?: number;
  /** A shipped release's outcome against its declared target. Absent with no target. */
  outcome?: ShipOutcome;
  /** Whole calendar days between the ship's local day and the target's date; never negative, 0 for `on-time`. */
  outcomeDays?: number;
}

/** Nearest-rank percentile of an ascending array. */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

/**
 * DN §7 — Monte Carlo over the release's DAILY pointed
 * throughput since its first filing, by UTC day (a day with no merge is a real zero): each of
 * 1,000 draws samples whole days uniformly from that series until the
 * release's remaining points reach 0, completing that many days from `now`.
 * P50/P80 of those instants. `sampleDays` says how many days it rests on.
 *
 * Gates, both with NO band values: no pointed cr of the release has merged
 * yet → `insufficient_history`; any live, unmerged cr unpointed →
 * `unpointed`, naming them (`unpointed` is carried whenever such a cr
 * exists, so the band can say why). `scheduleHealth` only against a
 * declared target (DN §8).
 *
 * A SHIPPED release (`deliveredAt` given) is not simulated: it answers
 * `shipped` with its ship date and, against a declared target, its outcome
 * by the ship's local day against the target's date — no band and no schedule health. Its history, its
 * remaining points and its unpointed crs are read as of the ship instant (the
 * crs in the release then, by the burndown's replay), so the answer never
 * changes with the read day or with a cr planned in after the ship.
 */
export function forecast(input: ForecastInput): ForecastPayload {
  const asOf = input.deliveredAt !== undefined ? input.deliveredAt * 1000 : input.now;
  const merged = mergedAtByCr(input.plans);
  const members = releaseMembers(input.release, input.entries, input.journal ?? []);
  const filed = firstFiling(members, input.filedAt);
  const sampled: ReleaseClock = filed === undefined ? { endTs: asOf } : { startTs: filed.ts, startCr: filed.cr, endTs: asOf };
  const { days, pointedMerges } = releaseDays(input.release, input.entries, input.plans, sampled, "UTC");
  const history = days.map((day) => day.points);
  const { remainingPoints, unpointed } =
    input.deliveredAt !== undefined ? remainingAtShip(input, asOf) : remainingNow(input, merged);
  const base = {
    release: input.release,
    remainingPoints,
    sampleDays: history.length,
    ...(unpointed.length > 0 ? { unpointed } : {}),
  };
  if (input.deliveredAt !== undefined) {
    return {
      ...base,
      status: "shipped",
      deliveredAt: input.deliveredAt,
      ...shipOutcome(input.deliveredAt, input.targetAt, input.timeZone ?? "UTC"),
    };
  }
  if (pointedMerges === 0) return { ...base, status: "insufficient_history" };
  if (unpointed.length > 0) return { ...base, status: "unpointed" };

  const completions: number[] = [];
  for (let draw = 0; draw < FORECAST_DRAWS; draw += 1) {
    let burned = 0;
    let elapsed = 0;
    while (burned < remainingPoints && elapsed < MAX_SIMULATED_DAYS) {
      burned += history[Math.floor(input.random() * history.length)]!;
      elapsed += 1;
    }
    completions.push(input.now + elapsed * DAY_MS);
  }
  completions.sort((a, b) => a - b);
  const p50Ts = percentile(completions, 0.5);
  const p80Ts = percentile(completions, 0.8);

  let scheduleHealth: ScheduleHealth | undefined;
  if (input.targetAt !== undefined) {
    const target = input.targetAt * 1000;
    scheduleHealth = p80Ts <= target ? "ahead" : p50Ts <= target ? "at-risk" : "behind";
  }
  return {
    ...base,
    p50Ts,
    p80Ts,
    ...(scheduleHealth !== undefined ? { scheduleHealth } : {}),
    status: "ok",
  };
}

/**
 * The forecast's sampled days begin at the earliest `filed_at` among the
 * release's crs; this returns it and the cr that set it. Undefined when none
 * of them carries one.
 */
function firstFiling(
  members: Iterable<string>,
  filedAt: Map<string, number>,
): { ts: number; cr: string } | undefined {
  let start: { ts: number; cr: string } | undefined;
  for (const cr of members) {
    const ts = filedAt.get(cr);
    if (ts !== undefined && (start === undefined || ts < start.ts)) start = { ts, cr };
  }
  return start;
}

/** An unshipped release's remaining work: its present live crs not yet merged. */
function remainingNow(
  input: ForecastInput,
  merged: Map<string, number>,
): { remainingPoints: number; unpointed: string[] } {
  const remaining = input.entries.filter(
    (entry) => entry.release === input.release && !isDeadCr(entry) && !merged.has(entry.cr),
  );
  return {
    remainingPoints: remaining.reduce((sum, entry) => sum + (entry.points ?? 0), 0),
    unpointed: remaining.filter((entry) => entry.points === undefined).map((entry) => entry.cr),
  };
}

/**
 * The outcome of a ship against its declared target, both epoch SECONDS: the
 * ship's calendar day in `timeZone` compared with the target's calendar date,
 * which never shifts with the zone. Empty with no target.
 */
function shipOutcome(
  deliveredAt: number,
  targetAt: number | undefined,
  timeZone: string,
): { outcome?: ShipOutcome; outcomeDays?: number } {
  if (targetAt === undefined) return {};
  const days = daysBetween(localDate(deliveredAt * 1000, timeZone), localDate(targetAt * 1000, "UTC"));
  const outcome: ShipOutcome = days > 0 ? "ahead" : days < 0 ? "behind" : "on-time";
  return { outcome, outcomeDays: Math.abs(days) };
}

// ── §S3/AC12 — recorded plan changes and aborts, per release, by cause ──

/** One count per cause, plus the records that predate the fields. */
export interface ChangeCounts {
  "spec-design": number;
  "gap-analysis": number;
  unrecorded: number;
}

export interface PlanChangesInput {
  release: string;
  entries: QueueEntry[];
  plans: Plan[];
}

export interface PlanChangesPayload {
  release: string;
  changes: ChangeCounts;
  aborts: ChangeCounts;
}

const emptyCounts = (): ChangeCounts => ({ "spec-design": 0, "gap-analysis": 0, unrecorded: 0 });

/**
 * §S3 — the defect signal for a release's retrospective: every recorded plan
 * change (insert, rename, non-FIX append, skip) its CURRENT members' plans
 * carry, and every abort of one of those plans, each counted by cause.
 * Membership is the queue's present `release` field — a count has no time
 * dimension to replay. A skipped cycle with no record (every skip made before
 * the fields existed) and an aborted plan with no cause count as
 * `unrecorded`, never guessed. A cycle an abort skipped (`changeKind:
 * "abort"`) is counted once, as the plan's abort, never again as a change.
 * Null when the release has no members.
 */
export function planChanges(input: PlanChangesInput): PlanChangesPayload | null {
  const members = new Set(
    input.entries.filter((entry) => entry.release === input.release).map((entry) => entry.cr),
  );
  if (members.size === 0) return null;
  const changes = emptyCounts();
  const aborts = emptyCounts();
  for (const plan of input.plans) {
    if (!members.has(plan.cr)) continue;
    if (plan.status === "aborted") aborts[plan.cause ?? "unrecorded"] += 1;
    for (const cycle of plan.cycles) {
      if (cycle.changeKind === "abort") continue;
      if (cycle.changeKind !== undefined || cycle.status === "skipped") {
        changes[cycle.cause ?? "unrecorded"] += 1;
      }
    }
  }
  return { release: input.release, changes, aborts };
}
