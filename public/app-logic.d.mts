// CR-CRU-006 §S3/§S4 — declarations for app-logic.mjs. Sibling .d.mts so the
// test import (`../public/app-logic.mjs`) typechecks via module resolution:
// public/ stays outside the tsconfig include set. It is the only declaration:
// the ambient `declare module` mirror the tests once kept was inert for relative
// specifiers (TS ignores relative ambient module names) and is retired.

export interface CrucibleEventBrief {
  id: string;
  projectKey: string;
  agentId: string;
  kind: string;
  tier?: string;
  codec?: string;
  /** The run's test framework, when its filer named one (e.g. `playwright-bdd`). */
  framework?: string;
  timestamp: number;
  total: number;
  passed: number;
  failed: number;
  pending: number;
  duration_ms: number;
  hasCoverage: boolean;
  /** CR-CRU-007 §S5.2 (F8 vitals, additive) — the stored coverage's lines
   * percent; present ONLY on coverage-bearing events. */
  coverageLines?: number;
}

export interface EventFilters {
  projectKey?: string | null;
  agentId?: string | null;
}

export interface CrucibleAgentLike {
  agentId: string;
  projectKey: string;
  status?: "online" | "busy";
  liveness: "online" | "stale" | "tombstoned";
  lastSeen: number;
}

export interface LivenessGlyphResult {
  cls: string;
  tombstone: boolean;
  diedAgo?: string;
}

export interface RouteState {
  page: "home" | "workspace";
  projectKey?: string;
  overlay?: string;
  /** CR-CRU-012 §S2 — /manage: the Projects manager slide-over over home. */
  manage?: boolean;
  /** CR-CRU-022 §S5 — /p/<key>/roadmap/analytics: the Roadmap pane's analytics state. */
  analytics?: boolean;
  /** /p/<key>/timeline: the Timeline tab. */
  timeline?: boolean;
}

export interface WorkspaceProjectLike {
  type: "backend" | "frontend";
  // CR-CRU-007 §S1 addendum — Coverage tab gating: same field names the
  // server already emits on the v2 projects listing (src/v2.ts
  // handleProjectsList: `latestGreenCoverage` + `latestCoverageEventId`,
  // ABSENT — not merely null — until a green regression run with coverage
  // exists).
  latestCoverageEventId?: string;
}

export interface WorkspaceTab {
  // CR-CRU-076 §S1 — "Roadmap" leads the fixed order (the origin document);
  // supersedes CR-CRU-021 §S1 AC1 (Workflow-first). "Roadmap" was missing
  // from this union — inherited CR-CRU-014 drift, fixed here (CR-076 F3).
  name: "Roadmap" | "Workflow" | "Runs" | "Timeline" | "Coverage" | "Compile" | "BDD";
  disabled: boolean;
  /** RED-phase declaration only — present when `disabled` explains why
   * (Coverage: "coverage lands with the first green regression"). */
  hint?: string;
}

// CR-CRU-007 §S5.1 — activity rule + projects-row ordering (pure).
export interface ActivityAgentLike {
  liveness: "online" | "stale" | "tombstoned";
  lastSeen: number;
}

export interface ActivityProjectLike {
  lastEventAt: number | null;
  agents: ActivityAgentLike[];
}

export interface ProjectActivityResult {
  active: boolean;
  lastActivity: number;
}

export interface OrderableProjectLike {
  active: boolean;
  lastActivity: number;
}

export interface ProjectRunBriefLike {
  kind?: string;
  status?: string;
  lint?: string;
  total: number;
  passed: number;
  failed: number;
  errors?: number;
  timestamp: number;
}

export interface ProjectRollupLike {
  lastEvent?: ProjectRunBriefLike | null;
  /** The newest run that is not a lint record; read when `lastEvent` is one. */
  lastEventNotLint?: ProjectRunBriefLike | null;
}

export interface ProjectStatus {
  text: string;
  tone: "pass" | "fail" | null;
}

// CR-CRU-007 §S2 — RED→GREEN transition markers (= Cycles), pure pairing.
export interface TransitionEventLike {
  id: string;
  projectKey: string;
  agentId: string;
  kind: string;
  timestamp: number;
  failed: number;
}

export interface TransitionMarker<T extends TransitionEventLike = TransitionEventLike> {
  redEvent: T;
  greenEvent: T;
  projectKey: string;
  stem: string;
}

export interface EmptyStateInput {
  projects: unknown[];
  events: unknown[];
}

export interface EmptyStateResult {
  kind: "no-projects" | "no-runs";
}

export declare function filterEvents(
  events: CrucibleEventBrief[],
  filters: EventFilters,
): CrucibleEventBrief[];

export declare function relativeTime(ts: number, now: number): string;

/** CR-CRU-091 §S1/AC3 — the one release-date formatter; epoch SECONDS in, ISO
 * `YYYY-MM-DD` out, empty string for an absent or unusable value. The day is
 * read in `timeZone` (an IANA name, the board's own), UTC without one. */
export declare function formatReleaseDate(
  epochSeconds: number | null | undefined,
  timeZone?: string,
): string;

/** Whole calendar days from `from` to `to` (ISO `YYYY-MM-DD`); negative when `to` comes first. */
export declare function calendarDaysBetween(from: string, to: string): number;

/** The instant (epoch MILLISECONDS) a declared target's day (epoch SECONDS, a
 * calendar date) ends in `timeZone`: the midnight there that begins the next
 * day, the next UTC midnight without one. `NaN` for an unusable target. */
export declare function targetDayEnd(targetAt: number | null | undefined, timeZone?: string): number;

/** A shipped release's forecast, as far as its one-line text reads it. */
export interface ShippedForecastFacts {
  /** The ship date, epoch SECONDS. */
  deliveredAt: number;
  /** The outcome against the declared target; absent with no target. */
  outcome?: "ahead" | "on-time" | "behind";
  /** Whole UTC calendar days off the target day, never negative. */
  outcomeDays?: number;
}

/** How a shipped release shipped, in one line: `shipped MM-DD · N day(s)
 * ahead of MM-DD` (or `behind MM-DD`, `on time for MM-DD`), or `shipped
 * MM-DD · no target declared`. `targetAt` is epoch SECONDS, or absent. The
 * ship's day is read in `timeZone`; the target's is the declared day. */
export declare function shippedOutcomeText(
  forecast: ShippedForecastFacts,
  targetAt: number | null | undefined,
  timeZone?: string,
): string;

/** A record's clock time in the board's `timeZone` (UTC without one) —
 * `HH:MM`, prefixed with its `YYYY-MM-DD` day when not from `now`'s day in
 * that zone; epoch MILLISECONDS in. */
export declare function clockTime(ts: number, now: number, timeZone?: string): string;

/** When a quota window resets, in its largest whole unit (`resets in 2d`); `""` once passed. */
export declare function quotaResetText(resetsAt: number, now: number): string;

/** Whole-percent parts, in the order given, adding up to `total` rounded (largest remainder). */
export declare function roundSharesTo(total: number, values: number[]): number[];

/** The parts of a session its cost and tokens are read from, as the board answers them. */
export interface SessionSpendLike {
  spend?: { tokens?: Record<string, number>; contextTokens?: number; costUsd?: number };
  derivedCost?: { usd: number; notional?: boolean };
  cap?: { costUsd?: number; tokens?: number };
}

export interface SessionCost {
  usd: number;
  /** Whose figure it is: the board's own derived cost, or the harness's reported one. */
  source: "board" | "harness";
  /** Absent when the session never said how it is billed: neither billed nor notional. */
  notional?: boolean;
  /** True when `usd` exceeds the session's cap in dollars. */
  over: boolean;
}

/** A session's cost, the board's when there is one, else the harness's; `null` when neither was reported. */
export declare function sessionCost(session: SessionSpendLike | null | undefined): SessionCost | null;

export interface SessionTokens {
  work: number;
  context: number;
  total: number;
}

/** A session's tokens, the work's and the start-of-session context apart; `null` when none was reported. */
export declare function sessionTokens(session: SessionSpendLike | null | undefined): SessionTokens | null;

/** Which spend a cycle's sessions are, by its kind: red-green is build, verify check, fix rework; `null` for any other kind. */
export declare function cycleSpendKind(kind: string | undefined): "build" | "check" | "rework" | null;

export interface SessionSpendSum {
  /** Every session's tokens, work and context, summed; `null` when none reported any. */
  tokens: number | null;
  /** One sum per kind of cost: whose figure, and whether it is notional. */
  costs: { source: "board" | "harness"; notional?: boolean; usd: number }[];
  /** How many sessions had no cost at all. */
  unpriced: number;
}

/** Sessions' spend summed, costs of different kinds kept apart. */
export declare function sumSessionSpend(sessions: SessionSpendLike[] | null | undefined): SessionSpendSum;

/** CR-CRU-078 §S3 — the kind of gate the strip is resolving a date for. The
 *  caller declares it from the slice it iterated; it is never sniffed. */
export type ReleaseGateKind = "shipped" | "proposed";

export interface GateDateResult {
  kind: ReleaseGateKind;
  /** The one field consulted, or `null` for an unrecognised kind. */
  field: "releasedAt" | "targetAt" | null;
  /** `absent` is AC6's declared empty state; `unusable` is a data defect. */
  state: "dated" | "absent" | "unusable";
  /** `formatReleaseDate`'s answer for that field — `""` unless `dated`. */
  date: string;
}

/** CR-CRU-078 §S3/AC6/AC7 — the date ONE release gate carries, or its declared
 * absence. Pure; never forecasts, and never reads a proposal's `timestamp`. */
export declare function resolveGateDate(
  record: { releasedAt?: unknown; targetAt?: unknown } | null | undefined,
  kind: ReleaseGateKind,
  timeZone?: string,
): GateDateResult;

/** CR-CRU-078 §S2 — ONE gate of the release strip: which release, and the date
 *  it carries (or the state that says it has none). */
export interface ReleaseStripGate {
  /** A shipped row's `version`, a proposal's `label`; `""` when unlabelled. */
  version: string;
  kind: ReleaseGateKind;
  /** `resolveGateDate`'s answer — `""` unless `dateState` is `dated`. */
  date: string;
  dateState: GateDateResult["state"];
}

/** CR-CRU-078 §S2/AC4 — the strip's page window. `size` is the VISIBLE gate
 *  count (the last page of a non-multiple sequence is short); `earlier`/`later`
 *  are the hidden counts, and a zero is why a tag is absent, not disabled. */
export interface ReleaseStripPage {
  size: number;
  offset: number;
  earlier: number;
  later: number;
}

/** CR-CRU-078 §S9/AC28 — shipped as published, then proposals as published.
 *  Concatenation only: re-sorting either half fails AC28. */
export declare function releaseStripGates(
  releases: readonly unknown[] | null | undefined,
  proposals: readonly unknown[] | null | undefined,
  timeZone?: string,
): ReleaseStripGate[];

/** CR-CRU-078 §S2/AC5 + §S4/AC10 — the index of the FOCUSED gate: the version
 *  the user chose when it is still in the sequence, else the release in
 *  progress (the first live proposal, else the newest shipped tag); -1 for an
 *  empty sequence. The ONE notion of focus on this surface. */
export declare function releaseStripFocusIndex(
  gates: readonly ReleaseStripGate[],
  focusedVersion?: string,
): number;

/** CR-CRU-078 §S2/AC3 — how many WHOLE gates a MEASURED track holds. 0 when
 *  either measurement is unusable — never a fallback constant. */
export declare function stripWindowSize(
  availableWidth: number | null | undefined,
  gatePitch: number | null | undefined,
): number;

/** CR-CRU-078 §S2/AC4/AC5 — the page window: snapped to the page grid, clamped
 *  to the ends, landing on the page that CONTAINS `focusIndex`. */
export declare function releaseStripPage(input: {
  count: number;
  size: number;
  focusIndex?: number;
  offset?: number;
}): ReleaseStripPage;

/** CR-CRU-084 §S1 — one artifact a release delivered. */
export interface ReleasePackage {
  registry: string;
  name: string;
  version: string;
}

/** CR-CRU-078 §S4 — one wave CONTAINER of the focused release. `wave` is
 *  `null` for members declaring none: a real group, drawn without chrome.
 *  CR-CRU-116 §S4 — `active` is whether THIS WAVE holds the work in flight:
 *  true for the box whose membership holds an `IN_PROGRESS` member, false for
 *  every other box, including every box of a release with nothing running.
 *  The `wave: null` LOOSE group is always `false`, whatever it holds: §S1
 *  places a CR with no declared wave outside the constraint entirely, so that
 *  box is not a wave and can hold no wave's work in flight. */
export interface FocusedReleaseWave<Entry = unknown> {
  wave: string | null;
  active: boolean;
  /** §S1 AC3 — the box's LIVE membership: every member except a dead one
   *  (`isDeadCr`) that is not `IN_PROGRESS`. A running dead member stays.
   *  A wave whose every member is dead and none running draws no box at all
   *  (ruling 5), so an entry here is never empty on that account.
   *  The header count is its length. */
  entries: Entry[];
  /** CR-CRU-096 §S5 — the members this box DRAWS, in the server's published
   *  order. A window on `entries`, never a re-ordering of it. For a wave box
   *  it is UNBUDGETED: every running or actionable member, in published
   *  order. The box's measured room is applied by `dealWaveRows`, in the
   *  box's own binding, so the view never holds the room. For the
   *  `wave: null` LOOSE group it is ALL of `entries`, because that group is
   *  never trimmed. */
  rows: Entry[];
  /** Always `0` in the view: the SCHEDULED remainder the `+N more` pointer
   *  states is the box's own deal's (`dealWaveRows`' `hiddenCount`), which
   *  depends on the measured room. The loose group hides nothing and has no
   *  header to anchor a pointer on. */
  hiddenCount: number;
  /** CR-CRU-096 §S3/AC6 — merged members (`COMPLETED` or
   *  `COMPLETED_UNTRACKED`, AC6a) over the WHOLE wave, the count the roll-up
   *  states. Independent of the trim: `0` means the wave has none, and AC5a
   *  renders no roll-up then. */
  mergedCount: number;
  /** CR-CRU-085 §S2 — the box's track swimlanes, in the tracks'
   *  first-appearance order. The lane SET is the WHOLE membership's distinct
   *  declared `track` labels (`roadmapTableColumns`' rule, AC7), so a lane
   *  whose every member is merged is still published, with no `rows`; a
   *  lane's `rows` are a subset of the box's own unbudgeted `rows`, in the
   *  same published order. A lane is one bucket of `dealWaveRows`' even
   *  deal: what it draws is its head of queue first, then its share of the
   *  room. In a MULTI-TRACK project (`projectTracks` holds more than one
   *  track) every wave publishes one lane per track its
   *  live members declare — ONE lane or more — so a single-track wave still
   *  names its track. Otherwise it is EMPTY unless the wave itself reports
   *  more than one track — one track, or none, draws no lane chrome. It is
   *  EMPTY for a wave whose members declare no track, and always EMPTY for
   *  the `wave: null` loose group, which has no box to lane and draws its
   *  rows flat (AC18a). */
  lanes: FocusedReleaseWaveLane<Entry>[];
  /** CR-CRU-085 §S3/AC9 — the rows drawn in the wave BODY, OUTSIDE the lane
   *  grid: the IMPLICIT SOLO LANE (`DN-model-b-language.md`, LOCKED:
   *  "`track` absent = implicit solo lane (no UI noise, byte-identical lens
   *  output)"), so they carry no lane, no label and no divider. Together with
   *  the lanes' `rows` they are `rows` ENTIRE, in the same published order —
   *  one pass puts every row in exactly one bucket, so no drawn member can be
   *  drawn nowhere. With no lanes published this is ALL of `rows`, which is
   *  the flat list CR-CRU-078 draws. */
  soloRows: Entry[];
  /** The drawn rows that carry the `no track` marker: in a multi-track
   *  project, each of `rows` that declares no track and is not merged, the
   *  loose group's included, in the published order. ALWAYS EMPTY in a
   *  project declaring one track or none (the implicit solo lane). */
  untrackedRows: Entry[];
}

/** CR-CRU-085 §S2 — ONE track's swimlane inside a wave box: the declared
 *  track id the lane is labelled with, and that track's share of the rows the
 *  box draws (possibly none). */
export interface FocusedReleaseWaveLane<Entry = unknown> {
  track: string;
  rows: Entry[];
}

/** CR-CRU-078 §S4/§S5 — everything zones 2 and 3 draw for ONE focused
 *  release: its membership in authored order, that membership grouped into
 *  waves, what it delivered, and the tracks it reports. */
export interface FocusedReleaseView<Entry = unknown> {
  version: string;
  kind: ReleaseGateKind;
  date: string;
  dateState: GateDateResult["state"];
  members: Entry[];
  waves: FocusedReleaseWave<Entry>[];
  /** CR-CRU-096 §S7/AC22 — the wave labels this release spans, compressed into
   *  runs by `compressWaveRuns`. The delivered summary joins them with `", "`;
   *  the label COUNT it states the noun from is `waves.length`, not this. */
  waveRuns: string[];
  /** CR-CRU-096 §S4/AC12b — the ONE row in the whole zone marked `next`: the
   *  first actionable member among the rows the zone draws, in the published
   *  order across every wave (the loose group included, AC12c). `null` when
   *  the focused release draws no actionable row. */
  nextCr: string | null;
  crCount: number;
  packages: ReleasePackage[] | undefined;
  /** `empty` (delivered none) and `absent` (pre-CR-CRU-084) stay distinct. */
  packagesState: "listed" | "empty" | "absent";
  /** The distinct declared tracks of this release's members. */
  tracks: string[];
  /** The PROJECT's distinct declared tracks, read over the whole queue the
   *  view was given — every release, status and lifecycle — by the same rule
   *  as `declaredTracks` (src/store.ts), in first-appearance order. More than
   *  one makes the project multi-track. */
  projectTracks: string[];
}

/** §S1 AC5 — the browser's state-based mirror of `isDeadCr` in
 *  `src/types.ts`: dead iff `lifecycle.state` is `VOID` or `SUPERSEDED`.
 *  A null/undefined entry or lifecycle, or an unrecognised state, is live. */
export declare function isDeadCr(
  entry: { lifecycle?: { state?: string } | null } | null | undefined,
): boolean;

export declare function focusedReleaseView<Entry = unknown>(
  gate: ReleaseStripGate | null | undefined,
  releases: readonly unknown[] | null | undefined,
  entries: readonly Entry[] | null | undefined,
): FocusedReleaseView<Entry>;

/** A wave box's measured inputs, all pixels. */
export interface WaveDealMetrics {
  /** The room the box may fill. */
  room: number;
  /** The box's own chrome, its header and its roll-up. */
  head: number;
  /** One row. */
  rowHeight: number;
  /** The gap between two rows, in the body and in a lane. */
  rowGap: number;
  /** An empty lane cell's padding, without its divider. */
  laneChrome: number;
  /** The divider every lane but the last draws. */
  laneDivider: number;
  /** The lane grid's gap between two lanes. */
  laneGap: number;
  /** A lane's minimum height: its tallest label. */
  laneMinHeight: number;
  /** The `+N more` pointer's own line. */
  pointerHeight: number;
}

/** Which of a wave box's members it draws, how many scheduled members it
 *  leaves to the `+N more` pointer, and how many scheduled rows it dealt. */
export interface WaveDeal<Entry = unknown> {
  rows: Entry[];
  hiddenCount: number;
  budget: number;
}

/** The even deal of ONE wave box's rows within its measured room — pure.
 *  `box.entries` is the wave's members in published order; `box.laneTracks`
 *  its lanes in drawn order (`[]` for an unlaned box). A member's bucket is
 *  its lane when its declared track is one of `laneTracks`, else the
 *  untracked bucket; an unlaned box is one bucket.
 *
 *  Any metric missing, non-finite or negative, or a `room` or `rowHeight`
 *  not above zero, is unmeasured: `{ rows: [], hiddenCount: 0, budget: 0 }`.
 *
 *  Height with every drawn row counted, each gap once where the layout draws
 *  it, with `stack(k, h, g) = k·h + max(k − 1, 0)·g`: a lane cell i of L
 *  holding n rows is `laneChrome + (i < L ? laneDivider : 0) +
 *  stack(n, rowHeight, rowGap)`; the grid `Σ max(laneMinHeight, cell) +
 *  (L − 1)·laneGap`; the body's children are the grid (laned only), each row
 *  outside a lane (`rowHeight`) and the pointer (`pointerHeight`), with a
 *  `rowGap` between each; the box is `head` + the body. A box fits when its
 *  height ≤ `room`; the pointer's line is always reserved.
 *
 *  Every running member is drawn and uses room. Scheduled members are the
 *  actionable ones (pending, not dead); every bucket holding one draws its
 *  head even past the room, then the deal goes round-robin — lanes in
 *  `laneTracks` order, untracked last — stopping at the first row that does
 *  not fit. Merged and dead members are never drawn nor counted. `rows` is
 *  the drawn members in published order; `budget` the scheduled rows dealt;
 *  `hiddenCount` the scheduled members left undealt. */
export declare function dealWaveRows<Entry = unknown>(
  box: { entries: readonly Entry[]; laneTracks: readonly string[] } | null | undefined,
  metrics: Partial<WaveDealMetrics> | null | undefined,
): WaveDeal<Entry>;

/** CR-CRU-096 §S7/AC22/AC22a/AC22b — a set of wave labels as the delivered
 *  summary states it: ascending by leading-integer reading, maximal
 *  consecutive runs compressed to `first–last` (U+2013), a label with no
 *  numeric reading joining no run and following in first-appearance order.
 *  Non-string and empty labels are dropped; the caller joins with `", "`. */
export declare function compressWaveRuns(
  labels: readonly (string | null | undefined)[] | null | undefined,
): string[];

/** CR-CRU-078 §S5/AC12 — the columns zone 3 shows for the rows it was given:
 *  `wave` only across waves, `track` only across reported tracks. Given the
 *  project's declared tracks (`FocusedReleaseView.projectTracks`) and more
 *  than one of them, `track` shows when the rows declare one track or more,
 *  and never when they declare none. `track` is always the last column. */
export declare function roadmapTableColumns(
  entries: readonly unknown[] | null | undefined,
  projectTracks?: readonly string[] | null,
): string[];

/** CR-CRU-078 §S5/AC11 — the CR's own H1 without the leading id the row
 *  already carries; `""` for an absent title, and never truncated. */
export declare function briefCrTitle(
  title: string | null | undefined,
  cr: string | null | undefined,
): string;

/** CR-CRU-078 AC27 — CR-CRU-091's SECOND axis as one badge, or `null` when the
 *  entry declares none. Never replaces the derived `status`. */
export declare function lifecycleBadge(
  lifecycle: { state?: unknown; by?: unknown; reason?: unknown } | null | undefined,
  timeZone?: string,
): { state: "SUPERSEDED" | "VOID"; text: string } | null;

/** CR-CRU-078 §S4 — the terse status a flowchart node states as TEXT; `""` for
 *  an unrecognised value, which supports no claim. */
export declare function crStatusMark(status: string | null | undefined): string;

/** CR-CRU-102 §S1/AC1/AC2 — one dependency id in the BARE form the approved
 *  design draws, derived from the two ids compared and never from a known
 *  prefix: the common leading text trimmed back to the last non-digit, and
 *  the dependency's remainder returned only when it is entirely digits.
 *  Otherwise the FULL published id, which is what a synthetic board with no
 *  numeric tail renders (AC7). `""` for a dependency that is not a string;
 *  the full id when the ROW's id is not one, because nothing can be compared.
 *  RENDERING ONLY — `dependsOn` keeps full ids on the wire (AC3). */
export declare function bareDependencyId(
  cr: string | null | undefined,
  dependency: string | null | undefined,
): string;

/** CR-CRU-109 §S1/AC8 — how many dependency ids a wave row STATES before the
 *  COUNT of the rest, and the ONE place the number is spelled. TWO, by §S1's
 *  measurement of the live wave box (three ids leave it at 321.0px against
 *  the design's ~300px, two bring it to 292.5px). DISPLAY ONLY: `dependsOn`
 *  keeps every full id and zone 3 still states the whole set. */
export declare const DEPENDENCY_ANNOTATION_CAP: number;

export declare function livenessGlyph(agent: CrucibleAgentLike): LivenessGlyphResult;

export declare function routeParse(pathname: string): RouteState;

export declare function workspaceTabs(project: WorkspaceProjectLike): WorkspaceTab[];

/** The project's tabs in their two labelled groups, in band order. */
export declare const TAB_GROUPS: ReadonlyArray<{ readonly name: string; readonly tabs: readonly string[] }>;

export declare function projectStatus(project: ProjectRollupLike): ProjectStatus;

export declare function projectRollupLabel(project: ProjectRollupLike): string;

export declare function projectActivity(
  project: ActivityProjectLike,
  now: number,
  inactiveMs: number,
): ProjectActivityResult;

export declare function orderProjects<T extends OrderableProjectLike>(projects: T[]): T[];

export declare function emptyStates(state: EmptyStateInput): EmptyStateResult | null;

export declare function pairTransitions<T extends TransitionEventLike>(
  events: T[],
): Array<TransitionMarker<T>>;

/** A run is a test run; every other event kind is never drawn or counted as one. */
export declare function isTestRun(e: { kind: string }): boolean;

/** One chip of folded runs: the latest run of a sequence of consecutive
 *  repeats (the very object passed in) and how many runs the sequence holds. */
export interface FoldedRunChip<T> {
  run: T;
  count: number;
}

/** Folds consecutive repeated settled runs (oldest first) into chips, in
 *  input order. Two consecutive runs repeat when they share an `agentId` and
 *  either neither is aborted and their `passed`/`failed`/`total` are all
 *  equal, or both are aborted (whatever their figures). Pure; non-array
 *  input gives `[]`. */
export declare function foldRepeatedRuns<T>(runs: readonly T[]): FoldedRunChip<T>[];
export declare function foldRepeatedRuns(runs: unknown): FoldedRunChip<unknown>[];

// CR-CRU-011 C4 — §S0b timeline plan integration + §S3 history lens (pure).
export interface LensRunLike {
  id: string;
  projectKey: string;
  agentId: string;
  kind: string;
  timestamp: number;
  failed: number;
  context?: {
    cycleId?: number;
    wave?: string | null;
    cycle?: string;
  };
}

export interface LensPlanCycleLike {
  id: number;
  label: string;
  kind?: string;
  status: string;
  activatedAt?: number;
  doneAt?: number;
  // §S3 — a recorded plan change's fields (absent on an untouched cycle).
  reason?: string;
  cause?: string;
  specRef?: string;
  changeKind?: string;
}

export interface LensPlanLike {
  planId: number | string;
  // CR-CRU-026 §S3.3 — real server field (toPlan() stamps it); optional
  // ONLY for legacy undeclared-plan fixtures, which keep bare-cycleId
  // linkage semantics.
  projectKey?: string;
  cr: string;
  status: "open" | "closed" | "aborted";
  wave?: string;
  track?: string;
  cycles: LensPlanCycleLike[];
  merge?: { commit: string };
  // CR-CRU-020 §S1.1 — real server field (Plan.closedAt), consumed by the
  // lens to order CR groups within a wave newest-first.
  closedAt?: number;
  // §S2b — an aborted plan's record (absent before it was recorded).
  reason?: string;
  cause?: string;
  specRef?: string;
}

// CR-CRU-026 §S3.3 — keys are compound `<projectKey> <cycleId>` strings
// (space-separated, matching the pairTransitions convention; safe because
// UUID-shaped project keys cannot contain spaces and string keys cannot
// collide with the bare numeric legacy keys) for declared plans, bare
// numeric cycle ids for legacy undeclared ones.
export declare function planCycleIndex<
  P extends LensPlanLike,
>(plans: P[]): Map<number | string, { cycle: P["cycles"][number]; plan: P }>;

export type TimelineRow<
  E extends LensRunLike,
  P extends LensPlanLike,
> =
  | { kind: "marker"; marker: TransitionMarker<E & TransitionEventLike> }
  | { kind: "cycle-span-open"; cycle: P["cycles"][number]; plan: P }
  | { kind: "declared-marker"; cycle: P["cycles"][number]; plan: P }
  | { kind: "card"; event: E };

export declare function timelineRows<
  E extends LensRunLike & TransitionEventLike,
  P extends LensPlanLike,
>(events: E[], plans: P[]): Array<TimelineRow<E, P>>;

export interface LensCycleNode<E extends LensRunLike> {
  id?: number;
  label: string;
  status: string;
  // §S3 — a recorded plan change's fields (absent on an untouched cycle).
  reason?: string;
  cause?: string;
  specRef?: string;
  changeKind?: string;
  runs: E[];
}

export interface LensCrNode<E extends LensRunLike> {
  cr: string;
  source: "declared" | "inferred";
  status?: "open" | "closed" | "aborted";
  track?: string;
  merge?: { commit: string };
  // CR-CRU-020 §S1.1 — passthrough of Plan.closedAt (declared nodes only).
  closedAt?: number;
  // §S2b — passthrough of an aborted plan's record (declared nodes only).
  reason?: string;
  cause?: string;
  specRef?: string;
  cycles: Array<LensCycleNode<E>>;
  rollup: { done: number; total: number };
}

export interface LensWaveNode<E extends LensRunLike> {
  wave: string;
  source: "declared" | "inferred";
  state: { label: string; chips: string[] } | null;
  tracks: Array<{ track: string; crs: Array<LensCrNode<E>> }> | null;
  crs: Array<LensCrNode<E>>;
}

export interface WorkflowLensResult<E extends LensRunLike> {
  waves: Array<LensWaveNode<E>>;
  ungrouped: E[];
}

export declare function workflowLens<E extends LensRunLike>(input: {
  plans: LensPlanLike[];
  events: E[];
}): WorkflowLensResult<E>;

// CR-CRU-007 §S4.0 (FINAL re-baseline) — purely tier-contextual presentation;
// the storage-key helper is gone with the removed mode switch.
export type DrillinMode = "Detail" | "Density";

export declare function drillinDefaultMode(tier: string): DrillinMode;

// CR-CRU-007 §S4 items 1 & 3 — Density-mode pure helpers.
export interface FoldSuiteLike {
  name: string;
  status: string;
}

export interface DigestLeafLike {
  name: string;
  status: string;
  failure?: { message: string } | undefined;
}

/**
 * One digest entry. `kind` discriminates at runtime: "leaf" entries carry
 * `leaf`; "group" entries carry `message`/`leaves`/`extraCount`. Declared
 * flat (all fields present) so call sites can read either side after a
 * runtime `kind` check without a type-guard dance.
 */
export interface DigestEntry<T extends DigestLeafLike> {
  kind: "leaf" | "group";
  /** the pass/pending/uniquely-failing leaf (kind "leaf") */
  leaf: T;
  /** the shared failure.message (kind "group") */
  message: string;
  /** the grouped leaves, input order (kind "group") */
  leaves: T[];
  /** leaves.length - 1 — the "+N identical" count (kind "group") */
  extraCount: number;
}

export declare function foldSuites(suites: FoldSuiteLike[]): string[];

export declare function digestFailures<T extends DigestLeafLike>(
  leaves: T[],
): Array<DigestEntry<T>>;

// CR-CRU-007 §S1 — agent-role icon tinting (pure). CR-CRU-059 §S0 renamed the
// type `PhaseRole` -> `AgentRole`; `agentRole()` was already correctly named.
export type AgentRole = "red" | "green" | "verify" | "fix" | null;

// CR-CRU-044 §S2 / CR-CRU-057 §S3 — classification by the STORED role only;
// an absent (undefined/null) role is unclassified, never id-derived.
export declare function agentRole(agent: {
  agentId: string;
  role?: string | null;
}): AgentRole;

// CR-CRU-028 §S1 — auto-coarsening level-colored coverage-trend buckets (pure).
export declare const COVERAGE_LEVEL_ORANGE_MAX: number;
export declare const COVERAGE_LEVEL_YELLOW_MAX: number;

export type CoverageLevelClass = "orange" | "yellow" | "green";

export declare function coverageLevelClass(percent: number): CoverageLevelClass;

export interface CoverageTrendPoint {
  day: string;
  percent: number;
}

export interface CoarsenedCoverageBucket {
  level: "day" | "week" | "month";
  bucketKey: string;
  day: string;
  percent: number;
  isLatest: boolean;
}

export declare function coarsenCoverageTrend(
  points: CoverageTrendPoint[],
): CoarsenedCoverageBucket[];

// CR-CRU-028 §S2 — drill-down accordion + per-run heat strip (pure).
export interface UnfoldedCoverageBar {
  level: "day" | "week";
  day: string;
  percent: number;
  /** The raw points this finer bar groups — carried so the drill-down can
   * CASCADE (re-scope onto them to unfold a revealed bar one level deeper). */
  members: CoverageTrendPoint[];
}

export declare function unfoldCoverageBucket(
  points: CoverageTrendPoint[],
  bucketKey: string,
  level: "day" | "week" | "month",
): UnfoldedCoverageBar[];

export declare function unfoldCoverageSubset(
  members: CoverageTrendPoint[],
  parentLevel: "day" | "week" | "month",
): UnfoldedCoverageBar[];

export interface CoverageHeatSliceLike {
  id: string;
  projectKey: string;
  tier: string;
  timestamp: number;
  coverageLines?: number;
}

export interface CoverageHeatSlice {
  eventId: string;
  percent: number;
  level: CoverageLevelClass;
}

export declare function coverageHeatSlices(
  events: CoverageHeatSliceLike[],
  projectKey: string,
  day: string,
): CoverageHeatSlice[];

// ── The Timeline tab ──────────────────────────────────────────────────────

export interface TimelineStretch {
  since: number;
  until: number;
}

export interface TimelineCostLike {
  source: "board" | "harness";
  notional?: boolean;
  usd: number;
}

export interface TimelineSessionLike {
  id: string;
  startedAt: number;
  endedAt?: number;
  cap?: { costUsd?: number };
  cost?: TimelineCostLike | null;
  spend?: Array<{ at: number; cost: TimelineCostLike }>;
}

export declare const TIMELINE_MOST_MS: number;
export declare const TIMELINE_LEAST_MS: number;
export declare function timelineFitView(extent: { first: number; last: number }): TimelineStretch;
export declare function timelineSessionLost(
  session: { endedAt?: number; status?: string; lastSeen?: number },
  orchestrators: boolean,
  lostAfterMs: number | null,
  now: number,
): boolean;
export declare const TIMELINE_ASK_AGAIN_MS: number;
export declare function timelineLostAskDue(
  sessions: ReadonlyArray<{ endedAt?: number; status?: string; lastSeen?: number }>,
  lostAfterMs: number | null,
  atWork: { lastSeen: number; lostAfterMs: number; lost?: boolean } | null | undefined,
  now: number,
  failedAt?: number | null,
): boolean;
export declare function thresholdAsks<
  A extends { projectKey: string; agentId: string; lastSeen?: number; liveness?: string; role?: string },
>(
  agents: readonly A[],
  sessionOf: (agent: A) => { status?: string; lastSeen?: number; role?: string; actor?: string } | undefined,
  windowOf: (projectKey: string) => { staleAfterMs: number; tombstoneAfterMs: number; pruneAfterMs: number },
  asked: ReadonlyMap<string, { tries: number; last: number }>,
): { thresholds: Array<{ key: string; askAt: number }>; next: number };
export declare function timelineExtentAt(
  extent: { first: number; last: number; atWork?: { lastSeen: number; lostAfterMs: number; restLast?: number; lost?: boolean } },
  now: number,
  lost?: boolean,
): { first: number; last: number };
export interface TimelineFarSessionLike {
  id: string;
  lane: string;
  cr?: string;
  startedAt: number;
  endedAt?: number;
}
export interface TimelineFarRunLike {
  lane: string;
  cr?: string;
  at: number;
  durationMs?: number;
  outcome: string;
}
export interface TimelineFarStateLike {
  session: string;
  at: number;
  state: string;
}
export declare function timelineRunStart(run: { at: number; durationMs?: number }): number;
export declare function timelineFarCrs(
  records: {
    sessions?: readonly TimelineFarSessionLike[];
    runs?: readonly TimelineFarRunLike[];
    cycles?: ReadonlyArray<{ cr: string; startedAt: number; endedAt?: number }>;
    states?: readonly TimelineFarStateLike[];
  },
  viewMs: number,
  now: number,
  onShow?: number,
  crowd?: number,
): Set<string>;
export declare function timelineCrWork<S extends TimelineFarSessionLike>(
  sessions: readonly S[],
  runs: readonly TimelineFarRunLike[],
  far: ReadonlySet<string>,
  now: number,
  states?: readonly TimelineFarStateLike[],
): Array<{
  id: string;
  lane: string;
  cr: string;
  startedAt: number;
  endedAt: number;
  sessions: S[];
  runs: number;
  failed: number;
  states: Record<string, number>;
}>;
export declare function timelineZoomView(view: TimelineStretch, which: "in" | "out"): TimelineStretch;
export declare function timelineCanZoom(view: TimelineStretch, which: "in" | "out"): boolean;
export declare function timelineReadsToMake(asked: readonly TimelineStretch[], view: TimelineStretch): TimelineStretch[];
export declare function timelineAxisTicks(
  since: number,
  until: number,
  timeZone?: string,
): Array<{ at: number; label: string; dayNamed: boolean }>;
export declare function timelineSessionRows(
  sessions: readonly TimelineSessionLike[],
  now: number,
): { rows: Map<string, number>; count: number };
export declare function timelineIdleSpells(
  sessions: readonly TimelineSessionLike[],
  now: number,
): Array<{ start: number; end: number }>;
/** A role's lane's words about a scope: not started, done, abandoned, end unknown. */
export declare function timelineLaneWords(
  sessions: readonly TimelineSessionLike[],
  scope: { first: number; last: number },
  now: number,
  runs?: ReadonlyArray<{ at: number }>,
): Array<{ word: string; start: number; end: number }>;
/** Every word a role's lane says about a scope, idle included, one at a time, sorted. */
export declare function timelineLaneSays(
  sessions: readonly TimelineSessionLike[],
  scope: { first: number; last: number },
  now: number,
  runs?: ReadonlyArray<{ at: number }>,
): Array<{ word: string; start: number; end: number }>;
export declare function timelineOrchestratorIdle(
  sessions: readonly TimelineSessionLike[],
  started: readonly TimelineSessionLike[],
  now: number,
  telemetryWholeSince?: number,
): Array<{ start: number; end: number }>;
export declare function timelineLaneSpend(sessions: readonly TimelineSessionLike[]): {
  sessions: number;
  costs: TimelineCostLike[];
  unpriced: number;
  capUsd?: number;
  over: boolean;
};
export declare function timelineLaneOrder<T extends { id: string; kind: "role" | "orchestrator" | "unknown"; role?: string }>(
  lanes: readonly T[],
): T[];
export declare function timelineSpendRise(
  session: TimelineSessionLike & { cost: TimelineCostLike },
  now: number,
  telemetryWholeSince?: number,
): { rise: "reported" | "straight"; points: Array<{ at: number; usd: number }>; capUsd?: number; over: boolean };
export interface TimelineLineParts {
  day: string;
  hour: number;
  minute: number;
}
export declare function timelineLineTick(viewMs: number, widthPx: number): number;
export declare function timelineLineSnap(at: number, tickMs: number, timeZone?: string): number;
export declare function timelineLineClamp(at: number, first: number, now: number): number;
export declare function timelineLineParts(at: number, timeZone?: string): TimelineLineParts;
export declare function timelineLineFromParts(parts: TimelineLineParts, timeZone?: string): number;
export declare function timelineLineStep(at: number, unit: "day" | "hour" | "minute", by: 1 | -1, timeZone?: string): number;
export declare function timelineSpendAt(session: TimelineSessionLike, at: number, now: number, telemetryWholeSince?: number): { usd: number; approx: boolean } | null;
export declare function timelineSpendSumAt(
  sessions: TimelineSessionLike[],
  at: number,
  now: number,
  telemetryWholeSince?: number,
): { costs: Array<TimelineCostLike & { approx: boolean }>; unpriced: number };
export declare function timelineAtWork<S extends TimelineSessionLike>(sessions: S[], at: number, now: number): S[];
export declare function timelineCrsAtWork(sessions: Array<TimelineSessionLike & { cr?: string; role: string }>, at: number, now: number): Array<{ cr: string; roles: string[] }>;
export declare function timelineLaneWordAt(
  sessions: Array<TimelineSessionLike & { status?: string }>,
  scope: { first: number; last: number },
  at: number,
  now: number,
  runs?: Array<{ at: number }>,
): "not-started" | "idle" | "done" | "abandoned" | "end-unknown" | null;
export declare const TIMELINE_JOIN_PX: number;
export interface TimelinePartyLike {
  address: string;
  project: string;
  role?: string;
  external?: boolean;
  projectKey?: string;
  orchestrator?: string;
}
export interface TimelineMessageLike {
  store: string;
  id: number;
  at: number;
  subject: string;
  from: TimelinePartyLike;
  recipients: readonly TimelinePartyLike[];
}
export interface TimelineLink {
  kind: "start" | "report" | "message";
  among: "agents" | "projects";
  from: string;
  to: string;
  at: number;
  session?: string;
  message?: { store: string; id: number };
  subject?: string;
  cc?: boolean;
}
export interface TimelineLinkGroup<L extends { kind: string; among: string; from: string; to: string; at: number }> {
  kind: L["kind"];
  among: L["among"];
  from: string;
  to: string;
  at: number;
  last: number;
  links: L[];
}
export declare function timelineLinks(
  records: {
    sessions?: ReadonlyArray<{ id: string; lane: string; startedAt: number; endedAt?: number; status: string; dispatchedBy?: string }>;
    messages?: readonly TimelineMessageLike[];
  },
  projectKey: string,
): TimelineLink[];
export declare function timelineOtherProjects(
  messages: readonly TimelineMessageLike[],
  projectKey: string,
): Array<{ lane: string; address: string; project: string; projectKey?: string }>;
export declare function timelineJoinLinks<L extends { kind: string; among: string; from: string; to: string; at: number }>(
  links: readonly L[],
  view: { since: number; until: number },
  widthPx: number,
): Array<TimelineLinkGroup<L>>;
export type TimelineScopeLike = { kind: "cr"; cr: string } | { kind: "wave"; release: string; wave: string } | { kind: "release"; release: string };
export declare function timelineAddressOf(shown: {
  view: { since: number; until: number } | null;
  scope: TimelineScopeLike | null;
  fitted: boolean;
}): string;
export declare function timelineAddressRead(
  search: string,
  queue: ReadonlyArray<{ cr: string; release: string | null; wave: string }>,
): { scope: TimelineScopeLike } | { view: { since: number; until: number } } | null;
export interface TimelinePartyNamed {
  address: string;
  project: string;
}
export declare function timelineMessageFacts(
  message: TimelineMessageLike & { inReplyTo?: number; answeredAt?: number },
  messages: ReadonlyArray<TimelineMessageLike>,
): {
  subject: string;
  from: TimelinePartyNamed;
  to: TimelinePartyNamed[];
  cc: TimelinePartyNamed[];
  at: number;
  answers: null | { subject: string | null };
  answeredAt: number | null;
};
export declare function timelineLinkFacts<L extends { kind: string; among: string; from: string; to: string; at: number; subject?: string }>(
  group: TimelineLinkGroup<L>,
): {
  kind: string;
  from: string;
  to: string;
  toCount: number;
  fromCount: number;
  first: number;
  last: number;
  items: Array<{ at: number; from: string; to: string; subject: string | null }>;
};
export declare function timelineHandoffFacts(
  link: TimelineLink,
  sessions: ReadonlyArray<{ id: string; agentId: string; role: string; startedAt: number; endedAt?: number; status: string; cost?: TimelineCostLike }>,
): Record<string, unknown>;
export declare function timelineRunFacts(run: {
  agentId: string;
  kind: string;
  outcome: string;
  tier?: string;
  total?: number;
  failed?: number;
  durationMs?: number;
  cycleId?: number;
  cr?: string;
}): {
  suite: string;
  total: number | null;
  passed: number | null;
  failed: number | null;
  lengthMs: number | null;
  agentId: string;
  cycleId: number | null;
  cr: string | null;
  outcome: string;
};
export declare function timelineSessionFacts(
  session: { id: string; agentId: string; role: string; startedAt: number; endedAt?: number; status: string; model?: string; cost?: TimelineCostLike; cap?: { costUsd?: number } },
  runs: ReadonlyArray<{ session?: string; outcome: string }>,
  now: number,
): Record<string, unknown>;
export declare const TIMELINE_FLAG_RANK: readonly string[];
export type TimelineFlagLike = { kind: "event"; type: string; at: number } | { kind: "gate"; outcome: string; at: number };
export declare function timelineFlagIcon(flag: TimelineFlagLike): string;
export declare const TIMELINE_CHAR_PX: number;
export declare const TIMELINE_ICON_PX: number;
export declare const TIMELINE_ICON_NUMBER_GAP_PX: number;
export declare const TIMELINE_ICON_CLEAR_PX: number;
export declare function timelineFlagsNumber(n: number): string;
export declare function timelineFlagsDrawnPx(n: number): number;
export declare function timelineJoinFlags<F extends TimelineFlagLike>(
  flags: readonly F[],
  view: { since: number; until: number },
  widthPx: number,
): Array<{ at: number; last: number; icon: string; flags: F[] }>;
export declare function noun(n: number, word: string): string;
export interface GoalCardFacts {
  goal: string;
  summary: "registered" | "none" | "unreadable";
  withdrawn: boolean;
  promise: string;
  under: string | null;
  title: string;
  release: string | null;
  crs: number;
  points: number;
  merged: number;
  unpointed: number;
  figures: string;
}
export declare function goalCard(
  goal: string,
  read: { goals?: ReadonlyArray<{ id: string; promise?: string; under?: string; withdrawn?: true }>; undescribed?: readonly string[] } | null,
  entries: ReadonlyArray<{ goal?: string; points?: number; status?: string; lifecycle?: { state?: string } | null }>,
  release: string | null,
): GoalCardFacts;
