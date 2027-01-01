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
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { answerTimeline, fileQueue, overlap, textBoxes, viewOf, xOf, type Box } from "./timeline-tab-page.ts";
import { DAY, MINUTE, ORCH, ORCH_LANE, T, billed, defaultExtents, harness, type Records, type SessionRec } from "../../helpers/timeline-tab-records.ts";
import { FAR_CRS, MIDDLE, farExtents, farRecords } from "../../helpers/timeline-far-release.ts";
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

/** The close-in records answered as the board would, with CR-B and CR-C filed under the reused fit steps' names. */
async function closeBoard(page: Page, request: APIRequestContext, world: Record<string, unknown>, records: Records): Promise<void> {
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

Step(
  "its release holds the CRs whose work the timeline draws, with a run of 90 seconds about the middle of the CR in progress",
  async ({ page, request, world }) => {
    await closeBoard(page, request, world, closeRecords());
  },
);

/**
 * The close-in records, with two spends that stand still through the five
 * minutes about T + 85 min: the orchestrator's, its reports kept, $1.00 at
 * T + 80 and again at T + 95 while GREEN, whom it started, is at work (so it
 * is idle there); and a third RED session, T + 80 to T + 92, its $0.40
 * reported at T + 81 and never more.
 */
function flatRecords(): Records {
  const r = closeRecords();
  r.reach.wholeSince.telemetry = T - 3 * DAY;
  const orch = r.sessions.find((s) => s.id === "s-orch")!;
  orch.cost = harness(1);
  orch.spend = [
    { at: T + 80 * MINUTE, cost: harness(1) },
    { at: T + 95 * MINUTE, cost: harness(1) },
  ];
  r.sessions.push({
    id: "s-red-3",
    agentId: "red-3",
    role: "RED",
    lane: "role:RED",
    startedAt: T + 80 * MINUTE,
    endedAt: T + 92 * MINUTE,
    status: "done",
    cr: "CR-C",
    cycleId: 1309,
    dispatchedBy: ORCH,
    cap: { costUsd: 2 },
    cost: billed(0.4),
    spend: [{ at: T + 81 * MINUTE, cost: billed(0.4) }],
  });
  r.sessions.sort((a, b) => a.startedAt - b.startedAt);
  return r;
}

Step(
  "its release holds the CRs whose work the timeline draws, with a run of 90 seconds about the middle of the CR in progress, and spends that stand still there on the orchestrator's lane and on RED's",
  async ({ page, request, world }) => {
    await closeBoard(page, request, world, flatRecords());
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

// Close in, the spend uses the height of its lane, scaled to the highest spend
// in view on that lane, from nothing spent: in view GREEN's second session
// rises to $0.90 (its report at T+86:30, its last), past $0.30 at T+84:30. The
// $0.90 point stands at the spend's top, and the $0.30 one a third of the way
// up from its base, so the rise in view can be seen; the spend never stands
// lower than a point's words say.
Step("GREEN's spend close in uses the height of its lane, scaled to its highest spend in view", async ({ page }) => {
  const lane = await boxOf(page, '[data-testid="timeline-lane"][data-lane="role:GREEN"]', "GREEN's lane");
  const spend = await boxOf(page, '[data-testid="timeline-spend"][data-session-id="s-green-2"]', "GREEN's second session's spend");
  const centre = async (at: number): Promise<number> => {
    const p = await boxOf(page, `[data-testid="timeline-spend-point"][data-session-id="s-green-2"][data-at="${String(at)}"]`, `the spend report at ${String(at)}`);
    return (p.top + p.bottom) / 2;
  };
  const low = await centre(T + 84.5 * MINUTE);
  const high = await centre(T + 86.5 * MINUTE);
  expect(Math.abs(high - spend.top), "the highest spend in view stands at the spend's top").toBeLessThanOrEqual(SLACK);
  const base = spend.bottom;
  const ratio = (base - low) / (base - high);
  expect(ratio, "$0.30 stands a third as high as $0.90, both from nothing spent").toBeGreaterThanOrEqual(0.2);
  expect(ratio, "$0.30 stands a third as high as $0.90, both from nothing spent").toBeLessThanOrEqual(0.47);
  expect(low - high, "the rise in view takes a fair part of GREEN's lane").toBeGreaterThanOrEqual(0.2 * (lane.bottom - lane.top));
});

// Close in, a spend that doesn't rise in view is a line at its lane's foot,
// never a block: where the view's middle crosses the spend, nothing of its
// area is filled above the foot of its box (the spend's own height, 0 at its
// top and 100 at its foot, as the page's drawing measures it).

Step("the orchestrator is idle in view", async ({ page }) => {
  const idle = page.locator(`[data-testid="timeline-lane"][data-lane="${ORCH_LANE}"] [data-testid="timeline-idle"]`);
  await expect(idle, "the orchestrator's lane says idle in view").toHaveCount(1);
});

/**
 * Where the view's middle crosses the spend of `session`: the highest point
 * of its area that is filled, as a share of its box's height from its top (0)
 * to its foot (100); 100 when none is. Self-contained: it runs in the page.
 */
function filledTopAt(args: { session: string; x: number }): number | null {
  const spend = document.querySelector(`[data-testid="timeline-spend"][data-session-id="${args.session}"]`);
  const area = spend?.querySelector("path.app-tl-spend-area") as SVGPathElement | null | undefined;
  const svg = area?.ownerSVGElement;
  if (area === null || area === undefined || svg === null || svg === undefined) return null;
  const box = svg.getBoundingClientRect();
  const vb = svg.viewBox.baseVal;
  const ux = vb.x + ((args.x - box.left) / box.width) * vb.width;
  for (let step = 0; step <= 200; step++) {
    const uy = vb.y + (step / 200) * vb.height;
    if (area.isPointInFill(new DOMPoint(ux, uy))) return (step / 200) * 100;
  }
  return 100;
}

Step(
  "the orchestrator's spend and RED's, standing still in view, are each a line at the foot of its spend, with nothing filled above it",
  async ({ page }) => {
    const v = await viewOf(page);
    const middle = v.x + v.width / 2;
    for (const [session, who] of [
      ["s-orch", "the idle orchestrator's spend"],
      ["s-red-3", "RED's spend"],
    ] as const) {
      await expect(page.locator(`[data-testid="timeline-spend"][data-session-id="${session}"]`), `${who} is drawn`).toHaveCount(1);
      const top = await page.evaluate(filledTopAt, { session, x: middle });
      expect(top, `${who} has its area drawn`).not.toBeNull();
      expect(top!, `${who} stands still in view: a line at its foot, not a block (filled from ${String(top)}% of its height)`).toBeGreaterThanOrEqual(90);
    }
  },
);

// ── far out, crowded: three short CRs begun close together ────────────────

/** Three CRs of ten minutes each, on the coder's lane three days after the release's middle, half an hour apart. */
const CROWD = ["CR-T", "CR-U", "CR-V"] as const;
const CROWD0 = MIDDLE + 3 * DAY;
const crowdStart = (i: number): number => CROWD0 + i * 30 * MINUTE;
const CROWD_LENGTH = 10 * MINUTE;

function crowdRecords(): Records {
  const r = farRecords();
  CROWD.forEach((cr, i) => {
    const s: SessionRec = {
      id: `s-${cr.toLowerCase()}-code`,
      agentId: `${cr.toLowerCase()}-code`,
      role: "CODER",
      lane: "role:CODER",
      startedAt: crowdStart(i),
      endedAt: crowdStart(i) + CROWD_LENGTH,
      status: "done",
      cr,
      dispatchedBy: ORCH,
      cap: { costUsd: 2 },
      cost: billed(0.1),
      spend: [],
    };
    r.sessions.push(s);
    r.runs.push({ id: `r-${cr.toLowerCase()}-1`, agentId: s.agentId, kind: "test", at: s.startedAt + 5 * MINUTE, outcome: "passed", lane: s.lane, session: s.id, cr });
    r.merges.push({ cr, planId: 300 + i, commit: `${cr}merged`, at: s.endedAt! + MINUTE });
  });
  r.runs.sort((a, b) => a.at - b.at);
  return r;
}

Step("its release holds four CRs weeks apart, and three very short CRs begun close together", async ({ page, request, world }) => {
  const far = farExtents();
  world.timeline = await answerTimeline(page, crowdRecords(), {
    ...Object.fromEntries(FAR_CRS.map((cr) => [`cr:${cr}`, far[`cr:${cr}`]!])),
    ...Object.fromEntries(CROWD.map((cr, i) => [`cr:${cr}`, { first: crowdStart(i), last: crowdStart(i) + CROWD_LENGTH + MINUTE }])),
    [`release:${RELEASE}/wave:${WAVE}`]: far["release:1.1.0"]!,
    [`release:${RELEASE}`]: far["release:1.1.0"]!,
  });
  await fileQueue(
    request,
    world.projectKey as string,
    RELEASE,
    WAVE,
    [...FAR_CRS, ...CROWD].map((cr) => [cr, `the ${cr} work`] as const),
  );
});

Step("the three close CRs are each named whole, a line lower than the one begun before it, none over another", async ({ page }) => {
  await expect(page.getByTestId("timeline-cr-name"), "no CR's name is left out").toHaveCount(FAR_CRS.length + CROWD.length);
  const names = await page.evaluate(textBoxes, { testid: "timeline-cr-name", attr: "data-cr" });
  for (const cr of [...FAR_CRS, ...CROWD]) {
    const n = names.filter((x) => x.id === cr);
    expect(n, `${cr} is named once`).toHaveLength(1);
    expect(n[0]!.box, `${cr}'s name is drawn, not left out`).not.toBeNull();
  }
  const words = await page.locator('[data-testid="timeline-cr-name"]').evaluateAll((els) => els.map((el) => [el.getAttribute("data-cr") ?? "", (el.textContent ?? "").trim()] as const));
  for (const [cr, text] of words) expect(text, `${cr}'s name is whole`).toContain(cr);
  const box = (cr: string): Box => names.find((x) => x.id === cr)!.box!;
  for (let i = 1; i < CROWD.length; i++) {
    const earlier = box(CROWD[i - 1]!);
    const later = box(CROWD[i]!);
    // A line lower: its top at or below the earlier name's foot, within the pixel `overlap` allows.
    expect(later.top, `${CROWD[i]!}'s name stands a line lower than ${CROWD[i - 1]!}'s`).toBeGreaterThanOrEqual(earlier.bottom - 1);
  }
  // A name's text box is its line box, a pixel taller than the line pitch may be: two names
  // stacked a line apart share that pixel and no glyph, so each is read a pixel shorter at top and foot.
  const glyphs = (b: Box): Box => ({ ...b, top: b.top + 1, bottom: b.bottom - 1 });
  const crowd = names.filter((n): n is { id: string; box: Box } => n.box !== null && (CROWD as readonly string[]).includes(n.id));
  for (let i = 0; i < crowd.length; i++)
    for (let j = i + 1; j < crowd.length; j++)
      expect(overlap(glyphs(crowd[i]!.box), glyphs(crowd[j]!.box)), `${crowd[i]!.id}'s name lies over ${crowd[j]!.id}'s: ${JSON.stringify([crowd[i]!.box, crowd[j]!.box])}`).toBe(false);
});

Step("each very short CR's shape is a few pixels wide from its true start, and a click at its middle reaches it", async ({ page }) => {
  const v = await viewOf(page);
  for (const [i, cr] of CROWD.entries()) {
    const true10 = xOf(v, crowdStart(i) + CROWD_LENGTH) - xOf(v, crowdStart(i));
    expect(true10, `${cr}'s ten minutes are under a pixel at the release's zoom`).toBeLessThan(1);
    const shape = await boxOf(page, shapeSelector("role:CODER", cr), `the coder's work on ${cr}`);
    expect(shape.right - shape.left, `${cr}'s shape keeps a least width of a few pixels`).toBeGreaterThanOrEqual(3);
    expect(shape.right - shape.left, `a few pixels, not more`).toBeLessThanOrEqual(16);
    expect(Math.abs(shape.left - xOf(v, crowdStart(i))), `${cr}'s shape begins where its work began`).toBeLessThanOrEqual(SLACK);
    // The lanes scroll in a room of their own: the shape is brought into
    // sight first, then its middle probed where it then stands.
    const reached = await page.evaluate(
      ({ sel }) => {
        const target = document.querySelector(sel);
        if (target === null) return false;
        target.scrollIntoView({ block: "nearest" });
        const b = target.getBoundingClientRect();
        const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
        return hit !== null && (hit === target || target.contains(hit));
      },
      { sel: shapeSelector("role:CODER", cr) },
    );
    expect(reached, `a click at the middle of ${cr}'s shape reaches it`).toBe(true);
  }
});
