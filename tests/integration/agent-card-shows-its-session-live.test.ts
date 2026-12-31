// An agent's card in the Project pane shows its agent's newest session, live,
// compact by default and expanded in place on ▾; an agent with no session
// keeps today's card. A crashed agent's session stays as abandoned, with its
// last spend and when that was reported.
//
// Design: storyboard F27 and F29 (`.lavish/crucible-v2-design.html`), less the
// share of a plan's quota.
//
// What the page reads and hears (the board's side is its own suites'):
//   - `GET /api/v2/projects/<key>/sessions?newestOf=<agentId>&newestOf=…`
//     answers `{ok, sessions, totalCount}`, each agent's newest session; with
//     no selection at all it answers every session the project holds.
//   - `GET /api/v2/projects/<key>/sessions/<id>` answers `{ok, session}`, the
//     session with its newest reports (`telemetry`, newest first), and
//     `…/sessions/<id>/telemetry` answers `{ok, telemetry, totalCount}`.
//   - A session's report is announced on the stream as a `sessions` frame.
//
// The card's parts these tests read, by `data-testid` (the contract GREEN
// builds to; figures and states are pinned, never whole sentences):
//   agent-session       inside the agent's `agent-row`, only when the agent
//                       has a session; `data-session-id` is the session's id
//   session-state       working | blocked | abandoned | … | state unknown
//   session-role        the session's role
//   session-cycle       the cycle it is attributed to
//   session-model       its model, or model unknown
//   session-elapsed     time so far
//   session-spend       its cost ($), notional on a plan, or spend unknown; the
//                       board's own derived cost (`derivedCost`) when there is
//                       one, else the harness's reported one (`spend.costUsd`);
//                       `data-cost-source` "board" or "harness" says whose,
//                       absent when unknown. Over its cap is judged by the
//                       board's cost when there is one, as a CR's spend is
//                       (src/wave-budgets.ts)
//   session-cap         the cap's cost ($)
//   session-over-cap    present only while the spend is over the cap
//   session-toggle      ▾, the control that expands and collapses the card,
//                       its `aria-expanded` "true" or "false"
//   session-detail      the expanded session, inside the same card; absent or
//                       `hidden` while collapsed. Inside it: session-harness,
//                       session-provider, session-model, session-effort,
//                       session-plan, session-action (one per recent reported
//                       event, newest first, `data-kind` start | state | run |
//                       spend | end) and session-context (the start-of-session
//                       context apart from the work's tokens), and
//                       session-harness-cost, the harness's own reported
//                       cost ($) beside the board's one
//
// Drives the REAL public/app.js under happy-dom through the shared mount
// (tests/helpers/ui-mount.ts), a fixture fetch that reads the board at call
// time, and the shared fake EventSource, so a test fires a real stream frame.
// The clock is set with `setSystemTime`, never slept for; a test that needs a
// tick passes short tick intervals to its own mount and waits for the
// condition.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { actThenSettle, mountUi, settleReads, uiFetchLog, unmountUi, waitUntil } from "../helpers/ui-mount";
import { singleReleaseHistoryStub } from "../helpers/history-stub";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";

const KEY = "proj-agent-card-session";
const OTHER_KEY = "proj-agent-card-other";
// 06:00 UTC: no minute these tests move the clock by crosses a local midnight.
const T0 = Date.UTC(2026, 11, 19, 6, 0, 0);

// ── the board ──────────────────────────────────────────────────────────────

interface AgentRecord {
  agentId: string;
  projectKey: string;
  liveness: "online" | "stale" | "tombstoned";
  status?: string;
  message?: string;
  idleLine?: string;
  lastSeen?: number;
  diedAt?: number;
}

type TelemetryEntry =
  | { kind: "state"; state: string; message?: string; at: number }
  | {
      kind: "spend";
      spend: { tokens?: Record<string, number>; contextTokens?: number; costUsd?: number };
      at: number;
    };

/** A session as the board answers it; `telemetry` is answered on the read of one session only. */
interface SessionRecord {
  id: string;
  agentId: string;
  role: string;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: string;
  billing?: "plan" | "pay-per-token";
  cap?: { costUsd?: number; tokens?: number };
  startedAt: number;
  endedAt?: number;
  endState?: "done" | "abandoned" | "unknown";
  verdict?: string;
  spend?: { tokens?: Record<string, number>; contextTokens?: number; costUsd?: number };
  derivedCost?: { usd: number; notional?: boolean };
  attribution: { scope: "cycle"; cycleId: number; cr: string } | { scope: "cr"; cr: string } | { scope: "project" };
  plan?: string;
  latestState?: { state: string; message?: string; at: number };
  status: "open" | "abandoned" | "ended";
  lastSeen: number;
  telemetry?: TelemetryEntry[];
}

interface Board {
  agents: AgentRecord[];
  sessions: SessionRecord[];
  /** When true, the sessions list read is answered 500. */
  sessionsReadFails: boolean;
}

function boardOf(agents: AgentRecord[], sessions: SessionRecord[] = []): Board {
  return { agents, sessions, sessionsReadFails: false };
}

function agent(agentId: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    agentId,
    projectKey: KEY,
    liveness: "online",
    status: "idle",
    message: `${agentId} is working`,
    lastSeen: T0 - 4_000,
    ...extra,
  };
}

/** The live GREEN session of storyboard F27: working, $1.84 of a $4.00 cap, 6m 12s in. */
function liveGreen(agentId: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: `ses-${agentId}-1`,
    agentId,
    role: "GREEN",
    harness: "claude-code",
    provider: "anthropic",
    model: "opus",
    effort: "high",
    billing: "pay-per-token",
    cap: { costUsd: 4 },
    plan: "max-20x",
    startedAt: T0 - 372_000,
    spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
    attribution: { scope: "cycle", cycleId: 1310, cr: "ALPHA-7" },
    latestState: { state: "working", at: T0 - 360_000 },
    status: "open",
    lastSeen: T0 - 4_000,
    telemetry: [
      {
        kind: "spend",
        spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
        at: T0 - 60_000,
      },
      { kind: "state", state: "working", at: T0 - 360_000 },
    ],
    ...extra,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function withoutTelemetry(s: SessionRecord): Omit<SessionRecord, "telemetry"> {
  const { telemetry: _telemetry, ...rest } = s;
  return rest;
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
  return (raw: string): Response => {
    const url = new URL(raw, "http://localhost");
    const p = url.pathname;
    let m = /^\/api\/v2\/projects\/[^/]+\/sessions\/([^/]+)\/telemetry$/.exec(p);
    if (m !== null) {
      const s = board.sessions.find((x) => x.id === decodeURIComponent(m![1]!));
      if (s === undefined) return json(404, { ok: false, error: `unknown session: ${m[1]}` });
      const telemetry = s.telemetry ?? [];
      return json(200, { ok: true, telemetry, totalCount: telemetry.length });
    }
    m = /^\/api\/v2\/projects\/[^/]+\/sessions\/([^/]+)$/.exec(p);
    if (m !== null) {
      const s = board.sessions.find((x) => x.id === decodeURIComponent(m![1]!));
      if (s === undefined) return json(404, { ok: false, error: `unknown session: ${m[1]}` });
      const telemetry = s.telemetry ?? [];
      return json(200, { ok: true, session: { ...s, telemetry, telemetryCount: telemetry.length } });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/sessions$/.test(p)) {
      if (board.sessionsReadFails) return json(500, { ok: false, error: "the board failed the read" });
      const sessions = sessionsAnswer(board, url.searchParams).map(withoutTelemetry);
      return json(200, { ok: true, sessions, totalCount: sessions.length });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) return json(200, singleReleaseHistoryStub([]));
    if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return json(200, { ok: true, plans: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/release-proposals/.test(p)) {
      return json(200, { ok: true, proposals: [], totalCount: 0 });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/releases/.test(p)) return json(200, { ok: true, releases: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/queue/.test(p)) return json(200, { ok: true, entries: [] });
    if (p === "/api/v2/projects") {
      const project = (key: string) => ({
        key,
        name: key,
        type: "backend",
        agentsOnline: board.agents.filter((a) => a.projectKey === key && a.liveness === "online").length,
        agentsTotal: board.agents.filter((a) => a.projectKey === key).length,
        active: true,
        lastActivity: T0,
      });
      return json(200, { ok: true, projects: [project(KEY), project(OTHER_KEY)] });
    }
    if (p.startsWith("/api/v2/agents")) return json(200, { ok: true, agents: board.agents });
    if (p.startsWith("/api/v2/events")) return json(200, { ok: true, events: [], openRuns: [] });
    if (p.startsWith("/api/v2/health")) return json(200, { ok: true, version: "2.0.0-test", counts: { events: 0 } });
    if (p.startsWith("/api/v2/quota")) return json(200, { ok: true, plans: [] });
    return json(404, { ok: false, error: `unscripted url ${raw}` });
  };
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

/** Mount `pathname` on `board`, open the stream, and settle. */
async function mount(
  board: Board,
  opts: { pathname?: string; ticks?: boolean } = {},
): Promise<void> {
  stream = null;
  await mountUi({
    pathname: opts.pathname ?? `/p/${KEY}`,
    fetch: answerFrom(board),
    // Short display ticks for a test that moves the clock; the poll stays off,
    // and the watchdog, which a moved clock reads as silence, stays out of it.
    intervals: opts.ticks === true ? { runTickMs: 25, cycleTickMs: 25, watchdogMs: 600_000 } : undefined,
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

function live(): FakeEventSource {
  if (stream === null) throw new Error("the page opened no stream");
  return stream;
}

/** A stream frame of `kind` for the project, and the reads it causes. */
async function frame(kind: string): Promise<void> {
  await actThenSettle(() => live().dispatch(kind, KEY));
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The agent's one card in the Project pane. */
function cardOf(agentId: string): HTMLElement {
  const pane = document.querySelector('[data-testid="project-pane"]');
  expect(pane, "the workspace renders its Project pane").not.toBeNull();
  const cards = Array.from(pane!.querySelectorAll<HTMLElement>('[data-testid="agent-row"]')).filter((c) =>
    squash(c.querySelector(".app-agent-id")).includes(agentId),
  );
  expect(cards, `the pane holds exactly one card for ${agentId}`).toHaveLength(1);
  return cards[0]!;
}

function cardCount(): number {
  return document.querySelectorAll('[data-testid="project-pane"] [data-testid="agent-row"]').length;
}

/** The card's session block, which must be there. */
function sessionOf(card: HTMLElement): HTMLElement {
  const blocks = card.querySelectorAll<HTMLElement>('[data-testid="agent-session"]');
  expect(blocks, "the card shows exactly one session").toHaveLength(1);
  return blocks[0]!;
}

/** The expanded session inside the card, or null while it is collapsed. */
function detailOf(card: HTMLElement): HTMLElement | null {
  const found = card.querySelectorAll<HTMLElement>('[data-testid="session-detail"]');
  expect(found.length, "a card holds at most one expanded session").toBeLessThanOrEqual(1);
  const el = found[0];
  return el === undefined || el.hidden ? null : el;
}

function insideDetail(el: Element): boolean {
  return el.closest('[data-testid="session-detail"]') !== null;
}

/** The text of the card's one compact `session-<name>` part (outside the expanded session). */
function compact(card: HTMLElement, name: string): string {
  const parts = Array.from(card.querySelectorAll(`[data-testid="session-${name}"]`)).filter((el) => !insideDetail(el));
  expect(parts, `the card shows exactly one compact session-${name}`).toHaveLength(1);
  return squash(parts[0]);
}

function compactCount(card: HTMLElement, name: string): number {
  return Array.from(card.querySelectorAll(`[data-testid="session-${name}"]`)).filter((el) => !insideDetail(el)).length;
}

/** The text of the expanded session's one `session-<name>` part. */
function detailPart(detail: HTMLElement, name: string): string {
  const parts = detail.querySelectorAll(`[data-testid="session-${name}"]`);
  expect(parts, `the expanded session shows exactly one session-${name}`).toHaveLength(1);
  return squash(parts[0]);
}

function toggleOf(card: HTMLElement): HTMLElement {
  const toggles = card.querySelectorAll<HTMLElement>('[data-testid="session-toggle"]');
  expect(toggles, "the card has exactly one ▾ toggle").toHaveLength(1);
  return toggles[0]!;
}

async function expand(card: HTMLElement): Promise<void> {
  await actThenSettle(() => toggleOf(card).click());
}

/** Every sessions list read the page made, as parsed urls. */
function sessionListReads(): URL[] {
  return uiFetchLog
    .map((u) => new URL(u, "http://localhost"))
    .filter((u) => /^\/api\/v2\/projects\/[^/]+\/sessions$/.test(u.pathname));
}

function newestOfReads(): URL[] {
  return sessionListReads().filter((u) => u.searchParams.getAll("newestOf").length > 0);
}

/** A sessions list read that names no selection reads every session the project holds. */
function unselectedReads(): URL[] {
  return sessionListReads().filter(
    (u) => !["newestOf", "ofCycle", "ofCr"].some((name) => u.searchParams.getAll(name).length > 0),
  );
}

// ═══════════════════════════════════════════════════════════════════════════

describe("an agent's card shows its newest session, compact by default", () => {
  test("a live session reads its state, role, cycle, model and time so far, and its spend against its cap", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("alpha-green")], [liveGreen("alpha-green")]));

    const card = cardOf("alpha-green");
    expect(sessionOf(card).getAttribute("data-session-id")).toBe("ses-alpha-green-1");
    expect(compact(card, "state")).toBe("working");
    expect(compact(card, "role")).toBe("GREEN");
    expect(compact(card, "cycle")).toContain("1310");
    expect(compact(card, "model")).toBe("opus");
    expect(compact(card, "elapsed")).toMatch(/^6m\b/);
    expect(compact(card, "spend")).toContain("$1.84");
    expect(compact(card, "spend")).not.toContain("notional");
    expect(compact(card, "cap")).toContain("$4.00");
    expect(compactCount(card, "over-cap"), "$1.84 of $4.00 is not over its cap").toBe(0);
    // Compact by default.
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("false");
    expect(detailOf(card)).toBeNull();
  });

  // Storyboard F27, *The card says what is unknown, and cuts no word*: each
  // unknown fact is named, never a bare "unknown".
  test("what nobody reported is named: a session started with no state, no model and no spend reads state unknown, model unknown and spend unknown", async () => {
    setSystemTime(T0);
    const bare: SessionRecord = {
      id: "ses-bare",
      agentId: "bare-agent",
      role: "VERIFY",
      startedAt: T0 - 150_000,
      attribution: { scope: "cycle", cycleId: 1311, cr: "ALPHA-7" },
      status: "open",
      lastSeen: T0 - 2_000,
    };
    await mount(boardOf([agent("bare-agent")], [bare]));

    const card = cardOf("bare-agent");
    expect(sessionOf(card).getAttribute("data-session-id")).toBe("ses-bare");
    expect(compact(card, "state")).toBe("state unknown");
    expect(compact(card, "model")).toBe("model unknown");
    expect(compact(card, "spend")).toBe("spend unknown");
    // What was reported is still shown.
    expect(compact(card, "role")).toBe("VERIFY");
    expect(compact(card, "cycle")).toContain("1311");
    expect(compact(card, "elapsed")).toMatch(/^2m\b/);
    expect(compactCount(card, "over-cap")).toBe(0);
  });

  test("a spend over its session's cap says so", async () => {
    setSystemTime(T0);
    const over = liveGreen("over-agent", {
      spend: { tokens: { input: 300_000, output: 60_000 }, costUsd: 5.2 },
    });
    await mount(boardOf([agent("over-agent")], [over]));

    const card = cardOf("over-agent");
    expect(compact(card, "spend")).toContain("$5.20");
    expect(compact(card, "cap")).toContain("$4.00");
    expect(compactCount(card, "over-cap")).toBe(1);
  });

  test("a cost on a plan is marked notional", async () => {
    setSystemTime(T0);
    const onPlan = liveGreen("plan-agent", {
      billing: "plan",
      spend: { tokens: { input: 90_000, output: 10_000 } },
      derivedCost: { usd: 2.5, notional: true },
    });
    await mount(boardOf([agent("plan-agent")], [onPlan]));

    const spend = compact(cardOf("plan-agent"), "spend");
    expect(spend).toContain("$2.50");
    expect(spend).toContain("notional");
  });

  test("an agent with no session keeps today's card whole, its last run's line included, beside an agent that has one", async () => {
    setSystemTime(T0);
    const idleLine = "GREEN · last run unit 41 passed · 3m ago";
    await mount(
      boardOf(
        [agent("with-session"), agent("without-session", { message: undefined, idleLine })],
        [liveGreen("with-session")],
      ),
    );

    expect(sessionOf(cardOf("with-session")).getAttribute("data-session-id")).toBe("ses-with-session-1");
    const plain = cardOf("without-session");
    expect(squash(plain.querySelector(".app-agent-msg"))).toBe(idleLine);
    expect(plain.querySelectorAll('[data-testid="agent-session"]')).toHaveLength(0);
    expect(plain.querySelectorAll('[data-testid^="session-"]')).toHaveLength(0);
    expect(squash(plain)).not.toContain("unknown");
  });

  test("text that was reported is drawn as text, never as markup", async () => {
    setSystemTime(T0);
    const model = '<img src="x" onerror="window.__sessionInjected=1">';
    const harness = "<b>bold-harness</b>";
    const plan = "<script>window.__sessionInjected=2</script>";
    await mount(boardOf([agent("markup-agent")], [liveGreen("markup-agent", { model, harness, plan })]));

    const card = cardOf("markup-agent");
    expect(compact(card, "model")).toBe(model);
    await expand(card);
    const detail = detailOf(card);
    expect(detail, "▾ expands the card").not.toBeNull();
    expect(detailPart(detail!, "harness")).toBe(harness);
    expect(detailPart(detail!, "plan")).toBe(plan);
    expect(card.querySelectorAll("img, b, script")).toHaveLength(0);
    expect((window as unknown as { __sessionInjected?: number }).__sessionInjected).toBeUndefined();
  });
});

describe("the card's cost is the board's own, the harness's beside it", () => {
  test("a derived cost over the cap beside a reported one under it shows the derived one, over its cap, and the reported one in the detail as the harness's", async () => {
    setSystemTime(T0);
    const session = liveGreen("derived-over", {
      spend: { tokens: { input: 300_000, output: 60_000 }, costUsd: 1.84 },
      derivedCost: { usd: 5.2, notional: false },
    });
    await mount(boardOf([agent("derived-over")], [session]));

    const card = cardOf("derived-over");
    const spend = compact(card, "spend");
    expect(spend).toContain("$5.20");
    expect(spend, "the compact line shows the board's cost, not the harness's").not.toContain("$1.84");
    expect(spend).not.toContain("notional");
    expect(card.querySelector('[data-testid="session-spend"]')!.getAttribute("data-cost-source")).toBe("board");
    expect(compact(card, "cap")).toContain("$4.00");
    expect(compactCount(card, "over-cap"), "$5.20 derived of $4.00 is over, whatever the harness says").toBe(1);

    await expand(card);
    const detail = detailOf(cardOf("derived-over"));
    expect(detail, "▾ expands the card").not.toBeNull();
    const harnessCost = detailPart(detail!, "harness-cost");
    expect(harnessCost).toContain("$1.84");
    expect(harnessCost).not.toContain("$5.20");
  });

  test("a derived cost under the cap beside a reported one over it shows the derived one, not over its cap, and the reported one in the detail as the harness's", async () => {
    setSystemTime(T0);
    const session = liveGreen("derived-under", {
      spend: { tokens: { input: 150_000, output: 29_000 }, costUsd: 5.2 },
      derivedCost: { usd: 2, notional: false },
    });
    await mount(boardOf([agent("derived-under")], [session]));

    const card = cardOf("derived-under");
    const spend = compact(card, "spend");
    expect(spend).toContain("$2.00");
    expect(spend, "the compact line shows the board's cost, not the harness's").not.toContain("$5.20");
    expect(card.querySelector('[data-testid="session-spend"]')!.getAttribute("data-cost-source")).toBe("board");
    expect(compact(card, "cap")).toContain("$4.00");
    expect(compactCount(card, "over-cap"), "$2.00 derived of $4.00 is not over, whatever the harness says").toBe(0);

    await expand(card);
    const detail = detailOf(cardOf("derived-under"));
    expect(detail, "▾ expands the card").not.toBeNull();
    const harnessCost = detailPart(detail!, "harness-cost");
    expect(harnessCost).toContain("$5.20");
    expect(harnessCost).not.toContain("$2.00");
  });

  test("only the harness's reported cost shows it as the harness's own, never notional and never the board's, even on a plan", async () => {
    setSystemTime(T0);
    const session = liveGreen("harness-only", {
      billing: "plan",
      spend: { tokens: { input: 150_000, output: 29_000 }, costUsd: 1.84 },
    });
    await mount(boardOf([agent("harness-only")], [session]));

    const card = cardOf("harness-only");
    const spend = compact(card, "spend");
    expect(spend).toContain("$1.84");
    expect(spend, "the harness's figure is never notional").not.toContain("notional");
    expect(card.querySelector('[data-testid="session-spend"]')!.getAttribute("data-cost-source")).toBe("harness");
  });

  test("neither cost reads spend unknown, says no one's, and is never over its cap", async () => {
    setSystemTime(T0);
    const session = liveGreen("no-cost", {
      spend: { tokens: { input: 300_000, output: 60_000 } },
    });
    await mount(boardOf([agent("no-cost")], [session]));

    const card = cardOf("no-cost");
    expect(sessionOf(card).getAttribute("data-session-id")).toBe("ses-no-cost-1");
    // Storyboard F27: the unknown fact is named.
    expect(compact(card, "spend")).toBe("spend unknown");
    expect(card.querySelector('[data-testid="session-spend"]')!.hasAttribute("data-cost-source")).toBe(false);
    expect(compact(card, "cap")).toContain("$4.00");
    expect(compactCount(card, "over-cap")).toBe(0);

    await expand(card);
    const detail = detailOf(cardOf("no-cost"));
    expect(detail, "▾ expands the card").not.toBeNull();
    expect(detail!.querySelectorAll('[data-testid="session-harness-cost"]')).toHaveLength(0);
  });
});

// The four kinds of cost read alike on the card, its cycle and the indices:
// `session-spend` carries `data-notional` "false" (billed, and the harness's
// own figure), "true" (notional) or "unknown" (the board priced work whose
// billing nobody said), and the last says unknown beside its dollars.
describe("a cost whose billing nobody said reads unknown on the card, never as billed", () => {
  test("the board's price for an unsaid billing reads its dollars and unknown, beside a billed and a notional one that say theirs", async () => {
    setSystemTime(T0);
    const unsaidSession = liveGreen("unsaid-agent", {
      billing: undefined,
      spend: { tokens: { input: 90_000, output: 10_000 } },
      derivedCost: { usd: 1 },
    });
    const billedSession = liveGreen("billed-agent", {
      spend: { tokens: { input: 90_000, output: 10_000 } },
      derivedCost: { usd: 2, notional: false },
    });
    const planSession = liveGreen("plan-agent", {
      billing: "plan",
      spend: { tokens: { input: 90_000, output: 10_000 } },
      derivedCost: { usd: 3, notional: true },
    });
    await mount(
      boardOf([agent("unsaid-agent"), agent("billed-agent"), agent("plan-agent")], [unsaidSession, billedSession, planSession]),
    );

    const spendEl = (id: string): HTMLElement =>
      Array.from(cardOf(id).querySelectorAll<HTMLElement>('[data-testid="session-spend"]')).find((el) => !insideDetail(el))!;
    const unsaidSpend = spendEl("unsaid-agent");
    expect(unsaidSpend.getAttribute("data-cost-source")).toBe("board");
    expect(unsaidSpend.getAttribute("data-notional"), "a billing nobody said is unknown").toBe("unknown");
    expect(compact(cardOf("unsaid-agent"), "spend")).toContain("$1.00");
    expect(compact(cardOf("unsaid-agent"), "spend")).toContain("unknown");
    expect(compact(cardOf("unsaid-agent"), "spend")).not.toContain("notional");

    expect(spendEl("billed-agent").getAttribute("data-notional")).toBe("false");
    expect(compact(cardOf("billed-agent"), "spend")).not.toContain("unknown");
    expect(spendEl("plan-agent").getAttribute("data-notional")).toBe("true");
    expect(compact(cardOf("plan-agent"), "spend")).not.toContain("unknown");
  });
});

describe("a crashed agent's session stays as abandoned", () => {
  test("a tombstoned agent's card reads its session abandoned, with its last spend, and says how long it has not been heard for", async () => {
    setSystemTime(T0);
    const startedAt = T0 - 1_200_000;
    const lastReport = startedAt + 700_000; // 11m 40s in
    const crashed: SessionRecord = {
      id: "ses-crashed",
      agentId: "crashed-fix",
      role: "FIX",
      harness: "claude-code",
      model: "sonnet",
      startedAt,
      spend: { tokens: { input: 80_000, output: 16_000 } },
      attribution: { scope: "cycle", cycleId: 1312, cr: "ALPHA-7" },
      latestState: { state: "working", message: "FIX: re-running clippy", at: startedAt + 60_000 },
      status: "abandoned",
      lastSeen: lastReport,
      telemetry: [
        { kind: "spend", spend: { tokens: { input: 80_000, output: 16_000 } }, at: lastReport },
        { kind: "state", state: "working", message: "FIX: re-running clippy", at: startedAt + 60_000 },
      ],
    };
    await mount(
      boardOf(
        [agent("crashed-fix", { liveness: "tombstoned", status: "offline", lastSeen: lastReport, diedAt: T0 - 240_000 })],
        [crashed],
      ),
    );

    const card = cardOf("crashed-fix");
    const session = sessionOf(card);
    expect(session.getAttribute("data-session-id")).toBe("ses-crashed");
    expect(compact(card, "state")).toBe("abandoned");
    expect(squash(session)).toContain("96k");
    // Beside abandoned, the card says how long it has not been heard: its last
    // sign of life was 8m 40s ago. No `last report` on its compact lines.
    expect(squash(card.querySelector('[data-testid="agent-heard"]'))).toBe("not heard for 8m");
    expect(compactCount(card, "last-report"), "no last report on the compact card").toBe(0);
    expect(squash(session)).not.toContain("last report");
    // Its time stops at its last sign of life.
    expect(compact(card, "elapsed")).toMatch(/^11m\b/);
  });
});

describe("time so far runs while the session is live, and stops at its end or its last sign of life", () => {
  test("a live session's time so far moves with the clock, with no read of the board", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("ticking")], [liveGreen("ticking")]), { ticks: true });
    const card = cardOf("ticking");
    expect(compact(card, "elapsed")).toMatch(/^6m\b/);
    const reads = uiFetchLog.length;

    // 50 s on, the agent is 54 s silent: under its project's stale threshold
    // (60 s), whose passing would rightly read the agents again.
    setSystemTime(T0 + 50_000);
    await waitUntil(
      () => /^7m\b/.test(compact(cardOf("ticking"), "elapsed")),
      "the live session's time so far reads 7m once the clock is 50 seconds on",
    );
    expect(uiFetchLog.length, "the time moved with no read").toBe(reads);
  });

  test("an ended session's time stops at its end and an abandoned one's at its last sign of life, while a live one beside them runs on", async () => {
    setSystemTime(T0);
    const ended = liveGreen("ended-agent", {
      id: "ses-ended",
      startedAt: T0 - 900_000,
      endedAt: T0 - 600_000, // 5m long
      endState: "done",
      verdict: "PASS",
      status: "ended",
      lastSeen: T0 - 600_000,
    });
    const abandoned = liveGreen("abandoned-agent", {
      id: "ses-abandoned",
      startedAt: T0 - 1_200_000,
      status: "abandoned",
      lastSeen: T0 - 1_200_000 + 700_000, // 11m 40s in
    });
    await mount(
      boardOf(
        [agent("live-agent"), agent("ended-agent"), agent("abandoned-agent", { liveness: "tombstoned", diedAt: T0 })],
        [liveGreen("live-agent"), ended, abandoned],
      ),
      { ticks: true },
    );
    expect(compact(cardOf("ended-agent"), "elapsed")).toMatch(/^5m\b/);
    expect(compact(cardOf("abandoned-agent"), "elapsed")).toMatch(/^11m\b/);

    setSystemTime(T0 + 180_000);
    await waitUntil(
      () => /^9m\b/.test(compact(cardOf("live-agent"), "elapsed")),
      "the live session's time so far reads 9m once the clock is three minutes on",
    );
    expect(compact(cardOf("ended-agent"), "elapsed")).toMatch(/^5m\b/);
    expect(compact(cardOf("abandoned-agent"), "elapsed")).toMatch(/^11m\b/);
  });
});

describe("a live session's card updates as its reports arrive, without a reload", () => {
  test("a sessions frame shows the session's new state and spend on the same page", async () => {
    setSystemTime(T0);
    const board = boardOf(
      [agent("live-report")],
      [liveGreen("live-report", { spend: { tokens: { input: 40_000, output: 8_000 }, costUsd: 0.5 } })],
    );
    await mount(board);
    (window as unknown as { __samePage?: string }).__samePage = "kept";
    expect(compact(cardOf("live-report"), "state")).toBe("working");
    expect(compact(cardOf("live-report"), "spend")).toContain("$0.50");

    board.sessions = [
      liveGreen("live-report", {
        latestState: { state: "blocked", at: T0 - 1_000 },
        spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
      }),
    ];
    await frame("sessions");

    const card = cardOf("live-report");
    expect(compact(card, "state")).toBe("blocked");
    expect(compact(card, "spend")).toContain("$1.84");
    expect(compact(card, "spend")).not.toContain("$0.50");
    expect((window as unknown as { __samePage?: string }).__samePage, "the page was not reloaded").toBe("kept");
  });

  test("a sessions frame reads the shown agents' sessions once, and nothing else", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("frame-a"), agent("frame-b")], [liveGreen("frame-a")]));
    const from = uiFetchLog.length;
    const sessionReadsBefore = newestOfReads().length;

    await frame("sessions");

    expect(newestOfReads().length - sessionReadsBefore, "one sessions read for the frame").toBe(1);
    const others = uiFetchLog
      .slice(from)
      .map((u) => new URL(u, "http://localhost").pathname)
      .filter((p) => !/^\/api\/v2\/projects\/[^/]+\/sessions(\/|$)/.test(p));
    expect(others, "a session's report re-reads nothing but sessions").toEqual([]);
  });

  test("a card open when a report arrives stays open and shows the new figures", async () => {
    setSystemTime(T0);
    const board = boardOf([agent("open-card")], [liveGreen("open-card")]);
    await mount(board);
    await expand(cardOf("open-card"));
    expect(squash(detailOf(cardOf("open-card")))).toContain("182k");

    const spend = { tokens: { input: 200_000, output: 46_900 }, contextTokens: 3_100, costUsd: 2.1 };
    board.sessions = [
      liveGreen("open-card", {
        spend,
        telemetry: [{ kind: "spend", spend, at: T0 - 1_000 }, ...(liveGreen("open-card").telemetry ?? [])],
      }),
    ];
    await frame("sessions");

    const card = cardOf("open-card");
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("true");
    const detail = detailOf(card);
    expect(detail, "the card is still expanded").not.toBeNull();
    expect(squash(detail)).toContain("250k");
    expect(squash(detail)).toContain("$2.10");
    expect(squash(detail)).not.toContain("182k");
  });

  test("a card open when the agents are read again stays open", async () => {
    setSystemTime(T0);
    const board = boardOf([agent("stays-open")], [liveGreen("stays-open")]);
    await mount(board);
    await expand(cardOf("stays-open"));
    expect(detailOf(cardOf("stays-open"))).not.toBeNull();

    // Storyboard F27: a card with a session says when its agent was last
    // heard beside the name, where the message stood before.
    expect(squash(cardOf("stays-open").querySelector('[data-testid="agent-heard"]'))).toBe("heard just now");
    board.agents = [agent("stays-open", { lastSeen: T0 - 30_000, message: "still going" })];
    await frame("agents");

    const card = cardOf("stays-open");
    expect(squash(card.querySelector('[data-testid="agent-heard"]')), "the agents were read again").toBe(
      "heard 30s ago",
    );
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("true");
    expect(detailOf(card)).not.toBeNull();
  });

  test("an agent id used again shows its newest session, never the last one's figures", async () => {
    setSystemTime(T0);
    const first = liveGreen("reused-id", {
      id: "ses-reused-first",
      startedAt: T0 - 1_800_000,
      endedAt: T0 - 900_000,
      endState: "done",
      status: "ended",
      lastSeen: T0 - 900_000,
    });
    const board = boardOf([agent("reused-id")], [first]);
    await mount(board);
    expect(sessionOf(cardOf("reused-id")).getAttribute("data-session-id")).toBe("ses-reused-first");
    expect(compact(cardOf("reused-id"), "spend")).toContain("$1.84");

    const second: SessionRecord = {
      id: "ses-reused-second",
      agentId: "reused-id",
      role: "VERIFY",
      startedAt: T0 - 30_000,
      attribution: { scope: "cycle", cycleId: 1311, cr: "ALPHA-7" },
      status: "open",
      lastSeen: T0 - 30_000,
    };
    board.sessions = [first, second];
    await frame("sessions");

    const card = cardOf("reused-id");
    expect(sessionOf(card).getAttribute("data-session-id")).toBe("ses-reused-second");
    expect(compact(card, "role")).toBe("VERIFY");
    expect(compact(card, "spend")).toBe("spend unknown");
    expect(compact(card, "state")).toBe("state unknown");
    expect(squash(card)).not.toContain("$1.84");
  });
});

describe("the page reads the sessions it shows, once for all its agents, and only on a workspace page", () => {
  test("a workspace page reads the newest session of each agent it shows in one read, and no other project's", async () => {
    setSystemTime(T0);
    await mount(
      boardOf(
        [agent("shown-one"), agent("shown two/ü"), agent("elsewhere", { projectKey: OTHER_KEY })],
        [liveGreen("shown-one"), liveGreen("elsewhere")],
      ),
    );

    const reads = newestOfReads();
    expect(reads, "one sessions read on the load").toHaveLength(1);
    expect(reads[0]!.pathname).toBe(`/api/v2/projects/${KEY}/sessions`);
    expect([...reads[0]!.searchParams.getAll("newestOf")].sort()).toEqual(["shown two/ü", "shown-one"]);
    expect(unselectedReads(), "no read of every session the project holds").toEqual([]);
    expect(sessionOf(cardOf("shown-one")).getAttribute("data-session-id")).toBe("ses-shown-one-1");
  });

  test("the home page reads no sessions", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("home-agent")], [liveGreen("home-agent")]), { pathname: "/" });

    const sessionReads = uiFetchLog.filter((u) => new URL(u, "http://localhost").pathname.includes("/sessions"));
    expect(sessionReads).toEqual([]);
  });

  test("a workspace page that shows no agent reads no sessions", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("not-here", { projectKey: OTHER_KEY })], [liveGreen("not-here")]));

    expect(sessionListReads(), "no agent shown, so no session to read").toEqual([]);
  });

  test("a failed read of the sessions leaves today's card and claims nothing, and the next read shows the session", async () => {
    setSystemTime(T0);
    const board = boardOf([agent("read-fails", { message: "writing the tests" })], [liveGreen("read-fails")]);
    board.sessionsReadFails = true;
    await mount(board);

    const before = cardOf("read-fails");
    expect(squash(before.querySelector(".app-agent-msg"))).toBe("writing the tests");
    expect(before.querySelectorAll('[data-testid="agent-session"]')).toHaveLength(0);
    expect(before.querySelectorAll('[data-testid^="session-"]')).toHaveLength(0);
    expect(squash(before)).not.toContain("unknown");

    board.sessionsReadFails = false;
    await frame("sessions");

    const after = cardOf("read-fails");
    expect(sessionOf(after).getAttribute("data-session-id")).toBe("ses-read-fails-1");
    expect(compact(after, "state")).toBe("working");
  });
});

describe("the card expands and collapses in place", () => {
  test("▾ expands the card inside itself, says so, and selects nothing; pressed again it collapses", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("toggled"), agent("neighbour")], [liveGreen("toggled")]));
    const cards = cardCount();
    expect(cards).toBe(2);

    await expand(cardOf("toggled"));

    let card = cardOf("toggled");
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("true");
    const detail = detailOf(card);
    expect(detail, "the expanded session is inside the agent's own card").not.toBeNull();
    expect(detail!.closest('[data-testid="agent-row"]')).toBe(card);
    expect(cardCount(), "expanding adds no card and moves none out").toBe(cards);
    expect(card.classList.contains("on"), "▾ does not select the agent").toBe(false);

    await actThenSettle(() => toggleOf(cardOf("toggled")).click());

    card = cardOf("toggled");
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("false");
    expect(detailOf(card)).toBeNull();
    expect(compact(card, "state")).toBe("working");
    expect(card.classList.contains("on")).toBe(false);
  });

  test("the expanded card shows the session's harness, provider, model, effort and plan, its recent reported events newest first, and its spend with the start-of-session context apart", async () => {
    setSystemTime(T0);
    await mount(boardOf([agent("expanded")], [liveGreen("expanded")]));
    await expand(cardOf("expanded"));

    const detail = detailOf(cardOf("expanded"));
    expect(detail).not.toBeNull();
    expect(detailPart(detail!, "harness")).toBe("claude-code");
    expect(detailPart(detail!, "provider")).toBe("anthropic");
    expect(detailPart(detail!, "model")).toBe("opus");
    expect(detailPart(detail!, "effort")).toBe("high");
    expect(detailPart(detail!, "plan")).toBe("max-20x");
    const kinds = Array.from(detail!.querySelectorAll('[data-testid="session-action"]')).map((a) =>
      a.getAttribute("data-kind"),
    );
    expect(kinds).toEqual(["spend", "state", "start"]);
    // 150k + 29k of work, 3.1k of context: 182k in all.
    expect(squash(detail)).toContain("182k");
    expect(squash(detail)).toContain("$1.84");
    const context = detailPart(detail!, "context");
    expect(context).toContain("3.1k");
    expect(context).toContain("179k");
  });
});

// ── the keyboard's focus on a card's ▾ ─────────────────────────────────────

/** What holds the keyboard's focus: a part by its `data-testid`, and the agent whose card holds it. */
function whoHasFocus(): string {
  const el = document.activeElement;
  if (el === null || el === document.body) return "nothing (the page's body)";
  const part = el.getAttribute("data-testid") ?? el.tagName.toLowerCase();
  const row = el.closest('[data-testid="agent-row"]');
  if (row === null) return part;
  // The card's agent id, less the ⌁ mark the card draws before it.
  const agentId = squash(row.querySelector(".app-agent-id")).replace(/^⌁\s*/, "");
  return `${part} of ${agentId}`;
}

/**
 * A key pressed on whatever holds the keyboard's focus, worked as a browser
 * works a focused button: Enter on its keydown, Space on its keyup, each unless
 * the page prevented it. happy-dom dispatches the key events but works no
 * button from the keyboard itself, so that half of the browser is done here.
 */
function pressOnFocus(key: "Enter" | " "): void {
  const target = (document.activeElement ?? document.body) as HTMLElement;
  const down = target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const up = target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
  const works = key === "Enter" ? down : down && up;
  if (works && target.tagName === "BUTTON") target.click();
}

/** The first workspace tab that can be pressed: a control elsewhere on the page. */
function aWorkspaceTab(): HTMLElement {
  const tab = document.querySelector<HTMLElement>('[data-testid="workspace-tab"]:not([disabled])');
  expect(tab, "the workspace draws a tab that can be pressed").not.toBeNull();
  return tab!;
}

describe("a card's ▾ that has the keyboard's focus keeps it when a report changes that session", () => {
  test("a closed card's ▾ keeps the focus through a report, and Enter opens the card at once", async () => {
    setSystemTime(T0);
    const board = boardOf([agent("focused-closed")], [liveGreen("focused-closed")]);
    await mount(board);
    toggleOf(cardOf("focused-closed")).focus();
    expect(whoHasFocus()).toBe("session-toggle of focused-closed");

    // A real board logs each state report as it records it, newest first, at the same instant.
    board.sessions = [
      liveGreen("focused-closed", {
        latestState: { state: "blocked", at: T0 - 1_000 },
        telemetry: [
          { kind: "state", state: "blocked", at: T0 - 1_000 },
          ...(liveGreen("focused-closed").telemetry ?? []),
        ],
      }),
    ];
    await frame("sessions");

    const card = cardOf("focused-closed");
    expect(compact(card, "state"), "the report changed the session").toBe("blocked");
    expect(whoHasFocus(), "the ▾ keeps the keyboard's focus through the report").toBe(
      "session-toggle of focused-closed",
    );
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("false");

    await actThenSettle(() => pressOnFocus("Enter"));

    const after = cardOf("focused-closed");
    expect(toggleOf(after).getAttribute("aria-expanded"), "Enter opened the card").toBe("true");
    expect(detailOf(after), "the card is expanded").not.toBeNull();
    expect(squash(detailOf(after))).toContain("blocked");
  });

  test("an open card's ▾ keeps the focus through a report, and Space closes the card at once", async () => {
    setSystemTime(T0);
    const board = boardOf([agent("focused-open")], [liveGreen("focused-open")]);
    await mount(board);
    await expand(cardOf("focused-open"));
    toggleOf(cardOf("focused-open")).focus();
    expect(whoHasFocus()).toBe("session-toggle of focused-open");

    const spend = { tokens: { input: 200_000, output: 46_900 }, contextTokens: 3_100, costUsd: 2.1 };
    board.sessions = [
      liveGreen("focused-open", {
        spend,
        telemetry: [{ kind: "spend", spend, at: T0 - 1_000 }, ...(liveGreen("focused-open").telemetry ?? [])],
      }),
    ];
    await frame("sessions");

    const card = cardOf("focused-open");
    expect(squash(detailOf(card)), "the report changed the open session").toContain("$2.10");
    expect(toggleOf(card).getAttribute("aria-expanded")).toBe("true");
    expect(whoHasFocus(), "the ▾ keeps the keyboard's focus through the report").toBe(
      "session-toggle of focused-open",
    );

    await actThenSettle(() => pressOnFocus(" "));

    const after = cardOf("focused-open");
    expect(toggleOf(after).getAttribute("aria-expanded"), "Space closed the card").toBe("false");
    expect(detailOf(after), "the card is collapsed").toBeNull();
  });

  test("when two cards' sessions change, the focus stays on the ▾ that had it and goes to no other card", async () => {
    setSystemTime(T0);
    const board = boardOf(
      [agent("first-changed"), agent("second-changed")],
      [liveGreen("first-changed"), liveGreen("second-changed")],
    );
    await mount(board);
    toggleOf(cardOf("second-changed")).focus();
    expect(whoHasFocus()).toBe("session-toggle of second-changed");

    const blocked = { latestState: { state: "blocked", at: T0 - 1_000 } };
    board.sessions = [liveGreen("first-changed", blocked), liveGreen("second-changed", blocked)];
    await frame("sessions");

    expect(compact(cardOf("first-changed"), "state")).toBe("blocked");
    expect(compact(cardOf("second-changed"), "state")).toBe("blocked");
    expect(whoHasFocus(), "the focus stays on the ▾ that had it, and no other card takes it").toBe(
      "session-toggle of second-changed",
    );
  });

  test("a report takes no focus from elsewhere on the page, and gives none to a card that had none", async () => {
    setSystemTime(T0);
    const board = boardOf([agent("unfocused")], [liveGreen("unfocused")]);
    await mount(board);
    // The ▾ had the focus once, and the keyboard moved on to a tab.
    toggleOf(cardOf("unfocused")).focus();
    const tab = aWorkspaceTab();
    tab.focus();
    expect(whoHasFocus()).toBe("workspace-tab");

    board.sessions = [liveGreen("unfocused", { latestState: { state: "blocked", at: T0 - 1_000 } })];
    await frame("sessions");

    expect(compact(cardOf("unfocused"), "state"), "the report changed the session").toBe("blocked");
    expect(whoHasFocus(), "the tab keeps the focus").toBe("workspace-tab");
    expect(document.activeElement, "the very tab that had it").toBe(tab);

    // With the focus nowhere, the next report gives it to no card.
    tab.blur();
    expect(whoHasFocus()).toBe("nothing (the page's body)");
    board.sessions = [liveGreen("unfocused", { latestState: { state: "done", at: T0 - 500 } })];
    await frame("sessions");

    expect(compact(cardOf("unfocused"), "state"), "the second report changed the session").toBe("done");
    expect(whoHasFocus(), "no card takes a focus it never had").toBe("nothing (the page's body)");
  });
});
