// History's release workflow reads a started release as started.
//
// A release's start (its branch cut) is carried on the history read's release
// row as `startedAt` (epoch SECONDS) and `startCommit`. A row with `startedAt`
// and nothing filed under it reads `release workflow · started <MM-DD>` in its
// `history-release-workflow` element, the day being the board's one release
// date formatter (`formatReleaseDate`, app-logic) — never "not started". A row
// with runs filed reads exactly as it would without a start, and a release
// never started reads as it always has: the not-started line.
//
// The production shell (public/app.js over public/app-logic.mjs) is mounted in
// happy-dom through the shared mount (tests/helpers/ui-mount.ts) with every
// read answered by this file's fixtures; History is the Workflow tab's
// `HistoryReleaseWorkflow` (public/app.js). One release per mount, so it is
// the newest, which starts open and renders its workflow.
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, unmountUi, actThenSettle } from "../helpers/ui-mount";

interface HistoryWorkflowWire {
  label: string;
  gateRuns: unknown[];
  verificationRuns: number;
}
interface HistoryReleaseWire {
  labels: string[];
  state: "shipped" | "in progress" | "ship not recorded";
  targetAt?: number;
  startedAt?: number;
  startCommit?: string;
  crCount: number;
  pendingCount: number;
  waves: { wave: string; crs: string[]; pendingCount: number }[];
  workflows: HistoryWorkflowWire[];
}

/** 2026-12-14T00:30:00Z — half an hour into the UTC day, so a render that
 *  builds the day in local time instead of through the formatter can land on
 *  the 13th. */
const STARTED_AT = 1_797_208_200;
const STARTED_DAY = "12-14";
/** 2026-12-20, the declared target; a different day from the start. */
const TARGET_AT = 1_797_768_000;

const NOT_STARTED_TEXT = "release workflow · not started — it runs after the last wave: gate · verification · ship";

function releaseRow(overrides: Partial<HistoryReleaseWire> = {}): HistoryReleaseWire {
  return {
    labels: ["0.6.0"],
    state: "in progress",
    targetAt: TARGET_AT,
    crCount: 0,
    pendingCount: 0,
    waves: [],
    workflows: [{ label: "0.6.0", gateRuns: [], verificationRuns: 0 }],
    ...overrides,
  };
}

async function mountHistory(key: string, history: HistoryReleaseWire[]): Promise<void> {
  const project = {
    key,
    name: key,
    type: "backend",
    agentsOnline: 0,
    agentsTotal: 0,
    active: true,
    lastActivity: Date.now(),
  };
  const ok = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => structuredClone(body) }) as unknown as Response;
  await mountUi({
    pathname: `/p/${key}`,
    fetch: (url) => {
      if (/\/api\/v2\/projects\/[^/]+\/history/.test(url)) return ok({ ok: true, releases: history });
      if (/\/api\/v2\/projects\/[^/]+\/plans/.test(url)) return ok({ ok: true, plans: [] });
      if (url.includes("/api/v2/projects")) return ok({ ok: true, projects: [project] });
      if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
      if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
      if (url.includes("/api/v2/health")) return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
      throw new Error(`workflow-history-release-started.test.ts: unexpected fetch url ${url}`);
    },
  });
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).find(
    (el) => textOf(el) === "Workflow",
  );
  if (tab === undefined) throw new Error("no Workflow tab rendered");
  await actThenSettle(() => tab.click());
}

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The one release row's `history-release-workflow` element. */
function workflowOf(label: string): HTMLElement {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="history-release"]')).find(
    (r) => r.getAttribute("data-release") === label,
  );
  if (row === undefined) throw new Error(`no history-release row rendered for ${label}`);
  const workflow = row.querySelector<HTMLElement>('[data-testid="history-release-workflow"]');
  if (workflow === null) throw new Error(`release ${label} rendered no history-release-workflow`);
  return workflow;
}

afterEach(async () => {
  await unmountUi();
});

describe("History — a started release with nothing filed reads as started", () => {
  test("a release row with startedAt and no runs reads `release workflow · started <MM-DD>` in its workflow element", async () => {
    await mountHistory("hist-started", [releaseRow({ startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" })]);

    expect(textOf(workflowOf("0.6.0"))).toBe(`release workflow · started ${STARTED_DAY}`);
  });

  test("a started release never reads not started — no not-started line, no not-started wording", async () => {
    await mountHistory("hist-started-not", [releaseRow({ startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" })]);

    const workflow = workflowOf("0.6.0");
    expect(workflow.querySelector('[data-testid="history-workflow-not-started"]') === null).toBe(true);
    expect(textOf(workflow)).not.toContain("not started");
    expect(workflow.querySelector('[data-testid="history-gate-run"]') === null).toBe(true);
  });

  test("the started day follows startedAt, not the target or the row's other dates", async () => {
    // 2027-01-03T23:59:59Z — the last second of its UTC day.
    await mountHistory("hist-started-other", [releaseRow({ startedAt: 1_799_020_799, startCommit: "aa11bb22" })]);

    expect(textOf(workflowOf("0.6.0"))).toBe("release workflow · started 01-03");
  });

  test("a `ship not recorded` row with startedAt and nothing filed reads `release workflow · started <MM-DD>` — the usual state when a branch is cut", async () => {
    await mountHistory("hist-started-unrecorded", [
      releaseRow({ state: "ship not recorded", startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" }),
    ]);

    const workflow = workflowOf("0.6.0");
    expect(textOf(workflow)).toBe(`release workflow · started ${STARTED_DAY}`);
    expect(workflow.querySelector('[data-testid="history-workflow-started"]') !== null).toBe(true);
    expect(workflow.querySelector('[data-testid="history-verification-line"]') === null).toBe(true);
  });
});

describe("History — a started release with runs filed keeps its start date", () => {
  const withRuns = { workflows: [{ label: "0.6.0", gateRuns: [], verificationRuns: 2 }] };

  test("a started row with verification runs shows the started line and the same verification line as the unstarted row", async () => {
    await mountHistory("hist-runs-plain", [releaseRow(withRuns)]);
    const plainVerification = textOf(
      workflowOf("0.6.0").querySelector('[data-testid="history-verification-line"]'),
    );
    await unmountUi();

    await mountHistory("hist-runs-started", [
      releaseRow({ ...withRuns, startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" }),
    ]);
    const workflow = workflowOf("0.6.0");

    const started = workflow.querySelector('[data-testid="history-workflow-started"]');
    expect(textOf(started)).toBe(`release workflow · started ${STARTED_DAY}`);
    const verification = workflow.querySelector('[data-testid="history-verification-line"]');
    expect(verification !== null).toBe(true);
    expect(plainVerification).not.toBe("");
    expect(textOf(verification)).toBe(plainVerification);
    expect(workflow.querySelector('[data-testid="history-workflow-not-started"]') === null).toBe(true);
  });

  test("the started line comes before the filed runs it heads", async () => {
    await mountHistory("hist-runs-order", [
      releaseRow({ ...withRuns, startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" }),
    ]);
    const workflow = workflowOf("0.6.0");

    const started = workflow.querySelector('[data-testid="history-workflow-started"]');
    const verification = workflow.querySelector('[data-testid="history-verification-line"]');
    expect(started !== null && verification !== null).toBe(true);
    // DOCUMENT_POSITION_FOLLOWING: the verification line follows the started line.
    expect(started!.compareDocumentPosition(verification!) & 4).toBe(4);
  });

  test("a `ship not recorded` started row with verification runs shows the started line", async () => {
    await mountHistory("hist-runs-unrecorded", [
      releaseRow({ ...withRuns, state: "ship not recorded", startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" }),
    ]);
    const workflow = workflowOf("0.6.0");

    const started = workflow.querySelector('[data-testid="history-workflow-started"]');
    expect(textOf(started)).toBe(`release workflow · started ${STARTED_DAY}`);
    expect(workflow.querySelector('[data-testid="history-verification-line"]') !== null).toBe(true);
  });

  test("a shipped release with a start and runs shows no started line", async () => {
    await mountHistory("hist-runs-shipped", [
      releaseRow({ ...withRuns, state: "shipped", startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" }),
    ]);
    const workflow = workflowOf("0.6.0");

    expect(workflow.querySelector('[data-testid="history-workflow-started"]') === null).toBe(true);
    expect(textOf(workflow)).not.toContain(`started ${STARTED_DAY}`);
    expect(workflow.querySelector('[data-testid="history-verification-line"]') !== null).toBe(true);
  });

  test("a row with runs and no startedAt shows no started line", async () => {
    await mountHistory("hist-runs-never", [releaseRow(withRuns)]);
    const workflow = workflowOf("0.6.0");

    expect(workflow.querySelector('[data-testid="history-workflow-started"]') === null).toBe(true);
    expect(textOf(workflow)).not.toMatch(/started \d\d-\d\d/);
  });
});

describe("History — a release never started reads as today", () => {
  test("a row with no startedAt and nothing filed renders the not-started line, word for word, and no started text", async () => {
    await mountHistory("hist-never", [releaseRow()]);

    const workflow = workflowOf("0.6.0");
    const notStarted = workflow.querySelector('[data-testid="history-workflow-not-started"]');
    expect(textOf(notStarted)).toBe(NOT_STARTED_TEXT);
    expect(textOf(workflow)).toBe(NOT_STARTED_TEXT);
    expect(textOf(workflow)).not.toMatch(/started \d\d-\d\d/);
  });
});
