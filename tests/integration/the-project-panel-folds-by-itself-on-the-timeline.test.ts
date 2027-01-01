// The project panel folds by itself on the Timeline, and stands on every other
// tab as the reader left it there. Opened on the Timeline (») it is open
// there from then on, on this browser. Two choices, two keys: the present
// key, `crucible.rail.collapsed` ("collapsed" | "expanded"), and its meaning
// don't change, and neither tab's choice moves the other's, over a reload
// too. The change of tab makes no visible jump: the panel is right in the
// first frame the Timeline is drawn in.
//
// The four states: the other tabs' panel open or folded, by the reader; the
// Timeline's folded (at first) or opened there.
//
// The parts read: `project-pane` (folded: class `app-pane-collapsed`) and
// its `rail-toggle` button (`aria-expanded` "true" open, "false" folded), as
// tests/integration/workspace-rail-collapse.test.ts reads them; the tabs by
// tests/helpers/timeline-tab-board.ts. Drives the REAL public/app.js under
// happy-dom on the desktop band.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { NOW, TIMELINE_PATH, WORKSPACE_PATH, defaultBoard, keptStorage, mountTimeline, showTab, timelinePaneCount } from "../helpers/timeline-tab-board";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const RAIL_KEY = "crucible.rail.collapsed";

function toggle(): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="rail-toggle"]'));
  expect(found, "one panel toggle").toHaveLength(1);
  return found[0]!;
}
function panelOpen(): boolean {
  const open = toggle().getAttribute("aria-expanded") === "true";
  const pane = document.querySelector('[data-testid="project-pane"]');
  expect(pane, "the project panel stands").not.toBeNull();
  expect(pane!.classList.contains("app-pane-collapsed"), "its look agrees with its toggle").toBe(!open);
  return open;
}
async function clickToggle(): Promise<void> {
  await actThenSettle(() => toggle().click());
}

/** Every state of the panel drawn while the Timeline's pane stands, from now on. */
function watchThePanelOnTheTimeline(): { seen: boolean[]; stop: () => void } {
  const seen: boolean[] = [];
  const look = () => {
    if (timelinePaneCount() === 0) return;
    const t = document.querySelector('[data-testid="rail-toggle"]');
    if (t !== null) seen.push(t.getAttribute("aria-expanded") === "true");
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-expanded", "class", "data-testid"] });
  return { seen, stop: () => observer.disconnect() };
}

/** The page loaded again at the same address, with what this browser kept. */
async function reloadAt(path: string): Promise<void> {
  const kept = keptStorage();
  await unmountUi();
  restoreEventSource();
  await mountTimeline(defaultBoard(), path, kept);
}

describe("on the Timeline the panel is folded at first, by itself", () => {
  test("opened at the Timeline's address, with nothing kept: folded", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(panelOpen()).toBe(false);
  });

  test("the reader's panel open on Workflow: folded on the Timeline, open again on Workflow, and the present key unchanged", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH, { [RAIL_KEY]: "expanded" });
    await showTab("Workflow");
    expect(panelOpen()).toBe(true);
    await showTab("Timeline");
    expect(panelOpen()).toBe(false);
    await showTab("Workflow");
    expect(panelOpen()).toBe(true);
    expect(keptStorage()[RAIL_KEY]).toBe("expanded");
  });

  test("the change of tab makes no jump: from its first frame on the Timeline the panel was never drawn open", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH, { [RAIL_KEY]: "expanded" });
    await showTab("Workflow");
    const watch = watchThePanelOnTheTimeline();
    await showTab("Timeline");
    watch.stop();
    expect(watch.seen.length, "the panel was drawn on the Timeline").toBeGreaterThan(0);
    expect(watch.seen.filter((open) => open), "never open on the Timeline").toEqual([]);
  });
});

describe("the four states, each kept apart from the other", () => {
  test("other tabs open, the Timeline folded: each over a reload", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH, { [RAIL_KEY]: "expanded" });
    await showTab("Roadmap");
    expect(panelOpen()).toBe(true);
    await reloadAt(TIMELINE_PATH);
    expect(panelOpen()).toBe(false);
    await showTab("Roadmap");
    expect(panelOpen()).toBe(true);
  });

  test("other tabs folded, the Timeline folded: folding on Workflow writes the present key, and the Timeline stays folded", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH, { [RAIL_KEY]: "expanded" });
    await showTab("Workflow");
    await clickToggle();
    expect(panelOpen()).toBe(false);
    expect(keptStorage()[RAIL_KEY]).toBe("collapsed");
    await showTab("Timeline");
    expect(panelOpen()).toBe(false);
    await reloadAt(WORKSPACE_PATH);
    await showTab("Workflow");
    expect(panelOpen()).toBe(false);
  });

  test("other tabs folded, the Timeline opened there: open on the Timeline from then on, folded elsewhere, the present key untouched", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH, { [RAIL_KEY]: "collapsed" });
    await showTab("Timeline");
    expect(panelOpen()).toBe(false);
    await clickToggle();
    expect(panelOpen(), "opened on the Timeline").toBe(true);
    expect(keptStorage()[RAIL_KEY], "the other tabs' choice unmoved").toBe("collapsed");
    await showTab("Workflow");
    expect(panelOpen(), "Workflow stands as the reader left it").toBe(false);
    await showTab("Timeline");
    expect(panelOpen(), "open on the Timeline again").toBe(true);
    await reloadAt(TIMELINE_PATH);
    expect(panelOpen(), "and the next time").toBe(true);
    await showTab("Workflow");
    expect(panelOpen()).toBe(false);
  });

  test("other tabs open, the Timeline opened there; then folded on Workflow: the Timeline's choice stands, over a reload", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH, { [RAIL_KEY]: "expanded" });
    expect(panelOpen()).toBe(false);
    await clickToggle();
    expect(panelOpen()).toBe(true);
    await showTab("Workflow");
    expect(panelOpen()).toBe(true);
    await clickToggle();
    expect(panelOpen()).toBe(false);
    expect(keptStorage()[RAIL_KEY]).toBe("collapsed");
    await showTab("Timeline");
    expect(panelOpen(), "folding on Workflow doesn't fold the Timeline's").toBe(true);
    await reloadAt(TIMELINE_PATH);
    expect(panelOpen()).toBe(true);
  });

  test("folded again on the Timeline: folded there from then on, and the other tabs' choice unmoved", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH, { [RAIL_KEY]: "expanded" });
    await clickToggle();
    expect(panelOpen()).toBe(true);
    await clickToggle();
    expect(panelOpen()).toBe(false);
    expect(keptStorage()[RAIL_KEY]).toBe("expanded");
    await reloadAt(TIMELINE_PATH);
    expect(panelOpen()).toBe(false);
    await showTab("Workflow");
    expect(panelOpen()).toBe(true);
  });
});
