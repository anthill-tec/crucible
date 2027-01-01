// Steps for the-timeline-tab-draws-its-arrows-where-they-belong.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …"), agent-card-cuts-no-word.steps.ts
// ("the page draws its mono font with …"),
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts
// (the Timeline's address, the fits to the CR in progress, CR-TLS-2, and to
// release 0.7.0), the-timeline-tab-makes-room-for-its-words.steps.ts (the
// address two days after the records' day) and
// the-timeline-tab-keeps-its-lists-and-marks-off-its-words.steps.ts (the
// release of six CRs weeks apart).
//
// Everything is read off the page as the browser lays it out, in CSS pixels.
// What is read, by `data-testid` (the page suites' contract,
// tests/integration/the-timeline-tab-draws-links-and-other-projects-lanes.test.ts):
//   timeline-link        an arrow: `data-kind`, `data-from`, `data-to`,
//                        `data-at`, `data-count`, `data-link-session`;
//   timeline-link-head   inside it, its head;
//   timeline-link-count  inside a joined one, its number;
//   timeline-lane        a lane, `data-lane`; timeline-session a session's
//                        mark, `data-session-id`; timeline-run a run's,
//                        `data-run-id`;
//   timeline-switch      `data-switch` "agent links".
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, viewOf, type Box } from "./timeline-tab-page.ts";
import { HOUR, MINUTE, T, defaultExtents, type Records } from "../../helpers/timeline-tab-records.ts";
import {
  GREEN_RUN_UNDER,
  asMessages,
  linkMessage,
  linkRecords,
  linkScene,
  partiesOf,
  type LinkMessageRec,
} from "../../helpers/timeline-links-records.ts";
import { NINE_HOURS_ARROWS, nineHoursOfMessages } from "../../helpers/timeline-nine-hours.ts";

/** The release, wave and CRs the reused fit steps name. */
const RELEASE = "0.7.0";
const WAVE = "1";
const IN_PROGRESS = "CR-TLS-2";
const EARLIER = "CR-TLS-1";
const SECOND = 1_000;
/** How far a box may stand off and still be where it stands, in pixels. */
const STILL = 1;

/** Two frames, so a layout the last change asked for is done. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** The records' CR-C under the queue's name for the CR in progress, as a real board gives them. */
function underQueueName(records: Records): Records {
  return { ...records, sessions: records.sessions.map((s) => (s.cr === "CR-C" ? { ...s, cr: IN_PROGRESS } : s)), runs: records.runs.map((r) => (r.cr === "CR-C" ? { ...r, cr: IN_PROGRESS } : r)) };
}

async function answerOnQueue(
  page: Page,
  request: Parameters<typeof fileQueue>[0],
  world: Record<string, unknown>,
  records: Records,
  inProgress: { first: number; last: number },
): Promise<void> {
  const extents = defaultExtents();
  world.timeline = await answerTimeline(page, underQueueName(records), {
    [`cr:${IN_PROGRESS}`]: inProgress,
    [`cr:${EARLIER}`]: extents["cr:CR-B"]!,
    [`release:${RELEASE}/wave:${WAVE}`]: { first: Math.min(extents["cr:CR-B"]!.first, inProgress.first), last: inProgress.last },
    [`release:${RELEASE}`]: { first: Math.min(extents["release:1.1.0"]!.first, inProgress.first), last: inProgress.last },
  });
  await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [
    [EARLIER, "the earlier work"],
    [IN_PROGRESS, "the work in progress"],
  ]);
}

// ── the records ─────────────────────────────────────────────────────────────

Step("its release holds the CR whose work moved between lanes, with messages to and from four other projects", async ({ page, request, world }) => {
  const key = world.projectKey as string;
  const p = partiesOf(key);
  // Three of Genesis's within 40 seconds at 115m: one joined arrow.
  const joined: LinkMessageRec[] = [0, 20, 40].map((s, i) => linkMessage(500 + i, 115 * MINUTE + s * SECOND, p.genesis(), [p.us("to")], `quick ${i + 1}`));
  // An exchange with Genesis within 40 seconds at 75m, both ways: one arrow,
  // 2 arriving at our lane, 1 at the folded other projects'.
  const exchange: LinkMessageRec[] = [
    linkMessage(510, EXCHANGE_AT, p.genesis(), [p.us("to")], "Genesis asks"),
    linkMessage(511, EXCHANGE_AT + 20 * SECOND, p.us(), [p.genesis("to")], "we answer"),
    linkMessage(512, EXCHANGE_AT + 40 * SECOND, p.genesis(), [p.us("to")], "Genesis asks again"),
  ];
  await answerOnQueue(page, request, world, linkRecords(key, [...linkScene(key), ...joined, ...exchange]), defaultExtents()["cr:CR-C"]!);
});

/** The exchange both ways, as an offset from T. */
const EXCHANGE_AT = 75 * MINUTE;

/** The nine hours start ten hours before T, so they end before the page's now. */
const NINE_START = T - 10 * HOUR;

Step("its release holds a CR of nine hours with 105 message arrows", async ({ page, request, world }) => {
  const key = world.projectKey as string;
  const p = partiesOf(key);
  const others = [p.genesis, p.modelB, p.parti];
  const messages = nineHoursOfMessages().map((m) => {
    const other = others[m.other]!;
    const at = NINE_START + m.at - T;
    if (m.second !== undefined) return linkMessage(m.id, at, p.us(), [other("to"), others[m.second]!("to")]);
    return m.ours ? linkMessage(m.id, at, p.us(), [other("to")]) : linkMessage(m.id, at, other(), [p.us("to")]);
  });
  const records = linkRecords(key, messages);
  records.sessions = records.sessions.filter((s) => s.id === "s-orch");
  records.runs = [];
  records.messages = asMessages(messages);
  await answerOnQueue(page, request, world, records, { first: NINE_START, last: NINE_START + 9 * HOUR });
});

Step("I switch the timeline's agent links on", async ({ page }) => {
  const sw = page.locator('[data-testid="timeline-switch"][data-switch="agent links"]');
  await expect(sw, "the Timeline offers agent links").toHaveCount(1);
  if ((await sw.getAttribute("aria-pressed")) !== "true") await sw.click();
  await expect(sw).toHaveAttribute("aria-pressed", "true");
  await settled(page);
});

// ── the heads ───────────────────────────────────────────────────────────────

interface ArrowRead {
  kind: string;
  from: string;
  to: string;
  at: number;
  count: number;
  session: string | null;
  /** The head at the receiver's lane: the only head, or the one whose `data-lane` is `to`. */
  head: Box | null;
  /** Every head, with the lane its `data-lane` names (null for none). */
  heads: Array<{ lane: string | null; box: Box | null }>;
  /** Every number, beside which head (`data-lane`), what it says, where, and whether it can be read. */
  numbers: NumberRead[];
}

interface NumberRead {
  lane: string | null;
  text: string;
  box: Box | null;
  /** Whether what the browser shows at the number's middle and near each corner is the number. */
  onTop: boolean;
  /** Whether the number's words fit its box. */
  whole: boolean;
}

/** Every arrow drawn. Self-contained: it runs in the page. */
function readArrows(): ArrowRead[] {
  const boxOf = (el: Element | null) => {
    if (el === null) return null;
    const b = el.getBoundingClientRect();
    return b.width === 0 && b.height === 0 ? null : { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
  };
  const readNumber = (count: HTMLElement) => {
    const nb = boxOf(count);
    let onTop = false;
    if (nb !== null) {
      const inset = 1;
      const points = [
        [(nb.left + nb.right) / 2, (nb.top + nb.bottom) / 2],
        [nb.left + inset, nb.top + inset],
        [nb.right - inset, nb.top + inset],
        [nb.left + inset, nb.bottom - inset],
        [nb.right - inset, nb.bottom - inset],
      ];
      onTop = points.every(([x, y]) => {
        const hit = document.elementFromPoint(x!, y!);
        return hit !== null && (count.contains(hit) || hit === count);
      });
    }
    return {
      lane: count.getAttribute("data-lane"),
      text: (count.textContent ?? "").trim(),
      box: nb,
      onTop,
      whole: count.scrollWidth <= count.clientWidth + 0.5 && count.scrollHeight <= count.clientHeight + 0.5,
    };
  };
  return Array.from(document.querySelectorAll('[data-testid="timeline-link"]')).map((el) => {
    const to = el.getAttribute("data-to") ?? "";
    const heads = Array.from(el.querySelectorAll('[data-testid="timeline-link-head"]'), (h) => ({ lane: h.getAttribute("data-lane"), box: boxOf(h) }));
    const head = heads.length === 1 ? heads[0]! : heads.find((h) => h.lane === to);
    return {
      kind: el.getAttribute("data-kind") ?? "",
      from: el.getAttribute("data-from") ?? "",
      to,
      at: Number(el.getAttribute("data-at")),
      count: Number(el.getAttribute("data-count")),
      session: el.getAttribute("data-link-session"),
      head: head?.box ?? null,
      heads,
      numbers: Array.from(el.querySelectorAll('[data-testid="timeline-link-count"]'), (c) => readNumber(c as HTMLElement)),
    };
  });
}

/** Each lane's box, by id, and each session mark's. Self-contained: it runs in the page. */
function readLanes(): { lanes: Record<string, Box>; sessions: Record<string, Box> } {
  const box = (el: Element) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
  };
  const lanes: Record<string, Box> = {};
  for (const l of Array.from(document.querySelectorAll('[data-testid="timeline-lane"]'))) lanes[l.getAttribute("data-lane") ?? ""] = box(l);
  const sessions: Record<string, Box> = {};
  for (const s of Array.from(document.querySelectorAll('[data-testid="timeline-session"]'))) sessions[s.getAttribute("data-session-id") ?? ""] = box(s);
  return { lanes, sessions };
}

const middleY = (b: Box): number => (b.top + b.bottom) / 2;
const middleX = (b: Box): number => (b.left + b.right) / 2;

Step("each arrow's head stands at its receiver's lane, on its session's row", async ({ page }) => {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await settled(page);
  const arrows = await page.evaluate(readArrows);
  const { lanes, sessions } = await page.evaluate(readLanes);
  expect(arrows.filter((a) => a.kind === "start").length, "the starts are drawn").toBeGreaterThanOrEqual(4);
  expect(arrows.filter((a) => a.kind === "message").length, "and the messages").toBeGreaterThan(0);
  for (const a of arrows) {
    const what = `the ${a.kind} from ${a.from} to ${a.to} at ${String(a.at)}`;
    expect(a.head, `${what} has a head`).not.toBeNull();
    // An arrow both ways has a head at each end, each standing in the lane
    // its data-lane names; one all one way, its head in its receiver's lane.
    const ends = a.heads.length === 1 ? [{ lane: a.to, box: a.head }] : a.heads;
    for (const end of ends) {
      const lane = lanes[end.lane ?? ""];
      expect(lane, `${what}: the lane of its head at ${String(end.lane)} stands`).toBeDefined();
      expect(end.box, `${what}: its head at ${String(end.lane)} is drawn`).not.toBeNull();
      const y = middleY(end.box!);
      expect.soft(y >= lane!.top - STILL && y <= lane!.bottom + STILL, `${what}: its head stands in ${String(end.lane)}'s lane`).toBe(true);
    }
  }
  // GREEN has two rows: each start's head is on its own session's row.
  for (const [mine, other] of [
    ["s-green-1", "s-green-2"],
    ["s-green-2", "s-green-1"],
  ] as const) {
    const start = arrows.find((a) => a.kind === "start" && a.session === mine);
    expect(start, `${mine}'s start is drawn`).toBeDefined();
    expect(sessions[mine], `${mine} is drawn`).toBeDefined();
    const y = middleY(start!.head!);
    expect
      .soft(Math.abs(y - middleY(sessions[mine]!)), `${mine}'s start points at its own row, not ${other}'s`)
      .toBeLessThan(Math.abs(y - middleY(sessions[other]!)));
  }
});

Step("each joined arrow's number is legible, covered by nothing", async ({ page }) => {
  const arrows = (await page.evaluate(readArrows)).filter((a) => a.count > 1);
  expect(arrows.length, "Genesis's three quick messages are one joined arrow").toBeGreaterThanOrEqual(1);
  for (const a of arrows) {
    const what = `the arrow of ${String(a.count)} from ${a.from} at ${String(a.at)}`;
    expect(a.numbers.length, `${what} shows its number`).toBeGreaterThanOrEqual(1);
    for (const n of a.numbers) {
      expect(n.box, `${what} shows its number beside ${String(n.lane)}`).not.toBeNull();
      expect.soft(n.onTop, `${what}: nothing covers its number ${n.text}`).toBe(true);
      expect.soft(n.whole, `${what}: its number ${n.text} is whole in its box`).toBe(true);
    }
  }
});

const touches = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

Step("the exchange both ways with Genesis is one arrow, a head on each of its lanes and beside each the number that arrive there, legible and covered by nothing", async ({ page }) => {
  const arrows = await page.evaluate(readArrows);
  const { lanes } = await page.evaluate(readLanes);
  const pair = (a: ArrowRead) => [a.from, a.to].sort().join(" <> ");
  const ours = ["orchestrator:orch-1", "projects"].sort().join(" <> ");
  const exchange = arrows.filter((a) => a.kind === "message" && pair(a) === ours && a.at >= T + EXCHANGE_AT && a.at <= T + EXCHANGE_AT + 40 * SECOND);
  // Soft, so the scenario's next steps still run and say what they find.
  expect
    .soft(
      exchange.map((a) => ({ from: a.from, to: a.to, at: a.at - T, count: a.count })),
      "one arrow for the three, at the first's place",
    )
    .toEqual([{ from: "projects", to: "orchestrator:orch-1", at: EXCHANGE_AT, count: 3 }]);
  if (exchange.length !== 1) return;
  const a = exchange[0]!;
  expect.soft(a.heads.map((h) => h.lane).sort(), "a head at each end").toEqual(["orchestrator:orch-1", "projects"]);
  for (const h of a.heads) {
    const lane = lanes[h.lane ?? ""];
    expect.soft(lane, `the lane of its head at ${String(h.lane)} stands`).toBeDefined();
    expect.soft(h.box, `its head at ${String(h.lane)} is drawn`).not.toBeNull();
    if (lane === undefined || h.box === null) continue;
    const y = middleY(h.box);
    expect
      .soft(y >= lane.top - STILL && y <= lane.bottom + STILL, `its head at ${String(h.lane)} stands in that lane, at y ${y.toFixed(1)}, the lane ${lane.top.toFixed(1)}–${lane.bottom.toFixed(1)}`)
      .toBe(true);
  }
  expect.soft(
    a.numbers.map((n) => [n.lane, n.text]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    "beside each head, the number that arrive there",
  ).toEqual([
    ["orchestrator:orch-1", "2"],
    ["projects", "1"],
  ]);
  const heads = arrows.flatMap((x) => x.heads.flatMap((h) => (h.box === null ? [] : [h.box])));
  const numbers = arrows.flatMap((x) => x.numbers);
  for (const n of a.numbers) {
    const what = `the number ${n.text} beside ${String(n.lane)}`;
    expect.soft(n.box, `${what} is drawn`).not.toBeNull();
    if (n.box === null) continue;
    expect.soft(n.onTop, `${what}: nothing covers it`).toBe(true);
    expect.soft(n.whole, `${what}: it is whole in its box`).toBe(true);
    expect.soft(heads.filter((h) => touches(n.box!, h)).length, `${what} covers no head`).toBe(0);
    expect.soft(numbers.filter((m) => m !== n && m.box !== null && touches(n.box!, m.box)).length, `${what} covers no other number`).toBe(0);
  }
});

Step("the folded lane of other projects stands at least 90 px under the lane above it, from line to line", async ({ page }) => {
  const read = await page.evaluate(() => {
    const lanes = Array.from(document.querySelectorAll('[data-testid="timeline-lane"]'));
    const at = lanes.findIndex((l) => l.getAttribute("data-lane") === "projects");
    const lineTops = (l: Element | undefined) => (l === undefined ? [] : Array.from(l.querySelectorAll(".app-tl-line"), (x) => x.getBoundingClientRect().top));
    return { at, above: lanes[at - 1]?.getAttribute("data-lane") ?? null, aboveLines: lineTops(lanes[at - 1]), foldLines: lineTops(lanes[at]) };
  });
  expect(read.at, "the other projects are folded into one lane, under another").toBeGreaterThan(0);
  expect(read.aboveLines.length, `${String(read.above)} has its line`).toBeGreaterThan(0);
  expect(read.foldLines.length, "the folded lane has its line").toBe(1);
  const gap = read.foldLines[0]! - Math.max(...read.aboveLines);
  // Soft, so the scenario's next steps still run and say what they find.
  expect.soft(gap, `from ${String(read.above)}'s line to the folded lane's: ${gap.toFixed(1)} px`).toBeGreaterThanOrEqual(90);
});

Step("where the VERIFY start passes over the GREEN run, the run takes the click", async ({ page }) => {
  const v = await viewOf(page);
  const start = (await page.evaluate(readArrows)).find((a) => a.kind === "start" && a.session === "s-verify");
  expect(start, "the VERIFY start is drawn").toBeDefined();
  const run = page.locator(`[data-testid="timeline-run"][data-run-id="${GREEN_RUN_UNDER}"]`);
  await expect(run).toHaveCount(1);
  const rb = await run.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
  });
  // The start stands at its time; it passes over the run's bar on GREEN's lane.
  const x = v.x + ((start!.at - v.since) / (v.until - v.since)) * v.width;
  expect(x > rb.left && x < rb.right, `the start, at x ${x.toFixed(1)}, passes over the run's bar ${rb.left.toFixed(1)}–${rb.right.toFixed(1)}`).toBe(true);
  const hit = await page.evaluate(
    ([px, py]) => {
      const el = document.elementFromPoint(px!, py!);
      return {
        run: el?.closest('[data-testid="timeline-run"]')?.getAttribute("data-run-id") ?? null,
        link: el?.closest('[data-testid="timeline-link"]') !== null && el?.closest('[data-testid="timeline-link"]') !== undefined,
      };
    },
    [x, middleY(rb)],
  );
  expect(hit.link, "the arrow takes no click there").toBe(false);
  expect(hit.run, "the run beneath it does").toBe(GREEN_RUN_UNDER);
});

// ── nine hours ──────────────────────────────────────────────────────────────

Step("I open the timeline's folded other projects", async ({ page }) => {
  const fold = page.getByTestId("timeline-projects-fold");
  await expect(fold, "the other projects are folded into one lane").toHaveCount(1);
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await settled(page);
});

Step(
  "no two arrows of the same kind between the same two lanes stand within 14 px of each other in either direction, and their numbers with the lone arrows add up to 105",
  async ({ page }) => {
    await expect(page.getByTestId("timeline-view")).toBeVisible();
    await settled(page);
    const arrows = (await page.evaluate(readArrows)).filter((a) => a.kind === "message");
    expect(arrows.reduce((n, a) => n + a.count, 0), "the arrows stand for 105").toBe(NINE_HOURS_ARROWS);
    const said = arrows.reduce((n, a) => n + (a.count === 1 ? 1 : a.numbers.reduce((m, x) => m + Number(x.text), 0)), 0);
    expect(said, "the numbers shown, with the lone arrows, make 105").toBe(NINE_HOURS_ARROWS);
    expect(arrows.length, "some are joined").toBeLessThan(NINE_HOURS_ARROWS);
    const pair = (a: ArrowRead) => [a.from, a.to].sort().join(" <> ");
    const tooClose: string[] = [];
    for (let i = 0; i < arrows.length; i++) {
      for (let j = i + 1; j < arrows.length; j++) {
        const [a, b] = [arrows[i]!, arrows[j]!];
        if (a.kind !== b.kind || pair(a) !== pair(b)) continue;
        expect(a.head !== null && b.head !== null, "each arrow has a head").toBe(true);
        const apart = Math.abs(middleX(a.head!) - middleX(b.head!));
        if (apart < 14) tooClose.push(`${a.from}→${a.to} at ${String(a.at)} and ${b.from}→${b.to} at ${String(b.at)}: ${apart.toFixed(1)} px`);
      }
    }
    expect.soft(tooClose, "soft, so the scenario goes on to the 90 px and the unfolded lanes").toEqual([]);
  },
);

// ── the scope lists ─────────────────────────────────────────────────────────

/** The open list of `kind`'s chip, the chip and the window. Self-contained: it runs in the page. */
function readChipList(kind: string): { chip: Box | null; list: Box | null; width: number } {
  const box = (el: Element) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
  };
  const chipEl = document.querySelector(`[data-testid="timeline-scope-chip"][data-scope-kind="${kind}"]`);
  const options = Array.from(document.querySelectorAll(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"]`));
  const filter = document.querySelector('[data-testid="timeline-scope-filter"]');
  const parts = filter !== null && kind === "cr" ? [...options, filter] : options;
  let list: Element | null = parts[0]?.parentElement ?? null;
  while (list !== null && !parts.every((p) => list!.contains(p))) list = list.parentElement;
  return { chip: chipEl === null ? null : box(chipEl), list: list === null ? null : box(list), width: window.innerWidth };
}

Step(
  "at 1280 and 1920 wide, the release's, the wave's and the CR's list each hangs from its own chip, its left edge at the chip's or as near as keeps it whole",
  async ({ page }) => {
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByTestId("timeline-summary")).toBeVisible();
      await settled(page);
      for (const kind of ["release", "wave", "cr"] as const) {
        const at = `at ${String(width)} wide, the ${kind} list`;
        const chip = page.locator(`[data-testid="timeline-scope-chip"][data-scope-kind="${kind}"]`);
        await chip.click();
        await expect(page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"]`).first(), `${at} opens`).toBeVisible();
        await settled(page);
        const read = await page.evaluate(readChipList, kind);
        expect(read.chip, `${at}: its chip is drawn`).not.toBeNull();
        expect(read.list, `${at} is drawn`).not.toBeNull();
        const listWidth = read.list!.right - read.list!.left;
        const expected = Math.max(0, Math.min(read.chip!.left, read.width - listWidth));
        expect.soft(Math.abs(read.list!.left - expected), `${at}: its left edge at ${read.list!.left.toFixed(1)}, its chip's at ${read.chip!.left.toFixed(1)}`).toBeLessThanOrEqual(STILL);
        await chip.click();
        await expect(page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"]`), `${at} closes again`).toHaveCount(0);
        await settled(page);
      }
    }
  },
);

// ── text from outside keeps the board's words in their order ─────────────────

/** An address known only through Sandesh that ends in a right-to-left override, and the message it sends at 100m. */
const RTL_ADDRESS = "Mainline - Eps\u202E";
const RTL_PROJECT = "Epsilon";
const RTL_MESSAGE = 601;

Step("its release holds the CR whose work moved between lanes, with a message from an address that ends in a right-to-left override", async ({ page, request, world }) => {
  const key = world.projectKey as string;
  const p = partiesOf(key);
  const rtl = { address: RTL_ADDRESS, project: RTL_PROJECT, external: true };
  const messages = [...linkScene(key), linkMessage(RTL_MESSAGE, 100 * MINUTE, rtl, [p.us("to")], "a plain subject")];
  await answerOnQueue(page, request, world, linkRecords(key, messages), defaultExtents()["cr:CR-C"]!);
});

/**
 * The card's line that says who sent the message, each of its characters where
 * the browser drew it, in the order they are written, the isolates and other
 * direction marks left out. Self-contained: it runs in the page.
 */
function readFromLine(): { text: string; lefts: number[] } | null {
  const card = document.querySelector('[data-testid="timeline-card"]:not([hidden])');
  if (card === null) return null;
  const marks = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
  const lines = Array.from(card.querySelectorAll("*")).filter((el) => (el.textContent ?? "").replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "").startsWith("from "));
  const line = lines.at(-1);
  if (line === undefined) return null;
  let text = "";
  const lefts: number[] = [];
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const data = node.textContent ?? "";
    for (let i = 0; i < data.length; i++) {
      if (marks.test(data[i]!)) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = Array.from(range.getClientRects()).find((x) => x.width > 0);
      text += data[i]!;
      lefts.push(r === undefined ? NaN : r.left);
    }
  }
  return { text, lefts };
}

Step("the card of that message's arrow keeps the board's own words in their order: from, the address, then its project in brackets", async ({ page }) => {
  const card = page.locator('[data-testid="timeline-card"]:not([hidden])');
  await page.mouse.move(2, 2);
  await expect(card).toHaveCount(0);
  await page.locator(`[data-testid="timeline-link"][data-message="sandesh-store:${String(RTL_MESSAGE)}"]`).hover();
  await expect(card).toHaveCount(1);
  const read = await page.evaluate(readFromLine);
  expect(read, "the card says who sent it").not.toBeNull();
  const want = `from ${RTL_ADDRESS.replace("\u202E", "")} (${RTL_PROJECT})`;
  expect(read!.text, "the line's words, whole").toBe(want);
  const at = (i: number) => read!.lefts[i]!;
  const open = want.lastIndexOf("(");
  const close = want.lastIndexOf(")");
  const order: Array<[string, number]> = [
    ["f of from", 0],
    ["m of from", 3],
    ["the address's M", 5],
    ["the bracket that opens", open],
    ["the project's E", open + 1],
    ["the project's n", close - 1],
    ["the bracket that closes", close],
  ];
  for (let k = 1; k < order.length; k++) {
    const [was, i] = order[k - 1]!;
    const [is, j] = order[k]!;
    expect.soft(at(j), `${is} stands right of ${was}, as it is written`).toBeGreaterThan(at(i));
  }
});
