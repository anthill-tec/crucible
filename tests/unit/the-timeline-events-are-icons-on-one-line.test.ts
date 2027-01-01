// Events are icons on one line: each kind has its own icon, and icons too
// close to tell apart are one, with their number, the icon shown the most
// pressing among them. Pure functions of public/app-logic.mjs (the contract
// this suite sets):
//
//   timelineFlagIcon(flag)
//     an orchestrator's event {kind: "event", type} or a gate {kind: "gate",
//     outcome: "passed" | "failed"} → its icon, one of, in order of rank:
//       "gate-failed", "question", "ruling", "decision", "gate-passed",
//       "note", "other".
//     By the event's type, whatever its case: `ruling` a ruling;
//     `ruling-asked`, any type ending in `-asked`, and `question` a question
//     asked; `decision` and `gate-decision` a decision; `note` a note; every
//     other word "other". A gate by its outcome.
//   timelineJoinFlags(flags, view, widthPx)
//     one lane's flags (each {kind, at, …}), over `view` on a chart `widthPx`
//     wide → groups in time order, each {at, last, icon, flags}. Events join
//     by what they draw: taken in time order, in one walk, a flag joins the
//     group before it when its icon would stand closer than 3 px to what that
//     group draws so far, whatever its kind. A group is drawn from its
//     first's place: its icon (14 px) for one flag; for more, its icon, a gap
//     of 4 px and its number, the number as wide as its characters at the
//     page's own constant for a character (TL_CHAR_PX in public/app.js,
//     7.2 px), "99+" (three characters) from a hundred on. So with n flags
//     so far the next joins while it stands less than drawn(n) + 3 px after
//     the group's first: 17 px for one, 28.2 for 2–9, 35.4 for 10–99, 42.6
//     from a hundred on. `icon` the most pressing of the group's, `flags`
//     all of them in time order. The links keep their own TIMELINE_JOIN_PX;
//     the events no longer use it.
//
// Each function is looked up by name, so each test fails on its own while it
// is missing.
import { describe, expect, test } from "bun:test";
import * as logic from "../../public/app-logic.mjs";

type Flag = { kind: "event"; id: number; type: string; at: number } | { kind: "gate"; id: string; outcome: "passed" | "failed"; at: number };
interface FlagGroup {
  at: number;
  last: number;
  icon: string;
  flags: Flag[];
}
interface FlagLogic {
  timelineFlagIcon(flag: Flag): string;
  timelineJoinFlags(flags: readonly Flag[], view: { since: number; until: number }, widthPx: number): FlagGroup[];
}
const L = logic as unknown as FlagLogic;
const iconOf: FlagLogic["timelineFlagIcon"] = (...a) => L.timelineFlagIcon(...a);
const joinFlags: FlagLogic["timelineJoinFlags"] = (...a) => L.timelineJoinFlags(...a);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const D0 = Date.UTC(2026, 11, 18, 0, 0, 0);
const RANK = ["gate-failed", "question", "ruling", "decision", "gate-passed", "note", "other"];

let nextId = 1;
const event = (type: string, at: number): Flag => ({ kind: "event", id: nextId++, type, at });
const gate = (outcome: "passed" | "failed", at: number): Flag => ({ kind: "gate", id: `g-${nextId++}`, outcome, at });

/** The page's constant for a character, px. */
const CHAR_PX = 7.2;
/** What a group of `n` flags draws, px: its icon, and for more than one a gap of 4 and its number. */
function drawnPx(n: number): number {
  if (n === 1) return 14;
  return 14 + 4 + CHAR_PX * (n >= 100 ? 3 : String(n).length);
}
/** Closer than this to what a group draws, an icon joins it. */
const CLEAR_PX = 3;

describe("each kind of event has its own icon, by its type whatever its case", () => {
  test("a ruling, a question asked, a decision and a note", () => {
    expect(iconOf(event("ruling", D0))).toBe("ruling");
    expect(iconOf(event("RULING", D0))).toBe("ruling");
    expect(iconOf(event("ruling-asked", D0))).toBe("question");
    expect(iconOf(event("Ruling-Asked", D0))).toBe("question");
    expect(iconOf(event("question", D0))).toBe("question");
    expect(iconOf(event("QUESTION", D0))).toBe("question");
    expect(iconOf(event("decision", D0))).toBe("decision");
    expect(iconOf(event("gate-decision", D0))).toBe("decision");
    expect(iconOf(event("Gate-Decision", D0))).toBe("decision");
    expect(iconOf(event("note", D0))).toBe("note");
    expect(iconOf(event("Note", D0))).toBe("note");
  });

  test("any type ending in -asked is a question asked", () => {
    for (const type of ["budget-asked", "merge-asked", "X-ASKED"]) expect(iconOf(event(type, D0)), type).toBe("question");
  });

  test("every other word is the flag of any other word, a word only near one of the kinds included", () => {
    for (const type of ["dispatched", "override", "rulings", "asked", "note-taken", "decisions", "gate", "", "routing <b>odd</b> & <i>more</i>"]) {
      expect(iconOf(event(type, D0)), JSON.stringify(type)).toBe("other");
    }
  });

  test("a gate by its outcome", () => {
    expect(iconOf(gate("failed", D0))).toBe("gate-failed");
    expect(iconOf(gate("passed", D0))).toBe("gate-passed");
  });
});

describe("icons too close to tell apart are one, with their number, the most pressing shown", () => {
  const view = { since: D0, until: D0 + 1_000 * MINUTE }; // a minute a pixel on 1,000 px

  test("events and gates of all kinds join over the lane, taken in time order whatever order they come in", () => {
    const a = gate("passed", D0 + 10 * MINUTE);
    const b = event("note", D0 + 12 * MINUTE);
    const c = event("dispatched", D0 + 5 * MINUTE);
    const groups = joinFlags([a, b, c], view, 1_000);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.flags).toEqual([c, a, b]);
    expect(groups[0]!.at).toBe(D0 + 5 * MINUTE);
  });

  test("the icon shown is the most pressing among them, in the order of rank", () => {
    for (let i = 0; i < RANK.length; i++) {
      // The group holds every kind from rank i down, the most pressing of them last in time.
      const kinds = RANK.slice(i).reverse();
      const flags = kinds.map((k, j) => {
        const at = D0 + 300 * MINUTE + j * MINUTE;
        if (k === "gate-failed") return gate("failed", at);
        if (k === "gate-passed") return gate("passed", at);
        return event(k === "question" ? "ruling-asked" : k === "other" ? "dispatched" : k, at);
      });
      const groups = joinFlags(flags, view, 1_000);
      expect(groups, `a group from ${RANK[i]} down`).toHaveLength(1);
      expect(groups[0]!.icon, `a group from ${RANK[i]} down`).toBe(RANK[i]!);
      expect(groups[0]!.flags).toHaveLength(RANK.length - i);
    }
  });

  test("a lone flag is a group of one, its own icon", () => {
    const f = event("question", D0 + 500 * MINUTE);
    expect(joinFlags([f], view, 1_000)).toEqual([{ at: D0 + 500 * MINUTE, last: D0 + 500 * MINUTE, icon: "question", flags: [f] }]);
  });

  test("no flags, no groups", () => {
    expect(joinFlags([], view, 1_000)).toEqual([]);
  });
});

describe("an event joins the group before it when its icon would stand closer than 3 px to what that group draws so far", () => {
  // A minute a pixel on 1,000 px: a flag `p` px after D0 stands at D0 + p minutes.
  const view = { since: D0, until: D0 + 1_000 * MINUTE };
  const atPx = (p: number): number => D0 + Math.round(p * MINUTE);
  /** `n` rulings at the same moment, `p` px after D0. */
  const pile = (n: number, p = 0): Flag[] => Array.from({ length: n }, () => event("ruling", atPx(p)));
  const sizes = (groups: FlagGroup[]): number[] => groups.map((g) => g.flags.length);

  test("two lone events 17 px apart stand apart; 16.9 px apart they join", () => {
    const apart = joinFlags([event("ruling", atPx(100)), event("note", atPx(117))], view, 1_000);
    expect(apart.map((g) => [g.at, g.last, g.flags.length])).toEqual([
      [atPx(100), atPx(100), 1],
      [atPx(117), atPx(117), 1],
    ]);
    const joined = joinFlags([event("ruling", atPx(100)), event("note", atPx(116.9))], view, 1_000);
    expect(joined.map((g) => [g.at, g.last, g.flags.length])).toEqual([[atPx(100), atPx(116.9), 2]]);
  });

  test("a group of two to nine draws its icon, a gap and one digit: the next joins 28.1 px after its first, stands apart at 28.3", () => {
    for (const n of [2, 9]) {
      const join = joinFlags([...pile(n - 1), event("ruling", atPx(10)), event("gate-decision", atPx(28.1))], view, 1_000);
      expect(sizes(join), `${n} so far, the next at 28.1 px`).toEqual([n + 1]);
      const apart = joinFlags([...pile(n - 1), event("ruling", atPx(10)), event("gate-decision", atPx(28.3))], view, 1_000);
      expect(sizes(apart), `${n} so far, the next at 28.3 px`).toEqual([n, 1]);
      expect(apart[1]!.at).toBe(atPx(28.3));
    }
  });

  test("a group of ten to ninety-nine draws two digits: the next joins 35.3 px after its first, stands apart at 35.5", () => {
    for (const n of [10, 99]) {
      expect(sizes(joinFlags([...pile(n), event("ruling", atPx(35.3))], view, 1_000)), `${n} so far, the next at 35.3 px`).toEqual([n + 1]);
      expect(sizes(joinFlags([...pile(n), event("ruling", atPx(35.5))], view, 1_000)), `${n} so far, the next at 35.5 px`).toEqual([n, 1]);
    }
  });

  test("from a hundred on a group draws 99+: the next joins 42.5 px after its first, stands apart at 42.7", () => {
    for (const n of [100, 250]) {
      expect(sizes(joinFlags([...pile(n), event("ruling", atPx(42.5))], view, 1_000)), `${n} so far, the next at 42.5 px`).toEqual([n + 1]);
      expect(sizes(joinFlags([...pile(n), event("ruling", atPx(42.7))], view, 1_000)), `${n} so far, the next at 42.7 px`).toEqual([n, 1]);
    }
  });

  test("a group grows as its number does: 30 px after nine it stands apart, after ten it joins; 40 px after ninety-nine apart, after a hundred it joins", () => {
    expect(sizes(joinFlags([...pile(9), event("note", atPx(30))], view, 1_000))).toEqual([9, 1]);
    expect(sizes(joinFlags([...pile(10), event("note", atPx(30))], view, 1_000))).toEqual([11]);
    expect(sizes(joinFlags([...pile(99), event("note", atPx(40))], view, 1_000))).toEqual([99, 1]);
    expect(sizes(joinFlags([...pile(100), event("note", atPx(40))], view, 1_000))).toEqual([101]);
  });

  test("a run of forty a pixel apart: the first thirty-six are one group, the last four another, in one walk", () => {
    const run = Array.from({ length: 40 }, (_, i) => event(i % 5 === 4 ? "note" : "ruling", atPx(200 + i)));
    const groups = joinFlags(run, view, 1_000);
    expect(sizes(groups)).toEqual([36, 4]);
    expect(groups.map((g) => [g.at, g.last])).toEqual([
      [atPx(200), atPx(235)],
      [atPx(236), atPx(239)],
    ]);
    expect(groups.flatMap((g) => g.flags)).toEqual(run);
  });

  test("a hundred and one 0.35 px apart are one group; 0.36 px apart the hundredth begins a new one", () => {
    const close = Array.from({ length: 101 }, (_, i) => event("ruling", atPx(300 + i * 0.35)));
    const one = joinFlags(close, view, 1_000);
    expect(sizes(one)).toEqual([101]);
    expect([one[0]!.at, one[0]!.last]).toEqual([atPx(300), atPx(335)]);
    const wider = Array.from({ length: 101 }, (_, i) => event("ruling", atPx(300 + i * 0.36)));
    const two = joinFlags(wider, view, 1_000);
    expect(sizes(two)).toEqual([99, 2]);
    expect(two[1]!.at).toBe(atPx(300 + 99 * 0.36));
  });

  test("the join is by what is drawn on screen: 8 minutes apart join at 8 px and at 16 px, and part at 32 px", () => {
    const flags = [event("ruling", atPx(100)), event("ruling", atPx(108))];
    expect(sizes(joinFlags(flags, view, 1_000))).toEqual([2]);
    // Half the time on the same 1,000 px: 16 px, still closer than 3 px to a lone icon's 14.
    expect(sizes(joinFlags(flags, { since: D0, until: D0 + 500 * MINUTE }, 1_000))).toEqual([2]);
    // A quarter of it: 32 px.
    expect(sizes(joinFlags(flags, { since: D0, until: D0 + 250 * MINUTE }, 1_000))).toEqual([1, 1]);
  });
});

describe("with this board's own numbers: 90 rulings and 23 gates over ten days, 40 of them within a day", () => {
  // The busy day (day 5) holds 30 rulings and 10 gates, 36 minutes apart; the
  // other nine days share the other 60 rulings and 13 gates evenly.
  function boardFlags(): Flag[] {
    const flags: Flag[] = [];
    const busy = D0 + 5 * DAY;
    for (let i = 0; i < 40; i++) flags.push(i % 4 === 3 ? gate(i % 8 === 7 ? "failed" : "passed", busy + i * 36 * MINUTE) : event("ruling", busy + i * 36 * MINUTE));
    const rest: Flag[] = [];
    for (let i = 0; i < 73; i++) {
      const day = i % 9 < 5 ? i % 9 : (i % 9) + 1;
      const at = D0 + day * DAY + Math.floor(i / 9) * 2 * HOUR + 30 * MINUTE;
      rest.push(i < 60 ? event("ruling", at) : gate(i % 2 === 0 ? "passed" : "failed", at));
    }
    return [...flags, ...rest];
  }

  test("at ten days no event is lost from the count, no group draws closer than 3 px to the next, each joined flag stood within its group's reach, and a group holds each gate failed it shows", () => {
    const flags = boardFlags();
    expect(flags.filter((f) => f.kind === "event")).toHaveLength(90);
    expect(flags.filter((f) => f.kind === "gate")).toHaveLength(23);
    const view = { since: D0, until: D0 + 10 * DAY };
    const widthPx = 1_000;
    const msPerPx = (view.until - view.since) / widthPx;
    const groups = joinFlags(flags, view, widthPx);
    expect(groups.reduce((n, g) => n + g.flags.length, 0)).toBe(113);
    // Apart: the next group's icon stands at least 3 px past what the one before draws.
    for (let i = 1; i < groups.length; i++) {
      const gap = (groups[i]!.at - groups[i - 1]!.at) / msPerPx - drawnPx(groups[i - 1]!.flags.length);
      expect(gap, `group ${i} stands ${gap.toFixed(2)} px past group ${i - 1}'s ${groups[i - 1]!.flags.length}`).toBeGreaterThanOrEqual(CLEAR_PX - 1e-9);
    }
    // Joined: each later flag stood closer than 3 px to what its group drew before it came.
    for (const g of groups) {
      for (let j = 1; j < g.flags.length; j++) {
        const dx = (g.flags[j]!.at - g.at) / msPerPx;
        expect(dx, `the ${j + 1}th of a group at ${g.at}`).toBeLessThan(drawnPx(j) + CLEAR_PX);
      }
      const best = Math.min(...g.flags.map((f) => RANK.indexOf(iconOf(f))));
      expect(g.icon).toBe(RANK[best]!);
      expect(g.last).toBe(Math.max(...g.flags.map((f) => f.at)));
    }
    const seen = groups.flatMap((g) => g.flags.map((f) => f.id));
    expect(new Set(seen).size).toBe(113);
  });

  test("zoomed to the busy day, 36 minutes apart is room enough: its forty stand apart", () => {
    const busy = D0 + 5 * DAY;
    const groups = joinFlags(boardFlags(), { since: busy, until: busy + DAY }, 1_000).filter((g) => g.at >= busy && g.at < busy + DAY);
    expect(groups).toHaveLength(40);
    expect(groups.every((g) => g.flags.length === 1)).toBe(true);
  });
});
