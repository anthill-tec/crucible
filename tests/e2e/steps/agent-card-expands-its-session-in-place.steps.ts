// Steps for agent-card-expands-its-session-in-place.feature: an agent's card
// shows its session compact, and ▾ expands it in place, inside the card and
// the Project pane, at the desktop band's narrowest.
//
// Reuses seeding.steps.ts (the project and the agent), pane-scroll.steps.ts
// ("the viewport is …") and navigation.steps.ts ("I open the workspace for
// that project"). The session starts through the board's own session-start
// route; its state through the session-state route.
//
// The card's parts are read by the `data-testid`s the page draws:
// `agent-session` (with `data-session-id`), `session-toggle` (its
// `aria-expanded`) and `session-detail`, the expanded session.
import { expect, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

/** Unbroken names far longer than the Project pane is wide. */
const LONG_MODEL = `opus-${"verylongmodelname".repeat(6)}-20261219`;
const LONG_HARNESS = `claude-code-${"harnessbuild".repeat(6)}`;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

function cardOf(page: Page, agentId: string): Locator {
  return page
    .locator('[data-testid="project-pane"] [data-testid="agent-row"]')
    .filter({ has: page.locator(".app-agent-id", { hasText: agentId }) });
}

async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  });
}

function toggleOf(card: Locator): Locator {
  return card.locator('[data-testid="session-toggle"]');
}

Step(
  "agent {string} has started a live session whose model and harness are long unbroken names",
  async ({ request, world }, agentId: string) => {
    const projectKey = world.projectKey as string;
    const start = await request.post("/api/v2/sessions/start", {
      data: {
        projectKey,
        agentId,
        role: "GREEN",
        harness: LONG_HARNESS,
        provider: "anthropic",
        model: LONG_MODEL,
        effort: "high",
        billing: "pay-per-token",
        cap: { costUsd: 4 },
        plan: "max-20x",
        spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
      },
    });
    expect(start.status(), await start.text()).toBe(201);
    const body = (await start.json()) as { session: string };
    world.sessionId = body.session;
    world.sessionAgentId = agentId;
    const state = await request.post("/api/v2/sessions/state", {
      data: { projectKey, agentId, state: "working" },
    });
    expect(state.status(), await state.text()).toBe(200);
  },
);

Step(
  "the card of agent {string} shows that session, collapsed",
  async ({ page, world }, agentId: string) => {
    const card = cardOf(page, agentId);
    await expect(card).toHaveCount(1);
    const session = card.locator('[data-testid="agent-session"]');
    await expect(session).toHaveCount(1);
    await expect(session).toHaveAttribute("data-session-id", world.sessionId as string);
    await expect(toggleOf(card)).toHaveCount(1);
    await expect(toggleOf(card)).toHaveAttribute("aria-expanded", "false");
    await expect(card.locator('[data-testid="session-detail"]:visible')).toHaveCount(0);
    world.compactCardBox = await boxOf(card);
    world.paneBox = await boxOf(page.locator('[data-testid="project-pane"]'));
  },
);

Step("I focus that card's session toggle and press {string}", async ({ page, world }, key: string) => {
  const toggle = toggleOf(cardOf(page, world.sessionAgentId as string));
  await toggle.focus();
  // The toggle takes the keyboard's focus itself.
  await expect(toggle).toBeFocused();
  await page.keyboard.press(key);
});

Step("I press {string} on that card's session toggle", async ({ page, world }, key: string) => {
  const toggle = toggleOf(cardOf(page, world.sessionAgentId as string));
  await expect(toggle).toBeFocused();
  await page.keyboard.press(key);
});

Step("that card's session toggle says it is expanded", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  await expect(toggleOf(card)).toHaveAttribute("aria-expanded", "true");
  await expect(card.locator('[data-testid="session-detail"]:visible')).toHaveCount(1);
});

Step("that card's session toggle says it is collapsed", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  await expect(toggleOf(card)).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator('[data-testid="session-detail"]:visible')).toHaveCount(0);
});

Step("that card's expanded session is drawn inside the card", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  const detail = card.locator('[data-testid="session-detail"]');
  await expect(detail).toBeVisible();
  // The long names are in the expanded session.
  await expect(detail).toContainText(LONG_HARNESS);
  const c = await boxOf(card);
  const d = await boxOf(detail);
  expect.soft(d.left, "the expanded session starts inside the card").toBeGreaterThanOrEqual(c.left - 0.5);
  expect.soft(d.right, "the expanded session ends inside the card").toBeLessThanOrEqual(c.right + 0.5);
  expect.soft(d.top).toBeGreaterThanOrEqual(c.top - 0.5);
  expect.soft(d.bottom).toBeLessThanOrEqual(c.bottom + 0.5);
  // Expanded in place: the card grew down, and kept its width.
  const before = world.compactCardBox as Box;
  expect.soft(c.height, "the expanded card is taller than the compact one").toBeGreaterThan(before.height);
  expect.soft(Math.abs(c.width - before.width), "the card kept its width").toBeLessThanOrEqual(0.5);
  expect.soft(Math.abs(c.left - before.left), "the card kept its place").toBeLessThanOrEqual(0.5);
});

Step(
  "the card is drawn inside the Project pane, which is no wider than before and does not scroll sideways",
  async ({ page, world }) => {
    const card = cardOf(page, world.sessionAgentId as string);
    const pane = page.locator('[data-testid="project-pane"]');
    const c = await boxOf(card);
    const p = await boxOf(pane);
    const before = world.paneBox as Box;
    expect.soft(Math.abs(p.width - before.width), "the pane is as wide as before the card expanded").toBeLessThanOrEqual(0.5);
    expect.soft(c.left).toBeGreaterThanOrEqual(p.left - 0.5);
    expect.soft(c.right, "the card ends inside the pane").toBeLessThanOrEqual(p.right + 0.5);
    const scroll = await pane.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect.soft(scroll.scrollWidth, "the pane does not scroll sideways").toBeLessThanOrEqual(scroll.clientWidth);
    const doc = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect.soft(doc.scrollWidth, "the page does not scroll sideways").toBeLessThanOrEqual(doc.clientWidth);
  },
);

Step("that card is as tall as it was before it expanded", async ({ page, world }) => {
  const card = cardOf(page, world.sessionAgentId as string);
  const c = await boxOf(card);
  const before = world.compactCardBox as Box;
  expect(Math.abs(c.height - before.height), "the collapsed card is its compact height again").toBeLessThanOrEqual(0.5);
});
