// CR-CRU-014 §S3 — the Roadmap workspace tab + TABLE view. Drives the REAL
// production public/app.js shell inside a happy-dom window — the SAME harness
// pattern as tests/integration/workflow-tab.test.ts / tests/integration/workflow-primary-tab.test.ts:
// real VanJS/VanX vendor bundles, real public/app-logic.mjs, real
// public/app.js; `fetch` is scripted, including the C1 queue endpoint
// (GET /api/v2/projects/<key>/queue), the CR-CRU-074 releases endpoint
// (GET /api/v2/projects/<key>/releases) and the project-scoped plans endpoint
// (GET /api/v2/projects/<key>/plans) the roadmap live-overlay joins against.
//
// RED phase: expected to FAIL against CURRENT production, whose
// public/app-logic.mjs TAB_NAMES has NO "Roadmap" entry and whose
// public/app.js WorkspaceBody() ternary has no "Roadmap" branch, no Roadmap
// pane, no `roadmap-empty`/`roadmap-row` testids, and whose
// routeParse ignores the `/p/<key>/roadmap` deep-link segment — every test
// below fails at its "the Roadmap tab / pane does not exist yet" assertion.
//
// SCOPE — §S3 TABLE view ONLY. The graph-view toggle (Cytoscape) is the NEXT
// cycle and is deliberately NOT exercised here.
//
// CR-CRU-123 §S2 (2026-09-12) — THE PROJECT PANE'S 🗺 SHORTCUT IS RETIRED.
// Once CR-CRU-076 made Roadmap the LEFTMOST tab in the strip, the pane's
// second door two inches away stopped earning its space, and the user ruled
// it out. Three tests in this file named that door, and they are not all the
// same kind of test:
//   • the door's OWN test (it renders, it routes) is DELETED with it — see
//     the narration where it stood, in the §S3 describe below. Its routed
//     contract is pinned byte-for-byte by "AC1 — clicking the Roadmap TAB
//     from /p/<key> …", which drives the SURVIVING door;
//   • the two CR-CRU-079 tests that merely USED it as a way in (§S1 AC2
//     pathname parity, AC2c Back/Forward) are RE-POINTED at the tab with
//     their assertions unweakened — the pathname/pushState contract they
//     protect outlives the door that happened to drive it.
// The retired testid and its class are never spelled in `public/` or `tests/`
// again; the census at the END of this file is what enforces that, and it
// builds both needles from fragments so this tree stays free of them.
import { describe, test, expect, afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { settleDom } from "../helpers/dom-settle";
// CR-CRU-123 §S2's census walks two trees as text. The shared walker is used
// rather than a local one (tests/helpers/source-scan.ts is where CR-CRU-097
// §S6 put it, for exactly this reason).
import { listFiles } from "../helpers/source-scan";

const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VAN_SRC = readFileSync(
  path.join(REPO_ROOT, "public/vendor/van-1.5.5.nomodule.min.js"),
  "utf8",
);
const VAN_X_SRC = readFileSync(
  path.join(REPO_ROOT, "public/vendor/van-x-0.6.3.nomodule.min.js"),
  "utf8",
);
const APP_JS_SRC = readFileSync(path.join(REPO_ROOT, "public/app.js"), "utf8");
const APP_LOGIC_PATH = path.join(REPO_ROOT, "public/app-logic.mjs");

// ── Fixture shapes (queue = the GET …/queue wire contract, §S1) ────────────
type QueueStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "COMPLETED_UNTRACKED";
interface QueueEntryFixture {
  cr: string;
  title?: string;
  wave: string;
  dependsOn: string[];
  size?: string;
  status: QueueStatus;
  planId?: number;
  // CR-CRU-091/AC18 — the STORED authored position the live read publishes on
  // every entry. `listQueue` is `ORDER BY seq`, so a fixture's ARRAY order and
  // its stamped `seq` are the same authored fact arriving on two channels; a
  // fixture that permutes one without the other is not a re-authored queue.
  seq?: number;
}
interface ReleaseFixture {
  version: string;
  commit?: string;
  timestamp: number;
  /** CR-CRU-080 §S4 — the CR ids the release shipped. CR-CRU-078 §S5 scopes
   *  the table on it, so a fixture that omits it shipped nothing. */
  crs?: string[];
}
interface ProjectFixture {
  key: string;
  name: string;
  type: "backend" | "frontend";
  agentsOnline: number;
  agentsTotal: number;
  active?: boolean;
  lastActivity?: number;
  latestCoverageEventId?: string;
}
interface CycleFixture {
  id: number;
  label: string;
  status: "pending" | "active" | "done" | "skipped" | "failed";
}
interface PlanFixture {
  planId: number | string;
  cr: string;
  projectKey: string;
  status: "open" | "closed";
  track?: string;
  cycles: CycleFixture[];
}
interface MountOpts {
  pathname?: string;
  projects: ProjectFixture[];
  queue: QueueEntryFixture[];
  releases?: ReleaseFixture[];
  plans?: PlanFixture[];
}

let cacheBust = 0;

async function mountApp(opts: MountOpts): Promise<void> {
  const pathname = opts.pathname ?? "/";
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  await GlobalRegistrator.register({ url: `http://localhost${pathname}` });
  document.body.innerHTML = '<div id="app"></div>';

  (globalThis as unknown as { fetch: typeof fetch }).fetch = (async (url: string) => {
    let body: unknown;
    // Order matters: /queue and /releases both contain "/api/v2/projects".
    if (/\/api\/v2\/projects\/[^/]+\/queue/.test(url)) {
      body = { ok: true, entries: opts.queue };
    } else if (/\/api\/v2\/projects\/[^/]+\/releases/.test(url)) {
      body = { ok: true, releases: opts.releases ?? [] };
    } else if (/\/api\/v2\/projects\/[^/]+\/plans/.test(url)) {
      body = { ok: true, plans: opts.plans ?? [] };
    } else if (url.includes("/api/v2/projects")) {
      body = { ok: true, projects: opts.projects };
    } else if (url.includes("/api/v2/agents")) {
      body = { ok: true, agents: [] };
    } else if (url.includes("/api/v2/events")) {
      body = { ok: true, events: [] };
    } else if (url.includes("/api/v2/health")) {
      body = { ok: true, version: "2.0.0-test", counts: { events: 0 } };
    } else {
      throw new Error(`roadmap-pane.test.ts mountApp: unexpected fetch url ${url}`);
    }
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);

  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?roadmapPane=${cacheBust}`);

  (0, eval)(APP_JS_SRC);

  await settle();
}

async function settle(ticks = 8): Promise<void> {
  await settleDom({ ticks });
}

afterEach(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

function findByText(root: ParentNode, selector: string, text: string): HTMLElement | undefined {
  return Array.from(root.querySelectorAll(selector)).find((el) =>
    (el.textContent ?? "").trim() === text,
  ) as HTMLElement | undefined;
}

function project(overrides: Partial<ProjectFixture> & { key: string }): ProjectFixture {
  const now = Date.now();
  return {
    name: overrides.key,
    type: "backend",
    agentsOnline: 0,
    agentsTotal: 0,
    active: true,
    lastActivity: now,
    ...overrides,
  };
}

function tabButton(name: string): HTMLElement | undefined {
  return findByText(document, '[data-testid="workspace-tab"]', name);
}

function tabIsOn(name: string): boolean {
  const tab = tabButton(name);
  return tab !== undefined && tab.classList.contains("on");
}

function roadmapRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="roadmap-row"]'));
}

function roadmapRow(cr: string): HTMLElement | undefined {
  return roadmapRows().find((r) => r.getAttribute("data-cr") === cr);
}

/** The rendered row order — the CR ids, top to bottom. */
function rowOrder(): (string | null)[] {
  return roadmapRows().map((r) => r.getAttribute("data-cr"));
}

/** Every wave divider's text, in the order the table renders them. */
function waveDividerText(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="roadmap-wave-divider"]'),
  ).map((d) => (d.textContent ?? "").trim());
}

/** The CRs whose row carries an authored-order warning (CR-CRU-078 AC15). */
function warnedRows(): string[] {
  return roadmapRows()
    .filter((r) => r.querySelector('[data-testid="roadmap-order-warning"]') !== null)
    .map((r) => r.getAttribute("data-cr") ?? "");
}

/**
 * A dependency-only walk of the queue: the order a renderer that RE-DERIVES
 * sequence from `dependsOn` produces (DFS post-order, deps first). Present so
 * the AC13 fixture's disagreement with such a walk is PROVEN in the test
 * rather than asserted by comment — a fixture whose authored order and
 * dependency walk agree proves nothing about which one the renderer used.
 */
function dependencyWalk(entries: QueueEntryFixture[]): string[] {
  const byCr = new Map(entries.map((e) => [e.cr, e]));
  const visited = new Set<string>();
  const out: string[] = [];
  const visit = (cr: string, stack: Set<string>): void => {
    const entry = byCr.get(cr);
    if (entry === undefined || visited.has(cr) || stack.has(cr)) return;
    stack.add(cr);
    for (const dep of entry.dependsOn) visit(dep, stack);
    stack.delete(cr);
    visited.add(cr);
    out.push(cr);
  };
  for (const entry of entries) visit(entry.cr, new Set());
  return out;
}

// ── AC (tab-list AC) — the Roadmap tab exists and the deep-link opens it ────

describe("§S3 — Roadmap is a first-class workspace tab", () => {
  test("cold /p/<key>/roadmap load renders the workspace with the Roadmap tab `on` and its pane mounted", async () => {
    const key = "roadmap-deeplink-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Deep Link Project" })],
      queue: [],
    });

    const tab = tabButton("Roadmap");
    expect(tab).toBeDefined();
    expect(tab!.classList.contains("on")).toBe(true);
    // The Roadmap pane (empty-state here, no queue) is what mounted, not Runs.
    expect(document.querySelector('[data-testid="roadmap-empty"]')).not.toBeNull();
    expect(tabIsOn("Workflow")).toBe(false);
  });

  // CR-CRU-123 §S2 — A TEST STOOD HERE AND WAS DELETED WITH ITS SUBJECT
  // (2026-09-12). It shipped under CR-CRU-014 as "(same destination, one-rule
  // tab swap)", was renamed by CR-CRU-079 §S1/AC1/AC8 to pin the Project
  // pane's 🗺 shortcut as a DOOR onto the /p/<key>/roadmap ROUTE (navigate(),
  // pushState, with the tab FOLLOWING the route), and the user retired that
  // door. Nothing is lost by the deletion: the routed contract it asserted is
  // pinned, unweakened, by "AC1 — clicking the Roadmap TAB from /p/<key> …"
  // in the CR-CRU-079 describe below, which drives the surviving door through
  // the identical navigate()/pushState path. Narrated rather than silently
  // removed — the next reader who comes looking for the shortcut's test
  // should learn where its contract went, not conclude it was dropped.

  test("the Roadmap surface is a TAB, not a slide-over — no scrim and no overlay element exist while it is active", async () => {
    const key = "roadmap-noscrim-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "No Scrim Project" })],
      queue: [],
    });

    expect(tabIsOn("Roadmap")).toBe(true);
    // The tabs ROW stays present (a tab surface), unlike a detail overlay
    // which parks it (`workspace-tabs-parked`).
    expect(document.querySelector('[data-testid="workspace-tabs"]')).not.toBeNull();
    // No slide-over / scrim chrome of any kind.
    expect(document.querySelector(".app-scrim")).toBeNull();
    expect(document.querySelector('[data-testid="roadmap-overlay"]')).toBeNull();
  });
});

// ── CR-CRU-079 §S1 — deep-link parity: BOTH doors route, every exit routes ──
//
// Ground truth this suite fails against (verified 2026-09-05): the chip is
// `onclick: () => (state.workspaceTab = "Roadmap")`, the tab strip is
// `if (!t.disabled) state.workspaceTab = t.name`, and `navigate()` /
// `popstate` never touch the tab on a same-surface move — `route.roadmap`
// flips the tab ONCE, at boot. So neither door produces the URL, leaving the
// tab never returns it, and Back/Forward move the address bar without the
// pane. Every test here is asserted on `location.pathname` FIRST, because the
// tab half already passes and would prove nothing.
//
// Back/Forward are the REAL `history.back()` / `history.forward()` —
// happy-dom re-lands the pushState entry and dispatches `popstate` through
// the production listener — so a `replaceState` implementation (nothing to go
// back to) fails AC2c while passing AC1/AC2, exactly as the CR says it must.

describe("CR-CRU-079 §S1 — both Roadmap doors route to /p/<key>/roadmap and every exit routes back", () => {
  /** The always-enabled non-Roadmap tabs on a backend project (Coverage
   *  gates on coverage data, BDD on project type — neither is a door out
   *  that every fixture can click). */
  const EXIT_TABS = ["Workflow", "Runs", "Compile"] as const;

  test("AC1 — clicking the Roadmap TAB from /p/<key> produces location.pathname === /p/<key>/roadmap with the roadmap pane mounted", async () => {
    const key = "roadmap-route-tab-1";
    await mountApp({
      pathname: `/p/${key}`,
      projects: [project({ key, name: "Tab Door Project" })],
      queue: [],
    });
    // RE-PINNED 2026-10 (approved by the orchestrator, user ruling
    // 2026-10-07): this fixture is idle (no plans, no gate events), so it
    // now lands on Roadmap instead of the pre-ruling hard-coded Workflow.
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(location.pathname).toBe(`/p/${key}`);

    tabButton("Roadmap")!.click();
    await settle();

    expect(location.pathname).toBe(`/p/${key}/roadmap`);
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(tabIsOn("Workflow")).toBe(false);
    expect(document.querySelector('[data-testid="roadmap-empty"]')).not.toBeNull();
  });

  // CR-CRU-123 §S2 — RE-POINTED, NOT WEAKENED (2026-09-12). This test was
  // "AC2 — no door is privileged: the pathname after a tab click is
  // byte-identical to the pathname after a [🗺 shortcut] click". The second
  // door is retired, so the comparison now runs the SURVIVING door twice from
  // two cold mounts of the same fixture — which is the half of AC2 that
  // still has meaning, and the half that can still catch a regression: the
  // route a door produces must be a FUNCTION of the door, not of how the app
  // happened to get there. Every assertion of the original body is retained
  // (equality of the two pathnames, plus the ROUTE bound on each), and the
  // pathname asserted is the same byte string CR-CRU-079 §S1/AC2 pinned.
  test("AC2 — the surviving tab door's pathname is a function of the door, not of the mount: two cold /p/<key> mounts clicked through the Roadmap tab land on byte-identical pathnames", async () => {
    const key = "roadmap-route-parity-1";
    const fixtures = {
      pathname: `/p/${key}`,
      projects: [project({ key, name: "Parity Project" })],
      queue: [] as QueueEntryFixture[],
    };

    await mountApp(fixtures);
    expect(location.pathname).toBe(`/p/${key}`);
    tabButton("Roadmap")!.click();
    await settle();
    const afterFirstMount = location.pathname;

    await mountApp(fixtures);
    expect(location.pathname).toBe(`/p/${key}`);
    tabButton("Roadmap")!.click();
    await settle();
    const afterSecondMount = location.pathname;

    expect(afterFirstMount).toBe(afterSecondMount);
    // Bound: "identical" must mean identical at the ROUTE, not both still
    // sitting on /p/<key> — a door that navigates nowhere fails here.
    expect(afterFirstMount).toBe(`/p/${key}/roadmap`);
    expect(afterSecondMount).toBe(`/p/${key}/roadmap`);
  });

  test("AC2b — from /p/<key>/roadmap, clicking ANY other workspace tab returns location.pathname to /p/<key> with that tab on and the roadmap pane gone", async () => {
    for (const exitTab of EXIT_TABS) {
      const key = `roadmap-route-exit-${exitTab.toLowerCase()}`;
      await mountApp({
        pathname: `/p/${key}/roadmap`,
        projects: [project({ key, name: `Exit via ${exitTab}` })],
        queue: [],
      });
      expect(tabIsOn("Roadmap")).toBe(true);
      expect(location.pathname).toBe(`/p/${key}/roadmap`);

      tabButton(exitTab)!.click();
      await settle();

      // The address bar must not keep claiming `roadmap` while another pane
      // is on screen — that URL would be silently shareable.
      expect(location.pathname).toBe(`/p/${key}`);
      expect(tabIsOn(exitTab)).toBe(true);
      expect(tabIsOn("Roadmap")).toBe(false);
      expect(document.querySelector('[data-testid="roadmap-empty"]')).toBeNull();
    }
  });

  // CR-CRU-123 §S2 — RE-POINTED, NOT WEAKENED (2026-09-12). Was "after chip
  // in and tab out…": the way IN was the retired 🗺 shortcut, incidental to
  // everything this test asserts. The way in is now the surviving tab; the
  // pushState/Back/Forward contract below — two pushed entries, Back landing
  // the roadmap pane at its own pathname, Forward returning — is CR-CRU-079
  // §S1/AC2c's, assertion for assertion, unchanged.
  test("AC2c — after tab in and tab out, browser Back re-renders the roadmap at /p/<key>/roadmap and Forward returns to /p/<key> (pushState, not replaceState)", async () => {
    const key = "roadmap-route-history-1";
    await mountApp({
      pathname: `/p/${key}`,
      projects: [project({ key, name: "History Project" })],
      queue: [],
    });
    const entriesAtStart = history.length;

    // In through the Roadmap tab…
    tabButton("Roadmap")!.click();
    await settle();
    expect(location.pathname).toBe(`/p/${key}/roadmap`);

    // …out through another tab.
    tabButton("Runs")!.click();
    await settle();
    expect(location.pathname).toBe(`/p/${key}`);
    expect(tabIsOn("Runs")).toBe(true);
    // Two routed moves = two pushed entries. A replaceState door leaves the
    // stack where it started and has nothing for Back to land on.
    expect(history.length).toBe(entriesAtStart + 2);

    history.back();
    await settle();

    // Back: the URL AND the pane — the tab follows the route on popstate.
    expect(location.pathname).toBe(`/p/${key}/roadmap`);
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(tabIsOn("Runs")).toBe(false);
    expect(document.querySelector('[data-testid="roadmap-empty"]')).not.toBeNull();

    history.forward();
    await settle();

    // RE-PINNED 2026-10 (approved by the orchestrator, user ruling
    // 2026-10-07): leaving the Roadmap segment follows the landing rule, and
    // this fixture is idle (no plans, no gate events), so it lands on the
    // Roadmap (was: off the Roadmap, under the pre-ruling Workflow fallback).
    expect(location.pathname).toBe(`/p/${key}`);
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(document.querySelector('[data-testid="roadmap-empty"]')).not.toBeNull();
  });

  test("AC6 — a PENDING row and a COMPLETED_UNTRACKED row stay inert under routing: after entering through the Roadmap tab, clicking either changes neither the tab nor the pathname, and pushes no history entry", async () => {
    const key = "roadmap-route-inert-1";
    await mountApp({
      pathname: `/p/${key}`,
      projects: [project({ key, name: "Inert Rows Project" })],
      queue: [
        { cr: "CR-RM-080", title: "Not yet planned", wave: "5", dependsOn: [], status: "PENDING" },
        { cr: "CR-RM-081", title: "Shipped untracked", wave: "5", dependsOn: [], status: "COMPLETED_UNTRACKED" },
      ],
    });

    // Enter through a DOOR, not a cold load, so the pathname under test is
    // one the app produced — and so an inert row that quietly routed OUT
    // would be caught against a URL that was routed IN.
    tabButton("Roadmap")!.click();
    await settle();
    expect(location.pathname).toBe(`/p/${key}/roadmap`);
    expect(tabIsOn("Roadmap")).toBe(true);
    const entriesOnRoadmap = history.length;

    for (const cr of ["CR-RM-080", "CR-RM-081"]) {
      const row = roadmapRow(cr);
      expect(row).toBeDefined();
      expect(row!.getAttribute("data-drill-source")).toBeNull();

      row!.click();
      await settle();

      expect(location.pathname).toBe(`/p/${key}/roadmap`);
      expect(tabIsOn("Roadmap")).toBe(true);
      expect(tabIsOn("Workflow")).toBe(false);
      expect(history.length).toBe(entriesOnRoadmap);
    }
  });
});

// ── AC (roadmap-empty AC) — the Model-B imperative empty state ──────────────

describe("§S3 — Roadmap empty state carries the register imperative", () => {
  test("with no queue registered the Roadmap pane renders `roadmap-empty` containing exactly `POST /projects/<key>/queue`", async () => {
    const key = "roadmap-empty-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Empty Roadmap Project" })],
      queue: [],
    });

    const empty = document.querySelector<HTMLElement>('[data-testid="roadmap-empty"]');
    expect(empty).not.toBeNull();
    // The imperative names the tool the way §S3 pins it — a LITERAL `<key>`
    // placeholder, the same copy an orchestrator sees in the tool.
    expect(empty!.textContent ?? "").toContain("POST /projects/<key>/queue");
    // bound: no data rows when the queue is empty.
    expect(roadmapRows().length).toBe(0);
  });
});

// ── AC13/AC15 (rows carry the authored order) — one row per CR, as authored ──
//
// CORRECTED by CR-CRU-078 §S6, and the correction is the point of the cycle.
// This suite previously asserted rows in DEPENDS-ON (topological) order, on a
// fixture "deliberately POSTed out of order so a plain seq-order render would
// fail" — it encoded `roadmapTopoOrder`'s re-sequencing as the contract. §S6
// retires that: topology VALIDATES, it does not re-sequence. The fixture is
// kept EXACTLY as it was, because an authored order that disagrees with a
// dependency walk is now the interesting case rather than the broken one; only
// the expected order flips to the authored one, and the inverted row's AC15
// warning is asserted where the reshuffle used to be.

describe("CR-CRU-078 §S6/AC13 — Roadmap table renders CR rows in the AUTHORED order", () => {
  test("rows appear in the order the queue publishes (never re-derived from depends-on), one per CR, each carrying CR · title · wave · depends-on chips · status badge matching GET /queue", async () => {
    const key = "roadmap-topo-1";
    // The authored order places CR-RM-003 before CR-RM-002, which it depends
    // on: an authoring error, and therefore an AC15 warning — never a licence
    // to reshuffle. `seq` is stamped to match, since `listQueue` is
    // `ORDER BY seq` and the two channels cannot disagree on the wire.
    const queue: QueueEntryFixture[] = [
      { cr: "CR-RM-003", title: "Third", wave: "5", dependsOn: ["CR-RM-002"], status: "PENDING", seq: 10 },
      { cr: "CR-RM-001", title: "First", wave: "5", dependsOn: [], status: "COMPLETED", planId: 71, seq: 20 },
      { cr: "CR-RM-002", title: "Second", wave: "5", dependsOn: ["CR-RM-001"], status: "IN_PROGRESS", planId: 72, seq: 30 },
    ];
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Topo Project" })],
      queue,
      plans: [
        { planId: 71, cr: "CR-RM-001", projectKey: key, status: "closed", cycles: [{ id: 1, label: "C1", status: "done" }] },
        { planId: 72, cr: "CR-RM-002", projectKey: key, status: "open", cycles: [{ id: 2, label: "C1", status: "active" }] },
      ],
    });

    // Non-vacuity: the authored order really does disagree with a dependency
    // walk, so this assertion can only pass on a renderer that carries the
    // authored order rather than deriving one.
    expect(dependencyWalk(queue)).not.toEqual(queue.map((e) => e.cr));
    expect(rowOrder()).toEqual(["CR-RM-003", "CR-RM-001", "CR-RM-002"]);

    // AC15 — the inversion is FLAGGED on its own row, and only there.
    expect(warnedRows()).toEqual(["CR-RM-003"]);

    // Row content — CR id, brief title, and the derived status badge.
    // CR-CRU-078 §S5/AC12 RETIRED the unconditional wave cell this line used
    // to assert: every row here sits in wave 5, and a column whose every cell
    // repeats one value states nothing the region does not. The absence is
    // asserted below rather than left implicit.
    const second = roadmapRow("CR-RM-002")!;
    expect(second.textContent ?? "").toContain("CR-RM-002");
    expect(second.textContent ?? "").toContain("Second");
    expect(second.querySelector('[data-column="wave"]')).toBeNull();
    const badge = second.querySelector<HTMLElement>('[data-testid="roadmap-status-badge"]');
    expect(badge).not.toBeNull();
    expect((badge!.textContent ?? "").trim()).toBe("IN_PROGRESS");

    // depends-on rendered as chips (not free text), naming the upstream CR.
    //
    // CR-CRU-102 §S1/AC2 — in the BARE form, which on THIS fixture is the
    // abbreviating branch: `CR-RM-002` and `CR-RM-001` share `CR-RM-00`,
    // which trims back over both digits to `CR-RM-`, leaving `001` — entirely
    // digits, so `001` renders. The full id is unchanged in `dependsOn` and
    // in `data-cr`, which is what every consumer resolves on (AC3); this is
    // the rendering only. The suites whose synthetic ids have no numeric tail
    // (`CR-W1-A`, `CR-H-M02`, `CR-D-11` beside `CR-K-1`) still show FULL ids
    // and are deliberately untouched — that is AC7's fallback, not a
    // regression.
    const chips = Array.from(
      second.querySelectorAll<HTMLElement>('[data-testid="roadmap-depends-chip"]'),
    ).map((c) => (c.textContent ?? "").trim());
    expect(chips).toEqual(["001"]);
    // The row still publishes the full id it was authored with.
    expect(second.getAttribute("data-cr")).toBe("CR-RM-002");

    // Each derived status badge matches GET /queue exactly.
    expect(
      (roadmapRow("CR-RM-001")!.querySelector('[data-testid="roadmap-status-badge"]')!.textContent ?? "").trim(),
    ).toBe("COMPLETED");
    expect(
      (roadmapRow("CR-RM-003")!.querySelector('[data-testid="roadmap-status-badge"]')!.textContent ?? "").trim(),
    ).toBe("PENDING");
  });
});

// ── AC (topological-rows AC, dividers) — wave + release boundary rows ───────

// CR-CRU-078 §S5 RETIRED the release-boundary divider this suite also
// asserted. It existed because the table rendered the WHOLE project and had
// to mark where one release ended; §S5 scopes the table to ONE focused
// release, so an in-table release boundary can no longer occur — the boundary
// IS the table. The wave divider, which §S6/AC16 keeps, is asserted here as
// before, now inside the focused release's own region.
describe("§S3 — Roadmap table carries wave boundary dividers", () => {
  test("a wave-boundary divider heads the change into a new wave, inside the focused release's rows", async () => {
    const key = "roadmap-dividers-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Dividers Project" })],
      queue: [
        { cr: "CR-RM-010", title: "Wave five A", wave: "5", dependsOn: [], status: "COMPLETED", planId: 81 },
        { cr: "CR-RM-011", title: "Wave six A", wave: "6", dependsOn: ["CR-RM-010"], status: "PENDING" },
      ],
      // Membership is the ledger's `crs` (CR-CRU-080 §S4): with the release
      // focused, these are the rows the table shows.
      releases: [
        {
          version: "0.1.0",
          commit: "abc1234",
          timestamp: Date.now(),
          crs: ["CR-RM-010", "CR-RM-011"],
        },
      ],
      plans: [
        { planId: 81, cr: "CR-RM-010", projectKey: key, status: "closed", cycles: [{ id: 1, label: "C1", status: "done" }] },
      ],
    });

    // A wave-boundary divider marks the transition into wave 6.
    const waveDividers = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="roadmap-wave-divider"]'),
    );
    expect(waveDividers.length).toBeGreaterThan(0);
    expect(waveDividers.some((d) => (d.textContent ?? "").includes("6"))).toBe(true);

    // The release is stated by the strip and the flowchart gate now, not by a
    // divider between rows.
    expect(document.querySelectorAll('[data-testid="roadmap-release-divider"]').length).toBe(0);
    expect(
      document
        .querySelector('[data-testid="roadmap-flow-gate"]')
        ?.getAttribute("data-version") ?? "",
    ).toBe("0.1.0");

    // Execution sequence: the wave-5 CR row precedes the wave-6 CR row.
    const order = roadmapRows().map((r) => r.getAttribute("data-cr"));
    expect(order.indexOf("CR-RM-010")).toBeLessThan(order.indexOf("CR-RM-011"));
  });
});

// ── AC (topological-rows AC, row interactions) — highlight + tab swap ───────

describe("§S3 — Roadmap row interactions swap tabs by status", () => {
  test("the open-plan (IN_PROGRESS) row carries the active highlight and clicking it swaps to the Workflow tab (one-rule, no overlay)", async () => {
    const key = "roadmap-open-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Open Plan Project" })],
      queue: [
        { cr: "CR-RM-020", title: "Running now", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 91 },
      ],
      plans: [
        { planId: 91, cr: "CR-RM-020", projectKey: key, status: "open", track: "track-1", cycles: [{ id: 1, label: "C1", status: "active" }] },
      ],
    });

    const row = roadmapRow("CR-RM-020");
    expect(row).toBeDefined();
    // The open-plan row is the one carrying the active highlight.
    expect(row!.getAttribute("data-active")).toBe("true");

    row!.click();
    await settle();

    // A one-rule tab swap — Workflow becomes active, no overlay opens.
    expect(tabIsOn("Workflow")).toBe(true);
    expect(document.querySelector('[data-testid="workspace-tabs-parked"]')).toBeNull();
  });

  test("a PENDING row is inert beyond its badge (clicking it does NOT change tab); a COMPLETED row swaps to the Workflow tab", async () => {
    const key = "roadmap-status-clicks-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Status Clicks Project" })],
      queue: [
        { cr: "CR-RM-030", title: "Pending one", wave: "5", dependsOn: [], status: "PENDING" },
        { cr: "CR-RM-031", title: "Done one", wave: "5", dependsOn: [], status: "COMPLETED", planId: 95 },
      ],
      plans: [
        { planId: 95, cr: "CR-RM-031", projectKey: key, status: "closed", cycles: [{ id: 1, label: "C1", status: "done" }] },
      ],
    });

    // PENDING: inert — the Roadmap tab stays active, Workflow does not.
    const pending = roadmapRow("CR-RM-030")!;
    expect(pending.getAttribute("data-active")).not.toBe("true");
    pending.click();
    await settle();
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(tabIsOn("Workflow")).toBe(false);

    // COMPLETED: lands on the Workflow tab (its expanded history group).
    roadmapRow("CR-RM-031")!.click();
    await settle();
    expect(tabIsOn("Workflow")).toBe(true);
  });
});

// ── AC (live-overlay AC) — lane badge + cycle position vs plain highlight ───

describe("§S3 — Roadmap live execution overlay (multi-track vs single-track)", () => {
  test("with two open plans on track-1/track-2, each in-progress row shows its lane badge + live cycle position (track-N ▶ cycle a/b)", async () => {
    const key = "roadmap-multitrack-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Multi Track Project" })],
      queue: [
        { cr: "CR-RM-040", title: "Lane one", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 201 },
        { cr: "CR-RM-041", title: "Lane two", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 202 },
      ],
      plans: [
        {
          planId: 201,
          cr: "CR-RM-040",
          projectKey: key,
          status: "open",
          track: "track-1",
          cycles: [
            { id: 1, label: "C1", status: "active" },
            { id: 2, label: "C2", status: "pending" },
          ],
        },
        {
          planId: 202,
          cr: "CR-RM-041",
          projectKey: key,
          status: "open",
          track: "track-2",
          cycles: [
            { id: 3, label: "C1", status: "done" },
            { id: 4, label: "C2", status: "active" },
            { id: 5, label: "C3", status: "pending" },
          ],
        },
      ],
    });

    const laneOne = roadmapRow("CR-RM-040")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-lane-badge"]',
    );
    expect(laneOne).not.toBeNull();
    const laneOneText = (laneOne!.textContent ?? "").trim();
    expect(laneOneText).toContain("track-1");
    expect(laneOneText).toContain("▶");
    expect(laneOneText).toContain("cycle 1/2");

    const laneTwo = roadmapRow("CR-RM-041")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-lane-badge"]',
    );
    expect(laneTwo).not.toBeNull();
    const laneTwoText = (laneTwo!.textContent ?? "").trim();
    expect(laneTwoText).toContain("track-2");
    expect(laneTwoText).toContain("cycle 2/3");
  });

  test("a single-track project's active row shows the plain highlight with NO lane badge", async () => {
    const key = "roadmap-singletrack-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Single Track Project" })],
      queue: [
        { cr: "CR-RM-050", title: "Only lane", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 301 },
      ],
      plans: [
        {
          planId: 301,
          cr: "CR-RM-050",
          projectKey: key,
          status: "open",
          track: "track-1",
          cycles: [{ id: 1, label: "C1", status: "active" }],
        },
      ],
    });

    const row = roadmapRow("CR-RM-050")!;
    // Plain active highlight, but no lane noise for a single-track project.
    expect(row.getAttribute("data-active")).toBe("true");
    expect(row.querySelector('[data-testid="roadmap-lane-badge"]')).toBeNull();
  });

  // A plan filed with no track (no $WORKFLOW_ROLE) carries no `track` on the
  // wire. Its lane badge names it the way the multi-track queue names a CR
  // with no track — `no track` — and never interpolates the missing field.
  test("a trackless open plan's lane badge reads `no track ▶ cycle a/b`, while a tracked open plan beside it still reads its own track", async () => {
    const key = "roadmap-trackless-lane-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Trackless Lane Project" })],
      queue: [
        { cr: "LANE-NONE-A", title: "No track, cycle running", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 401 },
        { cr: "LANE-TWO-B", title: "Track two, cycle running", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 402 },
      ],
      plans: [
        {
          planId: 401,
          cr: "LANE-NONE-A",
          projectKey: key,
          status: "open",
          cycles: [
            { id: 11, label: "C1", status: "active" },
            { id: 12, label: "C2", status: "pending" },
          ],
        },
        {
          planId: 402,
          cr: "LANE-TWO-B",
          projectKey: key,
          status: "open",
          track: "track-2",
          cycles: [
            { id: 13, label: "C1", status: "done" },
            { id: 14, label: "C2", status: "active" },
            { id: 15, label: "C3", status: "pending" },
          ],
        },
      ],
    });

    const badges = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="roadmap-lane-badge"]'),
    );
    // Exactly the two in-progress rows carry a badge — no more, no fewer.
    expect(badges.length).toBe(2);

    const trackless = roadmapRow("LANE-NONE-A")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-lane-badge"]',
    );
    expect(trackless).not.toBeNull();
    expect((trackless!.textContent ?? "").trim()).toBe("no track ▶ cycle 1/2");

    const tracked = roadmapRow("LANE-TWO-B")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-lane-badge"]',
    );
    expect(tracked).not.toBeNull();
    expect((tracked!.textContent ?? "").trim()).toBe("track-2 ▶ cycle 2/3");

    for (const badge of badges) {
      expect(badge.textContent ?? "").not.toContain("undefined");
    }
  });

  test("two trackless open plans left on a board from before the one-open-plan guard both read `no track ▶`, with and without an active cycle, and never `undefined`", async () => {
    const key = "roadmap-trackless-lane-2";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Trackless Solo Project" })],
      queue: [
        { cr: "LANE-NONE-C", title: "No track, between cycles", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 501 },
        { cr: "LANE-NONE-D", title: "No track, cycle running", wave: "5", dependsOn: [], status: "IN_PROGRESS", planId: 502 },
      ],
      plans: [
        {
          planId: 501,
          cr: "LANE-NONE-C",
          projectKey: key,
          status: "open",
          // No cycle is active: the badge has no position to show.
          cycles: [
            { id: 21, label: "C1", status: "done" },
            { id: 22, label: "C2", status: "pending" },
          ],
        },
        {
          planId: 502,
          cr: "LANE-NONE-D",
          projectKey: key,
          status: "open",
          cycles: [
            { id: 23, label: "C1", status: "done" },
            { id: 24, label: "C2", status: "active" },
          ],
        },
      ],
    });

    const badges = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="roadmap-lane-badge"]'),
    );
    expect(badges.length).toBe(2);

    const between = roadmapRow("LANE-NONE-C")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-lane-badge"]',
    );
    expect(between).not.toBeNull();
    expect((between!.textContent ?? "").trim()).toBe("no track ▶");

    const running = roadmapRow("LANE-NONE-D")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-lane-badge"]',
    );
    expect(running).not.toBeNull();
    expect((running!.textContent ?? "").trim()).toBe("no track ▶ cycle 2/2");

    for (const badge of badges) {
      expect(badge.textContent ?? "").not.toContain("undefined");
    }
  });
});

// ── CR-CRU-083 §S2 + AC3/AC7 — the fourth derived status, COMPLETED_UNTRACKED ─
// A CR that shipped in a release but carries NO plan record: completed, with
// its execution history absent. §S2 names both the wire value and the badge
// copy, so both are contract surface asserted verbatim here.

describe("CR-CRU-083 §S2 — COMPLETED_UNTRACKED is a distinct roadmap consumer state", () => {
  test("AC3 — the untracked row's badge reads `completed · tracking absent` on its own status class, and a COMPLETED sibling still reads COMPLETED", async () => {
    const key = "roadmap-untracked-badge-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Untracked Completion Project" })],
      queue: [
        // Shipped inside a release, no plan record → no planId on the wire.
        { cr: "CR-RM-060", title: "Shipped untracked", wave: "5", dependsOn: [], status: "COMPLETED_UNTRACKED" },
        { cr: "CR-RM-061", title: "Shipped tracked", wave: "5", dependsOn: [], status: "COMPLETED", planId: 96 },
      ],
      plans: [
        { planId: 96, cr: "CR-RM-061", projectKey: key, status: "closed", cycles: [{ id: 1, label: "C1", status: "done" }] },
      ],
    });

    const untracked = roadmapRow("CR-RM-060");
    expect(untracked).toBeDefined();
    const badge = untracked!.querySelector<HTMLElement>('[data-testid="roadmap-status-badge"]');
    expect(badge).not.toBeNull();
    // §S2 verbatim copy: middle dot U+00B7, single spaces.
    expect((badge!.textContent ?? "").trim()).toBe("completed · tracking absent");
    expect(Array.from(badge!.classList)).toContain("completed_untracked");

    // AC3 — the two completion states never collapse into one badge.
    const tracked = roadmapRow("CR-RM-061")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-status-badge"]',
    )!;
    expect((tracked.textContent ?? "").trim()).toBe("COMPLETED");
    expect(Array.from(tracked.classList)).toContain("completed");
    expect(Array.from(tracked.classList)).not.toContain("completed_untracked");
  });

  test("AC7 — clicking an untracked row is inert (there is no plan to land on); a COMPLETED row in the same table still swaps to Workflow", async () => {
    const key = "roadmap-untracked-clicks-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Untracked Clicks Project" })],
      queue: [
        { cr: "CR-RM-070", title: "Shipped untracked", wave: "5", dependsOn: [], status: "COMPLETED_UNTRACKED" },
        { cr: "CR-RM-071", title: "Shipped tracked", wave: "5", dependsOn: [], status: "COMPLETED", planId: 97 },
      ],
      plans: [
        { planId: 97, cr: "CR-RM-071", projectKey: key, status: "closed", cycles: [{ id: 1, label: "C1", status: "done" }] },
      ],
    });

    // Inert exactly like PENDING: no highlight, no tab change.
    const untracked = roadmapRow("CR-RM-070")!;
    expect(untracked.getAttribute("data-active")).not.toBe("true");
    untracked.click();
    await settle();
    expect(tabIsOn("Roadmap")).toBe(true);
    expect(tabIsOn("Workflow")).toBe(false);

    // The tracked sibling DOES land on Workflow — inertness is a distinction,
    // not a dead surface.
    roadmapRow("CR-RM-071")!.click();
    await settle();
    expect(tabIsOn("Workflow")).toBe(true);
  });
});

// ── CR-CRU-078 §S6 — the live repeated-wave shape, reproduced ───────────────
//
// THE DEFECT, exactly as the live board showed it: `roadmapTopoOrder` walks
// `dependsOn` depth-first and pulls a CR whose dependency is authored LATER
// forward, so the wave-contiguous authored order is shredded and the wave
// dividers repeat — `Wave 1,2,3,4,3,4,5,6,5,6,5`.
//
// This fixture reproduces that string byte-for-byte. The authored order is
// wave-contiguous (1,1,3,3,4,4,5,5,5,6,6 by wave), and THREE rows are authored
// before a dependency of their own: CR-RM-105 (dep CR-RM-104), CR-RM-109 (dep
// CR-RM-108) and CR-RM-111 (dep CR-RM-110). A depth-first walk therefore pulls
// 104, 108 and 110 forward, producing the interleaving above; carrying the
// authored order produces each wave exactly once.
const INTERLEAVED_QUEUE: QueueEntryFixture[] = [
  { cr: "CR-RM-101", title: "One", wave: "1", dependsOn: [], status: "COMPLETED", seq: 10 },
  { cr: "CR-RM-102", title: "Two", wave: "2", dependsOn: ["CR-RM-101"], status: "COMPLETED", seq: 20 },
  { cr: "CR-RM-103", title: "Three", wave: "3", dependsOn: ["CR-RM-102"], status: "COMPLETED", seq: 30 },
  { cr: "CR-RM-105", title: "Five", wave: "3", dependsOn: ["CR-RM-104"], status: "PENDING", seq: 40 },
  { cr: "CR-RM-104", title: "Four", wave: "4", dependsOn: ["CR-RM-103"], status: "COMPLETED", seq: 50 },
  { cr: "CR-RM-106", title: "Six", wave: "4", dependsOn: ["CR-RM-104"], status: "PENDING", seq: 60 },
  { cr: "CR-RM-107", title: "Seven", wave: "5", dependsOn: ["CR-RM-106"], status: "PENDING", seq: 70 },
  { cr: "CR-RM-109", title: "Nine", wave: "5", dependsOn: ["CR-RM-108"], status: "PENDING", seq: 80 },
  { cr: "CR-RM-111", title: "Eleven", wave: "5", dependsOn: ["CR-RM-110"], status: "PENDING", seq: 90 },
  { cr: "CR-RM-108", title: "Eight", wave: "6", dependsOn: ["CR-RM-107"], status: "PENDING", seq: 100 },
  { cr: "CR-RM-110", title: "Ten", wave: "6", dependsOn: ["CR-RM-109"], status: "PENDING", seq: 110 },
];

/** The wave dividers a divider-per-wave-CHANGE render emits over the walk. */
const REPEATED_WAVES = [1, 2, 3, 4, 3, 4, 5, 6, 5, 6, 5].map((w) => `Wave ${w}`);

describe("CR-CRU-078 §S6/AC16 — no wave is rendered twice inside one region", () => {
  test("the live repeated sequence (Wave 1,2,3,4,3,4,5,6,5,6,5) is gone: each wave heads its rows exactly once, in authored first-appearance order", async () => {
    const key = "roadmap-waves-1";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Interleaved Waves Project" })],
      queue: INTERLEAVED_QUEUE,
    });

    // Non-vacuity: a dependency walk really does interleave this fixture's
    // waves into the live sequence, so the assertion below is a claim about a
    // shape that reproduces the defect rather than about a tidy queue.
    const walkWaves = dependencyWalk(INTERLEAVED_QUEUE).map(
      (cr) => `Wave ${INTERLEAVED_QUEUE.find((e) => e.cr === cr)!.wave}`,
    );
    expect(walkWaves).toEqual(REPEATED_WAVES);

    const dividers = waveDividerText();
    expect(dividers).toEqual(["Wave 1", "Wave 2", "Wave 3", "Wave 4", "Wave 5", "Wave 6"]);
    // Stated as its own claim, so a future render that adds chrome still owes
    // uniqueness: no wave label appears twice.
    expect(new Set(dividers).size).toBe(dividers.length);
  });

  test("AC13 — and the rows themselves keep the authored order, dependency inversions and all", async () => {
    const key = "roadmap-waves-2";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Interleaved Waves Project" })],
      queue: INTERLEAVED_QUEUE,
    });

    const authored = INTERLEAVED_QUEUE.map((e) => e.cr);
    expect(dependencyWalk(INTERLEAVED_QUEUE)).not.toEqual(authored);
    expect(rowOrder()).toEqual(authored);
  });

  test("AC15 — every inverted row is warned, and no other row is; the warning names the dependency", async () => {
    const key = "roadmap-waves-3";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "Interleaved Waves Project" })],
      queue: INTERLEAVED_QUEUE,
    });

    expect(warnedRows()).toEqual(["CR-RM-105", "CR-RM-109", "CR-RM-111"]);
    // The warning is actionable: it says WHICH dependency is authored later.
    const warning = roadmapRow("CR-RM-105")!.querySelector<HTMLElement>(
      '[data-testid="roadmap-order-warning"]',
    )!;
    expect(warning.getAttribute("title") ?? "").toContain("CR-RM-104");
  });

  test("AC16 — a single wave carries no information, so it renders no wave chrome at all", async () => {
    const key = "roadmap-waves-4";
    await mountApp({
      pathname: `/p/${key}/roadmap`,
      projects: [project({ key, name: "One Wave Project" })],
      queue: [
        { cr: "CR-RM-121", title: "A", wave: "7", dependsOn: [], status: "COMPLETED", seq: 10 },
        { cr: "CR-RM-122", title: "B", wave: "7", dependsOn: ["CR-RM-121"], status: "PENDING", seq: 20 },
        { cr: "CR-RM-123", title: "C", wave: "7", dependsOn: ["CR-RM-122"], status: "PENDING", seq: 30 },
      ],
    });

    // The rows are there — the absence below is chrome, not an empty table.
    expect(roadmapRows().length).toBe(3);
    expect(waveDividerText()).toEqual([]);
    // A clean authoring warns nowhere: the AC15 assertions above are not a
    // warning the table paints on every row.
    expect(warnedRows()).toEqual([]);
  });
});

// ── CR-CRU-078 §S6/AC14 — the authored order is EDITABLE ───────────────────
//
// Re-registering the queue with two CRs swapped is the orchestrator changing
// its mind, and the render owes it obedience. The pair shares a wave and a
// dependency, so nothing but the authoring can order them — and `seq` is
// re-stamped rather than the array merely permuted, because `listQueue` is
// `ORDER BY seq` and a permutation without a re-stamp is not a re-authored
// queue at all (CR-CRU-091/AC18).

describe("CR-CRU-078 §S6/AC14 — swapping two CRs in the queue swaps their rows", () => {
  const ROOT: QueueEntryFixture = {
    cr: "CR-RM-130",
    title: "Shared prerequisite",
    wave: "2",
    dependsOn: [],
    status: "COMPLETED",
    seq: 10,
  };
  const pair = (first: string, second: string): QueueEntryFixture[] => [
    ROOT,
    { cr: first, title: first, wave: "3", dependsOn: [ROOT.cr], status: "PENDING", seq: 20 },
    { cr: second, title: second, wave: "3", dependsOn: [ROOT.cr], status: "PENDING", seq: 30 },
  ];

  test("as authored the rows read 131 then 132; re-authored the other way round they read 132 then 131, with nothing else changed", async () => {
    await mountApp({
      pathname: "/p/roadmap-editable-1/roadmap",
      projects: [project({ key: "roadmap-editable-1", name: "Editable Order Project" })],
      queue: pair("CR-RM-131", "CR-RM-132"),
    });
    expect(rowOrder()).toEqual([ROOT.cr, "CR-RM-131", "CR-RM-132"]);
    // Neither ordering is an authoring error, so neither is warned.
    expect(warnedRows()).toEqual([]);

    await mountApp({
      pathname: "/p/roadmap-editable-2/roadmap",
      projects: [project({ key: "roadmap-editable-2", name: "Editable Order Project" })],
      queue: pair("CR-RM-132", "CR-RM-131"),
    });
    expect(rowOrder()).toEqual([ROOT.cr, "CR-RM-132", "CR-RM-131"]);
    expect(warnedRows()).toEqual([]);
  });
});

// ── CR-CRU-123 §S2 — the duplicated Project-pane door is GONE ──────────────
//
// RED phase (2026-09-12): both tests below FAIL against current production,
// which still renders the retired 🗺 shortcut out of `ProjectPane` — two
// source lines in `public/app.js`, the testid and its `app-`-prefixed class.
// There is no stylesheet rule to remove alongside them: a full-repo census
// found that class emitted into the DOM and styled NOWHERE, so §S2 is a
// deletion and nothing else.
//
// Both needles are ASSEMBLED FROM FRAGMENTS rather than written out, for one
// reason: the census below asserts that neither string occurs anywhere under
// `public/` or `tests/`, and a test that spells its own needle could never
// pass. The fragments are the whole trick — no exclusion list, no
// self-exemption, nothing for a later reader to mistake for a loophole.
const RETIRED_DOOR_TESTID = ["roadmap", "chip"].join("-");
const RETIRED_DOOR_CLASS = `app-${RETIRED_DOOR_TESTID}`;

describe("CR-CRU-123 §S2 — the Project pane's retired 🗺 shortcut renders nowhere, and its name survives only in the docs", () => {
  test("the workspace Project pane renders no 🗺 shortcut on /p/<key> OR on /p/<key>/roadmap, while the tab strip's Roadmap door and the rest of the pane are untouched", async () => {
    const key = "roadmap-door-removed-1";
    for (const pathname of [`/p/${key}`, `/p/${key}/roadmap`]) {
      await mountApp({
        pathname,
        projects: [project({ key, name: "Door Removal Project" })],
        queue: [],
      });

      // Non-vacuity, asserted BEFORE the absences: the pane and the surviving
      // door are both on screen, so "nothing matched" cannot mean "nothing
      // rendered". A mount that failed would otherwise pass every absence
      // assertion below.
      const pane = document.querySelector<HTMLElement>('[data-testid="project-pane"]');
      expect(pane).not.toBeNull();
      expect(pane!.querySelector('[data-testid="pane-section-title"]')).not.toBeNull();
      expect(tabButton("Roadmap")).toBeDefined();

      // COUNTS, never the matched nodes themselves: a failing matcher handed a
      // happy-dom element serialises the node's whole cyclic document graph to
      // build its diff and never returns (measured here — the suite hung until
      // these were numbers). Every assertion in this file follows the same
      // rule, which is why the rest of it reads `.toBeNull()` and lengths.
      expect(document.querySelectorAll(`[data-testid="${RETIRED_DOOR_TESTID}"]`).length).toBe(0);
      expect(document.querySelectorAll(`.${RETIRED_DOOR_CLASS}`).length).toBe(0);

      // Bound on the SHAPE of the removal, not just on its name: dropping the
      // testid while leaving the button on the pane would satisfy both
      // assertions above and remove nothing the user complained about. No
      // control inside the pane carries the 🗺 glyph any more — reported as the
      // offending LABELS, so a failure names what is still on screen.
      const paneGlyphLabels = Array.from(pane!.querySelectorAll("button"))
        .map((b) => b.textContent ?? "")
        .filter((label) => label.includes("🗺"));
      expect(paneGlyphLabels).toEqual([]);
    }
  });

  test("neither the retired testid nor its class occurs anywhere under public/ or tests/ — the only surviving record is in the CR docs", () => {
    const scanned = [
      ...listFiles("public", [".js", ".mjs", ".mts", ".css", ".html"]),
      ...listFiles("tests", [".ts", ".mts"]),
    ];
    // Non-vacuity: a walker that silently returned nothing would report the
    // cleanest census in the repo. Re-measured 2026-09-12 with the extension
    // lists above: 10 files under `public/` and 192 under `tests/`, 202 in all.
    // (This comment first said 12 for `public/`, a figure no measure of the
    // tree yields and one this CR never moved — corrected in the same CR,
    // which is what §S3 is about. The floor stays at 40: it is a walker alarm,
    // not a census pin, and must not need re-recording every time a file is
    // added.)
    expect(scanned.length).toBeGreaterThanOrEqual(40);

    const hits: string[] = [];
    for (const abs of scanned) {
      const text = readFileSync(abs, "utf8");
      const rel = abs.slice(REPO_ROOT.length + 1);
      for (const needle of [RETIRED_DOOR_TESTID, RETIRED_DOOR_CLASS]) {
        const count = text.split(needle).length - 1;
        if (count > 0) hits.push(`${rel}: ${count}× ${needle}`);
      }
    }
    // Reported as the offending file list, never as a bare count — a failure
    // here should name what to delete.
    expect(hits).toEqual([]);
  });
});
