// An agent's card with a session is fitted to its room — what gives way where
// the words have no room (storyboard F27) — when its width changes, when a
// font loads, or when its words change in length or kind, and then only that
// card. The seconds going by don't fit a card whose words keep their length
// and form (`heard 12s ago` to `heard 13s ago`), and never another card.
//
// Fitting a card means measuring it, and measuring is reading its layout. So
// the fits are counted here by the layout the page reads off the cards — every
// read of an element's box (`offset*`, `client*`, `scroll*`,
// `getBoundingClientRect`, `getClientRects`, `getComputedStyle`) on a card or
// inside one — without knowing how the page names its fitting. happy-dom lays
// nothing out, so what a fit decides is not looked at here: that is the e2e
// feature agent-card-cuts-no-word.feature.
//
// Drives the REAL public/app.js under happy-dom through the shared mount
// (tests/helpers/ui-mount.ts), every read answered by a REAL board in process
// (`bootInProcess`, a ":memory:" store, no socket). The stream is the shared
// fake and the watchdog is held off; the clock is set with `setSystemTime` and
// the page's tick (`runTickMs`, short here) is the only thing waited for.
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { BoardHandle } from "../../src/server.ts";
import { IN_PROCESS_ORIGIN, bootInProcess } from "../helpers/run-stream-harness";
import { mountUi, settleReads, undoAtUnmount, unmountUi } from "../helpers/ui-mount";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";
import { restoreServerLimitsFixture, serverConfigDir } from "../helpers/server-limits-fixture";

const NativeRequest = globalThis.Request;

/** 2026-12-29T06:00:00Z. */
const T0 = Date.UTC(2026, 11, 29, 6, 0, 0);
const S = 1_000;

const TICKS = { runTickMs: 25, cycleTickMs: 25, watchdogMs: 600_000 };
const SOME_TICKS_MS = 160;

const boards: BoardHandle[] = [];

function at(ms: number): void {
  setSystemTime(new Date(ms));
}

async function toBoard(h: BoardHandle, path: string, init?: { method?: string; body?: string }): Promise<{ status: number; text: string }> {
  const req = new NativeRequest(`${IN_PROCESS_ORIGIN}${path}`, {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined ? { body: init.body, headers: { "content-type": "application/json" } } : {}),
  });
  const res = await h.fetch(req);
  return { status: res.status, text: await res.text() };
}

async function post(h: BoardHandle, path: string, body: Record<string, unknown>, status = 200): Promise<void> {
  const res = await toBoard(h, path, { method: "POST", body: JSON.stringify(body) });
  expect(res.status, `${path}: ${res.text}`).toBe(status);
}

/** A board whose project holds an agent with an open session for each of `heardAt`, registered then. */
async function boardOf(heardAt: Array<[string, number]>): Promise<{ h: BoardHandle; key: string }> {
  serverConfigDir();
  const h = bootInProcess();
  boards.push(h);
  const key = crypto.randomUUID();
  h.store.addProject({ key, name: "card-fit", type: "backend", sutRoot: "/tmp/card-fit" });
  for (const [agentId, when] of heardAt) {
    at(when);
    await post(h, "/api/v2/agents/register", { projectKey: key, agentId, role: "report" });
    await post(h, "/api/v2/sessions/start", { projectKey: key, agentId, role: "report", startedAt: when }, 201);
  }
  return { h, key };
}

// ── the layout the page reads off the cards ──────────────────────────────────

/** Layout reads on each card, by the card's agent; null while not counting. */
let readsByCard: Map<string, number> | null = null;

function countOn(el: unknown): void {
  if (readsByCard === null || el === null || typeof el !== "object" || !("closest" in (el as object))) return;
  const card = (el as Element).closest('[data-testid="agent-row"]');
  if (card === null) return;
  const agent = (card.querySelector(".app-agent-name-text")?.textContent ?? "?").trim();
  readsByCard.set(agent, (readsByCard.get(agent) ?? 0) + 1);
}

/** Put `desc` back as `proto`'s own `name` at unmount: happy-dom's prototypes outlive the window. */
function restoreAtUnmount(proto: object, name: string, desc: PropertyDescriptor): void {
  undoAtUnmount(() => Object.defineProperty(proto, name, desc));
}

/** Wrap every layout read of the window just registered, so a read on a card is counted. */
function watchLayoutReads(): void {
  const boxGetters = [
    "offsetWidth", "offsetHeight", "offsetTop", "offsetLeft",
    "clientWidth", "clientHeight", "clientTop", "clientLeft",
    "scrollWidth", "scrollHeight",
  ];
  for (const name of boxGetters) {
    let proto: object | null = HTMLElement.prototype;
    while (proto !== null && Object.getOwnPropertyDescriptor(proto, name) === undefined) proto = Object.getPrototypeOf(proto);
    if (proto === null) continue;
    const desc = Object.getOwnPropertyDescriptor(proto, name)!;
    const get = desc.get;
    if (get === undefined) continue;
    restoreAtUnmount(proto, name, desc);
    Object.defineProperty(proto, name, {
      ...desc,
      get(this: Element) {
        countOn(this);
        return get.call(this);
      },
    });
  }
  for (const name of ["getBoundingClientRect", "getClientRects"] as const) {
    const original = Element.prototype[name] as (this: Element) => unknown;
    restoreAtUnmount(Element.prototype, name, Object.getOwnPropertyDescriptor(Element.prototype, name)!);
    (Element.prototype as unknown as Record<string, unknown>)[name] = function (this: Element) {
      countOn(this);
      return original.call(this);
    };
  }
  const computed = window.getComputedStyle.bind(window);
  window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
    countOn(el);
    return computed(el, pseudo);
  }) as typeof window.getComputedStyle;
}

async function openPage(h: BoardHandle, key: string): Promise<void> {
  let stream: FakeEventSource | null = null;
  await mountUi({
    pathname: `/p/${key}`,
    intervals: TICKS,
    fetch: async (url: string, init?: RequestInit) => {
      const path = url.replace(/^https?:\/\/[^/]+/, "");
      const body = typeof init?.body === "string" ? init.body : undefined;
      const res = await toBoard(h, path, { method: init?.method ?? "GET", ...(body !== undefined ? { body } : {}) });
      return new Response(res.text, { status: res.status, headers: { "content-type": "application/json" } });
    },
    beforeBoot: () => {
      watchLayoutReads();
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      );
    },
  });
  if (stream === null) throw new Error("the page opened no stream");
  (stream as FakeEventSource).open();
  await settleReads();
  // The page's first frames, its first fits among them, are behind it.
  await Bun.sleep(SOME_TICKS_MS);
  await settleReads();
}

function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function heardOf(agentId: string): string {
  const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="agent-row"]')).filter(
    (c) => squash(c.querySelector(".app-agent-name-text")) === agentId,
  );
  expect(cards, `exactly one card for ${agentId}`).toHaveLength(1);
  return squash(cards[0]!.querySelector('[data-testid="agent-heard"]'));
}

afterEach(async () => {
  readsByCard = null;
  await unmountUi();
  restoreEventSource();
  setSystemTime();
  while (boards.length > 0) boards.pop()!.stop();
  restoreServerLimitsFixture();
});

/** Fifty agents heard 16 s to 45 s before T0 + 45 s: no word on their cards changes length for the next fourteen seconds. */
function fiftyAgents(): Array<[string, number]> {
  return Array.from({ length: 50 }, (_, i) => [`agent-${String(i).padStart(2, "0")}`, T0 + (i % 30) * S] as [string, number]);
}

describe("an agent's card with a session, measured for its room", () => {
  test("fifty cards idle for five seconds, their words keeping their length and form: no card is measured", async () => {
    const { h, key } = await boardOf(fiftyAgents());
    at(T0 + 45 * S);
    await openPage(h, key);
    expect(heardOf("agent-00")).toBe("heard 45s ago");
    expect(heardOf("agent-29")).toBe("heard 16s ago");
    // Every card was drawn with its session, so every card is one the page fits.
    expect(document.querySelectorAll('[data-testid="agent-row"] [data-testid="agent-heard"]').length).toBe(50);

    readsByCard = new Map();
    for (let s = 46; s <= 50; s++) {
      at(T0 + s * S);
      await Bun.sleep(SOME_TICKS_MS);
    }
    await settleReads();
    const measured = readsByCard;
    readsByCard = null;

    // The seconds did go by on the cards.
    expect(heardOf("agent-00")).toBe("heard 50s ago");
    expect(heardOf("agent-29")).toBe("heard 21s ago");
    expect(Object.fromEntries(measured)).toEqual({});
  }, 30_000);

  test("one card whose words grow — `heard just now` to `heard 10s ago` — is measured, and no other card is", async () => {
    const heardAt = fiftyAgents();
    heardAt.push(["edge", T0 + 36 * S]);
    const { h, key } = await boardOf(heardAt);
    at(T0 + 45 * S);
    await openPage(h, key);
    expect(heardOf("edge")).toBe("heard just now");

    readsByCard = new Map();
    at(T0 + 46 * S);
    await Bun.sleep(SOME_TICKS_MS);
    await settleReads();
    const measured = readsByCard;
    readsByCard = null;

    expect(heardOf("edge")).toBe("heard 10s ago");
    expect([...measured.keys()]).toEqual(["edge"]);
    expect(measured.get("edge")).toBeGreaterThanOrEqual(1);
  }, 30_000);
});
