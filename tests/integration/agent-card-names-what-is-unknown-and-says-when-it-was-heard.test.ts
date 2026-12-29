// An agent's card with a session says what is unknown by name, says when its
// agent was last heard, and keeps what it leaves out in its opened form.
//
// Design: storyboard F27, its part *The card says what is unknown, and cuts
// no word* (`docs/design/crucible-storyboards.html`, `#f27-words`), which is
// the contract for the look. From the top, the compact card of an agent with
// a session:
//   1. ⌁, the dot, the name, and at the right when it was last heard:
//      `heard just now`, `heard 4s ago`; `quiet for 7m` for an agent the
//      board reads `stale`; `not heard for 7m` for one it reads `tombstoned`.
//   2. state · role · cycle (its id), or the CR where there is no cycle ·
//      model · time so far.
//   3. only while a run is going: `running 212 of 415`, its file in its title.
//   4. the spend, or `spend unknown`; at the right ▾, whose title and name
//      are `show the whole session`, `hide the session` while it is open.
// What is unknown is named: `state unknown`, `model unknown`, `spend unknown`,
// and in the opened card `effort unknown`, `context unknown`, and so on for
// each fact; never a bare `unknown`. The opened card holds today's rows and
// two more: `said last`, what the session's last report said and when, and
// `running`, the agent's total running time since it registered. The
// composed idle line and the running time no longer stand beside the name.
// A card without a session reads as it does today.
//
// Words cut, laid over each other or drawn outside the card are a layout
// claim only a real browser can measure: the e2e feature
// agent-card-cuts-no-word.feature. This file pins the words and their order.
//
// The card's parts read here by `data-testid`, beyond those
// agent-card-shows-its-session-live.test.ts names (the contract GREEN builds
// to):
//   agent-heard        on a card with a session only: when its agent was last
//                      heard, beside its name
//   session-run        on a card with a session only, while a run of its
//                      agent streams: `running <done> of <total>`, its title
//                      the file the run is at
//   session-said-last  inside session-detail: what the session's last report
//                      said, and how long ago
//   session-running    inside session-detail: the agent's total running time
// The opened card's rows are its `.app-session-row`s, each led by its
// `.app-session-label`, as today.
//
// Drives the REAL public/app.js under happy-dom through the shared mount
// (tests/helpers/ui-mount.ts), with a fixture fetch that reads the board at
// call time. The clock is set with `setSystemTime`, never slept for.
import { describe, test, expect, afterEach, setSystemTime } from "bun:test";
import { actThenSettle, mountUi, settleReads, unmountUi } from "../helpers/ui-mount";
import { singleReleaseHistoryStub } from "../helpers/history-stub";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";

const KEY = "proj-agent-card-words";
// 06:00 UTC: no minute these tests move the clock by crosses a local midnight.
const T0 = Date.UTC(2026, 11, 29, 6, 0, 0);
const MIN = 60_000;

// ── the board ──────────────────────────────────────────────────────────────

interface AgentRecord {
  agentId: string;
  projectKey: string;
  liveness: "online" | "stale" | "tombstoned";
  status?: string;
  message?: string;
  idleLine?: string;
  lastSeen?: number;
  runtime_ms?: number;
  role?: string;
}

interface SessionRecord {
  id: string;
  agentId: string;
  role?: string;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: string;
  billing?: "plan" | "pay-per-token";
  cap?: { costUsd?: number };
  startedAt: number;
  endedAt?: number;
  endState?: "done" | "abandoned" | "unknown";
  spend?: { tokens?: Record<string, number>; contextTokens?: number; costUsd?: number };
  derivedCost?: { usd: number; notional?: boolean };
  attribution: { scope: "cycle"; cycleId: number; cr: string } | { scope: "cr"; cr: string } | { scope: "project" };
  plan?: string;
  latestState?: { state: string; message?: string; at: number };
  status: "open" | "abandoned" | "ended";
  lastSeen: number;
}

interface OpenRun {
  runId: string;
  projectKey: string;
  agentId: string;
  startedAt: number;
  live?: { completed: number; total: number; passed: number; failed: number; pending: number; currentFile?: string };
}

interface Board {
  agents: AgentRecord[];
  sessions: SessionRecord[];
  openRuns: OpenRun[];
}

/** What the agent said last, as both its row and its session's last report hold it. */
const SAID = "gap analysis: the agent card says what is unknown";

function agent(agentId: string, extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    agentId,
    projectKey: KEY,
    liveness: "online",
    status: "idle",
    message: SAID,
    idleLine: "idle · GREEN · ALPHA-7 · cycle 2/4 · last run unit 41 passed, 3m ago",
    lastSeen: T0 - 4_000,
    runtime_ms: 10 * 60 * MIN + 21 * MIN,
    ...extra,
  };
}

/** A live session with every fact reported: working, $1.06 of a $4.00 cap, 12 minutes in. */
function session(agentId: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: `ses-${agentId}`,
    agentId,
    role: "GREEN",
    harness: "pi",
    provider: "anthropic",
    model: "claude-opus-5-6",
    effort: "high",
    billing: "pay-per-token",
    cap: { costUsd: 4 },
    plan: "max-20x",
    startedAt: T0 - 12 * MIN,
    spend: { tokens: { input: 600_000, output: 40_000 }, contextTokens: 3_100, costUsd: 1.06 },
    attribution: { scope: "cycle", cycleId: 1327, cr: "ALPHA-7" },
    latestState: { state: "working", message: SAID, at: T0 - 2 * MIN },
    status: "open",
    lastSeen: T0 - 4_000,
    ...extra,
  };
}

/** `s` without the facts named: as a session that never reported them. */
function without(s: SessionRecord, ...facts: (keyof SessionRecord)[]): SessionRecord {
  const copy: Record<string, unknown> = { ...s };
  for (const fact of facts) delete copy[fact];
  return copy as unknown as SessionRecord;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function answerFrom(board: Board) {
  return (raw: string): Response => {
    const url = new URL(raw, "http://localhost");
    const p = url.pathname;
    let m = /^\/api\/v2\/projects\/[^/]+\/sessions\/([^/]+)\/telemetry$/.exec(p);
    if (m !== null) return json(200, { ok: true, telemetry: [], totalCount: 0 });
    m = /^\/api\/v2\/projects\/[^/]+\/sessions\/([^/]+)$/.exec(p);
    if (m !== null) {
      const s = board.sessions.find((x) => x.id === decodeURIComponent(m![1]!));
      if (s === undefined) return json(404, { ok: false, error: `unknown session: ${m[1]}` });
      return json(200, { ok: true, session: { ...s, telemetry: [], telemetryCount: 0 } });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/sessions$/.test(p)) {
      const asked = url.searchParams.getAll("newestOf");
      const sessions = board.sessions.filter((s) => asked.includes(s.agentId));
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
      return json(200, {
        ok: true,
        projects: [
          {
            key: KEY,
            name: KEY,
            type: "backend",
            agentsOnline: board.agents.filter((a) => a.liveness !== "tombstoned").length,
            agentsTotal: board.agents.length,
            active: true,
            lastActivity: T0,
          },
        ],
      });
    }
    if (p.startsWith("/api/v2/agents")) return json(200, { ok: true, agents: board.agents });
    if (p.startsWith("/api/v2/events")) return json(200, { ok: true, events: [], openRuns: board.openRuns });
    if (p.startsWith("/api/v2/health")) return json(200, { ok: true, version: "2.0.0-test", counts: { events: 0 } });
    if (p.startsWith("/api/v2/quota")) return json(200, { ok: true, plans: [] });
    return json(404, { ok: false, error: `unscripted url ${raw}` });
  };
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

async function mount(agents: AgentRecord[], sessions: SessionRecord[], openRuns: OpenRun[] = []): Promise<void> {
  setSystemTime(T0);
  stream = null;
  await mountUi({
    pathname: `/p/${KEY}`,
    fetch: answerFrom({ agents, sessions, openRuns }),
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
  if (stream === null) throw new Error("the page opened no stream");
  (stream as FakeEventSource).open();
  await settleReads();
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function cardOf(agentId: string): HTMLElement {
  const pane = document.querySelector('[data-testid="project-pane"]');
  expect(pane, "the workspace renders its Project pane").not.toBeNull();
  const cards = Array.from(pane!.querySelectorAll<HTMLElement>('[data-testid="agent-row"]')).filter((c) =>
    squash(c.querySelector(".app-agent-id")).includes(agentId),
  );
  expect(cards, `the pane holds exactly one card for ${agentId}`).toHaveLength(1);
  return cards[0]!;
}

function insideDetail(el: Element): boolean {
  return el.closest('[data-testid="session-detail"]') !== null;
}

/** The card's parts named `testid`, outside its opened session. */
function compactParts(card: HTMLElement, testid: string): HTMLElement[] {
  return Array.from(card.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)).filter((el) => !insideDetail(el));
}

/** The text of the card's one compact part named `testid`. */
function one(card: HTMLElement, testid: string): string {
  const parts = compactParts(card, testid);
  expect(parts, `the card shows exactly one ${testid}`).toHaveLength(1);
  return squash(parts[0]);
}

function oneEl(card: HTMLElement, testid: string): HTMLElement {
  const parts = compactParts(card, testid);
  expect(parts, `the card shows exactly one ${testid}`).toHaveLength(1);
  return parts[0]!;
}

/** The card's text as drawn while closed: everything but its opened session. */
function compactText(card: HTMLElement): string {
  const copy = card.cloneNode(true) as HTMLElement;
  for (const d of Array.from(copy.querySelectorAll('[data-testid="session-detail"]'))) d.remove();
  return squash(copy);
}

function toggleOf(card: HTMLElement): HTMLElement {
  const toggles = card.querySelectorAll<HTMLElement>('[data-testid="session-toggle"]');
  expect(toggles, "the card has exactly one ▾").toHaveLength(1);
  return toggles[0]!;
}

async function open(agentId: string): Promise<HTMLElement> {
  await actThenSettle(() => toggleOf(cardOf(agentId)).click());
  const card = cardOf(agentId);
  const details = card.querySelectorAll<HTMLElement>('[data-testid="session-detail"]');
  expect(details, "▾ opens the card in place").toHaveLength(1);
  return details[0]!;
}

/** The opened card's rows, each as its label and its value, in their order. */
function rowsOf(detail: HTMLElement): { label: string; value: string }[] {
  return Array.from(detail.querySelectorAll<HTMLElement>(".app-session-row")).map((row) => {
    const label = squash(row.querySelector(".app-session-label"));
    const copy = row.cloneNode(true) as HTMLElement;
    copy.querySelector(".app-session-label")?.remove();
    return { label, value: squash(copy) };
  });
}

function rowValue(detail: HTMLElement, label: string): string {
  const rows = rowsOf(detail).filter((r) => r.label === label);
  expect(rows, `the opened card has exactly one "${label}" row`).toHaveLength(1);
  return rows[0]!.value;
}

function detailPart(detail: HTMLElement, testid: string): string {
  const parts = detail.querySelectorAll(`[data-testid="${testid}"]`);
  expect(parts, `the opened card shows exactly one ${testid}`).toHaveLength(1);
  return squash(parts[0]);
}

/** True when `a` comes before `b` in the page. */
function precedes(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** The facts an unknown may be named by. */
const NAMED = new Set([
  "state",
  "role",
  "model",
  "spend",
  "effort",
  "harness",
  "provider",
  "plan",
  "context",
  "billing",
  "cycle",
]);

/** Each "unknown" in `text` that no fact's name stands before: a bare unknown. */
function bareUnknowns(text: string): string[] {
  const words = text.split(/[\s·,]+/).filter((w) => w.length > 0);
  const bare: string[] = [];
  words.forEach((w, i) => {
    if (w !== "unknown") return;
    const before = i === 0 ? "" : words[i - 1]!;
    if (!NAMED.has(before)) bare.push(`"${words.slice(Math.max(0, i - 2), i + 1).join(" ")}"`);
  });
  return bare;
}

// ═══════════════════════════════════════════════════════════════════════════

describe("a card with a session says when its agent was last heard, beside its name", () => {
  test("an agent heard a moment ago reads heard just now, after its name and above its session's line", async () => {
    await mount([agent("heard-now", { lastSeen: T0 - 4_000 })], [session("heard-now")]);

    const card = cardOf("heard-now");
    expect(one(card, "agent-heard")).toBe("heard just now");
    const name = card.querySelector(".app-agent-name-text");
    expect(squash(name)).toBe("heard-now");
    expect(precedes(name!, oneEl(card, "agent-heard")), "the name, then when it was heard").toBe(true);
    expect(precedes(oneEl(card, "agent-heard"), oneEl(card, "session-state")), "both above the session's line").toBe(
      true,
    );
    // The words it replaces are gone from the card.
    expect(compactText(card)).not.toContain("seen ");
    expect(compactText(card)).not.toContain("died");
  });

  test("an agent heard twelve seconds ago reads heard 12s ago", async () => {
    await mount([agent("heard-12s", { lastSeen: T0 - 12_000 })], [session("heard-12s")]);

    expect(one(cardOf("heard-12s"), "agent-heard")).toBe("heard 12s ago");
  });

  test("an orchestrator with an open session the board reads stale reads quiet for 7m, and never died", async () => {
    await mount(
      [agent("vidushi-CRU", { liveness: "stale", role: "ORCHESTRATOR", lastSeen: T0 - 7 * MIN })],
      [session("vidushi-CRU", { role: "ORCHESTRATOR", attribution: { scope: "cr", cr: "ALPHA-7" }, lastSeen: T0 - 7 * MIN })],
    );

    const card = cardOf("vidushi-CRU");
    expect(one(card, "agent-heard")).toMatch(/^quiet for 7m( 0s)?$/);
    expect(compactText(card)).not.toContain("died");
    expect(compactText(card)).not.toContain("not heard");
    expect(card.classList.contains("tombstoned"), "a quiet agent is not drawn as lost").toBe(false);
    expect(one(card, "session-state")).toBe("working");
  });

  test("any agent with a session the board reads stale reads quiet for its silence, not the orchestrator alone", async () => {
    await mount(
      [agent("quiet-green", { liveness: "stale", lastSeen: T0 - 2 * MIN })],
      [session("quiet-green", { lastSeen: T0 - 2 * MIN })],
    );

    expect(one(cardOf("quiet-green"), "agent-heard")).toMatch(/^quiet for 2m( 0s)?$/);
  });

  test("a worker the board has lost reads not heard for 7m beside abandoned, and never died", async () => {
    await mount(
      [agent("lost-red", { liveness: "tombstoned", status: "offline", lastSeen: T0 - 7 * MIN })],
      [session("lost-red", { role: "RED", status: "abandoned", lastSeen: T0 - 7 * MIN })],
    );

    const card = cardOf("lost-red");
    expect(one(card, "agent-heard")).toMatch(/^not heard for 7m( 0s)?$/);
    expect(one(card, "session-state")).toBe("abandoned");
    expect(compactText(card)).not.toContain("died");
  });
});

describe("the session's line reads state · role · cycle or CR · model · time so far, and nothing else stands beside the name", () => {
  test("a live session's line reads working · GREEN · 1327 · its model · its time, in that order", async () => {
    await mount([agent("green-1327")], [session("green-1327")]);

    const card = cardOf("green-1327");
    const order = ["session-state", "session-role", "session-cycle", "session-model", "session-elapsed"].map((id) =>
      oneEl(card, id),
    );
    for (let i = 1; i < order.length; i++) {
      expect(precedes(order[i - 1]!, order[i]!), `${order[i - 1]!.dataset.testid} before ${order[i]!.dataset.testid}`).toBe(
        true,
      );
    }
    expect(one(card, "session-state")).toBe("working");
    expect(one(card, "session-role")).toBe("GREEN");
    expect(one(card, "session-cycle")).toBe("1327");
    expect(one(card, "session-model")).toBe("claude-opus-5-6");
    expect(one(card, "session-elapsed")).toMatch(/^12m\b/);
    expect(precedes(oneEl(card, "session-elapsed"), oneEl(card, "session-spend")), "the spend is on the line below").toBe(
      true,
    );
  });

  test("a session on a CR with no cycle names the CR in the cycle's place", async () => {
    await mount(
      [agent("vidushi-CRU", { role: "ORCHESTRATOR" })],
      [session("vidushi-CRU", { role: "ORCHESTRATOR", attribution: { scope: "cr", cr: "ALPHA-7" } })],
    );

    const card = cardOf("vidushi-CRU");
    expect(one(card, "session-role")).toBe("ORCHESTRATOR");
    expect(one(card, "session-cycle")).toBe("ALPHA-7");
  });

  test("a card with a session draws neither the composed idle line, nor the message, nor the running time beside the name", async () => {
    const a = agent("no-idle-line");
    await mount([a], [session("no-idle-line")]);

    const card = cardOf("no-idle-line");
    const text = compactText(card);
    expect(text).not.toContain(a.idleLine!);
    expect(text).not.toContain("last run");
    expect(text).not.toContain(SAID);
    expect(compactParts(card, "agent-runtime"), "the running time is in the opened card only").toHaveLength(0);
    expect(text).not.toContain("10h 21m");
  });
});

describe("what is unknown is named, on the card and in its opened form", () => {
  // Each fact left out alone: the compact part, and the opened card's part.
  const alone: { fact: keyof SessionRecord; compactPart?: string; detailPart?: string; reads: string }[] = [
    { fact: "latestState", compactPart: "session-state", reads: "state unknown" },
    { fact: "role", compactPart: "session-role", reads: "role unknown" },
    { fact: "model", compactPart: "session-model", detailPart: "session-model", reads: "model unknown" },
    { fact: "harness", detailPart: "session-harness", reads: "harness unknown" },
    { fact: "provider", detailPart: "session-provider", reads: "provider unknown" },
    { fact: "effort", detailPart: "session-effort", reads: "effort unknown" },
    { fact: "plan", detailPart: "session-plan", reads: "plan unknown" },
  ];
  for (const { fact, compactPart, detailPart: inDetail, reads } of alone) {
    test(`a session that never reported its ${String(fact)} reads ${reads}, and no bare unknown`, async () => {
      await mount([agent("one-left-out")], [without(session("one-left-out"), fact)]);

      if (compactPart !== undefined) expect(one(cardOf("one-left-out"), compactPart)).toBe(reads);
      expect(bareUnknowns(compactText(cardOf("one-left-out"))), "no bare unknown on the card").toEqual([]);
      const detail = await open("one-left-out");
      if (inDetail !== undefined) expect(detailPart(detail, inDetail)).toBe(reads);
      for (const row of rowsOf(detail)) {
        expect(bareUnknowns(row.value), `no bare unknown in the "${row.label}" row`).toEqual([]);
      }
    });
  }

  test("a session that never reported its spend reads spend unknown on the card, and spend unknown and context unknown opened", async () => {
    await mount([agent("no-spend")], [without(session("no-spend"), "spend")]);

    expect(one(cardOf("no-spend"), "session-spend")).toBe("spend unknown");
    const detail = await open("no-spend");
    expect(rowValue(detail, "spend")).toBe("spend unknown");
    expect(rowValue(detail, "context")).toBe("context unknown");
  });

  test("a session that reported nothing but its start names every fact it lacks, on the card and opened", async () => {
    const bare = without(
      session("dispatch-7", { role: "VERIFY", attribution: { scope: "cycle", cycleId: 1328, cr: "ALPHA-7" } }),
      "latestState",
      "model",
      "harness",
      "provider",
      "effort",
      "plan",
      "spend",
      "cap",
      "billing",
    );
    await mount([agent("dispatch-7", { message: undefined, runtime_ms: undefined })], [bare]);

    const card = cardOf("dispatch-7");
    expect(one(card, "session-state")).toBe("state unknown");
    expect(one(card, "session-role")).toBe("VERIFY");
    expect(one(card, "session-cycle")).toBe("1328");
    expect(one(card, "session-model")).toBe("model unknown");
    expect(one(card, "session-spend")).toBe("spend unknown");
    expect(bareUnknowns(compactText(card)), "no bare unknown on the card").toEqual([]);

    const detail = await open("dispatch-7");
    expect(detailPart(detail, "session-harness")).toBe("harness unknown");
    expect(detailPart(detail, "session-provider")).toBe("provider unknown");
    expect(detailPart(detail, "session-model")).toBe("model unknown");
    expect(detailPart(detail, "session-effort")).toBe("effort unknown");
    expect(detailPart(detail, "session-plan")).toBe("plan unknown");
    expect(rowValue(detail, "spend")).toBe("spend unknown");
    expect(rowValue(detail, "context")).toBe("context unknown");
    for (const row of rowsOf(detail)) {
      expect(row.value, `the "${row.label}" row says something`).not.toBe("");
      expect(bareUnknowns(row.value), `no bare unknown in the "${row.label}" row`).toEqual([]);
    }
  });
});

describe("▾ says what it does, with the mouse on it and to assistive technology", () => {
  test("closed, ▾ is named and titled show the whole session; open, ▴ is named and titled hide the session", async () => {
    await mount([agent("toggle-words")], [session("toggle-words")]);

    const closed = toggleOf(cardOf("toggle-words"));
    expect(squash(closed)).toBe("▾");
    expect(closed.getAttribute("title")).toBe("show the whole session");
    expect(closed.getAttribute("aria-label")).toBe("show the whole session");

    await open("toggle-words");
    const opened = toggleOf(cardOf("toggle-words"));
    expect(squash(opened)).toBe("▴");
    expect(opened.getAttribute("aria-expanded")).toBe("true");
    expect(opened.getAttribute("title")).toBe("hide the session");
    expect(opened.getAttribute("aria-label")).toBe("hide the session");
  });
});

describe("the opened card holds today's rows, and what the agent said last and how long it has been running", () => {
  test("its rows are session, plan, said last, recent, spend, context and running, in that order", async () => {
    await mount([agent("vidushi-CRU", { role: "ORCHESTRATOR" })], [session("vidushi-CRU", { role: "ORCHESTRATOR" })]);

    const detail = await open("vidushi-CRU");
    expect(rowsOf(detail).map((r) => r.label)).toEqual([
      "session",
      "plan",
      "said last",
      "recent",
      "spend",
      "context",
      "running",
    ]);
  });

  test("said last reads what the session's last report said and when; running reads its total time since it registered", async () => {
    await mount([agent("vidushi-CRU")], [session("vidushi-CRU")]);

    const detail = await open("vidushi-CRU");
    expect(detailPart(detail, "session-said-last")).toBe(`${SAID}, 2m ago`);
    expect(rowValue(detail, "said last")).toBe(`${SAID}, 2m ago`);
    expect(detailPart(detail, "session-running")).toBe("10h 21m in all, since it registered");
    expect(rowValue(detail, "running")).toBe("10h 21m in all, since it registered");
  });

  test("what the agent said is never called a run in the opened card, whatever its idle line says", async () => {
    await mount([agent("said-not-run")], [session("said-not-run")]);

    const detail = await open("said-not-run");
    expect(rowValue(detail, "said last")).not.toContain("last run");
    expect(rowValue(detail, "said last")).toBe(`${SAID}, 2m ago`);
  });
});

describe("a run going has a line of its own on a card with a session", () => {
  const FILE = "tests/integration/agent-card-shows-its-session-live.test.ts";
  function streaming(agentId: string): OpenRun {
    return {
      runId: `run-${agentId}`,
      projectKey: KEY,
      agentId,
      startedAt: T0 - MIN,
      live: { completed: 212, total: 415, passed: 212, failed: 0, pending: 0, currentFile: FILE },
    };
  }

  test("a streaming run reads running 212 of 415 on its own line, between the session's line and its spend, its file in its title", async () => {
    await mount([agent("runner-green", { status: "busy" })], [session("runner-green")], [streaming("runner-green")]);

    const card = cardOf("runner-green");
    const run = oneEl(card, "session-run");
    expect(squash(run)).toBe("running 212 of 415");
    expect(run.getAttribute("title")).toBe(FILE);
    expect(precedes(oneEl(card, "session-elapsed"), run), "below the session's line").toBe(true);
    expect(precedes(run, oneEl(card, "session-spend")), "above the spend").toBe(true);
    expect(compactText(card), "the file is not drawn on the closed card").not.toContain(FILE);

    const detail = await open("runner-green");
    expect(squash(detail), "the opened card names the file the run is at").toContain(FILE);
  });

  test("with no run going, the card has no running line", async () => {
    await mount([agent("resting-green")], [session("resting-green")]);

    expect(compactParts(cardOf("resting-green"), "session-run")).toHaveLength(0);
    expect(compactText(cardOf("resting-green"))).not.toContain("running ");
  });

  test("a streaming card without a session reads its running line as it does today", async () => {
    await mount([agent("plain-runner", { status: "busy" })], [], [streaming("plain-runner")]);

    const card = cardOf("plain-runner");
    expect(squash(card.querySelector(".app-agent-live"))).toBe(`running 212/415 · ${FILE}`);
    expect(card.querySelectorAll('[data-testid="session-run"]')).toHaveLength(0);
  });
});

describe("a card without a session reads as it does today", () => {
  test("an idle agent with no session keeps its idle line, its running time and its seen line, and says nothing of being heard", async () => {
    const a = agent("plain-idle", { lastSeen: T0 - 4_000, runtime_ms: 65_000 });
    await mount([a], []);

    const card = cardOf("plain-idle");
    expect(squash(card.querySelector(".app-agent-msg"))).toBe(a.idleLine!);
    expect(squash(card.querySelector('[data-testid="agent-runtime"]'))).toBe("1m 5s");
    expect(squash(card)).toContain("seen just now");
    expect(card.querySelectorAll('[data-testid="agent-heard"]')).toHaveLength(0);
    expect(card.querySelectorAll('[data-testid="agent-session"]')).toHaveLength(0);
  });

  test("a lost agent with no session still reads died, as today", async () => {
    await mount([agent("plain-lost", { liveness: "tombstoned", status: "offline", lastSeen: T0 - 7 * MIN })], []);

    const card = cardOf("plain-lost");
    expect(squash(card)).toContain("died 7m ago");
    expect(card.querySelectorAll('[data-testid="agent-heard"]')).toHaveLength(0);
  });

  test("a click on a card with a session still selects its agent, and ▾ still does not", async () => {
    await mount([agent("click-me")], [session("click-me")]);

    await actThenSettle(() => toggleOf(cardOf("click-me")).click());
    expect(cardOf("click-me").classList.contains("on"), "▾ selects nothing").toBe(false);
    await actThenSettle(() => cardOf("click-me").click());
    expect(cardOf("click-me").classList.contains("on"), "a click selects the agent").toBe(true);
  });
});
