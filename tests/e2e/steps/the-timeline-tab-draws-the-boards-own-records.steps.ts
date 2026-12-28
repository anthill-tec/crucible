// Steps for the-timeline-tab-draws-the-boards-own-records.feature.
//
// Reuses seeding.steps.ts ("a project named … is registered"),
// pane-scroll.steps.ts ("the viewport is …") and
// the-timeline-tab-makes-room-for-its-words.steps.ts ("I turn the Timeline's
// events on").
//
// NO STAND-IN: unlike the Timeline's other features (timeline-tab-page.ts says
// why they answer the reads themselves), nothing here routes the timeline's
// reads. Every record is filed through the board's own routes, at the board's
// own time, and every time a mark is checked against comes from the board's
// other reads: a session's from its by-id read, a run's from its event read, a
// cycle's start and a plan's close from the plans read, an event's from the
// orchestrator-events read. The page's clock is the board's.
//
// A lost agent: the project takes a silent agent for lost after 200 ms. The
// VERIFY session reports once, then nothing; the step waits, by polling the
// board's own read of it, until the board takes it for lost.
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Step } from "./world.ts";
import { JUNIT_3CASE_1FAIL, closePlan, filePlan, ingestJunit, transitionCycle } from "./harness.ts";
import { fileQueue } from "./timeline-tab-page.ts";

const RELEASE = "0.8.0";
const WAVE = "1";
const CR = "CR-TLR-1";
const LOST_AFTER_MS = 200;

interface OwnRecords {
  orchestrator: string;
  orchSession: string;
  redSession: string;
  greenSession: string;
  verifySession: string;
  runId: string;
  planId: number;
  cycleId: number;
  eventId: string;
}

async function startSession(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const start = await request.post("/api/v2/sessions/start", { data });
  expect(start.status(), `session start: ${await start.text()}`).toBe(201);
  return ((await start.json()) as { session: string }).session;
}

async function endSession(request: APIRequestContext, projectKey: string, session: string): Promise<void> {
  const res = await request.post("/api/v2/sessions/end", { data: { projectKey, session, endState: "done" } });
  expect(res.ok(), `session end: ${await res.text()}`).toBe(true);
}

async function reportSpend(request: APIRequestContext, projectKey: string, session: string, costUsd: number): Promise<void> {
  const res = await request.post("/api/v2/sessions/spend", { data: { projectKey, session, spend: { costUsd } } });
  expect(res.ok(), `spend: ${await res.text()}`).toBe(true);
}

interface SessionRead {
  startedAt: number;
  endedAt?: number;
  status: string;
  lastSeen: number;
  role: string;
}

async function sessionRead(request: APIRequestContext, projectKey: string, session: string): Promise<SessionRead> {
  const res = await request.get(`/api/v2/projects/${projectKey}/sessions/${encodeURIComponent(session)}`);
  expect(res.ok(), `session read: ${await res.text()}`).toBe(true);
  return ((await res.json()) as { session: SessionRead }).session;
}

Step(
  "the board holds a CR's records, filed through its own routes, with a lost VERIFY agent",
  async ({ request, world }) => {
    const projectKey = world.projectKey as string;
    const liveness = await request.patch(`/api/v2/projects/${projectKey}`, {
      data: { liveness: { t1_ms: LOST_AFTER_MS / 2, t2_ms: LOST_AFTER_MS, t3_ms: 3_600_000 } },
    });
    expect(liveness.ok(), `liveness: ${await liveness.text()}`).toBe(true);
    await fileQueue(request, projectKey, RELEASE, WAVE, [[CR, "the work the board holds"]]);
    // fileQueue's orchestrator: registered with role ORCHESTRATOR.
    const orchestrator = `${projectKey}-orchestrator`.slice(0, 60);
    const plan = await filePlan(request, projectKey, CR, ["the work"], WAVE);
    const cycleId = plan.cycles[0]!.id;
    await transitionCycle(request, projectKey, plan.planId, cycleId, "active");

    const orchSession = await startSession(request, { projectKey, agentId: orchestrator, role: "ORCHESTRATOR", actor: "orchestrator" });
    const verifySession = await startSession(request, { projectKey, agentId: "verify-tlr", role: "VERIFY", cr: CR, dispatchedBy: orchestrator });
    await reportSpend(request, projectKey, verifySession, 0.2);

    const redSession = await startSession(request, { projectKey, agentId: "red-tlr", role: "RED", cycleId, dispatchedBy: orchestrator });
    const run = await ingestJunit(request, projectKey, "red-tlr", JUNIT_3CASE_1FAIL);
    await endSession(request, projectKey, redSession);

    const greenSession = await startSession(request, { projectKey, agentId: "green-tlr", role: "GREEN", cycleId, dispatchedBy: orchestrator });
    await reportSpend(request, projectKey, greenSession, 0.4);
    await endSession(request, projectKey, greenSession);

    const posted = await request.post("/api/v2/orchestrator-events", {
      data: { projectKey, type: "ruling-asked", reporter: orchestrator, text: "which suite holds the gate", cr: CR },
    });
    expect(posted.status(), `event: ${await posted.text()}`).toBe(201);
    const eventId = String(((await posted.json()) as { id: unknown }).id);

    await transitionCycle(request, projectKey, plan.planId, cycleId, "done");
    await closePlan(request, projectKey, plan.planId, "abc1234");

    await expect
      .poll(async () => (await sessionRead(request, projectKey, verifySession)).status, {
        message: "the board takes the silent VERIFY agent for lost",
        timeout: 10_000,
      })
      .toBe("abandoned");
    const records: OwnRecords = { orchestrator, orchSession, redSession, greenSession, verifySession, runId: run.event, planId: plan.planId, cycleId, eventId };
    world.ownRecords = records;
  },
);

Step("I open the Timeline's address for that project on the board's own clock", async ({ page, world }) => {
  await page.goto(`/p/${world.projectKey as string}/timeline`);
  world.activeTab = "Timeline";
  await expect(page.getByTestId("timeline-view")).toBeVisible();
});

Step("I fit the timeline to that CR", async ({ page }) => {
  const chip = page.locator('[data-testid="timeline-scope-chip"][data-scope-kind="cr"]');
  await expect(chip).toBeVisible();
  await chip.click();
  const option = page.locator(`[data-testid="timeline-scope-option"][data-scope-kind="cr"][data-value="${CR}"]`);
  await expect(option).toHaveCount(1);
  await option.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
});

interface Drawn {
  found: number;
  lane: string | null;
  attrs: Record<string, string>;
}

/** The one element of `selector`: how many there are, the lane it stands on, and its data attributes. Self-contained: it runs in the page. */
function drawnOf(selector: string): Drawn {
  const els = Array.from(document.querySelectorAll(selector));
  const el = els[0];
  if (el === undefined) return { found: 0, lane: null, attrs: {} };
  const attrs: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) if (a.name.startsWith("data-")) attrs[a.name] = a.value;
  return { found: els.length, lane: el.closest('[data-testid="timeline-lane"]')?.getAttribute("data-lane") ?? null, attrs };
}

async function drawn(page: Page, selector: string, what: string): Promise<Drawn> {
  await expect(page.locator(selector), `${what} is drawn once`).toHaveCount(1);
  return page.evaluate(drawnOf, selector);
}

function own(world: Record<string, unknown>): OwnRecords {
  const records = world.ownRecords as OwnRecords | undefined;
  expect(records, "the board's records were filed").toBeDefined();
  return records!;
}

Step(
  "RED's and GREEN's sessions are drawn on their roles' lanes from their starts to their ends, and the orchestrator's on its own lane",
  async ({ page, request, world }) => {
    const r = own(world);
    const projectKey = world.projectKey as string;
    for (const [session, lane, what] of [
      [r.redSession, "role:RED", "RED's session"],
      [r.greenSession, "role:GREEN", "GREEN's session"],
    ] as const) {
      const held = await sessionRead(request, projectKey, session);
      expect(held.endedAt, `${what} ended`).toBeDefined();
      const mark = await drawn(page, `[data-testid="timeline-session"][data-session-id="${session}"]`, what);
      expect(mark.lane, `${what} stands on its role's lane`).toBe(lane);
      expect(Number(mark.attrs["data-start"]), `${what} begins at its start`).toBe(held.startedAt);
      expect(Number(mark.attrs["data-end"]), `${what} ends at its end`).toBe(held.endedAt);
      expect(mark.attrs["data-state"]).toBe("done");
    }
    const orch = await drawn(page, `[data-testid="timeline-session"][data-session-id="${r.orchSession}"]`, "the orchestrator's session");
    expect(orch.lane, "the orchestrator's session stands on its own lane").toBe(`orchestrator:${r.orchestrator}`);
    expect(Number(orch.attrs["data-start"])).toBe((await sessionRead(request, projectKey, r.orchSession)).startedAt);
    expect(orch.attrs["data-state"], "an orchestrator's open session is at work").toBe("running");
  },
);

Step("the run stands on RED's lane at the time the board filed it", async ({ page, request, world }) => {
  const r = own(world);
  const res = await request.get(`/api/v2/events/${encodeURIComponent(r.runId)}`);
  expect(res.ok(), `run read: ${await res.text()}`).toBe(true);
  const filed = ((await res.json()) as { event: { timestamp: number } }).event.timestamp;
  const mark = await drawn(page, `[data-testid="timeline-run"][data-run-id="${r.runId}"]`, "the run");
  expect(mark.lane, "the run stands on the lane of the session that filed it").toBe("role:RED");
  expect(Number(mark.attrs["data-at"]), "the run stands at its filed time").toBe(filed);
  expect(mark.attrs["data-outcome"], "one of its three tests failed").toBe("failed");
});

Step("the cycle is drawn from the time it began, and the merge at the time its plan closed", async ({ page, request, world }) => {
  const r = own(world);
  const res = await request.get(`/api/v2/projects/${world.projectKey as string}/plans`);
  expect(res.ok(), `plans read: ${await res.text()}`).toBe(true);
  const plans = ((await res.json()) as { plans: Array<{ planId: number; closedAt?: number; cycles: Array<{ id: number; activatedAt?: number }> }> }).plans;
  const plan = plans.find((p) => p.planId === r.planId);
  expect(plan, "the plan is held").toBeDefined();
  const began = plan!.cycles.find((c) => c.id === r.cycleId)?.activatedAt;
  expect(began, "the cycle began").toBeDefined();
  expect(plan!.closedAt, "the plan closed").toBeDefined();

  const cycle = await drawn(page, `[data-testid="timeline-cycle"][data-cycle-id="${String(r.cycleId)}"]`, "the cycle");
  expect(Number(cycle.attrs["data-start"]), "the cycle stands at its start").toBe(began);
  const merge = await drawn(page, `[data-testid="timeline-merge"][data-cr="${CR}"]`, "the merge");
  expect(Number(merge.attrs["data-at"]), "the merge stands at its plan's close").toBe(plan!.closedAt);
});

Step("the event stands on the orchestrator's lane at the time it was reported", async ({ page, request, world }) => {
  const r = own(world);
  const res = await request.get(`/api/v2/projects/${world.projectKey as string}/orchestrator-events`);
  expect(res.ok(), `events read: ${await res.text()}`).toBe(true);
  const events = ((await res.json()) as { events: Array<{ id: unknown; at: number }> }).events;
  const held = events.find((e) => String(e.id) === r.eventId);
  expect(held, "the event is held").toBeDefined();
  const mark = await drawn(page, `[data-testid="timeline-event"][data-event-id="${r.eventId}"]`, "the event");
  expect(mark.lane, "the event stands on the lane of the orchestrator that reported it").toBe(`orchestrator:${r.orchestrator}`);
  expect(Number(mark.attrs["data-at"]), "the event stands at its time").toBe(held!.at);
});

Step("the lost VERIFY agent is drawn to its last report and no further, then abandoned", async ({ page, request, world }) => {
  const r = own(world);
  const held = await sessionRead(request, world.projectKey as string, r.verifySession);
  expect(held.status, "the board takes it for lost").toBe("abandoned");
  const mark = await drawn(page, `[data-testid="timeline-session"][data-session-id="${r.verifySession}"]`, "VERIFY's session");
  expect(mark.lane).toBe("role:VERIFY");
  expect(Number(mark.attrs["data-start"])).toBe(held.startedAt);
  expect(mark.attrs["data-end"], "it is drawn to an end, not on to now").toBeDefined();
  expect(Number(mark.attrs["data-end"]), "its end is its last report").toBe(held.lastSeen);
  expect(mark.attrs["data-state"]).toBe("abandoned");
  const word = await drawn(page, '[data-testid="timeline-lane"][data-lane="role:VERIFY"] [data-testid="timeline-abandoned"]', "VERIFY's abandoned");
  expect(Number(word.attrs["data-start"]), "abandoned from its last report on").toBe(held.lastSeen);
});
