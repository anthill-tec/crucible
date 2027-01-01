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
//     wide → groups in time order, each {at, last, icon, flags}: by the
//     links' own rule and constant, taken in time order a flag joins the
//     group open while it stands less than TIMELINE_JOIN_PX after the
//     group's first, whatever its kind; `icon` the most pressing of the
//     group's, `flags` all of them in time order.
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
  TIMELINE_JOIN_PX: number;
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

  test("by the links' own rule: within the join's pixels of the group's first they join, from it on a new group begins", () => {
    const px = L.TIMELINE_JOIN_PX;
    expect(px).toBe(14);
    const flags = [event("note", D0 + 100 * MINUTE), event("ruling", D0 + 113 * MINUTE), event("note", D0 + 114 * MINUTE), event("note", D0 + 127 * MINUTE)];
    const groups = joinFlags(flags, view, 1_000);
    expect(groups.map((g) => g.flags.map((f) => f.at))).toEqual([
      [D0 + 100 * MINUTE, D0 + 113 * MINUTE],
      [D0 + 114 * MINUTE, D0 + 127 * MINUTE],
    ]);
    expect(groups.map((g) => [g.at, g.last])).toEqual([
      [D0 + 100 * MINUTE, D0 + 113 * MINUTE],
      [D0 + 114 * MINUTE, D0 + 127 * MINUTE],
    ]);
  });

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

  test("at ten days no event is lost from the count, each group begins the join's width after the one before, and a group holds each gate failed it shows", () => {
    const flags = boardFlags();
    expect(flags.filter((f) => f.kind === "event")).toHaveLength(90);
    expect(flags.filter((f) => f.kind === "gate")).toHaveLength(23);
    const view = { since: D0, until: D0 + 10 * DAY };
    const groups = joinFlags(flags, view, 1_000);
    expect(groups.reduce((n, g) => n + g.flags.length, 0)).toBe(113);
    const reach = (14 * (view.until - view.since)) / 1_000;
    for (let i = 1; i < groups.length; i++) expect(groups[i]!.at - groups[i - 1]!.at, `group ${i}`).toBeGreaterThanOrEqual(reach);
    for (const g of groups) {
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
