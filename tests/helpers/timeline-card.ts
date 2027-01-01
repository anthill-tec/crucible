// The card a Timeline mark gives under the cursor and under the keyboard's
// focus, as the page suites read it under happy-dom (the page is mounted by
// tests/helpers/timeline-tab-board.ts; happy-dom lays nothing out, so where
// the card stands on screen is the browser feature's).
//
// The contract the page suites set (places, facts and states, never whole
// sentences):
//
//   timeline-card           the card, one at a time in the whole document,
//                           present (and not `hidden`) only while it stands.
//                           It stands at a mark 120 ms after the pointer came
//                           onto it, and at once when the mark takes the
//                           keyboard's focus; it stays while the pointer is on
//                           the mark or on the card, or the focus on the mark,
//                           and goes when both have left, and on Escape (which
//                           first closes the card; a second Escape frees a put
//                           orange line). While it stands, the orange line's
//                           label is not shown. Every word from outside is
//                           text in it. Its first line is
//     timeline-card-head    the card's first line (the look of the orange
//                           line's label's first line: the browser feature's).
//     timeline-card-subject a message's subject, whole, as text.
//     timeline-card-item    one for each thing a joined card lists (a joined
//                           arrow's links, a joined flag's events), in time
//                           order, `data-at` its time.
//     timeline-card-project a link (`a[href]`) to the Timeline of a project
//                           of this board the message went to or came from:
//                           /p/<key>/timeline?since=<ms>&until=<ms>, the
//                           stretch on show. None for a project known only
//                           through Sandesh.
//   A mark no longer carries a `title`: the card replaces it, so two never
//   show. Its `aria-label` stays, with its words.
//
// The pointer is moved as a browser moves it: onto an element, the over and
// enter events (pointer and mouse) and a move; off it, the out and leave
// events.
import { actThenSettle, settleReads } from "./ui-mount";
import { RELEASE, all, squash, view, type QueueRow, type TimelineBoard } from "./timeline-tab-board";
import { FAR_QUEUE, farExtents, farRecords } from "./timeline-far-release";
import { VIEW_HEIGHT, VIEW_LEFT, VIEW_TOP, VIEW_WIDTH } from "./timeline-line";

/** The release of tests/helpers/timeline-far-release.ts on a board: every CR of it merged, far out when seen whole. */
export function farBoard(): TimelineBoard {
  const queue: QueueRow[] = FAR_QUEUE.map(([cr, wave], i) => ({
    cr,
    title: `the ${cr} work`,
    wave,
    dependsOn: [],
    status: "COMPLETED",
    seq: 10 * (i + 1),
    release: RELEASE,
    points: 3,
  }));
  return { records: farRecords(), extents: farExtents(), queue };
}

/** The wait after which a card must stand under the pointer: its 120 ms and room for a frame. */
export const CARD_SHOWS_MS = 250;
/** Less than the card's delay: no card may stand yet. */
export const CARD_NOT_YET_MS = 40;

/** The cards standing now, in the whole document. */
export function cards(): HTMLElement[] {
  return all("timeline-card").filter((c) => !c.hidden && c.getAttribute("aria-hidden") !== "true");
}

/** The one card standing; fails by name when there is none or more than one. */
export function card(): HTMLElement {
  const shown = cards();
  if (shown.length !== 1) throw new Error(`expected one timeline-card standing, found ${shown.length}`);
  return shown[0]!;
}

/** What the card standing says, its words squashed. */
export function cardSays(): string {
  return squash(card());
}

/**
 * Where the pointer stands over `el`: its box's middle where it has one; under
 * happy-dom, which lays nothing out, over its moment on the measured view
 * (tests/helpers/timeline-line.ts's `measureTheView`), so the orange line
 * following the pointer stands on the chart.
 */
function centre(el: Element): { clientX: number; clientY: number } {
  const r = el.getBoundingClientRect();
  if (r.width > 0 || r.height > 0) return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const at = Number(el.getAttribute("data-at") ?? el.getAttribute("data-start") ?? NaN);
  const v = all("timeline-view").length === 1 ? view() : null;
  if (v === null || !Number.isFinite(at)) return { clientX: 0, clientY: 0 };
  const x = VIEW_LEFT + ((at - v.since) / (v.until - v.since)) * VIEW_WIDTH;
  return { clientX: Math.min(Math.max(x, VIEW_LEFT + 1), VIEW_LEFT + VIEW_WIDTH - 1), clientY: VIEW_TOP + VIEW_HEIGHT / 2 };
}

function fire(el: Element, types: string[], bubbles: boolean): void {
  const at = centre(el);
  for (const type of types) {
    const init = { ...at, bubbles, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 0 };
    el.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init));
  }
}

/** The pointer comes onto `el`, nothing pressed; no wait for the card's delay. */
export function pointOnto(el: Element): void {
  fire(el, ["pointerover", "mouseover"], true);
  fire(el, ["pointerenter", "mouseenter"], false);
  fire(el, ["pointermove", "mousemove"], true);
}

/** The pointer goes off `el`. */
export function pointOff(el: Element): void {
  fire(el, ["pointerout", "mouseout"], true);
  fire(el, ["pointerleave", "mouseleave"], false);
}

/** Real time passes (the card's delay is a real timer), then what it set off settles. */
export async function after(ms: number): Promise<void> {
  await Bun.sleep(ms);
  await settleReads();
}

/** The pointer onto `el` and held there past the card's delay. */
export async function hoverOn(el: Element): Promise<void> {
  pointOnto(el);
  await after(CARD_SHOWS_MS);
}

/** The keyboard's focus onto `el`, as a walk gives it. */
export async function focusOn(el: HTMLElement): Promise<void> {
  await actThenSettle(() => el.focus());
}

/** A key pressed on whatever has the focus. */
export async function pressKey(key: string): Promise<void> {
  await actThenSettle(() => {
    const target = (document.activeElement as HTMLElement | null) ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

/** A click on `el`, as a browser gives it. */
export async function clickOn(el: HTMLElement): Promise<void> {
  await actThenSettle(() => {
    const at = centre(el);
    el.dispatchEvent(new PointerEvent("pointerdown", { ...at, bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 }));
    el.dispatchEvent(new PointerEvent("pointerup", { ...at, bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, buttons: 0 }));
    el.click();
  });
}

/** The orange line's label, when one is shown. */
export function shownLineLabels(): HTMLElement[] {
  return all("timeline-line-label").filter((l) => !l.hidden && l.getAttribute("aria-hidden") !== "true" && l.style.display !== "none" && l.style.visibility !== "hidden");
}

/** Every mark the card stands for, on show: the lanes' marks, the arrows, the cycles, the merges, the far shapes. */
export const CARD_MARKS = ["timeline-session", "timeline-run", "timeline-state", "timeline-event", "timeline-gate", "timeline-link", "timeline-cycle", "timeline-merge", "timeline-cr-work"] as const;

export function cardMarks(): HTMLElement[] {
  return CARD_MARKS.flatMap((t) => all(t));
}
