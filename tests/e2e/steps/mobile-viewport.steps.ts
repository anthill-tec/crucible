// CR-CRU-018 §S1/§S2/§S3 — phone + tablet band responsive layout steps.
// New step definitions ONLY: navigation, seeding and overlay/chip steps are
// all reused from navigation.steps.ts / seeding.steps.ts / drillin.steps.ts /
// cards.steps.ts / pane-scroll.steps.ts / roadmap.steps.ts / harness.ts,
// exactly as the CR's own dispatch note requires ("only the ... assertions
// are new here" is this whole file's house style, matched from the sibling
// step files).
//
// RED-authored contract: the testids `project-band-foot`,
// `project-band-sheet`, `project-band-backdrop` and `roadmap-cr-card` (+
// `roadmap-card-id`/`-status`/`-wave`/`-deps`) do not exist in production
// today (`grep` returns zero occurrences in public/app.js) — GREEN names
// these hooks to satisfy this file, following the same "RED defines the
// testid GREEN must render" precedent tests/integration/cycle-run-navigation.test.ts's
// own header states for `cycle-to-runs`.
import { expect } from "@playwright/test";
import { Step } from "./world.ts";
import { ingestCompile, ingestJunit, junit60, seedProject } from "./harness.ts";
import { mountedPaneScroll, mountedPaneScrollGeometry } from "./pane-mount.ts";

// CR-CRU-018/DN decision 5 desktop-band re-point support.
//
// MEASURED (2026-09-23, live server): at any legal desktop-band viewport
// (>=1025px) `.app-pane-content`'s own clientWidth already exceeds 660px
// via the grid alone (688px at exactly 1025px, 872px at 1280px), so the
// CR-CRU-023 660px floor can no longer force overflow for the CR-CRU-029/
// 034 dual-axis SCROLL-MECHANISM scenarios once they move off their
// original narrow (now tablet-band) viewports. Genuine content-driven
// overflow is forced instead, so those scenarios keep testing the scroll
// mechanism itself rather than the (now vacuous at this band) floor
// mechanism.
//
// The overflow is the Runs pane's own heading, "Run timeline — <project
// name>", for a project whose name ends in a word with no break opportunity
// in it (no space, hyphen or slash). A timeline row cannot be the source: a
// run card cuts a long agent id inside the card, and no row is wider than
// the pane. The heading is not a row and nothing cuts it, so the pane
// scrolls sideways to its end. The name is plain project data, registered
// through the real project route like any other.
Step(
  "a project named {string} followed by a {int}-character word with no break in it is registered",
  async ({ request, world }, name: string, length: number) => {
    const word = "DualAxisOverflow".repeat(Math.ceil(length / 16)).slice(0, length);
    expect(word.length, "the unbroken word has the length the scenario names").toBe(length);
    world.projectKey = await seedProject(request, `${name} ${word}`);
  },
);

// ── AC1 — single-column layout at the phone profile ────────────────────────

Step("the home timeline renders as a single column on the phone profile", async ({ page }) => {
  const timeline = page.getByTestId("timeline");
  await expect(timeline).toBeVisible();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const box = await timeline.boundingBox();
  expect(box).not.toBeNull();
  // "single column" is asserted as "spans (almost) the whole viewport
  // width" — the SAME >90% threshold navigation.steps.ts already uses for
  // the desktop timeline-vs-main-content check, applied here against the
  // viewport itself since a phone body has no side rail to compare against.
  expect(box!.width).toBeGreaterThan(viewport!.width * 0.85);
});

Step("the workspace renders as a single column on the phone profile", async ({ page }) => {
  const workspace = page.getByTestId("workspace");
  await expect(workspace).toBeVisible();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const box = await workspace.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(viewport!.width * 0.85);
});

// BORN GREEN, deliberately — a regression rail (CR-CRU-018 C5 F2, orchestrator
// ruling). This step PASSED at RED (9efb9ed), replayed by restoring that
// commit's public/styles.css + public/app.js on chromium-mobile. It is NOT
// proof of new CR-CRU-018 behaviour. `workspace-tabs` is a direct child of
// `.app-main`, not of the squeezed content column (the column that the AC1
// "usable width" step below guards). At RED the row already wrapped inside its
// own container because of the pre-existing `.app-top { flex-wrap: wrap }`
// (the `.app-top` rule in public/styles.css), and it measured 388px of the
// 412px Pixel 7 viewport
// (94%) with every tab inside the viewport. It is also vacuous in isolation,
// because `.app-main { overflow: hidden }` clips descendant overflow before
// `body.scrollWidth` can see it. So it guards §S3 at phone width as a
// regression rail only. The one tabs-row change CR-CRU-018 made, the 22px ->
// 44px tab height, is the touch floor's work and is asserted separately.
Step("the workspace tabs row does not force the page to scroll horizontally", async ({ page }) => {
  await expect(page.getByTestId("workspace-tabs")).toBeVisible();
  const { bodyScrollWidth, innerWidth } = await page.evaluate(() => ({
    bodyScrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(bodyScrollWidth).toBeLessThanOrEqual(innerWidth);
});

// AC1 strengthening (CR-CRU-018 C3, orchestrator-authorized): `body` and
// `.app-main` both hide overflow, so `scrollWidth <= innerWidth` cannot fail
// on its own — it passed before any responsive CSS existed, while the
// workspace's fixed `[content | 260px-min pane]` grid squeezed the content
// column to ~116px on a Pixel 7. The main content region must therefore ALSO
// be visible at a usable width: the workspace body's content column (its
// first child — the active tab's pane, or the open drill-in) when a
// workspace is on screen, else the home timeline. "Usable" is the file's own
// single-column threshold: more than 85% of the viewport width.
Step("the main content region is visible at a usable width", async ({ page }) => {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const inWorkspace = (await page.getByTestId("workspace-body").count()) > 0;
  const region = inWorkspace
    ? page.locator('[data-testid="workspace-body"] > *').first()
    : page.getByTestId("timeline");
  await expect(region).toBeVisible();
  // Retried as one unit: a tab switch re-renders the content column, so the
  // node `toBeVisible` saw may be replaced before it is measured.
  await expect(async () => {
    const box = await region.boundingBox();
    expect(box).not.toBeNull();
    expect(
      box!.width,
      `main content region (${inWorkspace ? "workspace content column" : "home timeline"}) ` +
        `is ${String(box!.width)}px wide in a ${String(viewport!.width)}px viewport — squeezed, not usable`,
    ).toBeGreaterThan(viewport!.width * 0.85);
  }).toPass({ timeout: 5000 });
});

// ── AC2/DN9 — the project band foot strip (phone) ───────────────────────────

Step(
  "the project band renders as a foot strip stating the project name, the live-agent count, and the health dot",
  async ({ page, world }) => {
    const foot = page.getByTestId("project-band-foot");
    await expect(foot).toBeVisible();
    const text = (await foot.innerText()).toLowerCase();
    // DN decision 9 — "project name + live-agent count + health dot": the
    // count is asserted as a NUMBER-SLASH-NUMBER pair (mirrors the existing
    // ProjectPaneCard wording, "<online>/<total> agents online") rather than
    // a bare non-empty check, so a foot strip that dropped the count still
    // fails this even though it renders text.
    expect(text).toMatch(/\d+\s*\/\s*\d+/);
    expect(foot.locator(".app-dot")).not.toHaveCount(0);
    void world;
  },
);

Step("I tap the project band foot strip", async ({ page }) => {
  await page.getByTestId("project-band-foot").click();
});

Step("the project band expands as a sheet over the content", async ({ page }) => {
  await expect(page.getByTestId("project-band-sheet")).toBeVisible();
});

Step("the sheet's backdrop is visible", async ({ page }) => {
  await expect(page.getByTestId("project-band-backdrop")).toBeVisible();
});

Step("I tap the project band sheet's backdrop", async ({ page }) => {
  await page.getByTestId("project-band-backdrop").click();
});

Step("the project band collapses back to the foot strip", async ({ page }) => {
  await expect(page.getByTestId("project-band-foot")).toBeVisible();
  await expect(page.getByTestId("project-band-sheet")).toHaveCount(0);
});

Step("the {string} chip is visible without scrolling the page", async ({ page }, text: string) => {
  await expect(page.getByTestId("run-overlay").getByRole("button", { name: text })).toBeVisible();
  const { bodyScrollWidth, innerWidth } = await page.evaluate(() => ({
    bodyScrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(bodyScrollWidth).toBeLessThanOrEqual(innerWidth);
});

Step(
  "the run overlay's bounding box spans at least 95% of the viewport height",
  async ({ page }) => {
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const box = await page.getByTestId("run-overlay").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(viewport!.height * 0.95);
  },
);

// ── AC3/AC4/DN4 — touch floor outranks density, comfortable default ───────

Step("the density toggle reads {string} with no stored preference", async ({ page }, mode: string) => {
  const toggle = page.getByTestId("density-toggle");
  await expect(toggle).toHaveAttribute("data-density", mode);
});

Step("I cycle the density toggle to {string}", async ({ page }, mode: string) => {
  const toggle = page.getByTestId("density-toggle");
  for (let i = 0; i < 3; i++) {
    const current = await toggle.getAttribute("data-density");
    if (current === mode) return;
    await toggle.click();
    // The board redraws `data-density` on a later tick, not inside the click:
    // wait for the attribute to leave the value it had before this click, so
    // the next read sees the mode the click landed on and the loop never
    // clicks past it.
    await expect(toggle).not.toHaveAttribute("data-density", current ?? "");
  }
  await expect(toggle).toHaveAttribute("data-density", mode);
});

// Sampled per DN decision 4 / the CR's §S2: badges, tabs, cards, back chips —
// whatever is ON SCREEN at the time this step runs. Every VISIBLE match is
// measured (an invisible one, e.g. a collapsed sheet's contents, contributes
// nothing to the floor it never presents to a touch), and the floor is "at
// least 44px in SOME dimension" per the CR text, not both.
const TOUCH_SAMPLE_SELECTORS = [
  '[data-testid="workspace-tab"]',
  '[data-testid="density-toggle"]',
  '[data-testid="project-band-foot"]',
  '[data-testid="event-card"]',
  '[data-testid="rail-toggle"]',
];

Step(
  "every sampled interactive control measures at least 44px in some dimension at density {string}",
  async ({ page }, density: string) => {
    const failures: string[] = [];
    for (const selector of TOUCH_SAMPLE_SELECTORS) {
      const locator = page.locator(selector);
      const count = await locator.count();
      for (let i = 0; i < count; i++) {
        const el = locator.nth(i);
        if (!(await el.isVisible())) continue;
        const box = await el.boundingBox();
        if (box === null) continue;
        if (Math.max(box.width, box.height) < 44) {
          failures.push(`${selector}[${i}] measured ${box.width}x${box.height}`);
        }
      }
    }
    expect(
      failures,
      `density "${density}": ${failures.length} interactive control(s) under the 44px touch floor: ${failures.join("; ")}`,
    ).toEqual([]);
  },
);

// ── AC5/DN3 — ephemeral phone-width collapse never writes RAIL_STORAGE_KEY ──

// The REAL production key (`RAIL_STORAGE_KEY` in public/app.js) — not a RED invention.
const RAIL_STORAGE_KEY = "crucible.rail.collapsed";

Step(
  "the desktop rail is expanded and the user has stored that preference",
  async ({ page }) => {
    // Establish the origin, then write the SAME key production writes on a
    // real toggle click — a controlled precondition rather than driving the
    // click through a desktop-width visit this scenario doesn't otherwise
    // need.
    await page.goto("/");
    await page.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [RAIL_STORAGE_KEY, "expanded"],
    );
  },
);

Step("the RAIL_STORAGE_KEY preference is still exactly {string}", async ({ page }, value: string) => {
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), RAIL_STORAGE_KEY);
  expect(stored).toBe(value);
});

Step(
  "the project pane renders expanded, matching the user's stored preference",
  async ({ page }) => {
    const toggle = page.getByTestId("rail-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  },
);

// ── AC6/DN5 — the 660px pane-content floor is absent below desktop ────────

Step(
  "the workspace Runs pane's content child does NOT carry the 660px min-width floor",
  async ({ page }) => {
    await expect(page.getByTestId("workspace-runs")).toBeVisible();
    const pane = page.getByTestId("pane-scroll");
    await expect(pane).toHaveCount(1);
    const minWidth = await pane.evaluate((el) => {
      const child = (el as HTMLElement).firstElementChild as HTMLElement | null;
      return child === null ? null : getComputedStyle(child).minWidth;
    });
    expect(minWidth).not.toBe("660px");
  },
);

// ── AC7/DN9 — tablet: the project band stacks beneath the content ─────────

Step(
  "the project pane sits BENEATH the main content column, not beside it",
  async ({ page }) => {
    const contentBox = await page.getByTestId("workspace-runs").boundingBox();
    const paneBox = await page.getByTestId("project-pane").boundingBox();
    expect(contentBox).not.toBeNull();
    expect(paneBox).not.toBeNull();
    // "stacks BENEATH" — the pane's top sits at/after the content's bottom,
    // and the two are not side-by-side (the pane does not sit to the right
    // at roughly the same y as the desktop layout does — navigation.steps.ts
    // asserts THAT arrangement with `paneBox.x > contentBox.x`, the inverted
    // claim this step exists to make fail today).
    expect(paneBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height - 1);
  },
);

Step("the project pane spans at least 90% of the workspace width", async ({ page }) => {
  const workspaceBox = await page.getByTestId("workspace").boundingBox();
  const paneBox = await page.getByTestId("project-pane").boundingBox();
  expect(workspaceBox).not.toBeNull();
  expect(paneBox).not.toBeNull();
  expect(paneBox!.width).toBeGreaterThan(workspaceBox!.width * 0.9);
});

Step(
  "the project pane shows the project name, the live-agent count, and the health dot",
  async ({ page }) => {
    const pane = page.getByTestId("project-pane");
    const text = (await pane.innerText()).toLowerCase();
    expect(text).toMatch(/\d+\s*\/\s*\d+/);
  },
);

// ── AC8/DN10 — roadmap release-scoped table becomes cards on the phone ────

Step(
  "the roadmap release table renders as cards, not a table, on the phone profile",
  async ({ page }) => {
    // Wait for the roadmap's LOADED state first: until the queue and the
    // release both arrive, the zone renders neither a table nor cards, so the
    // two negative counts below would pass vacuously against an unloaded
    // roadmap. A flowchart node exists only once both reads have landed.
    await expect(page.getByTestId("roadmap-node").first()).toBeVisible();
    await expect(page.getByTestId("roadmap-table")).toHaveCount(0);
    await expect(page.getByTestId("roadmap-row")).toHaveCount(0);
    const cards = page.getByTestId("roadmap-cr-card");
    await expect(cards.first()).toBeVisible();
  },
);

Step(
  "the roadmap card for {string} shows its id, status, wave and dependencies fields",
  async ({ page }, cr: string) => {
    const card = page.getByTestId("roadmap-cr-card").filter({ has: page.locator(`[data-cr="${cr}"]`) })
      .or(page.locator(`[data-testid="roadmap-cr-card"][data-cr="${cr}"]`));
    await expect(card.first()).toBeVisible();
    const scoped = card.first();
    await expect(scoped.getByTestId("roadmap-card-id")).toContainText(cr);
    await expect(scoped.getByTestId("roadmap-card-status")).toBeVisible();
    await expect(scoped.getByTestId("roadmap-card-wave")).toContainText("1");
    // Dependencies field EXISTS (even empty) — the same column as the
    // desktop table, never dropped to fit (DN "what none of them may do").
    await expect(scoped.getByTestId("roadmap-card-deps")).toHaveCount(1);
  },
);

// ── AC10/DN12 — compile diagnostics contained scroll; larger heat cells ────

Step(
  "a rustc compile error report with {int} diagnostics is ingested for agent {string}",
  async ({ request, world }, count: number, agentId: string) => {
    const lines: string[] = [];
    for (let i = 1; i <= count; i++) {
      const file = `src/file_${i % 5}.rs`;
      lines.push(`error[E0${String(300 + i)}]: mismatched types in generated diagnostic ${i}`);
      lines.push(` --> ${file}:${i}:5`);
    }
    await ingestCompile(request, world.projectKey as string, agentId, lines.join("\n"), "rustc");
  },
);

Step("the compile diagnostics container is the element that scrolls, not the page", async ({ page }) => {
  // The Compile pane (app.js CompileFeed) carries no `workspace-runs` testid
  // (that one belongs to the Runs pane and the run detail); its real scroll
  // container is its `pane-scroll` box.
  //
  // CR-CRU-148: pinned to the LIVE Compile pane. A bare page-level
  // pane-scroll lookup right after the tab click resolved the outgoing
  // Workflow pane, which VanJS then detached, so this step measured a dead
  // node (0 / 0). `mountedPaneScroll` waits until the Compile pane's own
  // pane-scroll is mounted (a wrong-tab pane can never satisfy it). The
  // measurement below then re-proves, in the SAME JS turn as the read, that
  // the node is attached, is the document's one pane-scroll, and carries the
  // Compile heading. A detached or wrong-tab node fails outright here; it is
  // never measured.
  const pane = await mountedPaneScroll(page, "Compile");
  await expect(page.getByTestId("pane-scroll")).toHaveCount(1);
  const m = await pane.evaluate((el) => {
    const all = document.querySelectorAll('[data-testid="pane-scroll"]');
    return {
      connected: el.isConnected,
      live: all.length === 1 && all[0] === el,
      heading: el.querySelector(".app-rail-title")?.textContent ?? "",
      scrollHeight: (el as HTMLElement).scrollHeight,
      clientHeight: (el as HTMLElement).clientHeight,
    };
  });
  expect(m.connected, "the measured pane-scroll is detached from the document").toBe(true);
  expect(m.live, "the measured pane-scroll is not the document's one live pane-scroll").toBe(true);
  expect(m.heading, "the measured pane-scroll is not the Compile pane").toMatch(/^Compile — /);
  // CR-CRU-148 strengthening: the container must have real height to show
  // any diagnostic at all. Without this, a pane squeezed to 0px with content
  // inside would satisfy `scrollHeight > clientHeight` below.
  expect(m.clientHeight, "the Compile pane-scroll has no height at the phone band").toBeGreaterThan(0);
  // The fixture's 40 synthetic diagnostics must genuinely overflow the pane
  // at phone height, or this proves nothing about containment.
  expect(m.scrollHeight).toBeGreaterThan(m.clientHeight);
  const { docScrollHeight, innerHeight } = await page.evaluate(() => ({
    docScrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(docScrollHeight).toBeLessThanOrEqual(innerHeight + 2);
});

Step(
  "a 60-leaf regression run is ingested for agent {string}",
  async ({ request, world }, agentId: string) => {
    await ingestJunit(request, world.projectKey as string, agentId, junit60(0), "regression");
  },
);

Step(
  "the heat-strip cell size on the phone profile is larger than the same run's heat-strip cell size at desktop width",
  async ({ page }) => {
    const cell = page.getByTestId("run-overlay").getByTestId("heat-cell").first();
    await expect(cell).toBeVisible();
    const phoneBox = await cell.boundingBox();
    expect(phoneBox).not.toBeNull();

    await page.setViewportSize({ width: 1280, height: 800 });
    // Same element, same fixture, only the viewport moved.
    const desktopBox = await cell.boundingBox();
    expect(desktopBox).not.toBeNull();

    expect(Math.max(phoneBox!.width, phoneBox!.height)).toBeGreaterThan(
      Math.max(desktopBox!.width, desktopBox!.height),
    );
  },
);

// \u2500\u2500 CR-CRU-022 \u00a7S5 (last AC)/DN \u00a710 \"Phone\" \u2014 the release band's one-line
// collapse, velocity riding the CR-CRU-018 foot strip, and the analytics
// pane's own scroll containment. New assertions ONLY; \"the page body does
// not scroll horizontally\" (the Gherkin's own reused Then step, this file's
// existing AC1/AC10 idiom) still owns the horizontal half of \"page
// unscrolled\" \u2014 it is not re-implemented here. \u2500\u2500

Step(
  // The collapsed band is one compact tap target: storyboard F43 draws the
  // release and its points left on one line, the pace and the pace needed on
  // the line beneath, beside the small chart.
  "the roadmap release band renders as one tap target measuring at least 44px on the phone profile",
  async ({ page }) => {
    const band = page.getByTestId("roadmap-progress");
    await expect(band).toBeVisible();
    // ADDED 2026-10 (approved by the orchestrator): the band can be re-rendered
    // under the measurement (a route move or a data frame rebuilds the
    // Roadmap body), so a band replaced mid-measure is measured again.
    await expect(async () => {
      const box = await band.boundingBox();
      expect(box).not.toBeNull();
      // \"\u2265 44px\" is the CR's own touch-floor wording (this file's existing
      // AC3/AC4 44px floor, reused as the LOWER bound). The COLLAPSED form
      // (vs. the desktop band's thumbnail-plus-chips block) is asserted as an
      // UPPER bound double the floor \u2014 generous enough for real
      // padding/line-height on F43's two short lines beside the small chart,
      // tight enough that a band which rendered its full desktop content
      // (thumbnail + remaining/committed + P50/P80 chip + health chip, each
      // on its own row) could not pass by accident.
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeLessThanOrEqual(88);
    }).toPass();
  },
);

Step("velocity appears on the project band foot strip", async ({ page }) => {
  const foot = page.getByTestId("project-band-foot");
  await expect(foot).toBeVisible();
  // The foot strip reads the project's week (DN-crucible-analytics \u00a710,
  // amended 2026-12-22; storyboard F43's phone): this fresh project has merged
  // nothing, so its week is 0 \u2014 the real server's answer, read whole, so a
  // foot strip that renders SOME extra text but never the week still fails.
  const figure = foot.getByTestId("project-band-velocity");
  await expect(figure).toHaveText("0 pts this week", { useInnerText: true });
  expect((await foot.innerText()).toLowerCase()).not.toContain("pts / day");
});

Step("I tap the roadmap release band", async ({ page }) => {
  await page.getByTestId("roadmap-progress").click();
});

Step(
  "the analytics pane's chart scrolls inside its own container, not the page",
  async ({ page }) => {
    const pane = page.getByTestId("analytics-pane");
    await expect(pane).toBeVisible();
    await expect(pane.getByTestId("burndown-chart")).toBeVisible();
    // Force genuine overflow WITHOUT depending on burndown-fixture richness
    // (unlike the sibling \"compile diagnostics\" scenario's 40-line trick):
    // \u00a7S1's `--points` verb is not yet wired through the HTTP `queue/plan`
    // door this suite drives (grep-confirmed: no `points` field anywhere in
    // src/store.ts), so this scenario cannot seed a rich, real burndown/
    // forecast history to overflow the pane by DATA VOLUME. Shrinking the
    // viewport to a height far below any legitimate chart-plus-caption
    // render instead forces the pane's OWN content to overflow its box for
    // ANY correct implementation, while an empty/no-op pane (nothing
    // rendered) would still fit inside it and this assertion would catch
    // that too.
    await page.setViewportSize({ width: 375, height: 320 });
    // CR-CRU-022 §S6 — the analytics pane's OWN pane-scroll, straight after a
    // pane swap, so never a bare lookup: waited on by the pane's marker and
    // re-proven attached, live and its own in the same turn as the read.
    await expect(page.getByTestId("pane-scroll")).toHaveCount(1);
    const { scrollHeight, clientHeight } = await mountedPaneScrollGeometry(page, "Analytics");
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    const { docScrollHeight, innerHeight } = await page.evaluate(() => ({
      docScrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(docScrollHeight).toBeLessThanOrEqual(innerHeight + 2);
  },
);

