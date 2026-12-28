// What the Timeline suites of the live view and the keyboard read beyond
// tests/helpers/timeline-tab-board.ts's contract (whose header lists the
// rest). The part these suites add, by `data-testid` (places, figures and
// states are pinned, never whole sentences, colours or pixels):
//
//   timeline-now       a button, offered only while the view does not reach
//                      now; it brings now back into the view, which then
//                      follows it again.
//
// The keyboard: the view is one stop on the way through the page (one
// element inside `timeline-view` is in the tab order), and that stop is a
// mark. Within the view ArrowLeft / ArrowRight walk a lane's marks in time
// order, ArrowUp / ArrowDown move from lane to lane, PageUp / PageDown scroll
// the view back / on, and "+" / "-" zoom in / out.
import { actThenSettle, settleReads } from "./ui-mount";
import { all, defaultQueue, laneHolding, timelinePane, type TimelineBoard } from "./timeline-tab-board";
import { HOUR, MINUTE, NOW, billed, defaultExtents, defaultRecords, type SessionRec } from "./timeline-tab-records";

/** The marks a keyboard walks and a screen reader reads, inside a lane. */
export const LANE_MARKS = [
  "timeline-session",
  "timeline-run",
  "timeline-state",
  "timeline-event",
  "timeline-message",
] as const;

const MARK_SELECTOR = LANE_MARKS.map((t) => `[data-testid="${t}"]`).join(",");

/** The instant a mark stands at: its `data-at`, or a span's `data-start`. */
export function timeOf(el: Element): number {
  return Number(el.getAttribute("data-at") ?? el.getAttribute("data-start"));
}

/** A mark's identity, which survives a redraw: its kind and its record's key. */
export function keyOf(el: Element | null): string {
  if (el === null) return "none";
  const testid = el.getAttribute("data-testid") ?? "";
  const id =
    el.getAttribute("data-session-id") ??
    el.getAttribute("data-run-id") ??
    el.getAttribute("data-event-id") ??
    el.getAttribute("data-message-id") ??
    "";
  const extra = testid === "timeline-state" ? `@${el.getAttribute("data-at")}:${el.getAttribute("data-state") ?? ""}` : "";
  return `${testid}:${id}${extra}@${laneHolding(el) ?? "across"}`;
}

/** The marks of `lane` drawn now, as the keyboard walks them. */
export function laneMarks(lane: string): HTMLElement[] {
  const el = all("timeline-lane").find((l) => l.getAttribute("data-lane") === lane);
  return el === undefined ? [] : Array.from(el.querySelectorAll<HTMLElement>(MARK_SELECTOR));
}

export function isMark(el: Element | null): el is HTMLElement {
  return el !== null && el.matches(MARK_SELECTOR) && laneHolding(el) !== null;
}

function inTabOrder(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled === true) return false;
  if (el.hasAttribute("tabindex")) return Number(el.getAttribute("tabindex")) >= 0;
  return ["BUTTON", "INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) || (el.tagName === "A" && el.hasAttribute("href"));
}

/** The elements of the view a Tab key stops on. */
export function tabStops(): HTMLElement[] {
  const views = all("timeline-view", timelinePane());
  if (views.length !== 1) return [];
  const view = views[0]!;
  return [view, ...Array.from(view.querySelectorAll<HTMLElement>("*"))].filter(inTabOrder);
}

/** A key pressed on whatever has the focus, and the reads it causes. */
export async function press(key: string): Promise<void> {
  await actThenSettle(() => {
    const target = (document.activeElement as HTMLElement | null) ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

/** Press `key` until the focus stops moving (at most `most` times); the keys of the marks reached, in order. */
export async function walk(key: string, most = 120): Promise<string[]> {
  const seen: string[] = [];
  for (let i = 0; i < most; i++) {
    const before = keyOf(document.activeElement);
    await press(key);
    const after = keyOf(document.activeElement);
    if (after === before) break;
    seen.push(after);
  }
  return seen;
}

/** Settle twice: a trailing read some frames later is counted too. */
export async function settleTwice(): Promise<void> {
  await settleReads();
  await settleReads();
}

/** RED's running session: started ten minutes before now, $0.30 billed so far, against a $2.00 cap. */
export function runningRed(): SessionRec {
  return {
    id: "s-red-3",
    agentId: "red-3",
    role: "RED",
    lane: "role:RED",
    startedAt: NOW - 10 * MINUTE,
    status: "running",
    cr: "CR-C",
    cycleId: 1313,
    dispatchedBy: "orch-1",
    cap: { costUsd: 2 },
    cost: billed(0.3),
    spend: [{ at: NOW - 5 * MINUTE, cost: billed(0.3) }],
  };
}

/**
 * The board while CR-C is in progress now: RED's third session is running, so
 * the CR's records, its wave's and its release's reach now, and a view fitted
 * to it reaches now. Its records are the board's: a test adds to them, then
 * sends the frame that says so.
 */
export function liveBoard(): TimelineBoard {
  const records = defaultRecords();
  records.sessions.push(runningRed());
  records.cycles.push({ cycleId: 1313, planId: 130, cr: "CR-C", kind: "red-green", label: "C again", startedAt: NOW - 12 * MINUTE });
  const extents = defaultExtents();
  extents["cr:CR-C"] = { first: extents["cr:CR-C"]!.first, last: NOW };
  extents["release:1.1.0/wave:13"] = { first: extents["release:1.1.0/wave:13"]!.first, last: NOW };
  extents["release:1.1.0"] = { first: extents["release:1.1.0"]!.first, last: NOW };
  return { records, extents, queue: defaultQueue() };
}

export const reachesNow = (v: { since: number; until: number }, now: number): boolean => v.since <= now && now <= v.until;

export { HOUR, MINUTE };
