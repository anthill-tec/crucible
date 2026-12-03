// CR-CRU-085 C1 (cycle 350) — TRACK SWIMLANES INSIDE A WAVE CONTAINER, and
// the laned wave header's third segment.
//
// Spec: docs/changes/CR-CRU-085-roadmap-multi-track-lanes.md
//       §S1 (the header's track-count segment), §S2 (the lane grammar, the
//       track source and the row-cap ruling), §S3 (degenerate cases render
//       nothing) — AC1–AC8.
// Approved design — THE AUTHORITY for this CR:
//       `.lavish/crucible-workflow-flowchart.html`
//       §4  the laned wave: `<h4><span>Wave 5 · active · 2 tracks</span>`
//           `<span>20</span></h4>` over a `div.lanes` grid of `label cell ·
//           row` PAIRS, one pair per track;
//       §5  the dashed divider is the track swimlane, multi-track only;
//       §7  "Track lanes + table column | drawn when | > 1 track reported".
//
// SCOPE — the LANES and the header segment they draw with. The wave
// container's own drawing rules are CR-CRU-078's and CR-CRU-096's and this CR
// changes none of them (AC4): they are asserted here only as the INVARIANT
// that lanes must not disturb, never re-specified.
//
// THE TEST IDS THIS FILE MINTS — the contract GREEN implements. They follow
// the shipped `roadmap-*` naming, and NONE of them is `roadmap-lane-badge`,
// which is CR-CRU-078's per-row `plan.track` badge (`RoadmapRow` in public/app.js)
// and is a different fact on a different element:
//
//   roadmap-wave-lanes       the lane container — design §4's `div.lanes`,
//                            one per laned wave.
//   roadmap-wave-lane-label  a lane's LABEL CELL (design's `div.lbl`),
//                            carrying `data-track` and the declared track id
//                            as its text.
//   roadmap-wave-lane        a lane's ROW CELL — the element the track's CR
//                            nodes are drawn inside, carrying `data-track`.
//
// The label cell and the row cell are SIBLINGS under the container, in that
// order, because that is what the design's two-column grid is (AC5). A
// wrapper element around each pair would break the grid it specifies.
//
// The header's new segment is deliberately given NO id: the sibling suite
// (tests/integration/roadmap-wave-header.test.ts) reads the `· active` marker out of the
// header's TEXT precisely because the header's internal structure is GREEN's
// to choose, and a second convention beside it would be the drift AC8 exists
// to prevent.
//
// EVERY FIXTURE ID IS SYNTHETIC (`CR-T-01`, `CR-P-03`, `CR-S-A`), and every
// track id is a fixture's own (`track-1`…): Crucible is single-track, so this
// CR is unobservable on its own board (spec Risk, second paragraph) and is
// proven against multi-track fixtures only. AC3 — no assertion below states a
// track count as a literal; every expectation is DERIVED from the fixture the
// test mounted, which is why the single-track case and the three-track case
// are the same assertion with different data.
//
// RED phase — expected to FAIL against current production, which renders no
// lane chrome at all (`RoadmapFlowWave` in public/app.js draws `box.rows`
// straight into `div.app-flow-wave-body`) and a header of exactly two segments
// (its `roadmap-wave-header` `h4`). Each test below therefore carries a
// MULTI-TRACK arm: an absence-only assertion would pass vacuously against a
// production that never draws lanes for anything.
import { describe, test, expect, afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { settleDom } from "../helpers/dom-settle";
import { GENEROUS_WAVE_ROOM, waveBoxHeight, waveRoomRect, type WaveRoomLayout } from "../helpers/wave-room";

const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VAN_SRC = readFileSync(
  path.join(REPO_ROOT, "public/vendor/van-1.5.5.nomodule.min.js"),
  "utf8",
);
const VAN_X_SRC = readFileSync(
  path.join(REPO_ROOT, "public/vendor/van-x-0.6.3.nomodule.min.js"),
  "utf8",
);
const APP_JS_SRC = readFileSync(path.join(REPO_ROOT, "public/app.js"), "utf8");
const APP_LOGIC_PATH = path.join(REPO_ROOT, "public/app-logic.mjs");

// ── Fixture types (the wire shapes, as the sibling roadmap suites declare
//    them) ────────────────────────────────────────────────────────────────────

type QueueStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "COMPLETED_UNTRACKED";

interface PackageFixture {
  registry: string;
  name: string;
  version: string;
}

/** `releaseBrief` (`src/v2.ts`) — what `GET …/releases` publishes. */
interface ReleaseFixture {
  version: string;
  commit?: string;
  releasedAt?: number;
  crs?: string[];
  packages?: PackageFixture[];
  timestamp: number;
}

/** `proposalBrief` (`src/v2.ts`) — what `GET …/release-proposals`
 *  publishes. */
interface ProposalFixture {
  label: string;
  targetAt?: number;
  timestamp: number;
  waves: string[];
}

/** `QueueEntry` (`src/types.ts`) — what `GET …/queue` publishes, in the
 *  canonical order (CR-CRU-095 §S1: release → wave → seq). `track` is
 *  CR-CRU-091 §S2's wire field, and §S2 of this CR names it as the LANE
 *  source — the queue row's declared track, never the plan's. */
interface QueueFixture {
  cr: string;
  title?: string;
  wave: string;
  dependsOn: string[];
  status: QueueStatus;
  planId?: number;
  seq?: number;
  release?: string;
  track?: string;
}

interface PlanFixture {
  planId: number;
  cr: string;
  projectKey: string;
  status: "open" | "closed";
  track?: string;
  cycles: { id: number; label: string; status: string }[];
}

// ── Fixtures ────────────────────────────────────────────────────────────────
//
// One shipped tag (so the strip has a settled leg) and ONE live proposal,
// `0.4.0`, which `releaseStripFocusIndex` (public/app-logic.mjs)
// focuses by default as "the first live proposal". Zone 2 therefore draws
// exactly the proposal's wave `1`, and zone 3's columns are decided from that
// release's membership.

const SHIP_010 = 1787149125; // 2026-08-19, epoch SECONDS

const SHIPPED_010: ReleaseFixture = {
  version: "0.1.0",
  commit: "c07274c",
  releasedAt: SHIP_010,
  crs: ["CR-S-A", "CR-S-B"],
  packages: [],
  timestamp: SHIP_010 * 1000,
};

const PROPOSED_040: ProposalFixture = {
  label: "0.4.0",
  targetAt: 1790000000,
  timestamp: 1787000000,
  waves: ["1"],
};

const SHIPPED_MEMBERS: QueueFixture[] = [
  { cr: "CR-S-A", title: "CR-S-A — delivered", wave: "9", dependsOn: [], status: "COMPLETED", seq: 1, release: "0.1.0" },
  { cr: "CR-S-B", title: "CR-S-B — delivered", wave: "9", dependsOn: [], status: "COMPLETED", seq: 2, release: "0.1.0" },
];

/** The one wave every fixture below builds — the focused proposal's. */
const WAVE = "1";

function member(
  cr: string,
  status: QueueStatus,
  track: string | undefined,
  seq: number,
): QueueFixture {
  const entry: QueueFixture = {
    cr,
    title: `${cr} — synthetic wave member`,
    wave: WAVE,
    dependsOn: [],
    status,
    seq,
    release: "0.4.0",
  };
  if (track !== undefined) entry.track = track;
  return entry;
}

/** The SAME membership with every declared track removed — §S3's "no track
 *  data" case, and AC5/AC6's "the same fixture with the tracks taken away". */
const untracked = (entries: QueueFixture[]): QueueFixture[] =>
  entries.map(({ track: _dropped, ...rest }) => ({ ...rest }) satisfies QueueFixture);

/** The same membership collapsed onto ONE declared track — AC2's first case
 *  and AC7's second arm. Membership, order and status are untouched, so the
 *  only thing that changes between this and `TWO_TRACKS` is the track data. */
const oneTrack = (entries: QueueFixture[]): QueueFixture[] =>
  entries.map((entry) => ({ ...entry, track: "track-1" }) satisfies QueueFixture);

/** Two tracks, INTERLEAVED in the authored order, so "each CR sits in the lane
 *  of its reported track" (AC1) cannot be satisfied by splitting the drawn
 *  rows into halves. Four actionable members — under CR-CRU-096's row cap, so
 *  every one of them is drawn and nothing is hidden. */
const TWO_TRACKS: QueueFixture[] = [
  member("CR-T-01", "PENDING", "track-1", 10),
  member("CR-T-02", "PENDING", "track-2", 20),
  member("CR-T-03", "PENDING", "track-1", 30),
  member("CR-T-04", "PENDING", "track-2", 40),
];

/** Three tracks, also interleaved and also inside the cap: N is genuinely read
 *  from the data, so the two-track and three-track cases differ only in what
 *  the fixture declares. */
const THREE_TRACKS: QueueFixture[] = [
  member("CR-U-01", "PENDING", "track-1", 10),
  member("CR-U-02", "PENDING", "track-2", 20),
  member("CR-U-03", "PENDING", "track-3", 30),
  member("CR-U-04", "PENDING", "track-2", 40),
  member("CR-U-05", "PENDING", "track-1", 50),
];

const ONE_TRACK: QueueFixture[] = oneTrack(TWO_TRACKS);
const NO_TRACKS: QueueFixture[] = untracked(TWO_TRACKS);

/** §S2's ROW-CAP ruling, and AC4's invariant, in one membership:
 *
 *   • three merged members (the roll-up's count, never rows);
 *   • six actionable `track-1` members, the first five of which are the only
 *     SCHEDULED rows the box draws;
 *   • two actionable `track-2` members, authored AFTER them, so every one of
 *     `track-2`'s members is either merged or beyond the cap — its lane must
 *     still be drawn, with its label and NO rows, because the lane count comes
 *     from the wave's WHOLE membership;
 *   • one running `track-3` member, which EXTENDS the drawn rows (CR-CRU-096
 *     AC11a) rather than displacing a scheduled one.
 */
const CAPPED: QueueFixture[] = [
  member("CR-M-01", "COMPLETED", "track-1", 10),
  member("CR-M-02", "COMPLETED", "track-1", 20),
  member("CR-M-03", "COMPLETED", "track-2", 30),
  member("CR-P-01", "PENDING", "track-1", 40),
  member("CR-P-02", "PENDING", "track-1", 50),
  member("CR-P-03", "PENDING", "track-1", 60),
  member("CR-P-04", "PENDING", "track-1", 70),
  member("CR-P-05", "PENDING", "track-1", 80),
  member("CR-P-06", "PENDING", "track-1", 90),
  member("CR-P-07", "PENDING", "track-2", 100),
  member("CR-P-08", "PENDING", "track-2", 110),
  { ...member("CR-R-01", "IN_PROGRESS", "track-3", 120), planId: 41 },
];

const CAPPED_UNTRACKED: QueueFixture[] = untracked(CAPPED);

/** AC7's real SCOPE. A release spanning TWO waves whose two declared tracks
 *  both sit in wave 1 — wave 2's members declare none. §S2 scopes the LANES to
 *  one wave's membership (`box.entries`) while the table's `track` column is
 *  `roadmapTableColumns` over the whole focused-release membership, so this is
 *  the membership on which the two scopes give different answers. */
const SECOND_WAVE = "2";

const TWO_WAVE_PROPOSAL: ProposalFixture = { ...PROPOSED_040, waves: [WAVE, SECOND_WAVE] };

const TRACKS_IN_ONE_WAVE: QueueFixture[] = [
  ...TWO_TRACKS,
  { ...member("CR-W2-01", "PENDING", undefined, 50), wave: SECOND_WAVE },
  { ...member("CR-W2-02", "PENDING", undefined, 60), wave: SECOND_WAVE },
];

/** CR-CRU-108 §S3/AC7 — declared tracks that are in the QUEUE but in NO
 *  focused-release wave: the two shipped `0.1.0` members, each given a lane id
 *  of its own. §S1 (68b5a0a) made the queue read publish the PROJECT's
 *  declared tracks over every entry it returns, so these rows are what makes
 *  the three scopes give three different answers over one mount —
 *  project: `track-1`, `track-7`, `track-9`; focused release: `track-1`;
 *  wave 1: `track-1`. Without them the project-level list and the release's
 *  coincide and no assertion can tell which one a renderer read. */
const FOREIGN_TRACK_MEMBERS: QueueFixture[] = SHIPPED_MEMBERS.map((entry, index) => ({
  ...entry,
  track: `track-${7 + index * 2}`,
}));

/** The focused two-wave proposal on ONE declared track: wave 1's members all
 *  report `track-1` and wave 2's report none. SINGLE-track to both of zone 2's
 *  scopes, MULTI-track to the project — which is the whole point. */
const ONE_TRACK_IN_ONE_WAVE: QueueFixture[] = [
  member("CR-T-01", "PENDING", "track-1", 10),
  member("CR-T-03", "PENDING", "track-1", 30),
  { ...member("CR-W2-01", "PENDING", undefined, 50), wave: SECOND_WAVE },
  { ...member("CR-W2-02", "PENDING", undefined, 60), wave: SECOND_WAVE },
];

/** `queueOf` with the shipped leg carrying tracks of its own. */
const queueWithForeignTracks = (members: QueueFixture[]): QueueFixture[] => [
  ...FOREIGN_TRACK_MEMBERS,
  ...members,
];

/** The MEASURED room every wave box here is drawn in (the harness's box
 *  model, `installLayout` below). A box draws the rows that room holds, dealt
 *  evenly across its lanes, never a fixed five — so the expectations below
 *  are derived from the fixture and this room rather than copied off a
 *  render. 272px holds `CAPPED`'s three lanes with five scheduled rows and its
 *  runner (270px; a sixth scheduled row would make 294px), and its untracked
 *  twin's eight unlaned rows (266px; a ninth would make 290px). */
const ROOM: WaveRoomLayout = { ...GENEROUS_WAVE_ROOM, room: 272 };

const queueOf = (members: QueueFixture[]): QueueFixture[] => [...SHIPPED_MEMBERS, ...members];

// ── Fixture-side derivations (AC3: the expectation is read from the DATA) ───

/** The distinct declared tracks of a membership, in FIRST-APPEARANCE order —
 *  the same rule `roadmapTableColumns` already applies to the table's `track`
 *  column (`distinctLabels` in public/app-logic.mjs), which §S2 names
 *  as the lanes' one derivation. Duplicated here on the FIXTURE side on
 *  purpose: a test that imported production's derivation could not catch
 *  production deriving it wrongly.
 *
 *  Named `fixtureTracks`, NOT `declaredTracks`: the server exports a
 *  `declaredTracks` (src/store.ts) that answers the PROJECT-level published
 *  list SORTED, and this is the browser-side, first-appearance-order copy over
 *  ONE membership. Sharing the name would read as the same fact twice. */
const fixtureTracks = (members: QueueFixture[]): string[] => {
  const seen = new Set<string>();
  for (const entry of members) {
    const raw = entry.track;
    if (typeof raw !== "string") continue;
    const text = raw.trim();
    if (text !== "") seen.add(text);
  }
  return [...seen];
};

/** Design §7 — "Track lanes + table column | drawn when | > 1 track reported".
 *  One rule, applied to the fixture, so every lane-count expectation below is
 *  the same expression over different data. */
const expectedLaneCount = (members: QueueFixture[]): number => {
  const tracks = fixtureTracks(members);
  return tracks.length > 1 ? tracks.length : 0;
};

const mergedCount = (members: QueueFixture[]): number =>
  members.filter(
    (entry) => entry.status === "COMPLETED" || entry.status === "COMPLETED_UNTRACKED",
  ).length;

/** The lanes a ONE-wave membership draws: its declared tracks when it has more
 *  than one, none otherwise (the fixtures below never rely on a single-track
 *  wave in a multi-track project for a row count). */
const laneTracksOf = (members: QueueFixture[]): string[] =>
  expectedLaneCount(members) > 0 ? fixtureTracks(members) : [];

/**
 * The EVEN DEAL, applied to the fixture in `ROOM` — the oracle every row
 * expectation below is read from. Every running member is drawn and uses
 * room; each lane (and, last, the untracked bucket) holding a scheduled
 * member draws its head; then rows go round-robin over those buckets, each in
 * published order, while the box still fits: its head (header, plus the
 * roll-up when anything is merged), the reserved pointer slot, each lane at
 * least its label's height, every row one pitch.
 */
function dealtMembers(members: QueueFixture[]): { drawn: QueueFixture[]; hidden: number } {
  const lanes = laneTracksOf(members);
  const UNTRACKED = "";
  const bucketOf = (entry: QueueFixture): string =>
    entry.track !== undefined && lanes.includes(entry.track) ? entry.track : UNTRACKED;
  const keys = [...lanes, UNTRACKED];
  const queued = new Map<string, QueueFixture[]>(keys.map((key) => [key, []]));
  const counts = new Map<string, number>(keys.map((key) => [key, 0]));
  const drawn = new Set<QueueFixture>();
  const take = (key: string, entry: QueueFixture): void => {
    drawn.add(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (const entry of members) {
    if (entry.status === "IN_PROGRESS") take(bucketOf(entry), entry);
    else if (entry.status === "PENDING") queued.get(bucketOf(entry))?.push(entry);
  }
  const height = (): number =>
    waveBoxHeight(ROOM, {
      rollup: mergedCount(members) > 0,
      lanes: lanes.map((track) => counts.get(track) ?? 0),
      rows: counts.get(UNTRACKED) ?? 0,
    });
  const served = keys.filter((key) => (queued.get(key) ?? []).length > 0);
  for (const key of served) take(key, (queued.get(key) ?? [])[0] as QueueFixture);
  let dealt = served.length;
  dealing: for (let round = 1; ; round += 1) {
    let any = false;
    for (const key of served) {
      const next = (queued.get(key) ?? [])[round];
      if (next === undefined) continue;
      take(key, next);
      if (height() > ROOM.room) {
        drawn.delete(next);
        break dealing;
      }
      dealt += 1;
      any = true;
    }
    if (!any) break;
  }
  const scheduled = members.filter((entry) => entry.status === "PENDING").length;
  return { drawn: members.filter((entry) => drawn.has(entry)), hidden: scheduled - dealt };
}

/** The members the box DRAWS as rows, in the published order. */
const drawnMembers = (members: QueueFixture[]): QueueFixture[] => dealtMembers(members).drawn;

/** The scheduled members the box could not deal — what `+N more` states. */
const hiddenCount = (members: QueueFixture[]): number => dealtMembers(members).hidden;

// ── Harness (tests/integration/roadmap-wave-header.test.ts, verbatim) ───────────────────

interface MountOpts {
  key?: string;
  releases?: ReleaseFixture[];
  proposals?: ProposalFixture[];
  queue?: QueueFixture[];
  plans?: PlanFixture[];
}

/** happy-dom runs no layout engine, so the strip would measure a zero track
 *  and render a zero-gate window — and zone 2 reads its focus from the strip's
 *  own sequence. The box model is supplied exactly as the sibling suites
 *  supply it. */
const TRACK_W = 800;
const PITCH = 100;

function rect(left: number, width: number): DOMRect {
  const box = {
    x: left,
    y: 0,
    left,
    right: left + width,
    top: 0,
    bottom: 0,
    width,
    height: 0,
    toJSON: () => box,
  };
  return box as unknown as DOMRect;
}

function installLayout(): void {
  const proto = globalThis.Element.prototype as unknown as {
    getBoundingClientRect: (this: Element) => DOMRect;
  };
  proto.getBoundingClientRect = function measured(this: Element): DOMRect {
    const zone2 = waveRoomRect(this, ROOM);
    if (zone2 !== null) return zone2;
    const testid = this.getAttribute("data-testid") ?? "";
    if (testid === "roadmap-strip-track") return rect(0, TRACK_W);
    if (testid === "roadmap-strip-ruler") return rect(0, PITCH);
    return rect(0, 0);
  };
}

let cacheBust = 0;

async function mountApp(opts: MountOpts = {}): Promise<void> {
  const key = opts.key ?? "track-lanes-key";
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  await GlobalRegistrator.register({ url: `http://localhost/p/${key}/roadmap` });
  document.body.innerHTML = '<div id="app"></div>';
  installLayout();

  const okResponse = (body: unknown): Response =>
    ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }) as
      unknown as Response;

  const scriptedFetch = async (url: string): Promise<Response> => {
    // Order matters: `/release-proposals` must not be swallowed by `/releases`.
    if (/\/api\/v2\/projects\/[^/?]+\/release-proposals/.test(url)) {
      const proposals = opts.proposals ?? [PROPOSED_040];
      return okResponse({ ok: true, proposals, totalCount: proposals.length });
    }
    if (/\/api\/v2\/projects\/[^/?]+\/releases/.test(url)) {
      return okResponse({ ok: true, releases: opts.releases ?? [SHIPPED_010] });
    }
    if (/\/api\/v2\/projects\/[^/?]+\/queue/.test(url)) {
      return okResponse({ ok: true, entries: opts.queue ?? queueOf(TWO_TRACKS) });
    }
    if (/\/api\/v2\/projects\/[^/?]+\/plans/.test(url)) {
      return okResponse({ ok: true, plans: opts.plans ?? [] });
    }
    if (/\/api\/v2\/plans(?:\?|$)/.test(url)) return okResponse({ ok: true, plans: [] });
    if (url.includes("/api/v2/projects")) {
      return okResponse({
        ok: true,
        projects: [
          {
            key,
            name: key,
            type: "backend",
            agentsOnline: 0,
            agentsTotal: 0,
            active: true,
            lastActivity: Date.now(),
          },
        ],
      });
    }
    if (url.includes("/api/v2/agents")) return okResponse({ ok: true, agents: [] });
    if (url.includes("/api/v2/events")) return okResponse({ ok: true, events: [] });
    if (url.includes("/api/v2/health")) {
      return okResponse({ ok: true, version: "2.0.0-test", counts: { events: 0 } });
    }
    throw new Error(`roadmap-track-lanes.test.ts mountApp: unexpected fetch url ${url}`);
  };
  const scriptedGlobals = globalThis as unknown as { fetch: typeof fetch };
  scriptedGlobals.fetch = scriptedFetch as unknown as typeof fetch;

  (0, eval)(VAN_SRC);
  (0, eval)(VAN_X_SRC);

  // Dynamic import is REQUIRED, not a style choice: the specifier carries a
  // per-mount cache-bust query so each test re-evaluates app-logic.mjs into a
  // fresh happy-dom global (house harness pattern).
  cacheBust += 1;
  await import(`${APP_LOGIC_PATH}?roadmapTrackLanes=${cacheBust}`);

  (0, eval)(APP_JS_SRC);

  await settle();
}

/** Real timers, deliberately: the subject is the production shell driving its
 *  own fetch chain and van.js's real reactive scheduler. */
async function settle(ticks = 8): Promise<void> {
  await settleDom({ ticks });
}

afterEach(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

// ── DOM readers ────────────────────────────────────────────────────────────
//
// The three ids this CR mints, named once.

const LANES_SEL = '[data-testid="roadmap-wave-lanes"]';
const LANE_SEL = '[data-testid="roadmap-wave-lane"]';
const LANE_LABEL_SEL = '[data-testid="roadmap-wave-lane-label"]';
const NODE_SEL = '[data-testid="roadmap-node"]';

const all = (selector: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(selector));

function flow(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="roadmap-flow"]');
  if (el === null) throw new Error('no [data-testid="roadmap-flow"] rendered');
  return el;
}

const waveEls = (): HTMLElement[] => all('[data-testid="roadmap-wave"]');
const waveNames = (): string[] => waveEls().map((w) => w.getAttribute("data-wave") ?? "");

function waveEl(wave: string): HTMLElement {
  const box = waveEls().find((w) => w.getAttribute("data-wave") === wave);
  if (box === undefined) {
    throw new Error(
      `no wave container rendered for wave ${wave} (have: ${waveNames().join(", ")})`,
    );
  }
  return box;
}

const norm = (text: string | null | undefined): string =>
  (text ?? "").replace(/\s+/g, " ").trim();

function headerEl(wave: string): HTMLElement {
  const header = waveEl(wave).querySelector<HTMLElement>('[data-testid="roadmap-wave-header"]');
  if (header === null) {
    throw new Error(`wave ${wave} renders no [data-testid="roadmap-wave-header"]`);
  }
  return header;
}

const headerText = (wave: string): string => norm(headerEl(wave).textContent).toLowerCase();

const boxText = (wave: string): string => norm(waveEl(wave).textContent).toLowerCase();

function countText(wave: string): string {
  const el = headerEl(wave).querySelector<HTMLElement>('[data-testid="roadmap-wave-count"]');
  if (el === null) {
    throw new Error(`wave ${wave}'s header renders no [data-testid="roadmap-wave-count"]`);
  }
  return norm(el.textContent);
}

const rollupText = (wave: string): string | null => {
  const el = waveEl(wave).querySelector<HTMLElement>('[data-testid="roadmap-wave-rollup"]');
  return el === null ? null : norm(el.textContent);
};

const moreText = (wave: string): string | null => {
  const el = waveEl(wave).querySelector<HTMLElement>('[data-testid="roadmap-wave-more"]');
  return el === null ? null : norm(el.textContent);
};

const moreEl = (wave: string): HTMLElement | null =>
  waveEl(wave).querySelector<HTMLElement>('[data-testid="roadmap-wave-more"]');

const nodeEls = (wave: string): HTMLElement[] =>
  Array.from(waveEl(wave).querySelectorAll<HTMLElement>(NODE_SEL));

const nodeCrs = (wave: string): string[] =>
  nodeEls(wave).map((n) => n.getAttribute("data-cr") ?? "");

function nodeEl(wave: string, cr: string): HTMLElement {
  const node = nodeEls(wave).find((n) => n.getAttribute("data-cr") === cr);
  if (node === undefined) {
    throw new Error(`wave ${wave} renders no node for ${cr} (have: ${nodeCrs(wave).join(", ")})`);
  }
  return node;
}

// ── The lane chrome this CR mints ──────────────────────────────────────────

const lanesEl = (wave: string): HTMLElement | null =>
  waveEl(wave).querySelector<HTMLElement>(LANES_SEL);

function lanesElOrThrow(wave: string): HTMLElement {
  const el = lanesEl(wave);
  if (el === null) {
    throw new Error(
      `wave ${wave} renders no ${LANES_SEL} lane container (box text: ${boxText(wave)})`,
    );
  }
  return el;
}

const laneEls = (wave: string): HTMLElement[] =>
  Array.from(waveEl(wave).querySelectorAll<HTMLElement>(LANE_SEL));

const laneLabelEls = (wave: string): HTMLElement[] =>
  Array.from(waveEl(wave).querySelectorAll<HTMLElement>(LANE_LABEL_SEL));

const laneTracks = (wave: string): string[] =>
  laneEls(wave).map((lane) => lane.getAttribute("data-track") ?? "");

const laneLabelTracks = (wave: string): string[] =>
  laneLabelEls(wave).map((label) => label.getAttribute("data-track") ?? "");

const laneLabelTexts = (wave: string): string[] => laneLabelEls(wave).map((l) => norm(l.textContent));

/** The track a FIXTURE entry declares, narrowed to the `string` a lane's
 *  `data-track` is compared against. A fixture that declares none is a broken
 *  fixture, not a passing null branch: the entry is named and the test fails
 *  loudly rather than asserting that "no lane holds it" is correct. */
const declaredTrackOf = (entry: QueueFixture): string => {
  const track = entry.track;
  if (track === undefined) {
    throw new Error(
      `fixture ${entry.cr} declares no track — it cannot assert a lane's data-track`,
    );
  }
  return track;
};

/** AC5's partition, read the only way that can fail for the reason it claims:
 *  how many lanes CONTAIN this node. `0` is an unlaned node, `2` is a node
 *  drawn twice or drawn inside nested lanes; the criterion is exactly `1`. */
const lanesContaining = (wave: string, node: HTMLElement): HTMLElement[] =>
  laneEls(wave).filter((lane) => lane.contains(node));

const laneNodeCrs = (wave: string, track: string): string[] => {
  const lane = laneEls(wave).find((l) => l.getAttribute("data-track") === track);
  if (lane === undefined) {
    throw new Error(`wave ${wave} renders no lane for track ${track} (have: ${laneTracks(wave).join(", ")})`);
  }
  return Array.from(lane.querySelectorAll<HTMLElement>(NODE_SEL)).map(
    (n) => n.getAttribute("data-cr") ?? "",
  );
};

/** AC8 — the track count the HEADER states, in words, as the design's third
 *  segment. Read out of the header's text rather than off a nested tag, for
 *  the same reason the sibling suite reads `· active` that way. The segment is
 *  the last thing in the identity phrase and the membership count is the next
 *  SPAN, so the header's `textContent` runs the two together (`2 tracks20`) —
 *  the tail guard rejects a longer WORD (`trackside`) without demanding the
 *  whitespace no markup puts between two adjacent spans. */
const headerTrackCount = (wave: string): number | null => {
  const match = /·\s*(\d+)\s+tracks?(?![a-z])/.exec(headerText(wave));
  return match === null ? null : Number(match[1]);
};

/** AC7 — the table's `track` column, the one this CR must NOT add a second
 *  rule for (`roadmapTableColumns` in public/app-logic.mjs). */
const tableHasTrackColumn = (): boolean =>
  document.querySelector('[data-testid="roadmap-table-head"] [data-column="track"]') !== null;

// ── AC1 — N reported tracks draw N lanes, and every CR sits in its own ──────

describe("CR-CRU-085 AC1 — a wave draws one lane per REPORTED track, and each CR node sits in the lane of its own track", () => {
  test("two interleaved tracks draw the fixture's two lanes, each holding exactly its own track's nodes", async () => {
    await mountApp({ queue: queueOf(TWO_TRACKS) });

    // Non-vacuity: the focus really is the proposal whose wave this is.
    expect(flow().getAttribute("data-version")).toBe("0.4.0");
    expect(waveNames()).toEqual([WAVE]);

    const tracks = fixtureTracks(TWO_TRACKS);
    expect(laneTracks(WAVE)).toEqual(tracks);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(TWO_TRACKS));

    // Every member is inside the cap here, so every one of them is drawn —
    // and each is inside the lane its OWN row declared, not the lane its
    // position would imply (the fixture interleaves the two tracks).
    for (const entry of TWO_TRACKS) {
      const holders = lanesContaining(WAVE, nodeEl(WAVE, entry.cr));
      expect(holders.map((lane) => lane.getAttribute("data-track"))).toEqual([
        declaredTrackOf(entry),
      ]);
    }

    for (const track of tracks) {
      expect(laneNodeCrs(WAVE, track)).toEqual(
        TWO_TRACKS.filter((entry) => entry.track === track).map((entry) => entry.cr),
      );
    }
  });

  test("three reported tracks draw three lanes, labelled with the declared track ids in the order they are first reported", async () => {
    await mountApp({ queue: queueOf(THREE_TRACKS) });

    const tracks = fixtureTracks(THREE_TRACKS);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(THREE_TRACKS));
    expect(laneTracks(WAVE)).toEqual(tracks);

    // The lane says WHICH track it is in words — §S8's greyscale invariant:
    // position in the grid is never the only channel.
    expect(laneLabelTexts(WAVE)).toEqual(tracks);

    for (const entry of THREE_TRACKS) {
      const holders = lanesContaining(WAVE, nodeEl(WAVE, entry.cr));
      expect(holders.map((lane) => lane.getAttribute("data-track"))).toEqual([
        declaredTrackOf(entry),
      ]);
    }
  });
});

// ── AC2 / §S3 — one track, or none, renders NOTHING, and nothing is wrong ───

describe("CR-CRU-085 AC2/§S3 — a single track and no track data are not error states: they draw no lane chrome at all", () => {
  test("a wave whose members all declare the SAME track draws no lane container, no lane and no lane label — while the same membership on two tracks draws both lanes", async () => {
    await mountApp({ queue: queueOf(ONE_TRACK) });

    // Non-vacuity: the members ARE reporting a track, and the wave IS drawn
    // with all of them — so the absence below is the CONDITION's answer, not
    // an empty render.
    expect(fixtureTracks(ONE_TRACK)).toEqual(["track-1"]);
    expect(nodeCrs(WAVE)).toEqual(ONE_TRACK.map((entry) => entry.cr));

    expect(lanesEl(WAVE)).toBeNull();
    expect(laneEls(WAVE)).toEqual([]);
    expect(laneLabelEls(WAVE)).toEqual([]);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(ONE_TRACK));

    // The SAME assertion, the same membership, one datum changed: two declared
    // tracks. Without this arm the absence above passes against a production
    // that can never draw a lane for anything.
    await mountApp({ queue: queueOf(TWO_TRACKS) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(TWO_TRACKS));
    expect(lanesEl(WAVE)).not.toBeNull();
  });

  test("a wave whose members declare NO track draws no lanes and states no error, warning or empty state anywhere in the box", async () => {
    await mountApp({ queue: queueOf(NO_TRACKS) });

    expect(fixtureTracks(NO_TRACKS)).toEqual([]);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(NO_TRACKS));
    expect(lanesEl(WAVE)).toBeNull();

    // The box draws its work as usual — the trackless case is the NORMAL case.
    expect(nodeCrs(WAVE)).toEqual(NO_TRACKS.map((entry) => entry.cr));

    // §S3 — no message stands in for the missing chrome, in the box or under
    // it: no empty state, no error node, and no word saying something is
    // wrong or absent.
    expect(waveEl(WAVE).querySelector('[data-testid="roadmap-empty"]')).toBeNull();
    expect(waveEl(WAVE).querySelector('[class*="error"], [class*="warn"]')).toBeNull();
    expect(boxText(WAVE)).not.toMatch(/error|warning|invalid|unknown|not declared|no track/);

    // Non-vacuity arm — the same fixture with tracks declared draws lanes,
    // and still says nothing is wrong.
    await mountApp({ queue: queueOf(TWO_TRACKS) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(TWO_TRACKS));
    expect(boxText(WAVE)).not.toMatch(/error|warning|invalid|unknown|not declared|no track/);
  });
});

// ── AC3 — the lane count is READ FROM THE DATA, never asserted as a literal ─

describe("CR-CRU-085 AC3 — the lane count is derived from the fixture, so the single-track case and the multi-track case are one assertion", () => {
  test("zero, one, two and three declared tracks each render exactly `> 1 ? distinct tracks : 0` lanes, under the identical assertion", async () => {
    const fixtures: { what: string; members: QueueFixture[] }[] = [
      { what: "no track data", members: NO_TRACKS },
      { what: "one declared track", members: ONE_TRACK },
      { what: "two declared tracks", members: TWO_TRACKS },
      { what: "three declared tracks", members: THREE_TRACKS },
    ];

    // The fixtures really do span the four cases — otherwise the loop below
    // could assert the same thing four times.
    expect(fixtures.map((f) => fixtureTracks(f.members).length)).toEqual([0, 1, 2, 3]);

    for (const { what, members } of fixtures) {
      await mountApp({ queue: queueOf(members) });
      const expected = expectedLaneCount(members);
      expect({ what, lanes: laneTracks(WAVE).length }).toEqual({ what, lanes: expected });
      expect(laneLabelEls(WAVE).length).toBe(expected);
      expect(lanesEl(WAVE) === null).toBe(expected === 0);
    }
  });
});

// ── AC4 — the CONTAINER's drawing rules are CR-078's and CR-096's, untouched ─

describe("lanes change none of the container's drawing rules: the whole-membership count, the roll-up and the single wave-level `+N more`; the rows are the room's even deal", () => {
  test("a laned wave states its whole membership, rolls up its merged work once, draws the rows its room deals evenly across its lanes and one wave-level `+N more`", async () => {
    await mountApp({ queue: queueOf(CAPPED_UNTRACKED) });

    // What the unlaned box draws for this membership in the same room — the
    // baseline for the facts lanes do not change.
    const baseline = {
      count: countText(WAVE),
      rollup: rollupText(WAVE),
      more: moreText(WAVE),
      nodes: nodeCrs(WAVE),
    };
    expect(baseline.count).toBe(String(CAPPED.length));
    expect(baseline.rollup).toBe(`${mergedCount(CAPPED)} merged ✓ · awaiting the tag`);
    expect(baseline.more).toBe(`+${hiddenCount(CAPPED_UNTRACKED)} more — see the table below`);
    expect(baseline.nodes).toEqual(drawnMembers(CAPPED_UNTRACKED).map((entry) => entry.cr));
    // Unlaned, the room holds the runner and seven scheduled rows: one left.
    expect(baseline.nodes).toEqual([
      "CR-P-01", "CR-P-02", "CR-P-03", "CR-P-04", "CR-P-05", "CR-P-06", "CR-P-07", "CR-R-01",
    ]);
    expect(baseline.more).toBe("+1 more — see the table below");
    expect(laneEls(WAVE)).toEqual([]);

    await mountApp({ queue: queueOf(CAPPED) });

    // Lanes really are drawn for this fixture — so what follows is the laned
    // box's answer, not the unlaned one measured twice.
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(CAPPED));

    // The drawing rules lanes do not change: the count is the WHOLE
    // membership (not the drawn rows, not the actionable remainder); the
    // roll-up is stated ONCE; and there is exactly ONE `+N more`, at wave
    // level — never one per lane. The rows are the laned box's own deal: its
    // lane chrome costs room, and every served lane draws its head first.
    expect(countText(WAVE)).toBe(baseline.count);
    expect(rollupText(WAVE)).toBe(baseline.rollup);
    expect(waveEl(WAVE).querySelectorAll('[data-testid="roadmap-wave-rollup"]').length).toBe(1);
    expect(moreText(WAVE)).toBe(`+${hiddenCount(CAPPED)} more — see the table below`);
    expect(moreText(WAVE)).toBe("+3 more — see the table below");
    expect(waveEl(WAVE).querySelectorAll('[data-testid="roadmap-wave-more"]').length).toBe(1);
    expect(nodeCrs(WAVE).slice().sort()).toEqual(
      drawnMembers(CAPPED).map((entry) => entry.cr).sort(),
    );
    expect(nodeCrs(WAVE).slice().sort()).toEqual(
      ["CR-P-01", "CR-P-02", "CR-P-03", "CR-P-07", "CR-P-08", "CR-R-01"].sort(),
    );

    // …and no `+N more` hid inside a lane, which is how a per-lane pointer
    // would smuggle a second remainder in.
    for (const lane of laneEls(WAVE)) {
      expect(lane.querySelector('[data-testid="roadmap-wave-more"]')).toBeNull();
      expect(lane.querySelector('[data-testid="roadmap-wave-rollup"]')).toBeNull();
    }
  });
});

// ── AC5 — laning is a PARTITION, in the design's grid form ──────────────────

describe("CR-CRU-085 AC5 — every node in a laned wave belongs to exactly one lane, and the lanes are the container's `label cell · row` sibling pairs", () => {
  test("each rendered node is a descendant of exactly ONE lane, and the container's children are one label cell followed by one row cell per track", async () => {
    await mountApp({ queue: queueOf(CAPPED) });

    const tracks = fixtureTracks(CAPPED);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(CAPPED));

    // The partition: exactly one, never zero (a node drawn outside the lanes)
    // and never two (nested lanes, or a node drawn twice).
    const nodes = nodeEls(WAVE);
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) {
      expect(lanesContaining(WAVE, node).length).toBe(1);
    }

    // Design §4's grid: `div.lbl` and the row cell are SIBLINGS under
    // `div.lanes`, label first, one pair per track — a wrapper per lane would
    // not be the two-column grid the design specifies.
    const children = Array.from(lanesElOrThrow(WAVE).children) as HTMLElement[];
    expect(children.map((child) => child.getAttribute("data-testid"))).toEqual(
      tracks.flatMap(() => ["roadmap-wave-lane-label", "roadmap-wave-lane"]),
    );
    expect(children.map((child) => child.getAttribute("data-track"))).toEqual(
      tracks.flatMap((track) => [track, track]),
    );
    expect(laneLabelTracks(WAVE)).toEqual(tracks);
    expect(laneLabelTexts(WAVE)).toEqual(tracks);
  });

  test("the laned wave's node count and its `+N more` are its own even deal in the measured room, and each lane holds its own track's dealt rows in the published order", async () => {
    await mountApp({ queue: queueOf(CAPPED) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(CAPPED));

    // The lanes PARTITION the rows the box deals: every served lane draws its
    // head, then the deal goes round-robin while the box fits its room.
    const dealt = drawnMembers(CAPPED).map((entry) => entry.cr);
    expect(nodeCrs(WAVE).length).toBe(dealt.length);
    expect(nodeCrs(WAVE).slice().sort()).toEqual(dealt.slice().sort());
    expect(moreText(WAVE)).toBe(`+${hiddenCount(CAPPED)} more — see the table below`);

    // Every drawn row appears in exactly one lane, and the lanes' contents
    // union back to the whole drawn set in the queue's published order.
    const drawn = new Set(dealt);
    for (const track of fixtureTracks(CAPPED)) {
      expect(laneNodeCrs(WAVE, track)).toEqual(
        CAPPED.filter((entry) => entry.track === track && drawn.has(entry.cr)).map(
          (entry) => entry.cr,
        ),
      );
    }
  });
});

// ── AC6 — with the chrome absent, CR-078's render is reproduced exactly ─────

describe("CR-CRU-085 AC6 — removing the track data reproduces the pre-lane render exactly", () => {
  test("the untracked fixture draws the same nodes, in the published order, as siblings of the `+N more` pointer under one parent and with no lane chrome — while the tracked fixture draws the same node set inside lanes", async () => {
    await mountApp({ queue: queueOf(CAPPED_UNTRACKED) });

    // CR-078/CR-096's structure: the rows and the pointer are siblings in the
    // wave's body, and nothing stands between a node and that body.
    const nodes = nodeEls(WAVE);
    expect(nodeCrs(WAVE)).toEqual(drawnMembers(CAPPED_UNTRACKED).map((entry) => entry.cr));
    const parents = new Set(nodes.map((node) => node.parentElement));
    expect(parents.size).toBe(1);
    const body = [...parents][0];
    expect(body).not.toBeNull();
    const pointer = moreEl(WAVE);
    expect(pointer).not.toBeNull();
    expect(pointer?.parentElement).toBe(body as HTMLElement);

    // …and no lane chrome exists to be reproduced.
    expect(lanesEl(WAVE)).toBeNull();
    expect(laneEls(WAVE)).toEqual([]);
    expect(laneLabelEls(WAVE)).toEqual([]);
    expect(headerText(WAVE)).toBe(`wave ${WAVE} · active${countText(WAVE)}`);

    // Non-vacuity — the ONLY difference is the track data: the same
    // membership with tracks declared draws lanes, and the rows its laned
    // deal gives in the same room.
    await mountApp({ queue: queueOf(CAPPED) });
    expect(lanesEl(WAVE)).not.toBeNull();
    expect(nodeCrs(WAVE).slice().sort()).toEqual(
      drawnMembers(CAPPED).map((entry) => entry.cr).sort(),
    );
  });
});

// ── AC7 — lanes and the table's `track` column are ONE condition ────────────

describe("CR-CRU-085 AC7 — the lanes and the table's `track` column appear and disappear together, from the one derivation", () => {
  test("multi-track data draws both the lanes and the table's `track` column; the same membership on one track draws neither", async () => {
    await mountApp({ queue: queueOf(TWO_TRACKS) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(TWO_TRACKS));
    expect(tableHasTrackColumn()).toBe(true);

    await mountApp({ queue: queueOf(ONE_TRACK) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(ONE_TRACK));
    expect(tableHasTrackColumn()).toBe(false);

    await mountApp({ queue: queueOf(NO_TRACKS) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(NO_TRACKS));
    expect(tableHasTrackColumn()).toBe(false);
  });

  // §S2 is why "together" is a statement about the DERIVATION and not about
  // every box on the page: the lanes are scoped to ONE wave's membership
  // (`box.entries`) and the table's `track` column to the whole focused
  // release's (`roadmapTableColumns`). Both read the same declared `track`
  // through the same rule, so neither can report a track the other does not
  // know — but a release whose tracks all sit in one wave draws the column
  // once and the lanes in that wave only, and the wave beside it stays
  // CR-CRU-078's flat list. Nothing pinned that, and AC7's wording ("appear
  // and disappear together") reads stricter than the behaviour §S2 mandates.
  test("a release whose two tracks both sit in ONE wave shows the table's `track` column, lanes that wave, and leaves the other wave unlaned (§S2's per-wave scope)", async () => {
    await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue: queueOf(TRACKS_IN_ONE_WAVE) });

    // Non-vacuity: the focus is the two-wave proposal and BOTH its waves draw.
    expect(flow().getAttribute("data-version")).toBe("0.4.0");
    expect(waveNames()).toEqual([WAVE, SECOND_WAVE]);

    // The whole release reports two tracks, so the table states the column.
    expect(tableHasTrackColumn()).toBe(true);

    // Wave 1 holds both of them and draws both lanes; wave 2 reports none and
    // draws no lane, no label and no track segment in its header.
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(TWO_TRACKS));
    expect(laneEls(SECOND_WAVE).length).toBe(0);
    expect(laneLabelEls(SECOND_WAVE)).toEqual([]);
    expect(headerTrackCount(SECOND_WAVE)).toBeNull();

    // And wave 2 still DREW its members — the absence above is the track
    // scope's answer, not an empty box.
    expect(nodeCrs(SECOND_WAVE)).toEqual(["CR-W2-01", "CR-W2-02"]);
  });
});

// ── CR-CRU-108 §S3/AC7 — the two scopes survive the published-list cutover ──
//
// STATUS — declared PASS-ON-ARRIVAL guard. CR-CRU-085 shipped both scopes and
// the test above pins the multi-wave/one-wave shape; what NOTHING pinned is
// which SET each scope reads. §S1 (68b5a0a) published a PROJECT-level `tracks`
// list on the queue read and §S2 (c555faa) made the fleet consume it, so there
// is now a third, WIDER answer sitting in the very payload zone 2 renders
// from — and the CR's own non-goals forbid either of zone 2's derivations from
// being replaced by it ("the scopes are deliberate").
//
// WHY IT IS NOT A TAUTOLOGY: in every fixture above, the project's declared
// tracks and the focused release's are the SAME list, so a renderer swapped
// onto the project-level list would keep them all green. This mount breaks
// that tie — the shipped `0.1.0` leg declares `track-7` and `track-9`, which
// are in the queue read and in no wave of the focused proposal. It therefore
// FAILS the moment the table's column stops being `roadmapTableColumns` over
// the focused RELEASE's membership (CR-CRU-078 AC12), or a wave's lanes stop
// being `distinctLabels` over THAT WAVE's membership (CR-CRU-085 §S2), and
// starts being the published project list instead.
describe("CR-CRU-108 §S3/AC7 — the table's column and the wave's lanes keep their scopes against the project-level published list", () => {
  // SUPERSEDED (cycle 1028). This case used to pin that a release declaring
  // ONE track drew no column and no lanes although its queue declared three.
  // The queue now decides: three declared tracks make the PROJECT multi-track,
  // so the single-track wave draws its one lane and the table states its
  // `track` column. What still holds is a lane's SCOPE — a wave lanes only the
  // tracks its own members declare, so `track-7`/`track-9` appear nowhere in
  // zone 2. The solo twin below keeps the old guarantee for a project whose
  // queue declares one track.
  test("a release whose members declare ONE track, read from a queue declaring three, lanes its single-track wave and shows the column, and never draws the queue's other two tracks", async () => {
    const queue = queueWithForeignTracks(ONE_TRACK_IN_ONE_WAVE);

    // Non-vacuity, stated as data: over the WHOLE read the fixture declares
    // three lanes; the focused release declares exactly one.
    expect(fixtureTracks(queue)).toEqual(["track-7", "track-9", "track-1"]);
    expect(fixtureTracks(ONE_TRACK_IN_ONE_WAVE)).toEqual(["track-1"]);

    await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue });

    // The focused release is the two-wave proposal and BOTH waves drew.
    expect(flow().getAttribute("data-version")).toBe("0.4.0");
    expect(waveNames()).toEqual([WAVE, SECOND_WAVE]);

    // The project is multi-track, so the table states the column.
    expect(tableHasTrackColumn()).toBe(true);

    // Wave 1 draws ONE lane, labelled with its own track, holding its rows,
    // and its header states `· 1 track`.
    expect(laneTracks(WAVE)).toEqual(["track-1"]);
    expect(laneLabelTexts(WAVE)).toEqual(["track-1"]);
    expect(laneNodeCrs(WAVE, "track-1")).toEqual(["CR-T-01", "CR-T-03"]);
    expect(headerTrackCount(WAVE)).toBe(1);

    // Wave 2's members declare no track: no lane and no track count.
    expect(lanesEl(SECOND_WAVE)).toBeNull();
    expect(headerTrackCount(SECOND_WAVE)).toBeNull();

    // The other release's tracks appear nowhere in zone 2's chrome.
    expect(laneTracks(WAVE)).not.toContain("track-7");
    expect(laneTracks(WAVE)).not.toContain("track-9");
    expect(boxText(WAVE)).not.toContain("track-7");
    expect(boxText(WAVE)).not.toContain("track-9");
    expect(boxText(SECOND_WAVE)).not.toContain("track-7");
    expect(boxText(SECOND_WAVE)).not.toContain("track-9");

    // Every member still drew, in its own wave.
    expect(nodeCrs(WAVE)).toEqual(["CR-T-01", "CR-T-03"]);
    expect(nodeCrs(SECOND_WAVE)).toEqual(["CR-W2-01", "CR-W2-02"]);
  });

  test("the solo twin: the same release read from a queue declaring only its one track draws no column, no lanes and no track count", async () => {
    const queue = queueOf(ONE_TRACK_IN_ONE_WAVE);
    expect(fixtureTracks(queue)).toEqual(["track-1"]);

    await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue });
    expect(waveNames()).toEqual([WAVE, SECOND_WAVE]);

    expect(tableHasTrackColumn()).toBe(false);
    expect(lanesEl(WAVE)).toBeNull();
    expect(lanesEl(SECOND_WAVE)).toBeNull();
    expect(laneLabelTexts(WAVE)).toEqual([]);
    expect(headerTrackCount(WAVE)).toBeNull();
    expect(headerTrackCount(SECOND_WAVE)).toBeNull();
    expect(all(NO_TRACK_SEL)).toEqual([]);
    expect(nodeCrs(WAVE)).toEqual(["CR-T-01", "CR-T-03"]);
    expect(nodeCrs(SECOND_WAVE)).toEqual(["CR-W2-01", "CR-W2-02"]);
  });

  test("the SAME foreign-track queue with TWO release tracks in wave 1 draws the column and exactly wave 1's two lanes — never the queue's other two", async () => {
    const queue = queueWithForeignTracks(TRACKS_IN_ONE_WAVE);

    // Four declared lanes in the read; two of them belong to the release.
    expect(fixtureTracks(queue)).toHaveLength(4);
    expect(fixtureTracks(TRACKS_IN_ONE_WAVE)).toEqual(fixtureTracks(TWO_TRACKS));

    await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue });

    // The release reports two tracks, so the column is stated — the same
    // fixture as the arm above differing ONLY in the members' track data,
    // which is what makes that arm's `false` a measurement.
    expect(tableHasTrackColumn()).toBe(true);

    // Wave 1 draws exactly ITS two lanes: not one per project track, and not
    // one per release track spread across the waves.
    expect(laneTracks(WAVE)).toEqual(fixtureTracks(TWO_TRACKS));
    expect(laneTracks(WAVE)).not.toContain("track-7");
    expect(laneTracks(WAVE)).not.toContain("track-9");
    expect(headerTrackCount(WAVE)).toBe(fixtureTracks(TWO_TRACKS).length);

    // Wave 2 declares none and stays unlaned, whatever the project publishes.
    expect(laneEls(SECOND_WAVE)).toEqual([]);
    expect(headerTrackCount(SECOND_WAVE)).toBeNull();
    expect(nodeCrs(SECOND_WAVE)).toEqual(["CR-W2-01", "CR-W2-02"]);
  });
});

// ── AC8 — the laned header's third segment, in words ───────────────────────

// SUPERSEDED 2026-09-09 by CR-CRU-116 §S4 — the `· active` segment is dropped
// from the four expectations below. AC8's subject is the THIRD segment, the
// track count; the marker sat in these strings only because CR-CRU-096 AC1
// made every box of an in-flight release active, so it was always there to
// write down. §S4 makes activeness the wave's OWN work (a member IN_PROGRESS),
// and these fixtures declare none — they are track-shape boards. The marker is
// asserted where it belongs, in tests/integration/roadmap-wave-active-marker.test.ts.

describe("CR-CRU-085 AC8 — a laned wave's header states its track count in WORDS, as the design's third segment", () => {
  test("the header reads `Wave <n> · <k> tracks`, and the k it states is the number of lanes drawn for that same fixture", async () => {
    await mountApp({ queue: queueOf(TWO_TRACKS) });
    expect(headerText(WAVE)).toContain(`wave ${WAVE} · ${fixtureTracks(TWO_TRACKS).length} tracks`);
    expect(headerTrackCount(WAVE)).toBe(laneEls(WAVE).length);

    // The same header on a three-track fixture states three — one derivation,
    // read off the data, never a second one that could disagree with the
    // lanes it labels.
    await mountApp({ queue: queueOf(THREE_TRACKS) });
    expect(headerText(WAVE)).toContain(`wave ${WAVE} · ${fixtureTracks(THREE_TRACKS).length} tracks`);
    expect(headerTrackCount(WAVE)).toBe(laneEls(WAVE).length);
    expect(headerTrackCount(WAVE)).toBe(expectedLaneCount(THREE_TRACKS));

    // AC4 — the header's other facts are untouched: its identity and the WHOLE
    // membership count.
    expect(countText(WAVE)).toBe(String(THREE_TRACKS.length));
    expect(waveEl(WAVE).getAttribute("data-cr-count")).toBe(String(THREE_TRACKS.length));
  });

  test("a wave that draws no lanes carries no track segment at all, on one track or none — and still states its identity and its count", async () => {
    for (const members of [ONE_TRACK, NO_TRACKS]) {
      await mountApp({ queue: queueOf(members) });
      expect(laneEls(WAVE).length).toBe(expectedLaneCount(members));
      expect(headerTrackCount(WAVE)).toBeNull();
      expect(headerText(WAVE)).not.toMatch(/\btracks?\b/);
      // The identity phrase WHOLE, so "no track segment" is bounded rather than
      // merely unmatched: the header runs the label straight into the count
      // span, and nothing else sits between them.
      expect(headerText(WAVE)).toBe(`wave ${WAVE}${countText(WAVE)}`);
      expect(countText(WAVE)).toBe(String(members.length));
    }

    // Non-vacuity — the segment DOES appear when lanes are drawn, so the
    // absence above is the condition's answer and not a header that never
    // states tracks at all.
    await mountApp({ queue: queueOf(TWO_TRACKS) });
    expect(headerTrackCount(WAVE)).toBe(fixtureTracks(TWO_TRACKS).length);
  });
});

// ── §S2's row-cap ruling — the lane count is the WHOLE membership's ─────────

describe("CR-CRU-085 §S2 — the lane count comes from the wave's WHOLE membership, not from the rows it draws", () => {
  test("a track queued behind another's work still draws its head of queue in its lane, and a running-only track's lane claims no scheduled row", async () => {
    await mountApp({ queue: queueOf(CAPPED) });

    const tracks = fixtureTracks(CAPPED);
    expect(laneTracks(WAVE)).toEqual(tracks);

    // The fixture's premise: every one of `track-2`'s scheduled members is
    // published AFTER six of `track-1`'s, so a queue-order trim would leave
    // its lane empty. The even deal draws its head first, then its second
    // while the room still fits.
    const drawn = new Set(drawnMembers(CAPPED).map((entry) => entry.cr));
    const queuedTrack = "track-2";
    expect(laneTracks(WAVE)).toContain(queuedTrack);
    expect(laneLabelTexts(WAVE)).toContain(queuedTrack);
    expect(laneNodeCrs(WAVE, queuedTrack)).toEqual(["CR-P-07", "CR-P-08"]);
    expect(laneNodeCrs(WAVE, queuedTrack)).toEqual(
      CAPPED.filter((entry) => entry.track === queuedTrack && drawn.has(entry.cr)).map(
        (entry) => entry.cr,
      ),
    );

    // And the count the header states counts it too — the lane count is a
    // fact about membership, so the header and the lanes agree.
    expect(headerTrackCount(WAVE)).toBe(tracks.length);

    // `track-1` keeps its published order and gives up the rows the room
    // dealt to `track-2`; `track-3`, running only, is drawn with its runner
    // and claims no scheduled row.
    expect(laneNodeCrs(WAVE, "track-1")).toEqual(["CR-P-01", "CR-P-02", "CR-P-03"]);
    expect(laneNodeCrs(WAVE, "track-1")).toEqual(
      CAPPED.filter((entry) => entry.track === "track-1" && drawn.has(entry.cr)).map(
        (entry) => entry.cr,
      ),
    );
    expect(laneNodeCrs(WAVE, "track-3")).toEqual(["CR-R-01"]);
  });
});

// ── AC9 / §S3 — a member declaring NO track is the IMPLICIT SOLO LANE ──────
//
// `docs/research/DN-model-b-language.md` (LOCKED): "`track` absent = implicit
// solo lane (no UI noise, byte-identical lens output)". So in a MIXED wave —
// some members declaring a track, others declaring none — an untracked member
// is neither homeless nor a residual lane: its node is drawn in the wave BODY,
// OUTSIDE the lane grid, with no lane, no label and no divider, byte-identical
// to the arrangement CR-078 gives it. The box therefore draws every node it
// counts, and the implicit lane is NOT a track: the header's count (AC8) and
// the table's `track` column stay the count of DECLARED tracks.
//
// RED — production publishes `box.lanes` from the declared tracks and,
// whenever it has any, draws the lane GRID INSTEAD of `box.rows` (the
// lane-grid branch of `RoadmapFlowWave` in public/app.js), so an untracked
// member's node is currently drawn NOWHERE: the box's count, its `+N more` and
// its visible nodes disagree.

/** A MIXED membership: three DECLARED tracks plus three members declaring
 *  none, INTERLEAVED so the untracked members are neither a prefix nor a
 *  suffix of the published order, one merged member so the roll-up is real,
 *  one running member, and a remainder past the cap so the wave's `+N more`
 *  is a number rather than an absence. */
const MIXED: QueueFixture[] = [
  member("CR-X-M1", "COMPLETED", "track-1", 10),
  member("CR-X-01", "PENDING", "track-1", 20),
  member("CR-X-02", "PENDING", undefined, 30),
  member("CR-X-03", "PENDING", "track-2", 40),
  member("CR-X-04", "PENDING", undefined, 50),
  member("CR-X-05", "PENDING", "track-1", 60),
  member("CR-X-06", "PENDING", "track-2", 70),
  member("CR-X-07", "PENDING", undefined, 80),
  { ...member("CR-X-R1", "IN_PROGRESS", "track-3", 90), planId: 51 },
];

/** The SAME membership with every declared track removed — the un-laned
 *  render AC9 calls "byte-identical": same members, same order, no lanes. */
const MIXED_UNTRACKED: QueueFixture[] = untracked(MIXED);

/** The same wave with its UNTRACKED members DELETED — AC9's "the same number
 *  of tracks it would state with the untracked members removed". */
const MIXED_DECLARED_ONLY: QueueFixture[] = MIXED.filter((entry) => entry.track !== undefined);

/** A laned fixture whose FIRST actionable row — the one the view names
 *  (the `nextCr` that `focusedReleaseView` in public/app-logic.mjs computes)
 *  — declares no track. */
const NEXT_UNTRACKED: QueueFixture[] = [
  member("CR-Y-01", "PENDING", undefined, 10),
  member("CR-Y-02", "PENDING", "track-1", 20),
  member("CR-Y-03", "PENDING", "track-2", 30),
];

/** The members of a fixture that declare NO track — the implicit solo lane's
 *  membership, derived from the data like every other expectation (AC3). */
const untrackedOf = (members: QueueFixture[]): QueueFixture[] =>
  members.filter((entry) => entry.track === undefined);

/** …and the ones the box actually DRAWS, which is what must appear as nodes. */
const drawnUntracked = (members: QueueFixture[]): QueueFixture[] =>
  untrackedOf(drawnMembers(members));

/** The row `nextCr` names: the first actionable member among the DRAWN rows,
 *  in the published order (`focusedReleaseView`). A fixture with no actionable
 *  member cannot state a marker, so it fails loudly rather than asserting an
 *  empty marker set is correct. */
function firstActionable(members: QueueFixture[]): QueueFixture {
  const first = drawnMembers(members).find((entry) => entry.status === "PENDING");
  if (first === undefined) {
    throw new Error("fixture declares no actionable drawn member — it cannot name a next row");
  }
  return first;
}

/** The wave BODY — the one element CR-078/CR-096 draw the rows and the
 *  `+N more` into. Read off the pointer, exactly as the AC6 test above reads
 *  it, rather than by class name. */
function waveBodyEl(wave: string): HTMLElement {
  // A box whose whole queue fits its room draws no pointer; its body is then
  // the parent of its lane grid, or of its rows.
  const anchor =
    moreEl(wave) ??
    lanesEl(wave) ??
    waveEl(wave).querySelector<HTMLElement>('[data-testid="roadmap-node"]');
  if (anchor === null) {
    throw new Error(`wave ${wave} renders no pointer, lane grid or row to anchor its body on`);
  }
  const body = anchor.parentElement;
  if (body === null) throw new Error(`wave ${wave}'s body anchor has no parent element`);
  return body;
}

/** The nodes drawn as DIRECT children of the wave body — i.e. outside the lane
 *  grid — in document order. */
const bodyNodeCrs = (wave: string): string[] =>
  Array.from(waveBodyEl(wave).children)
    .filter((child) => child.getAttribute("data-testid") === "roadmap-node")
    .map((child) => child.getAttribute("data-cr") ?? "");

/** The `next` marker, read the way the sibling suites read it
 *  (`.app-flow-node-next`, as the test "the `next` marker renders in the
 *  annotation's own faint ink, never the ember" in
 *  tests/integration/roadmap-visual-grammar.test.ts reads it). */
const markedCrs = (wave: string): string[] =>
  nodeEls(wave)
    .filter((node) => node.querySelector(".app-flow-node-next") !== null)
    .map((node) => node.getAttribute("data-cr") ?? "");

// ── The `no track` marker ────────────────────────────────────────────────────────────────
//
// In a multi-track project every drawn row that declares no track and is not
// merged carries ONE marker: `span[data-testid="roadmap-node-no-track"]` with
// the class `app-flow-node-no-track`, the text `no track` and the exact title
// below. It is a sibling of the node's annotation, never inside it, and a
// click on it selects its row. A solo project never draws it.

const NO_TRACK_SEL = '[data-testid="roadmap-node-no-track"]';
const ANNOTATION_SEL = '[data-testid="roadmap-node-annotation"]';
const NO_TRACK_TITLE = "no track — this CR falls to Mainline until it is given one";

const noTrackMarkers = (node: HTMLElement): HTMLElement[] =>
  Array.from(node.querySelectorAll<HTMLElement>(NO_TRACK_SEL));

/** A node anywhere on the board — a wave box or the loose group. */
function boardNode(cr: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`${NODE_SEL}[data-cr="${cr}"]`);
  if (node === null) {
    throw new Error(
      `the board renders no node for ${cr} (have: ${all(NODE_SEL)
        .map((n) => n.getAttribute("data-cr") ?? "")
        .join(", ")})`,
    );
  }
  return node;
}

/** The ids of every node on the board carrying the marker, sorted. */
const noTrackCrs = (): string[] =>
  all(NODE_SEL)
    .filter((node) => noTrackMarkers(node).length > 0)
    .map((node) => node.getAttribute("data-cr") ?? "")
    .sort();

/** The node's annotation slot as text, or `null` when it draws none. */
const annotationText = (node: HTMLElement): string | null => {
  const slot = node.querySelector<HTMLElement>(ANNOTATION_SEL);
  return slot === null ? null : norm(slot.textContent);
};

/** The node's ONE marker; a node carrying none (or two) fails naming itself. */
function onlyMarker(cr: string): HTMLElement {
  const markers = noTrackMarkers(boardNode(cr));
  expect({ cr, markers: markers.length }).toEqual({ cr, markers: 1 });
  return markers[0]!;
}

describe("CR-CRU-085 AC9/§S3 — in a laned wave, a member declaring NO track is the implicit solo lane: drawn in the body, outside the grid, with no chrome", () => {
  test("a mixed wave draws a node for EVERY member it draws, the untracked ones included, and draws none of them twice", async () => {
    await mountApp({ queue: queueOf(MIXED) });

    // The fixture really is the mixed case: more than one DECLARED track (so
    // the wave is laned at all) and members declaring none (so the implicit
    // lane has something in it).
    expect(fixtureTracks(MIXED).length).toBeGreaterThan(1);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(MIXED));
    // In the room every served lane draws its head, then the untracked
    // bucket's head, then the lanes' seconds: CR-X-04 (the untracked second)
    // is the first row that does not fit.
    expect(drawnUntracked(MIXED).map((entry) => entry.cr)).toEqual(["CR-X-02"]);
    expect(drawnMembers(MIXED).map((entry) => entry.cr)).toEqual([
      "CR-X-01", "CR-X-02", "CR-X-03", "CR-X-05", "CR-X-06", "CR-X-R1",
    ]);

    // The drawn set BY ID — never a bare count, which a node drawn twice would
    // satisfy exactly as well as a node drawn nowhere would break.
    const drawn = drawnMembers(MIXED).map((entry) => entry.cr);
    expect(nodeCrs(WAVE).slice().sort()).toEqual(drawn.slice().sort());
    expect(nodeCrs(WAVE).length).toBe(drawn.length);
    for (const entry of drawnUntracked(MIXED)) {
      expect(nodeCrs(WAVE)).toContain(entry.cr);
    }
  });

  test("the untracked member's node carries NO lane chrome: it is inside no lane, no label names it, and no extra lane pair is minted for it", async () => {
    await mountApp({ queue: queueOf(MIXED) });

    const tracks = fixtureTracks(MIXED);
    const grid = lanesElOrThrow(WAVE);

    for (const entry of drawnUntracked(MIXED)) {
      const node = nodeEl(WAVE, entry.cr);
      expect(lanesContaining(WAVE, node)).toEqual([]);
      expect(grid.contains(node)).toBe(false);
    }

    // The grid is still the DECLARED tracks' own `label cell · row` pairs, in
    // first-appearance order — no lane, no label and no divider was added for
    // the members that declare nothing.
    expect(laneTracks(WAVE)).toEqual(tracks);
    expect(laneLabelTracks(WAVE)).toEqual(tracks);
    expect(laneLabelTexts(WAVE)).toEqual(tracks);
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(MIXED));
    expect(laneLabelEls(WAVE).length).toBe(expectedLaneCount(MIXED));
    expect(Array.from(grid.children).map((child) => child.getAttribute("data-testid"))).toEqual(
      tracks.flatMap(() => ["roadmap-wave-lane-label", "roadmap-wave-lane"]),
    );

    // …and no lane vocabulary was minted for the ABSENCE of a track: nothing in
    // the box carries an empty `data-track`, and no label states one of the
    // untracked members.
    expect(waveEl(WAVE).querySelectorAll('[data-track=""]').length).toBe(0);
    for (const entry of untrackedOf(MIXED)) {
      expect(laneLabelTexts(WAVE)).not.toContain(entry.cr);
    }
  });

  test("laning partitions the DECLARED-track members only: each of their nodes is inside exactly ONE lane, and each untracked node is inside NONE", async () => {
    await mountApp({ queue: queueOf(MIXED) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(MIXED));

    for (const entry of drawnMembers(MIXED)) {
      const holders = lanesContaining(WAVE, nodeEl(WAVE, entry.cr)).map((lane) =>
        lane.getAttribute("data-track"),
      );
      expect({ cr: entry.cr, holders }).toEqual({
        cr: entry.cr,
        holders: entry.track === undefined ? [] : [declaredTrackOf(entry)],
      });
    }

    // Each lane still holds exactly its own track's drawn rows, in the
    // published order — no untracked member leaked into one.
    const drawn = new Set(drawnMembers(MIXED).map((entry) => entry.cr));
    for (const track of fixtureTracks(MIXED)) {
      expect(laneNodeCrs(WAVE, track)).toEqual(
        MIXED.filter((entry) => entry.track === track && drawn.has(entry.cr)).map(
          (entry) => entry.cr,
        ),
      );
    }
  });

  // SUPERSEDED (cycle 1028). `MIXED` declares three tracks, so its project is
  // multi-track and each untracked drawn row now carries the `no track`
  // marker, with its `deps` text dropped. Byte identity therefore holds
  // MODULO that one marker (`MIXED`'s untracked rows declare no dependency,
  // so no `deps` text is lost here). The solo twin below keeps the unmodified
  // guarantee for a project declaring one track.
  test("the untracked node sits in the wave body in the published order, byte-identical to the same fixture with its track data stripped once its one `no track` marker is set aside", async () => {
    await mountApp({ queue: queueOf(MIXED_UNTRACKED) });

    // CR-078's arrangement for this membership, MEASURED rather than assumed —
    // the render the laned box must reproduce for these members.
    expect(lanesEl(WAVE)).toBeNull();
    expect(bodyNodeCrs(WAVE)).toEqual(drawnMembers(MIXED_UNTRACKED).map((entry) => entry.cr));
    const unlanedHtml = new Map(
      drawnUntracked(MIXED).map((entry) => [entry.cr, nodeEl(WAVE, entry.cr).outerHTML]),
    );

    await mountApp({ queue: queueOf(MIXED) });
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(MIXED));

    // The body's own node children are EXACTLY the untracked members, in the
    // box's published order; the lane grid holds every other drawn row.
    expect(bodyNodeCrs(WAVE)).toEqual(drawnUntracked(MIXED).map((entry) => entry.cr));

    const body = waveBodyEl(WAVE);
    expect(lanesElOrThrow(WAVE).parentElement).toBe(body);
    for (const entry of drawnUntracked(MIXED)) {
      const node = nodeEl(WAVE, entry.cr);
      expect(node.parentElement).toBe(body);
      // Exactly one `no track` marker — and once it is set aside, the same
      // element, drawn the same way, as the render that never saw a track.
      expect({ cr: entry.cr, markers: noTrackMarkers(node).length }).toEqual({
        cr: entry.cr,
        markers: 1,
      });
      const unlaned = unlanedHtml.get(entry.cr);
      if (unlaned === undefined) {
        throw new Error(`the un-laned render drew no node for ${entry.cr} to compare against`);
      }
      const bare = node.cloneNode(true) as HTMLElement;
      for (const marker of noTrackMarkers(bare)) marker.remove();
      expect(bare.outerHTML).toBe(unlaned);
    }

    // …and the `+N more` pointer is still the body's LAST child, where CR-078
    // leaves it.
    const children = Array.from(body.children);
    expect(children[children.length - 1]?.getAttribute("data-testid")).toBe("roadmap-wave-more");
  });

  test("the solo twin: with its tracked members on ONE track, each untracked node is byte-identical to the track-stripped render and carries no marker", async () => {
    const soloMixed: QueueFixture[] = MIXED.map((entry) =>
      entry.track === undefined ? entry : { ...entry, track: "track-1" },
    );
    expect(fixtureTracks(queueOf(soloMixed))).toEqual(["track-1"]);

    await mountApp({ queue: queueOf(MIXED_UNTRACKED) });
    const unlanedHtml = new Map(
      drawnUntracked(MIXED).map((entry) => [entry.cr, nodeEl(WAVE, entry.cr).outerHTML]),
    );

    await mountApp({ queue: queueOf(soloMixed) });
    expect(lanesEl(WAVE)).toBeNull();
    expect(all(NO_TRACK_SEL)).toEqual([]);
    expect(bodyNodeCrs(WAVE)).toEqual(drawnMembers(soloMixed).map((entry) => entry.cr));
    for (const entry of drawnUntracked(MIXED)) {
      const unlaned = unlanedHtml.get(entry.cr);
      if (unlaned === undefined) {
        throw new Error(`the un-laned render drew no node for ${entry.cr} to compare against`);
      }
      expect(nodeEl(WAVE, entry.cr).outerHTML).toBe(unlaned);
    }
  });

  test("the wave's whole-membership count is the un-laned render's, while its node total and `+N more` are each render's own deal in the same room", async () => {
    await mountApp({ queue: queueOf(MIXED_UNTRACKED) });

    // Unlaned, the same room holds every row: the runner and all seven
    // scheduled members, so nothing is left to point at.
    const baseline = { count: countText(WAVE) };
    expect(nodeCrs(WAVE)).toEqual(drawnMembers(MIXED_UNTRACKED).map((entry) => entry.cr));
    expect(nodeCrs(WAVE).length).toBe(8);
    expect(moreText(WAVE)).toBeNull();
    expect(baseline.count).toBe(String(MIXED.length));
    expect(laneEls(WAVE)).toEqual([]);

    await mountApp({ queue: queueOf(MIXED) });

    // Lanes really are drawn here — so what follows is the LANED box's answer:
    // its lane chrome costs room, so it deals one scheduled row fewer and its
    // one wave-level pointer states it.
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(MIXED));
    expect(nodeCrs(WAVE).slice().sort()).toEqual(
      drawnMembers(MIXED).map((entry) => entry.cr).sort(),
    );
    expect(nodeCrs(WAVE).length).toBe(6);
    expect(moreText(WAVE)).toBe(`+${hiddenCount(MIXED)} more — see the table below`);
    expect(moreText(WAVE)).toBe("+2 more — see the table below");
    expect(waveEl(WAVE).querySelectorAll('[data-testid="roadmap-wave-more"]').length).toBe(1);
    expect(countText(WAVE)).toBe(baseline.count);
    expect(waveEl(WAVE).getAttribute("data-cr-count")).toBe(String(MIXED.length));
  });

  test("the header states the count of DECLARED tracks — the same k as the fixture with its untracked members deleted — and the table's `track` column is unaffected", async () => {
    await mountApp({ queue: queueOf(MIXED_DECLARED_ONLY) });

    const declaredOnly = {
      k: headerTrackCount(WAVE),
      lanes: laneEls(WAVE).length,
      tracks: laneTracks(WAVE),
      column: tableHasTrackColumn(),
    };
    expect(declaredOnly.k).toBe(fixtureTracks(MIXED_DECLARED_ONLY).length);
    expect(declaredOnly.column).toBe(true);

    await mountApp({ queue: queueOf(MIXED) });

    // AC9's premise, asserted before the header is read: this box DRAWS every
    // member it counts. A header stating k while one of its members is drawn
    // nowhere is not the implicit solo lane — it is the defect AC9 names.
    expect(nodeCrs(WAVE).slice().sort()).toEqual(
      drawnMembers(MIXED)
        .map((entry) => entry.cr)
        .sort(),
    );

    // The implicit lane is NOT a track: adding untracked members changes
    // neither the stated count, nor the lanes, nor the table's column.
    expect(headerTrackCount(WAVE)).toBe(declaredOnly.k);
    expect(laneEls(WAVE).length).toBe(declaredOnly.lanes);
    expect(laneTracks(WAVE)).toEqual(declaredOnly.tracks);
    expect(tableHasTrackColumn()).toBe(declaredOnly.column);
    expect(headerText(WAVE)).toContain(`· ${fixtureTracks(MIXED).length} tracks`);
  });

  test("a `nextCr` naming an untracked member still marks that node, and marks only it", async () => {
    await mountApp({ queue: queueOf(NEXT_UNTRACKED) });

    // The fixture's premise: the wave IS laned, and the row the view names
    // next — the first actionable drawn member — declares no track.
    expect(laneEls(WAVE).length).toBe(expectedLaneCount(NEXT_UNTRACKED));
    const next = firstActionable(NEXT_UNTRACKED);
    expect(next.track).toBeUndefined();

    // The marker survives the implicit lane: one marked row in the box, and it
    // is that member's node — drawn outside every lane, marked all the same.
    expect(markedCrs(WAVE)).toEqual([next.cr]);
    expect(norm(nodeEl(WAVE, next.cr).querySelector(".app-flow-node-next")?.textContent)).toBe(
      "next",
    );
    expect(lanesContaining(WAVE, nodeEl(WAVE, next.cr))).toEqual([]);
  });
});

// ── A multi-track PROJECT lanes every wave, and flags its untracked rows ───
//
// A project is multi-track when the WHOLE queue the roadmap reads declares
// more than one track — every row, in every release, whatever its status or
// lifecycle. In such a project every wave lanes the tracks its own live
// members declare (one track draws one lane and a header reading `· 1 track`),
// a wave whose members declare none draws no lanes and no track count, and
// every drawn row that declares no track and is not merged carries the
// `no track` marker in place of its `deps` text. A project whose queue
// declares one track or none is unchanged.
//
// Every mount below goes through `app.js` with the stubbed `GET …/queue`, so
// the path under test is `refetchRoadmap` → `RoadmapPanel` →
// `focusedReleaseView` → `RoadmapFlowWave`/`RoadmapFlowNode`.

/** Two tracks in the focused two-wave proposal, ONE PER WAVE. */
const ONE_TRACK_PER_WAVE: QueueFixture[] = [
  member("CR-V-01", "PENDING", "track-1", 10),
  member("CR-V-02", "PENDING", "track-1", 20),
  { ...member("CR-V-03", "PENDING", "track-2", 30), wave: SECOND_WAVE },
  { ...member("CR-V-04", "PENDING", "track-2", 40), wave: SECOND_WAVE },
];

/** A shipped member of ANOTHER release declaring the project's second track:
 *  the focused proposal itself declares only `track-1`. */
const OTHER_RELEASE_TRACK_2: QueueFixture = { ...SHIPPED_MEMBERS[0]!, track: "track-2" };

/** The focused single-wave proposal on `track-1` alone, read from a queue whose
 *  other release declares `track-2`. */
const SECOND_TRACK_ELSEWHERE: QueueFixture[] = [
  OTHER_RELEASE_TRACK_2,
  ...SHIPPED_MEMBERS.slice(1),
  ...ONE_TRACK,
];

/** The same payload with the other release's member REMOVED. */
const SECOND_TRACK_REMOVED: QueueFixture[] = [...SHIPPED_MEMBERS.slice(1), ...ONE_TRACK];

/** A multi-track project whose focused proposal declares NO track: both of the
 *  project's tracks sit on the other release's members, one each. */
const BOTH_TRACKS_ELSEWHERE: QueueFixture[] = [
  OTHER_RELEASE_TRACK_2,
  { ...SHIPPED_MEMBERS[1]!, track: "track-1" },
  ...NO_TRACKS,
];

/** A dependency the annotation names in full (`bareDependencyId` shares only
 *  `CR-` with the row ids below, and `S-A` is not all digits). */
const SHIPPED_DEP = "CR-S-A";

/** The marker's three homes and the rows that must not carry it:
 *   • wave 1 — laned on two tracks; `CR-N-01` declares none, is the zone's
 *     `next` row, and declares a dependency;
 *   • wave 2 — no declared track; `CR-N-12` declares a dependency and is not
 *     next; `CR-N-13` is merged and rolls up;
 *   • the loose group — untrimmed, so a merged untracked row, a tracked row
 *     and a RUNNING untracked row are all drawn there. */
const MARKED: QueueFixture[] = [
  { ...member("CR-N-01", "PENDING", undefined, 10), dependsOn: [SHIPPED_DEP] },
  member("CR-N-02", "PENDING", "track-1", 20),
  member("CR-N-03", "PENDING", "track-2", 30),
  { ...member("CR-N-11", "PENDING", undefined, 40), wave: SECOND_WAVE },
  { ...member("CR-N-12", "PENDING", undefined, 50), wave: SECOND_WAVE, dependsOn: [SHIPPED_DEP] },
  { ...member("CR-N-13", "COMPLETED", undefined, 60), wave: SECOND_WAVE },
  { ...member("CR-N-21", "PENDING", undefined, 70), wave: "" },
  { ...member("CR-N-22", "COMPLETED", undefined, 80), wave: "" },
  { ...member("CR-N-23", "PENDING", "track-1", 90), wave: "" },
  { ...member("CR-N-24", "IN_PROGRESS", undefined, 100), wave: "", planId: 61 },
];

/** The rows that must carry the marker, sorted. */
const FLAGGED = ["CR-N-01", "CR-N-11", "CR-N-12", "CR-N-21", "CR-N-24"];

/** `MARKED` with its tracked members collapsed onto ONE track: solo. */
const MARKED_ONE: QueueFixture[] = MARKED.map((entry) =>
  entry.track === undefined ? entry : { ...entry, track: "track-1" },
);

/** `MARKED` with every track removed: solo, no track at all. */
const MARKED_NONE: QueueFixture[] = untracked(MARKED);

const mountMarked = async (members: QueueFixture[]): Promise<void> => {
  await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue: queueOf(members) });
};

describe("a multi-track project lanes a single-track wave: one lane, labelled with its track, and a header reading `· 1 track`", () => {
  test("each wave of a release with one track per wave draws its one lane holding all its rows, and states `1 track` in the singular", async () => {
    await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue: queueOf(ONE_TRACK_PER_WAVE) });
    expect(waveNames()).toEqual([WAVE, SECOND_WAVE]);

    for (const [wave, track, crs] of [
      [WAVE, "track-1", ["CR-V-01", "CR-V-02"]],
      [SECOND_WAVE, "track-2", ["CR-V-03", "CR-V-04"]],
    ] as const) {
      lanesElOrThrow(wave);
      expect(laneTracks(wave)).toEqual([track]);
      expect(laneLabelTracks(wave)).toEqual([track]);
      expect(laneLabelTexts(wave)).toEqual([track]);
      expect(laneNodeCrs(wave, track)).toEqual([...crs]);
      for (const cr of crs) {
        expect({ cr, lanes: lanesContaining(wave, nodeEl(wave, cr)).length }).toEqual({
          cr,
          lanes: 1,
        });
      }
      expect(headerTrackCount(wave)).toBe(1);
      expect(headerText(wave)).toBe(`wave ${wave} · 1 track${countText(wave)}`);
      expect(countText(wave)).toBe(String(crs.length));
    }
  });

  test("a wave whose members declare two tracks keeps `· 2 tracks` and its two lanes", async () => {
    await mountApp({ queue: queueOf(TWO_TRACKS) });

    expect(laneTracks(WAVE)).toEqual(["track-1", "track-2"]);
    expect(headerTrackCount(WAVE)).toBe(2);
    expect(headerText(WAVE)).toContain("· 2 tracks");
  });

  test("a project whose queue declares one track or none draws no lane container and no track count in any wave", async () => {
    const solo: { what: string; queue: QueueFixture[] }[] = [
      { what: "one track, every member", queue: queueOf(ONE_TRACK) },
      { what: "one track beside untracked members", queue: queueOf(ONE_TRACK_IN_ONE_WAVE) },
      { what: "no track", queue: queueOf(untracked(ONE_TRACK_IN_ONE_WAVE)) },
    ];
    for (const { what, queue } of solo) {
      expect({ what, tracks: fixtureTracks(queue).length <= 1 }).toEqual({ what, tracks: true });
      await mountApp({ proposals: [TWO_WAVE_PROPOSAL], queue });
      expect({ what, waves: waveEls().length > 0 }).toEqual({ what, waves: true });
      expect({ what, lanes: all(LANES_SEL).length }).toEqual({ what, lanes: 0 });
      for (const wave of waveNames()) {
        expect({ what, wave, count: headerTrackCount(wave) }).toEqual({ what, wave, count: null });
      }
    }
  });
});

describe("the wiring: the queue the board serves decides whether the project is multi-track", () => {
  test("served a queue whose other release declares a second track, the single-track wave draws one lane; with that member removed from the payload, it draws none", async () => {
    expect(fixtureTracks(ONE_TRACK)).toEqual(["track-1"]);
    expect(fixtureTracks(SECOND_TRACK_ELSEWHERE)).toEqual(["track-2", "track-1"]);

    await mountApp({ queue: SECOND_TRACK_ELSEWHERE });
    expect(flow().getAttribute("data-version")).toBe("0.4.0");
    expect(laneTracks(WAVE)).toEqual(["track-1"]);
    expect(laneNodeCrs(WAVE, "track-1")).toEqual(nodeCrs(WAVE));
    expect(nodeCrs(WAVE)).toEqual(drawnMembers(ONE_TRACK).map((entry) => entry.cr));
    expect(headerTrackCount(WAVE)).toBe(1);

    await mountApp({ queue: SECOND_TRACK_REMOVED });
    expect(lanesEl(WAVE)).toBeNull();
    expect(headerTrackCount(WAVE)).toBeNull();
    expect(nodeCrs(WAVE)).toEqual(drawnMembers(ONE_TRACK).map((entry) => entry.cr));
  });

  test("zone 3's `track` column shows in a multi-track project whose focused release declares one track, and not in a project declaring one track or none", async () => {
    await mountApp({ queue: SECOND_TRACK_ELSEWHERE });
    expect(tableHasTrackColumn()).toBe(true);

    await mountApp({ queue: SECOND_TRACK_REMOVED });
    expect(tableHasTrackColumn()).toBe(false);

    await mountApp({ queue: queueOf(NO_TRACKS) });
    expect(tableHasTrackColumn()).toBe(false);
  });

  test("zone 3's `track` column does not show in a multi-track project whose focused release declares no track", async () => {
    // Premise: the project declares two tracks, and the focused release none.
    expect(fixtureTracks(BOTH_TRACKS_ELSEWHERE)).toEqual(["track-2", "track-1"]);
    expect(fixtureTracks(NO_TRACKS)).toEqual([]);

    await mountApp({ queue: BOTH_TRACKS_ELSEWHERE });
    expect(flow().getAttribute("data-version")).toBe("0.4.0");
    // The render reads the project as multi-track: every drawn live row of the
    // untracked release carries the `no track` marker.
    expect(noTrackCrs()).toEqual([...nodeCrs(WAVE)].sort());
    expect(nodeCrs(WAVE).length).toBeGreaterThan(0);
    // The table is drawn, and its head has no `track` column.
    expect(document.querySelector('[data-testid="roadmap-table-head"]')).not.toBeNull();
    expect(tableHasTrackColumn()).toBe(false);
  });
});

describe("in a multi-track project, every drawn row that declares no track and is not merged carries the `no track` marker", () => {
  test("an untracked row in a laned wave's body, the rows of a wave with no declared track, and the loose group's untracked live rows each carry exactly one marker, with its text and title", async () => {
    await mountMarked(MARKED);

    // Premise: wave 1 is laned and its untracked row is outside the grid.
    expect(laneTracks(WAVE)).toEqual(["track-1", "track-2"]);
    expect(lanesContaining(WAVE, nodeEl(WAVE, "CR-N-01"))).toEqual([]);
    // The loose group is still never laned.
    const loose = document.querySelector<HTMLElement>(".app-flow-loose");
    expect(loose).not.toBeNull();
    expect(loose!.querySelectorAll(LANES_SEL).length).toBe(0);
    expect(loose!.contains(boardNode("CR-N-21"))).toBe(true);

    for (const cr of FLAGGED) {
      const marker = onlyMarker(cr);
      expect({ cr, tag: marker.tagName }).toEqual({ cr, tag: "SPAN" });
      expect({ cr, cls: marker.classList.contains("app-flow-node-no-track") }).toEqual({
        cr,
        cls: true,
      });
      expect({ cr, text: norm(marker.textContent) }).toEqual({ cr, text: "no track" });
      expect({ cr, title: marker.getAttribute("title") }).toEqual({ cr, title: NO_TRACK_TITLE });
    }
  });

  test("exactly the untracked live rows are marked: no tracked row, and no merged untracked row, carries the marker", async () => {
    await mountMarked(MARKED);

    // Premise: every row named below IS drawn — the merged untracked row
    // included, in the loose group — so a missing marker is a decision, not an
    // absent node.
    expect(all(NODE_SEL).map((node) => node.getAttribute("data-cr") ?? "").sort()).toEqual([
      "CR-N-01",
      "CR-N-02",
      "CR-N-03",
      "CR-N-11",
      "CR-N-12",
      "CR-N-21",
      "CR-N-22",
      "CR-N-23",
      "CR-N-24",
    ]);
    expect(boardNode("CR-N-22").getAttribute("data-status")).toBe("COMPLETED");

    expect(noTrackCrs()).toEqual(FLAGGED);
    expect(all(NO_TRACK_SEL).length).toBe(FLAGGED.length);
    for (const cr of ["CR-N-02", "CR-N-03", "CR-N-23", "CR-N-22"]) {
      expect({ cr, markers: noTrackMarkers(boardNode(cr)).length }).toEqual({ cr, markers: 0 });
    }
  });

  test("the marker is the node's own child beside the annotation, never inside it; an untracked row drops its `deps` text and keeps `next`", async () => {
    await mountMarked(MARKED);

    for (const cr of FLAGGED) {
      const node = boardNode(cr);
      const marker = onlyMarker(cr);
      expect({ cr, parent: marker.parentElement === node }).toEqual({ cr, parent: true });
      expect({ cr, inAnnotation: marker.closest(ANNOTATION_SEL) !== null }).toEqual({
        cr,
        inAnnotation: false,
      });
      expect({ cr, deps: norm(node.textContent).includes("deps") }).toEqual({ cr, deps: false });
    }

    // The next row keeps its `next`, and only that.
    expect(markedCrs(WAVE)).toEqual(["CR-N-01"]);
    expect(annotationText(boardNode("CR-N-01"))).toBe("next");
    // A tracked row with a dependency would keep it; the untracked one has
    // nothing left to annotate.
    expect(annotationText(boardNode("CR-N-12"))).toBeNull();
  });

  test("a click dispatched on the marker selects its row", async () => {
    await mountMarked(MARKED);

    const marker = onlyMarker("CR-N-11");
    expect(boardNode("CR-N-11").getAttribute("data-selected")).toBe("false");

    marker.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await settle(2);

    expect(boardNode("CR-N-11").getAttribute("data-selected")).toBe("true");
    expect(boardNode("CR-N-12").getAttribute("data-selected")).toBe("false");
  });

  test("a wave whose live members declare no track draws no lanes and no track count, and marks every row it draws", async () => {
    await mountMarked(MARKED);

    expect(lanesEl(SECOND_WAVE)).toBeNull();
    expect(headerTrackCount(SECOND_WAVE)).toBeNull();
    expect(headerText(SECOND_WAVE)).toBe(`wave ${SECOND_WAVE}${countText(SECOND_WAVE)}`);
    expect(nodeCrs(SECOND_WAVE)).toEqual(["CR-N-11", "CR-N-12"]);
    for (const cr of nodeCrs(SECOND_WAVE)) onlyMarker(cr);
  });
});

describe("a project declaring one track or none draws no `no track` marker", () => {
  test("on one track and on none, no marker is drawn and every untracked row keeps its `deps` annotation", async () => {
    for (const [what, members] of [
      ["one track", MARKED_ONE],
      ["no track", MARKED_NONE],
    ] as const) {
      expect({ what, tracks: fixtureTracks(queueOf(members)).length <= 1 }).toEqual({
        what,
        tracks: true,
      });
      await mountMarked(members);

      expect({ what, markers: all(NO_TRACK_SEL).length }).toEqual({ what, markers: 0 });
      expect({ what, next: annotationText(boardNode("CR-N-01")) }).toEqual({
        what,
        next: `next · deps ${SHIPPED_DEP}`,
      });
      expect({ what, deps: annotationText(boardNode("CR-N-12")) }).toEqual({
        what,
        deps: `deps ${SHIPPED_DEP}`,
      });
    }
  });
});
