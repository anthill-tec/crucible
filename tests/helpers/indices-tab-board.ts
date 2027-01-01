// The Roadmap's analytics pane with its two tabs, Burndown and Indices, on a
// board in a fixture fetch: the shared mount (tests/helpers/ui-mount.ts) runs
// the REAL public/app.js under happy-dom, and every read the page makes is
// answered here at call time, the activity read included.
//
// What the page reads (the board's side is the activity suites'):
//   GET /api/v2/projects/<key>/analytics/activity?cr=<cr>&by=<g>
//                                             | ?release=<r>&wave=<w>&by=<g>
//                                             | ?release=<r>&by=<g>
//   one read per scope and grouping, `by` always the grouping chosen (role |
//   harness | provider | model; role until the reader chooses another), the
//   indices and the groups carried together. The fake answers groups only to
//   a read that names `by`, grouped as it asked, as the board does.
//   answers `{ok: true, ...ActivityRead}` (src/activity.ts), the shape the
//   activity suites pin (tests/helpers/activity-board.ts's header). The fake
//   answers in that shape, typed by it, so a field renamed on the board's side
//   fails the type check here.
//
// The page's parts the Indices suites read, by `data-testid` (the contract
// GREEN builds to; figures and states are pinned, never whole sentences or
// colours):
//   analytics-tabs        the row of the analytics pane's tabs, inside
//                         `analytics-pane`, as the ARIA tabs pattern has
//                         it: `role` tablist; each tab `role` tab, an `id`,
//                         and `aria-controls` naming its panel, the shown
//                         tab's an element of `role` tabpanel labelled
//                         (`aria-labelledby`) by that tab. ArrowRight and
//                         ArrowLeft on a tab move the focus to the next and
//                         the previous tab, wrapping around.
//     analytics-tab       one per tab, exactly two: `data-tab` "burndown" |
//                         "indices", its label "Burndown" | "Indices";
//                         `aria-selected` "true" on the tab shown, "false" on
//                         the other. Burndown is at /p/<key>/roadmap/analytics,
//                         Indices at /p/<key>/roadmap/analytics/indices.
//   indices-pane          the Indices tab's content, present only while that
//                         tab is shown (the burndown's chart is not shown
//                         beside it)
//     indices-scope-chip  three: `data-scope-kind` "cr" | "wave" | "release";
//                         `aria-pressed` "true" on the kind chosen, "false" on
//                         the other two; the chosen chip's text holds what it
//                         chose (the CR, the wave, the release). A tap on a
//                         chip shows what it can choose:
//     indices-scope-option  one per choice the board holds: `data-scope-kind`
//                         as its chip's, `data-value` the CR, the wave or the
//                         release; a wave's also `data-release`, the release
//                         the wave is of. A tap on one chooses that scope.
//                         The CR chip offers only the CRs neither voided nor
//                         superseded.
//     indices-scope-filter  while the CR chip is open, a text field: as the
//                         reader types (an `input` event), the CR options
//                         narrow to the CRs whose id or title holds the text,
//                         either case; nothing is read until one is chosen.
//     indices-scope-none  only while the filter matches no CR the chip offers
//     indices-error       only while the last read failed
//     indices-index       one per index: `data-index` acsDelivered |
//                         firstPassYield | repairRate | spendPerAcceptedAc |
//                         eventsPerCr | pointsAgainstAcs | workByGoal. Inside:
//       indices-rests-on  exactly one: its text holds how many CRs the index
//                         rests on, then of how many
//       indices-figure    `data-figure` names it: met, approved (ACs
//                         delivered); firstPass; repaired; acceptedAcs,
//                         tokensPerAc, costsPerAc, costsPerPoint (spend per
//                         accepted AC). Its text holds the figure, or reads
//                         `unknown` when the read left it out — never 0, never
//                         blank.
//       indices-cost      inside a cost figure, one per kind of cost:
//                         `data-cost-source` board | harness, `data-notional`
//                         "true" (notional) | "false" (billed, and every
//                         harness figure) | "unknown" (a billing nobody said);
//                         its text holds the dollars ($0.00), and the word
//                         unknown for a billing nobody said. A cost figure
//                         with no cost reads unknown.
//       indices-part      spend per accepted AC split: `data-part` build |
//                         check | rework | outside, each with its own
//                         tokensPerAc and costsPerAc figures. A part with no
//                         session (`tokensPerAc` 0, no cost, none unpriced)
//                         has `data-part-state` "none" and reads no
//                         `unknown`; any other part has no "none" state.
//       indices-unpriced  beside a cost per AC whose sessions include
//                         unpriced ones (spend per accepted AC's own, each
//                         part's, and each group row's): its text holds how
//                         many. Absent where none is unpriced.
//       indices-row       one per entry of an index that has entries: a type
//                         of event (figures count, perCr), a CR's points
//                         against its ACs (points, acs), a goal (count), and
//                         the CRs with no goal (`data-no-goal` "true", count).
//         indices-row-key the entry's name, drawn as text
//   indices-groups        the scope's spend by grouping, one `indices-row` per
//                         group (figures sessions, tokens, tokensPerAc), its
//                         key `unknown` when the group's `key` is null; the
//                         row's `indices-unpriced` counts its `perAcUnpriced`.
//                         A group made only of unmerged work (`tokensPerAc`
//                         0, no cost per AC, `perAcUnpriced` 0) has
//                         `data-group-state` "none" and reads none per AC,
//                         no `unknown` and no $0.00, its sessions and tokens
//                         still drawn; any other group has no "none" state.
//   indices-grouping-chip four, inside `indices-pane`, each a button:
//                         `data-grouping` role | harness | provider | model;
//                         `aria-pressed` "true" on the grouping chosen, "false"
//                         on the other three; its text holds its grouping's
//                         name. A tap on one chooses that grouping. The page
//                         opens on role, and the choice is kept while the page
//                         is open, across a change of scope and of tab, never
//                         in the address.
//
// The release in focus is the strip's: the first live proposal (1.1.0 here).
import { expect } from "bun:test";
import type { ActivityRead } from "../../src/activity.ts";
import type { Cost } from "../../src/session-cost.ts";
import { installChartLibraryFake } from "./chart-library-fake";
import { FakeEventSource, installEventSource } from "./stream-workspace-harness";
import { actThenSettle, mountUi, settleReads, uiFetchLog, waitUntil } from "./ui-mount";

export const KEY = "proj-indices-tab";
export const RELEASE = "1.1.0";
export const NEXT_RELEASE = "1.2.0";
const TARGET = 1_798_675_200; // 2027-01-01T00:00:00Z

export interface QueueRow {
  cr: string;
  title: string;
  wave: string;
  dependsOn: string[];
  status: string;
  seq: number;
  release: string;
  points?: number;
  /** A voided or superseded CR's second axis, as the queue read carries it. */
  lifecycle?: { state: "VOID" | "SUPERSEDED"; by?: string; reason?: string; at: number };
}

const row = (cr: string, wave: string, seq: number, release = RELEASE): QueueRow => ({
  cr,
  title: `the ${cr} work`,
  wave,
  dependsOn: [],
  status: "PENDING",
  seq,
  release,
  points: 3,
});

/** 1.1.0: wave 12 holds CR-A..CR-C, wave 13 CR-D..CR-G; 1.2.0: wave 14 holds CR-H. */
export const QUEUE: QueueRow[] = [
  row("CR-A", "12", 10),
  row("CR-B", "12", 20),
  row("CR-C", "12", 30),
  row("CR-D", "13", 40),
  row("CR-E", "13", 50),
  row("CR-F", "13", 60),
  row("CR-G", "13", 70),
  row("CR-H", "14", 80, NEXT_RELEASE),
];

const PROPOSALS = [
  { label: RELEASE, targetAt: TARGET, timestamp: 1_797_000_000, waves: ["12", "13"] },
  { label: NEXT_RELEASE, targetAt: TARGET + 30 * 86_400, timestamp: 1_797_000_100, waves: ["14"] },
];

// ── costs, in the board's shape ────────────────────────────────────────────

export const billed = (usd: number): Cost => ({ source: "board", notional: false, usd });
export const notional = (usd: number): Cost => ({ source: "board", notional: true, usd });
/** A board's price for work whose billing nobody said: no `notional` key at all. */
export const unsaid = (usd: number): Cost => ({ source: "board", usd });
export const harness = (usd: number): Cost => ({ source: "harness", notional: false, usd });

const emptySum = () => ({ sessions: 0, costs: [] as Cost[], unpriced: 0 });

// ── the activity reads the fixture answers ─────────────────────────────────

/** 1.1.0, read whole: 7 CRs, 5 merged, every index with figures. */
export function releaseRead(): ActivityRead {
  return {
    scope: { release: RELEASE },
    crs: ["CR-A", "CR-B", "CR-C", "CR-D", "CR-E", "CR-F", "CR-G"],
    merged: ["CR-A", "CR-B", "CR-C", "CR-D", "CR-E"],
    indices: {
      acsDelivered: { met: 31, approved: 33, restsOn: 4, of: 5, leftOut: ["CR-E"] },
      firstPassYield: { firstPass: 3, restsOn: 4, of: 5, leftOut: ["CR-D"] },
      repairRate: { repaired: 1, restsOn: 7, of: 7 },
      spendPerAcceptedAc: {
        acceptedAcs: 31,
        tokensPerAc: 58_000,
        costsPerAc: [billed(0.62), notional(0.4), unsaid(0.1), harness(0.05)],
        parts: {
          build: { tokensPerAc: 36_000, costsPerAc: [billed(0.38)] },
          check: { tokensPerAc: 14_000, costsPerAc: [billed(0.16)] },
          rework: { tokensPerAc: 8_000, costsPerAc: [billed(0.08)] },
          outside: { costsPerAc: [] },
        },
        costsPerPoint: [billed(1.6)],
        restsOn: 4,
        of: 5,
        leftOut: ["CR-E"],
      },
      // Named in order, the counts in neither order: override, routing, ruling.
      eventsPerCr: {
        byType: { override: 14, routing: 7, ruling: 28 },
        perCr: { override: 2, routing: 1, ruling: 4 },
        restsOn: 7,
        of: 7,
      },
      pointsAgainstAcs: {
        rows: [
          { cr: "CR-A", points: 2, acs: 9 },
          { cr: "CR-B", points: 3, acs: 4 },
          { cr: "CR-C", points: 5, acs: 5 },
          { cr: "CR-D", points: 3 },
          { cr: "CR-E", acs: 2 },
          { cr: "CR-F" },
          { cr: "CR-G", points: 1, acs: 1 },
        ],
        restsOn: 4,
        of: 7,
      },
      // Named in order, the counts in neither order: accuracy, honest board, repair.
      workByGoal: { byGoal: { accuracy: 1, "honest board": 3, repair: 2 }, noGoal: 1, restsOn: 7, of: 7 },
    },
    spend: {
      sessions: 18,
      tokens: 2_790_000,
      costs: [billed(19.2), notional(12.4), unsaid(3.1), harness(1.55)],
      unpriced: 1,
      parts: {
        build: { sessions: 8, tokens: 1_116_000, costs: [billed(11.8)], unpriced: 0 },
        check: { sessions: 7, tokens: 434_000, costs: [billed(5)], unpriced: 0 },
        rework: { sessions: 3, tokens: 248_000, costs: [billed(2.4)], unpriced: 1 },
        outside: emptySum(),
      },
    },
    by: "role",
    // In the board's order, which is the groups' names' order; the tokens in neither order.
    groups: [
      { key: "FIX", sessions: 3, tokens: 310_000, costs: [billed(2.4)], unpriced: 0, tokensPerAc: 10_000, costsPerAc: [billed(0.08)] },
      { key: "GREEN", sessions: 7, tokens: 1_891_000, costs: [billed(11.8)], unpriced: 0, tokensPerAc: 61_000, costsPerAc: [billed(0.38)] },
      { key: "VERIFY", sessions: 7, tokens: 589_000, costs: [billed(5)], unpriced: 0, tokensPerAc: 19_000, costsPerAc: [billed(0.16)] },
      { key: null, sessions: 1, costs: [], unpriced: 1, costsPerAc: [] },
    ],
  };
}

/** CR-B alone: merged, 4 ACs met of 4, a ruling twice. */
export function crRead(cr = "CR-B"): ActivityRead {
  return {
    scope: { cr },
    crs: [cr],
    merged: [cr],
    indices: {
      acsDelivered: { met: 4, approved: 4, restsOn: 1, of: 1, leftOut: [] },
      firstPassYield: { firstPass: 0, restsOn: 1, of: 1, leftOut: [] },
      repairRate: { repaired: 0, restsOn: 1, of: 1 },
      spendPerAcceptedAc: {
        acceptedAcs: 4,
        tokensPerAc: 25_000,
        costsPerAc: [billed(0.75)],
        parts: {
          build: { tokensPerAc: 20_000, costsPerAc: [billed(0.5)] },
          check: { tokensPerAc: 5_000, costsPerAc: [billed(0.25)] },
          rework: { costsPerAc: [] },
          outside: { costsPerAc: [] },
        },
        costsPerPoint: [billed(1)],
        restsOn: 1,
        of: 1,
        leftOut: [],
      },
      eventsPerCr: { byType: { ruling: 2 }, perCr: { ruling: 2 }, restsOn: 1, of: 1 },
      pointsAgainstAcs: { rows: [{ cr, points: 3, acs: 4 }], restsOn: 1, of: 1 },
      workByGoal: { byGoal: { repair: 1 }, noGoal: 0, restsOn: 1, of: 1 },
    },
    spend: {
      sessions: 2,
      tokens: 100_000,
      costs: [billed(3)],
      unpriced: 0,
      parts: {
        build: { sessions: 1, tokens: 80_000, costs: [billed(2)], unpriced: 0 },
        check: { sessions: 1, tokens: 20_000, costs: [billed(1)], unpriced: 0 },
        rework: emptySum(),
        outside: emptySum(),
      },
    },
    by: "role",
    groups: [
      { key: "GREEN", sessions: 1, tokens: 80_000, costs: [billed(2)], unpriced: 0, tokensPerAc: 20_000, costsPerAc: [billed(0.5)] },
      { key: "VERIFY", sessions: 1, tokens: 20_000, costs: [billed(1)], unpriced: 0, tokensPerAc: 5_000, costsPerAc: [billed(0.25)] },
    ],
  };
}

/** Wave 13 of 1.1.0: 4 CRs, 2 merged. */
export function waveRead(): ActivityRead {
  const read = releaseRead();
  return {
    ...read,
    scope: { release: RELEASE, wave: "13" },
    crs: ["CR-D", "CR-E", "CR-F", "CR-G"],
    merged: ["CR-D", "CR-E"],
    indices: {
      ...read.indices,
      acsDelivered: { met: 12, approved: 14, restsOn: 1, of: 2, leftOut: ["CR-E"] },
    },
  };
}

/**
 * 1.2.0, where nothing is known: its one CR merged with no ACs approved, no
 * ACs met, no late spec edits reported, no points, no goal and no session.
 * A real 0 (nothing repaired) is the board's, and reads 0.
 */
export function unknownRead(): ActivityRead {
  return {
    scope: { release: NEXT_RELEASE },
    crs: ["CR-H"],
    merged: ["CR-H"],
    indices: {
      acsDelivered: { restsOn: 0, of: 1, leftOut: ["CR-H"] },
      firstPassYield: { restsOn: 0, of: 1, leftOut: ["CR-H"] },
      repairRate: { repaired: 0, restsOn: 1, of: 1 },
      spendPerAcceptedAc: {
        costsPerAc: [],
        parts: {
          build: { costsPerAc: [] },
          check: { costsPerAc: [] },
          rework: { costsPerAc: [] },
          outside: { costsPerAc: [] },
        },
        costsPerPoint: [],
        restsOn: 0,
        of: 1,
        leftOut: ["CR-H"],
      },
      eventsPerCr: { byType: {}, perCr: {}, restsOn: 1, of: 1 },
      pointsAgainstAcs: { rows: [{ cr: "CR-H" }], restsOn: 0, of: 1 },
      workByGoal: { byGoal: {}, noGoal: 1, restsOn: 1, of: 1 },
    },
    spend: {
      sessions: 0,
      costs: [],
      unpriced: 0,
      parts: { build: emptySum(), check: emptySum(), rework: emptySum(), outside: emptySum() },
    },
    by: "role",
    groups: [],
  };
}

// ── the groups, by each grouping other than role ───────────────────────────

export const GROUPINGS = ["role", "harness", "provider", "model"] as const;
export type Grouping = (typeof GROUPINGS)[number];

const group = (key: string | null, sessions: number, tokens?: number, tokensPerAc?: number, usd?: number) => ({
  key,
  sessions,
  ...(tokens === undefined ? {} : { tokens }),
  costs: usd === undefined ? [] : [billed(usd)],
  unpriced: usd === undefined ? sessions : 0,
  ...(tokensPerAc === undefined ? {} : { tokensPerAc }),
  costsPerAc: [] as Cost[],
});

/** A release's (and its wave's) groups, by harness, provider and model, in name order. */
export const RELEASE_GROUPS: Record<Exclude<Grouping, "role">, NonNullable<ActivityRead["groups"]>> = {
  harness: [group("claude-code", 11, 1_860_000, 60_000, 12), group("pi", 6, 930_000, 30_000, 7.2), group(null, 1)],
  provider: [group("anthropic", 12, 2_170_000, 70_000, 14), group("openai", 5, 620_000, 20_000, 5.2), group(null, 1)],
  model: [
    group("claude-opus-4", 9, 1_550_000, 50_000, 10),
    group("claude-sonnet-4", 3, 620_000, 20_000, 4),
    group("gpt-5", 5, 620_000, 20_000, 5.2),
    group(null, 1),
  ],
};

/** A CR's groups, by harness, provider and model. */
export const CR_GROUPS: Record<Exclude<Grouping, "role">, NonNullable<ActivityRead["groups"]>> = {
  harness: [group("pi", 2, 100_000, 25_000, 3)],
  provider: [group("openai", 2, 100_000, 25_000, 3)],
  model: [group("gpt-5", 2, 100_000, 25_000, 3)],
};

/** `read` grouped as a request's `by` asks: no groups at all when it names none, as the board answers. */
export function groupedAs(read: ActivityRead, by: string | null): ActivityRead {
  const ungrouped: ActivityRead = { ...read };
  delete ungrouped.by;
  delete ungrouped.groups;
  if (by === null) return ungrouped;
  if (!(GROUPINGS as readonly string[]).includes(by)) throw new Error(`indices-tab-board: no grouping ${by}`);
  if (by === "role") return read;
  const table = "cr" in read.scope ? CR_GROUPS : RELEASE_GROUPS;
  // A scope with no session has no group, whatever it is grouped by.
  const groups = read.spend.sessions === 0 ? [] : table[by as Exclude<Grouping, "role">];
  return { ...ungrouped, by: by as Grouping, groups };
}

/** The read for the scope and grouping a request names, from the reads above. */
export function readFor(url: URL): ActivityRead {
  const cr = url.searchParams.get("cr");
  const release = url.searchParams.get("release");
  const wave = url.searchParams.get("wave");
  const by = url.searchParams.get("by");
  if (cr !== null) return groupedAs(crRead(cr), by);
  if (release === RELEASE && wave === "13") return groupedAs(waveRead(), by);
  if (release === RELEASE && wave === null) return groupedAs(releaseRead(), by);
  if (release === NEXT_RELEASE && wave === null) return groupedAs(unknownRead(), by);
  throw new Error(`indices-tab-board: no scripted read for ${url.search}`);
}

// ── the board ──────────────────────────────────────────────────────────────

export interface IndicesBoard {
  /** How the activity read is answered; the reads above by default. */
  activity: (url: URL) => Response | Promise<Response>;
  /** The queue the board holds; `QUEUE` when not given. */
  queue?: QueueRow[];
  /** How `GET …/goals` is answered; unscripted (404) when not given. */
  goals?: (url: URL) => Response | Promise<Response>;
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function answered(read: ActivityRead): Response {
  return json(200, { ok: true, ...read });
}

export function defaultBoard(): IndicesBoard {
  return { activity: (url) => answered(readFor(url)) };
}

const PROJECT_WEEK = {
  week: { start: "2026-12-21", points: 0, days: [{ day: "2026-12-21", points: 0 }] },
  lastWeek: { start: "2026-12-14", points: 0, days: [] },
  weeks: [],
  inProgress: { points: 0, crs: [] },
  flow: { execMsPerCycle: 300_000, gateMsPerCycle: 600_000, sampleCycles: 2 },
};

function answerFrom(board: IndicesBoard) {
  return (raw: string): Response | Promise<Response> => {
    const url = new URL(raw, "http://localhost");
    const p = url.pathname;
    const release = url.searchParams.get("release") ?? "";
    if (/^\/api\/v2\/projects\/[^/]+\/analytics\/activity$/.test(p)) return board.activity(url);
    if (board.goals !== undefined && /^\/api\/v2\/projects\/[^/]+\/goals(\/|$)/.test(p)) return board.goals(url);
    if (/\/analytics\/velocity$/.test(p)) {
      return json(200, { ok: true, ...PROJECT_WEEK, release, days: [], sampleDays: 0 });
    }
    if (/\/analytics\/burndown$/.test(p)) {
      return json(200, { ok: true, release, committedPoints: 21, totalPoints: 21, target: TARGET, points: [], unpointed: [] });
    }
    if (/\/analytics\/forecast$/.test(p)) {
      return json(200, { ok: true, release, remainingPoints: 21, sampleDays: 14, status: "insufficient_history" });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/milestones/.test(p)) return json(200, { ok: true, milestones: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/sessions/.test(p)) return json(200, { ok: true, sessions: [], totalCount: 0 });
    if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) return json(200, { ok: true, releases: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return json(200, { ok: true, plans: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/release-proposals/.test(p)) {
      return json(200, { ok: true, proposals: PROPOSALS, totalCount: PROPOSALS.length });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/releases/.test(p)) return json(200, { ok: true, releases: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/queue/.test(p)) return json(200, { ok: true, entries: board.queue ?? QUEUE });
    if (p === "/api/v2/projects") {
      return json(200, {
        ok: true,
        projects: [
          { key: KEY, name: KEY, type: "backend", agentsOnline: 0, agentsTotal: 0, active: true, lastActivity: Date.now() },
        ],
      });
    }
    if (p.startsWith("/api/v2/agents")) return json(200, { ok: true, agents: [] });
    if (p.startsWith("/api/v2/events")) return json(200, { ok: true, events: [], openRuns: [] });
    if (p.startsWith("/api/v2/health")) return json(200, { ok: true, version: "2.0.0-test", counts: { events: 0 } });
    if (p.startsWith("/api/v2/quota")) return json(200, { ok: true, plans: [] });
    return json(404, { ok: false, error: `unscripted url ${raw}` });
  };
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

export const ANALYTICS_PATH = `/p/${KEY}/roadmap/analytics`;
export const INDICES_PATH = `/p/${KEY}/roadmap/analytics/indices`;

/** Mount the workspace at `pathname` on `board`, and open its stream. */
export async function mountIndices(board: IndicesBoard, pathname: string): Promise<void> {
  stream = null;
  await mountUi({
    pathname,
    fetch: answerFrom(board),
    beforeBoot: () => {
      installChartLibraryFake();
      installEventSource(
        class extends FakeEventSource {
          constructor(url: string) {
            super(url);
            stream = this;
          }
        },
      );
    },
  });
  live().open();
  await settleReads();
}

export function live(): FakeEventSource {
  if (stream === null) throw new Error("the page opened no stream");
  return stream;
}

/** A stream frame of `kind` for the project, and the reads it causes. */
export async function frame(kind: string): Promise<void> {
  await actThenSettle(() => live().dispatch(kind, KEY));
}

export function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Every number in `text`, in order (a thousands comma kept inside its number). */
export function numbersIn(text: string): number[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, "")));
}

/** True when `text` reads `n` tokens: 58k, 58.0k, 58,000 or 58000; 1.9M for 1,891,000. */
export function readsTokens(text: string, n: number): boolean {
  const forms = new Set<string>([String(n), n.toLocaleString("en-US")]);
  if (n >= 1000 && n < 1_000_000) {
    forms.add(`${Math.round(n / 1000)}k`);
    forms.add(`${(n / 1000).toFixed(1)}k`);
  }
  if (n >= 1_000_000) forms.add(`${(n / 1_000_000).toFixed(1)}M`);
  return [...forms].some((f) => new RegExp(`(^|[^\\d.])${f.replace(/\./g, "\\.")}($|[^\\d])`).test(text));
}

// ── reading the pane ───────────────────────────────────────────────────────

/** The activity reads the page has made, in order. */
export function activityReads(): URL[] {
  return uiFetchLog
    .map((u) => new URL(u, "http://localhost"))
    .filter((u) => /\/analytics\/activity$/.test(u.pathname));
}

/** The scope a read asked for: `cr=…`, `release=…&wave=…` or `release=…`. */
export function scopeOf(url: URL): { cr?: string; release?: string; wave?: string } {
  const out: { cr?: string; release?: string; wave?: string } = {};
  const cr = url.searchParams.get("cr");
  const release = url.searchParams.get("release");
  const wave = url.searchParams.get("wave");
  if (cr !== null) out.cr = cr;
  if (release !== null) out.release = release;
  if (wave !== null) out.wave = wave;
  return out;
}

export function analyticsPane(): HTMLElement {
  const pane = document.querySelector<HTMLElement>('[data-testid="analytics-pane"]');
  expect(pane, "the Roadmap shows its analytics pane").not.toBeNull();
  return pane!;
}

export function tabs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="analytics-tab"]'));
}

export function tabOf(name: "burndown" | "indices"): HTMLElement {
  const found = tabs().filter((t) => t.getAttribute("data-tab") === name);
  expect(found, `the analytics pane shows exactly one ${name} tab`).toHaveLength(1);
  return found[0]!;
}

export function indicesPane(): HTMLElement {
  const panes = document.querySelectorAll<HTMLElement>('[data-testid="indices-pane"]');
  expect(panes, "the Indices tab is shown, once").toHaveLength(1);
  return panes[0]!;
}

export function indicesPaneCount(): number {
  return document.querySelectorAll('[data-testid="indices-pane"]').length;
}

export async function showTab(name: "burndown" | "indices"): Promise<void> {
  await actThenSettle(() => tabOf(name).click());
}

export function chipOf(kind: "cr" | "wave" | "release"): HTMLElement {
  const chips = Array.from(indicesPane().querySelectorAll<HTMLElement>('[data-testid="indices-scope-chip"]')).filter(
    (c) => c.getAttribute("data-scope-kind") === kind,
  );
  expect(chips, `the Indices tab shows exactly one ${kind} chip`).toHaveLength(1);
  return chips[0]!;
}

/** The kind of the chip that is pressed, which must be exactly one. */
export function chosenKind(): string {
  const pressed = Array.from(indicesPane().querySelectorAll<HTMLElement>('[data-testid="indices-scope-chip"]')).filter(
    (c) => c.getAttribute("aria-pressed") === "true",
  );
  expect(pressed, "exactly one scope chip is chosen").toHaveLength(1);
  return pressed[0]!.getAttribute("data-scope-kind") ?? "";
}

/** The choices a chip offers once tapped. */
export async function optionsOf(kind: "cr" | "wave" | "release"): Promise<HTMLElement[]> {
  await actThenSettle(() => chipOf(kind).click());
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="indices-scope-option"]')).filter(
    (o) => o.getAttribute("data-scope-kind") === kind,
  );
}

/** Tap a chip, then the choice whose value is `value` (and, for a wave, whose release is `release`). */
export async function choose(kind: "cr" | "wave" | "release", value: string, release?: string): Promise<void> {
  const options = (await optionsOf(kind)).filter(
    (o) => o.getAttribute("data-value") === value && (release === undefined || o.getAttribute("data-release") === release),
  );
  expect(options, `the ${kind} chip offers ${value} once`).toHaveLength(1);
  await actThenSettle(() => options[0]!.click());
}

/** As `choose`, without waiting for the reads it causes: for a test that holds one open. */
export async function chooseNow(kind: "cr" | "wave" | "release", value: string): Promise<void> {
  chipOf(kind).click();
  await waitUntil(
    () =>
      Array.from(document.querySelectorAll('[data-testid="indices-scope-option"]')).some(
        (o) => o.getAttribute("data-scope-kind") === kind && o.getAttribute("data-value") === value,
      ),
    `the ${kind} chip offers ${value}`,
  );
  const option = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="indices-scope-option"]')).find(
    (o) => o.getAttribute("data-scope-kind") === kind && o.getAttribute("data-value") === value,
  )!;
  option.click();
}

export function indexOf(name: string): HTMLElement {
  const found = Array.from(indicesPane().querySelectorAll<HTMLElement>('[data-testid="indices-index"]')).filter(
    (i) => i.getAttribute("data-index") === name,
  );
  expect(found, `the Indices tab shows the ${name} index once`).toHaveLength(1);
  return found[0]!;
}

/** The [restsOn, of] the index says. */
export function restsOn(index: HTMLElement): number[] {
  const found = index.querySelectorAll('[data-testid="indices-rests-on"]');
  expect(found, `${index.getAttribute("data-index")} says once what it rests on`).toHaveLength(1);
  return numbersIn(squash(found[0]));
}

function insideRowOrPart(el: Element, root: Element): boolean {
  const holder = el.parentElement?.closest('[data-testid="indices-row"], [data-testid="indices-part"]');
  return holder !== null && holder !== undefined && root.contains(holder) && holder !== root;
}

/** The figure `name` of `root` (an index, a part or a row), not one of a row or part inside it. */
export function figureEl(root: HTMLElement, name: string): HTMLElement {
  const found = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="indices-figure"]')).filter(
    (f) => f.getAttribute("data-figure") === name && !insideRowOrPart(f, root),
  );
  expect(found, `${root.getAttribute("data-index") ?? root.getAttribute("data-testid")} shows its ${name} once`).toHaveLength(1);
  return found[0]!;
}

export function figure(root: HTMLElement, name: string): string {
  return squash(figureEl(root, name));
}

export interface DrawnCost {
  source: string | null;
  notional: string | null;
  text: string;
}

/** The costs drawn inside `el`, sorted by source then billing. */
export function costsIn(el: HTMLElement): DrawnCost[] {
  return Array.from(el.querySelectorAll<HTMLElement>('[data-testid="indices-cost"]'))
    .map((c) => ({ source: c.getAttribute("data-cost-source"), notional: c.getAttribute("data-notional"), text: squash(c) }))
    .sort((a, b) => `${a.source}${a.notional}`.localeCompare(`${b.source}${b.notional}`));
}

export function partOf(index: HTMLElement, part: string): HTMLElement {
  const found = Array.from(index.querySelectorAll<HTMLElement>('[data-testid="indices-part"]')).filter(
    (p) => p.getAttribute("data-part") === part,
  );
  expect(found, `spend per accepted AC shows its ${part} part once`).toHaveLength(1);
  return found[0]!;
}

export function rowsOf(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-testid="indices-row"]'));
}

export function keyOf(rowEl: HTMLElement): string {
  const keys = rowEl.querySelectorAll('[data-testid="indices-row-key"]');
  expect(keys, "a row names its entry once").toHaveLength(1);
  return squash(keys[0]);
}

export function rowKeyed(root: HTMLElement, key: string): HTMLElement {
  const found = rowsOf(root).filter((r) => r.getAttribute("data-no-goal") !== "true" && keyOf(r) === key);
  expect(found, `exactly one row for ${key}`).toHaveLength(1);
  return found[0]!;
}

export function groups(): HTMLElement {
  const found = indicesPane().querySelectorAll<HTMLElement>('[data-testid="indices-groups"]');
  expect(found, "the Indices tab shows the scope's spend by grouping once").toHaveLength(1);
  return found[0]!;
}

export function errorCount(): number {
  return indicesPane().querySelectorAll('[data-testid="indices-error"]').length;
}

// ── the grouping of the spend table ─────────────────────────────────────────

/** The grouping a read asked for (`by`), or null when it named none. */
export function byOf(url: URL): string | null {
  return url.searchParams.get("by");
}

/** A read's scope and grouping together, as `scopeOf` with `by`. */
export function askedOf(url: URL): { cr?: string; release?: string; wave?: string; by: string | null } {
  return { ...scopeOf(url), by: byOf(url) };
}

export function groupingChips(): HTMLElement[] {
  return Array.from(indicesPane().querySelectorAll<HTMLElement>('[data-testid="indices-grouping-chip"]'));
}

export function groupingChipOf(by: Grouping): HTMLElement {
  const found = groupingChips().filter((c) => c.getAttribute("data-grouping") === by);
  expect(found, `the Indices tab shows exactly one ${by} grouping chip`).toHaveLength(1);
  return found[0]!;
}

/** The grouping of the chip that is pressed, which must be exactly one. */
export function chosenGrouping(): string {
  const pressed = groupingChips().filter((c) => c.getAttribute("aria-pressed") === "true");
  expect(pressed, "exactly one grouping chip is chosen").toHaveLength(1);
  return pressed[0]!.getAttribute("data-grouping") ?? "";
}

/** Tap the chip of grouping `by`, and wait for the reads it causes. */
export async function chooseGrouping(by: Grouping): Promise<void> {
  await actThenSettle(() => groupingChipOf(by).click());
}

/** As `chooseGrouping`, without waiting for the reads it causes: for a test that holds one open. */
export function chooseGroupingNow(by: Grouping): void {
  groupingChipOf(by).click();
}

/** The keys of the spend table's rows, in the order drawn. */
export function groupKeys(): string[] {
  return rowsOf(groups()).map(keyOf);
}
