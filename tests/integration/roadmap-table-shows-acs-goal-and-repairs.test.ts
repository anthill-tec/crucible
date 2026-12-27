// The Roadmap's CR table gains three columns (storyboard F31, `#f31` in
// .lavish/crucible-v2-design.html): a CR's ACs, met of approved; the goal it
// serves, as declared; and its repairs both ways, the CRs it corrects and the
// CRs that correct it. The facts are the queue read's own (`QueueEntry` and
// `CrFacts` in src/types.ts): `acs`, `acsMet`, `goal`, `corrects` and
// `correctedBy`, each absent when undeclared or unreported.
//
// Drives the REAL public/app.js under happy-dom through the shared mount
// (tests/helpers/ui-mount.ts), every read answered by this file's fixture
// fetch in the board's own shapes, and the shared fake EventSource for the
// feed. Nothing sleeps. Width, scrolling and layout are the e2e suite's
// (tests/e2e/features/the-roadmap-table-scrolls-in-its-own-box-on-a-narrow-page.feature).
//
// THE CONTRACT these tests read (figures and states are pinned, never whole
// sentences or colours):
//   roadmap-table-head     carries one `[data-column]` cell per column; the
//                          three new ones are `acs`, `goal` and `repairs`,
//                          labelled ACs, goal and repairs. Every
//                          `roadmap-row` carries the same `[data-column]`
//                          cells, in the head's order.
//   [data-column="acs"]    `data-acs-state`:
//                            met        a count was reported: its text holds
//                                       the met count, then the approved one
//                                       (6/7), an honest 0 met included;
//                            awaiting   ACs approved, the CR not merged, no
//                                       count yet: its text holds the
//                                       approved count and no other number;
//                            unknown    ACs approved, the CR merged, no count
//                                       reported: its text holds the approved
//                                       count and the word unknown;
//                            unapproved no ACs approved yet: no number at all.
//                          Only `met` ever reads a met count, so none of the
//                          other three reads 0.
//   [data-column="goal"]   `data-goal-state` "declared" (its text is the goal,
//                          exactly, drawn as text) | "none" (a quiet dash,
//                          "—", and nothing else).
//   [data-column="repairs"] one `roadmap-repair` per CR the row corrects and
//                          per CR that corrects it, corrections first, each in
//                          its declared order: `data-repair` "corrects" |
//                          "corrected-by", `data-cr` the full id of the CR it
//                          reaches, its text holding that CR's number. A row
//                          with neither holds none. A click on one reaches its
//                          CR as a click on that CR's row does (selects it, and
//                          drills into it where the row would), wherever the
//                          CR is, and never also acts as a click on the row it
//                          sits in.
import { describe, test, expect, afterEach } from "bun:test";
import { actThenSettle, mountUi, settleReads, uiFetchLog, unmountUi } from "../helpers/ui-mount";
import { FakeEventSource, installEventSource, restoreEventSource } from "../helpers/stream-workspace-harness";
import { installChartLibraryFake } from "../helpers/chart-library-fake";

// ── the board ──────────────────────────────────────────────────────────────

const KEY = "proj-roadmap-facts";
const RELEASE = "1.1.0";
const SHIPPED = "1.0.0";
const TARGET = 1_798_675_200; // 2027-01-01T00:00:00Z, epoch seconds

type Status = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "COMPLETED_UNTRACKED";

interface QueueRow {
  cr: string;
  title: string;
  wave: string;
  dependsOn: string[];
  status: Status;
  seq: number;
  release: string;
  planId?: number;
  points?: number;
  lifecycle?: { state: "VOID" | "SUPERSEDED"; by?: string; reason?: string; at: number };
  goal?: string;
  corrects?: string[];
  correctedBy?: string[];
  acs?: number;
  acsMet?: number;
}

interface PlanRow {
  planId: number;
  cr: string;
  projectKey: string;
  status: "open" | "closed";
  wave: string;
  cycles: { id: number; label: string; status: string }[];
}

/** A goal far wider than any page, and one made of markup and entities. */
const LONG_GOAL = `goal-${"thegoalthatneverbreaks".repeat(10)}`;
const ODD_GOAL = `<img src="x" onerror="globalThis.__goalRan = 1"> & <b>bold</b> &amp; "quoted"`;

const row = (cr: string, seq: number, status: Status, facts: Partial<QueueRow> = {}): QueueRow => ({
  cr,
  title: `the ${cr} work`,
  wave: "13",
  dependsOn: [],
  status,
  seq,
  release: RELEASE,
  points: 3,
  ...facts,
});

/**
 * 1.0.0 (shipped) holds CR-RF-031; 1.1.0 (in focus) holds the rest.
 *   031  merged in 1.0.0, 5/5, corrected by 052 and 055
 *   052  merged, 6 of 7 met, corrects 031
 *   053  merged, 4 of 4 met, a long goal, corrected by 055
 *   054  pending, nothing approved, corrected by 057
 *   055  in flight, 3 approved and no count yet, no goal, corrects 031 and 053
 *   056  merged, 2 approved and no count reported, an odd goal, no repairs
 *   057  in flight, 0 of 6 met, corrects 054
 *   059  voided, 2 approved, a goal
 */
function boardQueue(): QueueRow[] {
  return [
    row("CR-RF-031", 5, "COMPLETED", {
      release: SHIPPED,
      wave: "12",
      planId: 31,
      acs: 5,
      acsMet: 5,
      goal: "honest board",
      correctedBy: ["CR-RF-052", "CR-RF-055"],
    }),
    row("CR-RF-052", 10, "COMPLETED", { planId: 52, acs: 7, acsMet: 6, goal: "honest board", corrects: ["CR-RF-031"] }),
    row("CR-RF-053", 20, "COMPLETED", {
      planId: 53,
      acs: 4,
      acsMet: 4,
      goal: LONG_GOAL,
      correctedBy: ["CR-RF-055"],
    }),
    row("CR-RF-054", 30, "PENDING", { goal: "honest board", correctedBy: ["CR-RF-057"] }),
    row("CR-RF-055", 40, "IN_PROGRESS", { planId: 55, acs: 3, corrects: ["CR-RF-031", "CR-RF-053"] }),
    row("CR-RF-056", 50, "COMPLETED", { planId: 56, acs: 2, goal: ODD_GOAL }),
    row("CR-RF-057", 60, "IN_PROGRESS", { planId: 57, acs: 6, acsMet: 0, goal: "release foresight", corrects: ["CR-RF-054"] }),
    row("CR-RF-059", 70, "PENDING", {
      acs: 2,
      goal: "release foresight",
      lifecycle: { state: "VOID", reason: "the surface it targeted was retired", at: Date.UTC(2026, 11, 20) },
    }),
  ];
}

const closed = (planId: number, cr: string, wave: string): PlanRow => ({
  planId,
  cr,
  projectKey: KEY,
  status: "closed",
  wave,
  cycles: [{ id: planId * 10 + 1, label: "c1", status: "done" }],
});
const open = (planId: number, cr: string): PlanRow => ({
  planId,
  cr,
  projectKey: KEY,
  status: "open",
  wave: "13",
  cycles: [
    { id: planId * 10 + 1, label: "c1", status: "done" },
    { id: planId * 10 + 2, label: "c2", status: "active" },
  ],
});

const PLANS: PlanRow[] = [
  closed(31, "CR-RF-031", "12"),
  closed(52, "CR-RF-052", "13"),
  closed(53, "CR-RF-053", "13"),
  open(55, "CR-RF-055"),
  closed(56, "CR-RF-056", "13"),
  open(57, "CR-RF-057"),
];

const PROPOSALS = [{ label: RELEASE, targetAt: TARGET, timestamp: 1_797_000_000, waves: ["13"] }];
const RELEASES = [
  { version: SHIPPED, commit: "a1b2c3d", releasedAt: 1_796_000_000, crs: ["CR-RF-031"], timestamp: 1_796_000_000_000 },
];

/** The Workflow history: 1.0.0 shipped with wave 12, 1.1.0 in progress with wave 13. */
const HISTORY = {
  ok: true,
  releases: [
    {
      labels: [RELEASE],
      state: "in progress",
      crCount: 5,
      waves: [{ wave: "13", crs: ["CR-RF-052", "CR-RF-053", "CR-RF-055", "CR-RF-056", "CR-RF-057"] }],
      workflows: [{ label: RELEASE, gateRuns: [], verificationRuns: 0 }],
    },
    {
      labels: [SHIPPED],
      state: "shipped",
      crCount: 1,
      waves: [{ wave: "12", crs: ["CR-RF-031"] }],
      workflows: [{ label: SHIPPED, gateRuns: [], verificationRuns: 0 }],
    },
  ],
};

/** What the queue read answers; a test may change it between frames. */
let queue: QueueRow[] = boardQueue();
let stream: FakeEventSource | null = null;

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function answer(raw: string): Response {
  const url = new URL(raw, "http://localhost");
  const p = url.pathname;
  if (/\/analytics\/velocity$/.test(p)) {
    return ok({
      ok: true,
      release: RELEASE,
      days: [],
      sampleDays: 0,
      week: { start: "2026-12-21", points: 0, days: [] },
      lastWeek: { start: "2026-12-14", points: 0, days: [] },
      weeks: [],
      inProgress: { points: 0, crs: [] },
    });
  }
  if (/\/analytics\/burndown$/.test(p)) {
    return ok({ ok: true, release: RELEASE, committedPoints: 0, totalPoints: 0, target: TARGET, points: [], unpointed: [] });
  }
  if (/\/analytics\/forecast$/.test(p)) {
    return ok({ ok: true, release: RELEASE, remainingPoints: 0, sampleDays: 0, status: "insufficient_history" });
  }
  if (/\/analytics\/activity$/.test(p)) return ok({ ok: false, error: "not read by the table" });
  if (/^\/api\/v2\/projects\/[^/]+\/milestones/.test(p)) return ok({ ok: true, milestones: [], totalCount: 0 });
  if (/^\/api\/v2\/projects\/[^/]+\/sessions/.test(p)) return ok({ ok: true, sessions: [], totalCount: 0 });
  if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) return ok(HISTORY);
  if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return ok({ ok: true, plans: PLANS });
  if (/^\/api\/v2\/plans$/.test(p)) return ok({ ok: true, plans: [] });
  if (/^\/api\/v2\/projects\/[^/]+\/release-proposals/.test(p)) {
    return ok({ ok: true, proposals: PROPOSALS, totalCount: PROPOSALS.length });
  }
  if (/^\/api\/v2\/projects\/[^/]+\/releases/.test(p)) return ok({ ok: true, releases: RELEASES });
  if (/^\/api\/v2\/projects\/[^/]+\/queue/.test(p)) return ok({ ok: true, entries: structuredClone(queue) });
  if (p === "/api/v2/projects") {
    return ok({
      ok: true,
      projects: [
        { key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: TARGET * 1000 },
      ],
    });
  }
  if (p.startsWith("/api/v2/agents")) return ok({ ok: true, agents: [] });
  if (p.startsWith("/api/v2/events")) return ok({ ok: true, events: [], openRuns: [] });
  if (p.startsWith("/api/v2/health")) return ok({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
  if (p.startsWith("/api/v2/quota")) return ok({ ok: true, plans: [] });
  return new Response(JSON.stringify({ ok: false, error: `unscripted url ${raw}` }), { status: 404 });
}

async function mountRoadmap(): Promise<void> {
  stream = null;
  await mountUi({
    pathname: `/p/${KEY}/roadmap`,
    fetch: answer,
    beforeBoot: () => {
      installChartLibraryFake();
      installStripLayout();
      // happy-dom lays nothing out: a drill's reveal is recorded, never scrolled.
      (HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      );
    },
  });
  if (stream === null) throw new Error("the page opened no stream");
  (stream as FakeEventSource).open();
  await settleReads();
}

/** The release strip measures its track and ruler; happy-dom lays nothing out. */
function installStripLayout(): void {
  const proto = globalThis.Element.prototype as unknown as { getBoundingClientRect: (this: Element) => DOMRect };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const testid = this.getAttribute("data-testid") ?? "";
    const box = (left: number, width: number): DOMRect =>
      ({ x: left, y: 0, left, right: left + width, top: 0, bottom: 0, width, height: 0, toJSON: () => ({}) }) as unknown as DOMRect;
    if (testid === "roadmap-strip-track") return box(0, 800);
    if (testid === "roadmap-strip-ruler") return box(0, 100);
    return box(0, 0);
  };
}

/** One feed frame of `kind` for the project, and the reads it causes. */
async function frame(kind: string): Promise<void> {
  if (stream === null) throw new Error("the page opened no stream");
  const live = stream as FakeEventSource;
  await actThenSettle(() => live.dispatch(kind, KEY));
}

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  queue = boardQueue();
  delete (globalThis as { __goalRan?: unknown }).__goalRan;
});

// ── reading the table ──────────────────────────────────────────────────────

const all = (selector: string, root: ParentNode = document): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));

const squash = (el: Element | null | undefined): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

/** Every number in `text`, in order. */
const numbersIn = (text: string): number[] => (text.match(/\d+/g) ?? []).map(Number);

const rows = (): HTMLElement[] => all('[data-testid="roadmap-row"]');
const rowCrs = (): string[] => rows().map((r) => r.getAttribute("data-cr") ?? "");

function rowFor(cr: string): HTMLElement {
  const found = rows().filter((r) => r.getAttribute("data-cr") === cr);
  expect(found, `the table draws one row for ${cr}`).toHaveLength(1);
  return found[0]!;
}

function head(): HTMLElement {
  const heads = all('[data-testid="roadmap-table-head"]');
  expect(heads, "the table draws one head").toHaveLength(1);
  return heads[0]!;
}

const columnsOf = (el: HTMLElement): string[] => all("[data-column]", el).map((c) => c.getAttribute("data-column") ?? "");

function cellOf(cr: string, column: string): HTMLElement {
  const cells = all(`[data-column="${column}"]`, rowFor(cr));
  expect(cells, `${cr}'s row has one ${column} cell`).toHaveLength(1);
  return cells[0]!;
}

const repairsOf = (cr: string): { repair: string; cr: string; text: string }[] =>
  all('[data-testid="roadmap-repair"]', cellOf(cr, "repairs")).map((link) => ({
    repair: link.getAttribute("data-repair") ?? "",
    cr: link.getAttribute("data-cr") ?? "",
    text: squash(link),
  }));

function repairLink(cr: string, to: string): HTMLElement {
  const links = all('[data-testid="roadmap-repair"]', cellOf(cr, "repairs")).filter(
    (link) => link.getAttribute("data-cr") === to,
  );
  expect(links, `${cr}'s row links once to ${to}`).toHaveLength(1);
  return links[0]!;
}

function tabIsOn(name: string): boolean {
  const tab = all('[data-testid="workspace-tab"]').find((t) => squash(t) === name);
  if (tab === undefined) throw new Error(`no workspace tab ${name}`);
  return tab.classList.contains("on");
}

const drillTargets = (): HTMLElement[] => all('[data-drill-target="true"]');

function gateFor(version: string): HTMLElement {
  const gates = all('[data-testid="roadmap-gate"]').filter((g) => g.getAttribute("data-version") === version);
  expect(gates, `the strip draws one gate for ${version}`).toHaveLength(1);
  return gates[0]!;
}

/** Where a drill landed: the address, the tab, the way back and what it marked. */
function landing(): { pathname: string; workflow: boolean; backToRoadmap: number; targets: (string | null)[][] } {
  return {
    pathname: location.pathname,
    workflow: tabIsOn("Workflow"),
    backToRoadmap: all('[data-testid="workflow-back-to-roadmap"]').length,
    targets: drillTargets().map((t) => [t.getAttribute("data-testid"), t.getAttribute("data-cr")]),
  };
}

// ── the columns ────────────────────────────────────────────────────────────

describe("the Roadmap's CR table shows each CR's ACs, goal and repairs", () => {
  test("the head carries the ACs, goal and repairs columns, and every row carries the head's columns in its order", async () => {
    await mountRoadmap();
    expect(rowCrs()).toEqual([
      "CR-RF-052",
      "CR-RF-053",
      "CR-RF-054",
      "CR-RF-055",
      "CR-RF-056",
      "CR-RF-057",
      "CR-RF-059",
    ]);
    const columns = columnsOf(head());
    for (const column of ["acs", "goal", "repairs"]) {
      expect(columns.filter((c) => c === column), `the head has one ${column} column`).toHaveLength(1);
    }
    const label = (column: string): string =>
      squash(head().querySelector(`[data-column="${column}"]`)).toLowerCase();
    expect(label("acs")).toBe("acs");
    expect(label("goal")).toBe("goal");
    expect(label("repairs")).toBe("repairs");
    // The columns the table had stay, beside the new ones.
    for (const column of ["cr", "title", "deps", "status"]) expect(columns).toContain(column);
    for (const r of rows()) {
      expect({ cr: r.getAttribute("data-cr"), columns: columnsOf(r) }).toEqual({
        cr: r.getAttribute("data-cr"),
        columns,
      });
    }
  });

  test("ACs read met of approved: 6 of 7, 4 of 4, and an honest 0 of 6", async () => {
    await mountRoadmap();
    for (const [cr, met, approved] of [
      ["CR-RF-052", 6, 7],
      ["CR-RF-053", 4, 4],
      ["CR-RF-057", 0, 6],
    ] as const) {
      const cell = cellOf(cr, "acs");
      expect({ cr, state: cell.getAttribute("data-acs-state"), numbers: numbersIn(squash(cell)) }).toEqual({
        cr,
        state: "met",
        numbers: [met, approved],
      });
    }
    // Met reads before approved, as the design draws it.
    expect(squash(cellOf("CR-RF-052", "acs"))).toContain("6/7");
  });

  test("approved and not yet met, met unknown, and nothing approved read three different ways, none of them 0", async () => {
    await mountRoadmap();
    const awaiting = cellOf("CR-RF-055", "acs");
    const unknown = cellOf("CR-RF-056", "acs");
    const unapproved = cellOf("CR-RF-054", "acs");

    expect(awaiting.getAttribute("data-acs-state")).toBe("awaiting");
    expect(unknown.getAttribute("data-acs-state")).toBe("unknown");
    expect(unapproved.getAttribute("data-acs-state")).toBe("unapproved");

    // The approved count is the one number an approved CR without a count reads.
    expect(numbersIn(squash(awaiting))).toEqual([3]);
    expect(numbersIn(squash(unknown))).toEqual([2]);
    expect(squash(unknown).toLowerCase()).toContain("unknown");
    expect(squash(awaiting).toLowerCase()).not.toContain("unknown");
    // Nothing approved reads no number at all, and is not blank.
    expect(numbersIn(squash(unapproved))).toEqual([]);
    expect(squash(unapproved)).not.toBe("");

    const texts = [squash(awaiting), squash(unknown), squash(unapproved)];
    expect(new Set(texts).size).toBe(3);
  });

  test("a goal reads as declared, and a CR without one says so in a state of its own", async () => {
    await mountRoadmap();
    for (const [cr, goal] of [
      ["CR-RF-052", "honest board"],
      ["CR-RF-053", LONG_GOAL],
      ["CR-RF-057", "release foresight"],
    ] as const) {
      const cell = cellOf(cr, "goal");
      expect({ cr, state: cell.getAttribute("data-goal-state"), text: squash(cell) }).toEqual({
        cr,
        state: "declared",
        text: goal,
      });
    }
    const none = cellOf("CR-RF-055", "goal");
    expect(none.getAttribute("data-goal-state")).toBe("none");
    const said = squash(none);
    expect(said).not.toBe("");
    for (const goal of ["honest board", "release foresight", LONG_GOAL, ODD_GOAL]) expect(said).not.toContain(goal);
  });

  test("a CR without a goal reads a quiet dash, never words that take the goal's room", async () => {
    await mountRoadmap();
    const none = cellOf("CR-RF-055", "goal");
    expect({ state: none.getAttribute("data-goal-state"), text: squash(none) }).toEqual({ state: "none", text: "—" });
    expect(none.hasAttribute("title"), "a dash has nothing more to say").toBe(false);
  });

  test("a goal is drawn as text however odd: its markup is shown, never made, and nothing in it runs", async () => {
    await mountRoadmap();
    const cell = cellOf("CR-RF-056", "goal");
    expect(cell.getAttribute("data-goal-state")).toBe("declared");
    expect(cell.textContent?.trim()).toBe(ODD_GOAL);
    expect(all("img, b", cell)).toHaveLength(0);
    expect(all('[data-testid="roadmap-table"] img')).toHaveLength(0);
    expect((globalThis as { __goalRan?: unknown }).__goalRan).toBeUndefined();
  });

  test("repairs read both ways, several to a row, each naming the CR it reaches, and a row with none holds none", async () => {
    await mountRoadmap();
    const reach = (repair: string, cr: string, number: string) => ({ repair, cr, number });
    const read = (cr: string) =>
      repairsOf(cr).map((link) => ({
        repair: link.repair,
        cr: link.cr,
        number: link.text.includes(link.cr.slice(-3)) ? link.cr.slice(-3) : `missing from "${link.text}"`,
      }));

    expect(read("CR-RF-052")).toEqual([reach("corrects", "CR-RF-031", "031")]);
    expect(read("CR-RF-055")).toEqual([
      reach("corrects", "CR-RF-031", "031"),
      reach("corrects", "CR-RF-053", "053"),
    ]);
    expect(read("CR-RF-053")).toEqual([reach("corrected-by", "CR-RF-055", "055")]);
    expect(read("CR-RF-054")).toEqual([reach("corrected-by", "CR-RF-057", "057")]);
    expect(read("CR-RF-057")).toEqual([reach("corrects", "CR-RF-054", "054")]);
    // The two directions read differently to a reader, not only to a test.
    const words = (text: string): string => text.replace(/CR-RF-|\d+/g, "").trim();
    expect(words(repairsOf("CR-RF-057")[0]!.text)).not.toBe(words(repairsOf("CR-RF-054")[0]!.text));
    expect(repairsOf("CR-RF-056")).toEqual([]);
    expect(repairsOf("CR-RF-059")).toEqual([]);
  });

  test("a voided CR's row keeps its state, its struck id and its order, and shows its ACs and goal", async () => {
    await mountRoadmap();
    const voided = rowFor("CR-RF-059");
    expect(voided.getAttribute("data-lifecycle")).toBe("VOID");
    expect(squash(voided.querySelector('[data-testid="roadmap-status-badge"]'))).toBe("VOID");
    expect(cellOf("CR-RF-059", "cr").classList.contains("dead")).toBe(true);
    expect(rowCrs().at(-1)).toBe("CR-RF-059");
    expect(cellOf("CR-RF-059", "acs").getAttribute("data-acs-state")).toBe("awaiting");
    expect(numbersIn(squash(cellOf("CR-RF-059", "acs")))).toEqual([2]);
    expect(squash(cellOf("CR-RF-059", "goal"))).toBe("release foresight");
  });
});

// ── a repair reaches its CR ────────────────────────────────────────────────

describe("a repair in the Roadmap's CR table reaches the CR it names", () => {
  test("a link to a CR in the shown release selects that CR, as a click on its row does, and not the row the link sits in", async () => {
    await mountRoadmap();
    await actThenSettle(() => repairLink("CR-RF-057", "CR-RF-054").click());

    expect(rowFor("CR-RF-054").getAttribute("data-selected")).toBe("true");
    expect(rowFor("CR-RF-057").getAttribute("data-selected")).toBe("false");
    expect(rows().filter((r) => r.getAttribute("data-selected") === "true")).toHaveLength(1);
    // A pending CR is inert, as its row is: the page stays on the Roadmap.
    expect(location.pathname).toBe(`/p/${KEY}/roadmap`);
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(drillTargets()).toHaveLength(0);
  });

  test("a link to a merged CR of another release lands where that CR's own row lands, and not on the row it sits in", async () => {
    // Where a click on CR-RF-031's own row lands, with its release in focus.
    await mountRoadmap();
    await actThenSettle(() => gateFor(SHIPPED).click());
    expect(rowCrs()).toEqual(["CR-RF-031"]);
    await actThenSettle(() => rowFor("CR-RF-031").click());
    const byRow = landing();
    // Non-vacuity: the row routes out to the Workflow and holds its target.
    expect(byRow.pathname).toBe(`/p/${KEY}`);
    expect(byRow.workflow).toBe(true);
    expect(byRow.backToRoadmap).toBe(1);
    await unmountUi();
    restoreEventSource();

    // The same CR through a repair, from the release in focus, which does not hold it.
    await mountRoadmap();
    expect(rowCrs()).not.toContain("CR-RF-031");
    await actThenSettle(() => repairLink("CR-RF-052", "CR-RF-031").click());
    expect(landing()).toEqual(byRow);
    expect(drillTargets().map((t) => t.getAttribute("data-cr"))).not.toContain("CR-RF-052");
  });

  test("a repaired-by link to a CR in flight lands on that CR's active cycles, not on the row's own CR", async () => {
    await mountRoadmap();
    await actThenSettle(() => repairLink("CR-RF-053", "CR-RF-055").click());

    expect(location.pathname).toBe(`/p/${KEY}`);
    expect(tabIsOn("Workflow")).toBe(true);
    const targets = drillTargets();
    expect(targets.map((t) => ({ testid: t.getAttribute("data-testid"), cr: t.getAttribute("data-cr") }))).toEqual([
      { testid: "workflow-cr-root", cr: "CR-RF-055" },
    ]);
  });
});

// ── a change shows by the feed ─────────────────────────────────────────────

describe("a change to a CR's facts shows in the Roadmap's CR table without a reload", () => {
  test("the next feed frame shows a newly declared goal, ACs and repair, with no read added", async () => {
    await mountRoadmap();
    expect(cellOf("CR-RF-054", "acs").getAttribute("data-acs-state")).toBe("unapproved");

    // A frame with nothing changed: the reads the feed already causes.
    let mark = uiFetchLog.length;
    await frame("events");
    const unchanged = uiFetchLog.slice(mark).map((u) => new URL(u, "http://localhost").pathname).sort();
    expect(unchanged.filter((p) => p.endsWith("/queue"))).toHaveLength(1);

    // The CR is declared on: its goal, its ACs and a correction.
    queue = boardQueue().map((entry) => {
      if (entry.cr === "CR-RF-054") {
        return { ...entry, goal: "release foresight", acs: 5, corrects: ["CR-RF-053"] };
      }
      if (entry.cr === "CR-RF-053") return { ...entry, correctedBy: ["CR-RF-054", "CR-RF-055"] };
      return entry;
    });
    mark = uiFetchLog.length;
    await frame("events");
    const changed = uiFetchLog.slice(mark).map((u) => new URL(u, "http://localhost").pathname).sort();

    expect(cellOf("CR-RF-054", "goal").getAttribute("data-goal-state")).toBe("declared");
    expect(squash(cellOf("CR-RF-054", "goal"))).toBe("release foresight");
    expect(cellOf("CR-RF-054", "acs").getAttribute("data-acs-state")).toBe("awaiting");
    expect(numbersIn(squash(cellOf("CR-RF-054", "acs")))).toEqual([5]);
    expect(repairsOf("CR-RF-054").map((l) => [l.repair, l.cr])).toEqual([
      ["corrects", "CR-RF-053"],
      ["corrected-by", "CR-RF-057"],
    ]);
    expect(repairsOf("CR-RF-053").map((l) => [l.repair, l.cr])).toEqual([
      ["corrected-by", "CR-RF-054"],
      ["corrected-by", "CR-RF-055"],
    ]);

    // The same reads as a frame that changed nothing, and none of them per CR.
    // The sessions read the page already made for the open plans' CRs
    // (`/sessions?…ofCr=…`) predates these facts and is let be; any other read
    // naming a CR would be one added per CR for its goal, ACs or repairs.
    expect(changed).toEqual(unchanged);
    const perCrReads = uiFetchLog.filter(
      (u) => u.includes("CR-RF-") && !new URL(u, "http://localhost").pathname.endsWith("/sessions"),
    );
    expect(perCrReads).toEqual([]);
  });
});
