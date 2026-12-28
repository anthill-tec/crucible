// The Timeline's lanes as storyboard F45's first picture draws one CR:
//
// - a session is its rising spend, with no bar bearing its agent's id; over
//   its cap it says over in words, and one of unknown cost is a flat box that
//   says cost unknown;
// - a lane says in words what it did within the scope picked: idle between
//   its sessions, not started before the role's first (and across the whole
//   scope for a role with no session in it), done or abandoned after its last
//   as that session ended, and nothing past the scope's edges;
// - its pinned label gives the role, then the model (two named, three or more
//   counted), then the spend against the caps with a slash (opus, sonnet ·
//   $1.40 / $2.00; $1.10 / — with no cap; cost unknown with no price), the
//   kinds of cost set apart as the agent's card sets them apart;
// - the unknown agent's lane is the last, and drawn only when runs stand on it;
// - a key names the marks on show, each only while one is drawn;
// - across the lanes each cycle is named by its number and kind (1309
//   red-green) and each merge says ✓ <cr> merged;
// - one line above the lanes sums up what is on show: the state, how long, how
//   many actors, the spend against the caps with each kind apart, and how many
//   costs are unknown;
// - fit is lit while the view is fitted, and a click fits it again.
//
// The parts read here are in tests/helpers/timeline-tab-board.ts's header, by
// `data-testid` (places, figures and states, never colours or pixels).
//
// Drives the REAL public/app.js under happy-dom through the shared mount and a
// fixture fetch answering the timeline's reads as the board does. The clock is
// set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  choose,
  defaultBoard,
  laneHolding,
  laneLabel,
  mark,
  marks,
  mountTimeline,
  numberAttr,
  says,
  squash,
  timelinePane,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MINUTE, ORCH_LANE, T, billed, defaultExtents, laneSpend, notional } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** CR-C's scope: its first and last instant of record. */
const SCOPE = { first: T + 5 * MINUTE, last: T + 165 * MINUTE };

/** The default board, its RED sessions started on opus and FIX's on sonnet. */
function modelBoard(): TimelineBoard {
  const board = defaultBoard();
  for (const s of board.records.sessions) {
    if (s.lane === "role:RED") s.model = "opus";
    if (s.lane === "role:FIX") s.model = "sonnet";
  }
  return board;
}

/** The default board with DOCS's session gone, and a run on DOCS's lane by an agent that reported none. */
function docsNeverWorkedBoard(): TimelineBoard {
  const board = defaultBoard();
  board.records.sessions = board.records.sessions.filter((s) => s.id !== "s-docs-1");
  board.records.runs.push({ id: "r-docs-1", agentId: "docs-9", kind: "test", at: T + 125 * MINUTE, outcome: "passed", lane: "role:DOCS" });
  return board;
}

function inLane(testid: string, lane: string): HTMLElement[] {
  return all(testid).filter((el) => laneHolding(el) === lane);
}

const span = (el: HTMLElement): [number | null, number | null] => [numberAttr(el, "data-start"), numberAttr(el, "data-end")];

/** The key's items on show, by the mark each names. */
function keyItems(): string[] {
  const keys = all("timeline-key", timelinePane());
  expect(keys, "one key").toHaveLength(1);
  expect(laneHolding(keys[0]!), "the key is in no lane").toBeNull();
  return all("timeline-key-item", keys[0]!).map((k) => k.getAttribute("data-mark") ?? "");
}

function summaryLine(): HTMLElement {
  const lines = all("timeline-summary", timelinePane());
  expect(lines, "one line sums up what is on show").toHaveLength(1);
  expect(laneHolding(lines[0]!), "above the lanes, in none of them").toBeNull();
  return lines[0]!;
}

function onePart(testid: string, root: HTMLElement): HTMLElement {
  const found = all(testid, root);
  expect(found, `exactly one ${testid}`).toHaveLength(1);
  return found[0]!;
}

function fitButton(): HTMLElement {
  return onePart("timeline-fit", timelinePane());
}

describe("a session is its rising spend", () => {
  test("RED's and FIX's priced sessions show no agent's id as text on the lane", async () => {
    const board = defaultBoard();
    await mountTimeline(board, TIMELINE_PATH);

    for (const id of ["s-red-1", "s-red-2", "s-fix-1"]) {
      const record = board.records.sessions.find((s) => s.id === id)!;
      const drawn = mark("timeline-session", "data-session-id", id);
      expect(squash(drawn), `${id} bears no agent's id`).not.toContain(record.agentId);
      expect(all("timeline-spend", document).filter((a) => a.getAttribute("data-session-id") === id), `${id} is drawn as its rising spend`).toHaveLength(1);
    }
  });

  test("FIX's spend, over its cap, says over in words, and RED's, within its cap, never does", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const fix = mark("timeline-spend", "data-session-id", "s-fix-1");
    expect(fix.getAttribute("data-over")).toBe("true");
    expect(says(fix), "over its cap, in words, not by colour alone").toMatch(/\bover\b/);
    for (const id of ["s-red-1", "s-red-2", "s-green-1"]) {
      expect(says(mark("timeline-spend", "data-session-id", id)), `${id} is within its cap`).not.toMatch(/\bover\b/);
    }
  });

  test("a session of unknown cost is a box that says cost unknown, and draws no spend", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    for (const id of ["s-green-2", "s-docs-1"]) {
      const box = mark("timeline-spend-unknown", "data-session-id", id);
      expect(says(box), `${id} says its cost is unknown`).toContain("cost unknown");
      expect(says(box), `${id} is never priced at nothing`).not.toContain("$0.00");
      expect(marks("timeline-spend", "data-session-id", id)).toHaveLength(0);
    }
  });
});

describe("a lane says in words what it did within the scope picked", () => {
  test("RED is done from its last session's end to the scope's end, idle between its sessions, and never not started, its first session opening the scope", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const done = inLane("timeline-done", "role:RED");
    expect(done.map(span)).toEqual([[T + 70 * MINUTE, SCOPE.last]]);
    expect(says(done[0]!)).toContain("done");
    expect(inLane("timeline-not-started", "role:RED"), "RED's first session opens the scope").toHaveLength(0);
    const idle = inLane("timeline-idle", "role:RED");
    expect(idle.map(span)).toEqual([[T + 35 * MINUTE, T + 50 * MINUTE]]);
    expect(says(idle[0]!)).toContain("idle");
  });

  test("FIX is not started from the scope's start to its first session and done from its end to the scope's end, nothing claimed past the scope's edges", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const shown = view();
    expect(shown.since, "the view reaches past the scope's start").toBeLessThan(SCOPE.first);
    expect(shown.until, "and past its end").toBeGreaterThan(SCOPE.last);

    const notStarted = inLane("timeline-not-started", "role:FIX");
    expect(notStarted.map(span), "from the scope's start, not the view's").toEqual([[SCOPE.first, T + 110 * MINUTE]]);
    expect(says(notStarted[0]!)).toContain("not started");
    expect(inLane("timeline-done", "role:FIX").map(span), "to the scope's end, not the view's").toEqual([[T + 160 * MINUTE, SCOPE.last]]);
    expect(inLane("timeline-not-started", ORCH_LANE), "the orchestrator, whose session runs through the scope, is not 'not started'").toHaveLength(0);
    expect(inLane("timeline-done", ORCH_LANE), "nor done").toHaveLength(0);
  });

  test("GREEN, whose last session was abandoned, says abandoned from that session's end to the scope's end, and never done", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const abandoned = inLane("timeline-abandoned", "role:GREEN");
    expect(abandoned.map(span), "from the abandoned session's end, the later of its two overlapping sessions").toEqual([[T + 100 * MINUTE, SCOPE.last]]);
    expect(says(abandoned[0]!)).toContain("abandoned");
    expect(inLane("timeline-done", "role:GREEN"), "its last session was not done").toHaveLength(0);
    expect(inLane("timeline-idle", "role:GREEN"), "its sessions overlap: no idle spell").toHaveLength(0);
    expect(inLane("timeline-not-started", "role:GREEN").map(span)).toEqual([[SCOPE.first, T + 40 * MINUTE]]);
  });

  test("DOCS, with no session in the CR, is not started across the whole scope, and neither done nor idle", async () => {
    await mountTimeline(docsNeverWorkedBoard(), TIMELINE_PATH);

    const notStarted = inLane("timeline-not-started", "role:DOCS");
    expect(notStarted.map(span), "the whole scope, edge to edge").toEqual([[SCOPE.first, SCOPE.last]]);
    expect(says(notStarted[0]!)).toContain("not started");
    expect(inLane("timeline-done", "role:DOCS")).toHaveLength(0);
    expect(inLane("timeline-abandoned", "role:DOCS")).toHaveLength(0);
    expect(inLane("timeline-idle", "role:DOCS")).toHaveLength(0);
  });
});

describe("a lane's label gives its role, then the model and the spend against the caps with a slash", () => {
  test("RED reads its role, then opus, then $2.00 / $4.00", async () => {
    await mountTimeline(modelBoard(), TIMELINE_PATH);

    expect(squash(laneLabel("role:RED"))).toMatch(/^RED.*opus\s*·\s*\$2\.00\s*\/\s*\$4\.00/);
  });

  test("RED with a session on opus and one on sonnet names both models", async () => {
    const board = defaultBoard();
    board.records.sessions.find((s) => s.id === "s-red-1")!.model = "opus";
    board.records.sessions.find((s) => s.id === "s-red-2")!.model = "sonnet";
    await mountTimeline(board, TIMELINE_PATH);

    expect(squash(laneLabel("role:RED"))).toMatch(/^RED.*(opus, sonnet|sonnet, opus)\s*·\s*\$2\.00\s*\/\s*\$4\.00/);
  });

  test("RED with sessions on three models counts them, naming none", async () => {
    const board = defaultBoard();
    board.records.sessions.find((s) => s.id === "s-red-1")!.model = "opus";
    board.records.sessions.find((s) => s.id === "s-red-2")!.model = "sonnet";
    board.records.sessions.push({
      id: "s-red-3",
      agentId: "red-3",
      role: "RED",
      lane: "role:RED",
      startedAt: T + 72 * MINUTE,
      endedAt: T + 76 * MINUTE,
      status: "done",
      cr: "CR-C",
      cycleId: 1309,
      model: "haiku",
      cap: { costUsd: 2 },
      cost: billed(0.5),
      spend: [{ at: T + 75 * MINUTE, cost: billed(0.5) }],
    });
    await mountTimeline(board, TIMELINE_PATH);

    const label = squash(laneLabel("role:RED"));
    expect(label.startsWith("RED")).toBe(true);
    for (const model of ["opus", "sonnet", "haiku"]) expect(label, `three models are counted, ${model} not named`).not.toContain(model);
    const models = label.slice("RED".length, label.indexOf("$"));
    expect(models, "the count of models, between the role and the spend").toMatch(/(^|\D)3(\D|$)/);
    expect(label.slice(label.indexOf("$"))).toMatch(/^\$2\.50\s*\/\s*\$6\.00/);
  });

  test("FIX reads its role, then sonnet, then its notional $3.38 against $2.50, and over", async () => {
    await mountTimeline(modelBoard(), TIMELINE_PATH);

    const label = squash(laneLabel("role:FIX"));
    expect(label).toMatch(/^FIX.*sonnet\s*·\s*\$3\.38[^/$]*\/\s*\$2\.50/);
    expect(label).toContain("over");
  });

  test("the orchestrator, whose session has no cap, reads its spend against a dash", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(squash(laneLabel(ORCH_LANE))).toMatch(/\$1\.10\s*\/\s*—/);
  });

  test("DOCS, none of whose sessions is priced, reads cost unknown, never $0.00", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const label = squash(laneLabel("role:DOCS"));
    expect(label.startsWith("DOCS")).toBe(true);
    expect(label).toContain("cost unknown");
    expect(label).not.toContain("$0.00");
  });

  test("a lane's costs of different kinds are set apart by the card's · and never joined by a plus", async () => {
    const board = defaultBoard();
    board.records.sessions.find((s) => s.id === "s-red-2")!.cost = notional(0.6);
    await mountTimeline(board, TIMELINE_PATH);

    const label = laneLabel("role:RED");
    const costs = all("timeline-lane-cost", label).map(squash);
    expect(costs, "billed, then notional, in the board's order").toEqual([expect.stringContaining("$1.40"), expect.stringContaining("$0.60")]);
    const text = squash(label);
    expect(text, "no plus joins them").not.toContain("+");
    const from = text.indexOf(costs[0]!) + costs[0]!.length;
    expect(text.slice(from, text.indexOf(costs[1]!, from)).trim(), "the card's separator stands between them").toBe("·");
  });
});

describe("the unknown agent's lane", () => {
  test("is the last lane, and its label says unknown agent and runs only", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const lanes = all("timeline-lane", timelinePane()).map((l) => l.getAttribute("data-lane"));
    expect(lanes.at(-1)).toBe("unknown");
    expect(lanes.filter((l) => l === "unknown")).toHaveLength(1);
    const label = squash(laneLabel("unknown"));
    expect(label).toContain("unknown agent");
    expect(label).toContain("runs only");
  });

  test("is not drawn when no run stands on it", async () => {
    const board = defaultBoard();
    board.records.runs = board.records.runs.filter((r) => r.lane !== "unknown");
    await mountTimeline(board, TIMELINE_PATH);

    expect(all("timeline-lane", timelinePane()).map((l) => l.getAttribute("data-lane"))).not.toContain("unknown");
    expect(marks("timeline-lane-label", "data-lane", "unknown")).toHaveLength(0);
  });
});

describe("the key names the marks on show, each only while one is drawn", () => {
  test("on the CR in progress it names a passed run, a failed run and a state change, each in words, and no message", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const items = keyItems();
    expect(items).toEqual(expect.arrayContaining(["run-passed", "run-failed", "state"]));
    for (const item of ["run-passed", "run-failed", "state"]) expect(items.filter((i) => i === item), `${item} once`).toHaveLength(1);
    expect(items).not.toContain("message");
    expect(says(mark("timeline-key-item", "data-mark", "run-passed"))).toContain("passed");
    expect(says(mark("timeline-key-item", "data-mark", "run-failed"))).toContain("failed");
    expect(says(mark("timeline-key-item", "data-mark", "state"))).toContain("blocked");
  });

  test("on a CR with only a passed run and no state change, it names the passed run alone", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    await choose("cr", "CR-B");
    expect(all("timeline-run").map((r) => r.getAttribute("data-outcome")), "CR-B's view draws one passed run").toEqual(["passed"]);
    expect(all("timeline-state")).toHaveLength(0);

    expect(keyItems()).toEqual(["run-passed"]);
  });
});

describe("across the lanes", () => {
  test("each cycle is named by its id, then its kind: 1309 red-green, 1311 verify, 1312 fix", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(squash(mark("timeline-cycle", "data-cycle-id", "1309"))).toContain("1309 red-green");
    expect(squash(mark("timeline-cycle", "data-cycle-id", "1311"))).toContain("1311 verify");
    expect(squash(mark("timeline-cycle", "data-cycle-id", "1312"))).toContain("1312 fix");
  });

  test("a CR's merge is named ✓ CR-C merged, on no lane", async () => {
    const board = defaultBoard();
    board.records.merges.push({ cr: "CR-C", planId: 130, commit: "c3c3c3c", at: T + 164 * MINUTE });
    await mountTimeline(board, TIMELINE_PATH);

    const merge = mark("timeline-merge", "data-cr", "CR-C");
    expect(numberAttr(merge, "data-at")).toBe(T + 164 * MINUTE);
    expect(laneHolding(merge)).toBeNull();
    expect(says(merge)).toContain("✓ CR-C merged");
  });
});

describe("one line above the lanes sums up what is on show", () => {
  test("the spend of the sessions on show against their caps, each kind apart, by the one cost rule, the cap after of", async () => {
    const board = defaultBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const shown = view();
    const sum = laneSpend(board.records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since));

    const line = summaryLine();
    const costs = all("timeline-summary-cost", line);
    expect(costs.map((c) => [c.getAttribute("data-cost-source"), c.getAttribute("data-notional")])).toEqual(
      sum.costs.map((c) => [c.source, c.source === "harness" || c.notional === false ? "false" : c.notional === true ? "true" : "unknown"]),
    );
    expect(costs.map(squash)).toEqual(sum.costs.map((c) => expect.stringContaining(`$${c.usd.toFixed(2)}`)));
    const cap = onePart("timeline-summary-cap", line);
    expect(squash(cap)).toContain(`$${sum.capUsd!.toFixed(2)}`);
    const text = squash(line);
    expect(text, "no plus joins its kinds").not.toContain("+");
    const lastCost = squash(costs.at(-1)!);
    const between = text.slice(text.indexOf(lastCost) + lastCost.length, text.indexOf(squash(cap)));
    expect(between, "the spend, then of, then the caps").toMatch(/\bof\b/);
  });

  test("how many actors the sessions on show have, and how many of their costs are unknown", async () => {
    const board = defaultBoard();
    await mountTimeline(board, TIMELINE_PATH);
    const shown = view();
    const onShow = board.records.sessions.filter((s) => s.startedAt < shown.until && (s.endedAt ?? NOW) > shown.since);
    const actors = new Set(onShow.map((s) => s.agentId)).size;
    const unknown = onShow.filter((s) => s.cost === undefined).length;
    expect([actors, unknown], "the orchestrator and seven agents; GREEN's abandoned session and DOCS's are unpriced").toEqual([8, 2]);

    const line = summaryLine();
    const actorsPart = onePart("timeline-summary-actors", line);
    expect(numberAttr(actorsPart, "data-count")).toBe(8);
    expect(squash(actorsPart)).toMatch(/\b8 actors\b/);
    const unpriced = onePart("timeline-summary-unpriced", line);
    expect(numberAttr(unpriced, "data-count")).toBe(2);
    expect(squash(unpriced)).toMatch(/\b2 costs? unknown\b/);
  });

  test("with every session on show priced, it says no cost is unknown", async () => {
    const board = defaultBoard();
    for (const s of board.records.sessions) if (s.cost === undefined) s.cost = billed(0.1);
    await mountTimeline(board, TIMELINE_PATH);

    expect(all("timeline-summary-unpriced", summaryLine())).toHaveLength(0);
  });

  test("how long the CR picked has run: its last instant less its first", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const length = onePart("timeline-summary-length", summaryLine());
    expect(numberAttr(length, "data-ms")).toBe(SCOPE.last - SCOPE.first);
  });

  test("the state of the CR picked: a merged CR is done, and the CR in progress is not", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(says(onePart("timeline-summary-state", summaryLine())), "CR-C is in progress").not.toContain("done");

    await choose("cr", "CR-B");
    const b = defaultExtents()["cr:CR-B"]!;
    expect(says(onePart("timeline-summary-state", summaryLine()))).toContain("done");
    expect(numberAttr(onePart("timeline-summary-length", summaryLine()), "data-ms")).toBe(b.last - b.first);
  });
});

describe("fit is lit while the view is fitted", () => {
  test("opened fitted to the CR in progress, fit is lit; zoomed in, it is not; clicked, it fits the CR again and is lit", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const fitted = view();
    expect(fitButton().getAttribute("aria-pressed")).toBe("true");

    await actThenSettle(() => zoomButton("in").click());
    expect(view().until - view().since, "zoomed in").toBeLessThan(fitted.until - fitted.since);
    expect(fitButton().getAttribute("aria-pressed")).toBe("false");

    await actThenSettle(() => fitButton().click());
    expect(view()).toEqual(fitted);
    expect(fitButton().getAttribute("aria-pressed")).toBe("true");
  });
});
