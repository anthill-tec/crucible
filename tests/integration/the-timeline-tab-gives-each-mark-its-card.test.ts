// A card under the cursor, and under the keyboard's focus, on each mark of the
// Timeline: a message (its subject whole, from whom, to whom, who had a copy,
// when, what it answers, when it was first answered, and that the board keeps
// no message's text), a joined arrow (how many each way, the first and last
// time, every subject in time order), a start and a report back, a run, a
// session, and the rest (an event, a gate, a state, a cycle, a merge, a far
// CR's shape) with every fact their titles gave. What isn't known is named
// as unknown; every word from outside is text.
//
// The card stands 120 ms after the pointer comes onto a mark, at once under
// the focus; one at a time; the pointer may move onto it; it goes when both
// leave, and on Escape, which first closes the card and then frees the line.
// It replaces the marks' `title`, their `aria-label` staying; while it
// stands the orange line's label gives way.
//
// The contract is tests/helpers/timeline-card.ts's header, beside
// tests/helpers/timeline-tab-board.ts's and tests/helpers/timeline-line.ts's.
// Drives the REAL public/app.js under happy-dom, the clock set; the card's
// delay is a real timer.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { KEY, NOW, RELEASE, TIMELINE_PATH, all, choose, defaultBoard, defaultQueue, marks, mountTimeline, squash, view, type TimelineBoard } from "../helpers/timeline-tab-board";
import { MINUTE, ODD_EVENT_TEXT, ODD_EVENT_TYPE, ODD_SUBJECT, T, clockIn, defaultExtents } from "../helpers/timeline-tab-records";
import { GENESIS, MODELB, P1, P1_KEY, MODELB_KEY, linkMessage, linkRecords, linkScene, ownMetadata, partiesOf, type LinkMessageRec } from "../helpers/timeline-links-records";
import { liveBoard } from "../helpers/timeline-tab-marks";
import { farBoard } from "../helpers/timeline-card";
import { isPut, keyOn, lineHandle, measureTheView, hover } from "../helpers/timeline-line";
import {
  CARD_NOT_YET_MS,
  after,
  card,
  cardMarks,
  cardSays,
  cards,
  focusOn,
  hoverOn,
  pointOff,
  pointOnto,
  pressKey,
  shownLineLabels,
} from "../helpers/timeline-card";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
  delete (globalThis as { __timelinePwned?: unknown }).__timelinePwned;
});

const LAYERS_KEY = "crucible.timeline.layers";
const ALL_ON = { [LAYERS_KEY]: "spend:on,runs:on,cycles:on,events:on,agent links:on,other projects:on" };
const p = partiesOf(KEY);
const one = (found: HTMLElement[], what: string): HTMLElement => {
  expect(found, what).toHaveLength(1);
  return found[0]!;
};

/** The default board, CR-C's first failing run given its suite, its tests and its length. */
function richBoard(): TimelineBoard {
  const b = defaultBoard();
  const r = b.records.runs.find((x) => x.id === "r-red-1")!;
  Object.assign(r, { tier: "unit", total: 12, failed: 3, durationMs: 40_000 });
  const s = b.records.sessions.find((x) => x.id === "s-red-1")!;
  s.model = "claude-opus-4";
  return b;
}

async function openCrC(b: TimelineBoard = richBoard(), storage: Record<string, string> = ALL_ON): Promise<void> {
  await mountTimeline(b, TIMELINE_PATH, storage, measureTheView);
}

// ── the links' scene, with answers ─────────────────────────────────────────

const SENT_1 = linkMessage(1, 15 * MINUTE, p.genesis(), [p.us("to")], "Is the board quick?");
function answeredScene(): LinkMessageRec[] {
  const scene = linkScene(KEY).filter((m) => m.id !== 1);
  return [
    { ...SENT_1, answeredAt: T + 18 * MINUTE },
    { ...linkMessage(20, 18 * MINUTE, p.us(), [p.genesis("to"), p.modelB("cc")], "Within a second, yes"), inReplyTo: 1 },
    { ...linkMessage(21, 75 * MINUTE, p.us(), [p.genesis("to")], "answers one from before"), inReplyTo: 9_001 },
    ...scene,
  ];
}
function linksBoard(messages: LinkMessageRec[] = answeredScene()): TimelineBoard {
  return { records: linkRecords(KEY, messages), extents: defaultExtents(), queue: defaultQueue(), metadata: ownMetadata(), otherProjects: [MODELB_KEY, P1_KEY] };
}
async function openLinks(messages?: LinkMessageRec[]): Promise<void> {
  await mountTimeline(linksBoard(messages), TIMELINE_PATH, { ...ALL_ON, "crucible.timeline.projects": "open" }, measureTheView);
  await choose("cr", "CR-C");
}
/** The one arrow standing for message `id` of the scene's store. */
function messageArrow(id: number, to?: string): HTMLElement {
  const found = all("timeline-link").filter(
    (l) => l.getAttribute("data-kind") === "message" && (l.getAttribute("data-message") ?? "").endsWith(`:${id}`) && (to === undefined || l.getAttribute("data-to") === to),
  );
  return one(found, `one arrow for message ${id}${to === undefined ? "" : ` to ${to}`}`);
}

describe("a card stands under the pointer after its delay, and at once under the focus", () => {
  test("not at once under the pointer, and after 120 ms one card, the run's", async () => {
    await openCrC();
    const run = one(marks("timeline-run", "data-run-id", "r-red-1"), "CR-C's first run");
    pointOnto(run);
    expect(cards(), "no card the moment the pointer arrives").toHaveLength(0);
    await after(CARD_NOT_YET_MS);
    expect(cards(), "none yet after 40 ms").toHaveLength(0);
    await after(250);
    expect(cards()).toHaveLength(1);
    expect(cardSays()).toContain("red-1");
  });

  test("the pointer on and off a mark within its delay leaves no card", async () => {
    await openCrC();
    const run = one(marks("timeline-run", "data-run-id", "r-red-1"), "CR-C's first run");
    pointOnto(run);
    await after(CARD_NOT_YET_MS);
    pointOff(run);
    await after(300);
    expect(cards()).toHaveLength(0);
  });

  test("at once when the mark takes the keyboard's focus, and gone when the focus leaves it", async () => {
    await openCrC();
    const run = one(marks("timeline-run", "data-run-id", "r-red-1"), "CR-C's first run");
    await focusOn(run);
    expect(cards()).toHaveLength(1);
    expect(cardSays()).toContain("red-1");
    await focusOn(lineHandle());
    await after(100);
    expect(cards(), "the focus moved off the mark").toHaveLength(0);
  });

  test("one card at a time: the pointer from one mark to another leaves the second's card alone", async () => {
    await openCrC();
    const first = one(marks("timeline-run", "data-run-id", "r-red-1"), "the first run");
    const second = one(marks("timeline-run", "data-run-id", "r-green-1"), "GREEN's compile");
    await hoverOn(first);
    pointOff(first);
    await hoverOn(second);
    expect(cards()).toHaveLength(1);
    expect(cardSays()).toContain("green-1");
    expect(cardSays()).not.toContain("red-1");
  });

  test("the pointer onto the card keeps it, so its text can be selected; off both, it goes", async () => {
    await openCrC();
    const run = one(marks("timeline-run", "data-run-id", "r-red-1"), "CR-C's first run");
    await hoverOn(run);
    const shown = card();
    pointOff(run);
    pointOnto(shown);
    await after(400);
    expect(cards(), "the pointer on the card").toHaveLength(1);
    expect(card()).toBe(shown);
    pointOff(shown);
    await after(600);
    expect(cards(), "the pointer on neither").toHaveLength(0);
  });

  test("while a card stands the orange line's label gives way, and comes back when it goes", async () => {
    await openCrC();
    await hover(T + 20 * MINUTE);
    expect(shownLineLabels(), "the line follows the pointer with its label").toHaveLength(1);
    const run = one(marks("timeline-run", "data-run-id", "r-red-1"), "CR-C's first run");
    pointOnto(run);
    await after(CARD_NOT_YET_MS);
    expect(shownLineLabels(), "until the card stands, the line's label is there").toHaveLength(1);
    await after(250);
    expect(cards()).toHaveLength(1);
    expect(shownLineLabels(), "the label gives way to the card").toHaveLength(0);
    pointOff(run);
    await hover(T + 20 * MINUTE);
    await after(600);
    expect(cards()).toHaveLength(0);
    expect(shownLineLabels(), "the label is back").toHaveLength(1);
  });
});

describe("Escape first closes the card, then frees the line", () => {
  test("with the line put and a mark's card open, the first Escape closes the card and leaves the line put, the second frees it", async () => {
    await openCrC();
    await keyOn(lineHandle(), "ArrowLeft");
    expect(isPut(), "the keys put the line").toBe(true);
    const run = one(marks("timeline-run", "data-run-id", "r-red-1"), "CR-C's first run");
    await focusOn(run);
    expect(cards()).toHaveLength(1);
    await pressKey("Escape");
    expect(cards(), "the first Escape closes the card").toHaveLength(0);
    expect(isPut(), "and leaves the line put").toBe(true);
    await pressKey("Escape");
    expect(isPut(), "the second frees the line").toBe(false);
    expect(cards()).toHaveLength(0);
  });
});

describe("the card replaces the marks' title, the words a screen reader hears staying", () => {
  test("no mark of CR-C, of the links or of the release far out carries a title; each keeps its aria-label", async () => {
    await openLinks();
    const close = cardMarks();
    expect(close.length).toBeGreaterThan(10);
    for (const m of close) expect(m.getAttribute("title"), `${m.getAttribute("data-testid")} ${m.outerHTML.slice(0, 120)}`).toBeNull();
    for (const m of close.filter((x) => !["timeline-cycle", "timeline-merge"].includes(x.getAttribute("data-testid") ?? ""))) {
      expect((m.getAttribute("aria-label") ?? "").length, `${m.getAttribute("data-testid")} keeps its words`).toBeGreaterThan(4);
    }
    await unmountUi();
    await mountTimeline(farBoard(), TIMELINE_PATH, ALL_ON, measureTheView);
    await choose("release", RELEASE);
    const far = cardMarks();
    expect(far.filter((m) => m.getAttribute("data-testid") === "timeline-cr-work").length).toBeGreaterThan(0);
    for (const m of far) expect(m.getAttribute("title"), `${m.getAttribute("data-testid")} far out`).toBeNull();
  });
});

describe("a run's card: suite or tier, result in numbers, length, whose, cycle and CR", () => {
  test("a run of every fact known says them all", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-run", "data-run-id", "r-red-1"), "the first run"));
    const said = cardSays();
    for (const part of ["unit", "12", "3", "40 seconds", "red-1", "1309", "CR-C", clockIn(T + 12 * MINUTE)]) expect(said, part).toContain(part);
  });

  test("a run of no suite, count or length names each unknown, and stands by its kind", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-run", "data-run-id", "r-red-2"), "the second run"));
    const said = cardSays();
    expect(said).toContain("test");
    expect(said).toContain("unknown");
    expect(said).toContain("red-1");
  });
});

describe("a session's card: role, id, model, start, end or running, how it ended, cost against its cap, runs and failures", () => {
  test("RED's first session, done", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-session", "data-session-id", "s-red-1"), "RED's first session"));
    const said = cardSays();
    for (const part of ["RED", "red-1", "claude-opus-4", clockIn(T + 5 * MINUTE), clockIn(T + 35 * MINUTE), "done", "$1.40", "$2.00", "2 runs", "1 failed"]) expect(said, part).toContain(part);
  });

  test("GREEN's abandoned session of unknown cost and no model", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-session", "data-session-id", "s-green-2"), "GREEN's second session"));
    const said = cardSays();
    for (const part of ["green-2", "abandoned", "cost unknown", "model unknown"]) expect(said, part).toContain(part);
  });

  test("a session still at work says it is running, and no end", async () => {
    await mountTimeline(liveBoard(), TIMELINE_PATH, ALL_ON, measureTheView);
    await hoverOn(one(marks("timeline-session", "data-session-id", "s-red-3"), "RED's running session"));
    const said = cardSays();
    expect(said).toContain("running");
    expect(said).toContain("$0.30");
    expect(said).toContain("$2.00");
  });
});

describe("an event, a gate, a state and a cycle: all their titles said, laid out", () => {
  test("the event's kind, its words whole, when, and its CR", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-event", "data-event-id", "41"), "event 41"));
    const said = cardSays();
    for (const part of ["ruling-asked", "which cap holds for FIX", clockIn(T + 20 * MINUTE), "CR-C"]) expect(said, part).toContain(part);
  });

  test("the gate's outcome, when, and its CR", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-gate", "data-gate-id", "g-c-1"), "the failed gate"));
    const said = cardSays();
    for (const part of ["failed", clockIn(T + 140 * MINUTE), "CR-C"]) expect(said, part).toContain(part);
  });

  test("the state and when", async () => {
    await openCrC();
    const state = one(
      all("timeline-state").filter((s) => s.getAttribute("data-state") === "blocked"),
      "VERIFY's blocked state",
    );
    await hoverOn(state);
    const said = cardSays();
    expect(said).toContain("blocked");
    expect(said).toContain(clockIn(T + 101 * MINUTE));
  });

  test("the cycle: its id, kind, CR, start and end", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-cycle", "data-cycle-id", "1311"), "cycle 1311"));
    const said = cardSays();
    for (const part of ["1311", "verify", "CR-C", clockIn(T + 100 * MINUTE), clockIn(T + 106 * MINUTE)]) expect(said, part).toContain(part);
  });

  test("the merge far out: its CR, merged, and when; and a far CR's shape: its CR, its role, its spend and its runs", async () => {
    await mountTimeline(farBoard(), TIMELINE_PATH, ALL_ON, measureTheView);
    await choose("release", RELEASE);
    const merge = one(marks("timeline-merge", "data-cr", "CR-P"), "CR-P's merge");
    await hoverOn(merge);
    expect(cardSays()).toContain("CR-P");
    expect(cardSays()).toContain("merged");
    expect(cardSays()).toContain(clockIn(Number(merge.getAttribute("data-at"))));
    pointOff(merge);
    pointOff(card());
    await after(600);
    const shape = all("timeline-cr-work").find((s) => s.getAttribute("data-cr") === "CR-P" && (s.getAttribute("aria-label") ?? "").includes("runs"))!;
    expect(shape, "a shape of CR-P far out").toBeDefined();
    const words = shape.getAttribute("aria-label") ?? "";
    await hoverOn(shape);
    for (const part of words.split(/, |: | – /)) expect(cardSays(), part).toContain(part.trim());
  });
});

describe("a message's card: its subject whole, its parties, when, what it answers, when it was answered", () => {
  test("the answer: subject, from whom, to whom and who had a copy by address and project, when, the subject it answers, no answer of it on record, and that the board keeps no text", async () => {
    await openLinks();
    await hoverOn(messageArrow(20, `project:${GENESIS.address}`));
    const said = cardSays();
    expect(squash(one(all("timeline-card-subject", card()), "the subject"))).toBe("Within a second, yes");
    for (const part of ["Mainline - Timeline", "Timeline", GENESIS.address, GENESIS.project, MODELB.address, MODELB.project, clockIn(T + 18 * MINUTE)]) expect(said, part).toContain(part);
    expect(said).toContain('answers "Is the board quick?"');
    expect(said).toContain("no answer on record");
    expect(said).toContain("the board keeps no message's text");
  });

  test("the question: when it was first answered", async () => {
    await openLinks();
    await hoverOn(messageArrow(1));
    const said = cardSays();
    expect(said).toContain("Is the board quick?");
    expect(said).toContain(clockIn(T + 18 * MINUTE));
    expect(said).not.toContain("no answer on record");
  });

  test("one that answers a message the page doesn't hold says it answers an earlier message", async () => {
    await openLinks();
    await hoverOn(messageArrow(21));
    expect(cardSays()).toContain("answers an earlier message");
  });

  test("a message with a project of this board gives a link to its Timeline at the stretch on show; one known only through Sandesh gives none", async () => {
    await openLinks();
    await hoverOn(messageArrow(7));
    const links = all("timeline-card-project", card());
    expect(links).toHaveLength(1);
    const href = new URL(links[0]!.getAttribute("href") ?? "", "http://localhost");
    expect(href.pathname).toBe(`/p/${P1_KEY}/timeline`);
    const v = view();
    expect(Number(href.searchParams.get("since"))).toBe(Math.round(v.since));
    expect(Number(href.searchParams.get("until"))).toBe(Math.round(v.until));
    expect(cardSays()).toContain(P1.address);
    pointOff(messageArrow(7));
    await after(600);
    await hoverOn(messageArrow(1));
    expect(all("timeline-card-project", card())).toHaveLength(0);
  });

  test("under the keyboard's focus a message gives the same card", async () => {
    await openLinks();
    await focusOn(messageArrow(1));
    expect(cards()).toHaveLength(1);
    expect(squash(one(all("timeline-card-subject", card()), "the subject"))).toBe("Is the board quick?");
  });
});

describe("a joined arrow's card: how many each way, first and last time, every subject in time order", () => {
  test("twelve messages both ways within a minute: twelve items in time order, each its subject and way, counts and times", async () => {
    const s = 1_000;
    const burst = Array.from({ length: 12 }, (_, i) =>
      linkMessage(300 + i, 80 * MINUTE + i * 5 * s, i % 3 === 2 ? p.us() : p.genesis(), [i % 3 === 2 ? p.genesis("to") : p.us("to")], `burst ${i}`),
    );
    await openLinks([...linkScene(KEY), ...burst]);
    const arrow = one(
      all("timeline-link").filter((l) => l.getAttribute("data-kind") === "message" && Number(l.getAttribute("data-count")) === 12),
      "the twelve joined",
    );
    await hoverOn(arrow);
    const items = all("timeline-card-item", card());
    expect(items.map((i) => Number(i.getAttribute("data-at")))).toEqual(burst.map((m) => m.at));
    items.forEach((item, i) => expect(squash(item), `item ${i}`).toContain(`burst ${i}`));
    const said = cardSays();
    expect(said).toContain("8");
    expect(said).toContain("4");
    expect(said).toContain(clockIn(T + 80 * MINUTE));
  });
});

describe("a start's and a report's card: who, whom, when; of a report how it ended, how long, what it cost", () => {
  test("RED's start by the orchestrator, and its report back", async () => {
    await openLinks();
    const start = one(all("timeline-link").filter((l) => l.getAttribute("data-kind") === "start" && l.getAttribute("data-link-session") === "s-red"), "RED's start");
    await hoverOn(start);
    for (const part of ["orch-1", "RED", clockIn(T + 10 * MINUTE)]) expect(cardSays(), part).toContain(part);
    pointOff(start);
    await after(600);
    const report = one(all("timeline-link").filter((l) => l.getAttribute("data-kind") === "report" && l.getAttribute("data-link-session") === "s-red"), "RED's report");
    await hoverOn(report);
    const said = cardSays();
    for (const part of ["orch-1", clockIn(T + 40 * MINUTE), "done", "30 minutes", "cost unknown"]) expect(said, part).toContain(part);
  });
});

describe("every word from outside is text, however odd or long", () => {
  test("a subject of markup is drawn as text, and nothing of it runs", async () => {
    await openLinks([...linkScene(KEY), linkMessage(400, 75 * MINUTE, p.genesis(), [p.us("to")], ODD_SUBJECT)]);
    await hoverOn(messageArrow(400));
    const subject = one(all("timeline-card-subject", card()), "the subject");
    expect(subject.textContent).toBe(ODD_SUBJECT);
    expect(card().querySelectorAll("img, b, script").length).toBe(0);
    expect((globalThis as { __timelinePwned?: unknown }).__timelinePwned).toBeUndefined();
  });

  test("a subject of a thousand characters stands whole in the card", async () => {
    const long = `${"ऑ".repeat(20)}${" a long subject".repeat(70)}`.slice(0, 1000);
    expect(long.length).toBe(1000);
    await openLinks([...linkScene(KEY), linkMessage(401, 75 * MINUTE, p.genesis(), [p.us("to")], long)]);
    await hoverOn(messageArrow(401));
    expect(one(all("timeline-card-subject", card()), "the subject").textContent).toBe(long);
  });

  test("an event's odd type and words, and an address of three hundred characters, are text", async () => {
    await openCrC();
    await hoverOn(one(marks("timeline-event", "data-event-id", "42"), "event 42"));
    expect(card().textContent).toContain(ODD_EVENT_TYPE);
    expect(card().textContent).toContain(ODD_EVENT_TEXT);
    expect(card().querySelectorAll("img, b, i").length).toBe(0);
    await unmountUi();
    const address = `Mainline - ${"<i>x</i>".repeat(36)}`.slice(0, 300);
    await openLinks([...linkScene(KEY), linkMessage(402, 75 * MINUTE, { ...p.genesis(), address }, [p.us("to")], "from far")]);
    await hoverOn(messageArrow(402));
    expect(card().textContent).toContain(address);
    expect(card().querySelectorAll("i").length).toBe(0);
  });
});
