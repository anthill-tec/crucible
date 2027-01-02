// Steps for a-goals-card-stands-whole-beside-its-goal.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// agent-card-cuts-no-word.steps.ts ("the page draws its mono font with …"),
// pane-scroll.steps.ts ("the viewport is …", "the page body does not scroll
// horizontally"), navigation.steps.ts ("I open the workspace for that
// project"), workflow.steps.ts ("I click the … workspace tab"),
// mobile-viewport.steps.ts ("I tap the roadmap release band") and
// the-indices-tab-keeps-long-names-inside-a-narrow-page.steps.ts ("I open the
// Indices tab").
//
// The parts are read by the `data-testid`s the page draws (the contract in
// tests/helpers/goal-card.ts's header): `goal-button` (`data-goal`) and the
// open `goal-card`; the table's `roadmap-table`, `roadmap-row` (`data-cr`) and
// its `[data-column]` cells; *Work by goal* is the `indices-index` whose
// `data-index` is "workByGoal". What is measured is what the page draws.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

const RELEASE = "0.7.0";
const AGENT = "goal-card-orchestrator";

/** The longest promise (200 code points) and what is under it (400), in words that wrap. */
const LONG_PROMISE = `${"a promise that runs long ".repeat(8)}`.slice(0, 200);
const LONG_UNDER = `${"what belongs under it runs longer still ".repeat(10)}`.slice(0, 400);

const GOALS = [
  { goal: "at-a-glance", promise: "You see where things stand without asking an agent.", under: "For facts that are on record but hard to see." },
  { goal: "truth", promise: "What the board says is true.", under: "For a figure that was wrong, or two pages that disagreed." },
  { goal: "the-longest-goal", promise: LONG_PROMISE, under: LONG_UNDER },
];

/** The release's CRs, in the table's order: the first and the last row each name a goal. */
const FILINGS = [
  { cr: "CR-GCB-1", title: "the first row's work", goal: "at-a-glance", points: 5 },
  { cr: "CR-GCB-2", title: "a second piece of work", goal: "truth", points: 3 },
  { cr: "CR-GCB-3", title: "a third piece of work", goal: "at-a-glance", points: 2 },
  { cr: "CR-GCB-4", title: "a piece of work with no goal", points: 1 },
  { cr: "CR-GCB-5", title: "the last row's work", goal: "the-longest-goal", points: 8 },
];
const FIRST = "CR-GCB-1";
const LAST = "CR-GCB-5";

Step(
  "its release holds CRs whose goals are registered, the last row's with the longest promise and what is under it",
  async ({ request, world }) => {
    const projectKey = world.projectKey as string;
    const registered = await request.post("/api/v2/agents/register", {
      data: { projectKey, agentId: AGENT, message: "files the goals' CRs", status: "online", role: "ORCHESTRATOR" },
    });
    expect(registered.ok()).toBe(true);
    const proposal = await request.post(`/api/v2/projects/${projectKey}/release-proposals`, {
      data: { label: RELEASE, agentId: AGENT, targetAt: 1_798_675_200 },
    });
    expect(proposal.ok()).toBe(true);
    for (const filing of FILINGS) {
      const res = await request.post(`/api/v2/projects/${projectKey}/queue/plan`, {
        data: { agentId: AGENT, release: RELEASE, wave: "1", ...filing },
      });
      expect(res.ok(), `${filing.cr} is filed: ${await res.text()}`).toBe(true);
    }
    for (const goal of GOALS) {
      const res = await request.post(`/api/v2/projects/${projectKey}/goals`, { data: { agentId: AGENT, ...goal } });
      expect(res.ok(), `${goal.goal} is registered: ${await res.text()}`).toBe(true);
    }
    const read = await request.get(`/api/v2/projects/${projectKey}/goals`);
    const body = (await read.json()) as { goals: { id: string; promise?: string }[] };
    expect(body.goals.map((g) => g.id)).toEqual(GOALS.map((g) => g.goal));
    expect([...(body.goals[2]!.promise ?? "")].length).toBe(200);
  },
);

// ── reading the page ─────────────────────────────────────────────────────

const SETTLED = 10_000;

function goalOnRow(page: Page, cr: string): Locator {
  return page.locator(`[data-testid="roadmap-row"][data-cr="${cr}"] [data-column="goal"] [data-testid="goal-button"]`);
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface CardPlace {
  card: Box | null;
  button: Box | null;
  window: { width: number; height: number };
  table: Box | null;
  scrolls: { scrollHeight: number; clientHeight: number; overflowY: string } | null;
  /** The topmost element at the card's centre is the card or inside it. */
  onTop: boolean;
}

/** Where the open card stands, beside the goal `button` stands at. */
async function cardPlace(page: Page, button: Locator): Promise<CardPlace> {
  const buttonBox = await button.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  });
  return page.evaluate((b) => {
    const box = (el: Element | null) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const cards = document.querySelectorAll<HTMLElement>('[data-testid="goal-card"]');
    const card = cards.length === 1 ? cards[0]! : null;
    const cardBox = box(card);
    let onTop = false;
    if (card !== null && cardBox !== null) {
      const hit = document.elementFromPoint(cardBox.left + cardBox.width / 2, cardBox.top + cardBox.height / 2);
      onTop = hit !== null && card.contains(hit);
    }
    return {
      card: cardBox,
      button: b,
      window: { width: window.innerWidth, height: window.innerHeight },
      table: box(document.querySelector('[data-testid="roadmap-table"]')),
      scrolls:
        card === null
          ? null
          : { scrollHeight: card.scrollHeight, clientHeight: card.clientHeight, overflowY: getComputedStyle(card).overflowY },
      onTop,
    };
  }, buttonBox);
}

/** What is wrong with where the card stands: none, when it is whole within the window and on top. */
function misplaced(place: CardPlace): string[] {
  const out: string[] = [];
  const c = place.card;
  if (c === null) return ["no card is open"];
  if (c.left < 0 || c.top < 0 || c.right > place.window.width + 0.5 || c.bottom > place.window.height + 0.5) {
    out.push(`the card ${JSON.stringify(c)} runs out of the ${place.window.width}x${place.window.height} window`);
  }
  if (c.height > place.window.height / 2 + 0.5) out.push(`the card is ${c.height}px tall, more than half the window`);
  if (place.scrolls !== null && place.scrolls.scrollHeight > place.scrolls.clientHeight + 1 && !/auto|scroll/.test(place.scrolls.overflowY)) {
    out.push(`the card holds ${place.scrolls.scrollHeight}px in ${place.scrolls.clientHeight}px and does not scroll`);
  }
  if (!place.onTop) out.push("the card is under something else on the page");
  const b = place.button;
  if (b !== null && c.top < b.bottom - 0.5 && c.bottom > b.top + 0.5 && c.left < b.right - 0.5 && c.right > b.left + 0.5) {
    out.push("the card lies over its own goal");
  }
  return out;
}

async function openGoal(page: Page, button: Locator): Promise<void> {
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await expect(page.getByTestId("goal-card")).toHaveCount(1);
  await expect(button).toHaveAttribute("aria-expanded", "true");
}

async function closeCards(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("goal-card")).toHaveCount(0);
}

// ── the desktop ──────────────────────────────────────────────────────────

Step("each goal in the Roadmap's table is underlined with dots", async ({ page }) => {
  await expect(page.getByTestId("roadmap-row")).toHaveCount(FILINGS.length);
  const buttons = page.locator('[data-testid="roadmap-table"] [data-testid="goal-button"]');
  await expect(buttons).toHaveCount(FILINGS.filter((f) => f.goal !== undefined).length);
  const lines = await buttons.evaluateAll((els) =>
    els.map((el) => {
      const s = getComputedStyle(el);
      const dotted = (s.textDecorationLine.includes("underline") && s.textDecorationStyle === "dotted") || s.borderBottomStyle === "dotted";
      return { goal: el.getAttribute("data-goal"), dotted };
    }),
  );
  expect(lines.filter((l) => !l.dotted)).toEqual([]);
});

Step(
  "the card of the goal on the table's last row stands whole within the window, over the table, no taller than half the window",
  async ({ page }) => {
    const button = goalOnRow(page, LAST);
    await openGoal(page, button);
    await expect.poll(async () => misplaced(await cardPlace(page, button)), { timeout: SETTLED }).toEqual([]);
    await closeCards(page);
  },
);

Step("the card of the goal on the table's first row stands below it, whole within the window", async ({ page }) => {
  const button = goalOnRow(page, FIRST);
  await openGoal(page, button);
  const read = async () => {
    const place = await cardPlace(page, button);
    const out = misplaced(place);
    if (place.card !== null && place.button !== null && place.card.top < place.button.bottom - 0.5) {
      out.push(`the card's top ${place.card.top} is above its goal's foot ${place.button.bottom}, with room below`);
    }
    return out;
  };
  await expect.poll(read, { timeout: SETTLED }).toEqual([]);
  await closeCards(page);
});

/** Every row's and cell's box, and the page's scroll sizes: what opening a card must not move. */
async function layout(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('[data-testid="roadmap-row"], [data-testid="roadmap-row"] [data-column]'))) {
      const r = el.getBoundingClientRect();
      out.push(`${el.getAttribute("data-cr") ?? el.getAttribute("data-column")}: ${r.left.toFixed(1)},${r.top.toFixed(1)} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
    }
    const pane = document.querySelector('[data-testid="pane-scroll"]');
    out.push(`page ${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight}`);
    if (pane !== null) out.push(`pane ${pane.scrollWidth}x${pane.scrollHeight}`);
    return out;
  });
}

Step("opening a goal's card moves nothing on the page", async ({ page }) => {
  for (const cr of [FIRST, LAST]) {
    const button = goalOnRow(page, cr);
    await button.scrollIntoViewIfNeeded();
    const before = await layout(page);
    await openGoal(page, button);
    expect(await layout(page), `opening ${cr}'s goal moves nothing`).toEqual(before);
    await closeCards(page);
  }
});

Step("an open goal and its card are framed in orange", async ({ page }) => {
  const button = goalOnRow(page, FIRST);
  const closedBorder = await button.evaluate((el) => getComputedStyle(el).borderTopColor);
  await openGoal(page, button);
  const colours = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--ember)";
    document.body.appendChild(probe);
    const orange = getComputedStyle(probe).color;
    probe.remove();
    const open = document.querySelector<HTMLElement>('[data-testid="goal-button"][aria-expanded="true"]');
    const card = document.querySelector<HTMLElement>('[data-testid="goal-card"]');
    const sides = (el: HTMLElement | null) => {
      if (el === null) return null;
      const s = getComputedStyle(el);
      return {
        colours: [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor],
        widths: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map((w) => parseFloat(w)),
      };
    };
    return { orange, button: sides(open), card: sides(card) };
  });
  expect(colours.orange).not.toBe("");
  for (const part of ["button", "card"] as const) {
    const sides = colours[part];
    expect(sides, `the open ${part} is drawn`).not.toBeNull();
    expect({ part, colours: sides!.colours }).toEqual({ part, colours: [colours.orange, colours.orange, colours.orange, colours.orange] });
    expect(sides!.widths.every((w) => w > 0), `the open ${part}'s frame is drawn on all four sides`).toBe(true);
  }
  expect(closedBorder, "the goal is framed in orange only while open").not.toBe(colours.orange);
  await closeCards(page);
});

// ── the phone ────────────────────────────────────────────────────────────

Step("the Roadmap's cards name no goal", async ({ page }) => {
  await expect(page.getByTestId("roadmap-cr-card")).toHaveCount(FILINGS.length);
  await expect(page.locator('[data-testid="roadmap-cr-card"] [data-testid="goal-button"]')).toHaveCount(0);
  const shown = await page
    .locator('[data-testid="roadmap-cr-card"]')
    .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).innerText));
  for (const goal of GOALS) expect(shown.some((text) => text.includes(goal.goal)), `a card names ${goal.goal}`).toBe(false);
});

Step("the card of each goal of Work by goal stands whole within the window, no taller than half the window", async ({ page }) => {
  const index = page.locator('[data-testid="indices-index"][data-index="workByGoal"]');
  await expect(index).toBeVisible();
  const buttons = index.locator('[data-testid="goal-button"]');
  await expect(buttons).toHaveCount(GOALS.length);
  for (const goal of GOALS) {
    const button = index.locator(`[data-testid="goal-button"][data-goal="${goal.goal}"]`);
    await openGoal(page, button);
    await expect
      .poll(async () => misplaced(await cardPlace(page, button)).filter((m) => m !== "the card lies over its own goal"), { timeout: SETTLED })
      .toEqual([]);
    await closeCards(page);
  }
});
