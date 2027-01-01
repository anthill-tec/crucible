// Steps for the-timeline-tab-draws-a-cr-as-its-drawing-does.feature.
//
// Reuses seeding.steps.ts, pane-scroll.steps.ts and
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// records' answers, the Timeline's address, the fit to the CR in progress and
// the zoom). The Timeline's parts are read by the `data-testid`s of the
// contract in tests/helpers/timeline-tab-board.ts's header. `timeline-view`'s
// box spans exactly the stretch its `data-since`/`data-until` name, so a mark
// of instant t stands at box.x + (t − since) / (until − since) × box.width.
//
// A word is the text of one of the parts that say something in the chart: a
// lane's words (idle, not started, done, abandoned), a session of unknown
// cost, a cycle's and a merge's names, a lane's label, an axis tick, the
// summary line and the key. Its box is the union of its text's boxes, read
// with a Range, so an SVG text and an HTML one are measured alike. A word is
// cut when a box that clips its overflow (any ancestor up to the pane, or the
// part itself) does not hold it whole, or when it ends in an ellipsis.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { viewOf } from "./timeline-tab-page.ts";
import { defaultRecords } from "../../helpers/timeline-tab-records.ts";

interface Box {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

async function boxesOf(page: Page, testid: string, attr: string): Promise<Box[]> {
  return page.$$eval(
    `[data-testid="${testid}"]`,
    (els, a) =>
      els.map((el) => {
        const b = el.getBoundingClientRect();
        return { id: el.getAttribute(a as string) ?? "", left: b.left, right: b.right, top: b.top, bottom: b.bottom };
      }),
    attr,
  );
}

function boxOf(boxes: readonly Box[], id: string, what: string): Box {
  const found = boxes.filter((b) => b.id === id);
  expect(found, `${what} ${id} is drawn once`).toHaveLength(1);
  return found[0]!;
}

const WORDS = [
  "timeline-idle",
  "timeline-not-started",
  "timeline-done",
  "timeline-abandoned",
  "timeline-spend-unknown",
  "timeline-cycle",
  "timeline-merge",
  "timeline-lane-label",
  "timeline-axis-tick",
  "timeline-summary",
  "timeline-key-item",
];
/** The words that stand among the marks: in a lane, or across the lanes. */
const AMONG_MARKS = ["timeline-idle", "timeline-not-started", "timeline-done", "timeline-abandoned", "timeline-spend-unknown", "timeline-cycle", "timeline-merge"];
const MARKS = ["timeline-run", "timeline-state", "timeline-spend"];

interface Word {
  testid: string;
  text: string;
  box: { left: number; right: number; top: number; bottom: number };
  cutBy: string | null;
}

/** Every word of the chart, its box and what cuts it (null when whole). Self-contained: it runs in the page. */
function readWords(testids: string[]): Word[] {
  const pane = document.querySelector('[data-testid="timeline-pane"]');
  const out: Word[] = [];
  for (const testid of testids) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`))) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let left = Infinity;
      let right = -Infinity;
      let top = Infinity;
      let bottom = -Infinity;
      let text = "";
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? "").trim() === "") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width === 0 && r.height === 0) continue;
          left = Math.min(left, r.left);
          right = Math.max(right, r.right);
          top = Math.min(top, r.top);
          bottom = Math.max(bottom, r.bottom);
        }
        text += `${node.textContent ?? ""} `;
      }
      if (text.trim() === "" || left === Infinity) continue;
      let cutBy: string | null = null;
      const style = getComputedStyle(el);
      if (style.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) cutBy = `${testid} ends in an ellipsis`;
      for (let a: Element | null = el; a !== null && cutBy === null; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.overflowX !== "visible" || s.overflowY !== "visible") {
          const b = a.getBoundingClientRect();
          if (left < b.left - 1 || right > b.right + 1 || top < b.top - 1 || bottom > b.bottom + 1) {
            cutBy = `${a.tagName.toLowerCase()}${a.getAttribute("data-testid") !== null ? `[${a.getAttribute("data-testid")}]` : ""}`;
          }
        }
        if (a === pane) break;
      }
      out.push({ testid, text: text.trim(), box: { left, right, top, bottom }, cutBy });
    }
  }
  return out;
}

/** The lanes' room (the box round the lanes that scrolls them and holds no axis tick) scrolled to its top or its foot. */
function scrollRoom(page: Page, to: "top" | "foot"): Promise<void> {
  return page.evaluate((where) => {
    const lane = document.querySelector('[data-testid="timeline-lane"]');
    for (let a = lane?.parentElement ?? null; a !== null; a = a.parentElement) {
      const s = getComputedStyle(a);
      if ((s.overflowY === "auto" || s.overflowY === "scroll") && a.querySelector('[data-testid="timeline-axis-tick"]') === null) {
        a.scrollTop = where === "foot" ? a.scrollHeight : 0;
        break;
      }
    }
    return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, to);
}

Step("the time axis stands beneath every lane", async ({ page }) => {
  await expect(page.getByTestId("timeline-axis-tick").first()).toBeVisible();
  // The lanes scroll in a room of their own above the axis: scrolled to its
  // foot, the lowest lane stands whole above the axis, reached and not under
  // it. The room goes back to its top after.
  await scrollRoom(page, "foot");
  const lanes = await boxesOf(page, "timeline-lane", "data-lane");
  const ticks = await boxesOf(page, "timeline-axis-tick", "data-at");
  expect(lanes.length, "the CR draws its lanes").toBeGreaterThan(1);
  expect(ticks.length, "the axis has ticks").toBeGreaterThan(1);
  const lowestLane = Math.max(...lanes.map((l) => l.bottom));
  for (const t of ticks) expect(t.top, `the tick at ${t.id} stands beneath the lanes`).toBeGreaterThanOrEqual(lowestLane - 1);
  await scrollRoom(page, "top");
});

Step("each run is a tick under its session's spend, at its own time", async ({ page }) => {
  await expect(page.locator('[data-testid="timeline-run"][data-run-id="r-red-1"]')).toBeVisible();
  const v = await viewOf(page);
  const xOf = (t: number) => v.x + ((t - v.since) / (v.until - v.since)) * v.width;
  const records = defaultRecords();
  const runs = await boxesOf(page, "timeline-run", "data-run-id");
  const spends = [...(await boxesOf(page, "timeline-spend", "data-session-id")), ...(await boxesOf(page, "timeline-spend-unknown", "data-session-id"))];
  const placed = records.runs.filter((r) => r.session !== undefined && r.at >= v.since && r.at < v.until);
  expect(placed.map((r) => r.id).sort(), "the CR's runs that a session filed").toEqual(["r-green-1", "r-green-2", "r-red-1", "r-red-2"]);
  for (const r of placed) {
    const tick = boxOf(runs, r.id, "run");
    const spend = boxOf(spends, r.session!, "session");
    expect(tick.top, `${r.id} stands under ${r.session}'s spend`).toBeGreaterThanOrEqual(spend.bottom - 1);
    expect(tick.top - spend.bottom, `${r.id} stands just under it, on its lane's line`).toBeLessThanOrEqual(24);
    expect(Math.abs((tick.left + tick.right) / 2 - xOf(r.at)), `${r.id} stands at its finish`).toBeLessThanOrEqual(3);
    expect(tick.right - tick.left, `${r.id} is a tick, not a bar`).toBeLessThanOrEqual(8);
  }
});

Step("no word on the timeline is cut, and none lies over a run, a state change or a spend", async ({ page }) => {
  await expect(page.getByTestId("timeline-summary")).toBeVisible();
  // The lanes scroll in a room of their own: the words are read with the room
  // at its top and at its foot. Each word is whole in one of the two, and in
  // each reading the words then in sight lie over none of the marks.
  const readings: Word[][] = [];
  for (const to of ["top", "foot"] as const) {
    await scrollRoom(page, to);
    const words = await page.evaluate(readWords, WORDS);
    const marks: Array<Box & { testid: string }> = [];
    for (const testid of MARKS) {
      for (const b of await boxesOf(page, testid, testid === "timeline-run" ? "data-run-id" : "data-session-id")) marks.push({ ...b, testid });
    }
    for (const w of words.filter((x) => x.cutBy === null && AMONG_MARKS.includes(x.testid))) {
      for (const m of marks) {
        const over = w.box.left < m.right - 0.5 && m.left < w.box.right - 0.5 && w.box.top < m.bottom - 0.5 && m.top < w.box.bottom - 0.5;
        expect(over, `"${w.text}" (${w.testid}) lies over ${m.testid} ${m.id}`).toBe(false);
      }
    }
    readings.push(words);
  }
  await scrollRoom(page, "top");
  const [atTop, atFoot] = readings as [Word[], Word[]];
  for (const testid of ["timeline-idle", "timeline-not-started", "timeline-done", "timeline-abandoned", "timeline-cycle", "timeline-lane-label", "timeline-axis-tick"]) {
    expect(atTop.filter((w) => w.testid === testid).length, `the CR draws words of ${testid}`).toBeGreaterThan(0);
  }
  expect(atFoot.length, "the same words are drawn with the room at its foot").toBe(atTop.length);
  atTop.forEach((w, i) => expect(w.cutBy === null || atFoot[i]?.cutBy === null, `"${w.text}" (${w.testid}) is whole`).toBe(true));
});

Step("fit stands beside − and +, lit while the view is fitted", async ({ page }) => {
  const fit = page.getByTestId("timeline-fit");
  await expect(fit).toBeVisible();
  await expect(fit).toHaveAttribute("aria-pressed", "true");
  const [f] = await boxesOf(page, "timeline-fit", "data-testid");
  const [out] = await boxesOf(page, "timeline-zoom-out", "data-testid");
  const [into] = await boxesOf(page, "timeline-zoom-in", "data-testid");
  const middle = (b: Box) => (b.top + b.bottom) / 2;
  expect(Math.abs(middle(f!) - middle(out!)), "fit and − stand on one row").toBeLessThanOrEqual(6);
  expect(Math.abs(middle(f!) - middle(into!)), "fit and + stand on one row").toBeLessThanOrEqual(6);
  expect(out!.right, "− stands before +").toBeLessThanOrEqual(into!.left + 1);
  const gap = (a: Box, b: Box) => Math.max(a.left - b.right, b.left - a.right);
  expect(Math.min(gap(f!, out!), gap(f!, into!)), "fit stands beside them").toBeLessThanOrEqual(24);
});

Step("fit is no longer lit", async ({ page }) => {
  await expect(page.getByTestId("timeline-fit")).toHaveAttribute("aria-pressed", "false");
});
