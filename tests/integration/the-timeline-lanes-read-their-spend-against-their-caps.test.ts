// A Timeline lane's pinned label gives its role and the spend and caps of the
// sessions shown, by the one cost rule the agent's card and the indices read:
// each kind of cost apart, said billed, notional or of a billing nobody said,
// against the sum of their caps, and over once over. What is unknown reads
// unknown: a lane none of whose sessions is priced reads unknown, never $0.00,
// and its unpriced sessions are counted.
//
// On the lane, each priced session's spend is a rising area against its cap,
// over once over and never stopped; where its reports are no longer kept it is
// one straight rise. A session of unknown cost draws no area and says so.
//
// The parts read here are in tests/helpers/timeline-tab-board.ts's header; the
// records in tests/helpers/timeline-tab-records.ts. Drives the REAL
// public/app.js under happy-dom through the shared mount and a fixture fetch
// answering the timeline's reads as the board does. The clock is set.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unmountUi } from "../helpers/ui-mount";
import { restoreEventSource } from "../helpers/stream-workspace-harness";
import {
  NOW,
  TIMELINE_PATH,
  all,
  defaultBoard,
  laneHolding,
  laneLabel,
  mark,
  marks,
  mountTimeline,
  numberAttr,
  says,
  squash,
} from "../helpers/timeline-tab-board";
import { MINUTE, ORCH_LANE, T, defaultRecords, laneSpend, type CostWire } from "../helpers/timeline-tab-records";

beforeEach(() => {
  setSystemTime(new Date(NOW));
});

afterEach(async () => {
  await unmountUi();
  restoreEventSource();
  setSystemTime();
});

/** How the agent's card and the indices say a cost is billed. */
const billing = (c: CostWire): string =>
  c.source === "harness" || c.notional === false ? "false" : c.notional === true ? "true" : "unknown";

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** The spend the board gives the lane for the sessions of the CR in progress's view. */
function spendOf(lane: string) {
  const r = defaultRecords();
  const shown = r.sessions.filter((s) => s.lane === lane && s.startedAt < T + 165 * MINUTE && (s.endedAt ?? NOW) > T + 5 * MINUTE);
  return laneSpend(shown);
}

function costsIn(label: HTMLElement): Array<[string | null, string | null, string]> {
  return all("timeline-lane-cost", label).map((c) => [c.getAttribute("data-cost-source"), c.getAttribute("data-notional"), squash(c)]);
}

describe("a lane's label gives its spend against its caps, by the one cost rule", () => {
  test("RED: billed dollars of its two sessions against the sum of their caps, not over", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const spend = spendOf("role:RED");
    expect(spend.costs).toEqual([{ source: "board", notional: false, usd: 2 }]);
    expect(spend.capUsd).toBe(4);

    const label = laneLabel("role:RED");
    const costs = costsIn(label);
    expect(costs).toHaveLength(1);
    expect(costs[0]![0]).toBe("board");
    expect(costs[0]![1]).toBe("false");
    expect(costs[0]![2]).toContain(usd(2));
    expect(all("timeline-lane-cap", label).map(squash)).toEqual([expect.stringContaining(usd(4))]);
    expect(all("timeline-lane-over", label)).toHaveLength(0);
    expect(all("timeline-lane-unpriced", label)).toHaveLength(0);
  });

  test("FIX: a notional cost over its cap says so in words, not by colour alone", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    expect(spendOf("role:FIX").over).toBe(true);

    const label = laneLabel("role:FIX");
    const costs = costsIn(label);
    expect(costs).toHaveLength(1);
    expect(costs[0]![1], "a plan's notional cost").toBe("true");
    expect(costs[0]![2]).toContain(usd(3.38));
    expect(all("timeline-lane-cap", label).map(squash)).toEqual([expect.stringContaining(usd(2.5))]);
    const over = all("timeline-lane-over", label);
    expect(over).toHaveLength(1);
    expect(says(over[0]!)).toContain("over");
  });

  test("VERIFY: a cost whose billing nobody said reads unknown beside its dollars", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const costs = costsIn(laneLabel("role:VERIFY"));
    expect(costs).toHaveLength(1);
    expect(costs[0]![1]).toBe("unknown");
    expect(costs[0]![2]).toContain(usd(1.2));
    expect(costs[0]![2]).toContain("unknown");
  });

  test("the orchestrator: its harness's figure, said as the harness's, with no cap", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const label = laneLabel(ORCH_LANE);
    const costs = costsIn(label);
    expect(costs).toHaveLength(1);
    expect(costs[0]![0]).toBe("harness");
    expect(costs[0]![1]).toBe("false");
    expect(costs[0]![2]).toContain(usd(1.1));
    expect(all("timeline-lane-cap", label), "no session of the lane has a cap").toHaveLength(0);
    expect(all("timeline-lane-over", label)).toHaveLength(0);
  });

  test("GREEN: the priced session's dollars, and the unpriced one counted, never priced at $0.00", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const spend = spendOf("role:GREEN");
    expect(spend.unpriced).toBe(1);

    const label = laneLabel("role:GREEN");
    const costs = costsIn(label);
    expect(costs).toHaveLength(1);
    expect(costs[0]![2]).toContain(usd(2.72));
    const unpriced = all("timeline-lane-unpriced", label);
    expect(unpriced).toHaveLength(1);
    expect(squash(unpriced[0]!)).toContain("1");
  });

  test("every lane's label says each kind of its cost apart, in the board's order, as the card and the indices say it", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    for (const lane of [ORCH_LANE, "role:DOCS", "role:FIX", "role:GREEN", "role:RED", "role:VERIFY"]) {
      const expected = spendOf(lane).costs.map((c) => [c.source, billing(c), usd(c.usd)]);
      const drawn = costsIn(laneLabel(lane)).map(([source, notional, text]) => [source, notional, text.match(/\$\d+\.\d\d/)?.[0] ?? text]);
      expect(drawn, `${lane}'s costs`).toEqual(expected);
    }
  });

  test("DOCS: a lane none of whose sessions is priced reads unknown for its cost, never $0.00", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const label = laneLabel("role:DOCS");
    expect(costsIn(label)).toEqual([]);
    expect(squash(label)).toContain("unknown");
    expect(squash(label)).not.toContain("$0.00");
  });
});

describe("each priced session's spend rises along its lane against its cap", () => {
  test("every priced session draws one area on its lane over its whole span; an unpriced one draws none and says so", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);
    const r = defaultRecords();
    const shown = r.sessions.filter((s) => s.startedAt < T + 165 * MINUTE && (s.endedAt ?? NOW) > T + 5 * MINUTE);

    for (const s of shown) {
      if (s.cost === undefined) {
        expect(marks("timeline-spend", "data-session-id", s.id), `${s.id} of unknown cost draws no area`).toHaveLength(0);
        const unknown = mark("timeline-spend-unknown", "data-session-id", s.id);
        expect(laneHolding(unknown)).toBe(s.lane);
        continue;
      }
      const area = mark("timeline-spend", "data-session-id", s.id);
      expect(laneHolding(area), `${s.id}'s area is on its lane`).toBe(s.lane);
      expect(numberAttr(area, "data-start")).toBe(s.startedAt);
      if (s.endedAt !== undefined) expect(numberAttr(area, "data-end"), `${s.id}'s area runs to its end`).toBe(s.endedAt);
      expect(marks("timeline-spend-unknown", "data-session-id", s.id)).toHaveLength(0);
    }
    expect(all("timeline-spend-unknown").map((u) => u.getAttribute("data-session-id")).sort()).toEqual(["s-docs-1", "s-green-2"]);
  });

  test("the session over its cap draws its area over, and on to its end, never stopped at the cap", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    const fix = mark("timeline-spend", "data-session-id", "s-fix-1");
    expect(fix.getAttribute("data-over")).toBe("true");
    expect(numberAttr(fix, "data-end")).toBe(T + 160 * MINUTE);
    for (const id of ["s-red-1", "s-red-2", "s-green-1", "s-verify-1", "s-orch"]) {
      expect(mark("timeline-spend", "data-session-id", id).getAttribute("data-over"), `${id} is within its cap`).toBe("false");
    }
  });

  test("a session whose reports are kept rises by them; one whose reports are no longer kept is one straight rise", async () => {
    await mountTimeline(defaultBoard(), TIMELINE_PATH);

    expect(mark("timeline-spend", "data-session-id", "s-red-1").getAttribute("data-rise")).toBe("reported");
    expect(mark("timeline-spend", "data-session-id", "s-fix-1").getAttribute("data-rise")).toBe("reported");
    expect(mark("timeline-spend", "data-session-id", "s-orch").getAttribute("data-rise"), "it began before its reports were kept").toBe(
      "straight",
    );
  });
});
