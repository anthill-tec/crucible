// The Timeline draws how the work moved between lanes: each start, report back
// and message is an arrow pointing at who received it, between the right
// lanes, at the right time; arrows too close to tell apart join into one with
// their number on it. Messages with other projects show from the start, on
// lanes of their own under the orchestrators and above the roles; more than
// two fold into one lane at first, which a click or Enter opens and folds
// again, and this browser remembers it. A project of this board is a link to
// its Timeline; one known only through Sandesh is no link and says why. Two
// switches, agent links (off at first) and other projects (on at first),
// follow events and are kept as the others are; the key names the kinds of
// link on show. Far out, at the release's level, neither switch is offered and
// no link or lane of another project is drawn; they come back as they were.
// Text from outside is drawn as text.
//
// The page is the real one under happy-dom; the contract is
// tests/helpers/timeline-tab-board.ts's header, and what this suite adds:
//
//   timeline-link            one per arrow drawn, a group of joined arrows
//                            one: `data-kind` start | report | message,
//                            `data-among` agents | projects, `data-from` and
//                            `data-to` the lane ids it links (the head at
//                            `data-to`'s), `data-at` its (first's) time,
//                            `data-count` how many it stands for (1 alone);
//                            a start's or report's session in
//                            `data-link-session`, a message's "store:id" in
//                            `data-message`; `data-cc` "true" for a message
//                            its receiver had in copy. It says itself in its
//                            title and `aria-label`, is a mark of the
//                            keyboard's walk (a `tabindex`), and a joined one
//                            holds a `timeline-link-count` saying its number.
//                            A click or Enter on a joined one fits the view to
//                            its span, room at both sides, never under five
//                            minutes; one of the same second changes nothing.
//                            Arrows of the same kind between the same two
//                            lanes join WHICHEVER WAY THEY POINT: `data-from`,
//                            `data-to` and `data-at` are the group's first's,
//                            `data-count` all it stands for.
//     timeline-link-head     each head, `data-lane` the lane it points at:
//                            one at `data-to`'s for an arrow all one way; one
//                            at each end for one both ways.
//     timeline-link-foot     the foot at the sender's end: one for an arrow
//                            all one way, none for one both ways.
//     timeline-link-count    beside a head, `data-lane` that head's lane,
//                            saying how many arrive there: one, at `data-to`,
//                            for a joined arrow all one way (none alone); one
//                            beside each head, 1 included, for one both ways.
//   lanes of other projects  `timeline-lane` / `timeline-lane-label` with
//                            `data-lane` "project:<address>", named by the
//                            address, "another project" beneath; folded, one
//                            lane `data-lane` "projects" saying "<n> other
//                            projects", whose `timeline-projects-fold` button
//                            (`aria-expanded`) opens and folds them. Its name,
//                            `timeline-project-name`: for a project of this
//                            board an `a` to /p/<key>/timeline marked ↗; for
//                            one known only through Sandesh no link, marked ⊘,
//                            in the tab order, its title saying why.
//   a dispatcher's lane      orchestrator:<its id>, cost unknown when it
//                            reports no session of its own; a track's address
//                            of this project a lane address:<address>.
//   switches                 `timeline-switch` with `data-switch` and words
//                            "agent links" and "other projects".
//   the key                  `timeline-key-item` `data-mark` link-start
//                            ("starts an agent"), link-report ("reports
//                            back"), link-message ("message").
//
// The records are tests/helpers/timeline-links-records.ts's.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  KEY,
  NOW,
  RELEASE,
  TIMELINE_PATH,
  all,
  choose,
  chosenKind,
  defaultQueue,
  keptStorage,
  laneLabel,
  mountTimeline,
  squash,
  switches,
  timelinePane,
  view,
  zoomButton,
  isDisabled,
  type QueueRow,
  type TimelineBoard,
} from "../helpers/timeline-tab-board";
import { MINUTE, ORCH_LANE, T, clockIn, defaultExtents } from "../helpers/timeline-tab-records";
import { press } from "../helpers/timeline-tab-marks";
import {
  GENESIS,
  MODELB,
  MODELB_KEY,
  P1,
  P1_KEY,
  PARTI,
  TRACK_ADDRESS,
  TRACK_DISPATCHER,
  linkMessage,
  linkRecords,
  linkScene,
  ownMetadata,
  partiesOf,
  type LinkMessageRec,
} from "../helpers/timeline-links-records";
import { FAR_QUEUE, R0, farExtents, farRecords } from "../helpers/timeline-far-release";
import { FSI, PDI, stripIsolates } from "../helpers/timeline-isolated-text";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

const SECOND = 1_000;
const LAYERS_KEY = "crucible.timeline.layers";
const p = partiesOf(KEY);
const lane = (address: string): string => `project:${address}`;

function board(messages: LinkMessageRec[] = linkScene(KEY)): TimelineBoard {
  return {
    records: linkRecords(KEY, messages),
    extents: defaultExtents(),
    queue: defaultQueue(),
    metadata: ownMetadata(),
    otherProjects: [MODELB_KEY, P1_KEY],
  };
}

/** The Timeline opened on CR-C, fitted, with what this browser kept. */
async function openCrC(b: TimelineBoard = board(), storage: Record<string, string> = {}): Promise<void> {
  await mountTimeline(b, TIMELINE_PATH, storage);
  await choose("cr", "CR-C");
  expect(chosenKind()).toBe("cr");
}

function links(): HTMLElement[] {
  return all("timeline-link", timelinePane());
}

interface Drawn {
  kind: string | null;
  among: string | null;
  from: string | null;
  to: string | null;
  at: number;
  count: number;
}

/** The arrows drawn, each by what it links and when, in order of time and then of their lanes. */
function drawn(filter: (d: Drawn) => boolean = () => true): Drawn[] {
  return links()
    .map((l) => ({
      kind: l.getAttribute("data-kind"),
      among: l.getAttribute("data-among"),
      from: l.getAttribute("data-from"),
      to: l.getAttribute("data-to"),
      at: Number(l.getAttribute("data-at")) - T,
      count: Number(l.getAttribute("data-count")),
    }))
    .filter(filter)
    .sort((a, b) => a.at - b.at || `${a.from}${a.to}`.localeCompare(`${b.from}${b.to}`));
}

const arrow = (kind: string, among: string, from: string, to: string, atMs: number, count = 1): Drawn => ({ kind, among, from, to, at: atMs, count });

function switchNamed(name: string): HTMLElement {
  const found = switches().filter((s) => s.getAttribute("data-switch") === name);
  expect(found, `the Timeline offers one "${name}" switch`).toHaveLength(1);
  return found[0]!;
}

async function setSwitchNamed(name: string, on: boolean): Promise<void> {
  const el = switchNamed(name);
  if ((el.getAttribute("aria-pressed") === "true") !== on) await actThenSettle(() => el.click());
  expect(switchNamed(name).getAttribute("aria-pressed"), `${name} is ${on ? "on" : "off"}`).toBe(String(on));
}

function lanesDrawn(): string[] {
  return all("timeline-lane", timelinePane()).map((l) => l.getAttribute("data-lane") ?? "");
}

function foldButton(): HTMLElement {
  const found = all("timeline-projects-fold", timelinePane());
  expect(found, "the other projects' lane has one fold").toHaveLength(1);
  return found[0]!;
}

async function unfold(): Promise<void> {
  if (foldButton().getAttribute("aria-expanded") !== "true") await actThenSettle(() => foldButton().click());
  expect(foldButton().getAttribute("aria-expanded")).toBe("true");
}

function projectName(laneId: string): HTMLElement {
  const found = all("timeline-project-name", laneLabel(laneId));
  expect(found, `${laneId}'s label names its project once`).toHaveLength(1);
  return found[0]!;
}

// ── the switches and the key ───────────────────────────────────────────────

describe("two more switches: agent links, off at first, and other projects, on at first", () => {
  test("after events, the Timeline offers agent links, off, and other projects, on", async () => {
    await openCrC();
    expect(switches().map((s) => [s.getAttribute("data-switch"), squash(s)])).toEqual([
      ["spend", "spend"],
      ["runs", "runs"],
      ["cycles", "cycles"],
      ["events", "events"],
      ["agent links", "agent links"],
      ["other projects", "other projects"],
    ]);
    expect(switchNamed("agent links").getAttribute("aria-pressed")).toBe("false");
    expect(switchNamed("other projects").getAttribute("aria-pressed")).toBe("true");
  });

  test("each is kept as the others are: a page loaded next finds agent links on and other projects off", async () => {
    await openCrC();
    await setSwitchNamed("agent links", true);
    await setSwitchNamed("other projects", false);
    const kept = keptStorage();
    await unmountUi();
    await openCrC(board(), kept);
    expect(switchNamed("agent links").getAttribute("aria-pressed")).toBe("true");
    expect(switchNamed("other projects").getAttribute("aria-pressed")).toBe("false");
  });

  test("an older kept choice that names neither reads as their defaults, and its own switches as it kept them", async () => {
    await openCrC(board(), { [LAYERS_KEY]: "spend:on,runs:off,cycles:on,events:on" });
    expect(switchNamed("runs").getAttribute("aria-pressed")).toBe("false");
    expect(switchNamed("events").getAttribute("aria-pressed")).toBe("true");
    expect(switchNamed("agent links").getAttribute("aria-pressed")).toBe("false");
    expect(switchNamed("other projects").getAttribute("aria-pressed")).toBe("true");
  });

  test("the key names the kinds of link on show by their line: a message at first, then a start and a report back once agent links are on", async () => {
    await openCrC();
    const linkKey = () =>
      all("timeline-key-item", timelinePane())
        .filter((k) => (k.getAttribute("data-mark") ?? "").startsWith("link-"))
        .map((k) => [k.getAttribute("data-mark"), squash(k)]);
    expect(linkKey()).toEqual([["link-message", "message"]]);
    await setSwitchNamed("agent links", true);
    expect(linkKey()).toEqual([
      ["link-start", "starts an agent"],
      ["link-report", "reports back"],
      ["link-message", "message"],
    ]);
    await setSwitchNamed("agent links", false);
    await setSwitchNamed("other projects", false);
    expect(linkKey(), "with neither, no link is on show and the key names none").toEqual([]);
  });
});

// ── the arrows ─────────────────────────────────────────────────────────────

describe("each start, report and message is an arrow of its kind between the right lanes, at its time, pointing at who received it", () => {
  test("at first, folded, the messages with other projects are arrows to and from their one lane, a message to two projects one joined arrow of two, and nothing between two other projects", async () => {
    await openCrC();
    expect(drawn()).toEqual([
      arrow("message", "projects", "projects", ORCH_LANE, 15 * MINUTE),
      arrow("message", "projects", ORCH_LANE, "projects", 25 * MINUTE, 2),
      arrow("message", "projects", "projects", ORCH_LANE, 30 * MINUTE),
      arrow("message", "projects", "projects", ORCH_LANE, 130 * MINUTE),
      arrow("message", "projects", ORCH_LANE, "projects", 140 * MINUTE),
    ]);
  });

  test("opened, each other project's messages are arrows on its own lane: one for each party at the other end, the copy marked so", async () => {
    await openCrC();
    await unfold();
    expect(drawn()).toEqual([
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 15 * MINUTE),
      arrow("message", "projects", ORCH_LANE, lane(GENESIS.address), 25 * MINUTE),
      arrow("message", "projects", ORCH_LANE, lane(MODELB.address), 25 * MINUTE),
      arrow("message", "projects", lane(MODELB.address), ORCH_LANE, 30 * MINUTE),
      arrow("message", "projects", lane(PARTI.address), ORCH_LANE, 130 * MINUTE),
      arrow("message", "projects", ORCH_LANE, lane(P1.address), 140 * MINUTE),
    ]);
    const copy = links().filter((l) => l.getAttribute("data-message") === "sandesh-store:3");
    expect(copy, "the message we only had in copy is one arrow").toHaveLength(1);
    expect(copy[0]!.getAttribute("data-cc")).toBe("true");
    expect(copy[0]!.getAttribute("aria-label") ?? "", "its card says so").toContain("copy");
    expect(links().filter((l) => l.getAttribute("data-message") === "sandesh-store:4"), "nothing between Genesis and Parti").toEqual([]);
  });

  test("with agent links on, each session that names its dispatcher is started by an arrow, and one that ended by itself reports back; an abandoned, a running and an undispatched session report nothing", async () => {
    await openCrC();
    await setSwitchNamed("agent links", true);
    expect(drawn((d) => d.among === "agents")).toEqual([
      arrow("start", "agents", ORCH_LANE, "role:RED", 10 * MINUTE),
      arrow("report", "agents", "role:RED", ORCH_LANE, 40 * MINUTE),
      arrow("start", "agents", ORCH_LANE, "role:GREEN", 45 * MINUTE),
      arrow("start", "agents", ORCH_LANE, "role:GREEN", 50 * MINUTE),
      arrow("message", "agents", `address:${TRACK_ADDRESS}`, ORCH_LANE, 60 * MINUTE),
      arrow("report", "agents", "role:GREEN", ORCH_LANE, 90 * MINUTE),
      arrow("start", "agents", `orchestrator:${TRACK_DISPATCHER}`, "role:VERIFY", 95 * MINUTE),
    ]);
    const sessionOf = (kind: string) =>
      links()
        .filter((l) => l.getAttribute("data-kind") === kind)
        .map((l) => l.getAttribute("data-link-session"))
        .sort();
    expect(sessionOf("start")).toEqual(["s-green-1", "s-green-2", "s-red", "s-verify"]);
    expect(sessionOf("report"), "the abandoned GREEN, the running VERIFY and the undispatched FIX report nothing").toEqual(["s-green-1", "s-red"]);
  });

  test("a dispatcher that reported no session of its own has its lane, its cost unknown; a track's address of this project a lane named by it, no link", async () => {
    await openCrC();
    await setSwitchNamed("agent links", true);
    expect(lanesDrawn()).toContain(`orchestrator:${TRACK_DISPATCHER}`);
    expect(squash(laneLabel(`orchestrator:${TRACK_DISPATCHER}`))).toContain("cost unknown");
    const track = laneLabel(`address:${TRACK_ADDRESS}`);
    expect(squash(track)).toContain(TRACK_ADDRESS);
    expect(track.querySelectorAll("a"), "a track's address is no link").toHaveLength(0);
  });

  test("agent links off draws no start, report or message between this project's own lanes; other projects off draws no lane or link of another project", async () => {
    await openCrC();
    await setSwitchNamed("agent links", true);
    await setSwitchNamed("other projects", false);
    expect(drawn((d) => d.among === "projects"), "other projects off").toEqual([]);
    expect(lanesDrawn().filter((l) => l === "projects" || l.startsWith("project:")), "no lane of another project").toEqual([]);
    expect(drawn((d) => d.among === "agents").length, "agent links stay").toBe(7);
    await setSwitchNamed("agent links", false);
    expect(drawn(), "neither switch on: no arrow").toEqual([]);
    expect(lanesDrawn(), "the dispatcher's lane stands for its links alone").not.toContain(`orchestrator:${TRACK_DISPATCHER}`);
  });
});

// ── the lanes of other projects ────────────────────────────────────────────

describe("messages with other projects show from the start, on lanes of their own", () => {
  test("more than two other projects fold into one lane at first, saying how many; its fold opens a lane for each in order of its first message, and folds them again", async () => {
    await openCrC();
    expect(lanesDrawn().filter((l) => l === "projects" || l.startsWith("project:"))).toEqual(["projects"]);
    expect(squash(laneLabel("projects"))).toContain("4 other projects");
    expect(foldButton().getAttribute("aria-expanded")).toBe("false");

    await actThenSettle(() => foldButton().click());
    expect(foldButton().getAttribute("aria-expanded")).toBe("true");
    expect(lanesDrawn().filter((l) => l === "projects" || l.startsWith("project:"))).toEqual([
      lane(GENESIS.address),
      lane(MODELB.address),
      lane(PARTI.address),
      lane(P1.address),
    ]);
    for (const party of [GENESIS, MODELB, PARTI, P1]) {
      const said = squash(laneLabel(lane(party.address)));
      expect(said, `${party.project}'s lane is named by its address`).toContain(party.address);
      expect(said).toContain("another project");
    }

    await actThenSettle(() => foldButton().click());
    expect(foldButton().getAttribute("aria-expanded")).toBe("false");
    expect(lanesDrawn().filter((l) => l === "projects" || l.startsWith("project:"))).toEqual(["projects"]);
  });

  test("Enter on the fold opens it as a click does, and this browser remembers it open", async () => {
    await openCrC();
    foldButton().focus();
    await press("Enter");
    expect(foldButton().getAttribute("aria-expanded")).toBe("true");
    const kept = keptStorage();
    await unmountUi();
    await openCrC(board(), kept);
    expect(foldButton().getAttribute("aria-expanded"), "opened again as it was left").toBe("true");
    expect(lanesDrawn().filter((l) => l.startsWith("project:"))).toHaveLength(4);
  });

  test("one or two other projects stand on a lane each, with no fold", async () => {
    const two = linkScene(KEY).filter((m) => m.id <= 3);
    await openCrC(board(two));
    expect(lanesDrawn().filter((l) => l === "projects" || l.startsWith("project:"))).toEqual([lane(GENESIS.address), lane(MODELB.address)]);
    expect(all("timeline-projects-fold", timelinePane())).toHaveLength(0);
  });

  test("the lanes of other projects stand under the orchestrators and above the roles", async () => {
    await openCrC();
    await unfold();
    const order = lanesDrawn();
    const projects = order.map((l, i) => (l.startsWith("project:") ? i : -1)).filter((i) => i >= 0);
    const orchestrators = order.map((l, i) => (l.startsWith("orchestrator:") ? i : -1)).filter((i) => i >= 0);
    const roles = order.map((l, i) => (l.startsWith("role:") ? i : -1)).filter((i) => i >= 0);
    expect(projects).toHaveLength(4);
    expect(Math.min(...projects), `lanes: ${order.join(", ")}`).toBeGreaterThan(Math.max(...orchestrators));
    expect(Math.max(...projects), `lanes: ${order.join(", ")}`).toBeLessThan(Math.min(...roles));
  });

  test("a project of this board is named by an underlined link to its Timeline, marked ↗, which says which project it opens", async () => {
    await openCrC();
    await unfold();
    for (const [party, key] of [
      [MODELB, MODELB_KEY],
      [P1, P1_KEY],
    ] as const) {
      const name = projectName(lane(party.address));
      expect(name.tagName, `${party.project}'s name is a link`).toBe("A");
      expect((name.getAttribute("href") ?? "").split("?")[0]).toBe(`/p/${key}/timeline`);
      expect(squash(name)).toContain("↗");
      expect(squash(name)).toContain(party.address);
      const told = `${name.getAttribute("title") ?? ""} ${name.getAttribute("aria-label") ?? ""}`;
      expect(told, "it says which project").toContain(party.project);
      expect(told.toLowerCase(), "and that it opens its Timeline").toContain("timeline");
    }
  });

  test("a project known only through Sandesh is no link, marked ⊘, and the mouse and the keyboard's focus say why", async () => {
    await openCrC();
    await unfold();
    for (const party of [GENESIS, PARTI]) {
      const label = laneLabel(lane(party.address));
      expect(label.querySelectorAll("a"), `${party.project} is no link`).toHaveLength(0);
      const name = projectName(lane(party.address));
      expect(squash(name)).toContain("⊘");
      expect(name.getAttribute("tabindex"), "the keyboard reaches it").toBe("0");
      for (const said of [name.getAttribute("title") ?? "", name.getAttribute("aria-label") ?? ""]) {
        expect(said).toContain(party.project);
        expect(said).toContain("known only through Sandesh: no project on this board has this address");
      }
    }
  });

  test("which lanes of other projects stand goes by the scope fitted: zoomed in where none writes, all four still stand", async () => {
    await openCrC();
    await unfold();
    for (let i = 0; i < 40 && !isDisabled(zoomButton("in")); i++) await actThenSettle(() => zoomButton("in").click());
    const v = view();
    expect(v.until - v.since, "zoomed in as far as it goes").toBeLessThanOrEqual(5 * MINUTE);
    expect(drawn((d) => d.among === "projects"), "no message of another project in view").toEqual([]);
    expect(lanesDrawn().filter((l) => l.startsWith("project:"))).toEqual([
      lane(GENESIS.address),
      lane(MODELB.address),
      lane(PARTI.address),
      lane(P1.address),
    ]);
  });
});

// ── the release's level ────────────────────────────────────────────────────

/** The far release, CR-R's sessions started by the orchestrator, and messages with two other projects in CR-R's hours. */
function farBoard(): TimelineBoard {
  const records = farRecords();
  for (const s of records.sessions) if (s.cr === "CR-R") s.dispatchedBy = "orch-1";
  records.messages = [
    { ...linkMessage(901, 0, p.genesis(), [p.us("to")], "far: Genesis asks"), at: R0 + 30 * MINUTE },
    { ...linkMessage(902, 0, p.us(), [p.modelB("to")], "far: to ModelB"), at: R0 + 90 * MINUTE },
  ] as unknown as typeof records.messages;
  const queue: QueueRow[] = FAR_QUEUE.map(([cr, wave], i) => ({
    cr,
    title: `the ${cr} work`,
    wave,
    dependsOn: [],
    status: "COMPLETED",
    seq: 10 * (i + 1),
    release: RELEASE,
    points: 3,
  }));
  return { records, extents: farExtents(), queue, metadata: ownMetadata(), otherProjects: [MODELB_KEY] };
}

describe("the release's level shows no link of any kind", () => {
  test("seen whole, neither switch is offered and no link or lane of another project is drawn; back at a CR, both come back as they were set", async () => {
    await mountTimeline(farBoard(), TIMELINE_PATH);
    await choose("cr", "CR-R");
    await setSwitchNamed("agent links", true);
    expect(drawn((d) => d.among === "projects").length, "at CR-R, its two messages are arrows").toBe(2);
    expect(drawn((d) => d.kind === "start").length, "and its sessions' starts").toBeGreaterThan(0);

    await choose("release", RELEASE);
    expect(switches().map((s) => s.getAttribute("data-switch")), "far out, neither is offered").toEqual(["spend", "runs", "cycles", "events"]);
    expect(links(), "no link of any kind").toEqual([]);
    expect(lanesDrawn().filter((l) => l === "projects" || l.startsWith("project:")), "nor a lane of another project").toEqual([]);

    await choose("cr", "CR-R");
    expect(switchNamed("agent links").getAttribute("aria-pressed"), "agent links as it was set").toBe("true");
    expect(switchNamed("other projects").getAttribute("aria-pressed")).toBe("true");
    expect(drawn((d) => d.among === "projects").length).toBe(2);
    expect(lanesDrawn()).toContain(lane(GENESIS.address));
  });
});

// ── joined arrows ──────────────────────────────────────────────────────────

/**
 * Two other projects: Genesis writes three times within 80 seconds at 15m,
 * and twice in the same second at 100m; ModelB writes twelve times, ten
 * seconds apart, from 150m. CR-C fitted, 14 px stand for about two and a
 * half minutes.
 */
function burstScene(): LinkMessageRec[] {
  const genesis = [0, 40, 80].map((s, i) => linkMessage(100 + i, 15 * MINUTE + s * SECOND, p.genesis(), [p.us("to")], `genesis ${i + 1}`));
  const same = [0, 0].map((_, i) => linkMessage(110 + i, 100 * MINUTE, p.genesis(), [p.us("to")], `same second ${i + 1}`));
  const burst = Array.from({ length: 12 }, (_, i) =>
    linkMessage(200 + i, 150 * MINUTE + i * 10 * SECOND, p.modelB(), [p.us("to")], `burst #${String(i + 1).padStart(2, "0")}`),
  );
  return [...genesis, ...same, ...burst];
}

function linkAt(from: string, atMs: number): HTMLElement {
  const found = links().filter((l) => l.getAttribute("data-from") === from && Number(l.getAttribute("data-at")) === T + atMs);
  expect(found, `one arrow from ${from} at T+${atMs / MINUTE}m`).toHaveLength(1);
  return found[0]!;
}

describe("arrows too close to tell apart are one arrow with their number on it", () => {
  test("three of Genesis's within 80 seconds are one arrow saying 3, its title giving the number, the first's and the last's time and their subjects", async () => {
    await openCrC(board(burstScene()));
    const group = linkAt(lane(GENESIS.address), 15 * MINUTE);
    expect(group.getAttribute("data-count")).toBe("3");
    expect(all("timeline-link-count", group).map((c) => squash(c))).toEqual(["3"]);
    const title = group.getAttribute("aria-label") ?? "";
    expect(title).toContain("3");
    expect(title).toContain(clockIn(T + 15 * MINUTE));
    expect(title).toContain(clockIn(T + 15 * MINUTE + 80 * SECOND));
    for (const subject of ["genesis 1", "genesis 2", "genesis 3"]) expect(title).toContain(subject);
    expect(drawn((d) => d.from === lane(GENESIS.address) && d.at < 20 * MINUTE), "drawn once, at the first's place").toEqual([
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 15 * MINUTE, 3),
    ]);
  });

  test("a group of twelve names ten subjects, then how many more", async () => {
    await openCrC(board(burstScene()));
    const group = linkAt(lane(MODELB.address), 150 * MINUTE);
    expect(group.getAttribute("data-count")).toBe("12");
    const title = group.getAttribute("aria-label") ?? "";
    for (let i = 1; i <= 10; i++) expect(title).toContain(`burst #${String(i).padStart(2, "0")}`);
    expect(title).not.toContain("burst #11");
    expect(title).not.toContain("burst #12");
    expect(title).toContain("and 2 more");
  });

  test("a click on a joined arrow fits the view to its own span with room at both sides, never under five minutes, and its arrows part", async () => {
    await openCrC(board(burstScene()));
    const before = view();
    await actThenSettle(() => linkAt(lane(GENESIS.address), 15 * MINUTE).click());
    const v = view();
    expect(v.since, "room before the first").toBeLessThan(T + 15 * MINUTE);
    expect(v.until, "room after the last").toBeGreaterThan(T + 15 * MINUTE + 80 * SECOND);
    expect(v.until - v.since, "never under five minutes").toBeGreaterThanOrEqual(5 * MINUTE);
    expect(v.until - v.since, "closer than before").toBeLessThan(before.until - before.since);
    expect(drawn((d) => d.from === lane(GENESIS.address) && d.at < 20 * MINUTE)).toEqual([
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 15 * MINUTE),
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 15 * MINUTE + 40 * SECOND),
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 15 * MINUTE + 80 * SECOND),
    ]);
  });

  test("Enter on a joined arrow does what a click does", async () => {
    await openCrC(board(burstScene()));
    linkAt(lane(MODELB.address), 150 * MINUTE).focus();
    await press("Enter");
    const v = view();
    expect(v.since).toBeLessThan(T + 150 * MINUTE);
    expect(v.until).toBeGreaterThan(T + 150 * MINUTE + 110 * SECOND);
    expect(v.until - v.since).toBeGreaterThanOrEqual(5 * MINUTE);
    expect(drawn((d) => d.from === lane(MODELB.address)).map((d) => d.count), "the twelve part").toEqual(Array(12).fill(1));
  });

  test("a group of the same second stays joined, and a click on it changes nothing", async () => {
    await openCrC(board(burstScene()));
    const group = linkAt(lane(GENESIS.address), 100 * MINUTE);
    expect(group.getAttribute("data-count")).toBe("2");
    const before = view();
    await actThenSettle(() => group.click());
    expect(view()).toEqual(before);
    expect(linkAt(lane(GENESIS.address), 100 * MINUTE).getAttribute("data-count")).toBe("2");
  });
});

// ── text from outside, and the keyboard ────────────────────────────────────

// ── arrows both ways ────────────────────────────────────────────────────────

const WAYS_ASK_A = "genesis asks alpha";
const WAYS_ANSWER_B = "we answer bravo";
const WAYS_ASK_C = "genesis asks charlie";
const chat = (i: number): string => `chat item ${String(i).padStart(2, "0")}`;

/**
 * Two other projects, so a lane each and no fold. CR-C fitted, 14 px stand
 * for about two and a half minutes.
 *   20m         ModelB → us, alone: one way, one head, a foot, no number
 *   40m         Genesis → us, us → Genesis at +20 s, Genesis → us at +40 s:
 *               one arrow both ways, 2 arriving at ours, 1 at Genesis's
 *   100m        us → ModelB, ModelB → us at +30 s: one each way
 *   120m        us → ModelB, alone, the next mark on ModelB's lane
 *   130m        twelve with Genesis, 5 s apart, Genesis's first, then ours,
 *               turn about: 6 arriving at each end
 *   150m        ModelB → us three times within 40 s: joined, all one way
 */
function bothWaysScene(): LinkMessageRec[] {
  const at = (m: number, s = 0) => m * MINUTE + s * SECOND;
  const chatting = Array.from({ length: 12 }, (_, i) =>
    i % 2 === 0
      ? linkMessage(430 + i, at(130, 5 * i), p.genesis(), [p.us("to")], chat(i + 1))
      : linkMessage(430 + i, at(130, 5 * i), p.us(), [p.genesis("to")], chat(i + 1)),
  );
  return [
    linkMessage(401, at(20), p.modelB(), [p.us("to")], "ModelB writes alone"),
    linkMessage(410, at(40), p.genesis(), [p.us("to")], WAYS_ASK_A),
    linkMessage(411, at(40, 20), p.us(), [p.genesis("to")], WAYS_ANSWER_B),
    linkMessage(412, at(40, 40), p.genesis(), [p.us("to")], WAYS_ASK_C),
    linkMessage(420, at(100), p.us(), [p.modelB("to")], "we ask ModelB"),
    linkMessage(421, at(100, 30), p.modelB(), [p.us("to")], "ModelB answers"),
    linkMessage(425, at(120), p.us(), [p.modelB("to")], "we write ModelB again"),
    ...chatting,
    ...[0, 20, 40].map((s, i) => linkMessage(460 + i, at(150, s), p.modelB(), [p.us("to")], `ModelB thrice ${i + 1}`)),
  ];
}

const between = (a: string, b: string) => (d: Drawn) => [d.from, d.to].sort().join("|") === [a, b].sort().join("|");
const byLane = (a: string[], b: string[]): number => a[0]!.localeCompare(b[0]!);

/** The heads' lanes, sorted; the feet; and beside which lane each number stands and what it says, by lane. */
function endsOf(link: HTMLElement): { heads: string[]; feet: number; counts: string[][] } {
  return {
    heads: all("timeline-link-head", link)
      .map((h) => h.getAttribute("data-lane") ?? "none")
      .sort(),
    feet: all("timeline-link-foot", link).length,
    counts: all("timeline-link-count", link)
      .map((c) => [c.getAttribute("data-lane") ?? "none", squash(c)])
      .sort(byLane),
  };
}

/**
 * Whether the title says each subject with its own direction, in whatever
 * words: the words that stand between one subject and the next go with one
 * of the two, so those words are the same for two subjects exactly when they
 * went the same way, read either before each subject or after it.
 */
function saysEachDirection(title: string, subjects: readonly string[], ways: readonly string[]): boolean {
  const starts = subjects.map((s) => title.indexOf(s));
  if (starts.some((s) => s < 0)) return false;
  const ends = starts.map((s, i) => s + subjects[i]!.length);
  const before = starts.map((s, i) => (i === 0 ? null : title.slice(ends[i - 1], s)));
  const after = ends.map((e, i) => (i === subjects.length - 1 ? null : title.slice(e, starts[i + 1])));
  const agree = (words: Array<string | null>): boolean => {
    const at = words.flatMap((w, i) => (w === null ? [] : [i]));
    return at.every((i) => at.every((j) => (ways[i] === ways[j]) === (words[i] === words[j])));
  };
  return agree(before) || agree(after);
}

describe("arrows both ways between the same two lanes are one arrow with a head at each end and a number beside each", () => {
  test("an exchange with Genesis within 14 px is one arrow at the first's place: a head at each lane, no foot, beside each head the number that arrive there", async () => {
    await openCrC(board(bothWaysScene()));
    expect(drawn((d) => between(lane(GENESIS.address), ORCH_LANE)(d) && d.at < 60 * MINUTE)).toEqual([
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 40 * MINUTE, 3),
    ]);
    expect(endsOf(linkAt(lane(GENESIS.address), 40 * MINUTE))).toEqual({
      heads: [lane(GENESIS.address), ORCH_LANE].sort(),
      feet: 0,
      counts: [
        [lane(GENESIS.address), "1"],
        [ORCH_LANE, "2"],
      ].sort(byLane),
    });
  });

  test("one each way is one arrow of two, keyed by its first, with 1 beside each head", async () => {
    await openCrC(board(bothWaysScene()));
    expect(drawn((d) => between(lane(MODELB.address), ORCH_LANE)(d) && d.at >= 90 * MINUTE && d.at < 110 * MINUTE)).toEqual([
      arrow("message", "projects", ORCH_LANE, lane(MODELB.address), 100 * MINUTE, 2),
    ]);
    expect(endsOf(linkAt(ORCH_LANE, 100 * MINUTE))).toEqual({
      heads: [lane(MODELB.address), ORCH_LANE].sort(),
      feet: 0,
      counts: [
        [lane(MODELB.address), "1"],
        [ORCH_LANE, "1"],
      ].sort(byLane),
    });
  });

  test("all one way, as built: one head at its receiver and a foot, a number of 3 beside the head when joined, none alone", async () => {
    await openCrC(board(bothWaysScene()));
    expect(endsOf(linkAt(lane(MODELB.address), 150 * MINUTE))).toEqual({ heads: [ORCH_LANE], feet: 1, counts: [[ORCH_LANE, "3"]] });
    expect(endsOf(linkAt(lane(MODELB.address), 20 * MINUTE))).toEqual({ heads: [ORCH_LANE], feet: 1, counts: [] });
  });

  test("its title says both numbers and names the lanes, then the first's time to the last's, then the subjects in time order, each with its direction", async () => {
    await openCrC(board(bothWaysScene()));
    const said = linkAt(lane(GENESIS.address), 40 * MINUTE).getAttribute("aria-label") ?? "";
    expect(said, "the address stands inside an isolate").toContain(`${FSI}${GENESIS.address}${PDI}`);
    const title = stripIsolates(said);
    const first = title.indexOf(WAYS_ASK_A);
    expect(first, `the first subject is said: "${title}"`).toBeGreaterThan(0);
    const head = title.slice(0, first);
    expect(head, "2 arrive at our orchestrator's lane").toContain("2 to orch-1");
    expect(head, "1 at Genesis's").toContain(`1 to ${GENESIS.address}`);
    const from = head.indexOf(clockIn(T + 40 * MINUTE));
    expect(from, "the first's time").toBeGreaterThanOrEqual(0);
    expect(head.lastIndexOf(clockIn(T + 40 * MINUTE + 40 * SECOND)), "to the last's").toBeGreaterThan(head.indexOf(" to ", from));
    const subjects = [WAYS_ASK_A, WAYS_ANSWER_B, WAYS_ASK_C];
    const at = subjects.map((s) => title.indexOf(s));
    expect(at, "the subjects in time order").toEqual([...at].sort((a, b) => a - b));
    expect(saysEachDirection(title, subjects, ["in", "out", "in"]), `each subject says its own direction: "${title}"`).toBe(true);
  });

  test("a long exchange of twelve both ways says 6 and 6, then names ten subjects in time order, each with its direction, then how many more", async () => {
    await openCrC(board(bothWaysScene()));
    const group = linkAt(lane(GENESIS.address), 130 * MINUTE);
    expect(group.getAttribute("data-count")).toBe("12");
    expect(endsOf(group).counts).toEqual(
      [
        [lane(GENESIS.address), "6"],
        [ORCH_LANE, "6"],
      ].sort(byLane),
    );
    const said = group.getAttribute("aria-label") ?? "";
    expect(said, "the address stands inside an isolate").toContain(`${FSI}${GENESIS.address}${PDI}`);
    const title = stripIsolates(said);
    expect(title).toContain("6 to orch-1");
    expect(title).toContain(`6 to ${GENESIS.address}`);
    const named = Array.from({ length: 10 }, (_, i) => chat(i + 1));
    const at = named.map((s) => title.indexOf(s));
    expect(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1]!)), `ten subjects, in time order: "${title}"`).toBe(true);
    expect(title).not.toContain(chat(11));
    expect(title).not.toContain(chat(12));
    expect(title).toContain("and 2 more");
    const ways = named.map((_, i) => (i % 2 === 0 ? "in" : "out"));
    expect(saysEachDirection(title, named, ways), `each subject says its own direction: "${title}"`).toBe(true);
  });

  test("a click on it zooms until its arrows part, each one way with its own single head", async () => {
    await openCrC(board(bothWaysScene()));
    await actThenSettle(() => linkAt(lane(GENESIS.address), 40 * MINUTE).click());
    const v = view();
    expect(v.since).toBeLessThan(T + 40 * MINUTE);
    expect(v.until).toBeGreaterThan(T + 40 * MINUTE + 40 * SECOND);
    expect(drawn(between(lane(GENESIS.address), ORCH_LANE))).toEqual([
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 40 * MINUTE),
      arrow("message", "projects", ORCH_LANE, lane(GENESIS.address), 40 * MINUTE + 20 * SECOND),
      arrow("message", "projects", lane(GENESIS.address), ORCH_LANE, 40 * MINUTE + 40 * SECOND),
    ]);
    expect(endsOf(linkAt(ORCH_LANE, 40 * MINUTE + 20 * SECOND))).toEqual({ heads: [lane(GENESIS.address)], feet: 1, counts: [] });
  });

  test("it is one stop of the keyboard, on its first's receiver's lane: the walk goes on along that lane and back to it, and Enter zooms as a click does", async () => {
    await openCrC(board(bothWaysScene()));
    const group = linkAt(ORCH_LANE, 100 * MINUTE);
    expect(group.getAttribute("data-count"), "one arrow for the exchange with ModelB").toBe("2");
    group.focus();
    await press("ArrowRight");
    const next = document.activeElement as HTMLElement | null;
    expect(next?.getAttribute("data-testid"), "the next mark of ModelB's lane").toBe("timeline-link");
    expect([next?.getAttribute("data-to"), Number(next?.getAttribute("data-at")) - T]).toEqual([lane(MODELB.address), 120 * MINUTE]);
    await press("ArrowLeft");
    expect(Number(document.activeElement?.getAttribute("data-at")) - T, "back to the exchange, one stop").toBe(100 * MINUTE);
    expect(document.activeElement?.getAttribute("data-count")).toBe("2");
    await press("Enter");
    const v = view();
    expect(v.since).toBeLessThan(T + 100 * MINUTE);
    expect(v.until).toBeGreaterThan(T + 100 * MINUTE + 30 * SECOND);
    expect(drawn(between(lane(MODELB.address), ORCH_LANE)).filter((d) => d.at >= 100 * MINUTE && d.at <= 100 * MINUTE + 30 * SECOND)).toEqual([
      arrow("message", "projects", ORCH_LANE, lane(MODELB.address), 100 * MINUTE),
      arrow("message", "projects", lane(MODELB.address), ORCH_LANE, 100 * MINUTE + 30 * SECOND),
    ]);
  });
});

// ── text from outside ───────────────────────────────────────────────────────

const ODD = `<img src=x onerror="globalThis.__timelinePwned=1"> & "quoted" <b>bold</b>`;
const RTL = "\u202Egnp.exe\u202C the right-to-left mark";
const LONG_SUBJECT = Array.from({ length: 100 }, (_, i) => `word${String(i).padStart(4, "0")}`)
  .join(" ")
  .slice(0, 1_000);
const LONG_ADDRESS = `Mainline - ${"Quite Long Project Name ".repeat(12).trim()}`;

function oddScene(): LinkMessageRec[] {
  const far = { address: LONG_ADDRESS, project: "Longname", external: true };
  return [
    linkMessage(301, 20 * MINUTE, p.genesis(), [p.us("to")], ODD),
    linkMessage(302, 50 * MINUTE, p.genesis(), [p.us("to")], RTL),
    linkMessage(303, 80 * MINUTE, p.genesis(), [p.us("to")], LONG_SUBJECT),
    linkMessage(304, 110 * MINUTE, p.genesis(), [p.us("to")], ""),
    linkMessage(305, 140 * MINUTE, far, [p.us("to")], "from a long address"),
  ];
}

describe("text from outside is drawn as text, however odd or long", () => {
  test("a subject of markup, of right-to-left marks or of 1,000 characters is said whole in its arrow's words, and no markup of it is made", async () => {
    (globalThis as Record<string, unknown>).__timelinePwned = undefined;
    await openCrC(board(oddScene()));
    expect(timelinePane().querySelectorAll("img, [onerror]"), "no element is made of a subject").toHaveLength(0);
    expect((globalThis as Record<string, unknown>).__timelinePwned).toBeUndefined();
    for (const [id, subject] of [
      [301, ODD],
      [302, RTL],
      [303, LONG_SUBJECT],
    ] as const) {
      const found = links().filter((l) => l.getAttribute("data-message") === `sandesh-store:${id}`);
      expect(found, `message ${id} is one arrow`).toHaveLength(1);
      expect(found[0]!.getAttribute("aria-label") ?? "", `message ${id}'s card`).toContain(subject);
      expect(found[0]!.getAttribute("aria-label") ?? "", `message ${id}'s words`).toContain(subject);
    }
  });

  test("a message with an empty subject is still an arrow", async () => {
    await openCrC(board(oddScene()));
    expect(links().filter((l) => l.getAttribute("data-message") === "sandesh-store:304")).toHaveLength(1);
  });

  test("an address too long for its label is whole in its title", async () => {
    await openCrC(board(oddScene()));
    const label = laneLabel(lane(LONG_ADDRESS));
    expect(projectName(lane(LONG_ADDRESS)).getAttribute("title") ?? "").toContain(LONG_ADDRESS);
    expect(label.querySelectorAll("img, [onerror]")).toHaveLength(0);
  });
});

describe("by keyboard, each arrow is a mark in the walk of marks, named in words", () => {
  test("a message's arrow says what it is, from whom, to whom, when, and its subject", async () => {
    await openCrC();
    await unfold();
    const asked = links().filter((l) => l.getAttribute("data-message") === "sandesh-store:1");
    expect(asked).toHaveLength(1);
    const said = asked[0]!.getAttribute("aria-label") ?? "";
    expect(said, "the address stands inside an isolate").toContain(`${FSI}${GENESIS.address}${PDI}`);
    const words = stripIsolates(said);
    expect(words.startsWith(`message from ${GENESIS.address} to `), words).toBe(true);
    expect(words).toContain("orch-1");
    expect(words.endsWith(` at ${clockIn(T + 15 * MINUTE)}: Is the board quick?`), words).toBe(true);
  });

  test("every arrow, joined or not, can take the keyboard's focus, and the arrow keys walk on from it and back to it", async () => {
    await openCrC(board(burstScene()));
    const drawnLinks = links();
    expect(drawnLinks.length).toBeGreaterThan(0);
    for (const l of drawnLinks) expect(l.hasAttribute("tabindex"), `${l.getAttribute("aria-label")} is in the walk`).toBe(true);
    const group = linkAt(lane(GENESIS.address), 15 * MINUTE);
    group.focus();
    await press("ArrowRight");
    const next = document.activeElement as HTMLElement | null;
    expect(next, "the walk moves on").not.toBe(group);
    expect(next?.closest('[data-testid="timeline-view"]'), "to a mark of the view").not.toBeNull();
    await press("ArrowLeft");
    expect(document.activeElement?.getAttribute("data-testid")).toBe("timeline-link");
    expect(Number(document.activeElement?.getAttribute("data-at"))).toBe(T + 15 * MINUTE);
  });
});
