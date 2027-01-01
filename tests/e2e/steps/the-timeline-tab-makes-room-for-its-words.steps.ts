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
// cursor on a box says is its mark's card, which says what the mark's
// `aria-label` says: the `title` or the `aria-label` of the box, or of the
// nearest part around it that has one. An event is an icon that draws no
// words: its box is the icon's own, and its words are in its card.
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, overlap, textBoxes, viewOf, xOf, type Box } from "./timeline-tab-page.ts";
import { DAY, MINUTE, NOW, ORCH, ORCH_LANE, T, defaultExtents, defaultRecords, type Records } from "../../helpers/timeline-tab-records.ts";
import { closeRecords } from "../../helpers/timeline-close-records.ts";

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
      const titled = el.closest("[title], [aria-label]");
      out.push({
        testid,
        box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
        text,
        cursorSays: titled?.getAttribute("title") ?? titled?.getAttribute("aria-label") ?? "",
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

/** The events' icons, each its own box. Self-contained: it runs in the page. */
function iconBoxes(): Array<{ what: string; id: string; box: Box }> {
  const out: Array<{ what: string; id: string; box: Box }> = [];
  for (const testid of ["timeline-event", "timeline-gate", "timeline-flags"]) {
    document.querySelectorAll(`[data-testid="${testid}"]`).forEach((el) => {
      const b = el.getBoundingClientRect();
      const id = el.getAttribute("data-event-id") ?? el.getAttribute("data-gate-id") ?? el.getAttribute("data-at") ?? "";
      out.push({ what: testid, id, box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom } });
    });
  }
  return out;
}

/** The card the pointer on `selector` gives: its text, once it stands. */
async function cardUnder(page: Page, selector: string): Promise<string> {
  const card = page.locator('[data-testid="timeline-card"]:not([hidden])');
  // The pointer off the chart first, so no other mark's card still stands.
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);
  await page.locator(selector).hover();
  await expect(card).toHaveCount(1);
  return (await card.textContent()) ?? "";
}

Step("no cycle's line nor merge's line runs through the words of a shape, a CR's name or an event's icon", async ({ page }) => {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  const lines = await page.evaluate(readLines);
  const drawn = await page.locator('[data-testid="timeline-cycle"], [data-testid="timeline-merge"]').count();
  expect(drawn, "cycles or merges are drawn").toBeGreaterThan(0);
  expect(new Set(lines.map((l) => l.what)).size, "each cycle and merge draws its line as a box of its own").toBe(drawn);
  const words: Array<{ what: string; box: Box }> = [];
  for (const testid of ["timeline-cr-work", "timeline-cr-name"]) {
    const found = await page.evaluate(textBoxes, { testid, attr: "data-testid" });
    found.forEach((w, i) => {
      if (w.box !== null) words.push({ what: `${testid} #${String(i)}`, box: w.box });
    });
  }
  for (const icon of await page.evaluate(iconBoxes)) words.push({ what: `${icon.what} ${icon.id}`, box: icon.box });
  expect(words.length, "words or icons are drawn").toBeGreaterThan(0);
  for (const l of lines) for (const w of words) expect(overlap(l.box, w.box), `${l.what}'s line runs through ${w.what}'s words`).toBe(false);
});

// ── flags stand above the orchestrator's spend ───────────────────────────────────────

Step("I turn the Timeline's events on", async ({ page }) => {
  const events = page.locator('[data-testid="timeline-switch"][data-switch="events"]');
  await expect(events).toHaveCount(1);
  if ((await events.getAttribute("aria-pressed")) !== "true") await events.click();
  await expect(events).toHaveAttribute("aria-pressed", "true");
});

Step("each event's icon stands above the orchestrator's spend, never over it", async ({ page }) => {
  await expect(page.getByTestId("timeline-gate").first()).toBeVisible();
  const spend = page.locator('[data-testid="timeline-lane"][data-lane^="orchestrator:"] [data-testid="timeline-spend"]');
  await expect(spend, "the orchestrator's spend is drawn once").toHaveCount(1);
  const s = (await spend.boundingBox())!;
  const top = s.y;
  const icons = (await page.evaluate(iconBoxes)).filter((i) => i.box.right > i.box.left);
  expect(icons.length, "the events' icons are drawn").toBeGreaterThan(0);
  for (const i of icons) expect(i.box.bottom, `${i.what} ${i.id}'s icon stands above the orchestrator's spend`).toBeLessThanOrEqual(top + 1);
});

// ── records of their own, answered on the reused fit steps' names ───────────────────

/** The release, wave and CRs the reused fit steps name: the CR in progress draws CR-C's records, the other CR-B's. */
const RELEASE = "0.7.0";
const WAVE = "1";
const IN_PROGRESS = "CR-TLS-2";
const EARLIER = "CR-TLS-1";

async function answerOnQueue(page: Page, request: APIRequestContext, world: Record<string, unknown>, records: Records): Promise<void> {
  const extents = defaultExtents();
  world.timeline = await answerTimeline(page, records, {
    [`cr:${IN_PROGRESS}`]: extents["cr:CR-C"]!,
    [`cr:${EARLIER}`]: extents["cr:CR-B"]!,
    [`release:${RELEASE}/wave:${WAVE}`]: { first: extents["cr:CR-B"]!.first, last: extents["cr:CR-C"]!.last },
    [`release:${RELEASE}`]: extents["release:1.1.0"]!,
  });
  await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [
    [EARLIER, "the earlier work"],
    [IN_PROGRESS, "the work in progress"],
  ]);
}

// ── no line through a word on a lane, at every zoom ───────────────────────────────

/**
 * The close-in records (tests/helpers/timeline-close-records.ts) with two more
 * cycles of the CR in progress, each begun where a lane's words stand: 1310 at
 * T + 57:30, the middle of the not started that FIX, DOCS and VERIFY say from
 * T + 5 on; and 1313 at T + 85:15, the middle of GREEN's run of 90 seconds
 * (T + 84:30 to T + 86:00), whose words close in say its result.
 */
function laneWordsRecords(): Records {
  const r = closeRecords();
  r.cycles.push(
    { cycleId: 1310, planId: 130, cr: "CR-C", kind: "red-green", label: "the C rework", startedAt: T + 57.5 * MINUTE, endedAt: T + 59 * MINUTE },
    { cycleId: 1313, planId: 130, cr: "CR-C", kind: "fix", label: "fix C again", startedAt: T + 85.25 * MINUTE, endedAt: T + 86 * MINUTE },
  );
  r.cycles.sort((a, b) => a.startedAt - b.startedAt);
  return r;
}

Step(
  "its release holds the CRs whose work the timeline draws, with cycles begun in the middle of lanes' words",
  async ({ page, request, world }) => {
    await answerOnQueue(page, request, world, laneWordsRecords());
  },
);

/** Every part that says words on a lane, and the parts across it whose words no line may cross. */
const LANE_AND_CHART_WORDS = [
  ...Object.keys(LANE_BOXES),
  "timeline-run",
  "timeline-spend-point",
  "timeline-cr-work",
  "timeline-cr-name",
  "timeline-event",
  "timeline-gate",
];

Step("no cycle's line nor merge's line runs through any word on a lane, a run's words or a spend point's", async ({ page }) => {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await expect(page.getByTestId("timeline-cycle").first(), "cycles are drawn").toBeVisible();
  const lines = await page.evaluate(readLines);
  const drawn = await page.locator('[data-testid="timeline-cycle"], [data-testid="timeline-merge"]').count();
  expect(new Set(lines.map((l) => l.what)).size, "each cycle and merge draws its line as a box of its own").toBe(drawn);
  const words: Array<{ what: string; box: Box }> = [];
  for (const testid of LANE_AND_CHART_WORDS) {
    const found = await page.evaluate(textBoxes, { testid, attr: "data-testid" });
    found.forEach((w, i) => {
      if (w.box !== null) words.push({ what: `${testid} #${String(i)}`, box: w.box });
    });
  }
  expect(words.length, "words are drawn on the lanes").toBeGreaterThan(0);
  for (const l of lines) for (const w of words) expect(overlap(l.box, w.box), `${l.what}'s line runs through ${w.what}'s words`).toBe(false);
});

// ── names and flags near the view's edges ──────────────────────────────────────────

/** The fit to CR-C runs from T − 11 min to T + 181 min; these stand a few minutes inside its edges. */
const MERGE_LEFT_AT = T - 9 * MINUTE;
const FLAG_LEFT = { id: 61, at: T - 8 * MINUTE };
const FLAG_RIGHT = { id: 62, at: T + 179 * MINUTE };
const FLAG_LONG = { id: 63, at: T + 128 * MINUTE };
const LONG_TEXT = `a ruling on ${"which cap holds for which role and why ".repeat(14).trim()}`;

/**
 * The default records with CR-B merged a few minutes before the fit to CR-C
 * begins, an event a few minutes inside each of the fit's edges, and one whose
 * words are longer than the whole view.
 */
function edgeRecords(): Records {
  const r = defaultRecords();
  r.merges.find((m) => m.cr === "CR-B")!.at = MERGE_LEFT_AT;
  r.events.push(
    { id: FLAG_LEFT.id, type: "ruling-asked", reporter: ORCH, lane: ORCH_LANE, at: FLAG_LEFT.at, cr: "CR-C", text: "which cap holds for the docs" },
    { id: FLAG_RIGHT.id, type: "routing-changed", reporter: ORCH, lane: ORCH_LANE, at: FLAG_RIGHT.at, cr: "CR-C", text: "the docs go to Mainline next" },
    { id: FLAG_LONG.id, type: "ruling-asked", reporter: ORCH, lane: ORCH_LANE, at: FLAG_LONG.at, cr: "CR-C", text: LONG_TEXT },
  );
  r.events.sort((a, b) => a.at - b.at);
  return r;
}

Step(
  "its release holds the CRs whose work the timeline draws, with a merge and flags near the edges of the CR in progress's fit and a flag too long for either side",
  async ({ page, request, world }) => {
    await answerOnQueue(page, request, world, edgeRecords());
  },
);

/** The text box of the one element of `selector`, or null when it draws no text, and what the cursor on it says. Self-contained: it runs in the page. */
function wordsOfOne(selector: string): { found: number; box: Box | null; cursorSays: string } {
  const els = Array.from(document.querySelectorAll(selector));
  const el = els[0];
  if (el === undefined) return { found: 0, box: null, cursorSays: "" };
  let box: Box | null = null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node.textContent ?? "").trim() === "") continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of Array.from(range.getClientRects())) {
      if (r.width === 0 && r.height === 0) continue;
      box =
        box === null
          ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
          : { left: Math.min(box.left, r.left), right: Math.max(box.right, r.right), top: Math.min(box.top, r.top), bottom: Math.max(box.bottom, r.bottom) };
    }
  }
  return { found: els.length, box, cursorSays: el.closest("[title]")?.getAttribute("title") ?? "" };
}

Step("the merge near the view's left edge is named to the right of its line, whole, inside the view", async ({ page }) => {
  await expect(page.locator('[data-testid="timeline-merge"][data-cr="CR-B"]')).toHaveCount(1);
  const v = await viewOf(page);
  const line = xOf(v, MERGE_LEFT_AT);
  expect(line - v.x, "the merge stands a few pixels inside the view's left edge").toBeLessThan(40);
  const name = await page.evaluate(wordsOfOne, '[data-testid="timeline-merge"][data-cr="CR-B"]');
  expect(name.box, "the merge is named").not.toBeNull();
  expect(name.box!.left, "its name stands to the right of its line").toBeGreaterThanOrEqual(line - 1);
  expect(name.box!.left, "its name is inside the view").toBeGreaterThanOrEqual(v.x - 1);
  expect(name.box!.right, "its name is inside the view").toBeLessThanOrEqual(v.right + 1);
});

Step("each event's icon near an edge stands whole inside the view, over its own time, and its card says its words whole", async ({ page }) => {
  const v = await viewOf(page);
  for (const [flag, side, text] of [
    [FLAG_LEFT, "left", "which cap holds for the docs"],
    [FLAG_RIGHT, "right", "the docs go to Mainline next"],
  ] as const) {
    const selector = `[data-testid="timeline-event"][data-event-id="${String(flag.id)}"]`;
    await expect(page.locator(selector), `the icon near the ${side} edge is drawn`).toHaveCount(1);
    const line = xOf(v, flag.at);
    const icon = (await page.evaluate(iconBoxes)).find((i) => i.what === "timeline-event" && i.id === String(flag.id))!;
    expect(icon.box.left, `the icon near the ${side} edge stands inside the view`).toBeGreaterThanOrEqual(v.x - 1);
    expect(icon.box.right, `the icon near the ${side} edge stands inside the view`).toBeLessThanOrEqual(v.right + 1);
    expect(icon.box.left <= line + 1 && icon.box.right >= line - 1, `the icon near the ${side} edge stands over its own time`).toBe(true);
    expect(await cardUnder(page, selector), `the card of the icon near the ${side} edge says its words`).toContain(text);
    await page.mouse.move(2, 2);
  }
  // No other icon leaves the view either.
  for (const i of await page.evaluate(iconBoxes)) {
    expect(i.box.left, `${i.what} ${i.id} is inside the view`).toBeGreaterThanOrEqual(v.x - 1);
    expect(i.box.right, `${i.what} ${i.id} is inside the view`).toBeLessThanOrEqual(v.right + 1);
  }
});

Step("the event of the longest words draws none beside its icon, and its card says them whole", async ({ page }) => {
  const selector = `[data-testid="timeline-event"][data-event-id="${String(FLAG_LONG.id)}"]`;
  await expect(page.locator(selector), "the long event's icon is drawn").toHaveCount(1);
  const words = await page.evaluate(wordsOfOne, selector);
  expect(words.box, "an icon draws no words").toBeNull();
  expect(await cardUnder(page, selector), "its card says its words whole").toContain(LONG_TEXT);
});

// ── names near the view's right edge ────────────────────────────────────────────

/**
 * Two cycles and a merge a few minutes inside the fit's right edge (the fit to
 * CR-C runs to T + 181 min): cycle 1390 at T + 172, whose name is longer than
 * its room to the edge; cycle 1391 at T + 177, close after it; CR-D merged at
 * T + 179, named left of its line, over where the cycles' names would stand.
 */
const RIGHT_CYCLES = [1390, 1391] as const;
function rightEdgeRecords(): Records {
  const r = defaultRecords();
  r.cycles.push(
    { cycleId: 1390, planId: 139, cr: "CR-C", kind: "red-green", label: "late C", startedAt: T + 172 * MINUTE, endedAt: T + 175 * MINUTE },
    { cycleId: 1391, planId: 139, cr: "CR-C", kind: "verify", label: "late C checked", startedAt: T + 177 * MINUTE, endedAt: T + 180 * MINUTE },
  );
  r.cycles.sort((a, b) => a.startedAt - b.startedAt);
  r.merges.push({ cr: "CR-D", planId: 140, commit: "d4d4d4d", at: T + 179 * MINUTE });
  r.merges.sort((a, b) => a.at - b.at);
  return r;
}

Step(
  "its release holds the CRs whose work the timeline draws, with two cycles and a merge near the right edge of the CR in progress's fit",
  async ({ page, request, world }) => {
    await answerOnQueue(page, request, world, rightEdgeRecords());
  },
);

Step("the names of cycles 1390 and 1391 and of CR-D's merge stand whole inside the view, back from its right edge, none over another", async ({ page }) => {
  for (const id of RIGHT_CYCLES) await expect(page.locator(`[data-testid="timeline-cycle"][data-cycle-id="${String(id)}"]`), `cycle ${String(id)} is drawn`).toHaveCount(1);
  const v = await viewOf(page);
  expect(v.right - xOf(v, T + 172 * MINUTE), "cycle 1390 begins closer to the right edge than its name is long").toBeLessThan("1390 red-green".length * 6);
  const cycles = await page.evaluate(textBoxes, { testid: "timeline-cycle", attr: "data-cycle-id" });
  const merges = await page.evaluate(textBoxes, { testid: "timeline-merge", attr: "data-cr" });
  const named: Array<{ what: string; box: Box }> = [];
  for (const id of RIGHT_CYCLES) {
    const box = cycles.find((c) => c.id === String(id))?.box ?? null;
    expect(box, `cycle ${String(id)} is named, not left out`).not.toBeNull();
    named.push({ what: `cycle ${String(id)}`, box: box! });
  }
  const merge = merges.find((m) => m.id === "CR-D")?.box ?? null;
  expect(merge, "CR-D's merge is named").not.toBeNull();
  named.push({ what: "CR-D's merge", box: merge! });
  for (const n of named) {
    expect.soft(n.box.left, `${n.what}'s name is whole inside the view`).toBeGreaterThanOrEqual(v.x - 1);
    expect.soft(n.box.right, `${n.what}'s name stands back from the view's right edge, whole`).toBeLessThanOrEqual(v.right + 1);
  }
  for (let i = 0; i < named.length; i++)
    for (let j = i + 1; j < named.length; j++)
      expect.soft(overlap(named[i]!.box, named[j]!.box), `${named[i]!.what}'s name lies over ${named[j]!.what}'s: it takes the next line`).toBe(false);
});

// ── the line's label beside the events' icons ─────────────────────────────────────

Step("the orange line's label, come with the pointer over the chart, stands below the top lane's line of icons, over none of them", async ({ page }) => {
  await expect(page.getByTestId("timeline-gate").first(), "the events' icons are drawn").toBeVisible();
  const v = await viewOf(page);
  const box = (await page.getByTestId("timeline-view").boundingBox())!;
  await page.mouse.move(Math.round(v.x + v.width * 0.5), Math.round(box.y + Math.min(box.height / 2, 160)));
  const label = page.getByTestId("timeline-line-label");
  await expect(label, "the pointer over the chart brings the label").toBeVisible();
  const l = (await label.boundingBox())!;
  const top = await page.evaluate(() => {
    const lane = document.querySelector('[data-testid="timeline-lane"]');
    if (lane === null) return [] as Array<{ left: number; right: number; top: number; bottom: number }>;
    return Array.from(lane.querySelectorAll('[data-testid="timeline-event"], [data-testid="timeline-gate"], [data-testid="timeline-flags"]')).map((el) => {
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
    });
  });
  expect(top.length, "the top lane has its line of icons").toBeGreaterThan(0);
  const lowest = Math.max(...top.map((i) => i.bottom));
  expect(l.y, "the label stands below the top lane's line of icons").toBeGreaterThanOrEqual(lowest - 0.5);
  const labelBox: Box = { left: l.x, right: l.x + l.width, top: l.y, bottom: l.y + l.height };
  for (const i of top) expect.soft(overlap(labelBox, i), `the label lies over an icon at ${JSON.stringify(i)}`).toBe(false);
});
