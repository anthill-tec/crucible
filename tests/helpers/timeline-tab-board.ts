// The workspace's Timeline tab on a board in a fixture fetch: the shared mount
// (tests/helpers/ui-mount.ts) runs the REAL public/app.js under happy-dom, and
// every read the page makes is answered here at call time, the timeline's two
// reads from the records in tests/helpers/timeline-tab-records.ts, worked out
// as the board works them out.
//
// The address: /p/<key>/timeline, so the tab can be reloaded, shared and left
// with Back. The tab sits in the workspace band's work group, after Workflow:
//   work: Roadmap · Workflow · Timeline   tests: Runs · Coverage · Compile · BDD
// and is offered only on the desktop band.
//
// The page's parts the Timeline suites read, by `data-testid` (the contract
// GREEN builds to; places, figures and states are pinned, never whole
// sentences, colours or pixels):
//   timeline-pane           the tab's content, present only while it is shown
//   timeline-view           the time area of the view: `data-since` and
//                           `data-until`, the instants (epoch ms) at its left
//                           and right edges. In the browser its box spans
//                           exactly that stretch, the pinned labels outside it.
//   timeline-zoom-in        buttons; each disabled (`disabled`, or
//   timeline-zoom-out       `aria-disabled` "true") at its bound: the view
//                           shows from five minutes to the whole release
//                           it is in, however long (a release over 31 days
//                           too, read in stretches of 31 days at most);
//                           scrolled into a neighbouring release, to that
//                           release whole; for a CR of no release, 31 days.
//   timeline-scope-chip     three, inside the pane, the Indices tab's chips
//                           shared: `data-scope-kind` cr | wave | release,
//                           `aria-pressed` "true" on the kind the view was
//                           last fitted to; its text holds what it chose.
//     timeline-scope-option one per choice, as the Indices tab's options
//                           (`data-scope-kind`, `data-value`, a wave's
//                           `data-release`); a tap fits the view to it.
//   timeline-nothing        only when the board holds no CR and no wave
//   timeline-empty          only while the scope chosen has no record
//   timeline-stretch-error  one per stretch whose read failed:
//                           `data-since`/`data-until` that stretch's; holds
//     timeline-retry        a button that asks for that stretch again
//   timeline-axis-tick      `data-at` its instant; its text reads the clock in
//                           the board's zone (`HH:MM`) or the day (`MM-DD`).
//                           Beneath the lanes. Inside it, only for a CR picked:
//                           on every tick while the view is fitted to that CR,
//                           those past its end included, and otherwise only at
//                           an instant within that CR's extent:
//     timeline-axis-elapsed the time since the CR began, `H:MM` (0:10, 2:40);
//                           zoomed or scrolled off the fit past the CR's
//                           edges, and for a wave or a release, the tick
//                           reads the clock and the day
//   timeline-fit            a button, `aria-pressed` "true" while the view is
//                           fitted to the scope picked, "false" once zoomed or
//                           scrolled from it; a click fits the view again.
//                           Beside timeline-zoom-out and timeline-zoom-in.
//   timeline-key            one, above the lanes, holding
//     timeline-key-item     one per kind of mark on show, `data-mark`
//                           run-passed | run-failed | run-cancelled | state,
//                           each present only while such a mark is drawn;
//                           says its words (run passed, run failed, run
//                           cancelled, blocked, or working again)
//   timeline-records-begin  `data-at`: where the board's records begin
//   timeline-reach          `data-kind` runs | telemetry, `data-at`: where
//                           that kind of record is no longer whole
//   timeline-lane           one per lane, `data-lane` the lane's id
//     (the marks on a lane are inside its `timeline-lane`)
//     timeline-session      `data-session-id`, `data-start`, `data-end` (none
//                           while running), `data-state` running | done |
//                           abandoned | unknown, and says its state in words
//     timeline-idle         `data-start`, `data-end`: an idle spell between
//                           two of the lane's sessions; on an orchestrator's
//                           lane, within its session, a stretch where agents
//                           it started (`dispatchedBy`) are at work and its
//                           reported spend stands still between two of its
//                           reports; says idle. Its spend stays one area
//                           through the spell.
//     timeline-run          `data-run-id`, `data-at`, `data-kind`,
//                           `data-outcome` passed | failed | aborted, and says
//                           its outcome in words: passed, failed, or, for an
//                           aborted run, cancelled
//     timeline-state        `data-session-id`, `data-at`, `data-state`
//     timeline-event        `data-event-id`, `data-at`; says its type
//     (a message has no mark on this tab; the read keeps them)
//     timeline-spend        a priced session's rising area:
//                           `data-session-id`, `data-start`, `data-end`,
//                           `data-over` "true" once over its cap, `data-rise`
//                           "reported" (drawn from its kept reports) |
//                           "straight" (one straight rise, its reports no
//                           longer kept)
//                           Says over in words once over its cap.
//     timeline-spend-unknown a session of unknown cost, in place of an area:
//                           `data-session-id`; a flat dashed box that says
//                           cost unknown
//     timeline-not-started  `data-start`/`data-end`: the scope's start to the
//                           role's first session, or the whole scope for a
//                           role with no session in it; says not started
//     timeline-done         `data-start`/`data-end`: the role's last session's
//                           end to the scope's end, that session done; says
//                           done
//     timeline-abandoned    as timeline-done, that session abandoned; says
//                           abandoned
//     timeline-end-unknown  as timeline-done, that session of unknown end;
//                           says end unknown
//   timeline-lane-label     one per lane, pinned: `data-lane`; its text holds
//                           the lane's role, by whatever word it has (the
//                           orchestrator's id, then · and its place when the
//                           project's metadata gives it an address: the
//                           address SANDESH_ADDRESS holds, less its " - 
//                           <SANDESH_PROJECT>", for the orchestrator
//                           WORKFLOW_ORCHESTRATOR names, so vidushi-CRU ·
//                           Mainline; or `unknown agent` and `runs only`),
//                           then its model (two are named, three or more
//                           counted, model unknown when none of its sessions
//                           gave one), then its
//                           spend against its caps with a slash ($2.00 /
//                           $4.00; no cap reads —; no priced session reads
//                           cost unknown). The lanes stand top to bottom:
//                           the orchestrators, then the roles in the order
//                           each began work in the scope picked, then the
//                           unknown lane, the last, drawn only when runs
//                           stand on it; no lane changes place as the view
//                           moves over what was read. Inside it:
//     timeline-lane-cost    one per kind of cost, in the board's order,
//                           `data-cost-source`, `data-notional` as the
//                           agent's card and the indices say it ("true" |
//                           "false" | "unknown"); its text the dollars
//                           ($0.00) and, for a billing nobody said, unknown
//     timeline-lane-cap     the sum of the caps ($0.00), only when any
//     timeline-lane-over    only while the lane is over its caps; says over
//     timeline-lane-unpriced only when some sessions are unpriced: how many
//                           A lane none of whose sessions is priced reads
//                           unknown for its cost.
//   timeline-cycle          across the lanes (inside no `timeline-lane`):
//                           `data-cycle-id`, `data-start`, `data-end`
//                           Says its number and its kind (1309 red-green).
//   timeline-merge          across the lanes: `data-cr`, `data-at`; says
//                           ✓ <cr> merged
//   timeline-summary        one line above the lanes (inside no lane), holding
//     timeline-summary-state   the state of the scope picked: running while
//                              the CR is under way, done once it has merged
//     timeline-summary-length  how long: `data-ms`, the scope's last instant
//                              less its first
//     timeline-summary-actors  `data-count`: the agents of the sessions on show;
//                              says <n> actors
//     timeline-summary-cost    one per kind of cost of the sessions on show,
//                              `data-cost-source`, `data-notional`
//     timeline-summary-cap     the sum of their caps ($0.00), after "of"
//     timeline-summary-unpriced `data-count`, only when some session on show
//                              is of unknown cost; says cost(s) unknown
//   timeline-not-offered    on the phone and tablet bands, at the address
//
// One zoom, the switches, the strip and the way back to now (storyboard F45,
// points 8, 9, 10, 12, 16, 20 and 26):
//   timeline-switch         four buttons above the lanes, in this order:
//                           `data-switch` spend | runs | cycles | events, each
//                           saying its name; `aria-pressed` "true" while on.
//                           spend, runs and cycles are on at first, events
//                           off. Each turns only its own layer on or off; the
//                           choice is kept on this browser, for every project.
//                           With spend off no timeline-spend (nor its points)
//                           is drawn and each session stays a flat bar; with
//                           runs off no timeline-run, with cycles off no
//                           timeline-cycle, and with events off no
//                           timeline-event and no timeline-gate. Sessions, the
//                           lanes' words and their labels always show. No
//                           switch for a link of any kind is offered here.
//     timeline-event        (events on) `data-event-id`, `data-at`; says what
//                           the orchestrator reported (its text)
//     timeline-gate         (events on) on its orchestrator's lane:
//                           `data-gate-id`, `data-at`, `data-outcome` passed |
//                           failed; says gate passed | gate failed
//   Far out, where a role's sessions on a CR can't be told apart:
//     timeline-cr-work      in its role's `timeline-lane`, one per role and
//                           CR: `data-cr`, `data-start` (that role's first
//                           session on the CR) and `data-end` (its last one's
//                           end); in place of the sessions and runs, which
//                           are not drawn. Inside it:
//       timeline-cr-work-cost     one per kind of cost, `data-cost-source`,
//                                 `data-notional`, its text the dollars: the
//                                 sum of its sessions' costs of that kind
//       timeline-cr-work-unpriced `data-count`, only when some of its sessions
//                                 are of unknown cost; says cost unknown
//       timeline-cr-work-runs     `data-count`: its runs; says <n> runs
//       timeline-cr-work-failed   `data-count`, only when some failed; says
//                                 <n> failed
//       timeline-cr-work-pause    one per pause between the role's sessions
//                                 on the CR, where none of them was at work:
//                                 `data-start` (where what overlaps or touches
//                                 ended) and `data-end` (the next start); the
//                                 shape is empty and level there. Sessions
//                                 that overlap or touch leave none; a pause
//                                 too short to be seen may be left out.
//                           A very short CR's shape keeps a least width of
//                           a few pixels from its true start, and a click at
//                           its middle reaches it.
//     timeline-cr-name      across the lanes, one per CR whose work is in
//                           view: `data-cr`; says the CR; a click fits the
//                           view to that CR, as its chip does. Of names that
//                           would overlap, the later stands a line lower, a
//                           third lower still; none is left out.
//   The summary says what is on show: for a release its days and its CRs
//   (25 days, 4 CRs); close in, how much of the CR's length, the runs in view
//   and the agents at work (5 minutes of 37, 2 runs, 2 agents at work). A
//   lane's label gives its models and its spend on the scope fitted, whether
//   or not a session of it is in view.
//   A cycle's or a merge's line is drawn as a box of its own (the element, or
//   a part of it with no text, at most 4 px wide), and runs through no words
//   of a shape, a CR's name or a flag. A flag's words stand above its
//   orchestrator's spend, and say its kind, then its text (ruling: fix all).
//   Close in, a lane's spend uses the lane's height, scaled from nothing to
//   the highest spend in view on that lane.
//   Close in (down to five minutes):
//     timeline-run          a run whose length was reported is a bar:
//                           `data-start` its start (its finish less its
//                           length) and `data-duration-ms`; says its suite and
//                           its result (unit: 2 of 37 failed). One whose
//                           length nobody reported stays a tick, with neither.
//     timeline-spend-point  on a priced session's spend, one per kept spend
//                           report in view: `data-session-id`, `data-at`; says
//                           its amount ($0.90). Drawn only close in.
//   timeline-now            a button saying now →, before timeline-zoom-out
//   timeline-strip          under the chart: `data-since` the start of the
//                           first day on record, `data-until` now. Inside it:
//     timeline-strip-day    one per day of the board's zone, oldest first,
//                           `data-at` its first instant; says its day (MM-DD);
//                           a click brings that day into the middle of the view
//     timeline-strip-handle `data-since`/`data-until`: the view's; dragging it
//                           moves the view
//     timeline-strip-back   buttons: the view moved back, or on, at its zoom
//     timeline-strip-on
//   When there is no room (point 26): a word that doesn't fit whole in its box,
//   or beside its mark, isn't drawn, never cut and never over its neighbour;
//   the cursor on the box or mark still says it (its `title`, or the nearest
//   one around it). Where two cycles begin close together, the later one's
//   name stands a line lower. A summary too long for its row wraps by itself:
//   the chips and the zoom buttons keep their places. (The e2e feature
//   the-timeline-tab-makes-room-for-its-words pins these, as they are layout.)
import { expect } from "bun:test";
import { FakeEventSource, installEventSource } from "./stream-workspace-harness";
import { installChartLibraryFake } from "./chart-library-fake";
import { actThenSettle, mountUi, settleReads, uiFetchLog, waitUntil } from "./ui-mount";
import { singleReleaseHistoryStub } from "./history-stub";
import {
  NOW,
  ODD_TITLE,
  T,
  ZONE,
  defaultExtents,
  defaultRecords,
  extentAnswerOf,
  stretchAsked,
  stretchOf,
  type Extents,
  type Records,
} from "./timeline-tab-records";

export const KEY = "proj-timeline-tab";
export const RELEASE = "1.1.0";
export const OLD_RELEASE = "0.9.0";
export const WORKSPACE_PATH = `/p/${KEY}`;
export const TIMELINE_PATH = `/p/${KEY}/timeline`;
const TARGET = 1_798_675_200; // 2027-01-01T00:00:00Z

export interface QueueRow {
  cr: string;
  title: string;
  wave: string;
  dependsOn: string[];
  status: string;
  seq: number;
  /** The release the CR is filed in; null for a CR of no release, as the board's queue gives it. */
  release: string | null;
  points?: number;
}

const row = (cr: string, release: string, wave: string, seq: number, status: string, title = `the ${cr} work`): QueueRow => ({
  cr,
  title,
  wave,
  dependsOn: [],
  status,
  seq,
  release,
  points: 3,
});

/** 0.9.0 wave 1: CR-OLD; 1.1.0 wave 12: CR-A, CR-B (merged); wave 13: CR-C (in progress), CR-D (no record). */
export function defaultQueue(): QueueRow[] {
  return [
    row("CR-OLD", OLD_RELEASE, "1", 5, "COMPLETED"),
    row("CR-A", RELEASE, "12", 10, "COMPLETED"),
    row("CR-B", RELEASE, "12", 20, "COMPLETED"),
    row("CR-C", RELEASE, "13", 30, "IN_PROGRESS"),
    row("CR-D", RELEASE, "13", 40, "PENDING", ODD_TITLE),
  ];
}

/** The same queue with nothing in progress. */
export function idleQueue(): QueueRow[] {
  return defaultQueue().map((r) => (r.status === "IN_PROGRESS" ? { ...r, status: "PENDING" } : r));
}

const PROPOSALS = [{ label: RELEASE, targetAt: TARGET, timestamp: 1_797_000_000, waves: ["12", "13"] }];

export interface TimelineBoard {
  records: Records;
  extents: Extents;
  queue: QueueRow[];
  /** The project's metadata map, as the projects list carries it; none by default. */
  metadata?: Record<string, string>;
  /** More projects the projects list holds beside this one, by key. */
  otherProjects?: string[];
  /** How a stretch read is answered; the records' stretch by default. */
  stretch?: (url: URL, answer: () => Response) => Response | Promise<Response>;
  /** How an extent read is answered; the extents' by default. */
  extent?: (url: URL, answer: () => Response) => Response | Promise<Response>;
  /**
   * What the Runs and Workflow tabs read: the events feed's runs and the
   * project's plans (History answered from the plans, as
   * tests/helpers/history-stub.ts builds it); none by default.
   */
  feed?: { events: unknown[]; plans: Array<{ cr: string; wave?: string } & Record<string, unknown>> };
}

export function defaultBoard(): TimelineBoard {
  return { records: defaultRecords(), extents: defaultExtents(), queue: defaultQueue() };
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const PROJECT_WEEK = {
  week: { start: "2026-12-21", points: 0, days: [{ day: "2026-12-21", points: 0 }] },
  lastWeek: { start: "2026-12-14", points: 0, days: [] },
  weeks: [],
  inProgress: { points: 0, crs: [] },
  flow: { execMsPerCycle: 300_000, gateMsPerCycle: 600_000, sampleCycles: 2 },
};

/** The board's answer to a stretch read of `board`'s records. */
export function stretchAnswer(board: TimelineBoard, url: URL): Response {
  const { since, until } = stretchAsked(url);
  return json(200, stretchOf(board.records, since, until, Date.now()));
}

function answerFrom(board: TimelineBoard) {
  return (raw: string): Response | Promise<Response> => {
    const url = new URL(raw, "http://localhost");
    const p = url.pathname;
    const release = url.searchParams.get("release") ?? "";
    if (/^\/api\/v2\/projects\/[^/]+\/timeline\/extent$/.test(p)) {
      const answer = () => {
        const { status, body } = extentAnswerOf(board.extents, url);
        return json(status, body);
      };
      return board.extent !== undefined ? board.extent(url, answer) : answer();
    }
    if (/^\/api\/v2\/projects\/[^/]+\/timeline$/.test(p)) {
      const answer = () => stretchAnswer(board, url);
      return board.stretch !== undefined ? board.stretch(url, answer) : answer();
    }
    if (/\/analytics\/activity$/.test(p)) return json(404, { ok: false, error: "no activity scripted" });
    if (/\/analytics\/velocity$/.test(p)) return json(200, { ok: true, ...PROJECT_WEEK, release, days: [], sampleDays: 0 });
    if (/\/analytics\/burndown$/.test(p)) {
      return json(200, { ok: true, release, committedPoints: 15, totalPoints: 15, target: TARGET, points: [], unpointed: [] });
    }
    if (/\/analytics\/forecast$/.test(p)) {
      return json(200, { ok: true, release, remainingPoints: 6, sampleDays: 14, status: "insufficient_history" });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/milestones/.test(p)) return json(200, { ok: true, milestones: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/sessions/.test(p)) return json(200, { ok: true, sessions: [], totalCount: 0 });
    if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) {
      return json(200, board.feed !== undefined ? singleReleaseHistoryStub(board.feed.plans) : { ok: true, releases: [] });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return json(200, { ok: true, plans: board.feed?.plans ?? [] });
    if (/^\/api\/v2\/projects\/[^/]+\/release-proposals/.test(p)) {
      return json(200, { ok: true, proposals: PROPOSALS, totalCount: PROPOSALS.length });
    }
    if (/^\/api\/v2\/projects\/[^/]+\/releases/.test(p)) return json(200, { ok: true, releases: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/queue/.test(p)) return json(200, { ok: true, entries: board.queue });
    if (p === "/api/v2/projects") {
      return json(200, {
        ok: true,
        projects: [
          {
            key: KEY,
            name: KEY,
            type: "backend",
            agentsOnline: 0,
            agentsTotal: 0,
            active: true,
            lastActivity: Date.now(),
            ...(board.metadata !== undefined ? { metadata: board.metadata } : {}),
          },
          ...(board.otherProjects ?? []).map((key) => ({
            key,
            name: key,
            type: "backend",
            agentsOnline: 0,
            agentsTotal: 0,
            active: true,
            lastActivity: Date.now(),
          })),
        ],
      });
    }
    if (p.startsWith("/api/v2/agents")) return json(200, { ok: true, agents: [] });
    if (p.startsWith("/api/v2/events")) return json(200, { ok: true, events: board.feed?.events ?? [], openRuns: [] });
    if (p.startsWith("/api/v2/health")) {
      return json(200, { ok: true, version: "2.0.0-test", counts: { events: 0 }, timeZone: ZONE });
    }
    if (p.startsWith("/api/v2/quota")) return json(200, { ok: true, plans: [] });
    return json(404, { ok: false, error: `unscripted url ${raw}` });
  };
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

/**
 * Mount the workspace at `pathname` on `board`, and open its stream. `storage`
 * is what this browser kept before the page loads (as `keptStorage` read it);
 * `beforeBoot` runs once the window is up, before the page's script (a timer
 * spy, say).
 */
export async function mountTimeline(
  board: TimelineBoard,
  pathname: string,
  storage: Record<string, string> = {},
  beforeBoot: () => void = () => {},
): Promise<void> {
  stream = null;
  await mountUi({
    pathname,
    fetch: answerFrom(board),
    beforeBoot: () => {
      for (const [k, v] of Object.entries(storage)) window.localStorage.setItem(k, v);
      beforeBoot();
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

export { NOW, T };

export function squash(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** What an element says: its text, its label and its title. */
export function says(el: Element): string {
  return [squash(el), el.getAttribute("aria-label") ?? "", el.getAttribute("title") ?? ""].join(" ");
}

// ── the band ───────────────────────────────────────────────────────────────

export function bandNames(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).map((t) => squash(t));
}

export function bandTab(name: string): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="workspace-tab"]')).filter(
    (t) => squash(t) === name,
  );
  expect(found, `the band shows exactly one ${name} tab`).toHaveLength(1);
  return found[0]!;
}

export async function showTab(name: string): Promise<void> {
  await actThenSettle(() => bandTab(name).click());
}

export function timelinePaneCount(): number {
  return document.querySelectorAll('[data-testid="timeline-pane"]').length;
}

export function timelinePane(): HTMLElement {
  const panes = document.querySelectorAll<HTMLElement>('[data-testid="timeline-pane"]');
  expect(panes, "the Timeline tab is shown, once").toHaveLength(1);
  return panes[0]!;
}

// ── the reads ──────────────────────────────────────────────────────────────

export interface Stretch {
  since: number;
  until: number;
}

/** The stretch reads the page has made, in order. */
export function stretchReads(): Stretch[] {
  return uiFetchLog
    .map((u) => new URL(u, "http://localhost"))
    .filter((u) => /^\/api\/v2\/projects\/[^/]+\/timeline$/.test(u.pathname))
    .map(stretchAsked);
}

/** The extent reads the page has made, as the scope each names. */
export function extentReads(): Array<Record<string, string>> {
  return uiFetchLog
    .map((u) => new URL(u, "http://localhost"))
    .filter((u) => /^\/api\/v2\/projects\/[^/]+\/timeline\/extent$/.test(u.pathname))
    .map((u) => Object.fromEntries(u.searchParams.entries()));
}

/** Any read of the timeline at all, stretch or extent. */
export function timelineReadCount(): number {
  return uiFetchLog.filter((u) => /\/timeline(\/extent)?$/.test(new URL(u, "http://localhost").pathname)).length;
}

/** True when the stretches cover [since, until) with no gap. */
export function covers(stretches: readonly Stretch[], since: number, until: number): boolean {
  const sorted = [...stretches].sort((a, b) => a.since - b.since);
  let reached = since;
  for (const s of sorted) {
    if (s.since > reached) break;
    reached = Math.max(reached, s.until);
    if (reached >= until) return true;
  }
  return reached >= until;
}

/** The pairs of stretches that overlap. */
export function overlapping(stretches: readonly Stretch[]): Array<[Stretch, Stretch]> {
  const out: Array<[Stretch, Stretch]> = [];
  for (let i = 0; i < stretches.length; i++) {
    for (let j = i + 1; j < stretches.length; j++) {
      const a = stretches[i]!;
      const b = stretches[j]!;
      if (a.since < b.until && b.since < a.until) out.push([a, b]);
    }
  }
  return out;
}

// ── the view ───────────────────────────────────────────────────────────────

export function view(): Stretch {
  const views = timelinePane().querySelectorAll<HTMLElement>('[data-testid="timeline-view"]');
  expect(views, "the Timeline tab shows one view").toHaveLength(1);
  const since = Number(views[0]!.getAttribute("data-since"));
  const until = Number(views[0]!.getAttribute("data-until"));
  expect(Number.isFinite(since) && Number.isFinite(until), "the view says the stretch it shows").toBe(true);
  return { since, until };
}

export function zoomButton(which: "in" | "out"): HTMLElement {
  const found = timelinePane().querySelectorAll<HTMLElement>(`[data-testid="timeline-zoom-${which}"]`);
  expect(found, `the Timeline tab shows one zoom-${which} button`).toHaveLength(1);
  return found[0]!;
}

export function isDisabled(el: HTMLElement): boolean {
  return el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
}

// ── the chips ──────────────────────────────────────────────────────────────

export type ScopeKind = "cr" | "wave" | "release";

export function chipOf(kind: ScopeKind): HTMLElement {
  const chips = Array.from(timelinePane().querySelectorAll<HTMLElement>('[data-testid="timeline-scope-chip"]')).filter(
    (c) => c.getAttribute("data-scope-kind") === kind,
  );
  expect(chips, `the Timeline tab shows exactly one ${kind} chip`).toHaveLength(1);
  return chips[0]!;
}

export function chosenKind(): string {
  const pressed = Array.from(timelinePane().querySelectorAll<HTMLElement>('[data-testid="timeline-scope-chip"]')).filter(
    (c) => c.getAttribute("aria-pressed") === "true",
  );
  expect(pressed, "exactly one scope chip is chosen").toHaveLength(1);
  return pressed[0]!.getAttribute("data-scope-kind") ?? "";
}

export async function optionsOf(kind: ScopeKind): Promise<HTMLElement[]> {
  await actThenSettle(() => chipOf(kind).click());
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="timeline-scope-option"]')).filter(
    (o) => o.getAttribute("data-scope-kind") === kind,
  );
}

/** Tap a chip, then the choice whose value is `value`. */
export async function choose(kind: ScopeKind, value: string): Promise<void> {
  const options = (await optionsOf(kind)).filter((o) => o.getAttribute("data-value") === value);
  expect(options, `the ${kind} chip offers ${value} once`).toHaveLength(1);
  await actThenSettle(() => options[0]!.click());
}

/** As `choose`, without waiting for the reads it causes: for a test that holds one open. */
export async function chooseNow(kind: ScopeKind, value: string): Promise<void> {
  chipOf(kind).click();
  const find = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-testid="timeline-scope-option"]')).find(
      (o) => o.getAttribute("data-scope-kind") === kind && o.getAttribute("data-value") === value,
    );
  await waitUntil(() => find() !== undefined, `the ${kind} chip offers ${value}`);
  find()!.click();
}

// ── the marks ──────────────────────────────────────────────────────────────

export function all(testid: string, root: ParentNode = document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`));
}

/** The marks of `testid` whose `attr` is `value`. */
export function marks(testid: string, attr: string, value: string): HTMLElement[] {
  return all(testid).filter((m) => m.getAttribute(attr) === value);
}

/** The one mark of `testid` whose `attr` is `value`. */
export function mark(testid: string, attr: string, value: string): HTMLElement {
  const found = marks(testid, attr, value);
  expect(found, `${testid} ${value} is drawn exactly once`).toHaveLength(1);
  return found[0]!;
}

/** The lane a mark stands on: the `data-lane` of the `timeline-lane` holding it, or null. */
export function laneHolding(el: Element): string | null {
  return el.closest('[data-testid="timeline-lane"]')?.getAttribute("data-lane") ?? null;
}

export function numberAttr(el: Element, name: string): number | null {
  const raw = el.getAttribute(name);
  return raw === null || raw === "" ? null : Number(raw);
}

export function laneLabel(lane: string): HTMLElement {
  return mark("timeline-lane-label", "data-lane", lane);
}

// ── the switches, the strip, far out ───────────────────────────────────────

export type SwitchName = "spend" | "runs" | "cycles" | "events";

export function switches(): HTMLElement[] {
  return all("timeline-switch", timelinePane());
}

export function switchOf(name: SwitchName): HTMLElement {
  const found = switches().filter((s) => s.getAttribute("data-switch") === name);
  expect(found, `the Timeline offers one ${name} switch`).toHaveLength(1);
  return found[0]!;
}

export function isOn(name: SwitchName): boolean {
  return switchOf(name).getAttribute("aria-pressed") === "true";
}

/** Turn the `name` switch on or off, by a click when it isn't already so. */
export async function setSwitch(name: SwitchName, on: boolean): Promise<void> {
  if (isOn(name) !== on) await actThenSettle(() => switchOf(name).click());
  expect(isOn(name), `the ${name} switch is ${on ? "on" : "off"}`).toBe(on);
}

/** Everything this browser keeps, as a page that loads next would find it. */
export function keptStorage(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const k = window.localStorage.key(i);
    if (k !== null) out[k] = window.localStorage.getItem(k) ?? "";
  }
  return out;
}

export function strip(): HTMLElement {
  const found = all("timeline-strip", timelinePane());
  expect(found, "the Timeline shows one strip").toHaveLength(1);
  return found[0]!;
}

export function stripPart(testid: string): HTMLElement {
  const found = all(testid, strip());
  expect(found, `the strip holds one ${testid}`).toHaveLength(1);
  return found[0]!;
}

/** The stretch the strip's handle stands for. */
export function handle(): Stretch {
  const h = stripPart("timeline-strip-handle");
  return { since: Number(h.getAttribute("data-since")), until: Number(h.getAttribute("data-until")) };
}

/** The CRs named above the work in view, as drawn. */
export function crNames(): string[] {
  return all("timeline-cr-name", timelinePane()).map((n) => n.getAttribute("data-cr") ?? "");
}
