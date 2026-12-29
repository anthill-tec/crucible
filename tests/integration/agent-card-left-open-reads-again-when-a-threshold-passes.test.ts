// A page left open says at each moment what a page opened fresh says. The
// board decides an agent's liveness and its session's state; the page works
// out none of its own. When the next of its project's thresholds passes for
// an agent — quiet, not heard, pruned, its session abandoned — the page asks
// the board again: it reads the agents once more, and the sessions' part of
// the card with them, so the dot, the count online, the words when it was
// heard and the session's state change together.
//
// - One read serves every agent whose threshold passes at about the same
//   moment; with nobody at a threshold nothing is read, and an agent's report
//   moves its threshold on.
// - A browser's clock ahead of or behind the board's makes no loop of reads:
//   a read that changed nothing is asked again no sooner than five seconds
//   later, and again after that only while a threshold is due.
// - A hidden tab reads nothing; shown again, it reads at once if a threshold
//   has passed meanwhile.
// - The project's own thresholds hold, as they stand on the page after they
//   were changed.
//
// Drives the REAL public/app.js under happy-dom through the shared mount
// (tests/helpers/ui-mount.ts); every read the page makes is answered by a
// REAL board in process (`bootInProcess`, a ":memory:" store, no socket), so
// the liveness, the session states and the projects' count online are the
// board's own. The stream is the shared fake (no frame comes unless a test
// sends one) and the watchdog is held off, so the only reads are the ones the
// page decides on itself. The clock is set with `setSystemTime`, never slept
// for; the page notices the time on its own tick (`runTickMs`, short here),
// whose real interval is the only thing waited for. A clock skew is the
// board answering at the page's time minus the skew.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { IN_PROCESS_ORIGIN, bootInProcess } from "../helpers/run-stream-harness";
import { mountUi, settleReads, uiFetchLog, unmountUi, waitUntil } from "../helpers/ui-mount";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture";

// Bun's own, taken before any window replaces the globals: the board is
// spoken to with them.
const NativeRequest = globalThis.Request;

/** 2026-12-29T06:00:00Z: no minute moved here crosses a local midnight. */
const T0 = Date.UTC(2026, 11, 29, 6, 0, 0);
const S = 1_000;
const MIN = 60 * S;

/** The page's tick, short: the page notices the clock on it. The watchdog is held off. */
const TICKS = { runTickMs: 25, cycleTickMs: 25, watchdogMs: 600_000 };

/** Enough real time for the page's tick to have run several times. */
const SOME_TICKS_MS = 160;

// ── the clock ──────────────────────────────────────────────────────────────

/** The page's clock; the board's is this minus `skewMs`. */
let pageClock = T0;
let skewMs = 0;

/** Set the page's clock to `ms`. */
function atPage(ms: number): void {
  pageClock = ms;
  setSystemTime(new Date(ms));
}

/** Run `act` on the board's clock (the page's minus the skew), then put the page's back. */
async function onBoardClock<T>(act: () => Promise<T>): Promise<T> {
  setSystemTime(new Date(pageClock - skewMs));
  try {
    return await act();
  } finally {
    setSystemTime(new Date(pageClock));
  }
}

// ── the board ──────────────────────────────────────────────────────────────

const boards: BoardHandle[] = [];

function boot(): BoardHandle {
  serverConfigDir();
  const h = bootInProcess();
  boards.push(h);
  return h;
}

/** One request to the board, on its clock, answered as text. */
async function toBoard(h: BoardHandle, path: string, init?: { method?: string; body?: string }): Promise<{ status: number; text: string }> {
  return onBoardClock(async () => {
    const req = new NativeRequest(`${IN_PROCESS_ORIGIN}${path}`, {
      method: init?.method ?? "GET",
      ...(init?.body !== undefined ? { body: init.body, headers: { "content-type": "application/json" } } : {}),
    });
    const res = await h.fetch(req);
    return { status: res.status, text: await res.text() };
  });
}

async function post(h: BoardHandle, path: string, body: Record<string, unknown>, status = 200): Promise<Record<string, unknown>> {
  const res = await toBoard(h, path, { method: "POST", body: JSON.stringify(body) });
  expect(res.status, `${path}: ${res.text}`).toBe(status);
  return JSON.parse(res.text) as Record<string, unknown>;
}

/** A project on `window` (stale, tombstoned, pruned after), added straight to the store. */
async function project(h: BoardHandle, window: { t1_ms: number; t2_ms: number; t3_ms: number }): Promise<string> {
  const key = crypto.randomUUID();
  h.store.addProject({ key, name: "open-page", type: "backend", sutRoot: "/tmp/open-page" });
  await setWindow(h, key, window);
  return key;
}

async function setWindow(h: BoardHandle, key: string, window: { t1_ms: number; t2_ms: number; t3_ms: number }): Promise<void> {
  const res = await toBoard(h, `/api/v2/projects/${key}`, { method: "PATCH", body: JSON.stringify({ liveness: window }) });
  expect(res.status, `liveness: ${res.text}`).toBe(200);
}

/** The agent registers with `role` and starts a session of that role, on the board's clock now. */
async function withSession(h: BoardHandle, key: string, agentId: string, role: "report" | "ORCHESTRATOR"): Promise<void> {
  await post(h, "/api/v2/agents/register", { projectKey: key, agentId, role });
  await post(h, "/api/v2/sessions/start", { projectKey: key, agentId, role, startedAt: Date.now() - skewMs }, 201);
}

/** The agent reports (a heartbeat), on the board's clock now. */
async function heartbeat(h: BoardHandle, key: string, agentId: string): Promise<void> {
  await post(h, "/api/v2/agents/heartbeat", { projectKey: key, agentId });
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

/** Open the workspace for `key`, every read answered by `h`. */
async function openPage(h: BoardHandle, key: string): Promise<void> {
  stream = null;
  await mountUi({
    pathname: `/p/${key}`,
    intervals: TICKS,
    fetch: async (url: string, init?: RequestInit) => {
      const path = url.replace(/^https?:\/\/[^/]+/, "");
      const body = typeof init?.body === "string" ? init.body : undefined;
      const res = await toBoard(h, path, { method: init?.method ?? "GET", ...(body !== undefined ? { body } : {}) });
      return new Response(res.text, { status: res.status, headers: { "content-type": "application/json" } });
    },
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

/** How many times the page has read the agents (`GET /api/v2/agents`). */
function agentsReads(): number {
  return uiFetchLog.filter((url) => url.replace(/^https?:\/\/[^/]+/, "").split("?")[0] === "/api/v2/agents").length;
}

/** Let the page's tick run a few times at the clock as it stands, then let its reads land. */
async function letTicksRun(): Promise<void> {
  await Bun.sleep(SOME_TICKS_MS);
  await settleReads();
}

function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

interface CardView {
  agent: string;
  dot: string;
  heard: string;
  heardKind: string;
  sessionState: string;
}

interface PageView {
  online: string;
  cards: CardView[];
}

/** What the page says now: the count online, and each agent card's dot, heard words and session state. */
function viewOf(): PageView {
  const pane = document.querySelector('[data-testid="project-pane"]');
  expect(pane, "the workspace renders its Project pane").not.toBeNull();
  const online = /(\d+\/\d+) agents online/.exec(squash(document.body))?.[1] ?? "none";
  const cards = Array.from(pane!.querySelectorAll<HTMLElement>('[data-testid="agent-row"]')).map((card) => {
    const id = card.querySelector(".app-agent-id");
    const dotEl = id?.querySelector(".app-dot");
    const heardEl = card.querySelector('[data-testid="agent-heard"]');
    const kind = /app-agent-heard-(heard|quiet|lost)/.exec(heardEl?.getAttribute("class") ?? "")?.[1] ?? "none";
    return {
      agent: squash(card.querySelector(".app-agent-name-text")),
      dot: dotEl === null || dotEl === undefined ? (squash(id).includes("⚰") ? "⚰" : "none") : dotEl.className,
      heard: squash(heardEl),
      heardKind: kind,
      sessionState: squash(card.querySelector('[data-testid="session-state"]')),
    };
  });
  cards.sort((a, b) => a.agent.localeCompare(b.agent));
  return { online, cards };
}

function cardView(agent: string): CardView {
  const found = viewOf().cards.filter((c) => c.agent === agent);
  expect(found, `the pane holds exactly one card for ${agent}`).toHaveLength(1);
  return found[0]!;
}

/** Wait (on the page's tick) until the page's view equals `expected`, then assert it, so a miss shows its difference. */
async function expectViewSoon(expected: PageView, what: string): Promise<void> {
  try {
    await waitUntil(() => JSON.stringify(viewOf()) === JSON.stringify(expected), what);
  } catch {
    // Fall through: the assertion below names the difference.
  }
  await settleReads();
  expect(viewOf(), what).toEqual(expected);
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
  skewMs = 0;
  pageClock = T0;
  while (boards.length > 0) boards.pop()!.stop();
  restoreServerLimitsFixture();
});

// ── the tests ──────────────────────────────────────────────────────────────

/** Stale after 30 s, tombstoned (a session abandoned) after 60 s, pruned after 120 s. */
const WINDOW = { t1_ms: 30 * S, t2_ms: 60 * S, t3_ms: 120 * S };

/**
 * The board of the first test: an orchestrator and a worker heard at T0, a
 * second worker heard at T0 + 20 s, each with an open session.
 */
async function threeAgentsBoard(): Promise<{ h: BoardHandle; key: string }> {
  const h = boot();
  atPage(T0);
  const key = await project(h, WINDOW);
  await withSession(h, key, "mainline", "ORCHESTRATOR");
  await withSession(h, key, "worker-a", "report");
  atPage(T0 + 20 * S);
  await withSession(h, key, "worker-b", "report");
  return { h, key };
}

describe("an agent's card on a page left open, against a page opened fresh", () => {
  test("at each moment a threshold passes — quiet, not heard with its session abandoned, pruned — the open page says what a fresh page says: the dot, the count online, the words and the session's state", async () => {
    // Each just past a threshold: worker-a's at 30, 60 and 120 s, worker-b's at
    // 50, 80 and 140 s; mainline goes quiet at 30 s and stays so.
    const moments = [31, 51, 61, 81, 121, 141, 200].map((s) => T0 + s * S);

    // What a page opened fresh says at each moment, each on its own board.
    const fresh: PageView[] = [];
    for (const moment of moments) {
      const { h, key } = await threeAgentsBoard();
      atPage(moment);
      await openPage(h, key);
      fresh.push(viewOf());
      await unmountUi();
      restoreEventSource();
    }
    // The fresh pages themselves move with the thresholds (the comparison below has something to compare).
    expect(fresh[0]!.cards.find((c) => c.agent === "worker-a")?.heardKind).toBe("quiet");
    expect(fresh[2]!.cards.find((c) => c.agent === "worker-a")?.heardKind).toBe("lost");
    expect(fresh[2]!.cards.find((c) => c.agent === "worker-a")?.sessionState).toBe("abandoned");
    expect(fresh[6]!.cards.map((c) => c.agent)).toEqual(["mainline"]);

    // One page opened at T0 + 25 s and left open while the clock moves on.
    const { h, key } = await threeAgentsBoard();
    atPage(T0 + 25 * S);
    await openPage(h, key);
    expect(cardView("worker-a").heardKind).toBe("heard");
    for (let i = 0; i < moments.length; i++) {
      atPage(moments[i]!);
      await expectViewSoon(fresh[i]!, `the open page at T0 + ${(moments[i]! - T0) / S}s says what a fresh page says`);
    }
  }, 60_000);
});

describe("an agent's card on a page left open, its reads over a silent hour", () => {
  test("twenty agents falling silent at different times: one read of the agents for each moment a threshold passes, none between, and none once all are gone", async () => {
    const window = { t1_ms: 5 * MIN, t2_ms: 15 * MIN, t3_ms: 40 * MIN };
    const h = boot();
    atPage(T0);
    const key = await project(h, window);
    const heardAt: number[] = [];
    for (let i = 0; i < 20; i++) {
      atPage(T0 + i * 37 * S);
      heardAt.push(pageClock);
      await withSession(h, key, `worker-${String(i).padStart(2, "0")}`, "report");
    }
    const openedAt = T0 + 20 * 37 * S;
    atPage(openedAt);
    await openPage(h, key);

    // Every moment a threshold passes after the page opened, no two within
    // 8 s: the last eight go quiet after it opened, and all twenty are lost
    // and pruned after it.
    const moments = heardAt
      .flatMap((at) => [at + window.t1_ms, at + window.t2_ms, at + window.t3_ms])
      .filter((m) => m > openedAt)
      .sort((a, b) => a - b);
    expect(moments.length).toBe(48);

    const misses: string[] = [];
    for (const moment of moments) {
      const label = `T0 + ${(moment - T0) / S}s`;
      atPage(moment - 3 * S);
      const before = agentsReads();
      await letTicksRun();
      if (agentsReads() !== before) misses.push(`${agentsReads() - before} reads 3 s before ${label}, expected none`);

      const atMoment = agentsReads();
      atPage(moment + S);
      try {
        await waitUntil(() => agentsReads() > atMoment, `a read at ${label}`);
      } catch {
        // Counted below.
      }
      await letTicksRun();
      if (agentsReads() - atMoment !== 1) misses.push(`${agentsReads() - atMoment} reads at ${label}, expected exactly 1`);
    }
    expect(misses).toEqual([]);

    // All are gone; the rest of the hour reads nothing.
    expect(viewOf().cards).toEqual([]);
    const after = agentsReads();
    for (const at of [moments[moments.length - 1]! + 10 * MIN, openedAt + 60 * MIN]) {
      atPage(at);
      await letTicksRun();
    }
    expect(agentsReads()).toBe(after);
  }, 90_000);
});

describe("an agent's card on a page left open, with the browser's clock not the board's", () => {
  test("the page's clock 30 s ahead: the reads that change nothing come no closer than five seconds apart, and the card goes quiet once the board says so", async () => {
    skewMs = 30 * S;
    const h = boot();
    atPage(T0 + skewMs); // the board's T0
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + skewMs + 5 * S);
    await openPage(h, key);
    expect(cardView("worker-a").heardKind).toBe("heard");

    // Page time 35 s to 80 s, a second at a time: the board's 5 s to 50 s.
    const readsAtOpen = agentsReads();
    for (let s = 36; s <= 80; s++) {
      atPage(T0 + s * S);
      await Bun.sleep(30);
    }
    await settleReads();
    const reads = agentsReads() - readsAtOpen;
    // At most one read in each five seconds of the page's 45.
    expect(reads).toBeLessThanOrEqual(10);
    expect(reads).toBeGreaterThanOrEqual(1);
    // The board went quiet at its 30 s, the page's 60 s.
    expect(cardView("worker-a").heardKind).toBe("quiet");
  }, 30_000);

  test("the page's clock 30 s behind: no read before its own clock reaches a threshold, then the card says what the board says, with no loop of reads", async () => {
    skewMs = -30 * S;
    const h = boot();
    atPage(T0 + skewMs); // the board's T0
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + skewMs + 5 * S);
    await openPage(h, key);
    expect(cardView("worker-a").heardKind).toBe("heard");

    // Page time −25 s to 45 s: the board's 5 s to 75 s.
    const readsAtOpen = agentsReads();
    for (let s = -24; s <= 45; s++) {
      atPage(T0 + s * S);
      await Bun.sleep(30);
    }
    await settleReads();
    const reads = agentsReads() - readsAtOpen;
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(reads).toBeLessThanOrEqual(2);
    // The board had it lost from its 60 s, the page's 30 s.
    const card = cardView("worker-a");
    expect(card.heardKind).toBe("lost");
    expect(card.sessionState).toBe("abandoned");
  }, 30_000);
});

/** Make the document hidden or shown, as a browser does when its tab is left or come back to. */
function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("an agent's card on a page left open in a hidden tab", () => {
  test("hidden, it reads nothing as thresholds pass; shown again, it reads at once, once, and says what the board says", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + 5 * S);
    await openPage(h, key);
    expect(cardView("worker-a").heardKind).toBe("heard");

    setHidden(true);
    const hiddenAt = agentsReads();
    for (const s of [31, 61, 65]) {
      atPage(T0 + s * S);
      await letTicksRun();
    }
    expect(agentsReads(), "a hidden tab reads nothing").toBe(hiddenAt);

    setHidden(false);
    try {
      await waitUntil(() => agentsReads() > hiddenAt, "a read once shown");
    } catch {
      // Asserted below.
    }
    await letTicksRun();
    expect(agentsReads() - hiddenAt, "shown again, it reads once").toBe(1);
    const card = cardView("worker-a");
    expect(card.heardKind).toBe("lost");
    expect(card.sessionState).toBe("abandoned");
    expect(card.heard).toBe("not heard for 1m");
  }, 30_000);

  test("hidden and shown again with no threshold passed meanwhile, it reads nothing", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + 5 * S);
    await openPage(h, key);

    setHidden(true);
    atPage(T0 + 20 * S);
    await letTicksRun();
    const before = agentsReads();
    setHidden(false);
    await letTicksRun();
    expect(agentsReads()).toBe(before);
    expect(cardView("worker-a").heard).toBe("heard 20s ago");
  }, 30_000);
});

describe("an agent's card on a page left open, a report just before its threshold", () => {
  test("a report a second before it would go quiet moves its threshold on: no read at the old one, one read at the new one, and the card goes quiet then", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + 5 * S);
    await openPage(h, key);

    // The report, and the frame the board's stream sends for it.
    atPage(T0 + 29 * S);
    await heartbeat(h, key, "worker-a");
    (stream as FakeEventSource).dispatch("agents", key);
    await settleReads();
    expect(cardView("worker-a").heard).toBe("heard just now");

    const afterReport = agentsReads();
    atPage(T0 + 31 * S);
    await letTicksRun();
    expect(agentsReads(), "no read at the threshold the report moved on").toBe(afterReport);
    expect(cardView("worker-a").heardKind).toBe("heard");
    expect(cardView("worker-a").heard).toBe("heard just now");

    atPage(T0 + 60 * S);
    try {
      await waitUntil(() => agentsReads() > afterReport, "a read at the new threshold");
    } catch {
      // Asserted below.
    }
    await letTicksRun();
    expect(agentsReads() - afterReport).toBe(1);
    const card = cardView("worker-a");
    expect(card.heardKind).toBe("quiet");
    expect(card.heard).toBe("quiet for 31s");
  }, 30_000);
});

describe("an agent's card on a page left open, its project's thresholds changed", () => {
  test("thresholds made shorter on the page: it reads at the new one, not the old", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + 5 * S);
    await openPage(h, key);

    atPage(T0 + 10 * S);
    await setWindow(h, key, { t1_ms: 20 * S, t2_ms: 40 * S, t3_ms: 120 * S });
    (stream as FakeEventSource).dispatch("projects", key);
    await settleReads();

    const before = agentsReads();
    atPage(T0 + 21 * S);
    try {
      await waitUntil(() => agentsReads() > before, "a read at the shorter threshold");
    } catch {
      // Asserted below.
    }
    await letTicksRun();
    expect(agentsReads() - before).toBe(1);
    expect(cardView("worker-a").heardKind).toBe("quiet");
  }, 30_000);

  test("thresholds made longer on the page: no read at the old one, one at the new one", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withSession(h, key, "worker-a", "report");
    atPage(T0 + 5 * S);
    await openPage(h, key);

    atPage(T0 + 10 * S);
    await setWindow(h, key, { t1_ms: 50 * S, t2_ms: 100 * S, t3_ms: 200 * S });
    (stream as FakeEventSource).dispatch("projects", key);
    await settleReads();

    const before = agentsReads();
    atPage(T0 + 31 * S);
    await letTicksRun();
    expect(agentsReads(), "no read at the old threshold").toBe(before);
    expect(cardView("worker-a").heardKind).toBe("heard");

    atPage(T0 + 51 * S);
    try {
      await waitUntil(() => agentsReads() > before, "a read at the longer threshold");
    } catch {
      // Asserted below.
    }
    await letTicksRun();
    expect(agentsReads() - before).toBe(1);
    expect(cardView("worker-a").heardKind).toBe("quiet");
  }, 30_000);
});

// A threshold stays due until the board's answer agrees with it. A page whose
// clock runs a little ahead of the board's reads at its own threshold while
// the board still says the agent is heard; it asks again 5 s later, then 10,
// 20, 40 s and so on, doubling, until the board agrees or the agent reports.

/** Quiet after 30 s, not heard (its session abandoned) after 300 s, removed after an hour. */
const FAR_WINDOW = { t1_ms: 30 * S, t2_ms: 300 * S, t3_ms: 3600 * S };

/**
 * Move the page's clock from `fromS` to `toS` seconds past T0, `stepS` at a
 * time, letting the page's tick run at each; the first page second at which
 * `seen` holds is returned (or null).
 */
async function walkPage(fromS: number, toS: number, stepS: number, seen?: () => boolean): Promise<number | null> {
  let first: number | null = null;
  for (let s = fromS; s <= toS; s += stepS) {
    atPage(T0 + s * S);
    await Bun.sleep(30);
    if (first === null && seen !== undefined && seen()) first = s;
  }
  await settleReads();
  if (first === null && seen !== undefined && seen()) first = toS;
  return first;
}

describe("an agent's card on a page whose clock runs a little ahead of the board's, thresholds far apart", () => {
  for (const { aheadS, withinS, readsAtEach } of [
    // The board agrees at the second read: 30 s, then 5 s later.
    { aheadS: 2, withinS: 6, readsAtEach: 2 },
    // The board agrees at the third: 30 s, 35 s, then 10 s later at 45 s.
    { aheadS: 12, withinS: 21, readsAtEach: 3 },
  ]) {
    test(`the page's clock ${aheadS} s ahead: the card goes quiet within ${withinS} s of the board saying so, and not heard and abandoned likewise, in ${readsAtEach} reads each and none more once the board agrees`, async () => {
      skewMs = aheadS * S;
      const h = boot();
      atPage(T0 + skewMs); // the board's T0
      const key = await project(h, FAR_WINDOW);
      await withSession(h, key, "worker-a", "report");
      atPage(T0 + skewMs + 5 * S);
      await openPage(h, key);
      expect(cardView("worker-a").heardKind).toBe("heard");

      // The first threshold: the board says quiet from its 30 s, the page's 30 + ahead.
      const beforeQuiet = agentsReads();
      const quietAt = await walkPage(aheadS + 6, 80, 1, () => cardView("worker-a").heardKind === "quiet");
      expect(quietAt, "the card goes quiet").not.toBeNull();
      expect(quietAt!, "no later than the wait allows after the board says quiet").toBeLessThanOrEqual(30 + aheadS + withinS);
      expect(agentsReads() - beforeQuiet, "the reads at the first threshold, as the doubling gives them").toBe(readsAtEach);

      // Between the thresholds, once the board agrees, nothing is read.
      const betweenAt = agentsReads();
      await walkPage(90, 290, 10);
      expect(agentsReads(), "no read once the board agrees, before the next threshold").toBe(betweenAt);
      expect(cardView("worker-a").heardKind).toBe("quiet");

      // The second threshold: not heard and its session abandoned from the board's 300 s.
      const lostAt = await walkPage(291, 340, 1, () => {
        const card = cardView("worker-a");
        return card.heardKind === "lost" && card.sessionState === "abandoned";
      });
      expect(lostAt, "the card says not heard, its session abandoned").not.toBeNull();
      expect(lostAt!, "no later than the wait allows after the board says not heard").toBeLessThanOrEqual(300 + aheadS + withinS);
      expect(agentsReads() - betweenAt, "the reads at the second threshold, as the doubling gives them").toBe(readsAtEach);

      // And once more, nothing after the board agrees.
      const afterLost = agentsReads();
      await walkPage(350, 600, 10);
      expect(agentsReads(), "no read once the board agrees").toBe(afterLost);
      const card = cardView("worker-a");
      expect(card.heardKind).toBe("lost");
      expect(card.sessionState).toBe("abandoned");
    }, 60_000);
  }
});

/** The agent registers as `report` and starts its session as the orchestrator actor, on the board's clock now. */
async function withOrchestratorActorSession(h: BoardHandle, key: string, agentId: string): Promise<void> {
  await post(h, "/api/v2/agents/register", { projectKey: key, agentId, role: "report" });
  await post(h, "/api/v2/sessions/start", { projectKey: key, agentId, role: "report", actor: "orchestrator", startedAt: Date.now() - skewMs }, 201);
}

// An orchestrator with an open session is never said to be not heard, nor
// its session abandoned, by the board: past the time for lost the page's
// thresholds never come true there. The page makes no steady reads of them.
describe("an orchestrator's card on a page left open, silent an hour past the time for lost", () => {
  test("an orchestrator by its role: one read makes it quiet, and none after that in the hour", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withSession(h, key, "mainline", "ORCHESTRATOR");
    atPage(T0 + 5 * S);
    await openPage(h, key);
    expect(cardView("mainline").heardKind).toBe("heard");

    const beforeQuiet = agentsReads();
    const quietAt = await walkPage(6, 40, 1, () => cardView("mainline").heardKind === "quiet");
    expect(quietAt, "the card goes quiet").not.toBeNull();
    expect(agentsReads() - beforeQuiet, "one read at the time for quiet").toBe(1);

    const afterQuiet = agentsReads();
    await walkPage(41, 200, 1);
    await walkPage(205, 3660, 5);
    expect(agentsReads() - afterQuiet, "no read for it after it is quiet").toBe(0);
    const card = cardView("mainline");
    expect(card.heardKind).toBe("quiet");
    expect(card.sessionState).not.toBe("abandoned");
  }, 90_000);

  test("an orchestrator by its session's actor alone: no more than ten reads in the hour, and still quiet", async () => {
    const h = boot();
    atPage(T0);
    const key = await project(h, WINDOW);
    await withOrchestratorActorSession(h, key, "by-actor");
    atPage(T0 + 5 * S);
    await openPage(h, key);
    expect(cardView("by-actor").heardKind).toBe("heard");

    const beforeQuiet = agentsReads();
    await walkPage(6, 40, 1);
    expect(cardView("by-actor").heardKind).toBe("quiet");
    expect(agentsReads() - beforeQuiet, "one read at the time for quiet").toBe(1);

    const afterQuiet = agentsReads();
    await walkPage(41, 200, 1);
    await walkPage(205, 3660, 5);
    const reads = agentsReads() - afterQuiet;
    expect(reads, "no more than ten reads in the hour").toBeLessThanOrEqual(10);
    const card = cardView("by-actor");
    expect(card.heardKind).toBe("quiet");
    expect(card.sessionState).not.toBe("abandoned");
  }, 90_000);
});
