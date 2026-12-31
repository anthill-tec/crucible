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
  await answerOnQueue(page, request, world, linkRecords(key, [...linkScene(key), ...joined]), defaultExtents()["cr:CR-C"]!);
});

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
  head: Box | null;
  numberBox: Box | null;
  /** Whether what the browser shows at the number's middle and near each corner is the number. */
  numberOnTop: boolean;
  /** Whether the number's words fit its box. */
  numberWhole: boolean;
}

/** Every arrow drawn. Self-contained: it runs in the page. */
function readArrows(): ArrowRead[] {
  const boxOf = (el: Element | null) => {
    if (el === null) return null;
    const b = el.getBoundingClientRect();
    return b.width === 0 && b.height === 0 ? null : { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
  };
  return Array.from(document.querySelectorAll('[data-testid="timeline-link"]')).map((el) => {
    const count = el.querySelector('[data-testid="timeline-link-count"]') as HTMLElement | null;
    const nb = boxOf(count);
    let onTop = false;
    if (count !== null && nb !== null) {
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
      kind: el.getAttribute("data-kind") ?? "",
      from: el.getAttribute("data-from") ?? "",
      to: el.getAttribute("data-to") ?? "",
      at: Number(el.getAttribute("data-at")),
      count: Number(el.getAttribute("data-count")),
      session: el.getAttribute("data-link-session"),
      head: boxOf(el.querySelector('[data-testid="timeline-link-head"]')),
      numberBox: nb,
      numberOnTop: onTop,
      numberWhole: count === null ? false : count.scrollWidth <= count.clientWidth + 0.5 && count.scrollHeight <= count.clientHeight + 0.5,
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
    const lane = lanes[a.to];
    expect(lane, `${what}: its receiver's lane stands`).toBeDefined();
    const y = middleY(a.head!);
    expect.soft(y >= lane!.top - STILL && y <= lane!.bottom + STILL, `${what}: its head stands in its receiver's lane`).toBe(true);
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
    expect(a.numberBox, `${what} shows its number`).not.toBeNull();
    expect.soft(a.numberOnTop, `${what}: nothing covers its number`).toBe(true);
    expect.soft(a.numberWhole, `${what}: its number is whole in its box`).toBe(true);
  }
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

Step("no two arrows of the same kind, lanes and direction stand within 14 px of each other, and their numbers add up to 105", async ({ page }) => {
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await settled(page);
  const arrows = (await page.evaluate(readArrows)).filter((a) => a.kind === "message");
  expect(arrows.reduce((n, a) => n + a.count, 0), "the numbers add up").toBe(NINE_HOURS_ARROWS);
  expect(arrows.length, "some are joined").toBeLessThan(NINE_HOURS_ARROWS);
  const tooClose: string[] = [];
  for (let i = 0; i < arrows.length; i++) {
    for (let j = i + 1; j < arrows.length; j++) {
      const [a, b] = [arrows[i]!, arrows[j]!];
      if (a.kind !== b.kind || a.from !== b.from || a.to !== b.to) continue;
      expect(a.head !== null && b.head !== null, "each arrow has a head").toBe(true);
      const apart = Math.abs(middleX(a.head!) - middleX(b.head!));
      if (apart < 14) tooClose.push(`${a.from}→${a.to} at ${String(a.at)} and ${String(b.at)}: ${apart.toFixed(1)} px`);
    }
  }
  expect(tooClose).toEqual([]);
});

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
