// Steps for the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …") and navigation.steps.ts ("I open
// the workspace for that project").
//
// The Timeline's parts are read by the `data-testid`s the page draws (the
// contract in tests/helpers/timeline-tab-board.ts's header). `timeline-view`'s
// box spans exactly the stretch its `data-since`/`data-until` name, the pinned
// lane labels outside it, so a mark of instant t stands at
//   box.x + (t − since) / (until − since) × box.width.
//
// WHY THE TIMELINE'S TWO READS ARE ANSWERED HERE, NOT BY THE BOARD: the board
// stamps every session with its own clock when the session starts, and no
// route backdates one, so a CR's work spread over hours, with a day-old CR
// beside it, cannot be made live within a scenario. Everything else (the
// project, its release, the CRs on the queue, the page, its chips, its
// scrolling and drawing) is the real code; only the JSON of
// …/timeline?since=&until= and …/timeline/extent is replaced, in the board's
// own shape, worked out from the records the page suites share
// (tests/helpers/timeline-tab-records.ts). The page's clock is set to the
// records' day.
import { expect, type Page, type Route } from "@playwright/test";
import { Step } from "./world.ts";
import {
  DAY,
  MINUTE,
  NOW,
  defaultExtents,
  defaultRecords,
  stretchAsked,
  stretchOf,
  type Records,
} from "../../helpers/timeline-tab-records.ts";

const RELEASE = "0.7.0";
const WAVE = "1";
/** The CR in progress draws CR-C's records; the other, CR-B's. */
const IN_PROGRESS = "CR-TLS-2";
const EARLIER = "CR-TLS-1";

const EXTENTS = defaultExtents();
const SCOPES: Record<string, { first: number; last: number }> = {
  [`cr:${IN_PROGRESS}`]: EXTENTS["cr:CR-C"]!,
  [`cr:${EARLIER}`]: EXTENTS["cr:CR-B"]!,
  [`release:${RELEASE}/wave:${WAVE}`]: { first: EXTENTS["cr:CR-B"]!.first, last: EXTENTS["cr:CR-C"]!.last },
  [`release:${RELEASE}`]: EXTENTS["release:1.1.0"]!,
};

interface Stretch {
  since: number;
  until: number;
}

function readsOf(world: Record<string, unknown>): Stretch[] {
  return (world.timelineReads as Stretch[] | undefined) ?? [];
}

function scopeKey(url: URL): string {
  const cr = url.searchParams.get("cr");
  const release = url.searchParams.get("release");
  const wave = url.searchParams.get("wave");
  if (cr !== null) return `cr:${cr}`;
  return wave !== null ? `release:${release}/wave:${wave}` : `release:${release}`;
}

/** The records' CRs under the names the queue files them by, as a real board gives them: CR-C as the CR in progress, CR-B as the earlier one. */
const QUEUE_NAME: Record<string, string> = { "CR-C": IN_PROGRESS, "CR-B": EARLIER };
function underQueueNames(records: Records): Records {
  const named = <T extends { cr?: string }>(list: T[]): T[] =>
    list.map((r) => (r.cr !== undefined && QUEUE_NAME[r.cr] !== undefined ? { ...r, cr: QUEUE_NAME[r.cr] } : r));
  return {
    ...records,
    sessions: named(records.sessions),
    runs: named(records.runs),
    cycles: named(records.cycles),
    merges: named(records.merges),
    events: named(records.events),
    ...(records.gates !== undefined ? { gates: named(records.gates) } : {}),
  };
}

/** Answer the timeline's reads from the records, and log each stretch read. */
async function answerTimeline(page: Page, world: Record<string, unknown>): Promise<void> {
  const reads: Stretch[] = [];
  world.timelineReads = reads;
  const records = underQueueNames(defaultRecords());
  await page.route(/\/api\/v2\/projects\/[^/]+\/timeline(\/extent)?(\?.*)?$/, async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/extent")) {
      const key = scopeKey(url);
      const extent = SCOPES[key];
      if (extent === undefined) {
        await route.fulfill({ status: 404, json: { ok: false, error: `no records scope: ${key}` } });
        return;
      }
      await route.fulfill({ status: 200, json: { ok: true, scope: Object.fromEntries(url.searchParams), extent } });
      return;
    }
    const asked = stretchAsked(url);
    reads.push(asked);
    await route.fulfill({ status: 200, json: stretchOf(records, asked.since, asked.until, NOW) });
  });
}

Step("its release holds the CRs whose work the timeline draws", async ({ page, request, world }) => {
  await answerTimeline(page, world);
  const projectKey = world.projectKey as string;
  const agentId = "tls-orchestrator";
  const registered = await request.post("/api/v2/agents/register", {
    data: { projectKey, agentId, message: "files the timeline's CRs", status: "online", role: "ORCHESTRATOR" },
  });
  expect(registered.ok()).toBe(true);
  const proposal = await request.post(`/api/v2/projects/${projectKey}/release-proposals`, {
    data: { label: RELEASE, agentId, targetAt: 1_798_675_200 },
  });
  expect(proposal.ok()).toBe(true);
  for (const [cr, title] of [
    [EARLIER, "the earlier work"],
    [IN_PROGRESS, "the work in progress"],
  ] as const) {
    const res = await request.post(`/api/v2/projects/${projectKey}/queue/plan`, {
      data: { agentId, release: RELEASE, wave: WAVE, points: 2, cr, title },
    });
    expect(res.ok(), `${cr} is filed: ${await res.text()}`).toBe(true);
  }
});

Step("I open the Timeline's address for that project", async ({ page, world }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto(`/p/${world.projectKey as string}/timeline`);
  world.activeTab = "Timeline";
});

async function viewOf(page: Page): Promise<Stretch & { x: number; width: number }> {
  const view = page.getByTestId("timeline-view");
  await expect(view).toBeVisible();
  return view.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      since: Number(el.getAttribute("data-since")),
      until: Number(el.getAttribute("data-until")),
      x: box.x,
      width: box.width,
    };
  });
}

async function fitTo(page: Page, kind: "cr" | "wave" | "release", value: string): Promise<void> {
  const chip = page.locator(`[data-testid="timeline-scope-chip"][data-scope-kind="${kind}"]`);
  await expect(chip).toBeVisible();
  await chip.click();
  const option = page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="${kind}"][data-value="${value}"]`);
  await expect(option).toHaveCount(1);
  await option.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
}

async function expectFitted(page: Page, scope: { first: number; last: number }, what: string): Promise<void> {
  await expect
    .poll(async () => {
      const v = await viewOf(page);
      return v.since <= scope.first && v.until >= scope.last && v.until - v.since <= 2 * (scope.last - scope.first);
    }, { message: `the view is fitted to ${what}` })
    .toBe(true);
}

Step("I fit the timeline to the CR in progress", async ({ page }) => {
  await fitTo(page, "cr", IN_PROGRESS);
});

Step("I fit the timeline to the release's wave", async ({ page }) => {
  await fitTo(page, "wave", WAVE);
});

Step("I fit the timeline to the release", async ({ page }) => {
  await fitTo(page, "release", RELEASE);
});

interface LabelBox {
  lane: string;
  x: number;
  right: number;
}

async function labelBoxes(page: Page): Promise<LabelBox[]> {
  await expect(page.getByTestId("timeline-lane-label").first()).toBeVisible();
  return page.$$eval('[data-testid="timeline-lane-label"]', (els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { lane: el.getAttribute("data-lane") ?? "", x: box.x, right: box.right };
    }),
  );
}

async function expectLabelsInView(page: Page): Promise<LabelBox[]> {
  const labels = await labelBoxes(page);
  const width = page.viewportSize()!.width;
  expect(labels.length, "every lane has a label").toBeGreaterThan(0);
  for (const l of labels) {
    expect(l.x, `${l.lane}'s label is in view`).toBeGreaterThanOrEqual(0);
    expect(l.right, `${l.lane}'s label is in view`).toBeLessThanOrEqual(width);
  }
  return labels;
}

async function expectLabelsUnmoved(page: Page, world: Record<string, unknown>): Promise<void> {
  const before = world.labelBoxes as LabelBox[];
  const after = await expectLabelsInView(page);
  for (const l of before) {
    const now = after.find((a) => a.lane === l.lane);
    expect(now, `${l.lane}'s label is still drawn`).toBeDefined();
    expect(Math.abs(now!.x - l.x), `${l.lane}'s label is pinned`).toBeLessThanOrEqual(1);
  }
}

Step("I note where the lane labels are", async ({ page, world }) => {
  world.labelBoxes = await expectLabelsInView(page);
});

Step("the view is fitted to that CR and every lane label is in view", async ({ page, world }) => {
  await expectFitted(page, SCOPES[`cr:${IN_PROGRESS}`]!, "the CR in progress");
  world.labelBoxes = await expectLabelsInView(page);
});

/** Scroll the view sideways with the wheel until `done`, at most 200 notches. */
async function scrollUntil(page: Page, deltaX: number, done: (v: Stretch) => boolean): Promise<void> {
  const box = await page.getByTestId("timeline-view").boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  for (let i = 0; i < 200 && !done(await viewOf(page)); i++) await page.mouse.wheel(deltaX, 0);
  expect(done(await viewOf(page)), "the view scrolled as far as asked").toBe(true);
}

Step("I scroll the timeline back past the CR's start", async ({ page }) => {
  const first = SCOPES[`cr:${IN_PROGRESS}`]!.first;
  await scrollUntil(page, -400, (v) => v.until < first);
});

Step("I scroll the timeline on past the CR's end", async ({ page }) => {
  const last = SCOPES[`cr:${IN_PROGRESS}`]!.last;
  await scrollUntil(page, 400, (v) => v.since > last);
});

function covered(reads: readonly Stretch[], since: number, until: number): boolean {
  let reached = since;
  for (const s of [...reads].sort((a, b) => a.since - b.since)) {
    if (s.since > reached) break;
    reached = Math.max(reached, s.until);
  }
  return reached >= until;
}

function overlaps(reads: readonly Stretch[]): number {
  let n = 0;
  for (let i = 0; i < reads.length; i++)
    for (let j = i + 1; j < reads.length; j++) if (reads[i]!.since < reads[j]!.until && reads[j]!.since < reads[i]!.until) n++;
  return n;
}

async function expectShownAndRead(page: Page, world: Record<string, unknown>, what: string, beyond: (v: Stretch) => boolean): Promise<void> {
  const v = await viewOf(page);
  expect(beyond(v), `the view shows time ${what}`).toBe(true);
  await expect.poll(() => covered(readsOf(world), v.since, v.until), { message: "the time shown has been read" }).toBe(true);
  expect(overlaps(readsOf(world)), "no time is read twice").toBe(0);
  for (const s of readsOf(world)) expect(s.until - s.since).toBeLessThanOrEqual(31 * DAY);
}

Step("the view shows time before the CR's start, read once, and the lane labels have not moved", async ({ page, world }) => {
  const first = SCOPES[`cr:${IN_PROGRESS}`]!.first;
  await expectShownAndRead(page, world, "before the CR's start", (v) => v.until < first);
  await expectLabelsUnmoved(page, world);
});

Step("the view shows time after the CR's end, read once, and the lane labels have not moved", async ({ page, world }) => {
  const last = SCOPES[`cr:${IN_PROGRESS}`]!.last;
  await expectShownAndRead(page, world, "after the CR's end", (v) => v.since > last);
  await expectLabelsUnmoved(page, world);
});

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

function boxOf(boxes: readonly Box[], id: string): Box {
  const found = boxes.filter((b) => b.id === id);
  expect(found, `${id} is drawn once`).toHaveLength(1);
  return found[0]!;
}

Step("the RED sessions stand end to end on one row and the GREEN sessions that overlap on rows of their own", async ({ page }) => {
  await expect(page.locator('[data-testid="timeline-session"][data-session-id="s-green-2"]')).toBeVisible();
  const sessions = await boxesOf(page, "timeline-session", "data-session-id");
  const red1 = boxOf(sessions, "s-red-1");
  const red2 = boxOf(sessions, "s-red-2");
  expect(Math.abs(red1.top - red2.top), "sessions end to end share one row").toBeLessThanOrEqual(1);
  expect(red1.right, "end to end, the first ends before the next begins").toBeLessThanOrEqual(red2.left + 1);
  const green1 = boxOf(sessions, "s-green-1");
  const green2 = boxOf(sessions, "s-green-2");
  const disjoint = green1.bottom <= green2.top + 0.5 || green2.bottom <= green1.top + 0.5;
  expect(disjoint, "sessions that overlap in time stand on rows of their own").toBe(true);
});

async function expectMarksAtTheirTime(page: Page): Promise<void> {
  const v = await viewOf(page);
  const xOf = (t: number) => v.x + ((t - v.since) / (v.until - v.since)) * v.width;
  const records = defaultRecords();
  const sessions = await boxesOf(page, "timeline-session", "data-session-id");
  for (const s of records.sessions.filter((x) => x.startedAt >= v.since && x.startedAt < v.until)) {
    expect(Math.abs(boxOf(sessions, s.id).left - xOf(s.startedAt)), `${s.id} begins at its start`).toBeLessThanOrEqual(3);
    if (s.endedAt !== undefined && s.endedAt <= v.until) {
      expect(Math.abs(boxOf(sessions, s.id).right - xOf(s.endedAt)), `${s.id} ends at its end`).toBeLessThanOrEqual(3);
    }
  }
  const runs = await boxesOf(page, "timeline-run", "data-run-id");
  for (const r of records.runs.filter((x) => x.at >= v.since && x.at < v.until)) {
    const b = boxOf(runs, r.id);
    expect(Math.abs((b.left + b.right) / 2 - xOf(r.at)), `${r.id} stands at its time`).toBeLessThanOrEqual(3);
  }
}

Step("every session and run stands at its own time in the view", async ({ page, world }) => {
  await expectMarksAtTheirTime(page);
  const v = await viewOf(page);
  const red1 = boxOf(await boxesOf(page, "timeline-session", "data-session-id"), "s-red-1");
  world.zoomedFrom = { span: v.until - v.since, width: red1.right - red1.left };
});

Step("I zoom the timeline in once", async ({ page }) => {
  const zoomIn = page.getByTestId("timeline-zoom-in");
  await expect(zoomIn).toBeEnabled();
  await zoomIn.click();
});

Step(
  "the view shows less time, a session is drawn wider by as much, and every session and run stands at its own time in the view",
  async ({ page, world }) => {
    const before = world.zoomedFrom as { span: number; width: number };
    await expect.poll(async () => {
      const v = await viewOf(page);
      return v.until - v.since;
    }).toBeLessThan(before.span);
    const v = await viewOf(page);
    const span = v.until - v.since;
    const red1 = boxOf(await boxesOf(page, "timeline-session", "data-session-id"), "s-red-1");
    const ratio = (red1.right - red1.left) / before.width;
    expect(Math.abs(ratio - before.span / span) / (before.span / span), "the session widens as the view narrows").toBeLessThanOrEqual(0.1);
    await expectMarksAtTheirTime(page);
    expect(span).toBeGreaterThanOrEqual(MINUTE);
  },
);

Step("the view is fitted to the wave and the lane labels have not moved", async ({ page, world }) => {
  await expectFitted(page, SCOPES[`release:${RELEASE}/wave:${WAVE}`]!, "the wave");
  await expectLabelsUnmoved(page, world);
});

Step("the view is fitted to the release and the lane labels have not moved", async ({ page, world }) => {
  await expectFitted(page, SCOPES[`release:${RELEASE}`]!, "the release");
  await expectLabelsUnmoved(page, world);
});

Step("the workspace band offers no Timeline tab", async ({ page, world }) => {
  expect(readsOf(world), "the workspace reads no timeline where it is not offered").toEqual([]);
  await expect(page.getByTestId("workspace-tabs")).toBeVisible();
  await expect(page.getByTestId("workspace-tab").filter({ hasText: "Runs" })).toHaveCount(1);
  await expect(page.getByTestId("workspace-tab").filter({ hasText: "Timeline" })).toHaveCount(0);
});

Step("the page says the Timeline is not offered here, and reads no timeline", async ({ page, world }) => {
  await expect(page.getByTestId("timeline-not-offered")).toBeVisible();
  await expect(page.getByTestId("timeline-lane")).toHaveCount(0);
  expect(readsOf(world), "nothing of the timeline is read where it is not offered").toEqual([]);
});
