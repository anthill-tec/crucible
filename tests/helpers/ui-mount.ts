// THE SHARED UI MOUNT — the production SPA shell in happy-dom, with its
// intervals opt-in per mount.
//
// Real VanJS/VanX vendor bundles, the real public/app-logic.mjs and the real
// public/app.js, in the order every mounting test file has always used:
// register happy-dom, evaluate the vendor bundles, import a fresh (cache-
// busted) app-logic.mjs — which writes a fresh `window.CrucibleLogic` — then
// evaluate app.js, whose `boot` hands that object to `main(L)`.
//
// INTERVALS ARE OPT-IN, ONE MOUNT AT A TIME. `intervals` replaces
// `window.CrucibleLogic.intervals` with a NEW object (the module's own values
// with the given ones laid over them) after the app-logic import and before
// the app.js eval, so every timer the shell arms on that mount reads it.
// With no `intervals` the bridge is left exactly as the module built it and
// the production cadences run: a test that relies on no poll firing keeps
// the defaults simply by passing none.
//
// A MOUNT WAITS FOR ITS READS. `mountUi` ends with `settleReads()`, so it
// resolves only once every read the shell's boot made has answered, and
// `actThenSettle` does the same after an interaction. `settleReads` fails BY
// NAME (`reads still in flight after <deadline>ms`) when it has not settled
// by its deadline, rather than returning silently — with the one exception
// below, a mount given its own poll whose board is still busy.
//
// WHAT "SETTLED" MEANS: THE CHAIN THE WAIT BEGAN WITH HAS DRAINED. Every read
// gets a sequence number from its mount. A wait tracks (a) every read in
// flight when it began and (b) every read that STARTS within `CHAIN_TICKS`
// zero-length ticks of the wait's start or of a tracked read's answer — a
// refresh is a chain, each read's answer starting the next within ticks, and
// an interaction's reads start within ticks of the interaction. The wait is
// settled once no tracked read is in flight and `CHAIN_TICKS` ticks have
// passed since the last tracked answer. A read a later timer starts — a poll
// tick firing while the chain's reads are still out, or after the chain has
// drained — is not adjacent to a tracked answer, so it is not waited for: a
// short poll under slow reads, which almost always has SOME read in flight,
// no longer keeps the board from settling.
//
// A STUCK READ FAILS THE WAIT; A POLLING MOUNT'S BUSY BOARD DOES NOT. On a
// mount given `intervals.pollMs`, the wait at its deadline fails by name only
// if a tracked read has been in flight for at least half the deadline
// (`STUCK_READ_MS`): a read that never answers. When every tracked read is
// younger than that, the chain is still moving — the poll's refresh running
// back to back with the work under test, which no generic "settled" can tell
// apart — and the wait simply ends there. A test on such a board waits for
// what it asserts with a named `waitUntil`. On any other mount nothing keeps
// the board busy, so a wait still unsettled at its deadline — a read that
// never answers, or a refresh that never stops — fails by name.
//
// A MOUNT'S READS ARE ITS OWN. Each mount keeps its own in-flight set,
// sequence and poll count in the fetch wrapper's closure, so a read one mount
// started never touches another's count, and the count only ever holds the
// reads that are really out (it cannot go negative). `unmountUi` RETIRES the
// mount before it unregisters the window: a retired mount's read that is
// still asleep, still waiting on the fixture, or started afterwards never
// answers, so the old app's refresh chain stops where it is and never runs
// against the next mount's window. Retiring rather than draining keeps
// teardown instant and cannot hang on a read that never answers.
//
// SLOW READS ON DEMAND. With `CRUCIBLE_UI_READ_DELAY_MS` set to a positive
// number, every read waits that many milliseconds before the fixture answers
// it, inside the in-flight count, so `settleReads` waits for it. Unset, empty
// or not a positive number, no read is delayed and no timer is armed.
//
// The intervals a test passes are used exactly as given, with or without
// the delay setting.
//
// ONE POLL-TICK WAIT. `waitForPollTick` waits for a CONDITION — the next
// poll's first read (`/api/v2/projects`, which every `refetch` reads first)
// observed on the mounted shell's fetch — within a 1 s deadline, then settles
// until no read is in flight. It never sleeps out a duration: a poll that
// never fires fails it at the deadline, by name.
//
// The deadlines run on `performance.now()`, never `Date.now()`, so a test
// that pins or moves the wall clock with `setSystemTime` cannot freeze them.
//
// WHAT OUTLIVES THE WINDOW IS UNDONE AT UNMOUNT. happy-dom's element classes
// are its module's own, not the window's: `HTMLElement.prototype` and
// `Element.prototype` are the same objects in every window this process
// registers, so a measure a test puts on them stays for every later file in
// the run. A helper that sets one hands its undo to `undoAtUnmount`, and
// `unmountUi` runs every undo, last first, once the window is gone.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { settleDom } from "./dom-settle";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const VAN_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-1.5.5.nomodule.min.js"), "utf8");
const VAN_X_SRC = readFileSync(path.join(REPO_ROOT, "public/vendor/van-x-0.6.3.nomodule.min.js"), "utf8");
const APP_JS_SRC = readFileSync(path.join(REPO_ROOT, "public/app.js"), "utf8");
const APP_LOGIC_PATH = path.join(REPO_ROOT, "public/app-logic.mjs");

/** The shell's six interval settings (`window.CrucibleLogic.intervals`). */
export interface UiIntervals {
  pollMs?: number;
  cycleTickMs?: number;
  runTickMs?: number;
  watchdogMs?: number;
  silenceMs?: number;
  reconnectMs?: number;
}

/** A short poll, at the safe minimum: for a test that waits on a poll tick. */
export const SHORT_POLL: UiIntervals = Object.freeze({ pollMs: 200 });

/** The deadline every condition wait in this helper gives its condition. */
export const TICK_DEADLINE_MS = 1000;

/** The fixture's answer to one of the shell's reads. */
export type UiFetch = (url: string, init?: RequestInit) => Promise<Response> | Response;

export interface UiMountOptions {
  /** Path (and query) the window opens at; `/` when omitted. */
  pathname?: string;
  /** The test file's own fixture fetch: every read the shell makes goes here. */
  fetch: UiFetch;
  /** Short intervals for THIS mount only; none keeps the production values. */
  intervals?: UiIntervals;
  /** File-specific setup once the window is registered and its fetch wired,
   *  before any script evaluates (spies, storage, a fake EventSource …). */
  beforeBoot?: () => void;
  /** The body the shell mounts into; `<div id="app"></div>` when omitted. */
  bodyHtml?: string;
}

let cacheBust = 0;

/** Zero-length ticks within which one read's answer (or a wait's start) leads to the next read. */
const CHAIN_TICKS = 4;

/** How long a tracked read must have been in flight at the deadline to fail the wait. */
const STUCK_READ_MS = TICK_DEADLINE_MS / 2;

/** One `settleReads` wait: the reads it tracks, counted in its own zero-length ticks. */
interface SettleWatch {
  tracked: Set<number>;
  tick: number;
  lastActivityTick: number;
}

/** One mount's reads, held by its fetch wrapper's closure. */
interface MountReads {
  retired: boolean;
  /** The test gave this mount its own poll (`intervals.pollMs`), so its board may never go quiet. */
  polling: boolean;
  nextSeq: number;
  /** Each read in flight, by sequence number, with the `performance.now()` it started at. */
  inFlight: Map<number, number>;
  pollReads: number;
  watch: SettleWatch | null;
}

/** The live mount's reads; null when no window is mounted. */
let currentReads: MountReads | null = null;

/** Every read the mounted shell made, in order, as the url it asked for. */
export const uiFetchLog: string[] = [];

/** The test-only read delay: every read waits this long before it is answered. */
const READ_DELAY_SETTING = "CRUCIBLE_UI_READ_DELAY_MS";

/** The read delay in ms, or 0 when the setting is unset, empty or not a positive number. */
function readDelayMs(): number {
  const raw = process.env[READ_DELAY_SETTING];
  if (raw === undefined || raw.trim() === "") return 0;
  const ms = Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function urlOf(input: unknown): string {
  if (typeof input === "string") return input;
  const asUrl = (input as { url?: unknown; href?: unknown }) ?? {};
  if (typeof asUrl.url === "string") return asUrl.url;
  if (typeof asUrl.href === "string") return asUrl.href;
  return String(input);
}

/** The read every `refetch` makes first — and so the mark of a poll tick. */
function isPollRead(url: string): boolean {
  const pathOnly = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
  return pathOnly === "/api/v2/projects";
}

/** Mount the production shell, every read answered by `opts.fetch`. */
export async function mountUi(opts: UiMountOptions): Promise<void> {
  await unmountUi();
  await GlobalRegistrator.register({ url: `http://localhost${opts.pathname ?? "/"}` });
  undoAtUnmount(holdObserverCallbacks());
  document.body.innerHTML = opts.bodyHtml ?? '<div id="app"></div>';
  uiFetchLog.length = 0;

  const reads: MountReads = {
    retired: false,
    polling: opts.intervals?.pollMs !== undefined,
    nextSeq: 0,
    inFlight: new Map(),
    pollReads: 0,
    watch: null,
  };
  currentReads = reads;
  const answer = opts.fetch;
  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (input: unknown, init?: RequestInit) => {
    if (reads.retired) return neverAnswered();
    const url = urlOf(input);
    uiFetchLog.push(url);
    if (isPollRead(url)) reads.pollReads += 1;
    const seq = reads.nextSeq;
    reads.nextSeq += 1;
    reads.inFlight.set(seq, performance.now());
    const startWatch = reads.watch;
    if (startWatch !== null && startWatch.tick - startWatch.lastActivityTick < CHAIN_TICKS) {
      startWatch.tracked.add(seq);
    }
    try {
      const delay = readDelayMs();
      if (delay > 0) await Bun.sleep(delay);
      if (reads.retired) return neverAnswered();
      const response = await answer(url, init);
      if (reads.retired) return neverAnswered();
      return response;
    } finally {
      reads.inFlight.delete(seq);
      const endWatch = reads.watch;
      if (endWatch !== null && endWatch.tracked.delete(seq)) endWatch.lastActivityTick = endWatch.tick;
    }
  }) as typeof fetch;

  opts.beforeBoot?.();

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);
  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?uiMount=${cacheBust}`);

  if (opts.intervals !== undefined) {
    const logic = (globalThis as unknown as { CrucibleLogic: { intervals?: UiIntervals } }).CrucibleLogic;
    logic.intervals = { ...(logic.intervals ?? {}), ...opts.intervals };
  }

  (0, eval)(APP_JS_SRC);
  await settleReads();
}

/** The own name happy-dom gives a node's array of mutation listeners, each `{ options, callback: WeakRef }`. */
const MUTATION_LISTENERS = "mutationListeners";

/** The node's array of mutation listeners, or a throw naming what happy-dom changed. */
function mutationListenersOf(target: Node): Array<{ callback?: { deref?: () => unknown } }> {
  const key = Object.getOwnPropertySymbols(target).find((symbol) => symbol.description === MUTATION_LISTENERS);
  const listeners = key === undefined ? undefined : (target as unknown as Record<symbol, unknown>)[key];
  if (!Array.isArray(listeners)) {
    throw new Error(`ui-mount: happy-dom's node has no ${MUTATION_LISTENERS} array any more; holdObserverCallbacks needs a look`);
  }
  return listeners;
}

// happy-dom holds an observer's callback by a WeakRef alone, so one garbage collection silences it for good;
// a browser does not, so the mount holds each callback strongly from `observe` to `disconnect` or the unmount.
function holdObserverCallbacks(): () => void {
  const proto = globalThis.MutationObserver.prototype;
  const shared = Object.getPrototypeOf(proto) as MutationObserver;
  if (Object.hasOwn(proto, "observe") || !Object.hasOwn(shared, "observe") || !Object.hasOwn(shared, "disconnect")) {
    throw new Error("ui-mount: the window's MutationObserver is no longer happy-dom's per-window subclass; holdObserverCallbacks needs a look");
  }
  const held = new Map<MutationObserver, Map<Node, unknown>>();
  const observe = shared.observe;
  const disconnect = shared.disconnect;
  Object.defineProperty(proto, "observe", {
    configurable: true,
    writable: true,
    value: function heldObserve(this: MutationObserver, target: Node, options?: MutationObserverInit): void {
      const before = target ? new Set(mutationListenersOf(target)) : new Set();
      observe.call(this, target, options); // a target that is no node throws here, as happy-dom says it
      const targets = held.get(this) ?? new Map<Node, unknown>();
      held.set(this, targets);
      if (targets.has(target)) return; // observing the same target again only changes its options
      const added = mutationListenersOf(target).filter((listener) => !before.has(listener));
      const callback = added.length === 1 ? added[0].callback?.deref?.() : undefined;
      if (typeof callback !== "function") {
        throw new Error("ui-mount: happy-dom's observe no longer adds one listener with a WeakRef callback; holdObserverCallbacks needs a look");
      }
      targets.set(target, callback);
    },
  });
  Object.defineProperty(proto, "disconnect", {
    configurable: true,
    writable: true,
    value: function heldDisconnect(this: MutationObserver): void {
      held.delete(this);
      disconnect.call(this);
    },
  });
  return () => {
    Reflect.deleteProperty(proto, "observe");
    Reflect.deleteProperty(proto, "disconnect");
    held.clear();
  };
}

/** What the mounted window's helpers set that does not go with the window, each to be undone. */
const undos: Array<() => void> = [];

/** Undo `undo` at the next `unmountUi`: for what a mount sets that outlives its window (a prototype's measure). */
export function undoAtUnmount(undo: () => void): void {
  undos.push(undo);
}

/** Tear the mounted window down (its timers go with it). Safe to call twice.
 *  The mount is retired first: none of its reads answers from here on. Then
 *  what its helpers set beyond the window is undone, last first. */
export async function unmountUi(): Promise<void> {
  if (currentReads !== null) {
    currentReads.retired = true;
    currentReads = null;
  }
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  while (undos.length > 0) undos.pop()!();
}

/** The answer a retired mount's read gets: none, so the old app never resumes. */
function neverAnswered(): Promise<Response> {
  return new Promise<Response>(() => {});
}

/** Wait until `condition` holds, yielding between checks, or fail by name. */
export async function waitUntil(
  condition: () => boolean,
  what: string,
  deadlineMs: number = TICK_DEADLINE_MS,
): Promise<void> {
  const deadline = performance.now() + deadlineMs;
  while (!condition()) {
    if (performance.now() >= deadline) {
      throw new Error(`${what}: not observed within ${deadlineMs}ms`);
    }
    await Bun.sleep(5);
  }
}

/** True when a read the wait tracks has been in flight for `STUCK_READ_MS` or more. */
function hasStuckRead(reads: MountReads | null, watch: SettleWatch): boolean {
  if (reads === null) return false;
  const now = performance.now();
  for (const seq of watch.tracked) {
    const startedAt = reads.inFlight.get(seq);
    if (startedAt !== undefined && now - startedAt >= STUCK_READ_MS) return true;
  }
  return false;
}

/** Wait until the reads in flight now, and the reads they lead to, have answered, then flush
 *  the render. A read a later timer starts is not waited for (see the header).
 *  At the deadline, fails by name — except on a polling mount whose tracked reads are none of
 *  them stuck, where the chain is still moving and the wait ends without failing. */
export async function settleReads(): Promise<void> {
  const deadline = performance.now() + TICK_DEADLINE_MS;
  const reads = currentReads;
  const watch: SettleWatch = { tracked: new Set(reads?.inFlight.keys() ?? []), tick: 0, lastActivityTick: 0 };
  const outer = reads?.watch ?? null;
  if (reads !== null) reads.watch = watch;
  try {
    while (watch.tracked.size > 0 || watch.tick - watch.lastActivityTick < CHAIN_TICKS) {
      if (performance.now() >= deadline) {
        if (reads !== null && reads.polling && !hasStuckRead(reads, watch)) break;
        throw new Error(
          `settleReads: reads still in flight after ${TICK_DEADLINE_MS}ms (${watch.tracked.size} in flight)`,
        );
      }
      await settleDom({ ticks: 1 });
      watch.tick += 1;
    }
  } finally {
    if (reads !== null) reads.watch = outer;
  }
  await settleDom({ ticks: 8 });
}

/** Run an interaction (a click, a navigation, an event), await it if it returns a
 *  promise, then wait for the reads it caused (`settleReads`). */
export async function actThenSettle(action: () => unknown | Promise<unknown>): Promise<void> {
  await action();
  await settleReads();
}

/** How many poll-mark reads (`/api/v2/projects`) the mounted shell has made. */
export function pollReadCount(): number {
  return currentReads?.pollReads ?? 0;
}

/** Wait for the NEXT poll's read (1 s deadline), then settle until its refresh lands. */
export async function waitForPollTick(): Promise<void> {
  const seen = pollReadCount();
  await waitUntil(() => pollReadCount() > seen, "waitForPollTick: the next poll's /api/v2/projects read");
  await settleReads();
}
