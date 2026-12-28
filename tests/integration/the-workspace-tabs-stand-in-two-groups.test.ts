// The project's tabs stand in two labelled groups (storyboard F44, A): *work*
// (Roadmap, Workflow, Timeline) and *tests* (Runs, Coverage, Compile, BDD).
// Each group is named to the eye, by a label inside it, and to a screen
// reader, as a group of that name. A tab that is off, and why, reads as
// before, and every tab keeps its address.
//
// The parts read here, by `data-testid`:
//   workspace-tab-group  inside the workspace band, one per group, in order:
//                        `data-group` work | tests, `role` group, its name
//                        (`aria-label`, or `aria-labelledby` a label inside
//                        it) and a visible label of the same words; the
//                        group's `workspace-tab` buttons stand inside it.
//
// The phone and tablet bands, where the work group holds two, are read in a
// real browser (tests/e2e/features/the-workspace-tabs-stand-in-two-groups-on-
// every-band.feature). Drives the REAL public/app.js under happy-dom through
// the shared mount; the desktop band.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  WORKSPACE_PATH,
  all,
  bandNames,
  defaultBoard,
  mountTimeline,
  showTab,
  squash,
} from "../helpers/timeline-tab-board";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

function groups(): HTMLElement[] {
  const band = all("workspace-tabs");
  expect(band, "the workspace shows one band").toHaveLength(1);
  return all("workspace-tab-group", band[0]!);
}

function tabsOf(group: HTMLElement): string[] {
  return all("workspace-tab", group).map((t) => squash(t));
}

/** The group's name to a screen reader: its `aria-labelledby` label's words, else its `aria-label`. */
function accessibleName(group: HTMLElement): string {
  const by = group.getAttribute("aria-labelledby");
  if (by !== null) return by.split(/\s+/).map((id) => squash(document.getElementById(id))).join(" ");
  return (group.getAttribute("aria-label") ?? "").trim();
}

/** The group's own words, its tabs left out: the label the eye reads. */
function visibleLabel(group: HTMLElement): string {
  const copy = group.cloneNode(true) as HTMLElement;
  for (const tab of Array.from(copy.querySelectorAll('[data-testid="workspace-tab"]'))) tab.remove();
  return squash(copy);
}

describe("the project's tabs stand in two labelled groups", () => {
  test("work holds Roadmap, Workflow and Timeline, and tests holds Runs, Coverage, Compile and BDD, every tab in one of them", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);

    const found = groups();
    expect(found.map((g) => g.getAttribute("data-group"))).toEqual(["work", "tests"]);
    expect(tabsOf(found[0]!)).toEqual(["Roadmap", "Workflow", "Timeline"]);
    expect(tabsOf(found[1]!)).toEqual(["Runs", "Coverage", "Compile", "BDD"]);
    expect(bandNames(), "no tab stands outside the two groups, and none twice").toEqual([...tabsOf(found[0]!), ...tabsOf(found[1]!)]);
  });

  test("each group is named to the eye and to a screen reader: work and tests", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);

    const found = groups();
    expect(found.map((g) => g.getAttribute("role"))).toEqual(["group", "group"]);
    expect(found.map(accessibleName), "named to a screen reader").toEqual(["work", "tests"]);
    expect(found.map(visibleLabel), "named to the eye, by a label inside the group").toEqual(["work", "tests"]);
  });

  test("a tab that is off still says why, in its group, and every tab keeps its address", async () => {
    await mountTimeline(defaultBoard(), WORKSPACE_PATH);

    const found = groups();
    expect(found.map((g) => g.getAttribute("data-group")), "the off tabs stand in the tests group").toEqual(["work", "tests"]);
    const tests = found[1]!;
    const coverage = all("workspace-tab", tests).find((t) => squash(t) === "Coverage")!;
    expect(coverage.hasAttribute("disabled"), "a project with no coverage yet has Coverage off").toBe(true);
    expect(coverage.getAttribute("title")).toBe("coverage lands with the first green regression");
    const bdd = all("workspace-tab", tests).find((t) => squash(t) === "BDD")!;
    expect(bdd.hasAttribute("disabled"), "a backend project has BDD off").toBe(true);

    await showTab("Timeline");
    expect(location.pathname).toBe(TIMELINE_PATH);
    await showTab("Runs");
    expect(location.pathname).toBe(WORKSPACE_PATH);
  });
});
