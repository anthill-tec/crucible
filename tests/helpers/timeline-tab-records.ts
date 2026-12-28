// The records the Timeline tab's suites draw, and the board's answer to the
// timeline's two reads over them, worked out the way the board works them out
// (the wire is pinned by the timeline's own suites; tests/helpers/
// timeline-board.ts's header has it whole). Pure data and arithmetic, with no
// test runner's API, so the page suites under happy-dom and the e2e steps in
// the browser share one fixture.
//
//   GET …/projects/<key>/timeline?since=<ms>&until=<ms>
//     the stretch [since, until): a point record is in it when its time is; a
//     span (a session, a cycle) when it began before `until` and had not ended
//     by `since`; one still open reaches now. Each lane names the lanes its
//     marks stand on, and its spend is its sessions', read as the queue reads
//     a CR's.
//   GET …/projects/<key>/timeline/extent?cr= | ?release=&wave= | ?release=
//     {ok, scope, extent: {first, last} | null}.
//
// The project's day: T is 2026-12-28 06:00 UTC, 11:30 in the board's zone
// (Asia/Kolkata, +05:30). Every record is placed from it.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** The widest zoom, and the longest stretch one read answers. */
export const MOST = 31 * DAY;

/** 2026-12-28T06:00:00Z: 11:30 in the board's zone. */
export const T = Date.UTC(2026, 11, 28, 6, 0, 0);
/** The board's own time zone, as its health read gives it. */
export const ZONE = "Asia/Kolkata";
/** The instant the suites hold the clock at. */
export const NOW = T + 4 * HOUR;

export const ORCH = "orch-1";
export const ORCH_LANE = `orchestrator:${ORCH}`;

export interface CostWire {
  source: "board" | "harness";
  notional?: boolean;
  usd: number;
}

export const billed = (usd: number): CostWire => ({ source: "board", notional: false, usd });
export const notional = (usd: number): CostWire => ({ source: "board", notional: true, usd });
/** The board's price for work whose billing nobody said: no `notional` key. */
export const unsaid = (usd: number): CostWire => ({ source: "board", usd });
export const harness = (usd: number): CostWire => ({ source: "harness", notional: false, usd });

export interface SessionRec {
  id: string;
  agentId: string;
  role: string;
  lane: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "done" | "abandoned" | "unknown";
  cr?: string;
  cycleId?: number;
  dispatchedBy?: string;
  /** The model the session was started on, as the board holds it; none when nobody said. */
  model?: string;
  cap?: { costUsd?: number };
  cost?: CostWire;
  spend: Array<{ at: number; cost: CostWire }>;
}

export interface RunRec {
  id: string;
  agentId: string;
  kind: string;
  at: number;
  outcome: "passed" | "failed" | "aborted";
  lane: string;
  session?: string;
  cr?: string;
  cycleId?: number;
  /** A test run's tier (its suite: unit, integration, …), as the board filed it. */
  tier?: string;
  /** A test run's tests, and how many of them failed. */
  total?: number;
  failed?: number;
  /** How long the run took, as its runner reported it; none when nobody did. */
  durationMs?: number;
}

export interface StateRec {
  session: string;
  lane: string;
  at: number;
  state: string;
}

export interface CycleRec {
  cycleId: number;
  planId: number;
  cr: string;
  kind: string;
  label: string;
  startedAt: number;
  endedAt?: number;
}

export interface MergeRec {
  cr: string;
  planId: number;
  commit: string;
  at: number;
}

export interface EventRec {
  id: number;
  type: string;
  reporter: string;
  lane: string;
  at: number;
  cr?: string;
  /** What the orchestrator reported, in its own words. */
  text?: string;
}

/** A gate's outcome, as the read gives it: on the lane of the orchestrator that posted it. */
export interface GateRec {
  id: string;
  at: number;
  outcome: "passed" | "failed";
  cr?: string;
  lane: string;
}

export interface MessageRec {
  store: string;
  id: number;
  at: number;
  subject: string;
  from: { address: string; project: string };
  recipients: Array<{ address: string; project: string }>;
  lane: string;
}

export interface Reach {
  first?: number;
  wholeSince: { runs?: number; telemetry?: number };
}

export interface Records {
  reach: Reach;
  sessions: SessionRec[];
  runs: RunRec[];
  states: StateRec[];
  cycles: CycleRec[];
  merges: MergeRec[];
  events: EventRec[];
  /** The gates' outcomes; none when the records hold none. */
  gates?: GateRec[];
  messages: MessageRec[];
}

export interface LaneSpendWire {
  sessions: number;
  costs: CostWire[];
  unpriced: number;
  capUsd?: number;
  capped: CostWire[];
  uncapped: number;
  over: boolean;
}

export interface LaneWire {
  id: string;
  kind: "role" | "orchestrator" | "unknown";
  role?: string;
  orchestrator?: string;
  spend: LaneSpendWire;
}

export interface StretchBody extends Omit<Records, "reach"> {
  ok: true;
  since: number;
  until: number;
  reach: Reach;
  lanes: LaneWire[];
}

/** A message subject, an event type and a CR title that are markup and quotes, to be drawn as text. */
export const ODD_SUBJECT = `<img src=x onerror="globalThis.__timelinePwned=1"> & "quoted" <b>bold</b>`;
export const ODD_EVENT_TYPE = "routing <b>odd</b> & <i>more</i>";
export const ODD_EVENT_TEXT = `asked <img src=x onerror="globalThis.__timelinePwned=1"> & "which" <b>way</b>`;
export const ODD_TITLE = `a title <i>with</i> markup & ${"a long tail ".repeat(20).trim()}`;

/**
 * The project's records:
 *
 * - its orchestrator `orch-1`, running since the records begin (T − 2 days),
 *   its spend priced by its harness ($1.10, no cap), no spend report kept;
 * - CR-A two days back (wave 12): a RED session, its cycle, its merge;
 * - CR-B a day back (wave 12): a GREEN session, a passing run, its cycle, its merge;
 * - CR-C, in progress (wave 13), from T + 5 min to T + 165 min:
 *     RED: two sessions end to end with an idle spell between (T+35 → T+50),
 *          $1.40 and $0.60 billed against $2.00 caps; a failing then a passing run;
 *     GREEN: two sessions that overlap, $2.72 billed, the other abandoned and
 *          of unknown cost; a failed compile and an aborted run;
 *     VERIFY: one session of unknown end, $1.20 whose billing nobody said,
 *          blocked then working;
 *     FIX: one session over its cap, $3.38 notional against $2.50;
 *     DOCS: one session of unknown cost;
 *     a run of an agent with no session and no role, on the unknown lane;
 *     three cycles, two orchestrator events (each with its words), a failed
 *     then a passed gate, and one message on the orchestrator's lane.
 * - runs are whole since T − 1 day, state and spend reports since T − 30 min.
 */
export function defaultRecords(): Records {
  return {
    reach: { first: T - 2 * DAY, wholeSince: { runs: T - DAY, telemetry: T - 30 * MINUTE } },
    sessions: [
      {
        id: "s-orch",
        agentId: ORCH,
        role: "ORCHESTRATOR",
        lane: ORCH_LANE,
        startedAt: T - 2 * DAY,
        status: "running",
        cost: harness(1.1),
        spend: [],
      },
      {
        id: "s-a-red",
        agentId: "red-a",
        role: "RED",
        lane: "role:RED",
        startedAt: T - 2 * DAY + 10 * MINUTE,
        endedAt: T - 2 * DAY + 60 * MINUTE,
        status: "done",
        cr: "CR-A",
        cycleId: 1201,
        dispatchedBy: ORCH,
        cap: { costUsd: 2 },
        cost: billed(0.8),
        spend: [],
      },
      {
        id: "s-b-green",
        agentId: "green-b",
        role: "GREEN",
        lane: "role:GREEN",
        startedAt: T - DAY + 5 * MINUTE,
        endedAt: T - DAY + 80 * MINUTE,
        status: "done",
        cr: "CR-B",
        cycleId: 1250,
        dispatchedBy: ORCH,
        cap: { costUsd: 4 },
        cost: billed(1.5),
        spend: [],
      },
      {
        id: "s-red-1",
        agentId: "red-1",
        role: "RED",
        lane: "role:RED",
        startedAt: T + 5 * MINUTE,
        endedAt: T + 35 * MINUTE,
        status: "done",
        cr: "CR-C",
        cycleId: 1309,
        dispatchedBy: ORCH,
        cap: { costUsd: 2 },
        cost: billed(1.4),
        spend: [
          { at: T + 10 * MINUTE, cost: billed(0.5) },
          { at: T + 30 * MINUTE, cost: billed(1.4) },
        ],
      },
      {
        id: "s-red-2",
        agentId: "red-2",
        role: "RED",
        lane: "role:RED",
        startedAt: T + 50 * MINUTE,
        endedAt: T + 70 * MINUTE,
        status: "done",
        cr: "CR-C",
        cycleId: 1309,
        dispatchedBy: ORCH,
        cap: { costUsd: 2 },
        cost: billed(0.6),
        spend: [{ at: T + 60 * MINUTE, cost: billed(0.6) }],
      },
      {
        id: "s-green-1",
        agentId: "green-1",
        role: "GREEN",
        lane: "role:GREEN",
        startedAt: T + 40 * MINUTE,
        endedAt: T + 80 * MINUTE,
        status: "done",
        cr: "CR-C",
        cycleId: 1309,
        dispatchedBy: ORCH,
        cap: { costUsd: 4 },
        cost: billed(2.72),
        spend: [{ at: T + 70 * MINUTE, cost: billed(2.72) }],
      },
      {
        id: "s-green-2",
        agentId: "green-2",
        role: "GREEN",
        lane: "role:GREEN",
        startedAt: T + 60 * MINUTE,
        endedAt: T + 100 * MINUTE,
        status: "abandoned",
        cr: "CR-C",
        cycleId: 1309,
        dispatchedBy: ORCH,
        cap: { costUsd: 4 },
        spend: [],
      },
      {
        id: "s-verify-1",
        agentId: "verify-1",
        role: "VERIFY",
        lane: "role:VERIFY",
        startedAt: T + 100 * MINUTE,
        endedAt: T + 105 * MINUTE,
        status: "unknown",
        cr: "CR-C",
        cycleId: 1311,
        dispatchedBy: ORCH,
        cap: { costUsd: 1.5 },
        cost: unsaid(1.2),
        spend: [{ at: T + 104 * MINUTE, cost: unsaid(1.2) }],
      },
      {
        id: "s-fix-1",
        agentId: "fix-1",
        role: "FIX",
        lane: "role:FIX",
        startedAt: T + 110 * MINUTE,
        endedAt: T + 160 * MINUTE,
        status: "done",
        cr: "CR-C",
        cycleId: 1312,
        dispatchedBy: ORCH,
        cap: { costUsd: 2.5 },
        cost: notional(3.38),
        spend: [
          { at: T + 130 * MINUTE, cost: notional(2) },
          { at: T + 155 * MINUTE, cost: notional(3.38) },
        ],
      },
      {
        id: "s-docs-1",
        agentId: "docs-1",
        role: "DOCS",
        lane: "role:DOCS",
        startedAt: T + 120 * MINUTE,
        endedAt: T + 130 * MINUTE,
        status: "done",
        cr: "CR-C",
        dispatchedBy: ORCH,
        spend: [],
      },
    ],
    runs: [
      {
        id: "r-b-1",
        agentId: "green-b",
        kind: "test",
        at: T - DAY + 20 * MINUTE,
        outcome: "passed",
        lane: "role:GREEN",
        session: "s-b-green",
        cr: "CR-B",
        cycleId: 1250,
      },
      { id: "r-red-1", agentId: "red-1", kind: "test", at: T + 12 * MINUTE, outcome: "failed", lane: "role:RED", session: "s-red-1", cr: "CR-C", cycleId: 1309 },
      { id: "r-unknown", agentId: "agent-RED-7", kind: "test", at: T + 15 * MINUTE, outcome: "passed", lane: "unknown" },
      { id: "r-red-2", agentId: "red-1", kind: "test", at: T + 30 * MINUTE, outcome: "passed", lane: "role:RED", session: "s-red-1", cr: "CR-C", cycleId: 1309 },
      { id: "r-green-1", agentId: "green-1", kind: "compile", at: T + 55 * MINUTE, outcome: "failed", lane: "role:GREEN", session: "s-green-1", cr: "CR-C", cycleId: 1309 },
      { id: "r-green-2", agentId: "green-2", kind: "test", at: T + 90 * MINUTE, outcome: "aborted", lane: "role:GREEN", session: "s-green-2", cr: "CR-C", cycleId: 1309 },
    ],
    states: [
      { session: "s-verify-1", lane: "role:VERIFY", at: T + 101 * MINUTE, state: "blocked" },
      { session: "s-verify-1", lane: "role:VERIFY", at: T + 103 * MINUTE, state: "working" },
    ],
    cycles: [
      { cycleId: 1201, planId: 120, cr: "CR-A", kind: "red-green", label: "the A work", startedAt: T - 2 * DAY + 5 * MINUTE, endedAt: T - 2 * DAY + 2 * HOUR },
      { cycleId: 1250, planId: 125, cr: "CR-B", kind: "red-green", label: "the B work", startedAt: T - DAY, endedAt: T - DAY + 85 * MINUTE },
      { cycleId: 1309, planId: 130, cr: "CR-C", kind: "red-green", label: "the C work", startedAt: T + 5 * MINUTE, endedAt: T + 100 * MINUTE },
      { cycleId: 1311, planId: 130, cr: "CR-C", kind: "verify", label: "verify C", startedAt: T + 100 * MINUTE, endedAt: T + 106 * MINUTE },
      { cycleId: 1312, planId: 130, cr: "CR-C", kind: "fix", label: "fix C", startedAt: T + 110 * MINUTE, endedAt: T + 165 * MINUTE },
    ],
    merges: [
      { cr: "CR-A", planId: 120, commit: "a1a1a1a", at: T - 2 * DAY + 2 * HOUR },
      { cr: "CR-B", planId: 125, commit: "b2b2b2b", at: T - DAY + 90 * MINUTE },
    ],
    events: [
      { id: 41, type: "ruling-asked", reporter: ORCH, lane: ORCH_LANE, at: T + 20 * MINUTE, cr: "CR-C", text: "which cap holds for FIX" },
      { id: 42, type: ODD_EVENT_TYPE, reporter: ORCH, lane: ORCH_LANE, at: T + 150 * MINUTE, cr: "CR-C", text: ODD_EVENT_TEXT },
    ],
    gates: [
      { id: "g-c-1", at: T + 140 * MINUTE, outcome: "failed", cr: "CR-C", lane: ORCH_LANE },
      { id: "g-c-2", at: T + 162 * MINUTE, outcome: "passed", cr: "CR-C", lane: ORCH_LANE },
    ],
    messages: [
      {
        store: "sandesh",
        id: 7001,
        at: T + 45 * MINUTE,
        subject: ODD_SUBJECT,
        from: { address: "Mainline - Timeline", project: "Timeline" },
        recipients: [{ address: "Mainline - Other", project: "Other" }],
        lane: ORCH_LANE,
      },
    ],
  };
}

/** Each CR's first and last instant of record, and each wave's and release's. */
export interface Extents {
  [scope: string]: { first: number; last: number } | null;
}

/** The scope a request names: `cr:<cr>`, `release:<r>/wave:<w>` or `release:<r>`. */
export function scopeKeyOf(url: URL): string {
  const cr = url.searchParams.get("cr");
  const release = url.searchParams.get("release");
  const wave = url.searchParams.get("wave");
  if (cr !== null) return `cr:${cr}`;
  if (wave !== null) return `release:${release}/wave:${wave}`;
  return `release:${release}`;
}

export function defaultExtents(): Extents {
  return {
    "cr:CR-OLD": { first: T - 45 * DAY, last: T - 5 * DAY },
    "cr:CR-A": { first: T - 2 * DAY + 5 * MINUTE, last: T - 2 * DAY + 2 * HOUR },
    "cr:CR-B": { first: T - DAY, last: T - DAY + 90 * MINUTE },
    "cr:CR-C": { first: T + 5 * MINUTE, last: T + 165 * MINUTE },
    "cr:CR-D": null,
    "release:0.9.0/wave:1": { first: T - 45 * DAY, last: T - 5 * DAY },
    "release:0.9.0": { first: T - 45 * DAY, last: T - 5 * DAY },
    "release:1.1.0/wave:12": { first: T - 2 * DAY + 5 * MINUTE, last: T - DAY + 90 * MINUTE },
    "release:1.1.0/wave:13": { first: T + 5 * MINUTE, last: T + 165 * MINUTE },
    "release:1.1.0": { first: T - 2 * DAY + 5 * MINUTE, last: T + 165 * MINUTE },
  };
}

// ── the board's answer to a stretch ────────────────────────────────────────

function spanIn(start: number, end: number | undefined, since: number, until: number, now: number): boolean {
  return start < until && (end ?? now) > since;
}

function pointIn(at: number, since: number, until: number): boolean {
  return at >= since && at < until;
}

const sameKind = (a: CostWire, b: CostWire): boolean => a.source === b.source && a.notional === b.notional;
const rank = (c: CostWire): number => (c.source === "harness" ? 3 : c.notional === undefined ? 2 : c.notional ? 1 : 0);

function addCost(into: CostWire[], cost: CostWire): void {
  const held = into.find((c) => sameKind(c, cost));
  if (held !== undefined) held.usd = Math.round((held.usd + cost.usd) * 100) / 100;
  else into.push({ ...cost });
  into.sort((a, b) => rank(a) - rank(b));
}

/** A lane's sessions' spend, read as the queue reads a CR's. */
export function laneSpend(sessions: readonly SessionRec[]): LaneSpendWire {
  const costs: CostWire[] = [];
  const capped: CostWire[] = [];
  let unpriced = 0;
  let uncapped = 0;
  let capUsd: number | undefined;
  for (const s of sessions) {
    const cap = s.cap?.costUsd;
    if (typeof cap === "number") capUsd = (capUsd ?? 0) + cap;
    else uncapped += 1;
    if (s.cost === undefined) {
      unpriced += 1;
      continue;
    }
    addCost(costs, s.cost);
    if (typeof cap === "number") addCost(capped, s.cost);
  }
  const cappedUsd = capped.reduce((sum, c) => sum + c.usd, 0);
  const out: LaneSpendWire = { sessions: sessions.length, costs, unpriced, capped, uncapped, over: false };
  if (capUsd !== undefined) {
    out.capUsd = capUsd;
    out.over = cappedUsd > capUsd;
  }
  return out;
}

function laneOf(id: string, sessions: readonly SessionRec[]): LaneWire {
  const spend = laneSpend(sessions.filter((s) => s.lane === id));
  if (id === "unknown") return { id, kind: "unknown", spend };
  if (id.startsWith("orchestrator:")) return { id, kind: "orchestrator", orchestrator: id.slice("orchestrator:".length), spend };
  return { id, kind: "role", role: id.slice("role:".length), spend };
}

/** The board's answer to the stretch [since, until) of `records`, its open spans reaching `now`. */
export function stretchOf(records: Records, since: number, until: number, now: number): StretchBody {
  const sessions = records.sessions
    .filter((s) => spanIn(s.startedAt, s.endedAt, since, until, now))
    .map((s) => {
      const before = s.spend.filter((p) => p.at < since);
      const lead = before.length > 0 ? [before[before.length - 1]!] : [];
      return { ...s, spend: [...lead, ...s.spend.filter((p) => pointIn(p.at, since, until))] };
    });
  const runs = records.runs.filter((r) => pointIn(r.at, since, until));
  const states = records.states.filter((r) => pointIn(r.at, since, until));
  const cycles = records.cycles.filter((c) => spanIn(c.startedAt, c.endedAt, since, until, now));
  const merges = records.merges.filter((m) => pointIn(m.at, since, until));
  const events = records.events.filter((e) => pointIn(e.at, since, until));
  const gates = (records.gates ?? []).filter((g) => pointIn(g.at, since, until));
  const messages = records.messages.filter((m) => pointIn(m.at, since, until));
  const laneIds = new Set<string>([
    ...sessions.map((s) => s.lane),
    ...runs.map((r) => r.lane),
    ...states.map((s) => s.lane),
    ...events.map((e) => e.lane),
    ...gates.map((g) => g.lane),
    ...messages.map((m) => m.lane),
  ]);
  return {
    ok: true,
    since,
    until,
    reach: records.reach,
    lanes: [...laneIds].sort().map((id) => laneOf(id, sessions)),
    sessions,
    runs,
    states,
    cycles,
    merges,
    events,
    gates,
    messages,
  };
}

/** The extent answer for a scope `extents` holds, or the board's 404 for one it does not. */
export function extentAnswerOf(extents: Extents, url: URL): { status: number; body: unknown } {
  const key = scopeKeyOf(url);
  if (!(key in extents)) return { status: 404, body: { ok: false, error: `no records scope: ${key}` } };
  const scope: Record<string, string> = {};
  for (const name of ["cr", "release", "wave"]) {
    const value = url.searchParams.get(name);
    if (value !== null) scope[name] = value;
  }
  return { status: 200, body: { ok: true, scope, extent: extents[key] ?? null } };
}

/** The stretch a timeline read asked for. */
export function stretchAsked(url: URL): { since: number; until: number } {
  return { since: Number(url.searchParams.get("since")), until: Number(url.searchParams.get("until")) };
}

/** `HH:MM` of `ms` in `zone`, 24-hour, as the board's other clocks read. */
export function clockIn(ms: number, zone: string = ZONE): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("hour")}:${get("minute")}`;
}

/** `MM-DD` of `ms` in `zone`, as the board's other days read (`YYYY-MM-DD` holds it). */
export function dayIn(ms: number, zone: string = ZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, month: "2-digit", day: "2-digit" }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}-${get("day")}`;
}
