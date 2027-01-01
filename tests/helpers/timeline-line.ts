// The Timeline tab's orange line and its row, as the page suites read and move
// them under happy-dom (tests/helpers/timeline-tab-board.ts mounts the page).
//
// The contract the page suites set (testids within timeline-pane):
//
//   timeline-line           the orange line, inside timeline-view, at one
//                           moment: `data-at` (epoch ms), `data-put` "true"
//                           once it is put (by its handle, the keys, the row,
//                           the calendar), "false" while it follows the
//                           pointer. Never put, with the pointer off the
//                           chart, it stands at now.
//     timeline-line-handle  its handle, within the line: role="slider",
//                           tabindex="0", `aria-valuetext` the moment in words
//                           (the project's clock, HH:MM), `aria-valuenow` the
//                           moment's epoch ms. Its title says how the line is
//                           let go while it is put (Escape, or a click on the
//                           handle), and that a drag puts it while it is not.
//                           Dragged (pointerdown on it, pointermove, pointerup)
//                           the line lands on whole ticks of the project's
//                           clock; a press with no move lets a put line go.
//                           With the focus, ArrowLeft / ArrowRight move it by
//                           one tick, Home / End to the view's edges, Escape
//                           lets it go.
//     timeline-line-label   its label, inside timeline-view:
//       timeline-line-time      the time (HH:MM), with the day (MM-DD) once
//                               the view is over a day long;
//       timeline-line-cost      one for each kind of cost spent by then,
//                               `data-cost-source`, `data-approx` "true" when
//                               any of it is a straight share; says its amount
//                               ($2.00, or ~$1.04 when approximate) first;
//       timeline-line-unpriced  `data-count`: how many sessions begun by then
//                               are of unknown cost; says "N cost(s) unknown";
//       a CR and closer:
//       timeline-line-lane      one for each lane the label names, in the
//                               lanes' order, `data-lane`: at work, its role
//                               (or name), the cycle and what each session had
//                               spent by then ("cost unknown" for one of
//                               unknown cost); else its lane's word then
//                               ("not started", "idle", "done", "abandoned",
//                               "end unknown");
//       timeline-line-more      `data-count` the lanes not named; "and N more";
//       a wave or a release:
//       timeline-line-crs       `data-count` the CRs at work; "N CR(s) at work";
//       timeline-line-cr        one for each CR at work, `data-cr`; says the
//                               roles at work on it ("GREEN, RED on …").
//   timeline-line-row       under the chart, after timeline-view and before
//                           timeline-strip; says "orange line at". Each box
//                           labelled (`aria-label`):
//     timeline-line-day     <input type="date">, `min` the day of the first
//                           record, `max` today, `value` the line's day;
//     timeline-line-hour    a box holding the line's hour (0–23);
//     timeline-line-minute  a box holding the line's minute (0–59);
//     timeline-line-<unit>-back, timeline-line-<unit>-on
//                           a back and an on arrow beside each (`day`, `hour`,
//                           `minute`): buttons, `aria-label`ed, disabled where
//                           they would pass the first record or now.
//
// The chart is measured here: timeline-view stands VIEW_LEFT px from the
// window's left, VIEW_WIDTH px wide (happy-dom lays nothing out), so a pointer
// at clientX x is over the moment since + (x − VIEW_LEFT) / VIEW_WIDTH of the
// view's stretch.
import { actThenSettle, undoAtUnmount } from "./ui-mount";
import { all, numberAttr, timelinePane, view } from "./timeline-tab-board";
import { ZONE } from "./timeline-tab-records";

export const VIEW_LEFT = 200;
export const VIEW_TOP = 120;
export const VIEW_WIDTH = 1_000;
export const VIEW_HEIGHT = 480;

function box(left: number, top: number, width: number, height: number): DOMRect {
  const b = { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON: () => b };
  return b as unknown as DOMRect;
}

/**
 * Measure timeline-view as VIEW_LEFT / VIEW_WIDTH say, every other element as
 * happy-dom does. Call in mountTimeline's `beforeBoot`: the window is up, the
 * page not yet. The prototype is happy-dom's, shared by every window of the
 * run, so the measure is taken off again at unmount.
 */
export function measureTheView(): void {
  const proto = (globalThis as unknown as { HTMLElement: { prototype: { getBoundingClientRect: (this: Element) => DOMRect } } }).HTMLElement.prototype;
  const before = Object.getOwnPropertyDescriptor(proto, "getBoundingClientRect");
  const own = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    if (this.getAttribute("data-testid") === "timeline-view") return box(VIEW_LEFT, VIEW_TOP, VIEW_WIDTH, VIEW_HEIGHT);
    return own.call(this);
  };
  undoAtUnmount(() => {
    if (before === undefined) delete (proto as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    else Object.defineProperty(proto, "getBoundingClientRect", before);
  });
}

function one(testid: string, root: ParentNode = timelinePane()): HTMLElement {
  const found = all(testid, root);
  if (found.length !== 1) throw new Error(`expected one ${testid}, found ${found.length}`);
  return found[0]!;
}

export const theView = (): HTMLElement => one("timeline-view");
export const line = (): HTMLElement => one("timeline-line");
export const lineHandle = (): HTMLElement => one("timeline-line-handle");
export const lineLabel = (): HTMLElement => one("timeline-line-label");
export const lineRow = (): HTMLElement => one("timeline-line-row");

/** The line's moment. */
export function lineAt(): number {
  const at = numberAttr(line(), "data-at");
  if (at === null) throw new Error("the line carries no data-at");
  return at;
}

export const isPut = (): boolean => line().getAttribute("data-put") === "true";

export type Unit = "day" | "hour" | "minute";

export function rowBox(unit: Unit): HTMLInputElement {
  return one(`timeline-line-${unit}`, lineRow()) as HTMLInputElement;
}

export function rowArrow(unit: Unit, which: "back" | "on"): HTMLButtonElement {
  return one(`timeline-line-${unit}-${which}`, lineRow()) as HTMLButtonElement;
}

export interface RowReading {
  day: string;
  hour: number;
  minute: number;
}

/** What the row's three boxes hold. */
export function rowReads(): RowReading {
  return { day: rowBox("day").value, hour: Number(rowBox("hour").value), minute: Number(rowBox("minute").value) };
}

/** `ms` as the row should read it: the project's day, hour and minute. */
export function partsIn(ms: number, zone: string = ZONE): RowReading {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")), minute: Number(get("minute")) };
}

/** The window's x over moment `at` of the view on show. */
export function xOf(at: number): number {
  const v = view();
  return VIEW_LEFT + ((at - v.since) / (v.until - v.since)) * VIEW_WIDTH;
}

function pointer(type: string, clientX: number, pointerType = "mouse"): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY: VIEW_TOP + VIEW_HEIGHT / 2,
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
  });
}

/** The pointer moved over the chart, to the moment `at`, no button held. */
export async function hover(at: number): Promise<void> {
  await actThenSettle(() => {
    const ev = pointer("pointermove", xOf(at));
    Object.defineProperty(ev, "buttons", { value: 0 });
    theView().dispatchEvent(ev);
  });
}

/** The pointer left the chart. */
export async function leave(): Promise<void> {
  await actThenSettle(() => {
    theView().dispatchEvent(new PointerEvent("pointerleave", { bubbles: false, pointerId: 1, pointerType: "mouse" }));
    theView().dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerId: 1, pointerType: "mouse" }));
  });
}

/**
 * The handle taken where it stands, dragged through each of `to` (moments of
 * the view as it was when the drag began), and let go. `each` is called after
 * every move, before the next: what the page shows mid-drag.
 */
export async function dragHandle(to: readonly number[], pointerType = "mouse", each: (i: number) => void = () => {}): Promise<void> {
  const v = view();
  const x = (at: number) => VIEW_LEFT + ((at - v.since) / (v.until - v.since)) * VIEW_WIDTH;
  const handle = lineHandle();
  await actThenSettle(() => handle.dispatchEvent(pointer("pointerdown", x(lineAt()), pointerType)));
  for (let i = 0; i < to.length; i++) {
    await actThenSettle(() => lineHandle().dispatchEvent(pointer("pointermove", x(to[i]!), pointerType)));
    each(i);
  }
  const last = to.length > 0 ? x(to.at(-1)!) : x(lineAt());
  await actThenSettle(() => lineHandle().dispatchEvent(pointer("pointerup", last, pointerType)));
}

/** A press on the handle and its release with no move: a click. */
export async function clickHandle(): Promise<void> {
  const x = xOf(lineAt());
  await actThenSettle(() => lineHandle().dispatchEvent(pointer("pointerdown", x)));
  await actThenSettle(() => {
    lineHandle().dispatchEvent(pointer("pointerup", x));
    lineHandle().dispatchEvent(new MouseEvent("click", { clientX: x, bubbles: true, cancelable: true, button: 0 }));
  });
}

/** A key pressed with the focus on `el`. */
export async function keyOn(el: HTMLElement, key: string): Promise<void> {
  el.focus();
  await actThenSettle(() => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
}

/** Text typed into a box, keystroke by keystroke, nothing yet given. */
export async function typeInto(el: HTMLInputElement, text: string): Promise<void> {
  el.focus();
  await actThenSettle(() => {
    el.value = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    for (const ch of text) {
      el.value += ch;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

/** Enter in a box, as a browser gives it: the key, then the change. */
export async function enterIn(el: HTMLInputElement): Promise<void> {
  await actThenSettle(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** The focus leaves a box, as a browser gives it: the change, then the blur. */
export async function leaveBox(el: HTMLInputElement): Promise<void> {
  await actThenSettle(() => {
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.blur();
    el.dispatchEvent(new FocusEvent("blur"));
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

/** A day picked in the browser's own calendar: its value set, then input and change. */
export async function pickDay(day: string): Promise<void> {
  const el = rowBox("day");
  await actThenSettle(() => {
    el.value = day;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** The line put at `parts` through the row: the day picked, the hour and the minute typed, each given by Enter. */
export async function putByRow(parts: RowReading): Promise<void> {
  await pickDay(parts.day);
  await typeInto(rowBox("hour"), String(parts.hour));
  await enterIn(rowBox("hour"));
  await typeInto(rowBox("minute"), String(parts.minute));
  await enterIn(rowBox("minute"));
}

/** The spec's tick: the smallest of 1 s, 10 s, 1 min, 15 min, 1 h at least three quarters of a pixel wide. */
export function tickOf(viewMs: number, widthPx: number = VIEW_WIDTH): number {
  return [1_000, 10_000, 60_000, 900_000, 3_600_000].find((t) => (t * widthPx) / viewMs >= 0.75) ?? 3_600_000;
}

/** Kolkata's clock is 05:30 ahead of UTC all year. */
const KOLKATA_AHEAD_MS = (5 * 60 + 30) * 60_000;

/** The whole tick of the project's clock (Asia/Kolkata) nearest `at`. */
export function onTick(at: number, tick: number): number {
  return Math.round((at + KOLKATA_AHEAD_MS) / tick) * tick - KOLKATA_AHEAD_MS;
}

/** Whether an element can take the focus by the Tab key. */
export function inTabOrder(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled === true) return false;
  if (el.hasAttribute("tabindex")) return Number(el.getAttribute("tabindex")) >= 0;
  return ["BUTTON", "INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) || (el.tagName === "A" && el.hasAttribute("href"));
}

/** The pane's Tab stops, in document order. */
export function paneTabStops(): HTMLElement[] {
  return Array.from(timelinePane().querySelectorAll<HTMLElement>("*")).filter(inTabOrder);
}
