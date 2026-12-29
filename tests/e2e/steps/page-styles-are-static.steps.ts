// page-styles-are-static.feature — steps. The page's utility styles (Tailwind's
// theme variables, base reset and the two utilities the Roadmap's terminal
// markers carry) are served as a static stylesheet: the page loads no script
// that generates a stylesheet, links the static one after the dashboard's own
// `/styles.css`, never changes a stylesheet while it runs, and every named
// element keeps the computed styles it had under the runtime.
//
// The computed styles are compared with a baseline committed as a fixture
// (tests/fixtures/page-computed-styles-baseline.json), recorded in a real
// browser while the runtime still loaded. The fixture names each element's
// selector (a Playwright selector), the computed properties compared, and the
// viewport, `data-theme` and density it was taken at.
//
// Recording: with RECORD_PAGE_STYLE_BASELINE=1 the comparison step writes the
// element's computed styles into the fixture instead of comparing, and then
// FAILS on purpose, so a recording run can never be read as a pass. A
// recording never writes over an element the baseline already holds: what it
// holds was taken under the stylesheets of its day, and is compared, never
// taken again (delete an entry by hand to record it anew).
//
// The banded elements (named "<band> <kind>", e.g. "phone root") were
// recorded while the page still linked daisyUI's two stylesheets, at the
// viewport, theme and density the baseline's `bands` entry names. They share
// one property list, the baseline's `bandedProperties`: the first one with
// `scrollbar-color` added. daisyUI set the root's text colour and the
// scrollbar's colour, which follows each box's own text colour, so the root
// and boxes that really scroll, whose text colours differ, are among them.
//
// `scrollbar-color` is compared by the colours it names, not by how the
// browser writes them: the recorded and the read value are each resolved in
// the page at hand to sRGB with alpha, and two colours are the same when no
// channel differs by half an 8-bit step (0.5/255) or more. A screen with 8
// bits a channel cannot show a smaller difference, while the precision a
// browser writes `color-mix()` with (6 significant digits today) moves a
// channel by far less; a box whose scrollbar took another text colour moves
// one by tens of steps.
//
// Also here: the page links no daisyUI stylesheet, has asked the board for
// none, and every stylesheet it links is served and loads.
//
// Reuses seeding.steps.ts (project, agents, runs), navigation.steps.ts,
// workflow.steps.ts (the tab click), run-lifecycle.steps.ts (the run start),
// run-stream-live-page.steps.ts (the streaming agent, the running card's
// count, the close), runs-tab-stays-responsive-while-a-run-streams.steps.ts
// (the five-batch stream), roadmap.steps.ts (the CR queue), manager.steps.ts
// (the drawer), drillin.steps.ts (the run detail) and pane-scroll.steps.ts
// (the viewport); for the bands, bdd-gherkin-section.steps.ts (the frontend
// project, the BDD run), cycle-run-navigation.steps.ts (the filler runs),
// roadmap-graph.steps.ts (the orchestrator, the release),
// workflow-two-panes.steps.ts (the long History, the sub-tab),
// compile-card-keeps-its-diagnostic-line-inside-it.steps.ts (the compile
// report), coverage-file-table.steps.ts (the coverage run) and
// mobile-viewport.steps.ts (the release band's tap).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { Step } from "./world.ts";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "page-computed-styles-baseline.json",
);

const RECORDING = process.env.RECORD_PAGE_STYLE_BASELINE === "1";

/** The computed properties compared on every element. */
const PROPERTIES: readonly string[] = [
  "display",
  "box-sizing",
  "position",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-top-color",
  "border-top-left-radius",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "color",
  "background-color",
  "text-align",
  "text-decoration-line",
  "text-transform",
  "white-space",
  "list-style-type",
  "vertical-align",
  "cursor",
  "appearance",
  "outline-style",
  "tab-size",
  "-webkit-font-smoothing",
  "-webkit-tap-highlight-color",
];

/** What the recording takes, by element name: the selector it is found by. */
const RECORDED_ELEMENTS: Record<string, string> = {
  "home timeline card": '[data-testid="timeline"] [data-testid="event-card"]:has-text("ssb-history")',
  "home filter pulldown": '[data-testid="filter-pulldown"]',
  "manager drawer": '[data-testid="projects-manager"]',
  "manager form control": '[data-testid="projects-manager"] input >> nth=0',
  "runs timeline card": '[data-testid="workspace-runs"] [data-testid="event-card"]:has-text("ssb-history")',
  "running card": '[data-testid="workspace-runs"] [data-testid="running-card"]:has-text("ssb-streamer")',
  "agent card": '[data-testid="project-pane"] [data-testid="agent-row"]:has-text("ssb-streamer")',
  "run detail header": '[data-testid="run-overlay"] .app-drillin-head',
  "run detail back button": '[data-testid="run-overlay"] .app-drillin-head button >> nth=0',
  "roadmap start terminal": '[data-terminal="start"] >> nth=0',
  "roadmap end terminal": '[data-terminal="end"] >> nth=0',
};

/** The bands a banded element is recorded at. */
const BANDS: readonly string[] = ["desktop", "tablet", "phone"];

/** The properties a banded element is compared on: the first set, and the scrollbar's colour. */
const BANDED_PROPERTIES: readonly string[] = [...PROPERTIES, "scrollbar-color"];

/** The properties compared by the colours they name rather than by their spelling. */
const COLOUR_PAIRS: ReadonlySet<string> = new Set(["scrollbar-color"]);

/** How far apart, on a 0–1 sRGB or alpha scale, two colours may be and still be the same: half an 8-bit step. */
const COLOUR_TOLERANCE = 0.5 / 255;

const BANDED_RECORDED_UNDER =
  "daisyui 5.5.19 and daisyui-themes 5.5.19 still linked before /styles.css, the static tailwindcss 4.2.4 sheet after it";

/** What a band's recording takes, by kind: the selector a "<band> <kind>" element is found by. */
const BANDED_KINDS: Record<string, string> = {
  root: "html",
  "home feed": '[data-testid="timeline"] [data-testid="pane-scroll"]',
  "project pane": '[data-testid="project-pane"]',
  "workflow history": '[data-testid="workflow-history"]',
  "roadmap pane": '[data-testid="workspace-body"] .app-center > [data-testid="pane-scroll"]',
  "analytics pane": '[data-testid="analytics-pane"]',
  "timeline box": '[data-testid="workspace-timeline"] [data-testid="pane-scroll"]',
  "runs pane": '[data-testid="workspace-runs"] [data-testid="pane-scroll"]',
  "coverage files": '[data-testid="coverage-files"]',
  "compile group": '[data-testid="compile-group"] >> nth=0',
  "bdd index": '[data-testid="bdd-index"]',
  "run detail header": '[data-testid="run-overlay"] .app-drillin-head',
};

/** The band and selector a recording takes "<band> <kind>" at, or undefined for another name. */
function bandedElement(name: string): { band: string; selector: string } | undefined {
  const band = BANDS.find((b) => name.startsWith(`${b} `));
  if (band === undefined) return undefined;
  const selector = BANDED_KINDS[name.slice(band.length + 1)];
  return selector === undefined ? undefined : { band, selector };
}

interface BaselineElement {
  selector: string;
  /** The band the element was recorded at; absent for the first, single-viewport set. */
  band?: string;
  /** The properties compared on this element; absent, the baseline's own list for its kind. */
  properties?: string[];
  styles: Record<string, string>;
}

interface BandConditions {
  recordedUnder: string;
  viewport: { width: number; height: number };
  dataTheme: string;
  density: string;
}

interface Baseline {
  about: string;
  recordedUnder: string;
  viewport: { width: number; height: number };
  dataTheme: string;
  density: string;
  properties: string[];
  /** The properties every banded element is compared on. */
  bandedProperties?: string[];
  bands?: Record<string, BandConditions>;
  elements: Record<string, BaselineElement>;
}

function writeBaseline(baseline: Baseline): void {
  writeFileSync(FIXTURE, `${JSON.stringify(baseline, null, 2)}\n`);
}

function readBaseline(): Baseline {
  return JSON.parse(readFileSync(FIXTURE, "utf8")) as Baseline;
}

interface PageConditions {
  viewport: { width: number; height: number };
  dataTheme: string;
  density: string;
}

async function pageConditions(page: Page): Promise<PageConditions> {
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const { dataTheme, density } = await page.evaluate(() => {
    const root = document.documentElement;
    const densityClass = Array.from(root.classList).find((c) => c.startsWith("app-density-")) ?? "";
    return { dataTheme: root.getAttribute("data-theme") ?? "", density: densityClass.replace("app-density-", "") };
  });
  return { viewport, dataTheme, density };
}

/** Freeze every animation at its start and move the pointer off the page's content. */
async function steadyPage(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
    }
  });
}

async function computedStyles(page: Page, selector: string, properties: readonly string[]): Promise<Record<string, string>> {
  const element = page.locator(selector);
  await expect(element, `the page draws exactly one element for ${selector}`).toHaveCount(1, { timeout: 10_000 });
  await steadyPage(page);
  return element.evaluate((el, props) => {
    const cs = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const p of props) out[p] = cs.getPropertyValue(p);
    return out;
  }, properties as string[]);
}

Step("the board is drawn at the baseline's viewport, theme and density", async ({ page }) => {
  const now = await pageConditions(page);
  if (RECORDING) {
    const prior = existsSync(FIXTURE) ? readBaseline() : null;
    const baseline: Baseline = {
      about:
        "Computed styles of named dashboard elements, recorded in a real browser (Playwright chromium) while the page " +
        "still loaded the Tailwind browser runtime. The page's utility styles must keep these values once they are " +
        "served as a static stylesheet. Selectors are Playwright selectors.",
      recordedUnder: "tailwindcss 4.2.4 browser runtime (/vendor/tailwind-browser-4.2.4.js)",
      viewport: now.viewport,
      dataTheme: now.dataTheme,
      density: now.density,
      properties: [...PROPERTIES],
      bandedProperties: [...BANDED_PROPERTIES],
      ...(prior?.bands !== undefined ? { bands: prior.bands } : {}),
      elements: prior?.elements ?? {},
    };
    writeBaseline(baseline);
    return;
  }
  const baseline = readBaseline();
  expect(now).toEqual({ viewport: baseline.viewport, dataTheme: baseline.dataTheme, density: baseline.density });
});

Step("the board is drawn at the baseline's {string} band", async ({ page }, band: string) => {
  expect(BANDS, `"${band}" is a band the baseline is recorded at`).toContain(band);
  const now = await pageConditions(page);
  const baseline = readBaseline();
  if (RECORDING) {
    if (baseline.bands?.[band] !== undefined) return;
    baseline.bands = { ...baseline.bands, [band]: { recordedUnder: BANDED_RECORDED_UNDER, ...now } };
    writeBaseline(baseline);
    return;
  }
  const recorded = baseline.bands?.[band];
  expect(recorded, `the baseline records the ${band} band`).toBeDefined();
  const { viewport, dataTheme, density } = recorded as BandConditions;
  expect(now).toEqual({ viewport, dataTheme, density });
});

Step("the baseline's {string} keeps its recorded computed styles", async ({ page }, name: string) => {
  if (RECORDING) {
    const baseline = readBaseline();
    if (baseline.elements[name] !== undefined) return;
    const banded = bandedElement(name);
    const selector = banded?.selector ?? RECORDED_ELEMENTS[name];
    expect(selector, `the recording names a selector for "${name}"`).toBeDefined();
    if (banded === undefined) {
      const styles = await computedStyles(page, selector as string, PROPERTIES);
      baseline.elements[name] = { selector: selector as string, styles };
    } else {
      baseline.bandedProperties ??= [...BANDED_PROPERTIES];
      const styles = await computedStyles(page, banded.selector, baseline.bandedProperties);
      baseline.elements[name] = { selector: banded.selector, band: banded.band, styles };
    }
    writeBaseline(baseline);
    return;
  }
  const baseline = readBaseline();
  const recorded = baseline.elements[name];
  expect(recorded, `the baseline records "${name}"`).toBeDefined();
  const { selector, band, styles: expected } = recorded as BaselineElement;
  const properties =
    (recorded as BaselineElement).properties ?? (band === undefined ? baseline.properties : baseline.bandedProperties);
  expect(properties, `the baseline names the properties "${name}" is compared on`).toBeDefined();
  if (band !== undefined) {
    const conditions = baseline.bands?.[band];
    expect(conditions, `the baseline records the ${band} band "${name}" was taken at`).toBeDefined();
    expect(page.viewportSize(), `"${name}" is compared at the ${band} band's viewport`).toEqual(
      (conditions as BandConditions).viewport,
    );
  }
  const actual = await computedStyles(page, selector, properties as string[]);
  const differences: string[] = [];
  for (const p of properties as string[]) {
    if (actual[p] === expected[p]) continue;
    if (COLOUR_PAIRS.has(p) && (await sameColours(page, String(expected[p]), String(actual[p])))) continue;
    differences.push(`${p}: recorded "${String(expected[p])}", now "${String(actual[p])}"`);
  }
  expect(differences, `${name} (${selector})`).toEqual([]);
});

/** The colours a value such as `scrollbar-color` lists, split at the spaces outside parentheses. */
function colourList(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of value.trim()) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (current !== "") parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current !== "") parts.push(current);
  return parts;
}

/**
 * True when two values list the same colours, each resolved in the page to sRGB and alpha and
 * no channel apart by COLOUR_TOLERANCE or more. A list the page cannot resolve (`auto`, say)
 * is the same only as the very same text.
 */
async function sameColours(page: Page, recorded: string, now: string): Promise<boolean> {
  const a = colourList(recorded);
  const b = colourList(now);
  if (a.length !== b.length || a.length === 0) return false;
  const resolved = await page.evaluate((colours) => {
    const probe = document.createElement("span");
    document.body.append(probe);
    try {
      return colours.map((c) => {
        probe.style.color = "";
        probe.style.color = `color(from ${c} srgb r g b / alpha)`;
        if (probe.style.color === "") return null;
        const m = /^color\(srgb ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)(?: \/ ([-\d.e]+))?\)$/.exec(getComputedStyle(probe).color);
        return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      });
    } finally {
      probe.remove();
    }
  }, [...a, ...b]);
  return a.every((_, i) => {
    const x = resolved[i];
    const y = resolved[i + a.length];
    if (x === null || x === undefined || y === null || y === undefined) return false;
    return x.every((channel, k) => Math.abs(channel - (y[k] as number)) < COLOUR_TOLERANCE);
  });
}

Step("the baseline's {string} is a box that scrolls", async ({ page }, name: string) => {
  const selector = readBaseline().elements[name]?.selector ?? bandedElement(name)?.selector;
  expect(selector, `the baseline or the recording names a selector for "${name}"`).toBeDefined();
  const element = page.locator(selector as string);
  await expect(element, `the page draws exactly one element for ${String(selector)}`).toHaveCount(1, { timeout: 10_000 });
  await expect
    .poll(
      () =>
        element.evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            overflowY: cs.overflowY,
            overflows: el.scrollHeight > el.clientHeight,
          };
        }),
      { message: `${name} (${String(selector)}) scrolls its own content vertically`, timeout: 10_000 },
    )
    .toEqual({ overflowY: expect.stringMatching(/^(auto|scroll)$/) as unknown as string, overflows: true });
});

Step("the page links no daisyUI stylesheet and has asked the board for none", async ({ page }) => {
  const seen = await page.evaluate(() => ({
    links: Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).map(
      (l) => l.getAttribute("href") ?? "",
    ),
    sheets: Array.from(document.styleSheets).map((s) => s.href ?? ""),
    fetched: performance.getEntriesByType("resource").map((r) => new URL(r.name).pathname),
  }));
  // Non-vacuity: the page links its own stylesheet, and the resource log saw it.
  expect(seen.links, "the page links its own stylesheet").toContain("/styles.css");
  expect(seen.fetched, "the page's resource log names what it fetched").toContain("/styles.css");
  const daisy = (refs: string[]): string[] => refs.filter((ref) => /daisyui/i.test(ref));
  expect(daisy(seen.links), "daisyUI stylesheets the page links").toEqual([]);
  expect(daisy(seen.sheets), "daisyUI stylesheets in the document").toEqual([]);
  expect(daisy(seen.fetched), "daisyUI files the page asked the board for").toEqual([]);
});

Step("every stylesheet the page links is served as CSS and loads its rules", async ({ page }) => {
  const links = await page.evaluate(async () => {
    const out: { href: string; status: number; type: string; rules: number }[] = [];
    for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
      const href = link.getAttribute("href") ?? "";
      const res = await fetch(href);
      let rules = -1;
      try {
        rules = link.sheet?.cssRules.length ?? 0;
      } catch {
        rules = -1;
      }
      out.push({ href, status: res.status, type: res.headers.get("content-type") ?? "", rules });
    }
    return out;
  });
  expect(links.map((l) => l.href), "the page links its own stylesheet").toContain("/styles.css");
  const broken = links
    .filter((l) => l.status !== 200 || !l.type.includes("text/css") || l.rules <= 0)
    .map((l) => `${l.href} → ${String(l.status)} ${l.type}, ${String(l.rules)} rules`);
  expect(broken).toEqual([]);
});

Step("the baseline recording is complete", () => {
  // A recording run writes the fixture and must never read as a pass.
  expect(RECORDING, "the baseline was recorded, not compared: run again without RECORD_PAGE_STYLE_BASELINE").toBe(
    false,
  );
});

Step("the page loads no Tailwind runtime script", async ({ page }) => {
  const scripts = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]")).map((s) => s.getAttribute("src") ?? ""),
  );
  expect(scripts.length, "the page loads its scripts").toBeGreaterThan(0);
  expect(scripts.filter((src) => /tailwind/i.test(src))).toEqual([]);
});

Step("the page links the static Tailwind stylesheet after {string}", async ({ page }, own: string) => {
  const links = await page.evaluate(async () => {
    const out: { href: string; head: string; layered: boolean; loaded: boolean }[] = [];
    for (const link of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
      const href = link.getAttribute("href") ?? "";
      const text = await (await fetch(href)).text();
      let loaded = false;
      try {
        loaded = (link.sheet?.cssRules.length ?? 0) > 0;
      } catch {
        loaded = false;
      }
      out.push({ href, head: text.slice(0, 300), layered: text.includes("@layer"), loaded });
    }
    return out;
  });
  const hrefs = links.map((l) => l.href);
  const ownAt = hrefs.indexOf(own);
  expect(ownAt, `the page links ${own}; it links ${hrefs.join(", ")}`).toBeGreaterThanOrEqual(0);
  const isStatic = (l: { head: string }): boolean => /tailwindcss/i.test(l.head) && /4\.2\.4/.test(l.head);
  const statics = links.filter(isStatic);
  expect(
    statics.map((l) => l.href),
    `exactly one linked stylesheet's header names tailwindcss 4.2.4; the page links ${hrefs.join(", ")}`,
  ).toHaveLength(1);
  const sheet = statics[0] as (typeof links)[number];
  expect(hrefs.indexOf(sheet.href), `${sheet.href} is linked after ${own}`).toBeGreaterThan(ownAt);
  expect(sheet.href.startsWith("/vendor/"), `${sheet.href} is vendored`).toBe(true);
  expect(sheet.layered, `${sheet.href} keeps the runtime's @layer blocks`).toBe(true);
  expect(sheet.loaded, `${sheet.href} loaded its rules`).toBe(true);
});

interface SheetWatch {
  changes: string[];
  fingerprint: string[];
  observer: MutationObserver;
}

Step("I start watching the document's stylesheets", async ({ page }) => {
  await page.evaluate(() => {
    // The one exemption: uPlot's own stylesheet, which the Roadmap's release
    // band adds lazily when it warms the chart library (uPlot stays off the
    // page load). Its addition, and its presence afterwards, are not counted.
    const UPLOT_CSS = "/vendor/uplot-1.6.32.min.css";
    const isUplotLink = (n: Node): boolean =>
      n.nodeName === "LINK" && (n as HTMLLinkElement).getAttribute("href") === UPLOT_CSS;
    const isSheetNode = (n: Node): boolean =>
      n.nodeName === "STYLE" || (n.nodeName === "LINK" && /stylesheet/i.test((n as HTMLLinkElement).rel));
    const insideStyle = (n: Node | null): boolean => {
      for (let node = n; node !== null; node = node.parentNode) if (node.nodeName === "STYLE") return true;
      return false;
    };
    const fingerprint = (): string[] =>
      Array.from(document.styleSheets)
        .filter((sheet) => sheet.ownerNode === null || !isUplotLink(sheet.ownerNode))
        .map((sheet) => {
        let rules = -1;
        let size = -1;
        try {
          rules = sheet.cssRules.length;
          size = Array.from(sheet.cssRules).reduce((sum, r) => sum + r.cssText.length, 0);
        } catch {
          rules = -1;
        }
        return `${sheet.href ?? `<${sheet.ownerNode?.nodeName.toLowerCase() ?? "adopted"}>`} ${String(rules)} rules ${String(size)} chars`;
      });
    const changes: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of Array.from(r.addedNodes)) if (isSheetNode(n) && !isUplotLink(n)) changes.push(`a <${n.nodeName.toLowerCase()}> was added`);
        for (const n of Array.from(r.removedNodes)) if (isSheetNode(n)) changes.push(`a <${n.nodeName.toLowerCase()}> was removed`);
        if ((r.type === "childList" || r.type === "characterData") && insideStyle(r.target)) changes.push("a <style> was rewritten");
        if (r.type === "attributes" && isSheetNode(r.target)) changes.push(`a <${r.target.nodeName.toLowerCase()}>'s ${String(r.attributeName)} changed`);
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["href", "media", "disabled", "rel"],
    });
    const proto = CSSStyleSheet.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const method of ["insertRule", "deleteRule", "replace", "replaceSync", "addRule", "removeRule"]) {
      const original = proto[method];
      if (typeof original !== "function") continue;
      proto[method] = function (this: CSSStyleSheet, ...args: unknown[]) {
        changes.push(`CSSStyleSheet.${method} was called`);
        return original.apply(this, args);
      };
    }
    (window as unknown as { __sheetWatch: unknown }).__sheetWatch = { changes, fingerprint: fingerprint(), observer };
    (window as unknown as { __sheetFingerprint: () => string[] }).__sheetFingerprint = fingerprint;
  });
});

Step("no stylesheet in the document changed while I watched", async ({ page }) => {
  // Let the last frame's work land before the watch is read.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(() => resolve(), 300))));
  const seen = await page.evaluate(() => {
    const w = window as unknown as { __sheetWatch?: SheetWatch; __sheetFingerprint?: () => string[] };
    const watch = w.__sheetWatch;
    if (watch === undefined || w.__sheetFingerprint === undefined) return null;
    for (const r of watch.observer.takeRecords()) {
      if (r.target.nodeName === "STYLE" || r.target.parentNode?.nodeName === "STYLE") watch.changes.push("a <style> was rewritten");
    }
    watch.observer.disconnect();
    return { changes: [...new Set(watch.changes)], before: watch.fingerprint, after: w.__sheetFingerprint() };
  });
  expect(seen, "the document's stylesheets were being watched").not.toBeNull();
  const { changes, before, after } = seen as { changes: string[]; before: string[]; after: string[] };
  expect(changes).toEqual([]);
  expect(after).toEqual(before);
});

Step("the page has drawn no Roadmap terminal yet", async ({ page }) => {
  const drawn = await page.evaluate(() => document.querySelectorAll("[data-terminal]").length);
  expect(drawn, "Roadmap terminals already in the page").toBe(0);
});

Step("the Roadmap's start and end terminals are drawn within {int} seconds", async ({ page }, seconds: number) => {
  await expect(page.locator('[data-terminal="start"]').first()).toBeVisible({ timeout: seconds * 1_000 });
  await expect(page.locator('[data-terminal="end"]').first()).toBeVisible({ timeout: seconds * 1_000 });
});
