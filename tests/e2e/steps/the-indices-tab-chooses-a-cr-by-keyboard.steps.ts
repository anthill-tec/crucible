// Steps for the-indices-tab-chooses-a-cr-by-keyboard.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered") and
// pane-scroll.steps.ts ("the viewport is …").
//
// The Indices tab's parts are read by the `data-testid`s the page draws (the
// contract in tests/helpers/indices-tab-board.ts's header):
// `indices-scope-chip` (`data-scope-kind` "cr"), `indices-scope-filter`, and
// each `indices-scope-option` (`data-value` the CR). A CR is reached by
// keyboard when the focus is on its option, or when the focused element names
// it as its active descendant (`aria-activedescendant`); either way only keys
// move it there, never a click.
import { expect, type Page, type Request } from "@playwright/test";
import { Step } from "./world.ts";

const RELEASE = "0.5.0";
const LIVE = "CR-RDK-2";
/** Filed in order: two live, one superseded by the live one that wraps, one voided; three titles hold "wraps". */
const FILINGS = [
  { cr: "CR-RDK-1", title: "the burndown reads its points" },
  { cr: LIVE, title: "a goal wraps in its cell" },
  { cr: "CR-RDK-3", title: "an older goal that wraps" },
  { cr: "CR-RDK-4", title: "a title that wraps nothing now" },
];

/** The activity reads the page made for a CR, by the CR they asked. */
function crReadsOf(world: Record<string, unknown>): string[] {
  return (world.indicesCrReads as string[] | undefined) ?? [];
}

Step("its release holds live, voided and superseded CRs whose titles share a word", async ({ request, world }) => {
  const projectKey = world.projectKey as string;
  const agentId = "rdk-orchestrator";
  const registered = await request.post("/api/v2/agents/register", {
    data: { projectKey, agentId, message: "files the keyboard chip's CRs", status: "online", role: "ORCHESTRATOR" },
  });
  expect(registered.ok()).toBe(true);
  const proposal = await request.post(`/api/v2/projects/${projectKey}/release-proposals`, {
    data: { label: RELEASE, agentId, targetAt: 1_798_675_200 },
  });
  expect(proposal.ok()).toBe(true);
  for (const filing of FILINGS) {
    const res = await request.post(`/api/v2/projects/${projectKey}/queue/plan`, {
      data: { agentId, release: RELEASE, wave: "1", points: 2, ...filing },
    });
    expect(res.ok(), `${filing.cr} is filed: ${await res.text()}`).toBe(true);
  }
  const superseded = await request.post(`/api/v2/projects/${projectKey}/queue/CR-RDK-3/supersede`, { data: { agentId, by: LIVE } });
  expect(superseded.ok(), await superseded.text()).toBe(true);
  const voided = await request.post(`/api/v2/projects/${projectKey}/queue/CR-RDK-4/void`, {
    data: { agentId, reason: "the work is no longer wanted" },
  });
  expect(voided.ok(), await voided.text()).toBe(true);

  const res = await request.get(`/api/v2/projects/${projectKey}/queue`);
  const body = (await res.json()) as { entries: { cr: string; lifecycle?: { state?: string } }[] };
  expect(body.entries.map((e) => [e.cr, e.lifecycle?.state ?? null])).toEqual([
    ["CR-RDK-1", null],
    [LIVE, null],
    ["CR-RDK-3", "SUPERSEDED"],
    ["CR-RDK-4", "VOID"],
  ]);
});

Step("I open the Indices tab's address for that project", async ({ page, world }) => {
  const reads: string[] = [];
  world.indicesCrReads = reads;
  page.on("request", (req: Request) => {
    const url = new URL(req.url());
    if (!url.pathname.endsWith("/analytics/activity")) return;
    const cr = url.searchParams.get("cr");
    if (cr !== null) reads.push(cr);
  });
  await page.goto(`/p/${world.projectKey as string}/roadmap/analytics/indices`);
  world.activeTab = "Analytics";
  await expect(page.getByTestId("indices-pane")).toBeVisible();
});

async function isFocused(page: Page, testid: string): Promise<boolean> {
  return page.evaluate((id) => document.activeElement?.getAttribute("data-testid") === id, testid);
}

Step("I open the CR chip and type {string} into its filter by keyboard", async ({ page }, text: string) => {
  const chip = page.locator('[data-testid="indices-scope-chip"][data-scope-kind="cr"]');
  await expect(chip).toBeVisible();
  await chip.focus();
  await page.keyboard.press("Enter");
  const filter = page.getByTestId("indices-scope-filter");
  await expect(filter, "the open CR chip shows its filter").toBeVisible();
  for (let i = 0; i < 6 && !(await isFocused(page, "indices-scope-filter")); i++) await page.keyboard.press("Tab");
  expect(await isFocused(page, "indices-scope-filter"), "the keyboard reaches the filter").toBe(true);
  await page.keyboard.type(text);
});

function crOptions(page: Page) {
  return page.locator('[data-testid="indices-scope-option"][data-scope-kind="cr"]');
}

Step(
  "the CR chip offers the one live CR whose title holds {string}, and nothing has been read for a CR",
  async ({ page, world }, _text: string) => {
    await expect(crOptions(page)).toHaveCount(1);
    await expect(crOptions(page).first()).toHaveAttribute("data-value", LIVE);
    expect(crReadsOf(world), "typing reads nothing").toEqual([]);
  },
);

/** The CR the keyboard is on: the focused option's, or the one the focused element names as active. */
async function reached(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const focused = document.activeElement;
    const active = focused?.getAttribute("aria-activedescendant");
    const on = active ? document.getElementById(active) : focused;
    return on?.getAttribute("data-testid") === "indices-scope-option" ? on.getAttribute("data-value") : null;
  });
}

Step("I reach that CR by keyboard and press Enter", async ({ page }) => {
  for (let i = 0; i < 4 && (await reached(page)) === null; i++) await page.keyboard.press("ArrowDown");
  for (let i = 0; i < 6 && (await reached(page)) === null; i++) await page.keyboard.press("Tab");
  expect(await reached(page), "the keyboard reaches the CR offered").toBe(LIVE);
  await page.keyboard.press("Enter");
});

Step("the Indices tab reads that CR once and its chip names it", async ({ page, world }) => {
  await expect.poll(() => crReadsOf(world), { message: "the chosen CR is read" }).toEqual([LIVE]);
  const chip = page.locator('[data-testid="indices-scope-chip"][data-scope-kind="cr"]');
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(chip).toContainText(LIVE);
  await expect(page.getByTestId("indices-pane")).toBeVisible();
  expect(crReadsOf(world)).toEqual([LIVE]);
});
