// Steps for the-timeline-tab-draws-a-release-far-out-and-a-run-close-in.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …") and
// the-timeline-tab-scrolls-zooms-and-fits-with-its-labels-pinned.steps.ts (the
// Timeline's address with the page's clock at the records' day, and the fits
// to the CR in progress and to the release, on release 0.7.0's wave 1 and its
// CR in progress, CR-TLS-2). The two Givens here file their CRs under those
// same names, so those steps fit the view as they do for the records there.
//
// The Timeline's parts are read by the `data-testid`s of the contract in
// tests/helpers/timeline-tab-board.ts's header. `timeline-view`'s box spans
// exactly the stretch its `data-since`/`data-until` name, so an instant t
// stands at box.x + (t − since) / (until − since) × box.width. A word's box is
// the union of its text's boxes, read with a Range: a word left out has none.
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, overlap, textBoxes, viewOf, xOf, type Box } from "./timeline-tab-page.ts";
import { MINUTE, T, defaultExtents } from "../../helpers/timeline-tab-records.ts";
import { FAR_CRS, farExtents, farRecords } from "../../helpers/timeline-far-release.ts";
import { BAR_RUN, TICK_RUN, closeRecords } from "../../helpers/timeline-close-records.ts";

/** The release, wave and CRs the reused fit steps name. */
const RELEASE = "0.7.0";
const WAVE = "1";
const IN_PROGRESS = "CR-TLS-2";
const EARLIER = "CR-TLS-1";
/** How far a mark may stand from its instant, in pixels. */
const SLACK = 3;

/** The box of the one element of `selector`. */
async function boxOf(page: Page, selector: string, what: string): Promise<Box> {
  const found = page.locator(selector);
  await expect(found, `${what} is drawn once`).toHaveCount(1);
  const b = await found.boundingBox();
  expect(b, `${what} has a box`).not.toBeNull();
  return { left: b!.x, right: b!.x + b!.width, top: b!.y, bottom: b!.y + b!.height };
}

// ── the records ─────────────────────────────────────────────────────────────

Step("its release holds four CRs weeks apart", async ({ page, request, world }) => {
  const far = farExtents();
  world.timeline = await answerTimeline(page, farRecords(), {
    ...Object.fromEntries(FAR_CRS.map((cr) => [`cr:${cr}`, far[`cr:${cr}`]!])),
    [`release:${RELEASE}/wave:${WAVE}`]: far["release:1.1.0"]!,
    [`release:${RELEASE}`]: far["release:1.1.0"]!,
  });
  await fileQueue(
    request,
    world.projectKey as string,
    RELEASE,
    WAVE,
    FAR_CRS.map((cr) => [cr, `the ${cr} work`] as const),
  );
});

Step(
  "its release holds the CRs whose work the timeline draws, with a run of 90 seconds about the middle of the CR in progress",
  async ({ page, request, world }) => {
    const extents = defaultExtents();
    world.timeline = await answerTimeline(page, closeRecords(), {
      [`cr:${IN_PROGRESS}`]: extents["cr:CR-C"]!,
      [`cr:${EARLIER}`]: extents["cr:CR-B"]!,
      [`release:${RELEASE}/wave:${WAVE}`]: { first: extents["cr:CR-B"]!.first, last: extents["cr:CR-C"]!.last },
      [`release:${RELEASE}`]: extents["release:1.1.0"]!,
    });
    await fileQueue(request, world.projectKey as string, RELEASE, WAVE, [
      [EARLIER, "the earlier work"],
      [IN_PROGRESS, "the work in progress"],
    ]);
  },
);

// ── far out ─────────────────────────────────────────────────────────────────

/** The release's work on the roles' lanes, by lane and CR: what each shape stands for. */
function farGroups(): Array<{ lane: string; cr: string; start: number; end: number }> {
  const out = new Map<string, { lane: string; cr: string; start: number; end: number }>();
  for (const s of farRecords().sessions.filter((x) => x.lane.startsWith("role:"))) {
    const key = `${s.lane}|${s.cr}`;
    const g = out.get(key);
    if (g === undefined) out.set(key, { lane: s.lane, cr: s.cr!, start: s.startedAt, end: s.endedAt! });
    else {
      g.start = Math.min(g.start, s.startedAt);
      g.end = Math.max(g.end, s.endedAt!);
    }
  }
  return [...out.values()];
}

const shapeSelector = (lane: string, cr: string): string =>
  `[data-testid="timeline-lane"][data-lane="${lane}"] [data-testid="timeline-cr-work"][data-cr="${cr}"]`;

Step("each role's work on each CR is one shape on its role's lane, from its first session's start to its last one's end", async ({ page }) => {
  const groups = farGroups();
  expect(groups, "the release's roles worked nine role-and-CR pairs").toHaveLength(9);
  await expect(page.locator('[data-testid="timeline-lane"] [data-testid="timeline-cr-work"]').first()).toBeVisible();
  const v = await viewOf(page);
  for (const g of groups) {
    const what = `${g.lane}'s work on ${g.cr}`;
    const shape = await boxOf(page, shapeSelector(g.lane, g.cr), what);
    const lane = await boxOf(page, `[data-testid="timeline-lane"][data-lane="${g.lane}"]`, `${g.lane}'s lane`);
    expect(shape.top, `${what} stands on its lane`).toBeGreaterThanOrEqual(lane.top - 1);
    expect(shape.bottom, `${what} stands on its lane`).toBeLessThanOrEqual(lane.bottom + 1);
    expect(Math.abs(shape.left - xOf(v, g.start)), `${what} begins where its first session began`).toBeLessThanOrEqual(SLACK);
    expect(shape.right, `${what} reaches where its last session ended`).toBeGreaterThanOrEqual(xOf(v, g.end) - SLACK);
    expect(shape.right, `${what} ends where its last session ended`).toBeLessThanOrEqual(Math.max(xOf(v, g.end) + SLACK, shape.left + 2 * SLACK));
  }
  await expect(page.locator('[data-testid="timeline-lane"][data-lane^="role:"] [data-testid="timeline-session"]'), "no session of a role is drawn one by one").toHaveCount(0);
});

Step("each CR's name stands above all of its work, and no CR's name lies over another's", async ({ page }) => {
  await expect(page.getByTestId("timeline-cr-name")).toHaveCount(FAR_CRS.length);
  const groups = farGroups();
  const said = await page.locator('[data-testid="timeline-cr-name"]').evaluateAll((els) =>
    els.map((el) => ({
      cr: el.getAttribute("data-cr") ?? "",
      says: `${el.textContent ?? ""} ${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""}`,
    })),
  );
  expect(said.map((s) => s.cr).sort()).toEqual([...FAR_CRS]);
  for (const s of said) expect(s.says, `${s.cr}'s name says it`).toContain(s.cr);

  const names = await page.evaluate(textBoxes, { testid: "timeline-cr-name", attr: "data-cr" });
  const drawn = names.filter((n): n is { id: string; box: Box } => n.box !== null);
  expect(drawn.length, "the CRs' names are drawn").toBeGreaterThan(0);
  for (const n of drawn) {
    const work = groups.filter((g) => g.cr === n.id);
    const shapes = await Promise.all(work.map((g) => boxOf(page, shapeSelector(g.lane, g.cr), `${g.lane}'s work on ${g.cr}`)));
    const left = Math.min(...shapes.map((s) => s.left));
    const right = Math.max(...shapes.map((s) => s.right));
    for (const s of shapes) expect(n.box.bottom, `${n.id}'s name stands above its work`).toBeLessThanOrEqual(s.top + 1);
    expect(n.box.left <= right + 1 && n.box.right >= left - 1, `${n.id}'s name stands over its own work`).toBe(true);
  }
  for (let i = 0; i < drawn.length; i++)
    for (let j = i + 1; j < drawn.length; j++)
      expect(overlap(drawn[i]!.box, drawn[j]!.box), `${drawn[i]!.id}'s name lies over ${drawn[j]!.id}'s`).toBe(false);
});

// ── close in ────────────────────────────────────────────────────────────────

Step("I zoom the timeline in as far as it goes", async ({ page }) => {
  const zoomIn = page.getByTestId("timeline-zoom-in");
  await expect(zoomIn).toBeVisible();
  for (let i = 0; i < 40 && (await zoomIn.isEnabled()); i++) {
    const before = await viewOf(page);
    await zoomIn.click();
    await expect.poll(async () => (await viewOf(page)).until - (await viewOf(page)).since, { message: "+ narrows the view" }).toBeLessThan(before.until - before.since);
  }
  await expect(zoomIn, "+ is off at the closest zoom").toBeDisabled();
});

Step("the view shows five minutes", async ({ page }) => {
  const v = await viewOf(page);
  expect(v.until - v.since).toBe(5 * MINUTE);
  expect(v.since, "the run's start is in view").toBeLessThanOrEqual(T + 84 * MINUTE);
  expect(v.until, "the spend's last report is in view").toBeGreaterThan(T + 86.5 * MINUTE);
});

Step(
  "the run of 90 seconds is a bar on GREEN's lane from its start to its finish, and the run of no reported length a tick",
  async ({ page }) => {
    const v = await viewOf(page);
    const lane = await boxOf(page, '[data-testid="timeline-lane"][data-lane="role:GREEN"]', "GREEN's lane");
    const bar = await boxOf(page, `[data-testid="timeline-lane"][data-lane="role:GREEN"] [data-testid="timeline-run"][data-run-id="${BAR_RUN}"]`, "the run of 90 s");
    expect(Math.abs(bar.left - xOf(v, T + 84.5 * MINUTE)), "the bar begins where the run began").toBeLessThanOrEqual(SLACK);
    expect(Math.abs(bar.right - xOf(v, T + 86 * MINUTE)), "the bar ends where the run finished").toBeLessThanOrEqual(SLACK);
    expect(bar.top, "the bar stands on GREEN's lane").toBeGreaterThanOrEqual(lane.top - 1);
    expect(bar.bottom, "the bar stands on GREEN's lane").toBeLessThanOrEqual(lane.bottom + 1);

    const tick = await boxOf(page, `[data-testid="timeline-run"][data-run-id="${TICK_RUN}"]`, "the run of no reported length");
    expect(Math.abs((tick.left + tick.right) / 2 - xOf(v, T + 84 * MINUTE)), "the tick stands at the run's finish").toBeLessThanOrEqual(SLACK);
    expect(tick.right - tick.left, "a run of no reported length stays a tick").toBeLessThanOrEqual(8);
  },
);

Step("each of GREEN's spend reports in view is a point on its session's spend, at its time", async ({ page }) => {
  const v = await viewOf(page);
  const spend = await boxOf(page, '[data-testid="timeline-spend"][data-session-id="s-green-2"]', "GREEN's second session's spend");
  await expect(page.getByTestId("timeline-spend-point")).toHaveCount(2);
  for (const at of [T + 84.5 * MINUTE, T + 86.5 * MINUTE]) {
    const point = await boxOf(page, `[data-testid="timeline-spend-point"][data-session-id="s-green-2"][data-at="${String(at)}"]`, `the spend report at ${String(at)}`);
    const cx = (point.left + point.right) / 2;
    const cy = (point.top + point.bottom) / 2;
    expect(Math.abs(cx - xOf(v, at)), "the point stands at its report's time").toBeLessThanOrEqual(SLACK);
    expect(cy, "the point stands on the spend").toBeGreaterThanOrEqual(spend.top - 1);
    expect(cy, "the point stands on the spend").toBeLessThanOrEqual(spend.bottom + 1);
  }
});
