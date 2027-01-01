// A click on a run, or Enter on it, opens it in Runs with its cycle on show; a
// click on a cycle's name, or Enter on it, opens that cycle in Workflow. Both
// pages then show ← timeline where the reader came from the Timeline there,
// and it and the browser's Back return to the very spot left: the same time
// and zoom, the same switches, the same folded lanes, the same scroll of the
// lanes and the orange line where it was put. After a reload on the other
// page too.
//
// The parts read, beyond tests/helpers/timeline-tab-board.ts's,
// tests/helpers/timeline-line.ts's and tests/helpers/timeline-card.ts's:
//
//   timeline-back          on the page a run or a cycle was opened on from
//                          the Timeline, one, saying "← timeline"; a click
//                          returns to the Timeline as it was left. None on a
//                          page reached otherwise.
//   the lanes' room        `.app-tl-room`, the element that scrolls every
//                          lane and every lane's label: its `scrollTop` is the
//                          lanes' scroll.
//   Runs                   the run's `event-card` (`data-run-id`), or its
//                          drill-in (the address /p/<key>/run/<id>); its
//                          cycle on show: an element of `data-cycle-id` the
//                          run's cycle in the Runs tab's pane.
//   Workflow               the cycle's `cycle-row` / `lens-cycle-row`
//                          (`data-cycle-id`).
//
// Drives the REAL public/app.js under happy-dom, the clock set; the Runs and
// Workflow tabs read the board's feed (tests/helpers/timeline-tab-board.ts's
// `feed`). A reload is the window torn down and opened again at the same
// address, with what this browser kept (its local and session storage and
// the history entry's state).
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, settleReads, unmountUi, waitUntil } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  KEY,
  NOW,
  TIMELINE_PATH,
  all,
  bandTab,
  choose,
  defaultQueue,
  marks,
  mountTimeline,
  showTab,
  squash,
  timelinePaneCount,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MINUTE, T, defaultExtents } from "../helpers/timeline-tab-records";
import { MODELB_KEY, P1_KEY, linkRecords, ownMetadata } from "../helpers/timeline-links-records";
import { isPut, keyOn, lineAt, lineHandle, measureTheView } from "../helpers/timeline-line";
import { clickOn, focusOn, pressKey } from "../helpers/timeline-card";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const RUN = "r-green-mid";
const CYCLE = 1311;

/** The links' scene, with GREEN's run mid-CR in cycle 1309, CR-C's cycles, and the Runs and Workflow feeds that hold them. */
function board(): TimelineBoard {
  const records = linkRecords(KEY);
  records.runs.push({ id: RUN, agentId: "green-agent-s-green-1", kind: "test", at: T + 85 * MINUTE, outcome: "passed", lane: "role:GREEN", session: "s-green-1", cr: "CR-C", cycleId: 1309, tier: "unit", total: 8, failed: 0, durationMs: 30_000 });
  records.cycles.push(
    { cycleId: 1309, planId: 130, cr: "CR-C", kind: "red-green", label: "the C work", startedAt: T + 5 * MINUTE, endedAt: T + 95 * MINUTE },
    { cycleId: CYCLE, planId: 130, cr: "CR-C", kind: "verify", label: "verify C", startedAt: T + 95 * MINUTE, endedAt: T + 106 * MINUTE },
  );
  const run = { id: RUN, projectKey: KEY, agentId: "green-agent-s-green-1", kind: "test", tier: "unit", timestamp: T + 85 * MINUTE, total: 8, passed: 8, failed: 0, pending: 0, duration_ms: 30_000, hasCoverage: false, context: { cycleId: 1309 } };
  const plan = {
    planId: 130,
    cr: "CR-C",
    projectKey: KEY,
    status: "open",
    wave: "13",
    cycles: [
      { id: 1309, label: "the C work", kind: "red-green", status: "done" },
      { id: CYCLE, label: "verify C", kind: "verify", status: "done" },
      { id: 1312, label: "fix C", kind: "fix", status: "active" },
    ],
  };
  return { records, extents: defaultExtents(), queue: defaultQueue(), metadata: ownMetadata(), otherProjects: [MODELB_KEY, P1_KEY], feed: { events: [run], plans: [plan] } };
}

const LAYERS = { "crucible.timeline.layers": "spend:on,runs:on,cycles:on,events:off,agent links:on,other projects:on" };

async function open(storage: Record<string, string> = LAYERS, path = TIMELINE_PATH): Promise<void> {
  await mountTimeline(board(), path, storage, measureTheView);
}

/** The element that scrolls the lanes and their labels: the lanes' room, `.app-tl-room`, holding every lane and every lane's label. */
function lanesRoom(): HTMLElement {
  const parts = [...all("timeline-lane"), ...all("timeline-lane-label")];
  expect(parts.length).toBeGreaterThan(1);
  const room = parts[0]!.closest<HTMLElement>(".app-tl-room");
  expect(room, "the lanes' room holds the first lane").not.toBeNull();
  expect(parts.every((p) => room!.contains(p)), "the lanes' room holds every lane and every lane's label").toBe(true);
  return room!;
}

interface Spot {
  since: number;
  until: number;
  switches: Record<string, string | null>;
  projects: string | null;
  scroll: number;
  line: number;
  put: boolean;
}

function spot(): Spot {
  const v = view();
  const switches = Object.fromEntries(all("timeline-switch").map((s) => [s.getAttribute("data-switch") ?? "", s.getAttribute("aria-pressed")]));
  const fold = all("timeline-projects-fold");
  return { since: v.since, until: v.until, switches, projects: fold.length === 1 ? fold[0]!.getAttribute("aria-expanded") : null, scroll: lanesRoom().scrollTop, line: lineAt(), put: isPut() };
}

/** CR-C fitted, zoomed in once, the spend switch off, the other projects' lanes opened, the lanes scrolled and the line put: a spot none of it the Timeline's first. */
async function leaveASpot(): Promise<Spot> {
  await choose("cr", "CR-C");
  await actThenSettle(() => zoomButton("in").click());
  await actThenSettle(() => all("timeline-switch").find((s) => s.getAttribute("data-switch") === "spend")!.click());
  const fold = all("timeline-projects-fold");
  expect(fold, "the other projects fold into one lane at first").toHaveLength(1);
  await actThenSettle(() => fold[0]!.click());
  const room = lanesRoom();
  room.scrollTop = 37;
  room.dispatchEvent(new Event("scroll"));
  await keyOn(lineHandle(), "ArrowLeft");
  await keyOn(lineHandle(), "ArrowLeft");
  await settleReads();
  const left = spot();
  expect(left.put, "the line is put").toBe(true);
  expect(left.switches.spend).toBe("false");
  expect(left.projects).toBe("true");
  expect(left.scroll, "the lanes are scrolled").toBe(37);
  return left;
}

const isTab = (name: string): boolean => bandTab(name).classList.contains("on");

function backLink(): HTMLElement {
  const found = all("timeline-back");
  expect(found, "one ← timeline").toHaveLength(1);
  expect(squash(found[0]!)).toContain("← timeline");
  return found[0]!;
}

/** The run is shown in Runs, with its cycle. */
async function runShownInRuns(): Promise<void> {
  await waitUntil(() => isTab("Runs"), "the Runs tab is chosen", 2_000);
  const card = marks("event-card", "data-run-id", RUN);
  const drilled = location.pathname === `/p/${KEY}/run/${RUN}`;
  expect(card.length === 1 || drilled, `the run is shown: its card or its drill-in (${location.pathname})`).toBe(true);
  const pane = document.querySelector('[data-testid="workspace-runs"]') ?? document.body;
  expect(pane.querySelectorAll('[data-cycle-id="1309"]').length, "its cycle is on show").toBeGreaterThan(0);
}

async function cycleShownInWorkflow(): Promise<void> {
  await waitUntil(() => isTab("Workflow"), "the Workflow tab is chosen", 2_000);
  await waitUntil(
    () => document.querySelector(`[data-testid="cycle-row"][data-cycle-id="${CYCLE}"], [data-testid="lens-cycle-row"][data-cycle-id="${CYCLE}"]`) !== null,
    `cycle ${CYCLE}'s row is on show`,
    2_000,
  );
}

/** The window torn down and opened at the same address with what this browser kept. */
async function reload(): Promise<void> {
  const address = location.pathname + location.search;
  const local: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) local[localStorage.key(i)!] = localStorage.getItem(localStorage.key(i)!) ?? "";
  const session: Record<string, string> = {};
  for (let i = 0; i < sessionStorage.length; i++) session[sessionStorage.key(i)!] = sessionStorage.getItem(sessionStorage.key(i)!) ?? "";
  const state = history.state as unknown;
  await unmountUi();
  restoreEventSource();
  await mountTimeline(board(), address, local, () => {
    for (const [k, v] of Object.entries(session)) sessionStorage.setItem(k, v);
    history.replaceState(state, "", address);
    measureTheView();
  });
}

async function backToTimeline(how: "link" | "Back"): Promise<void> {
  if (how === "link") await clickOn(backLink());
  else await actThenSettle(() => history.back());
  await waitUntil(() => timelinePaneCount() === 1, "the Timeline is shown again", 2_000);
  await settleReads();
  await settleReads();
}

const mark = (testid: string, attr: string, value: string): HTMLElement => {
  const found = marks(testid, attr, value);
  expect(found, `${testid} ${value} is drawn`).toHaveLength(1);
  return found[0]!;
};

describe("a run opens in Runs with its cycle, and the way back is to the very spot", () => {
  test("a click on the run opens it in Runs with ← timeline, which returns to the same time, zoom, switches, folded lanes, scroll and line", async () => {
    await open();
    const left = await leaveASpot();
    await clickOn(mark("timeline-run", "data-run-id", RUN));
    await runShownInRuns();
    await backToTimeline("link");
    expect(spot()).toEqual(left);
  });

  test("Enter on the run does as the click does, and the browser's Back returns to the same spot", async () => {
    await open();
    const left = await leaveASpot();
    await focusOn(mark("timeline-run", "data-run-id", RUN));
    await pressKey("Enter");
    await runShownInRuns();
    backLink();
    await backToTimeline("Back");
    expect(spot()).toEqual(left);
  });

  test("after a reload of the run's page, ← timeline still returns to the same spot", async () => {
    await open();
    const left = await leaveASpot();
    await clickOn(mark("timeline-run", "data-run-id", RUN));
    await runShownInRuns();
    await reload();
    await runShownInRuns();
    await backToTimeline("link");
    expect(spot()).toEqual(left);
  });
});

describe("a cycle's name opens it in Workflow, and the way back is to the very spot", () => {
  test("a click on the cycle's name opens it in Workflow with ← timeline, which returns to the same spot", async () => {
    await open();
    const left = await leaveASpot();
    await clickOn(mark("timeline-cycle", "data-cycle-id", String(CYCLE)));
    await cycleShownInWorkflow();
    await backToTimeline("link");
    expect(spot()).toEqual(left);
  });

  test("Enter on the cycle's name does the same, and Back returns to the same spot", async () => {
    await open();
    const left = await leaveASpot();
    await focusOn(mark("timeline-cycle", "data-cycle-id", String(CYCLE)));
    await pressKey("Enter");
    await cycleShownInWorkflow();
    backLink();
    await backToTimeline("Back");
    expect(spot()).toEqual(left);
  });

  test("after a reload of Workflow, ← timeline still returns to the same spot", async () => {
    await open();
    const left = await leaveASpot();
    await clickOn(mark("timeline-cycle", "data-cycle-id", String(CYCLE)));
    await cycleShownInWorkflow();
    await reload();
    await cycleShownInWorkflow();
    await backToTimeline("link");
    expect(spot()).toEqual(left);
  });
});

describe("← timeline stands only where the reader came from the Timeline", () => {
  test("Runs and Workflow reached by the band show none", async () => {
    await open();
    await showTab("Runs");
    expect(all("timeline-back")).toHaveLength(0);
    await showTab("Workflow");
    expect(all("timeline-back")).toHaveLength(0);
  });

  test("once back on the Timeline and away again by the band, Runs shows none", async () => {
    await open();
    await leaveASpot();
    await clickOn(mark("timeline-run", "data-run-id", RUN));
    await runShownInRuns();
    await backToTimeline("link");
    await showTab("Runs");
    expect(all("timeline-back")).toHaveLength(0);
  });
});
