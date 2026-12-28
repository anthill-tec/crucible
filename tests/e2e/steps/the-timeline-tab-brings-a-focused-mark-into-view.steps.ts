// Steps for the-timeline-tab-brings-a-focused-mark-into-view.feature.
//
// Reuses seeding.steps.ts, pane-scroll.steps.ts and
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// records' answers, the Timeline's address, the fit to the CR in progress and
// the zoom). The keys are pressed on the page's own keyboard; after each, the
// mark that has the focus is read off the page with the view's box.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { viewOf } from "./timeline-tab-page.ts";

const LANE = "role:RED";
/** The marks a keyboard walks; a message has no mark (storyboard F45). */
const MARKS = ["timeline-session", "timeline-run", "timeline-state", "timeline-event"];

interface Focused {
  key: string;
  lane: string | null;
  at: number;
  span: boolean;
  left: number;
  right: number;
  viewLeft: number;
  viewRight: number;
  viewSince: number;
}

function readFocused(marks: string[]): Focused | null {
  const el = document.activeElement as HTMLElement | null;
  if (el === null || !marks.includes(el.getAttribute("data-testid") ?? "")) return null;
  const view = document.querySelector('[data-testid="timeline-view"]')!;
  const b = el.getBoundingClientRect();
  const v = view.getBoundingClientRect();
  const testid = el.getAttribute("data-testid") ?? "";
  const id = ["data-session-id", "data-run-id", "data-event-id"].map((a) => el.getAttribute(a)).find((x) => x !== null) ?? "";
  return {
    key: `${testid}:${id}@${el.getAttribute("data-at") ?? el.getAttribute("data-start") ?? ""}`,
    lane: el.closest('[data-testid="timeline-lane"]')?.getAttribute("data-lane") ?? null,
    at: Number(el.getAttribute("data-at") ?? el.getAttribute("data-start")),
    span: testid === "timeline-session",
    left: b.left,
    right: b.right,
    viewLeft: v.left,
    viewRight: v.right,
    viewSince: Number(view.getAttribute("data-since")),
  };
}

async function focused(page: Page): Promise<Focused | null> {
  return page.evaluate(readFocused, MARKS);
}

async function pressUntilStill(page: Page, key: string, seen: Focused[]): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const before = (await focused(page))?.key;
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const now = await focused(page);
    if (now === null || now.key === before) return;
    seen.push(now);
  }
}

Step("I walk RED's lane by keyboard from its last mark to its first", async ({ page, world }) => {
  world.viewBeforeWalk = await viewOf(page);
  const stops = await page.evaluate(() => {
    const view = document.querySelector('[data-testid="timeline-view"]');
    if (view === null) return 0;
    const inOrder = [view, ...Array.from(view.querySelectorAll<HTMLElement>("*"))].filter(
      (el) => (el as HTMLElement).tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
    ) as HTMLElement[];
    inOrder[0]?.focus();
    return inOrder.length;
  });
  expect(stops, "the view is one stop on the way through the page").toBe(1);
  expect(await focused(page), "the view's stop is one of its marks").not.toBeNull();
  for (let i = 0; i < 12 && (await focused(page))?.lane !== LANE; i++) await page.keyboard.press("ArrowDown");
  expect((await focused(page))?.lane, "ArrowDown reaches RED's lane").toBe(LANE);

  const seen: Focused[] = [];
  await pressUntilStill(page, "ArrowRight", seen);
  await pressUntilStill(page, "ArrowLeft", seen);
  world.focusedMarks = seen;
});

Step(
  "every mark the keyboard reached stood in the view on screen, one of them from before the view's start",
  async ({ world }) => {
    const seen = world.focusedMarks as Focused[];
    const before = world.viewBeforeWalk as { since: number };
    expect(seen.length, "the keyboard reached RED's marks").toBeGreaterThan(1);
    for (const f of seen) {
      expect(f.lane, `${f.key} is on RED's lane`).toBe(LANE);
      if (f.span) {
        expect(f.right > f.viewLeft && f.left < f.viewRight, `${f.key} is brought into the view`).toBe(true);
      } else {
        const middle = (f.left + f.right) / 2;
        expect(middle >= f.viewLeft && middle <= f.viewRight, `${f.key} is brought into the view`).toBe(true);
      }
    }
    expect(
      seen.some((f) => f.at < before.since),
      "a mark that stood before the view's start was reached, so the view was moved to show it",
    ).toBe(true);
  },
);
