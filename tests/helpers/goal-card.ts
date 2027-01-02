// A goal's button and its card, as the page draws them wherever a goal is
// named (the Roadmap's table and *Work by goal* on the Indices tab), read and
// worked the way a reader does: a pointer, the keyboard, a finger. The look is
// storyboard F31's part *A goal says what it means*
// (test-reports/work/reports/g344-goal.png); the card's facts are `goalCard`'s
// (public/app-logic.mjs, tests/unit/a-goals-card-says-what-it-means-and-how-much-serves-it.test.ts).
//
// The page, as these suites pin it:
//
//   goal-button     a <button type="button">, one for each place a goal is
//                   named: in the Roadmap table's goal cell, and as the key of
//                   a *Work by goal* row (`indices-row-key`). `data-goal` the
//                   goal's id; its text the goal's name, inside a <bdi>;
//                   `aria-label` the whole name; `aria-expanded` "true" while
//                   its card is open, else "false"; `aria-controls` the open
//                   card's `id`; `title`, under the mouse or the focus, the
//                   card's title (the promise in one line, "withdrawn" in
//                   front where it was, "no summary for this goal", "its
//                   summary can't be read now"), never the name again.
//   goal-card       the open card, one in the document at most, with an `id`
//                   and `data-goal` its goal's id. Inside, in this order:
//     goal-card-name       the name, inside a <bdi>
//     goal-card-withdrawn  "withdrawn", only for a withdrawn goal
//     goal-card-promise    the promise (inside a <bdi>), or "no summary for
//                          this goal", or "its summary can't be read now"
//     goal-card-under      what belongs under it, inside a <bdi>; absent
//                          where there is none to say
//     goal-card-figures    "<release>: <n> CRs, <p> points, <m> merged"
//                          (", <k> without points" after), or "all releases"
//                          in place of the release
//                   It holds nothing that takes the focus. A screen reader
//                   hears it when it opens, by a live region or as a
//                   non-modal `role="dialog"` the button is described by.
//
// Opened by a click, Enter, Space and a tap; closed by Escape, a click or tap
// elsewhere, a second click, another goal's opening and leaving the tab. The
// focus stays on the button, or comes back to it.
//
// The reads: `GET /api/v2/projects/<key>/goals`, once when a page that names
// a goal is shown and again on each feed frame that says the queue changed
// ("events"); never `…/goals/<id>`.
import { expect } from "bun:test";
import { uiFetchLog } from "./ui-mount";

export const NO_SUMMARY = "no summary for this goal";
export const UNREADABLE = "its summary can't be read now";

/** A goal as `GET …/goals` answers it (tests/helpers/project-goals.ts). */
export interface GoalWire {
  id: string;
  promise?: string;
  under?: string;
  withdrawn?: true;
  author?: string;
  at?: number;
}

export interface GoalsBody {
  ok: true;
  goals: GoalWire[];
  undescribed: string[];
}

export const squash = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const all = (selector: string, root: ParentNode = document): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));

/**
 * An element in a few words: a goal button by its goal, else its testid or
 * tag. A check compares these, never the elements: a failing `expect` on an
 * element of happy-dom's page prints the whole page.
 */
export function nameOf(el: Element): string {
  if (el.getAttribute("data-testid") === "goal-button") return `goal-button ${el.getAttribute("data-goal")}`;
  return el.getAttribute("data-testid") ?? el.tagName.toLowerCase();
}

/** The tag of the first element inside `root` that matches `selector`, or null for none. */
export const firstTagIn = (root: ParentNode, selector: string): string | null => root.querySelector(selector)?.tagName.toLowerCase() ?? null;

// ── the buttons ─────────────────────────────────────────────────────────────

/** Every goal button inside `root`. */
export const goalButtons = (root: ParentNode = document): HTMLElement[] => all('[data-testid="goal-button"]', root);

/** The one goal button inside `root`. */
export function goalButtonIn(root: ParentNode, goal?: string): HTMLElement {
  const found = goalButtons(root).filter((b) => goal === undefined || b.getAttribute("data-goal") === goal);
  expect(found.length, `one goal button${goal === undefined ? "" : ` for ${goal}`} where it is named`).toBe(1);
  return found[0]!;
}

/** What a reader and a screen reader are told of a goal button. */
export function buttonSays(button: HTMLElement): {
  tag: string;
  type: string | null;
  goal: string | null;
  label: string | null;
  expanded: string | null;
  title: string | null;
} {
  return {
    tag: button.tagName,
    type: button.getAttribute("type"),
    goal: button.getAttribute("data-goal"),
    label: button.getAttribute("aria-label"),
    expanded: button.getAttribute("aria-expanded"),
    title: button.getAttribute("title"),
  };
}

/** True when some <bdi> inside `el` holds exactly `text`. */
export const bdiHolds = (el: Element, text: string): boolean =>
  Array.from(el.querySelectorAll("bdi")).some((b) => b.textContent === text);

/** The goal buttons inside `root` whose card is open (`aria-expanded` true). */
export const expandedButtons = (root: ParentNode = document): HTMLElement[] =>
  goalButtons(root).filter((b) => b.getAttribute("aria-expanded") === "true");

// ── the card ────────────────────────────────────────────────────────────────

export const openCards = (): HTMLElement[] => all('[data-testid="goal-card"]');

/** The goals of the cards open, in the page's order: what a check of the open cards compares. */
export const openCardGoals = (): (string | null)[] => openCards().map((c) => c.getAttribute("data-goal"));

/** The one open card. */
export function theCard(): HTMLElement {
  const cards = openCards();
  expect(cards.length, `exactly one goal card is open, not those of ${JSON.stringify(openCardGoals())}`).toBe(1);
  return cards[0]!;
}

export interface CardSays {
  goal: string | null;
  name: string;
  withdrawn: string | null;
  promise: string;
  under: string | null;
  figures: string;
}

function partOf(card: HTMLElement, part: string): HTMLElement | null {
  const found = all(`[data-testid="goal-card-${part}"]`, card);
  expect(found.length, `the card holds at most one ${part}`).toBeLessThanOrEqual(1);
  return found[0] ?? null;
}

/** What the card says, part by part; a part it does not hold reads null. */
export function cardSays(card: HTMLElement = theCard()): CardSays {
  const text = (part: string): string | null => {
    const el = partOf(card, part);
    return el === null ? null : (el.textContent ?? "").trim();
  };
  return {
    goal: card.getAttribute("data-goal"),
    name: text("name") ?? "",
    withdrawn: text("withdrawn"),
    promise: text("promise") ?? "",
    under: text("under"),
    figures: squash(partOf(card, "figures")),
  };
}

/** The card's parts in the order drawn. */
export function cardPartOrder(card: HTMLElement = theCard()): string[] {
  return all('[data-testid^="goal-card-"]', card).map((el) => (el.getAttribute("data-testid") ?? "").slice("goal-card-".length));
}

/** What inside the card can take the keyboard's focus, each by `nameOf`. */
export function focusablesIn(card: HTMLElement): string[] {
  return all('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]', card).map(nameOf);
}

/**
 * What a screen reader hears as the card opens, with the focus left on its
 * button: the words of every live region in the document, or, for a card that
 * is a non-modal `role="dialog"`, the words of what the button is described by.
 */
export function heardOnOpen(button: HTMLElement): string {
  const live = all('[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"]').map(squash);
  const describedBy = (button.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter((id) => id !== "")
    .map((id) => squash(document.getElementById(id)));
  return [...live, ...describedBy].join(" ");
}

// ── working it ──────────────────────────────────────────────────────────────

/**
 * A press on `el` as a browser makes it: pointerdown, mousedown (a mouse
 * only), the focus moving to what can take it, pointerup, mouseup, click. A
 * tap is a press with `pointerType` "touch".
 */
export function press(el: HTMLElement, pointerType: "mouse" | "touch" = "mouse"): void {
  const init = { bubbles: true, cancelable: true, composed: true, pointerId: pointerType === "touch" ? 7 : 1, pointerType, isPrimary: true, button: 0 };
  const downOk = el.dispatchEvent(new PointerEvent("pointerdown", init));
  if (pointerType === "mouse") el.dispatchEvent(new MouseEvent("mousedown", init));
  if (downOk && typeof el.focus === "function" && el.matches("button, a[href], input, select, textarea, [tabindex]")) el.focus();
  el.dispatchEvent(new PointerEvent("pointerup", init));
  if (pointerType === "mouse") el.dispatchEvent(new MouseEvent("mouseup", init));
  el.click();
}

/**
 * A key pressed on whatever holds the keyboard's focus, worked as a browser
 * works a focused button: Enter on its keydown, Space on its keyup, each
 * unless the page prevented it. happy-dom dispatches the key events but works
 * no button from the keyboard itself, so that half of the browser is done here.
 */
export function pressOnFocus(key: "Enter" | " " | "Escape"): void {
  const target = (document.activeElement ?? document.body) as HTMLElement;
  const down = target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const up = target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
  if (key === "Escape") return;
  const works = key === "Enter" ? down : down && up;
  if (works && target.tagName === "BUTTON") target.click();
}

/** What holds the keyboard's focus: a goal button by its goal, else its testid or tag. */
export function whoHasFocus(): string {
  const el = document.activeElement as HTMLElement | null;
  if (el === null || el === document.body) return "nothing (the page's body)";
  return nameOf(el);
}

// ── the reads ───────────────────────────────────────────────────────────────

const pathOf = (u: string): string => new URL(u, "http://localhost").pathname;

/** The reads of a project's goals the page has made. */
export const goalsReads = (): string[] => uiFetchLog.map(pathOf).filter((p) => /\/api\/v2\/projects\/[^/]+\/goals$/.test(p));

/** The reads of one goal the page has made: none is wanted. */
export const oneGoalReads = (): string[] => uiFetchLog.map(pathOf).filter((p) => /\/api\/v2\/projects\/[^/]+\/goals\//.test(p));
