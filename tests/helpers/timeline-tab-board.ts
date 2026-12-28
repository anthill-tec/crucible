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
//                           shows from some minutes to 31 days.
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
import { expect } from "bun:test";
import { FakeEventSource, installEventSource } from "./stream-workspace-harness";
import { installChartLibraryFake } from "./chart-library-fake";
import { actThenSettle, mountUi, settleReads, uiFetchLog, waitUntil } from "./ui-mount";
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
  release: string;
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
  /** How a stretch read is answered; the records' stretch by default. */
  stretch?: (url: URL, answer: () => Response) => Response | Promise<Response>;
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
      const { status, body } = extentAnswerOf(board.extents, url);
      return json(status, body);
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
    if (/^\/api\/v2\/projects\/[^/]+\/history/.test(p)) return json(200, { ok: true, releases: [] });
    if (/^\/api\/v2\/projects\/[^/]+\/plans/.test(p)) return json(200, { ok: true, plans: [] });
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
        ],
      });
    }
    if (p.startsWith("/api/v2/agents")) return json(200, { ok: true, agents: [] });
    if (p.startsWith("/api/v2/events")) return json(200, { ok: true, events: [], openRuns: [] });
    if (p.startsWith("/api/v2/health")) {
      return json(200, { ok: true, version: "2.0.0-test", counts: { events: 0 }, timeZone: ZONE });
    }
    if (p.startsWith("/api/v2/quota")) return json(200, { ok: true, plans: [] });
    return json(404, { ok: false, error: `unscripted url ${raw}` });
  };
}

// ── the page ───────────────────────────────────────────────────────────────

let stream: FakeEventSource | null = null;

/** Mount the workspace at `pathname` on `board`, and open its stream. */
export async function mountTimeline(board: TimelineBoard, pathname: string): Promise<void> {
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
