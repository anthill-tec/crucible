// Steps for workflow-cycle-keeps-its-sessions.feature: a cycle in Workflow's
// Now pane lists its sessions, and its CR its own work, and a long reported
// name stays inside the pane at the desktop band's narrowest.
//
// Reuses seeding.steps.ts (the project and the agent), workflow.steps.ts (the
// plan and its cycle's activation), pane-scroll.steps.ts ("the viewport is
// …") and navigation.steps.ts ("I open the workspace for that project": an
// open plan lands on Workflow). The sessions start and end through the
// board's own session routes.
//
// The parts are read by the `data-testid`s the page draws: `cycle-row` (with
// `data-cycle-id`), `cr-sessions` (with `data-cr`), and `session-line` (with
// `data-session-id`), whose `session-line-model` and `session-line-verdict`
// are its model and verdict.
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { Step } from "./world.ts";

/** Unbroken names far longer than the Now pane is wide. */
const LONG_MODEL = `opus-${"verylongmodelname".repeat(8)}-20261219`;
const LONG_VERDICT = `CHANGES-NEEDED-${"becausetheacceptancecriterion".repeat(5)}`;

interface Box {
  left: number;
  right: number;
  width: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  });
}

async function startSession(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<string> {
  const start = await request.post("/api/v2/sessions/start", { data });
  expect(start.status(), await start.text()).toBe(201);
  return ((await start.json()) as { session: string }).session;
}

function cycleRow(page: Page, cycleId: number): Locator {
  return page.getByTestId("workflow-now").locator(`[data-testid="cycle-row"][data-cycle-id="${cycleId}"]`);
}

function lineIn(scope: Locator, sessionId: string): Locator {
  return scope.locator(`[data-testid="session-line"][data-session-id="${sessionId}"]`);
}

Step(
  "agent {string} has a session on that cycle, ended with a verdict, whose model and verdict are long unbroken names",
  async ({ request, world }, agentId: string) => {
    const projectKey = world.projectKey as string;
    const session = await startSession(request, {
      projectKey,
      agentId,
      role: "RED",
      model: LONG_MODEL,
      billing: "pay-per-token",
      cycleId: world.cycleId as number,
      cr: world.cr as string,
      spend: { tokens: { input: 150_000, output: 29_000 }, contextTokens: 3_100, costUsd: 1.84 },
    });
    const end = await request.post("/api/v2/sessions/end", {
      data: { projectKey, session, endState: "done", verdict: LONG_VERDICT },
    });
    expect(end.status(), await end.text()).toBe(200);
    world.cycleSessionId = session;
  },
);

Step(
  "agent {string} has a session on that plan's cr and no cycle, whose model is a long unbroken name",
  async ({ request, world }, agentId: string) => {
    world.crSessionId = await startSession(request, {
      projectKey: world.projectKey as string,
      agentId,
      role: "ORCHESTRATOR",
      model: LONG_MODEL,
      cr: world.cr as string,
    });
  },
);

Step("the active cycle's row lists that session, its long model and its verdict", async ({ page, world }) => {
  const row = cycleRow(page, world.cycleId as number);
  await expect(row).toBeVisible();
  const line = lineIn(row, world.cycleSessionId as string);
  await expect(line).toHaveCount(1);
  await expect(line.getByTestId("session-line-model")).toHaveText(LONG_MODEL);
  await expect(line.getByTestId("session-line-verdict")).toHaveText(LONG_VERDICT);
  await expect(row.getByTestId("session-line")).toHaveCount(1);
});

Step("the cr's own work lists that session above the cycle", async ({ page, world }) => {
  const block = page.getByTestId("workflow-now").locator(`[data-testid="cr-sessions"][data-cr="${world.cr as string}"]`);
  await expect(block).toHaveCount(1);
  const line = lineIn(block, world.crSessionId as string);
  await expect(line).toHaveCount(1);
  await expect(line.getByTestId("session-line-model")).toHaveText(LONG_MODEL);
  const above = await block.evaluate(
    (el, cycleId) => {
      const row = document.querySelector(`[data-testid="cycle-row"][data-cycle-id="${cycleId}"]`);
      return row !== null && (el.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    },
    world.cycleId as number,
  );
  expect(above, "the CR's own work is above its cycle").toBe(true);
});

Step(
  "both lines are drawn inside the Now pane, which does not scroll sideways, and the page does not scroll sideways",
  async ({ page, world }) => {
    const band = page.getByTestId("workflow-now-band");
    await expect(band).toBeVisible();
    const b = await boxOf(band);
    for (const id of [world.cycleSessionId as string, world.crSessionId as string]) {
      const line = lineIn(band, id);
      await expect(line).toBeVisible();
      const l = await boxOf(line);
      expect.soft(l.left, `session ${id}'s line starts inside the Now pane`).toBeGreaterThanOrEqual(b.left - 0.5);
      expect.soft(l.right, `session ${id}'s line ends inside the Now pane`).toBeLessThanOrEqual(b.right + 0.5);
    }
    const scroller = page.locator('[data-testid="pane-scroll"]').filter({ has: band });
    await expect(scroller).toHaveCount(1);
    const pane = await scroller.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect.soft(pane.scrollWidth, "the Workflow pane does not scroll sideways").toBeLessThanOrEqual(pane.clientWidth);
    const doc = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect.soft(doc.scrollWidth, "the page does not scroll sideways").toBeLessThanOrEqual(doc.clientWidth);
  },
);
