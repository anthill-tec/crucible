// The Plans strip (storyboard F34), mounted in happy-dom: the production shell
// over a scripted board whose quota read answers what each test gives it.
//
// What the page draws, as these suites pin it:
//
//   [data-testid="plans-strip"]    the row under the title bar, on the home page
//                                  and every workspace tab; not in the document
//                                  at all until the quota read holds a plan.
//   [data-testid="plan-chip"]      one per plan, naming its provider and plan;
//                                  activating it opens the plan's shares.
//   [data-testid="plan-window"]    inside a chip, one per window: its name, its
//                                  share used ("62%") or "unknown", and when it
//                                  resets.
//   [data-testid="plan-reported"]  inside a chip: when the plan was last
//                                  reported, in the board's time zone.
//   [data-testid="plan-shares"]    the open shares of one plan; at most one in
//                                  the document.
//   [data-testid="plan-shares-window"]   inside the shares, one per window with
//                                  a share: its name and
//     [data-testid="plan-shares-figure"]   the window's figure,
//     [data-testid="plan-share"]           one part per project, by name,
//     [data-testid="plan-share-outside"]   the part outside tracked projects,
//     [data-testid="plan-shares-unpriced"] how many sessions couldn't be
//                                  priced; only when there are any.
//
// The quota read's answer is the board's own (`GET /api/v2/quota`, described
// in tests/helpers/plan-quota.ts). The fixture answers it as the board does: a
// window whose reset has passed by the time of the read carries no
// `usedPercent` and no `shares`.
import { afterEach } from "bun:test";
import { mountUi, unmountUi, settleReads } from "./ui-mount";
import { FakeEventSource, installEventSource, restoreEventSource } from "./stream-workspace-harness";
import type { PlanWire, WindowWire } from "./plan-quota";

export type { PlanWire, WindowWire };

/** The board's configured zone in these suites: an offset no host runs in. */
export const BOARD_ZONE = "Pacific/Chatham";

export interface ProjectFixture {
  key: string;
  name: string;
}

export const ALPHA: ProjectFixture = { key: "p-alpha", name: "Alpha" };
export const BETA: ProjectFixture = { key: "p-beta", name: "Beta" };
export const GAMMA: ProjectFixture = { key: "p-gamma", name: "Gamma" };
export const PROJECTS: ProjectFixture[] = [ALPHA, BETA, GAMMA];

/** What the quota read answers: a body, or a failed status. */
export type QuotaAnswer = { plans: PlanWire[] } | { status: number };

export interface BoardScript {
  /** Where the window opens; `/` when omitted. */
  pathname?: string;
  projects?: ProjectFixture[];
  /** Read afresh on every quota read, so a test can change what the next read answers. */
  quota: () => QuotaAnswer;
  /** Install a scriptable stream, so the test can send the frame a report is announced by. */
  stream?: boolean;
  /** Run once the window is registered and before app.js evaluates, after the stream is installed. */
  beforeBoot?: () => void;
}

/** The mounted page's live stream, when the mount installed one. */
let liveStream: FakeEventSource | null = null;
/** How many quota reads the mounted page made. */
let quotaReads = 0;

/** A JSON answer the shell's `getJson` reads. */
function answer(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => structuredClone(body),
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** A plan as the board reads it at `now`: windows past their reset lose their figure and shares. */
function asReadAt(plan: PlanWire, now: number): PlanWire {
  return {
    ...plan,
    windows: plan.windows.map((w) => {
      if (w.resetsAt > now) return w;
      const { usedPercent: _figure, shares: _shares, ...rest } = w;
      return rest as WindowWire;
    }),
  };
}

function projectWire(p: ProjectFixture): Record<string, unknown> {
  return {
    key: p.key,
    name: p.name,
    type: "backend",
    agentsOnline: 0,
    agentsTotal: 0,
    active: true,
    lastActivity: Date.now(),
  };
}

/** Mount the production shell over the scripted board, and wait for its boot reads. */
export async function mountBoard(script: BoardScript): Promise<void> {
  const projects = script.projects ?? PROJECTS;
  liveStream = null;
  quotaReads = 0;
  await mountUi({
    pathname: script.pathname ?? "/",
    beforeBoot: () => {
      if (script.stream === true) {
        installEventSource(
          class extends FakeEventSource {
            constructor(url: string) {
              super(url);
              liveStream = this;
            }
          },
        );
      }
      script.beforeBoot?.();
    },
    fetch: (url) => {
      const pathOnly = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]!;
      if (pathOnly === "/api/v2/quota") {
        quotaReads += 1;
        const scripted = script.quota();
        if ("status" in scripted) return answer(scripted.status, { ok: false, error: "quota read failed" });
        const now = Date.now();
        return answer(200, { ok: true, plans: scripted.plans.map((p) => asReadAt(p, now)) });
      }
      if (pathOnly === "/api/v2/projects") return answer(200, { ok: true, projects: projects.map(projectWire) });
      if (pathOnly === "/api/v2/agents") return answer(200, { ok: true, agents: [] });
      if (pathOnly === "/api/v2/health") {
        return answer(200, { ok: true, version: "2.0.0-test", counts: { events: 0 }, timeZone: BOARD_ZONE });
      }
      if (pathOnly === "/api/v2/events") return answer(200, { ok: true, events: [], openRuns: [] });
      if (pathOnly === "/api/v2/plans") return answer(200, { ok: true, plans: [] });
      if (/^\/api\/v2\/projects\/[^/]+\/release-proposals$/.test(pathOnly)) {
        return answer(200, { ok: true, proposals: [], totalCount: 0 });
      }
      if (/^\/api\/v2\/projects\/[^/]+\/releases$/.test(pathOnly)) return answer(200, { ok: true, releases: [] });
      if (/^\/api\/v2\/projects\/[^/]+\/queue$/.test(pathOnly)) return answer(200, { ok: true, entries: [] });
      if (/^\/api\/v2\/projects\/[^/]+\/plans$/.test(pathOnly)) return answer(200, { ok: true, plans: [] });
      return answer(404, { ok: false, error: `plans-strip fixture: unscripted url ${url}` });
    },
  });
}

/** The frame the board's stream sends when a plan's quota is reported: kind `quota`, no project. */
export async function announceQuotaReport(): Promise<void> {
  if (liveStream === null) throw new Error("announceQuotaReport: the mount installed no stream (pass stream: true)");
  liveStream.dispatchRaw(JSON.stringify({ type: "quota" }));
  await settleReads();
}

/** The mounted page's stream opens, as a board's stream does once it answers. */
export async function openStream(): Promise<void> {
  if (liveStream === null) throw new Error("openStream: the mount installed no stream (pass stream: true)");
  liveStream.open();
  await settleReads();
}

/** How many quota reads the mounted page has made. */
export function quotaReadCount(): number {
  return quotaReads;
}

/** Unmount after each test, and put back the stream global a mount replaced. */
export function unmountAfterEach(): void {
  afterEach(async () => {
    await unmountUi();
    restoreEventSource();
    liveStream = null;
  });
}

export const textOf = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

export const strip = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="plans-strip"]');

export const chips = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="plan-chip"]'));

export const openShares = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-testid="plan-shares"]'));

/** The one chip whose text names `plan`; fails by name when there is none or more than one. */
export function chipOf(plan: string): HTMLElement {
  const found = chips().filter((c) => textOf(c).includes(plan));
  if (found.length !== 1) {
    throw new Error(`expected one plan-chip naming ${plan}, found ${found.length}: ${chips().map(textOf).join(" | ")}`);
  }
  return found[0]!;
}

/** The window of `chip` whose text names `name`. */
export function windowIn(chip: HTMLElement, name: string): HTMLElement {
  const found = Array.from(chip.querySelectorAll<HTMLElement>('[data-testid="plan-window"]')).filter((w) =>
    textOf(w).includes(name),
  );
  if (found.length !== 1) {
    throw new Error(`expected one plan-window naming ${name} in ${textOf(chip)}, found ${found.length}`);
  }
  return found[0]!;
}

/** The shares block of window `name` in the open shares. */
export function sharesWindow(shares: HTMLElement, name: string): HTMLElement {
  const found = Array.from(shares.querySelectorAll<HTMLElement>('[data-testid="plan-shares-window"]')).filter((w) =>
    textOf(w).includes(name),
  );
  if (found.length !== 1) {
    throw new Error(`expected one plan-shares-window naming ${name} in ${textOf(shares)}, found ${found.length}`);
  }
  return found[0]!;
}

/** The last percentage an element's text shows, as a number; NaN when it shows none. */
export function shownPercent(el: Element | null | undefined): number {
  const all = [...textOf(el).matchAll(/(\d+(?:\.\d+)?)\s*%/g)];
  if (all.length === 0) return Number.NaN;
  return Number(all[all.length - 1]![1]);
}

/** True when the element's text shows any percentage at all. */
export function showsAPercent(el: Element | null | undefined): boolean {
  return /\d\s*%/.test(textOf(el));
}

/** Activate a control the way a keyboard does: a native button's Enter is its click. */
export async function pressEnter(el: HTMLElement): Promise<void> {
  el.focus();
  if (el.tagName === "BUTTON") el.click();
  else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settleReads();
}

/** Escape, pressed where the focus is. */
export async function pressEscape(): Promise<void> {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await settleReads();
}

/** A clock (`HH:MM`) of `ms` in `timeZone`. */
export function clockIn(ms: number, timeZone: string): string {
  const parts: Record<string, string> = {};
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  for (const { type, value } of format.formatToParts(new Date(ms))) parts[type] = value;
  return `${parts.hour}:${parts.minute}`;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
