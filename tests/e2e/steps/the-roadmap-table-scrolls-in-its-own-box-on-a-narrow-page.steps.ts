// Steps for the-roadmap-table-scrolls-in-its-own-box-on-a-narrow-page.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …", "the page body does not scroll
// horizontally"), navigation.steps.ts ("I open the workspace for that
// project") and workflow.steps.ts ("I click the … workspace tab").
//
// The table's parts are read by what the page draws: `roadmap-table`, its
// `roadmap-table-head`, each `roadmap-row` (`data-cr`), the row's
// `[data-column]` cells (`acs`, `goal` and `repairs` among them) and its
// `roadmap-status-badge`. The table's BOX is the table itself or the box that
// holds it and nothing else of the Roadmap (neither the release strip nor the
// flowchart): the one that scrolls sideways on a narrow page.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

/** A goal far wider than any page, with no place to break. */
const LONG_GOAL = `goal-${"thegoalthatneverbreaks".repeat(8)}`;
const CRS = ["CR-RTN-1", "CR-RTN-2", "CR-RTN-3", "CR-RTN-4", "CR-RTN-5"];
/** The two tracks the CRs are sequenced on, so the table carries a track column. */
const TRACKS: { track: string; crs: string[] }[] = [
  { track: "track-1", crs: [CRS[0]!, CRS[1]!, CRS[2]!] },
  { track: "track-2", crs: [CRS[3]!, CRS[4]!] },
];
/** The CRs with an open plan: each row carries its cycles link and its lane. */
const OPEN = [
  { cr: CRS[1]!, track: "track-1" },
  { cr: CRS[3]!, track: "track-2" },
];
const VOIDED = CRS[4]!;
const DEPENDENT = CRS[2]!;

Step(
  "its release holds CRs declaring long goals, approved ACs and repairs",
  async ({ request, world }) => {
    const projectKey = world.projectKey as string;
    // Filing is orchestrator work; the shared seeding registers a reporter only.
    const agentId = "rtn-orchestrator";
    const registered = await request.post("/api/v2/agents/register", {
      data: { projectKey, agentId, message: "files the roadmap table's CRs", status: "online", role: "ORCHESTRATOR" },
    });
    expect(registered.ok()).toBe(true);
    const release = "0.3.0";
    const proposal = await request.post(`/api/v2/projects/${projectKey}/release-proposals`, {
      data: { label: release, agentId, targetAt: 1_798_675_200 },
    });
    expect(proposal.ok()).toBe(true);
    const filings = [
      { cr: CRS[0], title: "the cycle binding rule", goal: LONG_GOAL, acs: 5 },
      { cr: CRS[1], title: "a run refused for no cycle is documented", goal: "honest board", acs: 7, corrects: [CRS[0]] },
      {
        cr: CRS[2],
        title: "the velocity day view draws seven days",
        goal: `${LONG_GOAL}-again`,
        acs: 4,
        corrects: [CRS[0], CRS[1]],
      },
      { cr: CRS[3], title: "a seed not yet specced", points: 3 },
      { cr: CRS[4], title: "a change nobody wants any more", goal: "dropped", acs: 2 },
    ];
    for (const filing of filings) {
      const res = await request.post(`/api/v2/projects/${projectKey}/queue/plan`, {
        data: { agentId, release, wave: "1", ...filing },
      });
      expect(res.ok(), `${filing.cr} is filed: ${await res.text()}`).toBe(true);
    }
    const post = async (route: string, data: Record<string, unknown>): Promise<void> => {
      const res = await request.post(`/api/v2/projects/${projectKey}/${route}`, { data: { agentId, ...data } });
      expect(res.ok(), `POST ${route} ${JSON.stringify(data)}: ${await res.text()}`).toBe(true);
    };
    // A dependency, two tracks (sequenced last track first, so the queue keeps
    // the CRs' own order), two open plans and a voided CR.
    await post("queue/depends", { cr: DEPENDENT, dependsOn: [CRS[0]] });
    for (const lane of [...TRACKS].reverse()) {
      await post("queue/sequence", { release, wave: "1", crs: lane.crs, track: lane.track });
    }
    for (const open of OPEN) {
      await post("plans", { cr: open.cr, wave: "1", track: open.track, cycles: [{ label: "C1", kind: "red-green" }] });
    }
    await post(`queue/${VOIDED}/void`, { reason: "the work is no longer wanted" });

    // The board holds what was filed, so the scenario never rests on a seeding it did not check.
    const res = await request.get(`/api/v2/projects/${projectKey}/queue`);
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as {
      entries: { cr: string; track?: string; status?: string; dependsOn?: string[]; lifecycle?: { state?: string } }[];
    };
    expect(body.entries.map((e) => e.cr)).toEqual(CRS);
    expect(body.entries.map((e) => e.track)).toEqual(TRACKS.flatMap((lane) => lane.crs.map(() => lane.track)));
    expect(body.entries.filter((e) => e.status === "IN_PROGRESS").map((e) => e.cr)).toEqual(OPEN.map((o) => o.cr));
    expect(body.entries.find((e) => e.cr === DEPENDENT)!.dependsOn).toEqual([CRS[0]]);
    expect(body.entries.find((e) => e.cr === VOIDED)!.lifecycle?.state).toBe("VOID");
  },
);

function table(page: Page): Locator {
  return page.getByTestId("roadmap-table");
}

// A read that lands draws the table anew, and a node taken hold of before then
// is off the page: it still holds its rows, and measures nothing. So every
// measuring of the table below finds it on the page in the one evaluation that
// measures it, and is asked again until it holds.
const TABLE = '[data-testid="roadmap-table"]';
const SETTLED = 10_000;
const NO_TABLE = "the page draws no roadmap table";

Step("the roadmap table shows its ACs, goal and repairs columns", async ({ page }) => {
  await expect(table(page)).toBeVisible();
  await expect(page.getByTestId("roadmap-row")).toHaveCount(CRS.length);
  const head = page.getByTestId("roadmap-table-head");
  for (const column of ["acs", "goal", "repairs"]) {
    await expect(head.locator(`[data-column="${column}"]`)).toHaveCount(1);
  }
  const first = page.locator(`[data-testid="roadmap-row"][data-cr="${CRS[0]}"]`);
  await expect(first.locator('[data-column="goal"]')).toHaveText(LONG_GOAL);
  const third = page.locator(`[data-testid="roadmap-row"][data-cr="${CRS[2]}"]`);
  await expect(third.getByTestId("roadmap-repair")).toHaveCount(2);
});

/**
 * The table's box: the table, a box inside it holding its head and every row,
 * or a box around it holding nothing else of the Roadmap. It is marked
 * `data-e2e-table-box` so the steps can reach it; null when the page draws no table.
 */
async function markTableBox(page: Page): Promise<{ marked: boolean; scrollWidth: number; clientWidth: number } | null> {
  return page.evaluate((selector) => {
    const tableEl = document.querySelector(selector);
    if (tableEl === null) return null;
    const parts = [
      tableEl.querySelector('[data-testid="roadmap-table-head"]'),
      ...Array.from(tableEl.querySelectorAll('[data-testid="roadmap-row"]')),
    ].filter((el): el is Element => el !== null);
    const inside = Array.from(tableEl.querySelectorAll<HTMLElement>("*")).filter((el) =>
      parts.every((part) => el.contains(part) && el !== part),
    );
    const around: HTMLElement[] = [];
    for (let el = tableEl.parentElement; el !== null; el = el.parentElement) {
      if (el.querySelector('[data-testid="roadmap-strip"], [data-testid="roadmap-flow"]') !== null) break;
      around.push(el);
    }
    for (const el of document.querySelectorAll("[data-e2e-table-box]")) el.removeAttribute("data-e2e-table-box");
    for (const el of [tableEl as HTMLElement, ...inside, ...around]) {
      const overflowX = getComputedStyle(el).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") {
        el.setAttribute("data-e2e-table-box", "true");
        return { marked: true, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
      }
    }
    return { marked: false, scrollWidth: tableEl.scrollWidth, clientWidth: tableEl.clientWidth };
  }, TABLE);
}

function tableBox(page: Page): Locator {
  return page.locator('[data-e2e-table-box="true"]');
}

async function scrollLeftOf(page: Page): Promise<number> {
  return tableBox(page).evaluate((el) => el.scrollLeft);
}

async function resetBox(page: Page): Promise<void> {
  // Back to the start, once any fling a drag left behind has come to rest.
  const settled = await tableBox(page).evaluate(async (el) => {
    el.scrollIntoView({ block: "center", inline: "nearest" });
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    let still = 0;
    for (let tries = 0; tries < 120 && still < 3; tries++) {
      el.scrollLeft = 0;
      await frame();
      still = el.scrollLeft === 0 ? still + 1 : 0;
    }
    return still >= 3;
  });
  expect(settled, "the table's box comes to rest at its start").toBe(true);
}

Step("the roadmap table is wider than its own box, which scrolls sideways", async ({ page }) => {
  const read = async () => {
    const box = await markTableBox(page);
    if (box === null) return [NO_TABLE];
    const out: string[] = [];
    if (!box.marked) out.push("neither the table nor the box that holds only it scrolls sideways");
    if (box.scrollWidth <= box.clientWidth + 1) out.push(`the table runs ${box.scrollWidth}px in its ${box.clientWidth}px box, no wider`);
    // Nothing around the box takes the overflow: the Roadmap's pane does not scroll sideways.
    const pane = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="pane-scroll"]');
      return el === null ? null : { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    if (pane === null) out.push("the page draws no Roadmap pane");
    else if (pane.scrollWidth > pane.clientWidth + 1) out.push(`the Roadmap's pane runs ${pane.scrollWidth}px in ${pane.clientWidth}px`);
    // The box the steps below reach is still the one on the page.
    if (box.marked && (await tableBox(page).count()) !== 1) out.push("the box marked is off the page");
    return out;
  };
  await expect
    .poll(read, { timeout: SETTLED, message: "the table is wider than its own box, which scrolls sideways, and the pane does not" })
    .toEqual([]);
});

Step("a touch drag scrolls the roadmap table's box sideways", async ({ page }) => {
  await resetBox(page);
  const rect = await tableBox(page).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = Math.max(r.top, 0);
    const bottom = Math.min(r.bottom, window.innerHeight);
    return { x: Math.round(r.left + r.width / 2), y: Math.round((top + bottom) / 2) };
  });
  const cdp = await page.context().newCDPSession(page);
  // A finger on a touch screen, dragging right to left as a reader swipes the
  // table along: touch is turned on for this page, and the finger is the
  // browser's own touch input.
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const at = (x: number) => [{ x, y: rect.y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(rect.x) });
  for (let step = 1; step <= 12; step++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(rect.x - step * 20) });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp.detach();
  await expect.poll(() => scrollLeftOf(page), { message: "the drag moved the table along" }).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollX)).toBe(0);
});

Step("the keyboard scrolls the roadmap table's box sideways", async ({ page }) => {
  await resetBox(page);
  const focused = await tableBox(page).evaluate((el) => {
    (el as HTMLElement).focus();
    return document.activeElement === el;
  });
  expect(focused, "the table's box takes the keyboard's focus").toBe(true);
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(() => scrollLeftOf(page), { message: "the arrow keys moved the table along" }).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollX)).toBe(0);
});

Step("nothing in the roadmap table needs scrolling", async ({ page }) => {
  await expect(table(page)).toBeVisible();
  const read = () =>
    page.evaluate((selector) => {
      const tableEl = document.querySelector(selector);
      if (tableEl === null) return null;
      const parts = [
        tableEl.querySelector('[data-testid="roadmap-table-head"]'),
        ...Array.from(tableEl.querySelectorAll('[data-testid="roadmap-row"]')),
      ].filter((el): el is Element => el !== null);
      const holders = [tableEl as HTMLElement, ...Array.from(tableEl.querySelectorAll<HTMLElement>("*"))].filter((el) =>
        parts.every((part) => el.contains(part) && el !== part),
      );
      for (const row of tableEl.querySelectorAll<HTMLElement>('[data-testid="roadmap-row"]')) holders.push(row);
      return holders
        .map((el) => ({
          node: el.getAttribute("data-testid") ?? el.className,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        }))
        .filter((b) => b.scrollWidth > b.clientWidth + 1);
    }, TABLE);
  await expect
    .poll(async () => (await read()) ?? [NO_TABLE], { timeout: SETTLED, message: "boxes of the table that overflow" })
    .toEqual([]);
});

/** The columns that start at one place in the head and in every row. */
const ALIGNED = ["cr", "title", "status", "acs", "goal", "repairs"];

Step(
  "each of the columns cr, title, status, acs, goal and repairs starts at the same place in the head and in every row",
  async ({ page }) => {
    await expect(table(page)).toBeVisible();
    await expect(page.getByTestId("roadmap-row")).toHaveCount(CRS.length);
    await expect(async () => {
      const read = await page.evaluate(({ selector, columns }) => {
        const tableEl = document.querySelector(selector);
        if (tableEl === null) return null;
        const origin = tableEl.getBoundingClientRect().left;
        const startsOf = (line: Element) =>
          Object.fromEntries(
            columns.map((column) => {
              const cell = line.querySelector(`[data-column="${column}"]`);
              return [column, cell === null ? null : cell.getBoundingClientRect().left - origin];
            }),
          ) as Record<string, number | null>;
        const head = tableEl.querySelector('[data-testid="roadmap-table-head"]');
        return {
          head: head === null ? null : startsOf(head),
          rows: Array.from(tableEl.querySelectorAll('[data-testid="roadmap-row"]')).map((row) => ({
            cr: row.getAttribute("data-cr") ?? "",
            starts: startsOf(row),
            deps: row.querySelectorAll('[data-testid="roadmap-depends-chip"]').length,
            track: (row.querySelector('[data-column="track"]')?.textContent ?? "").trim(),
            cycles: row.querySelector('[data-testid="roadmap-drill-source"]') !== null,
            goal: (row.querySelector('[data-column="goal"]')?.textContent ?? "").trim().length,
            repairs: row.querySelectorAll('[data-testid="roadmap-repair"]').length,
            lifecycle: row.getAttribute("data-lifecycle"),
          })),
        };
      }, { selector: TABLE, columns: ALIGNED });
      if (read === null) throw new Error(NO_TABLE);
      const drawn = read;

      // The rows carry their variety: a dependency, a track, a cycles link, a
      // long goal, two repairs and a voided CR.
      const row = (cr: string) => drawn.rows.find((r) => r.cr === cr)!;
      expect(drawn.rows.map((r) => r.cr)).toEqual(CRS);
      expect(row(DEPENDENT).deps).toBe(1);
      expect(drawn.rows.map((r) => r.track)).toEqual(TRACKS.flatMap((lane) => lane.crs.map(() => lane.track)));
      expect(drawn.rows.filter((r) => r.cycles).map((r) => r.cr)).toEqual(OPEN.map((o) => o.cr));
      expect(row(CRS[0]!).goal).toBe(LONG_GOAL.length);
      expect(row(CRS[2]!).repairs).toBe(2);
      expect(row(VOIDED).lifecycle).toBe("VOID");

      expect(drawn.head, "the table draws its head").not.toBeNull();
      const misplaced: string[] = [];
      for (const column of ALIGNED) {
        const at = drawn.head![column];
        expect(at, `the head draws its ${column} column`).not.toBeNull();
        for (const r of drawn.rows) {
          const start = r.starts[column];
          if (start === null || start === undefined) {
            misplaced.push(`${r.cr} draws no ${column} cell`);
          } else if (Math.abs(start - at!) > 2) {
            misplaced.push(`${r.cr}'s ${column} starts at ${start.toFixed(1)}, the head's at ${at!.toFixed(1)}`);
          }
        }
      }
      expect(misplaced, "every row's columns start where the head's do").toEqual([]);
    }).toPass({ timeout: SETTLED });
  },
);

Step("each roadmap row's status stays in sight beside its long goal", async ({ page }) => {
  await expect(async () => {
    const read = await page.evaluate((selector) => {
      const tableEl = document.querySelector(selector);
      if (tableEl === null) return null;
      const box = tableEl.getBoundingClientRect();
      return Array.from(tableEl.querySelectorAll<HTMLElement>('[data-testid="roadmap-row"]')).map((row) => {
        const badge = row.querySelector('[data-testid="roadmap-status-badge"]');
        const goal = row.querySelector('[data-column="goal"]');
        const b = badge?.getBoundingClientRect();
        return {
          cr: row.getAttribute("data-cr"),
          badge: b === undefined ? null : { left: b.left, right: b.right, width: b.width },
          goal: (goal?.textContent ?? "").trim().length,
          box: { left: box.left, right: Math.min(box.right, window.innerWidth) },
        };
      });
    }, TABLE);
    if (read === null) throw new Error(NO_TABLE);
    const seen = read;
    expect(seen.map((s) => s.cr)).toEqual(CRS);
    // The long goals are there in full.
    expect(seen.find((s) => s.cr === CRS[0])!.goal).toBe(LONG_GOAL.length);
    for (const row of seen) {
      expect(row.badge, `${row.cr} draws its status`).not.toBeNull();
      expect(row.badge!.width, `${row.cr}'s status has a width`).toBeGreaterThan(0);
      expect(row.badge!.left, `${row.cr}'s status starts inside the table`).toBeGreaterThanOrEqual(row.box.left - 1);
      expect(row.badge!.right, `${row.cr}'s status ends inside the table, in sight`).toBeLessThanOrEqual(row.box.right + 1);
    }
  }).toPass({ timeout: SETTLED });
});
