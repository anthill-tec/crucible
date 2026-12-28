// Steps for the-timeline-tab-makes-room-for-its-words.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …") and
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// default records' answers, the Timeline's address and the fit to the CR in
// progress).
//
// A word is the text of a part that says something in the chart, its box the
// union of its text's boxes, read with a Range: a part whose word is left out
// draws no text and has none. A box on a lane is the part's own box. What the
// cursor on a box says is the browser's own tooltip: the `title` of the box,
// or of the nearest part around it that has one.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { overlap, textBoxes, viewOf, xOf, type Box } from "./timeline-tab-page.ts";
import { DAY, NOW, defaultRecords } from "../../helpers/timeline-tab-records.ts";

/** The boxes on a lane, and the word each says. */
const LANE_BOXES: Record<string, string> = {
  "timeline-idle": "idle",
  "timeline-not-started": "not started",
  "timeline-done": "done",
  "timeline-abandoned": "abandoned",
  "timeline-end-unknown": "end unknown",
  "timeline-spend-unknown": "cost unknown",
};

/** Every part that says something in the chart. */
const WORDS = [
  ...Object.keys(LANE_BOXES),
  "timeline-cycle",
  "timeline-merge",
  "timeline-cr-name",
  "timeline-lane-label",
  "timeline-axis-tick",
  "timeline-summary",
  "timeline-key-item",
  "timeline-event",
  "timeline-gate",
];

interface LaneBox {
  testid: string;
  box: Box;
  text: Box | null;
  cursorSays: string;
}

/** Each box on a lane: its own box, its text's, and what the cursor on it says. Self-contained: it runs in the page. */
function readLaneBoxes(testids: string[]): LaneBox[] {
  const out: LaneBox[] = [];
  for (const testid of testids) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`))) {
      const b = el.getBoundingClientRect();
      let text: Box | null = null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? "").trim() === "") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width === 0 && r.height === 0) continue;
          text =
            text === null
              ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
              : { left: Math.min(text.left, r.left), right: Math.max(text.right, r.right), top: Math.min(text.top, r.top), bottom: Math.max(text.bottom, r.bottom) };
        }
      }
      const titled = el.closest("[title]");
      out.push({
        testid,
        box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
        text,
        cursorSays: titled?.getAttribute("title") ?? "",
      });
    }
  }
  return out;
}

Step(
  "each box on a lane holds its word whole or draws none, and a box whose word is left out says it under the cursor",
  async ({ page }) => {
    await expect(page.getByTestId("timeline-done").first()).toBeVisible();
    const boxes = await page.evaluate(readLaneBoxes, Object.keys(LANE_BOXES));
    expect(boxes.filter((b) => b.testid === "timeline-spend-unknown").length, "the CR has a session of unknown cost").toBeGreaterThan(0);
    for (const b of boxes) {
      const word = LANE_BOXES[b.testid]!;
      if (b.text !== null) {
        expect(b.text.left, `"${word}" stays inside its box`).toBeGreaterThanOrEqual(b.box.left - 1);
        expect(b.text.right, `"${word}" stays inside its box`).toBeLessThanOrEqual(b.box.right + 1);
      } else {
        expect(b.cursorSays, `a box whose "${word}" is left out says it under the cursor`).toContain(word);
      }
    }
  },
);

async function wordsOf(page: Page): Promise<Array<{ what: string; box: Box }>> {
  const out: Array<{ what: string; box: Box }> = [];
  for (const testid of WORDS) {
    const found = await page.evaluate(textBoxes, { testid, attr: "data-testid" });
    found.forEach((w, i) => {
      if (w.box !== null) out.push({ what: `${testid} #${String(i)}`, box: w.box });
    });
  }
  return out;
}

Step("no word on the timeline lies over another", async ({ page }) => {
  await expect(page.getByTestId("timeline-summary")).toBeVisible();
  const words = await wordsOf(page);
  expect(words.length, "the CR's chart says its words").toBeGreaterThan(10);
  for (let i = 0; i < words.length; i++)
    for (let j = i + 1; j < words.length; j++)
      expect(overlap(words[i]!.box, words[j]!.box), `${words[i]!.what} lies over ${words[j]!.what}`).toBe(false);
});

Step("cycle {int}, begun close after cycle {int}, is named a line lower, both names whole", async ({ page }, later: number, earlier: number) => {
  await expect(page.locator(`[data-testid="timeline-cycle"][data-cycle-id="${String(later)}"]`)).toHaveCount(1);
  const v = await viewOf(page);
  const names = await page.evaluate(textBoxes, { testid: "timeline-cycle", attr: "data-cycle-id" });
  const first = names.find((n) => n.id === String(earlier))?.box ?? null;
  const second = names.find((n) => n.id === String(later))?.box ?? null;
  expect(first, `cycle ${String(earlier)} is named`).not.toBeNull();
  expect(second, `cycle ${String(later)} is named, not left out`).not.toBeNull();
  const cycles = defaultRecords().cycles;
  const startOf = (id: number) => cycles.find((c) => c.cycleId === id)!.startedAt;
  expect(xOf(v, startOf(later)) - xOf(v, startOf(earlier)), "the two begin closer than the earlier name is long").toBeLessThan(first!.right - first!.left);
  expect(second!.top, `cycle ${String(later)}'s name stands a line lower`).toBeGreaterThanOrEqual(first!.bottom - 0.5);
  for (const [id, box] of [
    [earlier, first!],
    [later, second!],
  ] as const) {
    expect(box.left, `cycle ${String(id)}'s name is whole in the view`).toBeGreaterThanOrEqual(v.x - 1);
    expect(box.right, `cycle ${String(id)}'s name is whole in the view`).toBeLessThanOrEqual(v.right + 1);
  }
});

// ── the summary's row ───────────────────────────────────────────────────────

interface Placed {
  what: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The chips and the zoom buttons, each relative to the Timeline's pane. Self-contained: it runs in the page. */
function readControls(): { pane: Box; controls: Placed[] } {
  const pane = document.querySelector('[data-testid="timeline-pane"]')!.getBoundingClientRect();
  const controls: Placed[] = [];
  const add = (what: string, el: Element) => {
    const b = el.getBoundingClientRect();
    controls.push({ what, left: b.left - pane.left, top: b.top - pane.top, right: b.right - pane.left, bottom: b.bottom - pane.top });
  };
  for (const c of Array.from(document.querySelectorAll('[data-testid="timeline-scope-chip"]'))) add(`chip ${c.getAttribute("data-scope-kind") ?? ""}`, c);
  for (const t of ["timeline-zoom-out", "timeline-zoom-in", "timeline-fit"]) {
    const el = document.querySelector(`[data-testid="${t}"]`);
    if (el !== null) add(t, el);
  }
  return { pane: { left: pane.left, right: pane.right, top: pane.top, bottom: pane.bottom }, controls };
}

Step("I note where the chips and the zoom buttons stand in the Timeline", async ({ page, world }) => {
  await expect(page.getByTestId("timeline-fit")).toBeVisible();
  const { controls } = await page.evaluate(readControls);
  expect(controls.filter((c) => c.what.startsWith("chip")).length, "the scope chips are drawn").toBeGreaterThan(0);
  expect(controls.filter((c) => !c.what.startsWith("chip")).map((c) => c.what), "−, + and fit are drawn").toEqual(["timeline-zoom-out", "timeline-zoom-in", "timeline-fit"]);
  world.controls = controls;
});

Step("the summary wraps onto more than one line, whole, over neither the chips nor the zoom buttons", async ({ page }) => {
  const summary = page.getByTestId("timeline-summary");
  await expect(summary).toBeVisible();
  const read = await summary.evaluate((el) => {
    const tops = new Set<number>();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of Array.from(range.getClientRects())) if (r.width > 0) tops.add(Math.round(r.top));
    }
    const b = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      lines: tops.size,
      cut: (s.textOverflow === "ellipsis" || s.overflowX !== "visible") && el.scrollWidth > el.clientWidth + 1,
      box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
    };
  });
  expect(read.lines, "a summary too long for its row wraps").toBeGreaterThan(1);
  expect(read.cut, "the summary is whole").toBe(false);
  const { pane, controls } = await page.evaluate(readControls);
  for (const c of controls) {
    const box = { left: c.left + pane.left, right: c.right + pane.left, top: c.top + pane.top, bottom: c.bottom + pane.top };
    expect(overlap(read.box, box), `the summary lies over ${c.what}`).toBe(false);
  }
});

Step("the chips and the zoom buttons stand where they stood in the Timeline, −, + and fit on one row", async ({ page, world }) => {
  const before = world.controls as Placed[];
  const { pane, controls } = await page.evaluate(readControls);
  expect(controls.map((c) => c.what)).toEqual(before.map((c) => c.what));
  for (const c of controls) {
    const was = before.find((b) => b.what === c.what)!;
    expect(Math.abs(c.top - was.top), `${c.what} keeps its row`).toBeLessThanOrEqual(2);
    if (c.what.startsWith("chip")) expect(Math.abs(c.left - was.left), `${c.what} keeps its place`).toBeLessThanOrEqual(2);
    expect(c.right, `${c.what} stays in the Timeline`).toBeLessThanOrEqual(pane.right - pane.left + 1);
  }
  const [out, into, fit] = ["timeline-zoom-out", "timeline-zoom-in", "timeline-fit"].map((t) => controls.find((c) => c.what === t)!);
  expect(out!.right, "− stands before +").toBeLessThanOrEqual(into!.left + 1);
  expect(Math.abs(out!.top - into!.top) <= 2 && Math.abs(into!.top - fit!.top) <= 2, "−, + and fit stand on one row").toBe(true);
});

// ── the release's summary: only it wraps ─────────────────────────────────────────────────

// The page's clock two days after the records' day, past the fitted release's
// end, so that the release really ends before now and now → is offered.
Step("I open the Timeline's address for that project two days after its records' day", async ({ page, world }) => {
  await page.clock.setFixedTime(new Date(NOW + 2 * DAY));
  await page.goto(`/p/${world.projectKey as string}/timeline`);
  world.activeTab = "Timeline";
});

/** The chips, now →, −, + and fit, each with its box, and the summary's box. Self-contained: it runs in the page. */
function readTopRow(): { controls: Array<{ what: string; box: Box }>; summary: Box | null } {
  const boxOf = (el: Element): Box => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
  };
  const controls: Array<{ what: string; box: Box }> = [];
  document.querySelectorAll('[data-testid="timeline-scope-chip"]').forEach((c) => controls.push({ what: `chip ${c.getAttribute("data-scope-kind") ?? ""}`, box: boxOf(c) }));
  for (const t of ["timeline-now", "timeline-zoom-out", "timeline-zoom-in", "timeline-fit"]) {
    const el = document.querySelector(`[data-testid="${t}"]`);
    if (el !== null) controls.push({ what: t, box: boxOf(el) });
  }
  const s = document.querySelector('[data-testid="timeline-summary"]');
  return { controls, summary: s === null ? null : boxOf(s) };
}

Step("the chips, now →, −, + and fit stand on the first row together, and the summary, wrapped or not, lies over none of them", async ({ page }) => {
  await expect(page.getByTestId("timeline-fit")).toBeVisible();
  await expect(page.getByTestId("timeline-now"), "the release ends before now: now → is offered").toHaveCount(1);
  const { controls, summary } = await page.evaluate(readTopRow);
  expect(controls.map((c) => c.what).filter((w) => !w.startsWith("chip"))).toEqual(["timeline-now", "timeline-zoom-out", "timeline-zoom-in", "timeline-fit"]);
  expect(controls.filter((c) => c.what.startsWith("chip")).length, "the chips are drawn").toBe(3);
  const mid = (b: Box): number => (b.top + b.bottom) / 2;
  const row = mid(controls[0]!.box);
  for (const c of controls) expect(Math.abs(mid(c.box) - row), `${c.what} stands on the chips' row`).toBeLessThanOrEqual(4);
  expect(summary, "the summary is drawn").not.toBeNull();
  for (const c of controls) expect(overlap(summary!, c.box), `the summary lies over ${c.what}`).toBe(false);
});

// ── no line through words ────────────────────────────────────────────────────────────

/**
 * The painted parts of each cycle's and merge's line: the element itself and
 * any part inside it that draws no text, wherever its box is a line (at most
 * 4 px wide and taller than that). Its tag, the words naming it, is not its
 * line. Self-contained: it runs in the page.
 */
function readLines(): Array<{ what: string; box: Box }> {
  const out: Array<{ what: string; box: Box }> = [];
  for (const testid of ["timeline-cycle", "timeline-merge"]) {
    document.querySelectorAll(`[data-testid="${testid}"]`).forEach((el, i) => {
      for (const part of [el, ...Array.from(el.querySelectorAll("*"))]) {
        if (part !== el && (part.textContent ?? "").trim() !== "") continue;
        const b = part.getBoundingClientRect();
        if (b.width <= 4 && b.height > 4) out.push({ what: `${testid} #${String(i)}`, box: { left: b.left - 0.5, right: b.right + 0.5, top: b.top, bottom: b.bottom } });
      }
    });
  }
  return out;
}

Step("no cycle's line nor merge's line runs through the words of a shape, a CR's name or a flag", async ({ page }) => {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  const lines = await page.evaluate(readLines);
  const drawn = await page.locator('[data-testid="timeline-cycle"], [data-testid="timeline-merge"]').count();
  expect(drawn, "cycles or merges are drawn").toBeGreaterThan(0);
  expect(new Set(lines.map((l) => l.what)).size, "each cycle and merge draws its line as a box of its own").toBe(drawn);
  const words: Array<{ what: string; box: Box }> = [];
  for (const testid of ["timeline-cr-work", "timeline-cr-name", "timeline-event", "timeline-gate"]) {
    const found = await page.evaluate(textBoxes, { testid, attr: "data-testid" });
    found.forEach((w, i) => {
      if (w.box !== null) words.push({ what: `${testid} #${String(i)}`, box: w.box });
    });
  }
  expect(words.length, "words are drawn").toBeGreaterThan(0);
  for (const l of lines) for (const w of words) expect(overlap(l.box, w.box), `${l.what}'s line runs through ${w.what}'s words`).toBe(false);
});

// ── flags stand above the orchestrator's spend ───────────────────────────────────────

Step("I turn the Timeline's events on", async ({ page }) => {
  const events = page.locator('[data-testid="timeline-switch"][data-switch="events"]');
  await expect(events).toHaveCount(1);
  if ((await events.getAttribute("aria-pressed")) !== "true") await events.click();
  await expect(events).toHaveAttribute("aria-pressed", "true");
});

Step("each flag's words stand above the orchestrator's spend, never over it", async ({ page }) => {
  await expect(page.getByTestId("timeline-gate").first()).toBeVisible();
  const spend = page.locator('[data-testid="timeline-lane"][data-lane^="orchestrator:"] [data-testid="timeline-spend"]');
  await expect(spend, "the orchestrator's spend is drawn once").toHaveCount(1);
  const s = (await spend.boundingBox())!;
  const top = s.y;
  const flags: Array<{ what: string; box: Box }> = [];
  for (const testid of ["timeline-event", "timeline-gate"]) {
    const found = await page.evaluate(textBoxes, { testid, attr: testid === "timeline-event" ? "data-event-id" : "data-gate-id" });
    for (const f of found) if (f.box !== null) flags.push({ what: `${testid} ${f.id}`, box: f.box });
  }
  expect(flags.length, "the flags say their words").toBeGreaterThan(0);
  for (const f of flags) expect(f.box.bottom, `${f.what}'s words stand above the orchestrator's spend`).toBeLessThanOrEqual(top + 1);
});
