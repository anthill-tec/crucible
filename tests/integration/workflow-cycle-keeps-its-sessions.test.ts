// Workflow keeps its agents' sessions, in Now and in History: a cycle lists
// its sessions, one line each, and sums their spend as build, check or
// rework by the cycle's kind, saying how much of it went unpriced; a CR's
// work outside any cycle (a gap analysis, say) shows on the CR, once, above
// its cycles. A cycle with no session looks as it does today.
//
// Design: storyboard F30 (`.lavish/crucible-v2-design.html`, `#f30`), with two
// rulings: a cycle's cost shows beside its tokens, a notional one marked; and
// a gate's own spend isn't drawn (a non-goal, so nothing here pins it).
//
// What the page reads and hears (the board's side is its own suites'):
//   - `GET /api/v2/projects/<key>/sessions?ofCycle=<id>&ofCr=<cr>&newestOf=…`
//     answers `{ok, sessions, totalCount}`, the union of its selections,
//     newest first; with no selection at all it answers every session the
//     project holds. `ofCycle` is every session attributed to that cycle,
//     `ofCr` every session that names that CR and no cycle.
//   - A session's report is announced on the stream as a `sessions` frame.
//   - What a session costs is `sessionCost` / `sessionTokens`
//     (public/app-logic.mjs), the rule the agent card already draws by.
//
// The parts these tests read, by `data-testid` (the contract GREEN builds to;
// figures and states are pinned, never whole sentences or colours):
//   session-line          one per session, inside its cycle's row (Now's
//                         `cycle-row`, History's `lens-cycle-row`) or inside
//                         its CR's `cr-sessions`; `data-session-id` is the
//                         session's id. Inside it:
//     session-line-role     its role, or role unknown
//     session-line-model    its model, or model unknown
//     session-line-end      how it ended (done | abandoned | end unknown), or
//                           running while it is open
//     session-line-verdict  its verdict, only when it has one
//     session-line-time     its time: to its end, to its last sign of life
//                           once abandoned, so far while it runs
//   cycle-spend           once on a cycle row that has a session, never on
//                         one that has none; `data-spend-kind` build | check |
//                         rework by the cycle's kind (red-green | verify |
//                         fix), and the same word in its text. Inside it:
//     cycle-spend-tokens    the sessions' tokens, summed (work and context)
//     cycle-spend-cost      one per kind of cost it sums, never one figure
//                           over two kinds: `data-cost-source` board |
//                           harness (whose figure, as `sessionCost` says) and
//                           `data-notional` "true" | "false"; its text holds
//                           the sum in dollars
//     cycle-spend-unpriced  only when a session had no cost at all; its text
//                           holds how many
//   cr-sessions           the CR's own work, once per CR on the page, above
//                         its cycles and inside none of them; `data-cr` is
//                         the CR.
//
// Drives the REAL public/app.js under happy-dom through the shared mount
// (tests/helpers/ui-mount.ts), a fixture fetch that reads the board at call
// time, and the shared fake EventSource, so a test fires a real stream frame.
// The clock is set with `setSystemTime`, never slept for.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { actThenSettle, mountUi, settleReads, uiFetchLog, unmountUi, waitUntil } from "../helpers/ui-mount";
import { settleDom } from "../helpers/dom-settle";
import { singleReleaseHistoryStub, type HistoryStubResponse } from "../helpers/history-stub";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";

const KEY = "proj-workflow-sessions";
// 06:00 UTC: no minute these tests use crosses a local midnight.
const T0 = Date.UTC(2026, 11, 19, 6, 0, 0);
const MIN = 60_000;

// ── the board ──────────────────────────────────────────────────────────────

interface AgentRecord {
  agentId: string;
  projectKey: string;
  liveness: "online" | "stale" | "tombstoned";
  status?: string;
  message?: string;
  lastSeen?: number;
}

type Spend = { tokens?: Record<string, number>; contextTokens?: number; costUsd?: number };

interface SessionRecord {
  id: string;
  agentId: string;
  role: string;
  model?: string;
  billing?: "plan" | "pay-per-token";
  startedAt: number;
  endedAt?: number;
  endState?: "done" | "abandoned" | "unknown";
  verdict?: string;
  spend?: Spend;
  derivedCost?: { usd: number; notional?: boolean };
  attribution: { scope: "cycle"; cycleId: number; cr: string } | { scope: "cr"; cr: string } | { scope: "project" };
  latestState?: { state: string; at: number };
  status: "open" | "abandoned" | "ended";
  lastSeen: number;
}

interface CycleRecord {
  id: number;
  label: string;
  kind: "red-green" | "verify" | "fix";
  status: "pending" | "active" | "done" | "skipped" | "failed";
  activatedAt?: number;
  doneAt?: number;
}

interface PlanRecord {
  planId: number;
  cr: string;
  projectKey: string;
  status: "open" | "closed" | "aborted";
  wave: string;
  cycles: CycleRecord[];
  closedAt?: number;
  merge?: { commit: string };
}

interface TestRunEvent {
  id: string;
  projectKey: string;
  agentId: string;
  kind: "test";
  tier: string;
  timestamp: number;
  total: number;
  passed: number;
  failed: number;
  pending: number;
  context: { cycleId: number };
}

interface Board {
  agents: AgentRecord[];
  sessions: SessionRecord[];
  plans: PlanRecord[];
  events: TestRunEvent[];
  /** The `/history` answer; the plans' own single release when absent. */
  history?: HistoryStubResponse;
  /** When true, the sessions list read is answered 500. */
  sessionsReadFails: boolean;
  /** The roadmap's queue entries and release proposals; none when absent. */
  queue?: unknown[];
  proposals?: unknown[];
  /** While set, each sessions list read it holds waits for the promise it returns, then is answered from the board as it is then. */
  holdSessionsRead?: (url: URL) => Promise<void> | null;
}

function boardOf(parts: Partial<Board>): Board {
  return { agents: [], sessions: [], plans: [], events: [], sessionsReadFails: false, ...parts };
}

function agent(agentId: string): AgentRecord {
  return { agentId, projectKey: KEY, liveness: "online", status: "idle", message: `${agentId} is working`, lastSeen: T0 - 4_000 };
}

function cycle(id: number, label: string, kind: CycleRecord["kind"], status: CycleRecord["status"]): CycleRecord {
  const timed = status === "done" || status === "skipped" ? { activatedAt: T0 - 5 * 60 * MIN, doneAt: T0 - 4 * 60 * MIN } : {};
  return { id, label, kind, status, ...(status === "active" ? { activatedAt: T0 - 60 * MIN } : timed) };
}

function plan(planId: number, cr: string, status: PlanRecord["status"], wave: string, cycles: CycleRecord[]): PlanRecord {
  return {
    planId,
    cr,
    projectKey: KEY,
    status,
    wave,
    cycles,
    ...(status === "open" ? {} : { closedAt: Math.floor((T0 - 3 * 60 * MIN) / 1000) }),
    ...(status === "closed" ? { merge: { commit: "abc1234" } } : {}),
  };
}

/** A session that ended done `minutes` after it started. */
function endedSession(
  id: string,
  agentId: string,
  role: string,
  attribution: SessionRecord["attribution"],
  minutes: number,
  extra: Partial<SessionRecord> = {},
): SessionRecord {
  const startedAt = T0 - 3 * 60 * MIN;
  return {
    id,
    agentId,
    role,
    model: "opus",
    startedAt,
    endedAt: startedAt + minutes * MIN,
    endState: "done",
    attribution,
    status: "ended",
    lastSeen: startedAt + minutes * MIN,
    ...extra,
  };
}

const onCycle = (cycleId: number, cr: string): SessionRecord["attribution"] => ({ scope: "cycle", cycleId, cr });
const onCr = (cr: string): SessionRecord["attribution"] => ({ scope: "cr", cr });

// ── storyboard F30's CR: a plan open in Now ────────────────────────────────

const CR = "ALPHA-7";

function f30Plan(): PlanRecord {
  return plan(41, CR, "open", "13", [
    cycle(1309, "the card shows its session", "red-green", "done"),
    cycle(1311, "verify the card", "verify", "done"),
    cycle(1312, "fix the card", "fix", "active"),
    cycle(1313, "the cycle keeps its sessions", "red-green", "pending"),
  ]);
}

/** F30's sessions: a gap analysis before the plan, RED and GREEN on 1309, VERIFY on 1311, two FIX sessions of one agent on 1312. */
function f30Sessions(): SessionRecord[] {
  return [
    endedSession("ses-gap", "alpha-orchestrator", "ORCHESTRATOR", onCr(CR), 6, {
      startedAt: T0 - 5 * 60 * MIN,
      endedAt: T0 - 5 * 60 * MIN + 6 * MIN,
      lastSeen: T0 - 5 * 60 * MIN + 6 * MIN,
      spend: { tokens: { input: 30_000, output: 8_000 } },
      derivedCost: { usd: 0.4, notional: false },
    }),
    // 175k + 20k + 12k context = 207k; 165k + 30k + 10k context = 205k: 412k.
    endedSession("ses-red", "alpha-red", "RED", onCycle(1309, CR), 9, {
      spend: { tokens: { input: 175_000, output: 20_000 }, contextTokens: 12_000 },
      derivedCost: { usd: 2.1, notional: false },
    }),
    endedSession("ses-green", "alpha-green", "GREEN", onCycle(1309, CR), 14, {
      spend: { tokens: { input: 165_000, output: 30_000 }, contextTokens: 10_000 },
      derivedCost: { usd: 3.4, notional: false },
    }),
    endedSession("ses-verify", "alpha-verify", "VERIFY", onCycle(1311, CR), 12, {
      model: "gpt-5",
      verdict: "CHANGES-NEEDED",
      spend: { tokens: { input: 100_000, output: 20_000 } },
      derivedCost: { usd: 1.2, notional: false },
    }),
    // The same agent id twice on the fix cycle: a crash, then a new session.
    {
      id: "ses-fix-1",
      agentId: "alpha-fix",
      role: "FIX",
      model: "sonnet",
      startedAt: T0 - 40 * MIN,
      spend: { tokens: { input: 60_000, output: 10_000 } },
      derivedCost: { usd: 0.7, notional: false },
      attribution: onCycle(1312, CR),
      status: "abandoned",
      lastSeen: T0 - 31 * MIN,
    },
    {
      id: "ses-fix-2",
      agentId: "alpha-fix",
      role: "FIX",
      model: "sonnet",
      startedAt: T0 - 20 * MIN,
      spend: { tokens: { input: 70_000, output: 10_000 } },
      derivedCost: { usd: 0.8, notional: false },
      attribution: onCycle(1312, CR),
      latestState: { state: "working", at: T0 - 19 * MIN },
      status: "open",
      lastSeen: T0 - 10_000,
    },
  ];
}

function f30Board(extra: Partial<Board> = {}): Board {
  return boardOf({ agents: [agent("alpha-fix")], plans: [f30Plan()], sessions: f30Sessions(), ...extra });
}

// ── the fixture fetch ──────────────────────────────────────────────────────

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The sessions list read, as the board answers it: the union of the selections, or every session. */
function sessionsAnswer(board: Board, params: URLSearchParams): SessionRecord[] {
  const newestOf = params.getAll("newestOf").filter((v) => v.length > 0);
  const ofCycle = params.getAll("ofCycle").map(Number);
  const ofCr = params.getAll("ofCr").filter((v) => v.length > 0);
  const byNewest = (a: SessionRecord, b: SessionRecord): number => b.startedAt - a.startedAt;
  if (newestOf.length === 0 && ofCycle.length === 0 && ofCr.length === 0) return [...board.sessions].sort(byNewest);
  const picked = new Set<SessionRecord>();
  for (const id of newestOf) {
    const newest = board.sessions.filter((s) => s.agentId === id).sort(byNewest)[0];
    if (newest !== undefined) picked.add(newest);
  }
  for (const s of board.sessions) {
    if (s.attribution.scope === "cycle" && ofCycle.includes(s.attribution.cycleId)) picked.add(s);
    if (s.attribution.scope === "cr" && ofCr.includes(s.attribution.cr)) picked.add(s);
  }
  return [...picked].sort(byNewest);
}

function answerFrom(board: Board) {
  return (raw: string): Response | Promise<Response> => {
    const url = new URL(raw, "http://localhost");
    const p = url.pathname;
    const one = /^\/api\/v2\/projects\/[^/]+\/sessions\/([^/]+)$/.exec(p);
    if (one !== null) {
      const s = board.sessions.find((x) => x.id === decodeURIComponent(one[1]!));
      if (s === undefined) return json(404, { ok: false, error: `unknown session: ${one[1]}` });
      return json(200, { ok: true, session: { ...s, telemetry: [], telemetryCount: 0 } });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/sessions$/.test(p)) {
      const held = board.holdSessionsRead?.(url) ?? null;
      if (held !== null) {
        return held.then(() => {
          const sessions = sessionsAnswer(board, url.searchParams);
          return json(200, { ok: true, sessions, totalCount: sessions.length });
        });
      }
      if (board.sessionsReadFails) return json(500, { ok: false, error: "the board failed the read" });
      const sessions = sessionsAnswer(board, url.searchParams);
      return json(200, { ok: true, sessions, totalCount: sessions.length });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) {
      return json(200, board.history ?? singleReleaseHistoryStub(board.plans));
    }
    if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return json(200, { ok: true, plans: board.plans });
    if (/^\/api\/v2\/projects\/[^/]+\/release-proposals/.test(p)) {
      const proposals = board.proposals ?? [];
      return json(200, { ok: true, proposals, totalCount: proposals.length });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/releases/.test(p)) return json(200, { ok: true, releases: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/queue/.test(p)) return json(200, { ok: true, entries: board.queue ?? [] });
    if (p === "/api/v2/projects") {
      return json(200, {
        ok: true,
        projects: [
          {
            key: KEY,
            name: KEY,
            type: "backend",
            agentsOnline: board.agents.filter((a) => a.liveness === "online").length,
            agentsTotal: board.agents.length,
            active: true,
            lastActivity: T0,
          },
        ],
      });
    }
    if (p.startsWith("/api/v2/agents")) return json(200, { ok: true, agents: board.agents });
    if (p.startsWith("/api/v2/events")) return json(200, { ok: true, events: board.events, openRuns: [] });
    if (p.startsWith("/api/v2/health")) return json(200, { ok: true, version: "2.0.0-test", counts: { events: 0 } });
    if (p.startsWith("/api/v2/quota")) return json(200, { ok: true, plans: [] });
    return json(404, { ok: false, error: `unscripted url ${raw}` });
  };
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

/** Mount the project's workspace on `board`, open the stream, and show the Workflow tab. */
async function mountWorkflow(board: Board): Promise<void> {
  stream = null;
  await mountUi({
    pathname: `/p/${KEY}`,
    fetch: answerFrom(board),
    beforeBoot: () =>
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      ),
  });
  live().open();
  await settleReads();
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
    (t) => squash(t) === "Workflow",
  );
  expect(tab, "the workspace has a Workflow tab").toBeDefined();
  await actThenSettle(() => tab!.click());
}

async function remount(board: Board): Promise<void> {
  await unmountUi();
  restoreEventSource();
  await mountWorkflow(board);
}

function live(): FakeEventSource {
  if (stream === null) throw new Error("the page opened no stream");
  return stream;
}

async function sessionsFrame(): Promise<void> {
  await actThenSettle(() => live().dispatch("sessions", KEY));
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function workflow(): HTMLElement {
  const now = document.querySelector<HTMLElement>('[data-testid="workflow-panes-card"]');
  expect(now, "the Workflow tab shows its Now and History panes").not.toBeNull();
  return now!;
}

function historyPane(): HTMLElement {
  const history = document.querySelector<HTMLElement>('[data-testid="workflow-history"]');
  expect(history, "the Workflow tab shows History").not.toBeNull();
  return history!;
}

/** The one row of cycle `id`, in Now or in History. */
function rowOf(id: number): HTMLElement {
  const rows = workflow().querySelectorAll<HTMLElement>(
    `[data-testid="cycle-row"][data-cycle-id="${id}"], [data-testid="lens-cycle-row"][data-cycle-id="${id}"]`,
  );
  expect(rows, `Workflow shows exactly one row for cycle ${id}`).toHaveLength(1);
  return rows[0]!;
}

function linesIn(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-testid="session-line"]'));
}

function idsIn(root: ParentNode): string[] {
  return linesIn(root)
    .map((l) => l.getAttribute("data-session-id") ?? "")
    .sort();
}

/** The one line of session `id` inside `root`. */
function lineOf(root: ParentNode, id: string): HTMLElement {
  const lines = linesIn(root).filter((l) => l.getAttribute("data-session-id") === id);
  expect(lines, `exactly one line for session ${id}`).toHaveLength(1);
  return lines[0]!;
}

function part(line: HTMLElement, name: string): string {
  const parts = line.querySelectorAll(`[data-testid="session-line-${name}"]`);
  expect(parts, `the line shows exactly one session-line-${name}`).toHaveLength(1);
  return squash(parts[0]);
}

function partCount(line: HTMLElement, name: string): number {
  return line.querySelectorAll(`[data-testid="session-line-${name}"]`).length;
}

function spendOf(row: HTMLElement): HTMLElement {
  const spends = row.querySelectorAll<HTMLElement>('[data-testid="cycle-spend"]');
  expect(spends, "the cycle shows exactly one sum of its sessions").toHaveLength(1);
  return spends[0]!;
}

interface CostPart {
  source: string | null;
  notional: string | null;
  text: string;
}

function costsOf(spend: HTMLElement): CostPart[] {
  return Array.from(spend.querySelectorAll<HTMLElement>('[data-testid="cycle-spend-cost"]'))
    .map((el) => ({ source: el.getAttribute("data-cost-source"), notional: el.getAttribute("data-notional"), text: squash(el) }))
    .sort((a, b) => `${a.source}${a.notional}`.localeCompare(`${b.source}${b.notional}`));
}

function dollarsIn(text: string): string[] {
  return text.match(/\$\d+\.\d\d/g) ?? [];
}

/** How many sessions the sum says it could not price, or null when it says none. */
function unpricedOf(spend: HTMLElement): number | null {
  const els = spend.querySelectorAll('[data-testid="cycle-spend-unpriced"]');
  expect(els.length, "the sum says at most once what it could not price").toBeLessThanOrEqual(1);
  if (els.length === 0) return null;
  const n = squash(els[0]).match(/\d+/);
  expect(n, "the unpriced part names a count").not.toBeNull();
  return Number(n![0]);
}

function crSessionsIn(root: ParentNode, cr: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="cr-sessions"][data-cr="${cr}"]`));
}

function insideAnyCycleRow(el: Element): boolean {
  return el.closest('[data-testid="cycle-row"], [data-testid="lens-cycle-row"]') !== null;
}

function precedes(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** History's group for `cr` (the first, when an aborted plan and a re-filed one both show). */
function groupOf(cr: string): HTMLElement {
  const group = historyPane().querySelector<HTMLElement>(`[data-testid="cr-group"][data-cr="${cr}"]`);
  expect(group, `History shows a group for ${cr}`).not.toBeNull();
  return group!;
}

async function openGroup(cr: string): Promise<HTMLElement> {
  const group = groupOf(cr);
  const toggle = group.querySelector<HTMLElement>('[data-testid="cr-group-toggle"]');
  expect(toggle, `${cr}'s group has its toggle`).not.toBeNull();
  await actThenSettle(() => toggle!.click());
  return groupOf(cr);
}

/** Every sessions list read the page made since `from`, as parsed urls. */
function sessionListReads(from = 0): URL[] {
  return uiFetchLog
    .slice(from)
    .map((u) => new URL(u, "http://localhost"))
    .filter((u) => /^\/api\/v2\/projects\/[^/]+\/sessions$/.test(u.pathname));
}

/** Every cycle id those reads asked for, once per asking, in order. */
function askedCycles(reads: URL[]): number[] {
  return reads.flatMap((u) => u.searchParams.getAll("ofCycle").map(Number)).sort((a, b) => a - b);
}

function askedCrs(reads: URL[]): string[] {
  return reads.flatMap((u) => u.searchParams.getAll("ofCr")).sort();
}

function unselectedReads(reads: URL[]): URL[] {
  return reads.filter((u) => !["newestOf", "ofCycle", "ofCr"].some((name) => u.searchParams.getAll(name).length > 0));
}

// ═══════════════════════════════════════════════════════════════════════════

describe("a cycle lists its sessions, one line each", () => {
  test("each session reads its role, its model, how it ended, its verdict when it has one, and its time", async () => {
    setSystemTime(T0);
    await mountWorkflow(f30Board());

    const build = rowOf(1309);
    expect(idsIn(build)).toEqual(["ses-green", "ses-red"]);
    const red = lineOf(build, "ses-red");
    expect(part(red, "role")).toBe("RED");
    expect(part(red, "model")).toBe("opus");
    expect(part(red, "end")).toBe("done");
    expect(part(red, "time")).toMatch(/^9m\b/);
    expect(partCount(red, "verdict"), "RED reported no verdict").toBe(0);
    const green = lineOf(build, "ses-green");
    expect(part(green, "role")).toBe("GREEN");
    expect(part(green, "end")).toBe("done");
    expect(part(green, "time")).toMatch(/^14m\b/);
    expect(partCount(green, "verdict")).toBe(0);

    const check = rowOf(1311);
    expect(idsIn(check)).toEqual(["ses-verify"]);
    const verify = lineOf(check, "ses-verify");
    expect(part(verify, "role")).toBe("VERIFY");
    expect(part(verify, "model")).toBe("gpt-5");
    expect(part(verify, "end")).toBe("done");
    expect(part(verify, "verdict")).toBe("CHANGES-NEEDED");
    expect(part(verify, "time")).toMatch(/^12m\b/);
  });

  test("an agent id used again, as in a fix cycle, is a line for each session: the abandoned one, and the one that runs", async () => {
    setSystemTime(T0);
    await mountWorkflow(f30Board());

    const fix = rowOf(1312);
    expect(idsIn(fix)).toEqual(["ses-fix-1", "ses-fix-2"]);
    const crashed = lineOf(fix, "ses-fix-1");
    expect(part(crashed, "role")).toBe("FIX");
    expect(part(crashed, "model")).toBe("sonnet");
    expect(part(crashed, "end")).toBe("abandoned");
    // To its last sign of life: 40 minutes ago to 31 minutes ago.
    expect(part(crashed, "time")).toMatch(/^9m\b/);
    const running = lineOf(fix, "ses-fix-2");
    expect(part(running, "end")).toBe("running");
    // So far: started 20 minutes ago.
    expect(part(running, "time")).toMatch(/^20m\b/);
    expect(partCount(running, "verdict")).toBe(0);
  });

  // Storyboard F27, *The card says what is unknown, and cuts no word*: what
  // is unknown is named, never a bare "unknown", here as on the agent's card.
  test("what nobody reported is named: a session with no model, whose end is unknown, reads model unknown and end unknown", async () => {
    setSystemTime(T0);
    const { model: _model, ...bare } = endedSession("ses-bare", "alpha-red", "RED", onCycle(1309, CR), 5, {
      endState: "unknown",
    });
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions: [bare] }));

    const line = lineOf(rowOf(1309), "ses-bare");
    expect(part(line, "role")).toBe("RED");
    expect(part(line, "model")).toBe("model unknown");
    expect(part(line, "end")).toBe("end unknown");
    expect(part(line, "time")).toMatch(/^5m\b/);
    expect(squash(line).split(" · "), "no part of the line is a bare unknown").not.toContain("unknown");
  });

  test("a session with nothing reported but its start names each unknown fact, in Now and in History alike", async () => {
    setSystemTime(T0);
    const { model: _m, role: _r, ...nowBare } = endedSession("ses-now-bare", "alpha-red", "RED", onCycle(1309, CR), 5, {
      endState: "unknown",
    });
    const closed = plan(51, "GAMMA-4", "closed", "12", [cycle(701, "the first cycle", "red-green", "done")]);
    const { model: _m2, role: _r2, ...pastBare } = endedSession(
      "ses-past-bare",
      "gamma-red",
      "RED",
      onCycle(701, "GAMMA-4"),
      8,
      { endState: "unknown" },
    );
    await mountWorkflow(
      boardOf({ plans: [f30Plan(), closed], sessions: [nowBare, pastBare] as SessionRecord[] }),
    );

    const now = lineOf(rowOf(1309), "ses-now-bare");
    expect(part(now, "role")).toBe("role unknown");
    expect(part(now, "model")).toBe("model unknown");
    expect(part(now, "end")).toBe("end unknown");
    expect(squash(now).split(" · ")).not.toContain("unknown");

    await openGroup("GAMMA-4");
    const past = lineOf(rowOf(701), "ses-past-bare");
    expect(part(past, "role")).toBe("role unknown");
    expect(part(past, "model")).toBe("model unknown");
    expect(part(past, "end")).toBe("end unknown");
    expect(part(past, "time")).toMatch(/^8m\b/);
    expect(squash(past).split(" · ")).not.toContain("unknown");
  });

  test("an abandoned session stays visible under its cycle after its agent is pruned from the rail", async () => {
    setSystemTime(T0);
    const crashed: SessionRecord = {
      id: "ses-crashed",
      agentId: "alpha-red-crashed",
      role: "RED",
      model: "opus",
      startedAt: T0 - 50 * MIN,
      spend: { tokens: { input: 40_000 } },
      derivedCost: { usd: 0.5 },
      attribution: onCycle(1309, CR),
      status: "abandoned",
      lastSeen: T0 - 42 * MIN,
    };
    // The board no longer lists the agent: it was pruned.
    await mountWorkflow(boardOf({ agents: [agent("alpha-fix")], plans: [f30Plan()], sessions: [crashed] }));

    const rail = Array.from(document.querySelectorAll('[data-testid="agent-row"]')).filter((c) =>
      squash(c.querySelector(".app-agent-id")).includes("alpha-red-crashed"),
    );
    expect(rail, "the pruned agent has no card").toHaveLength(0);
    const line = lineOf(rowOf(1309), "ses-crashed");
    expect(part(line, "end")).toBe("abandoned");
    expect(part(line, "role")).toBe("RED");
    expect(part(line, "time")).toMatch(/^8m\b/);
  });

  test("a skipped cycle keeps its own sessions", async () => {
    setSystemTime(T0);
    const skippedPlan = plan(42, CR, "open", "13", [
      cycle(1320, "a cycle skipped", "red-green", "skipped"),
      cycle(1321, "the cycle after it", "red-green", "active"),
    ]);
    const before = endedSession("ses-before-skip", "alpha-red", "RED", onCycle(1320, CR), 7, { endState: "abandoned" });
    const after = endedSession("ses-after-skip", "alpha-red", "RED", onCycle(1321, CR), 3);
    await mountWorkflow(boardOf({ plans: [skippedPlan], sessions: [before, after] }));

    expect(idsIn(rowOf(1320))).toEqual(["ses-before-skip"]);
    expect(part(lineOf(rowOf(1320), "ses-before-skip"), "end")).toBe("abandoned");
    expect(idsIn(rowOf(1321))).toEqual(["ses-after-skip"]);
  });

  test("a cycle with no session draws no line and no sum, and reads as it does on a board with no sessions, beside a cycle that has them", async () => {
    setSystemTime(T0);
    await mountWorkflow(boardOf({ plans: [f30Plan()] }));
    const today = squash(rowOf(1313));

    await remount(f30Board());
    expect(idsIn(rowOf(1309)), "the cycle beside it lists its sessions").toEqual(["ses-green", "ses-red"]);
    const empty = rowOf(1313);
    expect(linesIn(empty)).toHaveLength(0);
    expect(empty.querySelectorAll('[data-testid="cycle-spend"]')).toHaveLength(0);
    expect(squash(empty)).toBe(today);
  });
});

describe("a cycle's spend reads as build, check or rework by its kind, and says when part of it is unknown", () => {
  test("red-green is build, verify is check, fix is rework, each with its sessions' tokens and cost", async () => {
    setSystemTime(T0);
    await mountWorkflow(f30Board());

    const build = spendOf(rowOf(1309));
    expect(build.getAttribute("data-spend-kind")).toBe("build");
    expect(squash(build)).toContain("build");
    expect(squash(build.querySelector('[data-testid="cycle-spend-tokens"]'))).toContain("412k");
    expect(costsOf(build)).toEqual([{ source: "board", notional: "false", text: expect.stringContaining("$5.50") }]);
    expect(unpricedOf(build), "every session of 1309 has a price").toBeNull();

    const check = spendOf(rowOf(1311));
    expect(check.getAttribute("data-spend-kind")).toBe("check");
    expect(squash(check)).toContain("check");
    expect(squash(check.querySelector('[data-testid="cycle-spend-tokens"]'))).toContain("120k");
    expect(costsOf(check)).toEqual([{ source: "board", notional: "false", text: expect.stringContaining("$1.20") }]);

    const rework = spendOf(rowOf(1312));
    expect(rework.getAttribute("data-spend-kind")).toBe("rework");
    expect(squash(rework)).toContain("rework");
    // The abandoned session's spend counts with the running one's: 70k + 80k.
    expect(squash(rework.querySelector('[data-testid="cycle-spend-tokens"]'))).toContain("150k");
    expect(costsOf(rework)).toEqual([{ source: "board", notional: "false", text: expect.stringContaining("$1.50") }]);
  });

  test("a sum says how many of its sessions had no price, and adds up only the ones that had", async () => {
    setSystemTime(T0);
    const sessions = [
      endedSession("ses-a", "alpha-red", "RED", onCycle(1309, CR), 4, { spend: { tokens: { input: 10_000 } }, derivedCost: { usd: 1, notional: false } }),
      endedSession("ses-b", "alpha-green", "GREEN", onCycle(1309, CR), 4, { spend: { tokens: { input: 10_000 } }, derivedCost: { usd: 2, notional: false } }),
      endedSession("ses-c", "alpha-green", "GREEN", onCycle(1309, CR), 4, { spend: { tokens: { input: 10_000 } } }),
    ];
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions }));

    const spend = spendOf(rowOf(1309));
    expect(costsOf(spend)).toEqual([{ source: "board", notional: "false", text: expect.stringContaining("$3.00") }]);
    expect(unpricedOf(spend)).toBe(1);
  });

  test("a sum none of whose sessions had a price shows no cost at all, never $0.00, and says how many", async () => {
    setSystemTime(T0);
    const sessions = [
      endedSession("ses-v1", "alpha-verify", "VERIFY", onCycle(1311, CR), 4, { spend: { tokens: { input: 10_000 } } }),
      endedSession("ses-v2", "alpha-verify", "VERIFY", onCycle(1311, CR), 6),
    ];
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions }));

    const spend = spendOf(rowOf(1311));
    expect(spend.getAttribute("data-spend-kind")).toBe("check");
    expect(costsOf(spend)).toEqual([]);
    expect(dollarsIn(squash(spend))).toEqual([]);
    expect(unpricedOf(spend)).toBe(2);
  });

  test("a sum that mixes a plan's notional cost with a billed one keeps them apart, the notional one marked", async () => {
    setSystemTime(T0);
    const sessions = [
      endedSession("ses-plan", "alpha-red", "RED", onCycle(1309, CR), 4, {
        billing: "plan",
        spend: { tokens: { input: 10_000 } },
        derivedCost: { usd: 2, notional: true },
      }),
      endedSession("ses-billed", "alpha-green", "GREEN", onCycle(1309, CR), 4, {
        billing: "pay-per-token",
        spend: { tokens: { input: 10_000 } },
        derivedCost: { usd: 1.5, notional: false },
      }),
    ];
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions }));

    const row = rowOf(1309);
    const spend = spendOf(row);
    expect(costsOf(spend)).toEqual([
      { source: "board", notional: "false", text: expect.stringContaining("$1.50") },
      { source: "board", notional: "true", text: expect.stringContaining("$2.00") },
    ]);
    expect(costsOf(spend)[1]!.text).toContain("notional");
    expect(costsOf(spend)[0]!.text).not.toContain("notional");
    expect(squash(row), "the two are never added into one figure").not.toContain("$3.50");
  });

  // A board's price for work whose billing nobody said is neither billed nor
  // notional: `data-notional` "unknown", and unknown beside its dollars, as the
  // agent's card and the indices say it.
  test("a sum with costs whose billing nobody said keeps them apart from billed and notional, and says their billing is unknown", async () => {
    setSystemTime(T0);
    const sessions = [
      endedSession("ses-unsaid-1", "alpha-red", "RED", onCycle(1309, CR), 4, {
        spend: { tokens: { input: 10_000 } },
        derivedCost: { usd: 1 },
      }),
      endedSession("ses-unsaid-2", "alpha-red", "RED", onCycle(1309, CR), 5, {
        spend: { tokens: { input: 10_000 } },
        derivedCost: { usd: 0.5 },
      }),
      endedSession("ses-billed", "alpha-green", "GREEN", onCycle(1309, CR), 4, {
        billing: "pay-per-token",
        spend: { tokens: { input: 10_000 } },
        derivedCost: { usd: 2, notional: false },
      }),
      endedSession("ses-plan", "alpha-green", "GREEN", onCycle(1309, CR), 6, {
        billing: "plan",
        spend: { tokens: { input: 10_000 } },
        derivedCost: { usd: 3, notional: true },
      }),
    ];
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions }));

    const row = rowOf(1309);
    const costs = costsOf(spendOf(row));
    expect(costs).toEqual([
      { source: "board", notional: "false", text: expect.stringContaining("$2.00") },
      { source: "board", notional: "true", text: expect.stringContaining("$3.00") },
      { source: "board", notional: "unknown", text: expect.stringContaining("$1.50") },
    ]);
    expect(costs[2]!.text, "a billing nobody said reads unknown").toContain("unknown");
    expect(costs[2]!.text).not.toContain("notional");
    expect(costs[0]!.text, "the billed one never reads unknown").not.toContain("unknown");
    for (const sum of ["$3.50", "$4.50", "$6.50"]) {
      expect(squash(row), `the unsaid cost is never added to another (${sum})`).not.toContain(sum);
    }
  });

  test("a cost the board couldn't work out is never added to one it did: the harness's figure stands apart", async () => {
    setSystemTime(T0);
    const sessions = [
      endedSession("ses-derived", "alpha-red", "RED", onCycle(1309, CR), 4, {
        spend: { tokens: { input: 10_000 }, costUsd: 1.9 },
        derivedCost: { usd: 2, notional: false },
      }),
      endedSession("ses-reported", "alpha-green", "GREEN", onCycle(1309, CR), 4, {
        spend: { tokens: { input: 10_000 }, costUsd: 0.75 },
      }),
    ];
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions }));

    const row = rowOf(1309);
    const spend = spendOf(row);
    expect(costsOf(spend)).toEqual([
      { source: "board", notional: "false", text: expect.stringContaining("$2.00") },
      { source: "harness", notional: "false", text: expect.stringContaining("$0.75") },
    ]);
    // Neither the sum of the two figures, nor the harness's own figure for a
    // session the board priced.
    expect(squash(row)).not.toContain("$2.75");
    expect(squash(row)).not.toContain("$2.65");
  });
});

describe("a CR's work outside any cycle shows on the CR, once, above its cycles", () => {
  test("an open plan's CR shows its gap analysis above its cycles, and on no cycle", async () => {
    setSystemTime(T0);
    await mountWorkflow(f30Board());

    const blocks = crSessionsIn(workflow(), CR);
    expect(blocks, "the CR's own work shows once").toHaveLength(1);
    const block = blocks[0]!;
    expect(insideAnyCycleRow(block)).toBe(false);
    expect(idsIn(block)).toEqual(["ses-gap"]);
    const gap = lineOf(block, "ses-gap");
    expect(part(gap, "role")).toBe("ORCHESTRATOR");
    expect(part(gap, "time")).toMatch(/^6m\b/);
    expect(precedes(block, rowOf(1309)), "above the plan's first cycle").toBe(true);
    for (const id of [1309, 1311, 1312, 1313]) {
      expect(idsIn(rowOf(id))).not.toContain("ses-gap");
    }
  });

  test("a closed plan's CR, opened in History, shows its own work above its cycles, and on no cycle", async () => {
    setSystemTime(T0);
    const closed = plan(51, "GAMMA-4", "closed", "12", [
      cycle(701, "the first cycle", "red-green", "done"),
      cycle(702, "the verify", "verify", "done"),
    ]);
    const sessions = [
      endedSession("ses-gamma-gap", "gamma-orchestrator", "ORCHESTRATOR", onCr("GAMMA-4"), 5),
      endedSession("ses-gamma-red", "gamma-red", "RED", onCycle(701, "GAMMA-4"), 8),
    ];
    await mountWorkflow(boardOf({ plans: [closed], sessions }));

    const group = await openGroup("GAMMA-4");
    const blocks = crSessionsIn(group, "GAMMA-4");
    expect(blocks).toHaveLength(1);
    expect(idsIn(blocks[0]!)).toEqual(["ses-gamma-gap"]);
    expect(insideAnyCycleRow(blocks[0]!)).toBe(false);
    expect(precedes(blocks[0]!, rowOf(701))).toBe(true);
    expect(idsIn(rowOf(701))).toEqual(["ses-gamma-red"]);
    expect(idsIn(rowOf(702))).toEqual([]);
  });

  test("a CR whose plan is not yet filed shows its own work where History shows that CR", async () => {
    setSystemTime(T0);
    const history: HistoryStubResponse = {
      ok: true,
      releases: [
        {
          labels: ["1.1.0"],
          state: "in progress",
          crCount: 1,
          waves: [{ wave: "13", crs: ["EPS-1"] }],
          workflows: [{ label: "1.1.0", gateRuns: [], verificationRuns: 0 }],
        },
      ],
    };
    const sessions = [endedSession("ses-eps-gap", "eps-orchestrator", "ORCHESTRATOR", onCr("EPS-1"), 4)];
    await mountWorkflow(boardOf({ history, sessions }));

    const group = await openGroup("EPS-1");
    const blocks = crSessionsIn(group, "EPS-1");
    expect(blocks).toHaveLength(1);
    expect(idsIn(blocks[0]!)).toEqual(["ses-eps-gap"]);
    expect(crSessionsIn(workflow(), "EPS-1"), "and only there").toHaveLength(1);
  });

  test("a plan aborted and filed again: each plan's cycles keep their own sessions, and the CR's own work shows once", async () => {
    setSystemTime(T0);
    const aborted = plan(60, "DELTA-5", "aborted", "12", [
      cycle(801, "the first attempt", "red-green", "done"),
      cycle(802, "its verify", "verify", "pending"),
    ]);
    const refiled = { ...plan(61, "DELTA-5", "closed", "12", [cycle(811, "the second attempt", "red-green", "done")]), closedAt: Math.floor((T0 - 60 * MIN) / 1000) };
    const sessions = [
      endedSession("ses-delta-gap", "delta-orchestrator", "ORCHESTRATOR", onCr("DELTA-5"), 5),
      endedSession("ses-801", "delta-red", "RED", onCycle(801, "DELTA-5"), 6),
      endedSession("ses-811", "delta-red", "RED", onCycle(811, "DELTA-5"), 7),
    ];
    await mountWorkflow(boardOf({ plans: [aborted, refiled], sessions }));

    await openGroup("DELTA-5");
    const groups = historyPane().querySelectorAll('[data-testid="cr-group"][data-cr="DELTA-5"]');
    expect(groups, "History shows both plans of the CR").toHaveLength(2);
    expect(idsIn(rowOf(801))).toEqual(["ses-801"]);
    expect(idsIn(rowOf(811))).toEqual(["ses-811"]);
    expect(idsIn(rowOf(802))).toEqual([]);
    expect(crSessionsIn(historyPane(), "DELTA-5"), "the CR's own work shows once, not on each plan").toHaveLength(1);
    expect(linesIn(historyPane()).filter((l) => l.getAttribute("data-session-id") === "ses-delta-gap")).toHaveLength(1);
  });

  test("a plan aborted and filed again while open: Now's cycles show only their own sessions, and the aborted plan's are not read", async () => {
    setSystemTime(T0);
    const aborted = plan(70, "DELTA-6", "aborted", "13", [cycle(901, "the first attempt", "red-green", "done")]);
    const refiled = plan(71, "DELTA-6", "open", "13", [cycle(911, "the second attempt", "red-green", "active")]);
    const sessions = [
      endedSession("ses-901", "delta-red", "RED", onCycle(901, "DELTA-6"), 6),
      endedSession("ses-911", "delta-red", "RED", onCycle(911, "DELTA-6"), 7),
    ];
    await mountWorkflow(boardOf({ plans: [aborted, refiled], sessions }));

    expect(idsIn(rowOf(911))).toEqual(["ses-911"]);
    expect(idsIn(workflow()), "the aborted plan's session shows nowhere").not.toContain("ses-901");
    expect(askedCycles(sessionListReads())).toEqual([911]);
  });
});

describe("the page reads the sessions of what it shows open, once, and not those of what is folded", () => {
  test("Now's open plan is read once, for each of its cycles and its CR; History's folded CRs are not read", async () => {
    setSystemTime(T0);
    const open = plan(41, CR, "open", "13", [
      cycle(1309, "the card shows its session", "red-green", "done"),
      cycle(1311, "verify the card", "verify", "done"),
      cycle(1312, "fix the card", "fix", "active"),
    ]);
    const closed = plan(40, "BETA-1", "closed", "13", [
      cycle(501, "an older cycle", "red-green", "done"),
      cycle(502, "its verify", "verify", "done"),
    ]);
    const sessions = [...f30Sessions(), endedSession("ses-501", "beta-red", "RED", onCycle(501, "BETA-1"), 5)];
    await mountWorkflow(boardOf({ plans: [open, closed], sessions }));

    const reads = sessionListReads();
    expect(askedCycles(reads)).toEqual([1309, 1311, 1312]);
    expect(askedCrs(reads)).toEqual([CR]);
    expect(unselectedReads(reads), "never every session the project holds").toHaveLength(0);
    expect(idsIn(rowOf(1309))).toEqual(["ses-green", "ses-red"]);
    expect(idsIn(workflow())).not.toContain("ses-501");
  });

  test("a CR opened in History reads its cycles and its own work, once; a folded CR and an older release's are never read", async () => {
    setSystemTime(T0);
    const newer = plan(40, "BETA-1", "closed", "13", [
      cycle(501, "the newer cycle", "red-green", "done"),
      cycle(502, "its verify", "verify", "done"),
    ]);
    const sibling = plan(39, "BETA-2", "closed", "13", [cycle(511, "a sibling's cycle", "red-green", "done")]);
    const older = plan(30, "BETA-0", "closed", "12", [cycle(401, "an older release's cycle", "red-green", "done")]);
    const history: HistoryStubResponse = {
      ok: true,
      releases: [
        {
          labels: ["1.1.0"],
          state: "in progress",
          crCount: 2,
          waves: [{ wave: "13", crs: ["BETA-1", "BETA-2"] }],
          workflows: [{ label: "1.1.0", gateRuns: [], verificationRuns: 0 }],
        },
        {
          labels: ["1.0.0"],
          state: "ship not recorded",
          crCount: 1,
          waves: [{ wave: "12", crs: ["BETA-0"] }],
          workflows: [{ label: "1.0.0", gateRuns: [], verificationRuns: 0 }],
        },
      ],
    };
    const sessions = [
      endedSession("ses-501", "beta-red", "RED", onCycle(501, "BETA-1"), 5),
      endedSession("ses-beta-gap", "beta-orchestrator", "ORCHESTRATOR", onCr("BETA-1"), 3),
      endedSession("ses-511", "beta-red", "RED", onCycle(511, "BETA-2"), 5),
      endedSession("ses-401", "beta-red", "RED", onCycle(401, "BETA-0"), 5),
    ];
    await mountWorkflow(boardOf({ plans: [newer, sibling, older], sessions, history }));

    expect(askedCycles(sessionListReads()), "nothing open, nothing read").toEqual([]);
    expect(askedCrs(sessionListReads())).toEqual([]);

    const from = uiFetchLog.length;
    await openGroup("BETA-1");
    const reads = sessionListReads(from);
    expect(askedCycles(reads)).toEqual([501, 502]);
    expect(askedCrs(reads)).toEqual(["BETA-1"]);
    expect(unselectedReads(reads)).toHaveLength(0);
    expect(idsIn(rowOf(501))).toEqual(["ses-501"]);
    expect(askedCycles(sessionListReads())).not.toContain(511);
    expect(askedCycles(sessionListReads())).not.toContain(401);
  });

  test("a failed read leaves the cycles as they are today, and the next read shows their sessions", async () => {
    setSystemTime(T0);
    await mountWorkflow(boardOf({ plans: [f30Plan()] }));
    const today = squash(rowOf(1309));

    const board = f30Board({ sessionsReadFails: true });
    await remount(board);
    const row = rowOf(1309);
    expect(linesIn(row)).toHaveLength(0);
    expect(row.querySelectorAll('[data-testid="cycle-spend"]')).toHaveLength(0);
    expect(squash(row)).toBe(today);

    board.sessionsReadFails = false;
    await sessionsFrame();
    expect(idsIn(rowOf(1309))).toEqual(["ses-green", "ses-red"]);
  });
});

describe("Workflow's sessions update while the page is open", () => {
  test("a sessions frame shows a session's new end and a new session on its cycle, and re-reads nothing else", async () => {
    setSystemTime(T0);
    const board = f30Board();
    await mountWorkflow(board);
    expect(part(lineOf(rowOf(1312), "ses-fix-2"), "end")).toBe("running");

    const fix2 = board.sessions.find((s) => s.id === "ses-fix-2")!;
    Object.assign(fix2, { status: "ended", endState: "done", verdict: "fixed", endedAt: T0 - 2 * MIN, lastSeen: T0 - 2 * MIN });
    board.sessions.push(endedSession("ses-verify-2", "alpha-verify", "VERIFY", onCycle(1311, CR), 2, { startedAt: T0 - 4 * MIN, endedAt: T0 - 2 * MIN, lastSeen: T0 - 2 * MIN }));
    const from = uiFetchLog.length;
    await sessionsFrame();

    const fixed = lineOf(rowOf(1312), "ses-fix-2");
    expect(part(fixed, "end")).toBe("done");
    expect(part(fixed, "verdict")).toBe("fixed");
    expect(part(fixed, "time")).toMatch(/^18m\b/);
    expect(idsIn(rowOf(1311))).toEqual(["ses-verify", "ses-verify-2"]);

    const after = uiFetchLog.slice(from).map((u) => new URL(u, "http://localhost").pathname);
    expect(after.filter((p) => !/^\/api\/v2\/projects\/[^/]+\/sessions(\/|$)/.test(p)), "a sessions frame reads sessions alone").toEqual([]);
    expect(askedCycles(sessionListReads(from))).toEqual([1309, 1311, 1312, 1313]);
  });

  test("a CR and a cycle opened in History stay open when their sessions are read again", async () => {
    setSystemTime(T0);
    const closed = plan(51, "GAMMA-4", "closed", "12", [cycle(701, "the first cycle", "red-green", "done")]);
    const run: TestRunEvent = {
      id: "evt-gamma-701",
      projectKey: KEY,
      agentId: "gamma-red",
      kind: "test",
      tier: "unit",
      timestamp: T0 - 4 * 60 * MIN + MIN,
      total: 4,
      passed: 4,
      failed: 0,
      pending: 0,
      context: { cycleId: 701 },
    };
    const board = boardOf({
      plans: [closed],
      events: [run],
      sessions: [endedSession("ses-gamma-red", "gamma-red", "RED", onCycle(701, "GAMMA-4"), 8)],
    });
    await mountWorkflow(board);
    await openGroup("GAMMA-4");
    const toggle = rowOf(701).querySelector<HTMLElement>('[data-testid="cycle-toggle"]');
    expect(toggle, "the done cycle with a run opens").not.toBeNull();
    await actThenSettle(() => toggle!.click());
    expect(rowOf(701).querySelectorAll('[data-testid="cycle-span-closed"]')).toHaveLength(1);
    expect(idsIn(rowOf(701))).toEqual(["ses-gamma-red"]);

    board.sessions.push(endedSession("ses-gamma-green", "gamma-green", "GREEN", onCycle(701, "GAMMA-4"), 11));
    await sessionsFrame();

    expect(idsIn(rowOf(701))).toEqual(["ses-gamma-green", "ses-gamma-red"]);
    expect(rowOf(701).querySelectorAll('[data-testid="cycle-span-closed"]'), "the cycle stays open").toHaveLength(1);
  });
});

describe("reported text is drawn as text", () => {
  test("a model and a verdict that look like markup are drawn as their own text, never as elements", async () => {
    setSystemTime(T0);
    const model = '<img src="x" data-injected="model">';
    const verdict = '<b data-injected="verdict">CHANGES-NEEDED</b>';
    const sessions = [
      endedSession("ses-markup", "alpha-verify", "VERIFY", onCycle(1311, CR), 4, { model, verdict }),
      endedSession("ses-markup-gap", "alpha-orchestrator", "ORCHESTRATOR", onCr(CR), 4, { model }),
    ];
    await mountWorkflow(boardOf({ plans: [f30Plan()], sessions }));

    const line = lineOf(rowOf(1311), "ses-markup");
    expect(part(line, "model")).toBe(model);
    expect(part(line, "verdict")).toBe(verdict);
    const gap = lineOf(crSessionsIn(workflow(), CR)[0] ?? workflow(), "ses-markup-gap");
    expect(part(gap, "model")).toBe(model);
    expect(document.querySelectorAll("[data-injected]")).toHaveLength(0);
  });
});

// ── a CR shows its sessions as soon as it is open, however it was opened ─────
//
// The CR here is History's: its plan is closed, so nothing in Now asks for its
// sessions, and no stream frame and no poll arrives in these tests. What the
// CR shows is what opening it read.

const GAMMA = "GAMMA-4";

/** A closed plan for GAMMA-4, with its own work and a session on its cycle 701, and the run that marks 701 in Runs. */
function gammaBoard(extra: Partial<Board> = {}): Board {
  const closed = plan(51, GAMMA, "closed", "12", [cycle(701, "the first cycle", "red-green", "done")]);
  const run: TestRunEvent = {
    id: "evt-gamma-701",
    projectKey: KEY,
    agentId: "gamma-red",
    kind: "test",
    tier: "unit",
    timestamp: T0 - 4 * 60 * MIN + MIN,
    total: 4,
    passed: 4,
    failed: 0,
    pending: 0,
    context: { cycleId: 701 },
  };
  return boardOf({
    plans: [closed],
    events: [run],
    sessions: [
      endedSession("ses-gamma-gap", "gamma-orchestrator", "ORCHESTRATOR", onCr(GAMMA), 5),
      endedSession("ses-gamma-red", "gamma-red", "RED", onCycle(701, GAMMA), 8),
    ],
    ...extra,
  });
}

/** Mount the project's workspace at `pathname` on `board`, with its stream open; no tab is chosen. */
async function mountAt(board: Board, pathname: string): Promise<void> {
  stream = null;
  await mountUi({
    pathname,
    fetch: answerFrom(board),
    beforeBoot: () =>
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      ),
  });
  live().open();
  await settleReads();
}

async function clickTab(name: string): Promise<void> {
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
    (t) => squash(t) === name,
  );
  expect(tab, `the workspace has a ${name} tab`).toBeDefined();
  await actThenSettle(() => tab!.click());
}

/** GAMMA-4's own work and its cycle's sessions, as its open group shows them. */
function gammaShows(): { own: string[][]; cycle: string[] } {
  const group = groupOf(GAMMA);
  return { own: crSessionsIn(group, GAMMA).map((b) => idsIn(b)), cycle: idsIn(rowOf(701)) };
}

describe("a CR shows its sessions as soon as it is open, however it was opened, and keeps them while the page reads again", () => {
  test("a CR opened by the roadmap's drill-through shows its own work and its cycle's sessions, with no live change arriving", async () => {
    setSystemTime(T0);
    const board = gammaBoard({
      queue: [
        { cr: GAMMA, title: "GAMMA-4 — shipped", wave: "12", dependsOn: [], status: "COMPLETED", planId: 51, seq: 10, release: "0.0.0-test" },
      ],
      proposals: [{ label: "0.0.0-test", targetAt: Math.floor(T0 / 1000) + 86_400, timestamp: T0 - 86_400_000, waves: ["12"] }],
    });
    await mountAt(board, `/p/${KEY}/roadmap`);
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-row"]')).find(
      (r) => r.getAttribute("data-cr") === GAMMA,
    );
    expect(row, "the roadmap shows GAMMA-4's row").toBeDefined();
    expect(row!.getAttribute("data-drill-source"), "its row drills through").toBe("true");
    const from = uiFetchLog.length;

    await actThenSettle(() => row!.click());
    await waitUntil(() => document.querySelector(`[data-testid="lens-cycle-row"][data-cycle-id="701"]`) !== null, "GAMMA-4's group open with its cycle");
    await settleReads();

    expect(gammaShows()).toEqual({ own: [["ses-gamma-gap"]], cycle: ["ses-gamma-red"] });
    expect(askedCrs(sessionListReads(from)), "opening the CR read its own work").toContain(GAMMA);
    expect(askedCycles(sessionListReads(from)), "and its cycle's sessions").toContain(701);
  });

  test("a CR opened by the cycle jump from Runs shows its own work and its cycle's sessions, with no live change arriving", async () => {
    setSystemTime(T0);
    await mountAt(gammaBoard(), `/p/${KEY}`);
    await clickTab("Runs");
    const badge = document.querySelector<HTMLElement>(
      '[data-testid="declared-marker"][data-cycle-id="701"] [data-testid="boundary-to-cycle"]',
    );
    expect(badge, "Runs marks cycle 701 with its jump").not.toBeNull();
    const from = uiFetchLog.length;

    await actThenSettle(() => badge!.click());
    await waitUntil(() => document.querySelector(`[data-testid="lens-cycle-row"][data-cycle-id="701"]`) !== null, "the jump lands on cycle 701");
    await settleReads();

    expect(gammaShows()).toEqual({ own: [["ses-gamma-gap"]], cycle: ["ses-gamma-red"] });
    expect(askedCrs(sessionListReads(from)), "opening the CR read its own work").toContain(GAMMA);
    expect(askedCycles(sessionListReads(from)), "and its cycle's sessions").toContain(701);
  });

  test("a CR opened while a whole re-read is under way keeps its sessions when that read lands", async () => {
    setSystemTime(T0);
    // An agent on the rail, so a sessions frame re-reads the page's whole selection.
    const board = gammaBoard({
      agents: [agent("beta-fix")],
    });
    board.sessions.push({
      id: "ses-beta-fix",
      agentId: "beta-fix",
      role: "FIX",
      model: "sonnet",
      startedAt: T0 - 20 * MIN,
      attribution: { scope: "project" },
      latestState: { state: "working", at: T0 - 19 * MIN },
      status: "open",
      lastSeen: T0 - 10_000,
    });
    await mountWorkflow(board);
    expect(crSessionsIn(groupOf(GAMMA), GAMMA), "GAMMA-4 is folded").toHaveLength(0);

    // The whole re-read starts, and is held open by hand.
    let land: (() => void) | null = null;
    board.holdSessionsRead = (url) =>
      url.searchParams.getAll("ofCr").includes(GAMMA) ? null : new Promise<void>((resolve) => (land = resolve));
    live().dispatch("sessions", KEY);
    await waitUntil(() => land !== null, "the whole re-read has started");
    const whole = sessionListReads().at(-1)!;
    expect(whole.searchParams.getAll("ofCr"), "the re-read began before GAMMA-4 was open").not.toContain(GAMMA);

    // GAMMA-4 is opened while that read is out; its own read lands.
    const toggle = groupOf(GAMMA).querySelector<HTMLElement>('[data-testid="cr-group-toggle"]');
    expect(toggle).not.toBeNull();
    toggle!.click();
    await waitUntil(() => crSessionsIn(groupOf(GAMMA), GAMMA).length === 1, "GAMMA-4 shows its own work");
    await settleDom({ ticks: 8 });
    expect(gammaShows(), "GAMMA-4 shows its sessions once opened").toEqual({ own: [["ses-gamma-gap"]], cycle: ["ses-gamma-red"] });

    // The whole re-read lands.
    board.holdSessionsRead = undefined;
    land!();
    await settleReads();

    expect(gammaShows(), "GAMMA-4 keeps its sessions").toEqual({ own: [["ses-gamma-gap"]], cycle: ["ses-gamma-red"] });
  });
});
