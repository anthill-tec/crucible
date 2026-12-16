// The roadmap's focused release shows its release gate as one line.
//
// The roadmap reads the focused release's `release-gate` milestones through
// the milestones read (`GET /api/v2/projects/<key>/milestones?type=release-gate
// &label=<release>`, newest first, each with its `label` and its `releaseGate`
// snapshot) and shows the newest snapshot filed under its label as one chip,
// `roadmap-release-gate-chip`, reading exactly:
//
//   - `gate: passed`;
//   - `gate: stopped at <stage>` — the first `failed` stage, else the `step`
//     of the first stopping finding;
//   - `gate: <stage> running` — the stage whose status is `running`.
//
// A release with no record shows no chip, and a record under another label is
// never shown for it, even from a read that answers it. The full stages are
// the History's: the roadmap lists none of them. No route beyond the reads the roadmap
// already makes and the milestones read is asked.
//
// The production shell is mounted in happy-dom through the shared mount
// (tests/helpers/ui-mount.ts) on the Roadmap tab, every read answered by this
// file's fixtures.
import { describe, test, expect, afterEach } from "bun:test";
import { mountUi, unmountUi, uiFetchLog } from "../helpers/ui-mount";

const RELEASE = "0.4.0";
const OTHER_RELEASE = "0.5.0";
const TARGET_AT = 1_791_158_400; // 2026-10-04T00:00:00Z

const PROPOSED = { label: RELEASE, targetAt: TARGET_AT, timestamp: 1_787_000_000, waves: ["7"] };

/** One pointed CR, so the roadmap renders its release rather than the empty board. */
const QUEUE = [
  { cr: "CR-RG-1", title: "pointed cr", wave: "7", dependsOn: [], status: "IN_PROGRESS", seq: 10, release: RELEASE, points: 5 },
];

const VELOCITY_BODY = {
  ok: true,
  release: RELEASE,
  pointsPerDay: 3,
  days: [{ day: "2026-10-01", points: 3 }],
  sampleDays: 1,
  flow: { execMsPerCycle: 1000, gateMsPerCycle: 500, sampleCycles: 1 },
};
const BURNDOWN_BODY = { ok: true, release: RELEASE, committedPoints: 5, target: TARGET_AT, points: [], unpointed: [] };
const FORECAST_BODY = { ok: true, release: RELEASE, remainingPoints: 5, sampleDays: 0, status: "insufficient_history" };

const STAGE_ORDER = ["intent", "rebase", "review", "test", "document", "lint", "release-checks", "verification"];

interface StageWire {
  stage: string;
  status: "passed" | "failed" | "skipped" | "running";
  durationMs?: number;
}
interface SnapshotWire {
  gateRun: string;
  base: string;
  outcome: "running" | "passed" | "stopped";
  stages: StageWire[];
  fixes: { sha: string; subject: string }[];
  stopped: { id: string; step: string; severity: string; file: string; description: string }[];
}

const NOW = Date.now();
let seq = 0;

/** One `release-gate` milestone row, as the milestones read serves it. */
function milestone(label: string, releaseGate: SnapshotWire, timestamp: number): Record<string, unknown> {
  seq += 1;
  return {
    id: `rg-${seq}`,
    projectKey: "fixture",
    agentId: "release-gate",
    kind: "milestone",
    type: "release-gate",
    label,
    timestamp,
    releaseGate,
  };
}

function snapshot(overrides: Partial<SnapshotWire> = {}): SnapshotWire {
  return {
    gateRun: "gr-1",
    base: "a1b2c3d4e5f60718",
    outcome: "passed",
    stages: STAGE_ORDER.map((stage) => ({ stage, status: "passed" as const, durationMs: 1_000 })),
    fixes: [],
    stopped: [],
    ...overrides,
  };
}

const FINDING = {
  id: "f-1",
  step: "review",
  severity: "error",
  file: "src/store.ts",
  description: "the release cache is never invalidated after a ship",
};

const unexpected: string[] = [];

/**
 * Mounts the roadmap over `milestones`. The milestones read answers by `type`
 * and, as the board does, by `label`; `answersEveryLabel` makes it answer
 * every label's records instead, so the chip's own choice of label is what
 * is proven.
 */
async function mountRoadmap(
  key: string,
  milestones: Record<string, unknown>[],
  { answersEveryLabel = false }: { answersEveryLabel?: boolean } = {},
): Promise<void> {
  unexpected.length = 0;
  const ok = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => structuredClone(body) }) as unknown as Response;
  await mountUi({
    pathname: `/p/${key}/roadmap`,
    fetch: (url) => {
      if (/\/analytics\/velocity/.test(url)) return ok(VELOCITY_BODY);
      if (/\/analytics\/burndown/.test(url)) return ok(BURNDOWN_BODY);
      if (/\/analytics\/forecast/.test(url)) return ok(FORECAST_BODY);
      if (/\/projects\/[^/]+\/milestones/.test(url)) {
        const params = new URL(url, "http://localhost").searchParams;
        const type = params.get("type");
        const label = answersEveryLabel ? null : params.get("label");
        const rows = milestones.filter((m) => m.type === type && (label === null || m.label === label));
        return ok({ ok: true, milestones: rows, totalCount: rows.length });
      }
      if (/\/release-proposals/.test(url)) return ok({ ok: true, proposals: [PROPOSED], totalCount: 1 });
      if (/\/releases/.test(url)) return ok({ ok: true, releases: [] });
      if (/\/queue/.test(url)) return ok({ ok: true, entries: QUEUE });
      if (/\/plans/.test(url)) return ok({ ok: true, plans: [] });
      if (url.includes("/api/v2/events")) return ok({ ok: true, events: [] });
      if (url.includes("/api/v2/projects")) {
        return ok({
          ok: true,
          projects: [
            { key, name: key, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: NOW },
          ],
        });
      }
      if (url.includes("/api/v2/agents")) return ok({ ok: true, agents: [] });
      if (url.includes("/api/v2/health")) return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
      unexpected.push(url);
      throw new Error(`roadmap-release-gate-chip.test.ts: unexpected fetch url ${url}`);
    },
    beforeBoot: () => {
      installLayout();
      installChartLibrary();
    },
  });
}

/** The release band warms the chart library as it renders; an in-process
 *  stand-in keeps that warm-up from loading anything over the network. */
function installChartLibrary(): void {
  (window as unknown as { uPlot: () => void }).uPlot = function chartLibraryFake(): void {};
}

/** The strip measures its track and ruler; happy-dom lays nothing out. */
function installLayout(): void {
  const proto = globalThis.Element.prototype as unknown as { getBoundingClientRect: (this: Element) => DOMRect };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const testid = this.getAttribute("data-testid") ?? "";
    const box = (left: number, width: number): DOMRect =>
      ({ x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => box }) as
        unknown as DOMRect;
    if (testid === "roadmap-strip-track") return box(0, 800);
    if (testid === "roadmap-strip-ruler") return box(0, 100);
    return box(0, 0);
  };
}

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The roadmap's one release-gate chip; fails by name when there is not exactly one. */
function chip(): HTMLElement {
  const chips = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-release-gate-chip"]'));
  if (chips.length !== 1) throw new Error(`expected exactly one roadmap-release-gate-chip, found ${chips.length}`);
  return chips[0]!;
}

afterEach(async () => {
  await unmountUi();
});

describe("roadmap release gate chip — the focused release's newest gate run in one line", () => {
  test("a passed gate reads `gate: passed`", async () => {
    await mountRoadmap("rgc-passed", [milestone(RELEASE, snapshot(), NOW - 1_000)]);

    expect(textOf(chip())).toBe("gate: passed");
  });

  test("a gate stopped on a failed stage reads `gate: stopped at <that stage>`", async () => {
    await mountRoadmap("rgc-stopped-failed", [
      milestone(
        RELEASE,
        snapshot({
          outcome: "stopped",
          stages: [
            { stage: "intent", status: "passed", durationMs: 1_000 },
            { stage: "rebase", status: "passed", durationMs: 2_000 },
            { stage: "review", status: "failed", durationMs: 224_000 },
          ],
          stopped: [FINDING],
        }),
        NOW - 1_000,
      ),
    ]);

    expect(textOf(chip())).toBe("gate: stopped at review");
  });

  test("a gate stopped at verification with no finding reads `gate: stopped at verification`", async () => {
    await mountRoadmap("rgc-stopped-verification", [
      milestone(
        RELEASE,
        snapshot({
          outcome: "stopped",
          stages: [
            ...STAGE_ORDER.slice(0, 7).map((stage) => ({ stage, status: "passed" as const, durationMs: 1_000 })),
            { stage: "verification", status: "failed", durationMs: 2_100_000 },
          ],
        }),
        NOW - 1_000,
      ),
    ]);

    expect(textOf(chip())).toBe("gate: stopped at verification");
  });

  test("a stopped gate whose reached stages all passed names its stopping finding's step, not its last stage", async () => {
    await mountRoadmap("rgc-stopped-finding", [
      milestone(
        RELEASE,
        snapshot({
          outcome: "stopped",
          stages: STAGE_ORDER.slice(0, 4).map((stage) => ({ stage, status: "passed" as const, durationMs: 1_000 })),
          stopped: [FINDING],
        }),
        NOW - 1_000,
      ),
    ]);

    expect(textOf(chip())).toBe("gate: stopped at review");
  });

  test("a gate in progress at verification reads `gate: verification running`", async () => {
    await mountRoadmap("rgc-running-verification", [
      milestone(
        RELEASE,
        snapshot({
          outcome: "running",
          stages: [
            ...STAGE_ORDER.slice(0, 7).map((stage) => ({ stage, status: "passed" as const, durationMs: 1_000 })),
            { stage: "verification", status: "running" },
          ],
        }),
        NOW - 1_000,
      ),
    ]);

    expect(textOf(chip())).toBe("gate: verification running");
  });

  test("a gate in progress at an earlier stage names that stage", async () => {
    await mountRoadmap("rgc-running-rebase", [
      milestone(
        RELEASE,
        snapshot({
          outcome: "running",
          stages: [
            { stage: "intent", status: "passed", durationMs: 1_000 },
            { stage: "rebase", status: "running" },
          ],
        }),
        NOW - 1_000,
      ),
    ]);

    expect(textOf(chip())).toBe("gate: rebase running");
  });

  test("the chip shows the newest snapshot under the focused release's label, never an older one nor another release's", async () => {
    await mountRoadmap(
      "rgc-newest",
      [
        // Newest first, as the milestones read answers.
        milestone(OTHER_RELEASE, snapshot({ gateRun: "gr-other" }), NOW - 1_000),
        milestone(
          RELEASE,
          snapshot({
            gateRun: "gr-2",
            outcome: "running",
            stages: [
              ...STAGE_ORDER.slice(0, 7).map((stage) => ({ stage, status: "passed" as const, durationMs: 1_000 })),
              { stage: "verification", status: "running" },
            ],
          }),
          NOW - 2_000,
        ),
        milestone(
          RELEASE,
          snapshot({
            gateRun: "gr-1",
            outcome: "stopped",
            stages: [{ stage: "intent", status: "failed", durationMs: 1_000 }],
          }),
          NOW - 3_000,
        ),
      ],
      { answersEveryLabel: true },
    );

    expect(textOf(chip())).toBe("gate: verification running");
  });

  test("the chip is read through the milestones read for `release-gate` under the focused release's label, and no other new route", async () => {
    await mountRoadmap("rgc-read", [milestone(RELEASE, snapshot(), NOW - 1_000)]);

    chip();
    const reads = uiFetchLog.filter((url) => /\/projects\/[^/]+\/milestones/.test(url));
    expect(reads.length).toBeGreaterThanOrEqual(1);
    for (const url of reads) {
      const params = new URL(url, "http://localhost").searchParams;
      expect(params.get("type")).toBe("release-gate");
      expect(params.get("label")).toBe(RELEASE);
    }
    expect(unexpected).toEqual([]);
  });
});

describe("roadmap release gate chip — no record, no chip; the stages are the History's", () => {
  test("a focused release with no release-gate record shows no chip and no gate wording", async () => {
    await mountRoadmap("rgc-none", []);

    expect(document.querySelector('[data-testid="roadmap-release-gate-chip"]') === null).toBe(true);
    expect(textOf(document.body)).not.toContain("gate: ");
    expect(unexpected).toEqual([]);
  });

  test("a record filed only under another release shows no chip for the focused one", async () => {
    await mountRoadmap("rgc-other-only", [milestone(OTHER_RELEASE, snapshot({ gateRun: "gr-other" }), NOW - 1_000)], {
      answersEveryLabel: true,
    });

    expect(document.querySelector('[data-testid="roadmap-release-gate-chip"]') === null).toBe(true);
    expect(textOf(document.body)).not.toContain("gate: passed");
  });

  test("the roadmap lists no stage, base, fix or finding of the gate — only the chip's one line", async () => {
    await mountRoadmap("rgc-no-stages", [
      milestone(
        RELEASE,
        snapshot({
          outcome: "stopped",
          stages: [
            { stage: "intent", status: "passed", durationMs: 1_000 },
            { stage: "rebase", status: "passed", durationMs: 2_000 },
            { stage: "review", status: "failed", durationMs: 224_000 },
          ],
          fixes: [{ sha: "9f8e7d6c5b4a3921", subject: "docs: name the cache in the store guide" }],
          stopped: [FINDING],
        }),
        NOW - 1_000,
      ),
    ]);

    expect(textOf(chip())).toBe("gate: stopped at review");
    expect(document.querySelectorAll('[data-testid^="history-release-gate"]').length).toBe(0);
    const page = textOf(document.body);
    expect(page).not.toContain("the release cache is never invalidated after a ship");
    expect(page).not.toContain("docs: name the cache in the store guide");
    expect(page).not.toContain("a1b2c3d");
  });
});
