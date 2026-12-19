// History's release workflow shows the release gate a `release-gate` run filed.
//
// The history read's workflow carries `releaseGate`: the release's gate runs,
// newest first, each its newest snapshot (`gateRun`, `base`, `baseTag?`,
// `noMistakesRun?`, `outcome`, `stages[{stage,status,durationMs?,detail?}]`,
// `fixes[{sha,subject}]`, `stopped[{id,step,severity,file,description}]`) plus
// `filedAt` (epoch ms). The view, inside `history-release-workflow`:
//
//   - `history-release-gate` — the release's one gate, whatever its runs;
//     `data-outcome` is the newest run's outcome.
//   - `history-release-gate-outcome` — the newest run's outcome, in words.
//   - `history-release-gate-stage` — the newest run's stages in order, one
//     each, `data-stage` / `data-status`, its text naming the stage, its status
//     and its duration (the board's run-duration format: `3m 44s`, `45s`).
//   - `history-release-gate-base` — the base, and its tag when it has one.
//   - `history-release-gate-fix` — at most 5, then `history-release-gate-fixes-more`
//     reading "and N more".
//   - `history-release-gate-finding` — the stopping findings, at most 5, then
//     `history-release-gate-findings-more` reading "and N more".
//   - `history-release-gate-earlier` — every earlier run as one line,
//     `data-outcome`, naming its outcome, the stage that stopped it and the day
//     it was filed (MM-DD). The stage that stopped a run is its first `failed`
//     stage, else the `step` of its first stopping finding.
//
// A release that carries a release gate is filed: it never reads "no gate
// recorded", and never the not-started line nor the bare started line.
//
// The production shell is mounted in happy-dom through the shared mount
// (tests/helpers/ui-mount.ts), every read answered by this file's fixtures;
// one release per mount, so it is the newest and starts open.
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, unmountUi, actThenSettle } from "../helpers/ui-mount";

type StageStatus = "passed" | "failed" | "skipped" | "running";
interface StageWire {
  stage: string;
  status: StageStatus;
  durationMs?: number;
  detail?: string;
}
interface FindingWire {
  id: string;
  step: string;
  severity: string;
  file: string;
  description: string;
}
interface GateRunWire {
  gateRun: string;
  base: string;
  baseTag?: string;
  noMistakesRun?: string;
  outcome: "running" | "passed" | "stopped";
  stages: StageWire[];
  fixes: { sha: string; subject: string }[];
  stopped: FindingWire[];
  filedAt: number;
}
interface HistoryWorkflowWire {
  label: string;
  gateRuns: unknown[];
  verificationRuns: number;
  releaseGate?: GateRunWire[];
  packages?: unknown[];
}
interface HistoryReleaseWire {
  labels: string[];
  state: "shipped" | "in progress" | "ship not recorded";
  shippedAt?: number;
  targetAt?: number;
  startedAt?: number;
  startCommit?: string;
  crCount: number;
  pendingCount: number;
  waves: { wave: string; crs: string[]; pendingCount: number }[];
  workflows: HistoryWorkflowWire[];
}

const LABEL = "0.6.0";
/** 2026-12-14T00:30:00Z, epoch seconds: the branch cut. */
const STARTED_AT = 1_797_208_200;
/** 2026-12-20, the declared target. */
const TARGET_AT = 1_797_768_000;
/** 2026-12-14T12:00:00Z, epoch ms: midday UTC, the same calendar day in any zone within ±11 h. */
const FILED_14 = 1_797_249_600_000;
/** 2026-12-12T12:00:00Z, epoch ms. */
const FILED_12 = 1_797_076_800_000;
/** 2026-12-10T12:00:00Z, epoch ms. */
const FILED_10 = 1_796_904_000_000;

const STAGE_ORDER = ["intent", "rebase", "review", "test", "document", "lint", "release-checks", "verification"];

const REVIEW_FINDING: FindingWire = {
  id: "f-cache-1",
  step: "review",
  severity: "error",
  file: "src/store.ts",
  description: "the release cache is never invalidated after a ship",
};

function gateRun(overrides: Partial<GateRunWire> = {}): GateRunWire {
  return {
    gateRun: "gr-newest",
    base: "master",
    baseTag: "v0.5.0",
    noMistakesRun: "nm-41",
    outcome: "passed",
    stages: STAGE_ORDER.map((stage) => ({ stage, status: "passed" as const, durationMs: 1_000 })),
    fixes: [],
    stopped: [],
    filedAt: FILED_14,
    ...overrides,
  };
}

/** A gate stopped at review: three stages reached, review failed on one finding. */
function stoppedAtReview(overrides: Partial<GateRunWire> = {}): GateRunWire {
  return gateRun({
    outcome: "stopped",
    stages: [
      { stage: "intent", status: "passed", durationMs: 1_500 },
      { stage: "rebase", status: "passed", durationMs: 45_000 },
      { stage: "review", status: "failed", durationMs: 224_000, detail: "1 blocking finding" },
    ],
    fixes: [{ sha: "9f8e7d6c5b4a3921", subject: "docs: name the cache in the store guide" }],
    stopped: [REVIEW_FINDING],
    ...overrides,
  });
}

function releaseRow(overrides: Partial<HistoryReleaseWire> = {}, gate?: GateRunWire[]): HistoryReleaseWire {
  return {
    labels: [LABEL],
    state: "in progress",
    targetAt: TARGET_AT,
    crCount: 0,
    pendingCount: 0,
    waves: [],
    workflows: [
      { label: LABEL, gateRuns: [], verificationRuns: 0, ...(gate !== undefined ? { releaseGate: gate } : {}) },
    ],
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
      // Whatever else the workspace reads on every tab, the History's gate
      // comes from the history read: the milestones read here holds nothing.
      if (/\/api\/v2\/projects\/[^/]+\/milestones/.test(url)) return ok({ ok: true, milestones: [], totalCount: 0 });
      throw new Error(`workflow-history-release-gate.test.ts: unexpected fetch url ${url}`);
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

function releaseRowEl(label: string): HTMLElement {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="history-release"]')).find(
    (r) => r.getAttribute("data-release") === label,
  );
  if (row === undefined) throw new Error(`no history-release row rendered for ${label}`);
  return row;
}

function workflowOf(label: string): HTMLElement {
  const workflow = releaseRowEl(label).querySelector<HTMLElement>('[data-testid="history-release-workflow"]');
  if (workflow === null) throw new Error(`release ${label} rendered no history-release-workflow`);
  return workflow;
}

/** The release's one release-gate block; fails by name when there is not exactly one. */
function gateOf(label: string): HTMLElement {
  const gates = workflowOf(label).querySelectorAll<HTMLElement>('[data-testid="history-release-gate"]');
  if (gates.length !== 1) throw new Error(`release ${label} rendered ${gates.length} history-release-gate blocks, not 1`);
  return gates[0]!;
}

function all(root: Element, testid: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`));
}

function one(root: Element, testid: string): HTMLElement {
  const found = all(root, testid);
  if (found.length !== 1) throw new Error(`expected exactly one ${testid}, found ${found.length}`);
  return found[0]!;
}

/** True when `a` comes before `b` in document order. */
function precedes(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

afterEach(async () => {
  await unmountUi();
});

describe("History release gate — the newest run in full", () => {
  test("a passed gate lists every stage in order, each with its status and its duration", async () => {
    const stages: StageWire[] = [
      { stage: "intent", status: "passed", durationMs: 1_500 },
      { stage: "rebase", status: "passed", durationMs: 45_000 },
      { stage: "review", status: "passed", durationMs: 224_000 },
      { stage: "test", status: "passed", durationMs: 61_000 },
      { stage: "document", status: "skipped" },
      { stage: "lint", status: "passed", durationMs: 9_000 },
      { stage: "release-checks", status: "passed", durationMs: 30_000 },
      { stage: "verification", status: "passed", durationMs: 2_100_000 },
    ];
    await mountHistory("hrg-passed", [releaseRow({}, [gateRun({ stages })])]);

    const gate = gateOf(LABEL);
    expect(gate.getAttribute("data-outcome")).toBe("passed");
    expect(textOf(one(gate, "history-release-gate-outcome"))).toContain("passed");

    const shown = all(gate, "history-release-gate-stage");
    expect(shown.map((el) => el.getAttribute("data-stage"))).toEqual(STAGE_ORDER);
    expect(shown.map((el) => el.getAttribute("data-status"))).toEqual([
      "passed",
      "passed",
      "passed",
      "passed",
      "skipped",
      "passed",
      "passed",
      "passed",
    ]);
    const expectedDurations = ["1s", "45s", "3m 44s", "1m 1s", null, "9s", "30s", "35m 0s"];
    shown.forEach((el, i) => {
      const text = textOf(el);
      expect(text).toContain(STAGE_ORDER[i]!);
      expect(text).toContain(i === 4 ? "skipped" : "passed");
      const duration = expectedDurations[i];
      if (duration !== null) expect(text).toContain(duration);
    });
  });

  test("the stages come first, then the base, then the fixes, then the stopping findings", async () => {
    await mountHistory("hrg-order", [releaseRow({}, [stoppedAtReview()])]);

    const gate = gateOf(LABEL);
    const stages = all(gate, "history-release-gate-stage");
    const base = one(gate, "history-release-gate-base");
    const fix = one(gate, "history-release-gate-fix");
    const finding = one(gate, "history-release-gate-finding");

    expect(precedes(stages[stages.length - 1]!, base)).toBe(true);
    expect(precedes(base, fix)).toBe(true);
    expect(precedes(fix, finding)).toBe(true);
  });

  test("the base names the branch it measured against whole, then its tag", async () => {
    await mountHistory("hrg-base", [releaseRow({}, [gateRun({ base: "production", baseTag: "v0.5.0" })])]);

    expect(textOf(one(gateOf(LABEL), "history-release-gate-base"))).toBe("base production (v0.5.0)");
  });

  test("a base with no tag names its branch alone", async () => {
    const { baseTag: _untagged, ...untagged } = gateRun({ base: "master" });
    await mountHistory("hrg-base-untagged", [releaseRow({}, [untagged])]);

    expect(textOf(one(gateOf(LABEL), "history-release-gate-base"))).toBe("base master");
  });

  test("a fix shows its commit and its subject", async () => {
    await mountHistory("hrg-fix", [releaseRow({}, [stoppedAtReview()])]);

    const fix = textOf(one(gateOf(LABEL), "history-release-gate-fix"));
    expect(fix).toContain("9f8e7d6");
    expect(fix).toContain("docs: name the cache in the store guide");
  });
});

describe("History release gate — a stopped gate shows its stages up to the stop, and the stop's finding", () => {
  test("only the stages reached are listed, the last being the stage that failed", async () => {
    await mountHistory("hrg-stopped-stages", [releaseRow({}, [stoppedAtReview()])]);

    const gate = gateOf(LABEL);
    expect(gate.getAttribute("data-outcome")).toBe("stopped");
    expect(textOf(one(gate, "history-release-gate-outcome"))).toContain("stopped");
    const shown = all(gate, "history-release-gate-stage");
    expect(shown.map((el) => el.getAttribute("data-stage"))).toEqual(["intent", "rebase", "review"]);
    expect(shown.map((el) => el.getAttribute("data-status"))).toEqual(["passed", "passed", "failed"]);
    expect(textOf(shown[2])).toContain("failed");
    expect(textOf(shown[2])).toContain("3m 44s");
    for (const unreached of ["test", "document", "lint", "release-checks", "verification"]) {
      expect(gate.querySelector(`[data-testid="history-release-gate-stage"][data-stage="${unreached}"]`) === null).toBe(true);
    }
  });

  test("the finding that stopped it shows its step, severity, file and description", async () => {
    await mountHistory("hrg-stopped-finding", [releaseRow({}, [stoppedAtReview()])]);

    const finding = textOf(one(gateOf(LABEL), "history-release-gate-finding"));
    expect(finding).toContain("review");
    expect(finding).toContain("error");
    expect(finding).toContain("src/store.ts");
    expect(finding).toContain("the release cache is never invalidated after a ship");
  });

  test("a passed gate shows no stopping finding and no fix when it made none", async () => {
    await mountHistory("hrg-passed-clean", [releaseRow({}, [gateRun()])]);

    const gate = gateOf(LABEL);
    expect(all(gate, "history-release-gate-finding").length).toBe(0);
    expect(all(gate, "history-release-gate-fix").length).toBe(0);
    expect(all(gate, "history-release-gate-findings-more").length).toBe(0);
    expect(all(gate, "history-release-gate-fixes-more").length).toBe(0);
  });
});

describe("History release gate — fixes and stopping findings are capped at 5 each", () => {
  const sevenFixes = Array.from({ length: 7 }, (_, i) => ({
    sha: `${String(i + 1).repeat(7)}abcdef0`,
    subject: `docs: fix number ${i + 1}`,
  }));
  const sixFindings: FindingWire[] = Array.from({ length: 6 }, (_, i) => ({
    id: `f-${i + 1}`,
    step: "review",
    severity: "error",
    file: `src/file-${i + 1}.ts`,
    description: `finding number ${i + 1}`,
  }));

  test("seven fixes show the first five, then `and 2 more`", async () => {
    await mountHistory("hrg-cap-fixes", [releaseRow({}, [stoppedAtReview({ fixes: sevenFixes })])]);

    const gate = gateOf(LABEL);
    const fixes = all(gate, "history-release-gate-fix");
    expect(fixes.length).toBe(5);
    fixes.forEach((el, i) => expect(textOf(el)).toContain(`docs: fix number ${i + 1}`));
    expect(textOf(gate)).not.toContain("docs: fix number 6");
    expect(textOf(gate)).not.toContain("docs: fix number 7");
    expect(textOf(one(gate, "history-release-gate-fixes-more"))).toContain("and 2 more");
  });

  test("six stopping findings show the first five, then `and 1 more`", async () => {
    await mountHistory("hrg-cap-findings", [releaseRow({}, [stoppedAtReview({ stopped: sixFindings })])]);

    const gate = gateOf(LABEL);
    const findings = all(gate, "history-release-gate-finding");
    expect(findings.length).toBe(5);
    findings.forEach((el, i) => expect(textOf(el)).toContain(`finding number ${i + 1}`));
    expect(textOf(gate)).not.toContain("finding number 6");
    expect(textOf(one(gate, "history-release-gate-findings-more"))).toContain("and 1 more");
  });

  test("exactly five of each shows all five, and no `and N more`", async () => {
    await mountHistory("hrg-cap-five", [
      releaseRow({}, [stoppedAtReview({ fixes: sevenFixes.slice(0, 5), stopped: sixFindings.slice(0, 5) })]),
    ]);

    const gate = gateOf(LABEL);
    expect(all(gate, "history-release-gate-fix").length).toBe(5);
    expect(all(gate, "history-release-gate-finding").length).toBe(5);
    expect(all(gate, "history-release-gate-fixes-more").length).toBe(0);
    expect(all(gate, "history-release-gate-findings-more").length).toBe(0);
    expect(textOf(gate)).not.toMatch(/and \d+ more/);
  });
});

describe("History release gate — a resumed gate reads as one gate with its runs", () => {
  /** Newest first: the resumed run passed; before it, a run stopped at review, and one before that. */
  function threeRuns(): GateRunWire[] {
    return [
      gateRun({ gateRun: "gr-3", filedAt: FILED_14 }),
      stoppedAtReview({ gateRun: "gr-2", filedAt: FILED_12 }),
      gateRun({
        gateRun: "gr-1",
        outcome: "stopped",
        filedAt: FILED_10,
        // The gate records a non-doc review finding and lets the run go on, so
        // every stage it reached reads passed: the finding names the stop.
        stages: [
          { stage: "intent", status: "passed", durationMs: 1_000 },
          { stage: "rebase", status: "passed", durationMs: 2_000 },
          { stage: "review", status: "passed", durationMs: 3_000 },
          { stage: "test", status: "passed", durationMs: 4_000 },
        ],
        stopped: [{ ...REVIEW_FINDING, id: "f-old", description: "an older finding" }],
      }),
    ];
  }

  test("one gate block, the newest run in full, and one line for each earlier run, newest first", async () => {
    await mountHistory("hrg-resumed", [releaseRow({}, threeRuns())]);

    const gate = gateOf(LABEL);
    expect(gate.getAttribute("data-outcome")).toBe("passed");
    // Only the newest run's stages are listed in full.
    expect(all(gate, "history-release-gate-stage").length).toBe(8);
    expect(all(gate, "history-release-gate-finding").length).toBe(0);
    expect(all(gate, "history-release-gate-base").length).toBe(1);

    const earlier = all(gate, "history-release-gate-earlier");
    expect(earlier.map((el) => el.getAttribute("data-outcome"))).toEqual(["stopped", "stopped"]);
    const stages = all(gate, "history-release-gate-stage");
    expect(precedes(stages[stages.length - 1]!, earlier[0]!)).toBe(true);
  });

  test("an earlier run stopped by a failed stage names that stage and the day it was filed", async () => {
    await mountHistory("hrg-earlier-failed", [releaseRow({}, threeRuns())]);

    const line = textOf(all(gateOf(LABEL), "history-release-gate-earlier")[0]);
    expect(line).toContain("stopped at review");
    expect(line).toContain("12-12");
    expect(line).not.toContain("12-14");
  });

  test("an earlier run whose stages all passed names the step of its stopping finding, not its last stage", async () => {
    await mountHistory("hrg-earlier-finding", [releaseRow({}, threeRuns())]);

    const line = textOf(all(gateOf(LABEL), "history-release-gate-earlier")[1]);
    expect(line).toContain("stopped at review");
    expect(line).not.toContain("stopped at test");
    expect(line).toContain("12-10");
  });

  test("an earlier passed run reads passed, with no stop, and is never listed in full", async () => {
    await mountHistory("hrg-earlier-passed", [
      releaseRow({}, [stoppedAtReview({ gateRun: "gr-b", filedAt: FILED_14 }), gateRun({ gateRun: "gr-a", filedAt: FILED_12 })]),
    ]);

    const gate = gateOf(LABEL);
    const earlier = all(gate, "history-release-gate-earlier");
    expect(earlier.length).toBe(1);
    expect(earlier[0]!.getAttribute("data-outcome")).toBe("passed");
    expect(textOf(earlier[0])).toContain("passed");
    expect(textOf(earlier[0])).not.toContain("stopped at");
    expect(textOf(earlier[0])).toContain("12-12");
    expect(all(gate, "history-release-gate-stage").map((el) => el.getAttribute("data-stage"))).toEqual([
      "intent",
      "rebase",
      "review",
    ]);
  });

  test("a gate with a single run has no earlier-run line", async () => {
    await mountHistory("hrg-single", [releaseRow({}, [stoppedAtReview()])]);

    expect(all(gateOf(LABEL), "history-release-gate-earlier").length).toBe(0);
  });
});

describe("History release gate — a gate in progress at verification reads as running", () => {
  test("its outcome reads running, and verification is listed last as running", async () => {
    const stages: StageWire[] = [
      ...STAGE_ORDER.slice(0, 7).map((stage) => ({ stage, status: "passed" as const, durationMs: 2_000 })),
      { stage: "verification", status: "running" },
    ];
    await mountHistory("hrg-running", [releaseRow({}, [gateRun({ outcome: "running", stages })])]);

    const gate = gateOf(LABEL);
    expect(gate.getAttribute("data-outcome")).toBe("running");
    const outcome = textOf(one(gate, "history-release-gate-outcome"));
    expect(outcome).toContain("running");
    expect(outcome).not.toContain("passed");
    expect(outcome).not.toContain("stopped");

    const shown = all(gate, "history-release-gate-stage");
    expect(shown.length).toBe(8);
    const last = shown[7]!;
    expect(last.getAttribute("data-stage")).toBe("verification");
    expect(last.getAttribute("data-status")).toBe("running");
    expect(textOf(last)).toContain("running");
  });
});

describe("History release gate — a release with a release gate is filed", () => {
  test("a started release with only a release gate shows the started line and its gate — not the not-started line", async () => {
    await mountHistory("hrg-filed-started", [
      releaseRow({ startedAt: STARTED_AT, startCommit: "4f1c2ab9e0d7" }, [stoppedAtReview()]),
    ]);

    const workflow = workflowOf(LABEL);
    const started = workflow.querySelector('[data-testid="history-workflow-started"]');
    // STARTED_AT is 2026-12-14T00:30:00Z.
    expect(textOf(started)).toBe("release workflow · started 12-14");
    expect(workflow.querySelector('[data-testid="history-workflow-not-started"]') === null).toBe(true);
    expect(textOf(workflow)).not.toContain("not started");
    const gate = gateOf(LABEL);
    expect(gate.getAttribute("data-outcome")).toBe("stopped");
    expect(workflow.contains(gate)).toBe(true);
    // DOCUMENT_POSITION_FOLLOWING: the gate shows beneath the started line.
    expect(started!.compareDocumentPosition(gate) & 4).toBe(4);
  });

  test("an unstarted in-progress release with only a release gate never reads not started", async () => {
    await mountHistory("hrg-filed-unstarted", [releaseRow({}, [gateRun({ outcome: "running", stages: [{ stage: "intent", status: "running" }] })])]);

    const workflow = workflowOf(LABEL);
    expect(workflow.querySelector('[data-testid="history-workflow-not-started"]') === null).toBe(true);
    expect(textOf(workflow)).not.toContain("not started");
    expect(gateOf(LABEL).getAttribute("data-outcome")).toBe("running");
  });

  test("a shipped release with only a release gate never reads `no gate recorded` on its line", async () => {
    await mountHistory("hrg-filed-shipped", [
      releaseRow({ state: "shipped", shippedAt: 1_797_681_600 }, [gateRun()]),
    ]);

    const line = textOf(releaseRowEl(LABEL).querySelector('[data-testid="history-release-toggle"]'));
    expect(line).toContain("shipped");
    expect(line).not.toContain("no gate recorded");
    expect(gateOf(LABEL).getAttribute("data-outcome")).toBe("passed");
  });

  test("a `ship not recorded` release with only a release gate never reads `no gate recorded` on its line", async () => {
    await mountHistory("hrg-filed-unrecorded", [releaseRow({ state: "ship not recorded" }, [stoppedAtReview()])]);

    const line = textOf(releaseRowEl(LABEL).querySelector('[data-testid="history-release-toggle"]'));
    expect(line).toContain("ship not recorded");
    expect(line).not.toContain("no gate recorded");
  });

  test("a shipped release with no gate of either kind still reads `no gate recorded`, and shows no release gate", async () => {
    await mountHistory("hrg-unfiled-shipped", [releaseRow({ state: "shipped", shippedAt: 1_797_681_600 })]);

    const line = textOf(releaseRowEl(LABEL).querySelector('[data-testid="history-release-toggle"]'));
    expect(line).toContain("no gate recorded");
    expect(workflowOf(LABEL).querySelector('[data-testid="history-release-gate"]') === null).toBe(true);
  });

  test("the History shows the release gate the history read carries, even when the milestones read holds none", async () => {
    await mountHistory("hrg-one-read", [releaseRow({}, [stoppedAtReview()])]);

    const gate = gateOf(LABEL);
    expect(gate.getAttribute("data-outcome")).toBe("stopped");
    expect(textOf(one(gate, "history-release-gate-finding"))).toContain(
      "the release cache is never invalidated after a ship",
    );
  });
});
