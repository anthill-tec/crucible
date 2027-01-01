// Every address, project name and subject from outside is isolated where it
// stands beside the page's own words: in the lanes of other projects, the
// folded lane's list, the cards, and every `aria-label` and `title` alike, so
// a right-to-left mark in it turns nothing of the page's own words around.
// The words themselves are whole and unchanged.
//
// What "isolated" takes is tests/helpers/timeline-isolated-text.ts's: an
// isolate around the words in the text (LRI, RLI or FSI … PDI), or an element
// of the words alone that isolates (`<bdi>`, a `dir`, `unicode-bidi: isolate`
// by its style or the page's stylesheet); in an attribute, the isolate
// characters. The page is the real one under happy-dom, its records the
// fixture's (tests/helpers/timeline-links-records.ts).
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { actThenSettle, unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import { KEY, NOW, TIMELINE_PATH, all, choose, defaultQueue, laneLabel, mountTimeline, timelinePane, type TimelineBoard } from "../helpers/timeline-tab-board";
import { MINUTE, defaultExtents } from "../helpers/timeline-tab-records";
import { MODELB_KEY, P1_KEY, linkMessage, linkRecords, ownMetadata, partiesOf, type LinkMessageRec, type PartyRec } from "../helpers/timeline-links-records";
import { card, focusOn } from "../helpers/timeline-card";
import { loadPageStyles, placesInAttribute, placesInText, stripIsolates } from "../helpers/timeline-isolated-text";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** An address known only through Sandesh, of markup and a right-to-left override, and its project's name, led by one. */
const FAR_ADDRESS = "Mainline - <i>Eps</i>\u202E";
const FAR_PROJECT = "\u202EEpsilon";
/** A project of this board whose address and name carry right-to-left marks of their own. */
const BOARD_ADDRESS = "Mainline - \u202EZ-board";
const BOARD_PROJECT = "\u202BZeta";
/** A subject that ends in a right-to-left override. */
const SUBJECT = "done \u202Efor now";

const p = partiesOf(KEY);
const far = (role?: "to" | "cc"): PartyRec => ({ address: FAR_ADDRESS, project: FAR_PROJECT, ...(role !== undefined ? { role } : {}), external: true });
const onBoard = (role?: "to" | "cc"): PartyRec => ({
  address: BOARD_ADDRESS,
  project: BOARD_PROJECT,
  ...(role !== undefined ? { role } : {}),
  external: false,
  projectKey: MODELB_KEY,
  orchestrator: "orch-modelb",
});

/** Four other projects, so they fold: the far one writes in, we write to this board's one with Genesis in copy, Parti writes in, and we answer the far one. */
function scene(): LinkMessageRec[] {
  return [
    linkMessage(401, 15 * MINUTE, far(), [p.us("to")], SUBJECT),
    linkMessage(402, 45 * MINUTE, p.us(), [onBoard("to"), p.genesis("cc")], "plain words"),
    linkMessage(403, 75 * MINUTE, p.parti(), [p.us("to")], "Parti writes in"),
    { ...linkMessage(404, 105 * MINUTE, p.us(), [far("to")], "an answer"), inReplyTo: 401 },
  ];
}

function board(): TimelineBoard {
  return { records: linkRecords(KEY, scene()), extents: defaultExtents(), queue: defaultQueue(), metadata: ownMetadata(), otherProjects: [MODELB_KEY, P1_KEY] };
}

async function openCrC(): Promise<void> {
  await mountTimeline(board(), TIMELINE_PATH);
  loadPageStyles();
  await choose("cr", "CR-C");
}

/** Every place `words` stands in `root`'s text is isolated, and it stands there at least once. */
function expectIsolatedInText(root: Element, words: string, where: string): void {
  const places = placesInText(root, words);
  expect(places.length, `${where}: ${JSON.stringify(words)} is written`).toBeGreaterThanOrEqual(1);
  expect(places.filter((x) => !x.isolated).map((x) => x.context), `${where}: ${JSON.stringify(words)} isolated wherever it stands`).toEqual([]);
}

/** Wherever `words` stands in an `aria-label` or `title` of `root` or within it, it is isolated; answers how many places it stood. */
function isolatedInAttributes(root: Element, words: string, where: string): number {
  let count = 0;
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const name of ["aria-label", "title"]) {
      const value = el.getAttribute(name);
      if (value === null) continue;
      const places = placesInAttribute(value, words);
      count += places.length;
      expect(places.filter((x) => !x.isolated).map((x) => x.context), `${where}, ${name}: ${JSON.stringify(words)} isolated`).toEqual([]);
    }
  }
  return count;
}

function foldedLabel(): HTMLElement {
  const folds = all("timeline-projects-fold", timelinePane());
  expect(folds, "the other projects fold into one lane").toHaveLength(1);
  const label = folds[0]!.closest<HTMLElement>('[data-testid="timeline-lane-label"]');
  expect(label, "the fold stands in a lane's label").not.toBeNull();
  return label!;
}

/** A message's arrows: one for each lane it reaches, the one in copy apart; folded, one joined arrow. */
function messageLinks(id: number): HTMLElement[] {
  return all("timeline-link", timelinePane()).filter((l) => l.getAttribute("data-message") === `sandesh-store:${id}`);
}

/** A message's arrow to whom it is sent: its only one, or of two the one not in copy. */
function messageLink(id: number): HTMLElement {
  const found = messageLinks(id);
  const sent = found.length === 2 ? found.filter((l) => l.getAttribute("data-cc") === "false") : found;
  expect(sent, `message ${id} is one arrow to whom it is sent`).toHaveLength(1);
  return sent[0]!;
}

describe("text from outside stands isolated beside the page's own words", () => {
  test("folded, the lane's list of other projects isolates each address in its text and its title", async () => {
    await openCrC();
    const label = foldedLabel();
    for (const address of [FAR_ADDRESS, BOARD_ADDRESS]) {
      expectIsolatedInText(label, address, "the folded lane's list");
      expect(isolatedInAttributes(label, address, "the folded lane's list"), `its title names ${JSON.stringify(address)}`).toBeGreaterThanOrEqual(1);
    }
  });

  test("opened, each other project's lane isolates its address in its name, and its address and project in its title and aria-label", async () => {
    await openCrC();
    const fold = all("timeline-projects-fold", timelinePane())[0]!;
    await actThenSettle(() => fold.click());
    for (const [address, project] of [
      [FAR_ADDRESS, FAR_PROJECT],
      [BOARD_ADDRESS, BOARD_PROJECT],
    ] as const) {
      const label = laneLabel(`project:${address}`);
      expectIsolatedInText(label, address, `${JSON.stringify(address)}'s lane`);
      expect(isolatedInAttributes(label, address, `${JSON.stringify(address)}'s lane`), "its title and aria-label name the address").toBeGreaterThanOrEqual(2);
      expect(isolatedInAttributes(label, project, `${JSON.stringify(address)}'s lane`), "its title and aria-label name the project").toBeGreaterThanOrEqual(2);
    }
  });

  test("each message's arrow isolates every address and subject in its aria-label", async () => {
    await openCrC();
    // Folded, the arrows name the other projects' lanes; opened, each its own.
    const fold = all("timeline-projects-fold", timelinePane())[0]!;
    await actThenSettle(() => fold.click());
    const cases: Array<[number, string[]]> = [
      [401, [FAR_ADDRESS, SUBJECT]],
      [402, [BOARD_ADDRESS]],
      [404, [FAR_ADDRESS]],
    ];
    for (const [id, outside] of cases) {
      const link = messageLink(id);
      for (const words of outside) {
        expect(isolatedInAttributes(link, words, `message ${id}'s arrow`), `message ${id}'s aria-label names ${JSON.stringify(words)}`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  test("each message's card isolates every address and project beside its words, and the subject it answers", async () => {
    await openCrC();
    await focusOn(messageLink(401));
    expectIsolatedInText(card(), FAR_ADDRESS, "message 401's card, from");
    expectIsolatedInText(card(), FAR_PROJECT, "message 401's card, from");

    // Folded, message 402's arrow to this board's project and its copy to
    // Genesis join into one arrow to the other projects' lane: its card lists
    // the subjects, each isolated.
    const joined = messageLinks(402);
    expect(joined, "folded, message 402 is one joined arrow").toHaveLength(1);
    await focusOn(joined[0]!);
    expectIsolatedInText(card(), "plain words", "the joined arrows' card, its list of subjects");

    // Opened, each of its two arrows is a message's own, its card naming
    // every address and project.
    const fold = all("timeline-projects-fold", timelinePane())[0]!;
    await actThenSettle(() => fold.click());
    const both = messageLinks(402);
    expect(both.map((l) => l.getAttribute("data-cc")).sort(), "opened, message 402 is two arrows, one in copy").toEqual(["false", "true"]);
    for (const link of both) {
      const which = link.getAttribute("data-cc") === "true" ? "in copy" : "to";
      await focusOn(link);
      expectIsolatedInText(card(), BOARD_ADDRESS, `message 402's card, its arrow ${which}`);
      expectIsolatedInText(card(), BOARD_PROJECT, `message 402's card, its arrow ${which}`);
    }

    await focusOn(messageLink(404));
    expectIsolatedInText(card(), FAR_ADDRESS, "message 404's card, to");
    const line = Array.from(card().querySelectorAll("*")).find((el) => stripIsolates(el.textContent ?? "").startsWith("answers "));
    expect(line, "message 404's card says what it answers").toBeDefined();
    expectIsolatedInText(line!, SUBJECT, "message 404's card, the subject it answers");
  });

  test("with the isolates taken out, the words are whole and unchanged, the page's own words around them", async () => {
    await openCrC();
    await focusOn(messageLink(401));
    const first = stripIsolates(card().textContent ?? "");
    expect(first, "the subject, whole").toContain(SUBJECT);
    expect(first, "from the far project, its address and name whole").toContain(`from ${FAR_ADDRESS} (${FAR_PROJECT})`);
    await focusOn(messageLink(404));
    expect(stripIsolates(card().textContent ?? ""), "the subject it answers, whole, in its quotes").toContain(`answers "${SUBJECT}"`);
    const words = stripIsolates(messageLink(401).getAttribute("aria-label") ?? "");
    for (const w of [FAR_ADDRESS, SUBJECT]) expect(words, `the arrow's words hold ${JSON.stringify(w)} whole`).toContain(w);
  });
});
