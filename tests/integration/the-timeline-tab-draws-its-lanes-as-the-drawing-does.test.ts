// The Timeline's lanes as storyboard F45's first picture draws one CR:
//
// - a session is its rising spend, with no bar bearing its agent's id; over
//   its cap it says over in words, and one of unknown cost is a flat box that
//   says cost unknown;
// - a lane says in words what it did within the scope picked: idle between
//   its sessions, not started before the role's first (and across the whole
//   scope for a role with no session in it), done, abandoned or end unknown
//   after its last as that session ended, and nothing past the scope's edges;
// - an orchestrator says idle, within its own session, where agents it started
//   are at work and its spend, as reported, stands still, its spend drawn on
//   as one area beneath; not while its spend rises, nor where none of its
//   agents works, nor where no spend was reported along the way;
// - its pinned label gives the role, then the model (two named, three or more
//   counted, model unknown when none was given), then the spend against the
//   caps with a slash (opus, sonnet · $1.40 / $2.00; $1.10 / — with no cap;
//   cost unknown with no price), the kinds of cost set apart as the agent's
//   card sets them apart; an orchestrator's gives its id and, when the
//   project's metadata gives it an address, its place (vidushi-CRU · Mainline);
// - the lanes stand orchestrators first, then the roles in the order each
//   began work in the scope picked, whatever their words, then the unknown
//   agent's, and keep their places as the view moves over what was read;
// - the unknown agent's lane is the last, and drawn only when runs stand on it;
// - a cancelled run is a tick that says so;
// - a key names the marks on show, each only while one is drawn;
// - across the lanes each cycle is named by its number and kind (1309
//   red-green) and each merge says ✓ <cr> merged;
// - one line above the lanes sums up what is on show: the state (running, or
//   done once merged), how long, how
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
  stripPart,
  timelinePane,
  view,
  zoomButton,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import {
  DAY,
  MINUTE,
  ORCH,
  ORCH_LANE,
  T,
  billed,
  defaultExtents,
  harness,
  laneSpend,
  notional,
  type SessionRec,
} from "../helpers/timeline-tab-records";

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
  board.records.runs.push({ id: "r-docs-1", agentId: "docs-9", kind: "test", at: T + 125 * MINUTE, outcome: "passed", lane: "role:DOCS", cr: "CR-C", cycleId: 1312 });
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

  test("DOCS, with no session in the CR but a run of it at 125m, is not started from the scope's start to that run and never after it, and neither done nor idle", async () => {
    await mountTimeline(docsNeverWorkedBoard(), TIMELINE_PATH);

    const notStarted = inLane("timeline-not-started", "role:DOCS");
    expect(notStarted.map(span), "from the scope's start to the run the lane holds").toEqual([[SCOPE.first, T + 125 * MINUTE]]);
    expect(says(notStarted[0]!)).toContain("not started");
    expect(inLane("timeline-done", "role:DOCS")).toHaveLength(0);
    expect(inLane("timeline-abandoned", "role:DOCS")).toHaveLength(0);
    expect(inLane("timeline-idle", "role:DOCS")).toHaveLength(0);
  });

  test("FIX, holding a run of the CR at 100m before its first session at 110m, is not started only up to that run", async () => {
    const board = defaultBoard();
    board.records.runs.push({ id: "r-fix-0", agentId: "fix-0", kind: "test", at: T + 100 * MINUTE, outcome: "failed", lane: "role:FIX", cr: "CR-C", cycleId: 1311 });
    board.records.runs.sort((a, b) => a.at - b.at);
    await mountTimeline(board, TIMELINE_PATH);

    const notStarted = inLane("timeline-not-started", "role:FIX");
    expect(notStarted.map(span), "from the scope's start to the run, not to the first session").toEqual([[SCOPE.first, T + 100 * MINUTE]]);
    expect(inLane("timeline-done", "role:FIX").map(span), "its session still ends in done").toEqual([[T + 160 * MINUTE, SCOPE.last]]);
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

  test("the state of the CR picked: the CR in progress says running, never done; a merged CR says done, never running", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const c = says(onePart("timeline-summary-state", summaryLine()));
    expect(c, "CR-C is under way").toMatch(/\brunning\b/);
    expect(c, "CR-C is in progress").not.toContain("done");

    await choose("cr", "CR-B");
    const b = defaultExtents()["cr:CR-B"]!;
    const state = says(onePart("timeline-summary-state", summaryLine()));
    expect(state).toMatch(/\bdone\b/);
    expect(state, "CR-B has merged").not.toMatch(/\brunning\b/);
    expect(numberAttr(onePart("timeline-summary-length", summaryLine()), "data-ms")).toBe(b.last - b.first);
  });

  test("once the CR that was under way has merged, its line says done, no longer running", async () => {
    const board = defaultBoard();
    board.records.merges.push({ cr: "CR-C", planId: 130, commit: "c3c3c3c", at: T + 165 * MINUTE });
    board.queue = board.queue.map((r) => (r.cr === "CR-C" ? { ...r, status: "COMPLETED" } : r));
    await mountTimeline(board, TIMELINE_PATH);
    await choose("cr", "CR-C");

    const state = says(onePart("timeline-summary-state", summaryLine()));
    expect(state).toMatch(/\bdone\b/);
    expect(state).not.toMatch(/\brunning\b/);
  });
});

describe("away from the CR picked, the summary's length is that of what is on show", () => {
  const lengthOnShow = (): number => numberAttr(onePart("timeline-summary-length", summaryLine()), "data-ms")!;

  test("zoomed in on the CR picked so that it is no longer whole on show, the length is no longer than the view", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(lengthOnShow(), "fitted, the CR's own length").toBe(SCOPE.last - SCOPE.first);

    await actThenSettle(() => zoomButton("in").click());
    const shown = view();
    expect(shown.until - shown.since, "zoomed in, the view is shorter than the CR").toBeLessThan(SCOPE.last - SCOPE.first);
    expect(lengthOnShow(), "the length of what is on show, never the whole CR's").toBeLessThanOrEqual(shown.until - shown.since);
    expect(lengthOnShow()).toBeGreaterThan(0);
  });

  test("scrolled back by the strip so that the CR picked is only partly on show, the length is no longer the whole CR's, nor longer than the view", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    await actThenSettle(() => stripPart("timeline-strip-back").click());
    const shown = view();
    expect(shown.until, "the CR's end is no longer on show").toBeLessThan(SCOPE.last);
    expect(shown.until, "but part of it is").toBeGreaterThan(SCOPE.first);
    expect(lengthOnShow(), "what is on show, not the CR picked").not.toBe(SCOPE.last - SCOPE.first);
    expect(lengthOnShow()).toBeLessThanOrEqual(shown.until - shown.since);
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

describe("after a role's last session of unknown end, the lane says end unknown", () => {
  test("VERIFY, whose last session ended with no one saying how, says end unknown from that session's end to the scope's end, and never done", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const unknown = inLane("timeline-end-unknown", "role:VERIFY");
    expect(unknown.map(span)).toEqual([[T + 105 * MINUTE, SCOPE.last]]);
    expect(says(unknown[0]!)).toContain("end unknown");
    expect(inLane("timeline-done", "role:VERIFY"), "its last session was not said done").toHaveLength(0);
    expect(inLane("timeline-abandoned", "role:VERIFY"), "nor abandoned").toHaveLength(0);
    expect(
      all("timeline-end-unknown").filter((el) => laneHolding(el) !== "role:VERIFY"),
      "no other lane's last session is of unknown end",
    ).toHaveLength(0);
  });
});

describe("a cancelled run is a tick that says so", () => {
  test("GREEN's aborted run is a tick at its finish on GREEN's lane that says cancelled, never passed or failed, and the key says run cancelled", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const tick = mark("timeline-run", "data-run-id", "r-green-2");
    expect(laneHolding(tick)).toBe("role:GREEN");
    expect(numberAttr(tick, "data-at")).toBe(T + 90 * MINUTE);
    expect(tick.getAttribute("data-outcome")).toBe("aborted");
    expect(says(tick)).toMatch(/\bcancelled\b/);
    expect(says(tick)).not.toMatch(/\b(passed|failed)\b/);

    expect(keyItems().filter((i) => i === "run-cancelled"), "run cancelled is named once").toHaveLength(1);
    expect(says(mark("timeline-key-item", "data-mark", "run-cancelled"))).toContain("run cancelled");
  });

  test("the key names run cancelled only while a cancelled run is on show: not for CR-B, whose view has none, though the page holds CR-C's", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(keyItems()).toContain("run-cancelled");

    await choose("cr", "CR-B");
    expect(marks("timeline-run", "data-run-id", "r-green-2"), "CR-B's view draws no cancelled run").toHaveLength(0);
    expect(keyItems()).not.toContain("run-cancelled");
  });
});

describe("a lane whose sessions gave no model says model unknown", () => {
  test("GREEN and DOCS, none of whose sessions gave a model, read model unknown between the role and the spend; RED and FIX, whose did, never do", async () => {
    await mountTimeline(modelBoard(), TIMELINE_PATH);

    expect(squash(laneLabel("role:GREEN"))).toMatch(/^GREEN.*model unknown.*\$2\.72/);
    expect(squash(laneLabel("role:DOCS"))).toMatch(/^DOCS.*model unknown.*cost unknown/);
    expect(squash(laneLabel("role:RED"))).not.toContain("model unknown");
    expect(squash(laneLabel("role:FIX"))).not.toContain("model unknown");
  });
});

/** The project's metadata as the board holds it for Mainline's orchestrator, vidushi-CRU. */
const MAINLINE_METADATA = { SANDESH_PROJECT: "Crucible", SANDESH_ADDRESS: "Mainline - Crucible", WORKFLOW_ORCHESTRATOR: "vidushi-CRU" };
const MAIN_LANE = "orchestrator:vidushi-CRU";
const TRACK_LANE = "orchestrator:track-1";

/** A session of `role` on its own lane within CR-C, done and priced. */
function sessionOf(lane: string, role: string, id: string, startedAt: number, endedAt: number): SessionRec {
  return { id, agentId: id.replace(/^s-/, ""), role, lane, startedAt, endedAt, status: "done", cr: "CR-C", cap: { costUsd: 1 }, cost: billed(0.2), spend: [] };
}

/** The default board, its orchestrator vidushi-CRU in place of orch-1, and a track's orchestrator, track-1, at work late in CR-C. */
function orchestratorsBoard(): TimelineBoard {
  const board = defaultBoard();
  const r = board.records;
  for (const s of r.sessions) if (s.agentId === ORCH) Object.assign(s, { agentId: "vidushi-CRU", lane: MAIN_LANE });
  for (const e of r.events) if (e.reporter === ORCH) Object.assign(e, { reporter: "vidushi-CRU", lane: MAIN_LANE });
  for (const m of r.messages) if (m.lane === ORCH_LANE) m.lane = MAIN_LANE;
  for (const g of r.gates ?? []) if (g.lane === ORCH_LANE) g.lane = MAIN_LANE;
  r.sessions.push({ ...sessionOf(TRACK_LANE, "ORCHESTRATOR", "s-track-1", T + 130 * MINUTE, T + 160 * MINUTE), agentId: "track-1", cap: undefined });
  return board;
}

describe("an orchestrator's label gives its id, and its place when the project's metadata gives it an address", () => {
  test("Mainline's reads vidushi-CRU · Mainline; a track's, which the metadata gives no address, reads track-1 and no place", async () => {
    const board = orchestratorsBoard();
    board.metadata = { ...MAINLINE_METADATA };
    await mountTimeline(board, TIMELINE_PATH);

    const main = squash(laneLabel(MAIN_LANE));
    expect(main).toMatch(/^vidushi-CRU\s*·\s*Mainline\b/);
    expect(main, "the place, not the whole address").not.toContain("Mainline - Crucible");
    const track = squash(laneLabel(TRACK_LANE));
    expect(track).toMatch(/^track-1\b/);
    expect(track, "the address is Mainline's, not the track's").not.toContain("Mainline");
  });

  test("with no address in the project's metadata, Mainline's orchestrator reads its id and no place", async () => {
    await mountTimeline(orchestratorsBoard(), TIMELINE_PATH);

    const main = squash(laneLabel(MAIN_LANE));
    expect(main).toMatch(/^vidushi-CRU\b/);
    expect(main).not.toContain("Mainline");
  });
});

/** The lanes top to bottom. */
function laneOrder(): string[] {
  return all("timeline-lane", timelinePane()).map((l) => l.getAttribute("data-lane") ?? "");
}

/** Orchestrators first, in either order, then `rest` exactly. */
function expectOrder(orchestrators: string[], rest: string[], when: string): void {
  const lanes = laneOrder();
  expect(lanes.slice(0, orchestrators.length).sort(), `${when}: the orchestrators first`).toEqual([...orchestrators].sort());
  expect(lanes.slice(orchestrators.length), `${when}: then the roles as each began work, then the unknown agent`).toEqual(rest);
}

/** The default board, DOCS at work first after RED and FIX before GREEN: the roles begin out of the order work flows. */
function rolesOutOfOrderBoard(): TimelineBoard {
  const board = defaultBoard();
  for (const s of board.records.sessions) {
    if (s.id === "s-docs-1") Object.assign(s, { startedAt: T + 6 * MINUTE, endedAt: T + 12 * MINUTE });
    if (s.id === "s-fix-1") Object.assign(s, { startedAt: T + 20 * MINUTE, endedAt: T + 60 * MINUTE, spend: [] });
  }
  return board;
}

/** The orchestrators' board, with three roles the page has never heard of: PLANNER, CODER and REVIEWER. */
function newRolesBoard(): TimelineBoard {
  const board = orchestratorsBoard();
  board.records.sessions.push(
    sessionOf("role:PLANNER", "PLANNER", "s-planner-1", T + 7 * MINUTE, T + 30 * MINUTE),
    sessionOf("role:CODER", "CODER", "s-coder-1", T + 45 * MINUTE, T + 70 * MINUTE),
    sessionOf("role:REVIEWER", "REVIEWER", "s-reviewer-1", T + 102 * MINUTE, T + 108 * MINUTE),
  );
  return board;
}

const NEW_ROLES_ORDER = ["role:RED", "role:PLANNER", "role:GREEN", "role:CODER", "role:VERIFY", "role:REVIEWER", "role:FIX", "role:DOCS", "unknown"];

describe("the order of the lanes: orchestrators, then the roles as each began work, then the unknown agent", () => {
  test("today's roles stand in the order they began work in CR-C: RED, DOCS, FIX, GREEN, VERIFY", async () => {
    await mountTimeline(rolesOutOfOrderBoard(), TIMELINE_PATH);

    expectOrder([ORCH_LANE], ["role:RED", "role:DOCS", "role:FIX", "role:GREEN", "role:VERIFY", "unknown"], "opened on CR-C");
  });

  test("roles the page has never heard of take their places among today's by when each began, each under its own word", async () => {
    await mountTimeline(newRolesBoard(), TIMELINE_PATH);

    expectOrder([MAIN_LANE, TRACK_LANE], NEW_ROLES_ORDER, "opened on CR-C");
    for (const role of ["PLANNER", "CODER", "REVIEWER"]) {
      expect(squash(laneLabel(`role:${role}`)).startsWith(role), `${role}'s lane reads its own word`).toBe(true);
    }
  });

  test("no lane changes place as the view moves out over what was read, back past CR-B's GREEN session, and fits CR-C again", async () => {
    await mountTimeline(newRolesBoard(), TIMELINE_PATH);
    expectOrder([MAIN_LANE, TRACK_LANE], NEW_ROLES_ORDER, "opened on CR-C");

    for (let i = 0; i < 12 && view().since > T - DAY + 5 * MINUTE; i++) {
      await actThenSettle(() => zoomButton("out").click());
      expectOrder([MAIN_LANE, TRACK_LANE], NEW_ROLES_ORDER, `zoomed out ${i + 1} times`);
    }
    expect(view().since, "the view reaches back past CR-B's GREEN session's start").toBeLessThanOrEqual(T - DAY + 5 * MINUTE);
    expect(marks("timeline-session", "data-session-id", "s-b-green"), "GREEN's session a day back is on show").toHaveLength(1);

    await actThenSettle(() => fitButton().click());
    expectOrder([MAIN_LANE, TRACK_LANE], NEW_ROLES_ORDER, "fitted to CR-C again");
  });
});

/**
 * The default board, its orchestrator's session (`s-orch`) started at T − 20
 * min, after spend reports are whole since (T − 30 min), and running all
 * through CR-C, carrying the spend reports given, priced by its harness.
 */
function orchestratorSpendBoard(reports: Array<[minutes: number, usd: number]>): TimelineBoard {
  const board = defaultBoard();
  const orch = board.records.sessions.find((s) => s.id === "s-orch")!;
  orch.startedAt = T - 20 * MINUTE;
  orch.spend = reports.map(([minutes, usd]) => ({ at: T + minutes * MINUTE, cost: harness(usd) }));
  orch.cost = harness(reports.at(-1)![1]);
  return board;
}

/** Its spend reported at T+10 ($0.50) and T+20 ($0.60), standing still to T+90 ($0.60), then rising to T+120 ($1.10), the last report. */
const STILL_FROM_20_TO_90: Array<[number, number]> = [
  [10, 0.5],
  [20, 0.6],
  [90, 0.6],
  [120, 1.1],
];

/** The orchestrator's idle spells on its lane, each saying idle. */
function orchestratorIdle(lane: string): Array<[number | null, number | null]> {
  const idle = inLane("timeline-idle", lane);
  for (const spell of idle) expect(says(spell), "the spell says idle").toContain("idle");
  return idle.map(span);
}

describe("an orchestrator is idle while agents it started are at work and its own spend, as reported, stands still", () => {
  // The agents orch-1 started at work in CR-C: RED T+5–35, GREEN T+40–100
  // (two overlapping), RED T+50–70, VERIFY T+100–105, FIX T+110–160, DOCS
  // T+120–130; none at work T+35–40 nor T+105–110.
  test("it is idle where its spend stands still between two reports and agents it started are at work, never across T+35–40 when none of them works, nor where its spend rises, nor past its last report", async () => {
    await mountTimeline(orchestratorSpendBoard(STILL_FROM_20_TO_90), TIMELINE_PATH);

    expect(orchestratorIdle(ORCH_LANE)).toEqual([
      [T + 20 * MINUTE, T + 35 * MINUTE],
      [T + 40 * MINUTE, T + 90 * MINUTE],
    ]);
  });

  test("its spend is drawn as one area through the spell, not broken off, from its reports", async () => {
    await mountTimeline(orchestratorSpendBoard(STILL_FROM_20_TO_90), TIMELINE_PATH);

    expect(orchestratorIdle(ORCH_LANE), "the spell is drawn").toEqual([
      [T + 20 * MINUTE, T + 35 * MINUTE],
      [T + 40 * MINUTE, T + 90 * MINUTE],
    ]);
    const areas = inLane("timeline-spend", ORCH_LANE);
    expect(areas.map((a) => a.getAttribute("data-session-id")), "one area for its one session").toEqual(["s-orch"]);
    expect(numberAttr(areas[0]!, "data-start")!, "from before the first spell").toBeLessThanOrEqual(T + 20 * MINUTE);
    const end = numberAttr(areas[0]!, "data-end");
    expect(end === null || end >= T + 90 * MINUTE, `to past the last spell, or on to now while its session runs (data-end ${end})`).toBe(true);
    expect(areas[0]!.getAttribute("data-rise"), "drawn from its kept reports").toBe("reported");
  });

  test("while its reported spend rises it is not idle, though agents it started are at work", async () => {
    await mountTimeline(
      orchestratorSpendBoard([
        [10, 0.5],
        [20, 0.6],
        [50, 0.6],
        [90, 0.9],
        [120, 1.1],
      ]),
      TIMELINE_PATH,
    );

    expect(orchestratorIdle(ORCH_LANE), "still T+20–50 only, GREEN and RED at work T+50–90 while it rose").toEqual([
      [T + 20 * MINUTE, T + 35 * MINUTE],
      [T + 40 * MINUTE, T + 50 * MINUTE],
    ]);
  });

  test("an agent another orchestrator started doesn't make this one idle, and that orchestrator, with no spend reported along the way, has no idle spell and says nothing of it", async () => {
    const board = orchestratorSpendBoard(STILL_FROM_20_TO_90);
    board.records.sessions.push(
      {
        id: "s-track-1",
        agentId: "track-1",
        role: "ORCHESTRATOR",
        lane: TRACK_LANE,
        startedAt: T - 60 * MINUTE,
        status: "running",
        cost: harness(0.3),
        spend: [],
      },
      { ...sessionOf("role:RED", "RED", "s-red-t", T + 35 * MINUTE, T + 40 * MINUTE), dispatchedBy: "track-1" },
    );
    await mountTimeline(board, TIMELINE_PATH);

    expect(orchestratorIdle(ORCH_LANE), "orch-1 is not idle T+35–40, where only track-1's agent works").toEqual([
      [T + 20 * MINUTE, T + 35 * MINUTE],
      [T + 40 * MINUTE, T + 90 * MINUTE],
    ]);
    expect(laneLabel(TRACK_LANE), "track-1's lane is drawn").toBeDefined();
    expect(inLane("timeline-idle", TRACK_LANE), "track-1 reported no spend along the way").toHaveLength(0);
    const trackLane = all("timeline-lane").filter((l) => l.getAttribute("data-lane") === TRACK_LANE);
    expect(trackLane, "one lane for track-1").toHaveLength(1);
    expect(squash(trackLane[0]!), "nothing on track-1's lane says idle").not.toMatch(/\bidle\b/);
  });

  test("a role's idle spell between two of its sessions stays as it was beside the orchestrator's", async () => {
    await mountTimeline(orchestratorSpendBoard(STILL_FROM_20_TO_90), TIMELINE_PATH);

    expect(orchestratorIdle(ORCH_LANE), "the orchestrator's spells").toEqual([
      [T + 20 * MINUTE, T + 35 * MINUTE],
      [T + 40 * MINUTE, T + 90 * MINUTE],
    ]);
    expect(orchestratorIdle("role:RED"), "RED's spell between its sessions").toEqual([[T + 35 * MINUTE, T + 50 * MINUTE]]);
    expect(inLane("timeline-idle", "role:GREEN"), "GREEN's sessions overlap").toHaveLength(0);
  });
});
