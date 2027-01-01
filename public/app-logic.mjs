// CR-CRU-006 §S3/§S4 — pure app-logic for the Crucible v2 SPA.
// ES module (no build step): imported directly by tests, and attached to
// `window.CrucibleLogic` for the nomodule VanJS shell (app.js) to consume.
// Shapes documented in tests/app-logic.d.ts.

/** Chip / agent-row filtering — projectKey and agentId apply as AND. */
export function filterEvents(events, filters) {
  return events.filter((e) => {
    if (filters.projectKey !== undefined && filters.projectKey !== null) {
      if (e.projectKey !== filters.projectKey) return false;
    }
    if (filters.agentId !== undefined && filters.agentId !== null) {
      if (e.agentId !== filters.agentId) return false;
    }
    return true;
  });
}

/** Storyboard card labels — "just now" under 10s, then s/m/h/d tiers. */
export function relativeTime(ts, now) {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * CR-CRU-091 §S1/AC3 — the ONE way a git-sourced release date is rendered.
 *
 * Takes epoch SECONDS, the unit BOTH `releasedAt` (a tag's own commit date)
 * and `targetAt` (a proposal's declared target) are stored in, and answers the
 * day as ISO `YYYY-MM-DD` — the same day form `coverageHeatSlices` already
 * uses below and the storyboard's gate dates use. A day, because that is what
 * a release date is: no clock component, and no locale, which would render one
 * ledger differently per viewer.
 *
 * The day is read in `timeZone`, the board's own zone (an IANA name, the
 * `timeZone` its health answers), never the browser's. Without one, or with
 * `UTC`, it is the UTC day. An instant (a ship, a start, a forecast date) is
 * passed the board's zone; a declared target is a calendar date, stored as
 * that day's UTC midnight, and is always read with none.
 *
 * Two conventions on one surface renders 1970: `releasedAt = 1787149125` is
 * 2026-08-19 in seconds and 1970-01-21 read as milliseconds. So no call site
 * constructs a date from either field itself — it calls this.
 *
 * An ABSENT or unusable value renders the EMPTY STRING, never a date: an
 * undeclared `targetAt` has no day to show, and conjuring 1970-01-01 out of it
 * would be the very lie this formatter exists to prevent. A real 0 is still a
 * real date.
 */
export function formatReleaseDate(epochSeconds, timeZone) {
  if (typeof epochSeconds !== "number" || !Number.isFinite(epochSeconds)) return "";
  return zonedReading(epochSeconds * 1000, timeZone).day;
}

/**
 * Whole calendar days from `from` to `to`, both ISO `YYYY-MM-DD` days as
 * `formatReleaseDate` answers them: negative when `to` comes first.
 */
export function calendarDaysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The instant (epoch MILLISECONDS) a declared target's day ends in the board's
 * `timeZone`: the midnight there that begins the next calendar day. The target
 * (epoch SECONDS) is a calendar date, read as declared; with no zone, or
 * `UTC`, its day ends at the next UTC midnight. An absent or unusable target
 * answers `NaN`.
 */
export function targetDayEnd(targetAt, timeZone) {
  const date = formatReleaseDate(targetAt);
  if (date === "") return Number.NaN;
  const next = Date.parse(`${date}T00:00:00Z`) + 86_400_000;
  // The zone's offset at an instant: its wall clock there, read as UTC, less the instant.
  const offset = (ms) => {
    const { day, clock } = zonedReading(ms, timeZone);
    return Date.parse(`${day}T${clock}:00Z`) - ms;
  };
  // Read again at the first guess, so a change of offset that night is followed.
  return next - offset(next - offset(next));
}

/** One `Intl.DateTimeFormat` per zone, built on first use. */
const ZONED_FORMATS = new Map();

/**
 * An instant (epoch MILLISECONDS) as a wall-clock reading in `timeZone`: its
 * ISO day `YYYY-MM-DD` and its 24-hour clock `HH:MM`. No zone, or `UTC`, reads
 * UTC; the browser's own zone is never consulted.
 */
function zonedReading(ms, timeZone) {
  if (timeZone === undefined || timeZone === null || timeZone === "UTC") {
    const iso = new Date(ms).toISOString();
    return { day: iso.slice(0, 10), clock: iso.slice(11, 16) };
  }
  let format = ZONED_FORMATS.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    ZONED_FORMATS.set(timeZone, format);
  }
  const part = {};
  for (const { type, value } of format.formatToParts(new Date(ms))) part[type] = value;
  return {
    day: `${part.year.padStart(4, "0")}-${part.month}-${part.day}`,
    clock: `${part.hour}:${part.minute}`,
  };
}

/**
 * How a shipped release shipped, in one line, the same wherever the board
 * reads it: the ship day, then the outcome against the declared target day
 * with the whole days it was off (`shipped 12-06 · 1 day ahead of
 * 12-07`), or that no target was declared (`shipped 12-06 · no target
 * declared`). Days are `formatReleaseDate`'s `MM-DD`: the ship's in the
 * board's `timeZone`, the target's as declared. `forecast` is the
 * shipped forecast (`deliveredAt` in epoch SECONDS, `outcome`,
 * `outcomeDays`); `targetAt` is the release's target, epoch SECONDS, or
 * absent.
 */
export function shippedOutcomeText(forecast, targetAt, timeZone) {
  const shipped = `shipped ${formatReleaseDate(forecast.deliveredAt, timeZone).slice(5)}`;
  const outcome = forecast.outcome;
  if (outcome !== "ahead" && outcome !== "on-time" && outcome !== "behind") {
    return `${shipped} · no target declared`;
  }
  const target = formatReleaseDate(targetAt).slice(5);
  if (outcome === "on-time") return target === "" ? `${shipped} · on time` : `${shipped} · on time for ${target}`;
  const n = typeof forecast.outcomeDays === "number" ? forecast.outcomeDays : 0;
  const days = `${n} day${n === 1 ? "" : "s"}`;
  if (target === "") return `${shipped} · ${days} ${outcome}`;
  return `${shipped} · ${days} ${outcome === "ahead" ? "ahead of" : "behind"} ${target}`;
}

/**
 * When a release started (its branch was cut), in one phrase, the same
 * wherever the board reads it: `started <MM-DD>`, the day being
 * `formatReleaseDate`'s own answer for `startedAt` (epoch SECONDS) in the
 * board's `timeZone`. A release never started, or a start that is not a usable
 * epoch, renders the empty string.
 */
export function releaseStartedText(startedAt, timeZone) {
  const day = formatReleaseDate(startedAt, timeZone).slice(5);
  return day === "" ? "" : `started ${day}`;
}

/**
 * A recorded moment's clock time, `HH:MM` in the board's `timeZone` (UTC
 * without one), the same zone the board's dated values use
 * (`formatReleaseDate`), so one record never reads differently per viewer. A
 * moment from another day in that zone than `now` carries its day ahead of the
 * clock (`YYYY-MM-DD HH:MM`), that day being `formatReleaseDate`'s own answer.
 * Epoch MILLISECONDS in (a record's `timestamp`); an unusable value renders the
 * empty string.
 */
export function clockTime(ts, now, timeZone) {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return "";
  const { day, clock } = zonedReading(ts, timeZone);
  return day === formatReleaseDate(now / 1000, timeZone) ? clock : `${day} ${clock}`;
}

/**
 * CR-CRU-078 §S3/AC6/AC7 — what date ONE release gate carries, resolved once
 * so the render draws an answer instead of re-deciding per call site.
 *
 * `kind` is DECLARED by the caller, never sniffed from the record: the strip
 * iterated either `releases` (shipped) or `releaseProposals` (proposed) and
 * already knows which. A shape sniff could not tell an undated pre-CR-080
 * ledger row from a proposal with no declared target, and those are different
 * facts about different things.
 *
 * The answer is a STATE, not a bare string, because "" alone cannot say why it
 * is empty. Three separable outcomes:
 *   - `dated`    — the field carries a usable epoch; `date` is its day: a
 *                  ship's in the board's `timeZone`, a target's as declared.
 *   - `absent`   — the field is not there. For a proposal that is AC6's
 *                  explicit "no target declared"; for a shipped row it is an
 *                  undated legacy tag. `field` says which.
 *   - `unusable` — the field IS there but is not a usable epoch: a data
 *                  defect, which must not be read as a plan nobody authored.
 *
 * `date` is always `formatReleaseDate`'s own answer for the one field, so the
 * two cannot drift and a second formatter cannot creep in (AC30).
 *
 * AC7 — no forecast: the ONLY input is the gate's own authored field. Nothing
 * else in the payload can become a date, least of all a proposal's
 * `timestamp`, which is when the RECORD was created and not when anything is
 * meant to ship. The confidence-gated P50/P80 band is CR-CRU-022, unshipped.
 */
export function resolveGateDate(record, kind, timeZone) {
  const field = kind === "shipped" ? "releasedAt" : kind === "proposed" ? "targetAt" : null;
  const raw = field !== null && record !== null && record !== undefined ? record[field] : undefined;
  // A ship is an instant, read in the board's zone; a target is a calendar
  // date and never goes through one.
  const date = formatReleaseDate(raw, field === "releasedAt" ? timeZone : undefined);
  let resolution;
  if (raw === undefined || raw === null) resolution = "absent";
  else resolution = date === "" ? "unusable" : "dated";
  return { kind, field, state: resolution, date };
}

/**
 * CR-CRU-078 §S9/AC28 — the strip's ONE sequence: every shipped release in
 * ascending ship order, then every live proposal ascending by version, one
 * MONOTONIC run with the proposals last. No sort and no merge — the two
 * published orders are preserved, one of them read backwards.
 *
 * CR-CRU-091 §S1 fixed the two reads' directions OPPOSITE — `listReleases`
 * newest-first, `listReleaseProposals` ascending by version — and that is
 * exactly why a bare concatenation is NOT the sequence. Appending an ascending
 * list to a descending one yields an unsorted one: the strip rendered
 * `Start → 0.1.3 → 0.1.2 → 0.1.1 → 0.1.0 → 0.2.0 → End`, ship dates decreasing
 * left to right and then jumping to the future (CR-078 §S9's own correction,
 * 2026-08-28, after VERIFY found it).
 *
 * So the SHIPPED leg is walked in REVERSE here, into ascending ship order; the
 * proposed leg is already ascending by version; and the two are continuous.
 * `listReleases` keeps its newest-first contract — CR-091 owns it — so the
 * reversal is the CONSUMER's job and belongs in the one function that renders a
 * single sequence. It is not a re-SORT: no key is compared and no record moves
 * relative to another within its leg, so AC28's prohibition on re-ordering
 * either published half still holds. A declared target contradicting version
 * order stays where the proposals read put it.
 *
 * A gate is the pair (which release, what date) and nothing else this cycle:
 * `version` (a shipped row's `version`, a proposal's `label`) plus
 * `resolveGateDate`'s answer for its OWN authored field. Membership, waves and
 * packages belong to zones 2/3, which read the records themselves.
 *
 * AC29 needs no de-duplication here and must not grow one: CR-091 retires a
 * consumed proposal in the SAME transaction that records the release, and
 * `refetchRoadmap` reads the ledger BEFORE the proposals, so no interleaving
 * can hand this function both records for one version. A filter would hide
 * that data defect rather than surface it.
 */
export function releaseStripGates(releases, proposals, timeZone) {
  const gates = [];
  const legs = [
    { records: releases, kind: "shipped", label: "version", reversed: true },
    { records: proposals, kind: "proposed", label: "label", reversed: false },
  ];
  for (const leg of legs) {
    const records = Array.isArray(leg.records) ? leg.records : [];
    for (let step = 0; step < records.length; step++) {
      // Walked by index rather than reversed into a copy: the caller's array is
      // its own state slice, and `.reverse()` would mutate it in place.
      const record = records[leg.reversed ? records.length - 1 - step : step];
      const resolved = resolveGateDate(record, leg.kind, timeZone);
      const version = record === null || record === undefined ? undefined : record[leg.label];
      // A proposal whose branch is cut carries its start's day in the board's
      // zone; a gate never started carries no `started` at all.
      const started =
        leg.kind === "proposed" && record !== null && record !== undefined
          ? formatReleaseDate(record.startedAt, timeZone)
          : "";
      gates.push({
        version: typeof version === "string" ? version : "",
        kind: leg.kind,
        date: resolved.date,
        dateState: resolved.state,
        ...(started !== "" ? { started, startedAt: record.startedAt } : {}),
      });
    }
  }
  return gates;
}

/**
 * CR-CRU-078 §S2/AC5 + §S4/§S5/AC10 — which gate the strip is FOCUSED on, and
 * therefore which release zones 2 and 3 follow. There is exactly one notion of
 * focus on this surface and this is it.
 *
 * `focusedVersion` is the release the USER clicked, when there is one. It wins
 * over the default, and a version no longer in the sequence (a proposal a
 * release just consumed, a project switch) falls back rather than focusing
 * nothing — a strip with gates and no focus would blank the two zones below it
 * on a data change the user did not make.
 *
 * The default is "the release in progress": the FIRST live proposal, since
 * proposals arrive ascending by version, so the first is the next release to
 * ship and CR-091 gives it the `waves[]` zone 2 draws. With nothing proposed
 * there is no release in flight, so the strip lands on the newest shipped tag —
 * the LAST gate, since `releaseStripGates` puts the shipped leg in ascending
 * ship order. *Corrected with §S9 on 2026-08-28: this said "index 0, which
 * `listReleases`' newest-first order puts there", which was true only of the
 * unreversed leg. Landing on index 0 of the fixed sequence would focus the
 * OLDEST release ever shipped and, on a 20-release board, land the window on
 * offset 0 — the exact failure AC5 names.*
 *
 * -1 for an empty sequence: no gate exists to focus, and 0 would name one.
 */
export function releaseStripFocusIndex(gates, focusedVersion) {
  if (!Array.isArray(gates) || gates.length === 0) return -1;
  if (typeof focusedVersion === "string" && focusedVersion !== "") {
    const chosen = gates.findIndex((gate) => gate.version === focusedVersion);
    if (chosen >= 0) return chosen;
  }
  const proposed = gates.findIndex((gate) => gate.kind === "proposed");
  return proposed >= 0 ? proposed : gates.length - 1;
}

/**
 * CR-CRU-078 §S2/AC3 — how many WHOLE gates the strip's MEASURED track holds.
 *
 * Both arguments are measurements (the track's own box, and the pitch of the
 * CSS-owned ruler the strip renders): `floor` is the whole-container invariant
 * itself, since the remainder is a REMAINDER and becomes AC4's tag, never a
 * fraction of a drawn container.
 *
 * An unmeasurable strip yields 0 — deliberately NOT a fallback constant. A
 * default that happens to fit today is exactly the hardcoding §S2 forbids: the
 * available width changes when the project rail collapses (CR-093), and a
 * constant would keep claiming the old one.
 */
export function stripWindowSize(availableWidth, gatePitch) {
  if (typeof availableWidth !== "number" || !Number.isFinite(availableWidth)) return 0;
  if (typeof gatePitch !== "number" || !Number.isFinite(gatePitch)) return 0;
  if (availableWidth <= 0 || gatePitch <= 0) return 0;
  return Math.floor(availableWidth / gatePitch);
}

/**
 * CR-CRU-078 §S2/AC4/AC5 — the strip's page window: where it starts, how many
 * gates it shows, and how many are hidden on each side.
 *
 * The windows are a PAGE GRID of `size`: `offset` is always a multiple of it,
 * so a click pages by a whole window (AC4) and the landing window is the page
 * that CONTAINS the focus rather than one offset from it (AC5). A requested
 * offset is snapped onto the grid and clamped to the last page, which is what
 * makes repeated clicks at either end idempotent instead of drifting into
 * offsets no window occupies.
 *
 * `size` in the RESULT is the VISIBLE count — `min(pageSize, what is left)` —
 * because the last page of a non-multiple sequence is short. It is never
 * rounded up: a window is short, or it is full; it is never partly a gate.
 *
 * `earlier`/`later` are the hidden counts AC4 renders as its two tags, and a
 * zero there is the reason a tag is ABSENT rather than disabled. An unmeasured
 * strip (`size` 0) hides nothing by this contract: with no window to page
 * into, a tag would promise a view that cannot exist.
 */
export function releaseStripPage({ count, size, focusIndex, offset }) {
  const total = typeof count === "number" && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const pageSize = typeof size === "number" && Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;
  if (total === 0 || pageSize === 0) return { size: 0, offset: 0, earlier: 0, later: 0 };
  const anchor =
    typeof offset === "number" && Number.isFinite(offset)
      ? offset
      : typeof focusIndex === "number" && Number.isFinite(focusIndex)
        ? focusIndex
        : 0;
  const lastStart = Math.floor((total - 1) / pageSize) * pageSize;
  const start = Math.min(Math.floor(Math.max(anchor, 0) / pageSize) * pageSize, lastStart);
  const visible = Math.min(pageSize, total - start);
  return { size: visible, offset: start, earlier: start, later: total - start - visible };
}

/** Agent rail dot + tombstone marker. tombstoned carries diedAgo from lastSeen. */
export function livenessGlyph(agent) {
  if (agent.liveness === "tombstoned") {
    return {
      cls: "o",
      tombstone: true,
      diedAgo: relativeTime(agent.lastSeen, Date.now()),
    };
  }
  return { cls: agent.liveness === "online" ? "g" : "y", tombstone: false };
}

/** §S2 hash-free History routing. Unknown paths fall back to home. */
export function routeParse(pathname) {
  const parts = pathname.split("/").filter((p) => p.length > 0);
  let overlay;
  if (parts.length >= 2 && parts[parts.length - 2] === "run") {
    overlay = decodeURIComponent(parts.pop());
    parts.pop();
  }
  // CR-CRU-014 §S3 — /p/<key>/roadmap: the Roadmap is a workspace TAB, not an
  // overlay, so the trailing `roadmap` segment rides on the workspace route
  // as a tab hint (mirrors how /run/<id> rides as `overlay`).
  let roadmap = false;
  if (parts[0] === "p" && parts.length >= 3 && parts[2] === "roadmap") {
    roadmap = true;
  }
  // CR-CRU-022 §S5 — /p/<key>/roadmap/analytics: the Roadmap pane's analytics
  // STATE (F14¾), riding the roadmap route exactly as /run/<id> rides a
  // pane, so Back and deep links reach it with no second mechanism.
  const analytics = roadmap && parts.length >= 4 && parts[3] === "analytics";
  // /p/<key>/roadmap/analytics/indices: the same pane on its Indices tab.
  const indices = analytics && parts.length >= 5 && parts[4] === "indices";
  // /p/<key>/timeline: the Timeline tab, at an address of its own.
  const timeline = parts[0] === "p" && parts.length >= 3 && parts[2] === "timeline";
  if (parts[0] === "p" && parts.length >= 2) {
    const route = { page: "workspace", projectKey: decodeURIComponent(parts[1]) };
    if (overlay !== undefined) route.overlay = overlay;
    if (roadmap) route.roadmap = true;
    if (timeline) route.timeline = true;
    if (analytics) route.analytics = true;
    if (indices) route.indices = true;
    return route;
  }
  const route = { page: "home" };
  // CR-CRU-012 §S2 — /manage: home renders BENEATH, the Projects manager
  // slide-over above (same overlay-composition shape as /run/<id>).
  if (parts[0] === "manage") route.manage = true;
  if (overlay !== undefined) route.overlay = overlay;
  return route;
}

// CR-CRU-007 §S5.2 — Agents dropped: agents nest under the workspace's
// Project pane instead of owning a tab.
// CR-CRU-076 §S1 — Roadmap LEADS the band (fixed order
// "Roadmap · Workflow · Runs · Coverage · Compile · BDD"): a project begins
// with roadmap creation — the CR backlog is registered up front, at design
// time — while Workflow is the RUNTIME view of that roadmap executing, so
// the origin document leads and the runtime views follow. Supersedes
// CR-CRU-021 §S1 AC1 (Workflow-first), which predated the Roadmap tab;
// CR-CRU-021 §S1 AC2 (the workspace LANDS on the Workflow pane) is
// untouched — the landing is hard-coded, never TAB_NAMES[0]. Workflow is
// still NEVER gated — enabled for both project types, same as Runs/Compile.
// The tabs stand in two labelled groups (storyboard F44, A): *work*, the
// work as planned, under way and as it happened, and *tests*, what the tests
// found. The Timeline stands in the work group; it is never gated.
export const TAB_GROUPS = [
  { name: "work", tabs: ["Roadmap", "Workflow", "Timeline"] },
  { name: "tests", tabs: ["Runs", "Coverage", "Compile", "BDD"] },
];
const TAB_NAMES = TAB_GROUPS.flatMap((g) => g.tabs);

/**
 * §S4 workspace tabs — fixed order; BDD disabled unless frontend project.
 * §S1 addendum (CR-CRU-007): the Coverage tab gates like BDD — disabled with
 * a hint until the project has green-regression coverage data
 * (`latestCoverageEventId` present, same field the v2 projects listing
 * emits), enabled once it exists.
 */
export function workspaceTabs(project) {
  return TAB_NAMES.map((name) => {
    if (name === "Coverage") {
      const hasCoverage =
        project.latestCoverageEventId !== undefined &&
        project.latestCoverageEventId !== null;
      return hasCoverage
        ? { name, disabled: false }
        : { name, disabled: true, hint: "coverage lands with the first green regression" };
    }
    return {
      name,
      disabled: name === "BDD" && project.type !== "frontend",
    };
  });
}

/**
 * The BDD tab's index: the BDD-bearing runs among `events`, newest first. A
 * run is BDD-bearing when it is a test run whose framework is
 * `playwright-bdd`, whatever filed it — a run of any other framework, or of
 * none, carries no specification.
 * Each row carries only what the index names: when, who, its cycle (null
 * when the run carries none, so the row reads as unbound rather than being
 * hidden or attributed) and its verdict with counts.
 */
export function bddIndexRows(events) {
  return (events ?? [])
    .filter((e) => e.kind === "test" && e.framework === "playwright-bdd")
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((e) => {
      const cycleId = e.context?.cycleId ?? e.cycleId;
      const label = e.context?.cycle;
      const hasLabel = typeof label === "string" && label.length > 0;
      const cycle =
        typeof cycleId === "number"
          ? hasLabel
            ? `cycle ${cycleId} · ${label}`
            : `cycle ${cycleId}`
          : null;
      const passed = e.passed ?? 0;
      const failed = e.failed ?? 0;
      const pending = e.pending ?? 0;
      return {
        id: e.id,
        timestamp: e.timestamp,
        agentId: e.agentId,
        cycle,
        verdict: failed > 0 ? "fail" : passed > 0 ? "pass" : "pending",
        passed,
        failed,
        pending,
      };
    });
}

/**
 * CR-CRU-044 §S2 / CR-CRU-057 §S3 — classify by the STORED role, and by
 * nothing else. A declared role (the agent's own, or the one stamped onto
 * the event at ingest, §S1) is the ONLY classification input: when `role` is
 * present (non-null, non-undefined) it decides, including when it maps to no
 * tint ("ORCHESTRATOR"/"report" render neutral) or is unrecognized. When no
 * role is declared the result is unclassified (null) — CR-CRU-057 deleted
 * the id-shape fallback outright, so a name NEVER resolves a role.
 *
 * CR-CRU-059 §S0 — the field is `role` fleet-wide; `agentRole()` keeps its
 * name, which was correct from the start.
 */
const ROLE_TINTS = {
  RED: "red",
  GREEN: "green",
  FIX: "fix",
  VERIFY: "verify",
  ORCHESTRATOR: null,
  report: null,
};

export function agentRole(agent) {
  const role = agent?.role;
  if (role === undefined || role === null) return null;
  return Object.prototype.hasOwnProperty.call(ROLE_TINTS, role)
    ? ROLE_TINTS[role]
    : null;
}

/**
 * The one place that decides how a project's last run reads and which tone it
 * carries, so the status line's words and its colour can never disagree.
 * Each kind is worded as itself: a compile result by its error count (warnings
 * are never shown), an aborted test run as aborted, and a test run — or a
 * brief that names no kind — by its ratio. `tone` is "pass", "fail" or null
 * (no run yet, or an aborted run: neither pass nor fail).
 *
 * The line reads as if lint records did not exist: when the last run is a
 * lint record the newest run that is not one (`lastEventNotLint`) is read
 * instead; with none, the lint record is worded as lint, never as a compile
 * verdict.
 */
export function projectStatus(project) {
  let last = project.lastEvent;
  if (last === null || last === undefined) return { text: "no runs yet", tone: null };
  const isLint = (e) => typeof e.lint === "string" && e.lint !== "";
  if (isLint(last)) {
    const notLint = project.lastEventNotLint;
    if (notLint !== null && notLint !== undefined) {
      last = notLint;
    } else {
      const rel = relativeTime(last.timestamp, Date.now());
      const errors = last.errors ?? 0;
      if (errors === 0) return { text: `lint clean · ${rel}`, tone: "pass" };
      const noun = errors === 1 ? "lint error" : "lint errors";
      return { text: `✗ ${errors} ${noun} · ${rel}`, tone: "fail" };
    }
  }
  const rel = relativeTime(last.timestamp, Date.now());
  if (last.kind === "compile") {
    const errors = last.errors ?? 0;
    if (errors === 0) return { text: `✓ compiled · ${rel}`, tone: "pass" };
    const noun = errors === 1 ? "error" : "errors";
    return { text: `✗ ${errors} ${noun} · ${rel}`, tone: "fail" };
  }
  if (last.status === "aborted") return { text: `⊘ aborted · ${rel}`, tone: null };
  if (last.failed > 0) {
    return { text: `✗ ${last.failed} failed of ${last.total} · ${rel}`, tone: "fail" };
  }
  return { text: `✓ green · ${last.passed}/${last.total} · ${rel}`, tone: "pass" };
}

/** Project rollup card sub-label. */
export function projectRollupLabel(project) {
  return projectStatus(project).text;
}

/**
 * CR-CRU-007 §S5.1 — activity state rule (user-locked round 13, pure).
 * A project is `active` while it has ≥1 live (online/stale) agent; with none
 * left it turns `inactive` once now − lastActivity EXCEEDS the timeout.
 * `lastActivity` = max(project's last event timestamp, agents' last-seen).
 */
export function projectActivity(project, now, inactiveMs) {
  const agents = project.agents ?? [];
  let lastActivity = project.lastEventAt ?? 0;
  for (const agent of agents) {
    if (agent.lastSeen > lastActivity) lastActivity = agent.lastSeen;
  }
  const hasLiveAgent = agents.some(
    (a) => a.liveness === "online" || a.liveness === "stale",
  );
  const active = hasLiveAgent || now - lastActivity <= inactiveMs;
  return { active, lastActivity };
}

/**
 * CR-CRU-007 §S5.1 — projects-row badge ordering: most-recently-active
 * first, inactive last (each group by lastActivity descending). Pure — never
 * mutates the input array.
 */
export function orderProjects(projects) {
  return [...projects].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return b.lastActivity - a.lastActivity;
  });
}

/** Storyboard F1 empty states — no-projects wins over no-runs. */
export function emptyStates(state) {
  if (state.projects.length === 0) return { kind: "no-projects" };
  if (state.events.length === 0) return { kind: "no-runs" };
  return null;
}

/**
 * CR-CRU-007 §S2 (re-baselined, STREAK-BASED) — RED→GREEN transition markers
 * (= Cycles), pure pairing. Same projectKey + same agent stem (agentId with a
 * trailing -RED|-GREEN|-FIX suffix stripped, case-insensitive), runs
 * timestamp-ordered: ONE marker per MAXIMAL failing streak closed by its
 * FIRST subsequent passing run within 24h of the streak's FIRST fail. The
 * marker's RED counts come from the streak's FIRST failing run; intermediate
 * failing runs are absorbed into the same cycle (never paired separately);
 * pass-after-pass never creates a marker. Input order agnostic; never
 * mutates the input array.
 */
export function pairTransitions(events) {
  const CYCLE_WINDOW_MS = 24 * 60 * 60 * 1000;
  const stemRaw = (agentId) => String(agentId).replace(/-(RED|GREEN|FIX)$/i, "");
  const stemKey = (agentId) => stemRaw(agentId).toLowerCase();
  // CR-CRU-200 §S3 — an aborted run's counts are not a verdict: it opens no
  // streak and closes none.
  const sorted = events
    .filter((event) => isTestRun(event) && event.status !== "aborted")
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);
  const markers = [];
  // projectKey + stem -> the FIRST failing run of the currently-open streak.
  const openStreaks = new Map();
  for (const event of sorted) {
    const groupKey = `${event.projectKey} ${stemKey(event.agentId)}`;
    if (event.failed > 0) {
      // A failing run opens a streak (or is absorbed into the open one).
      if (!openStreaks.has(groupKey)) openStreaks.set(groupKey, event);
      continue;
    }
    // A passing run always CLOSES the group's open streak; it only yields a
    // marker when it lands within 24h of the streak's first fail. A pass
    // with no open streak (pass-after-pass) pairs nothing.
    const firstFail = openStreaks.get(groupKey);
    if (firstFail === undefined) continue;
    openStreaks.delete(groupKey);
    if (event.timestamp - firstFail.timestamp > CYCLE_WINDOW_MS) continue;
    markers.push({
      redEvent: firstFail,
      greenEvent: event,
      projectKey: firstFail.projectKey,
      stem: stemRaw(firstFail.agentId),
    });
  }
  return markers;
}

// CR-CRU-007 §S4.0 (round-10 revision) — tier-default drill-in mode.
// The BROAD tier group (regression, e2e) opens in Density; every other tier
// (unit / module / integration — the focused cycle runs) opens in Detail.
// Single-argument on purpose: NO code path selects the mode from test count.
const BROAD_TIERS = new Set(["regression", "e2e"]);

/** §S4.0 — contextual default: "Density" for broad tiers, else "Detail". */
export function drillinDefaultMode(tier) {
  return BROAD_TIERS.has(tier) ? "Density" : "Detail";
}

// CR-CRU-007 §S4.0 FINAL re-baseline: the mode badge/switch is removed
// entirely — presentation is purely tier-contextual, so there is nothing to
// persist and no storage-key helper anymore.

// CR-CRU-007 §S4.1 — failures float / green folds (pure). Returns the names
// of suites (input order) whose status is "fail" — the suites Density mode
// auto-expands. A 0-failure run returns [] (every suite folds); "pending" is
// NOT "fail", so pending-only suites fold too.
export function foldSuites(suites) {
  return suites.filter((s) => s.status === "fail").map((s) => s.name);
}

// CR-CRU-007 §S4.3 — failure digest (pure). Groups 2+ failed leaves sharing
// an IDENTICAL failure.message into one {kind:"group"} entry (placed at the
// first grouped leaf's position, leaves in input order, extraCount =
// leaves.length - 1 — the "+N identical" label count); every other leaf
// (pass, pending, or a uniquely-failing leaf) passes through as
// {kind:"leaf", leaf} in input order. Never mutates the input.
export function digestFailures(leaves) {
  const messageCounts = new Map();
  for (const leaf of leaves) {
    const message = leaf.status === "fail" ? leaf.failure?.message : undefined;
    if (typeof message === "string") {
      messageCounts.set(message, (messageCounts.get(message) ?? 0) + 1);
    }
  }
  const groupsByMessage = new Map();
  const entries = [];
  for (const leaf of leaves) {
    const message = leaf.status === "fail" ? leaf.failure?.message : undefined;
    if (typeof message === "string" && (messageCounts.get(message) ?? 0) >= 2) {
      let group = groupsByMessage.get(message);
      if (group === undefined) {
        group = { kind: "group", message, leaves: [], extraCount: 0 };
        groupsByMessage.set(message, group);
        entries.push(group);
      }
      group.leaves.push(leaf);
      group.extraCount = group.leaves.length - 1;
    } else {
      entries.push({ kind: "leaf", leaf });
    }
  }
  return entries;
}

// ── CR-CRU-028 §S1 — auto-coarsening level-colored coverage-trend buckets ──

/** DN §3.2 coverage ramp thresholds (pinned): orange < 65, yellow [65,80),
 * green >= 80. */
export const COVERAGE_LEVEL_ORANGE_MAX = 65;
export const COVERAGE_LEVEL_YELLOW_MAX = 80;

/** DN §3.2 — orange/yellow/green ramp classification for a coverage percent. */
export function coverageLevelClass(percent) {
  if (percent < COVERAGE_LEVEL_ORANGE_MAX) return "orange";
  if (percent < COVERAGE_LEVEL_YELLOW_MAX) return "yellow";
  return "green";
}

/**
 * CR-CRU-028 §S1 — coarsen a date-keyed { day, percent }[] series (oldest→
 * newest) into ≤16 zoom-level bucket bars. `daysAgo` is measured relative to
 * the series' OWN most-recent day (MAX day — deterministic, not wall-clock):
 *   daysAgo < 7            → DAY bucket   (bucketKey = the "YYYY-MM-DD" day)
 *   7 <= daysAgo < 63      → WEEK bucket  (bucketKey = `week-${floor((daysAgo-7)/7)}`)
 *   daysAgo >= 63          → MONTH bucket (bucketKey = `month-${day.slice(0,7)}`)
 * Each bucket's representative { day, percent } is the point with the SMALLEST
 * daysAgo in it (most-recent wins). Buckets are ordered oldest→newest by
 * representative day and capped to the most-recent 16 (oldest dropped first).
 * `isLatest` is true for exactly the final bucket. `level` is the zoom level
 * (day/week/month), driving the per-level width class in the render.
 */
export function coarsenCoverageTrend(points) {
  const series = points ?? [];
  if (series.length === 0) return [];
  let latestDay = series[0].day;
  for (const p of series) if (p.day > latestDay) latestDay = p.day;
  const latestMs = Date.parse(`${latestDay}T00:00:00.000Z`);
  const buckets = new Map();
  for (const p of series) {
    const dayMs = Date.parse(`${p.day}T00:00:00.000Z`);
    const daysAgo = Math.round((latestMs - dayMs) / 86_400_000);
    let level;
    let bucketKey;
    if (daysAgo < 7) {
      level = "day";
      bucketKey = p.day;
    } else if (daysAgo < 63) {
      level = "week";
      bucketKey = `week-${Math.floor((daysAgo - 7) / 7)}`;
    } else {
      level = "month";
      bucketKey = `month-${p.day.slice(0, 7)}`;
    }
    const existing = buckets.get(bucketKey);
    if (existing === undefined || daysAgo < existing.daysAgo) {
      buckets.set(bucketKey, { level, bucketKey, day: p.day, percent: p.percent, daysAgo });
    }
  }
  const ordered = [...buckets.values()].sort((a, b) =>
    a.day < b.day ? -1 : a.day > b.day ? 1 : 0,
  );
  const capped = ordered.slice(-16);
  return capped.map((b, i) => ({
    level: b.level,
    bucketKey: b.bucketKey,
    day: b.day,
    percent: b.percent,
    isLatest: i === capped.length - 1,
  }));
}

/** CR-CRU-028 §S2 — the top-level bucketKey a raw point folds into, using the
 * SAME day/week/month classification `coarsenCoverageTrend` applies against
 * the whole series' latest day (`latestMs`). */
function topBucketKey(day, latestMs) {
  const dayMs = Date.parse(`${day}T00:00:00.000Z`);
  const daysAgo = Math.round((latestMs - dayMs) / 86_400_000);
  if (daysAgo < 7) return day;
  if (daysAgo < 63) return `week-${Math.floor((daysAgo - 7) / 7)}`;
  return `month-${day.slice(0, 7)}`;
}

/**
 * CR-CRU-028 §S2 — produce the finer bars hidden inside an ALREADY-SCOPED
 * subset of raw `{ day, percent }` points, given the `parentLevel` of the
 * bucket/bar being unfolded (oldest→newest):
 *   month → WEEK bars: the subset grouped into 7-day windows RE-ANCHORED to
 *     the subset's own most-recent day (representative = the most-recent
 *     point in each window).
 *   week  → DAY bars: one bar per raw point in the subset, verbatim.
 *   day   → [] (a day unfolds to a per-run heat strip, not finer bars).
 * Each finer bar's `level` is forced to the next-finer zoom level regardless
 * of its own age, and carries `members` — the raw points it groups — so the
 * drill-down accordion can CASCADE (unfold a revealed bar one level deeper by
 * re-scoping onto its `members`, DN §3.3 continuous drill).
 */
function finerBarsOf(subset, parentLevel) {
  if (subset.length === 0) return [];
  const byDay = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
  if (parentLevel === "week") {
    return subset
      .slice()
      .sort(byDay)
      .map((p) => ({ level: "day", day: p.day, percent: p.percent, members: [p] }));
  }
  if (parentLevel === "month") {
    let subLatest = subset[0].day;
    for (const p of subset) if (p.day > subLatest) subLatest = p.day;
    const subLatestMs = Date.parse(`${subLatest}T00:00:00.000Z`);
    const windows = new Map();
    for (const p of subset) {
      const dayMs = Date.parse(`${p.day}T00:00:00.000Z`);
      const daysAgo = Math.round((subLatestMs - dayMs) / 86_400_000);
      const win = Math.floor(daysAgo / 7);
      const existing = windows.get(win);
      if (existing === undefined) {
        windows.set(win, { rep: { day: p.day, percent: p.percent, daysAgo }, members: [p] });
      } else {
        existing.members.push(p);
        if (daysAgo < existing.rep.daysAgo) {
          existing.rep = { day: p.day, percent: p.percent, daysAgo };
        }
      }
    }
    return [...windows.values()]
      .sort((a, b) => byDay(a.rep, b.rep))
      .map((w) => ({
        level: "week",
        day: w.rep.day,
        percent: w.rep.percent,
        members: w.members.slice().sort(byDay),
      }));
  }
  return [];
}

/**
 * CR-CRU-028 §S2 — unfold a TOP-LEVEL coverage bucket one zoom level finer,
 * for the drill-down accordion. Takes the raw `{ day, percent }[]` series, the
 * clicked bucket's `bucketKey`, and its `level`, and returns the finer bars
 * (oldest→newest) hidden inside it (see `finerBarsOf` for the month→week /
 * week→day rules). A day-level bucket returns [] (heat strip instead). Each
 * finer bar carries `members` so a revealed bar can itself be drilled deeper.
 */
export function unfoldCoverageBucket(points, bucketKey, level) {
  const series = points ?? [];
  if (series.length === 0) return [];
  let latestDay = series[0].day;
  for (const p of series) if (p.day > latestDay) latestDay = p.day;
  const latestMs = Date.parse(`${latestDay}T00:00:00.000Z`);
  const subset = series.filter((p) => topBucketKey(p.day, latestMs) === bucketKey);
  return finerBarsOf(subset, level);
}

/**
 * CR-CRU-028 §S2 — cascade helper: unfold a REVEALED drill bar one level finer
 * by re-scoping onto the `members` it already carries (its own subset of raw
 * points), applying the SAME month→week / week→day rules `unfoldCoverageBucket`
 * uses at the top level. This is what lets the drill-down continue past the
 * first level (month→week→day→heat strip, DN §3.3) without re-deriving the
 * top-level bucketKey a revealed bar no longer has.
 */
export function unfoldCoverageSubset(members, parentLevel) {
  return finerBarsOf(members ?? [], parentLevel);
}

/**
 * CR-CRU-028 §S2 — the per-run HEAT SLICES for a project's coverage DAY bar:
 * every within-retention `regression`-tier event on that UTC day carrying a
 * numeric `coverageLines`, in chronological (ascending-timestamp) order, each
 * classified by its OWN coverage level. Events for other projects, other days,
 * non-regression tiers, or with no coverage payload are excluded. An empty
 * result marks the day bar as retention-dimmed (no live run to drill into).
 */
export function coverageHeatSlices(events, projectKey, day) {
  return (events ?? [])
    .filter(
      (e) =>
        e.projectKey === projectKey &&
        e.tier === "regression" &&
        typeof e.coverageLines === "number" &&
        new Date(e.timestamp).toISOString().slice(0, 10) === day,
    )
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((e) => ({
      eventId: e.id,
      percent: e.coverageLines,
      level: coverageLevelClass(e.coverageLines),
    }));
}

// ── CR-CRU-011 C4 — §S0b timeline plan integration + §S3 history lens ──────

// Shared agent-stem helpers (same rule pairTransitions uses): a trailing
// -RED|-GREEN|-FIX suffix stripped, case-insensitive.
const agentStemRaw = (agentId) => String(agentId).replace(/-(RED|GREEN|FIX)$/i, "");

/** Numeric-first ordering for wave/track labels ("track-2" < "track-10"). */
function numericLabelCompare(a, b) {
  const num = (s) => {
    const m = /\d+/.exec(String(s));
    return m === null ? Number.POSITIVE_INFINITY : Number(m[0]);
  };
  const d = num(a) - num(b);
  return d !== 0 ? d : String(a).localeCompare(String(b));
}

/** CR-CRU-026 §S3.3 — a plan cycle's index key: COMPOUND
 * `<projectKey> <cycleId>` (space-separated, the same convention
 * pairTransitions uses) for declared plans (cycle ids are PER-PROJECT
 * and must not collide across projects on the home feed). The space is
 * collision-safe: projectKey is always UUID-shaped and cannot contain
 * spaces, and the string keys cannot collide with the bare-number
 * legacy keys. Legacy plans with NO projectKey keep the pre-026
 * bare-id key (matched by cycleId alone), preserving their original
 * linkage semantics. */
const planCycleIndexKey = (plan, cycleId) =>
  plan.projectKey === undefined ? cycleId : `${plan.projectKey} ${cycleId}`;

/** §S3.3 — resolve an EVENT's (projectKey, cycleId) against the index:
 * the compound key first, then the legacy bare-id fallback (only ever
 * populated by undeclared-projectKey plans). */
const planCycleLookupKey = (index, event) => {
  const cycleId = event.context?.cycleId;
  const compound = `${event.projectKey} ${cycleId}`;
  return index.has(compound) ? compound : cycleId;
};

/** §S0b — (projectKey, cycleId) → {cycle, plan} across plans (§S3.3
 * compound keys — see planCycleIndexKey). */
export function planCycleIndex(plans) {
  const index = new Map();
  for (const plan of plans ?? []) {
    for (const cycle of plan.cycles ?? []) {
      index.set(planCycleIndexKey(plan, cycle.id), { cycle, plan });
    }
  }
  return index;
}

/**
 * §S0b — the Runs timeline row plan (pure). Runs linked to a KNOWN plan
 * cycle via `context.cycleId` are the declared plan's territory: they NEVER
 * feed the streak heuristic (suppression), and the cycle's boundary renders
 * declaratively — an open-span header above an ACTIVE cycle's linked runs,
 * a declared marker row above a `done` cycle's. Unlinked runs keep the
 * CR-007 §S2 heuristic byte-identical; with no plans the output is exactly
 * the pre-CR-011 marker+card interleave.
 */
export function timelineRows(events, plans) {
  const index = planCycleIndex(plans);
  const isLinked = (e) =>
    typeof e.context?.cycleId === "number" && index.has(planCycleLookupKey(index, e));
  // CR-CRU-026 §S3.4 — capability-conditional heuristic: a project that
  // DECLARES plans narrates cycles ONLY from declared data — its events
  // (linked or not) never feed pairTransitions, so a stray unlinked run
  // renders a plain card, never a phantom pair. Planless projects (and
  // legacy undeclared-projectKey plans) keep the CR-007 heuristic
  // byte-identical.
  const planBacked = new Set();
  for (const plan of plans ?? []) {
    if (plan.projectKey !== undefined) planBacked.add(plan.projectKey);
  }
  const markers = pairTransitions(
    events.filter((e) => !isLinked(e) && !planBacked.has(e.projectKey)),
  );
  const byGreenId = new Map(markers.map((m) => [m.greenEvent.id, m]));
  const rows = [];
  const headed = new Set();
  for (const event of events) {
    const marker = byGreenId.get(event.id);
    if (marker !== undefined) rows.push({ kind: "marker", marker });
    if (isLinked(event)) {
      const cycleKey = planCycleLookupKey(index, event);
      if (!headed.has(cycleKey)) {
        headed.add(cycleKey);
        const { cycle, plan } = index.get(cycleKey);
        if (cycle.status === "active") {
          rows.push({ kind: "cycle-span-open", cycle, plan });
        } else if (cycle.status === "done") {
          rows.push({ kind: "declared-marker", cycle, plan });
        }
      }
    }
    rows.push({ kind: "card", event });
  }
  return rows;
}

/**
 * A run is a test run: milestones, gates, registrations and compile results
 * are events but never runs, so they are never drawn or counted as one.
 */
export function isTestRun(e) {
  return e.kind === "test";
}

/**
 * Folds consecutive repeated settled runs into chips `{ run, count }`, in
 * input order (oldest first). Two consecutive runs repeat when they share an
 * `agentId` and either neither is aborted and their `passed`, `failed` and
 * `total` are all equal, or both are aborted (whatever their figures). A chip
 * carries the LATEST run of its sequence (the object passed in) and the
 * sequence's length. Pure: the input is never mutated; non-array input
 * reads as no runs.
 */
export function foldRepeatedRuns(runs) {
  if (!Array.isArray(runs)) return [];
  const isAborted = (run) => run.status === "aborted";
  const repeats = (previous, run) => {
    if (previous.agentId !== run.agentId) return false;
    if (isAborted(previous) || isAborted(run)) return isAborted(previous) && isAborted(run);
    return (
      previous.passed === run.passed && previous.failed === run.failed && previous.total === run.total
    );
  };
  const chips = [];
  for (const run of runs) {
    const open = chips[chips.length - 1];
    if (open !== undefined && repeats(open.run, run)) {
      open.run = run;
      open.count += 1;
    } else {
      chips.push({ run, count: 1 });
    }
  }
  return chips;
}

/**
 * §S3 — the history lens tree (pure): Wave → [Track] → CR → Cycle.
 * Declared-plan first — where a plan exists the tree IS the plan; inferred
 * fallback (context.wave + agent stem + context.cycle) where none does;
 * runs lacking any linkage land in the ungrouped tail, never dropped.
 */
export function workflowLens({ plans, events }) {
  const index = planCycleIndex(plans);
  const runs = (events ?? []).filter(isTestRun);

  // CR-CRU-013 §S6 — wave labels a qualifying no-mistakes gate has sealed:
  // a `passed` OR `checks-passed` gate event flips the wave to `gated`;
  // `failed`/`cancelled` do NOT. Inferred from events only (zero wave API).
  // CR-CRU-117 §S1 — a gate posted while its run is still going is NOT a
  // verdict: `gate.inFlight === true` is the explicit mark (settled in
  // DN-crucible-wave-track-release.md D3) and excludes the event whatever
  // its outcome, step count or `push` block says. Never a heuristic — both
  // "nine rows" and "has a push" are properties this defect proved
  // unreliable. An UNMARKED gate is a seal (old events carry no mark).
  const gatedWaveLabels = new Set(
    (events ?? [])
      .filter(
        (e) =>
          e.kind === "gate" &&
          e.gate?.inFlight !== true &&
          (e.gate?.outcome === "passed" || e.gate?.outcome === "checks-passed"),
      )
      .map((e) => e.context?.wave)
      .filter((w) => w !== undefined && w !== null)
      .map((w) => String(w)),
  );

  // Split: plan-linked runs attach to their cycles; the rest infer or tail.
  // §S3.3 — keyed by the plan-cycle index key (compound for declared
  // plans, bare cycleId for legacy undeclared ones — see planCycleIndexKey).
  const linkedRuns = new Map(); // index key -> runs (chronological, latest LAST)
  const unlinked = [];
  for (const run of runs) {
    const cycleId = run.context?.cycleId;
    const cycleKey = planCycleLookupKey(index, run);
    if (typeof cycleId === "number" && index.has(cycleKey)) {
      if (!linkedRuns.has(cycleKey)) linkedRuns.set(cycleKey, []);
      linkedRuns.get(cycleKey).push(run);
    } else {
      unlinked.push(run);
    }
  }
  // §S6 #3 (re-baselined 2026-07-17) — a cycle's run list orders
  // CHRONOLOGICALLY (timestamp ascending, latest LAST) regardless of the
  // events array's arrival order; latest-first stays EXCLUSIVELY the
  // History section's wave/CR-group ordering (CR-020 §S1.1).
  for (const list of linkedRuns.values()) {
    list.sort((a, b) => a.timestamp - b.timestamp);
  }

  const waves = new Map(); // wave label -> wave node
  const waveNode = (label) => {
    if (!waves.has(label)) {
      waves.set(label, { wave: label, source: "inferred", state: null, tracks: null, crs: [] });
    }
    return waves.get(label);
  };

  // Declared: one CR node per plan.
  for (const plan of plans ?? []) {
    const cycles = (plan.cycles ?? []).map((cycle) => ({
      id: cycle.id,
      label: cycle.label,
      status: cycle.status,
      // CR-CRU-021 §S3 — timestamp passthrough (server-stamped since
      // CR-011 C4) so history rows can render sealed cycle timers.
      ...(cycle.activatedAt !== undefined ? { activatedAt: cycle.activatedAt } : {}),
      ...(cycle.doneAt !== undefined ? { doneAt: cycle.doneAt } : {}),
      // §S3 — a recorded plan change's fields pass through so history
      // rows can show why the cycle changed (absent on an untouched cycle).
      ...(cycle.reason !== undefined ? { reason: cycle.reason } : {}),
      ...(cycle.cause !== undefined ? { cause: cycle.cause } : {}),
      ...(cycle.specRef !== undefined ? { specRef: cycle.specRef } : {}),
      ...(cycle.changeKind !== undefined ? { changeKind: cycle.changeKind } : {}),
      runs: linkedRuns.get(planCycleIndexKey(plan, cycle.id)) ?? [],
    }));
    const node = {
      cr: plan.cr,
      source: "declared",
      status: plan.status,
      ...(plan.track !== undefined ? { track: plan.track } : {}),
      ...(plan.merge !== undefined ? { merge: plan.merge } : {}),
      // CR-CRU-020 §S1.1 — closedAt passthrough (real server field,
      // Plan.closedAt) so the lens can order CR groups newest-first.
      ...(plan.closedAt !== undefined ? { closedAt: plan.closedAt } : {}),
      // §S2b — an aborted plan's record (absent before it was recorded).
      ...(plan.reason !== undefined ? { reason: plan.reason } : {}),
      ...(plan.cause !== undefined ? { cause: plan.cause } : {}),
      ...(plan.specRef !== undefined ? { specRef: plan.specRef } : {}),
      cycles,
      rollup: {
        done: cycles.filter((c) => c.status === "done").length,
        total: cycles.length,
      },
    };
    const wave = waveNode(plan.wave ?? "");
    wave.source = "declared";
    wave.crs.push(node);
  }

  // Inferred fallback: wave from context.wave, CR from the agent stem,
  // cycle = the context.cycle label. No wave linkage → ungrouped tail.
  const ungrouped = [];
  const inferred = new Map(); // wave   stemKey -> node
  for (const run of unlinked) {
    const waveLabel = run.context?.wave;
    if (waveLabel === undefined || waveLabel === null) {
      ungrouped.push(run);
      continue;
    }
    const stem = agentStemRaw(run.agentId);
    const key = `${waveLabel} ${stem.toLowerCase()}`;
    if (!inferred.has(key)) {
      inferred.set(key, { wave: String(waveLabel), cr: stem, cycleRuns: new Map() });
    }
    const node = inferred.get(key);
    const cycleLabel = run.context?.cycle ?? "";
    if (!node.cycleRuns.has(cycleLabel)) node.cycleRuns.set(cycleLabel, []);
    node.cycleRuns.get(cycleLabel).push(run);
  }
  for (const raw of inferred.values()) {
    const cycles = [...raw.cycleRuns.entries()].map(([label, cycleRuns]) => {
      // CR-CRU-200 §S3 — an aborted run marks no cycle done and reopens none.
      const ordered = cycleRuns
        .filter((run) => run.status !== "aborted")
        .sort((a, b) => a.timestamp - b.timestamp);
      const last = ordered[ordered.length - 1];
      return {
        label,
        status: last !== undefined && last.failed === 0 ? "done" : "active",
        runs: cycleRuns,
      };
    });
    waveNode(raw.wave).crs.push({
      cr: raw.cr,
      source: "inferred",
      cycles,
      rollup: {
        done: cycles.filter((c) => c.status === "done").length,
        total: cycles.length,
      },
    });
  }

  // Per-wave finish: track level (only when >1 distinct track), wave state.
  // CR-CRU-020 §S1.1 — waves render newest-first.
  const orderedWaves = [...waves.values()].sort((a, b) =>
    numericLabelCompare(b.wave, a.wave),
  );
  // Wave labels holding ANY declared plan (open or closed) — the superseded
  // check below must see them even after §S1.3 strips open CR nodes.
  const declaredWaveLabels = new Set((plans ?? []).map((p) => p.wave ?? ""));
  // CR-CRU-125 §S1 — History is keyed on the CR, not on the plan RECORD: a cr
  // holding an `aborted` plan beside an `open` one (the sanctioned abort +
  // re-file recovery path) is LIVE, and the Active view already narrates it.
  // Derived GLOBALLY off the raw `plans` like `declaredWaveLabels` above,
  // because a re-filed plan takes its wave from the caller and need not share
  // the abandoned attempt's wave. Keyed on `cr` so it reaches INFERRED nodes
  // (the inferred-fallback loop above) too: they carry no `status` at all,
  // so the plan-record filter below can never exclude them.
  // The `c.status !== "open"` clause this set stands beside (the `wave.crs`
  // filter below) is
  // retained DELIBERATELY, and not because it still decides anything: §S1
  // mandates that the existing condition stay as-is beneath the new one, and
  // the mutation analysis run against this change proved it an EQUIVALENT
  // mutant — a declared node is built `{cr: plan.cr, status: plan.status}`
  // (the declared-node literal above) and `liveCrs` below is every open
  // plan's `cr`, so
  // `status === "open"` implies its `cr` is in `liveCrs`; no fixture can
  // separate the two and deleting the clause changes no test. It stays as
  // defence in depth — a later reader should neither treat it as
  // load-bearing nor delete it as dead.
  const liveCrs = new Set(
    (plans ?? []).filter((p) => p.status === "open").map((p) => p.cr),
  );
  for (const wave of orderedWaves) {
    const declared = wave.crs.filter((c) => c.source === "declared");
    // CR-CRU-020 §S1.3 — the history lens is closed-plans-only: an OPEN
    // plan's CR node renders solely in the ACTIVE view. The wave itself
    // keeps rendering — its boundary state below still reads ALL declared
    // plans (open ones included), so state inference is unaffected.
    wave.crs = wave.crs.filter((c) => c.status !== "open" && !liveCrs.has(c.cr));
    // CR-CRU-020 §S1.1 — CR groups newest-first within the wave: closed
    // plans by closedAt descending; nodes without a closedAt (inferred, or
    // closed before the field existed) keep filing order (stable sort).
    wave.crs.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
    const tracks = [...new Set(declared.map((c) => c.track).filter((t) => t !== undefined))];
    tracks.sort(numericLabelCompare);
    if (tracks.length > 1) {
      wave.tracks = tracks.map((track) => ({
        track,
        crs: wave.crs.filter((c) => c.track === track),
      }));
      wave.crs = wave.crs.filter((c) => c.track === undefined);
    }
    // Wave boundary state (§S3, inferred from plan states only): running
    // (≥1 open plan) → lanes complete · awaiting review (all closed, no
    // later wave has plans) → superseded (a newer wave opened).
    if (declared.length > 0) {
      const open = declared.filter((c) => c.status === "open");
      if (open.length > 0) {
        // CR-CRU-021 §S6 #5 — a lane's chip reads off its CLOSED material
        // when any exists (history's own state is independent of a same-wave
        // cr still open elsewhere, §S1.3); an all-open lane falls back to
        // its live rollup. ✓ only when the closed material is fully done.
        const chips =
          tracks.length > 0
            ? tracks.map((track) => {
                const lane = declared.filter((c) => c.track === track);
                const closedLane = lane.filter((c) => c.status === "closed");
                const material = closedLane.length > 0 ? closedLane : lane;
                const done = material.reduce((n, c) => n + c.rollup.done, 0);
                const total = material.reduce((n, c) => n + c.rollup.total, 0);
                return closedLane.length > 0 && done === total
                  ? `${track} ✓`
                  : `${track} ${done}/${total}`;
              })
            : [];
        // §S6 #5 — the header's trailing state reads off history's own
        // closed material: any closed plan awaits review; none yet → running.
        const closed = declared.filter((c) => c.status === "closed");
        wave.state = { label: closed.length > 0 ? "awaiting review" : "running", chips };
      } else {
        const superseded = orderedWaves.some(
          (other) =>
            other !== wave &&
            numericLabelCompare(other.wave, wave.wave) > 0 &&
            declaredWaveLabels.has(other.wave),
        );
        wave.state = superseded
          ? { label: "superseded", chips: [] }
          : gatedWaveLabels.has(String(wave.wave))
            ? { label: "gated", chips: [] }
            : { label: "lanes complete · awaiting review", chips: [] };
      }
    }
  }

  // CR-CRU-021 §S6 (cycle 13, gap 2) — a wave with ZERO visible CR nodes
  // (e.g. its only material is an OPEN plan, stripped by §S1.3 above) must
  // render NOTHING: drop it from the lens output entirely, no header-only
  // ghost entry. The superseded detection above reads declaredWaveLabels
  // off the RAW plans list, so it still sees the dropped wave's plan.
  const visibleWaves = orderedWaves.filter(
    (wave) => wave.crs.length > 0 || (wave.tracks ?? []).some((t) => t.crs.length > 0),
  );

  return { waves: visibleWaves, ungrouped };
}

/**
 * The one sealed-gate decision-summary line, worded identically wherever it
 * is shown (the Runs-timeline gate card and the History wave row). Counted by
 * the server off the run's decision records and carried on the events-list
 * brief as `decisionSummary`; absent (no recorded decisions) → null, so no
 * line renders. `1 decision` is singular. `fixed <f>` always appears (even
 * `fixed 0`, so the line is never a bare count); `+ <a> added`,
 * `declined <d>` and the approved-with-a-reason clause appear only when
 * non-zero.
 */
export function gateDecisionSummaryText(summary) {
  if (summary === undefined || summary === null) return null;
  const decisions = `${summary.decisions} ${summary.decisions === 1 ? "decision" : "decisions"}`;
  const added = summary.added > 0 ? ` + ${summary.added} added` : "";
  const declined = summary.declined > 0 ? ` · declined ${summary.declined}` : "";
  const reasoned =
    summary.approvedWithReason > 0
      ? ` · ${summary.approvedWithReason} approved with a reason`
      : "";
  return `${decisions} · fixed ${summary.fixed}${added}${declined}${reasoned}`;
}

/**
 * The stage that stopped a release-gate run: its first `failed` stage, else
 * the `step` of its first stopping finding (a gate that records a finding and
 * lets the run go on has every stage it reached passed). undefined when
 * neither names one.
 */
export function releaseGateStopStage(run) {
  const failed = (run?.stages ?? []).find((s) => s.status === "failed");
  if (failed !== undefined) return failed.stage;
  return (run?.stopped ?? [])[0]?.step;
}

/**
 * A release-gate run in one line: `gate: passed`, `gate: stopped at <stage>`
 * or `gate: <stage> running`, the stage being the one whose status is
 * `running`.
 */
export function releaseGateChipText(run) {
  if (run.outcome === "passed") return "gate: passed";
  if (run.outcome === "stopped") {
    const stage = releaseGateStopStage(run);
    return stage === undefined ? "gate: stopped" : `gate: stopped at ${stage}`;
  }
  const running = (run.stages ?? []).find((s) => s.status === "running");
  return running === undefined ? "gate: running" : `gate: ${running.stage} running`;
}

/**
 * The gate a History wave row summarises: the wave's LATEST sealed gate, the
 * same "latest wins" rule the Workflow gate widget (`boundaryGate`) applies —
 * a gate marked `gate.inFlight === true` is never a candidate. null when the
 * wave carries no sealed gate.
 */
export function waveLatestSealedGate(events, wave) {
  return (events ?? [])
    .filter(
      (e) =>
        e.kind === "gate" &&
        e.gate?.inFlight !== true &&
        e.context?.wave !== undefined &&
        e.context?.wave !== null &&
        String(e.context.wave) === String(wave),
    )
    .reduce(
      (latest, e) => (latest === null || e.timestamp > latest.timestamp ? e : latest),
      null,
    );
}

/**
 * CR-CRU-078 §S4 (superseding CR-CRU-077 §S4/AC6) — the terse status a CR
 * states on its flowchart NODE, keyed by the four derived `QueueStatus`
 * values. Each is derivable from the status value ALONE.
 *
 * It is TEXT, not a colour and not an attribute: AC23 requires every state to
 * remain determinable with colour stripped, so `PENDING` — which CR-CRU-077
 * left as the bare id, having "nothing to say yet" — says so here.
 *
 * A cycle position (`2/3`) is deliberately NOT here: it lives on
 * `plan.cycles`, which this module never sees, so rendering one would pin
 * fabricated data. The table's lane badge is where the live position lands.
 *
 * An unknown or absent status yields `""`: a mark is a claim about execution
 * state, and an unrecognised value supports no claim.
 */
const CR_STATUS_MARK = {
  COMPLETED: "✓ merged",
  COMPLETED_UNTRACKED: "✓ untracked",
  IN_PROGRESS: "▶ in progress",
  PENDING: "pending",
};

export function crStatusMark(status) {
  return typeof status === "string" && Object.hasOwn(CR_STATUS_MARK, status)
    ? CR_STATUS_MARK[status]
    : "";
}

/** A run of digits and nothing else — the ONE test the rule applies to the
 *  remainder. Anchored, so a remainder that is numeric but for one character
 *  fails it. */
const ALL_DIGITS = /^\d+$/;

/**
 * CR-CRU-102 §S1/AC1/AC2/AC6 — the BARE form of one dependency id, as read
 * beside the row that declares it. The approved design
 * (`.lavish/crucible-workflow-flowchart.html`, zone 2's pending `cr pend` rows)
 * draws `deps 078`, and this is how that is produced WITHOUT the product knowing
 * any project's id prefix:
 *
 *   1. find the two ids' common leading text;
 *   2. trim that back to the last character that is NOT a digit;
 *   3. return the dependency's remainder if it is entirely digits;
 *   4. otherwise return the dependency's FULL published id.
 *
 * WHY THIS SATISFIES `AC29` RATHER THAN REVERSING `AC13a`. CR-CRU-096's
 * AC13a ruled the design's abbreviation out because stripping `CR-CRU-` is
 * knowledge of one backlog's shape, and AC29 forbids a criterion that only
 * holds while our own backlog looks a certain way. That was a correct
 * resolution of a real conflict. What this function knows is nothing: it
 * COMPARES the two strings it was handed. On a board whose ids share
 * `CR-CRU-` the comparison yields `078`; on a synthetic board `CR-W2-A`
 * beside `CR-W1-A` it yields `1-A`, which is not numeric, so the full id
 * renders. The same code serves both, and no prefix appears in it.
 *
 * STEP 2 IS WHY THE WHOLE NUMBER COMES BACK. `CR-CRU-096` and `CR-CRU-078`
 * share `CR-CRU-0` — the leading zero of both numbers — so an untrimmed
 * remainder would read `78`, a DIFFERENT number. Walking back over every
 * digit the match reached lands on the separator, and `078` is what the
 * design draws.
 *
 * The remainder must be ALL digits, not merely start with one: `CR-H-A01`
 * beside `CR-H-M02` leaves `M02`, and rendering that would abbreviate an id
 * to something no reader could complete. A dependency that is already bare
 * abbreviates to itself, so nothing is lost when the two ids share nothing.
 *
 * A dependency that is not a string names nothing and yields `""`, for
 * `crStatusMark`'s reason. An unusable ROW id is different: the dependency is
 * still a published id and is still named, in FULL — nothing is compared and
 * nothing is guessed.
 *
 * RENDERING ONLY. `dependsOn` carries full ids on the wire and every consumer
 * that RESOLVES one — deep links, drill-through targeting, the
 * dependency-order warning that names offending pairs — keeps reading them
 * (AC3). This function is called where text is drawn and nowhere else.
 */
export function bareDependencyId(cr, dependency) {
  if (typeof dependency !== "string" || dependency === "") return "";
  if (typeof cr !== "string") return dependency;
  let shared = 0;
  while (shared < cr.length && shared < dependency.length && cr[shared] === dependency[shared]) {
    shared += 1;
  }
  while (shared > 0 && dependency[shared - 1] >= "0" && dependency[shared - 1] <= "9") {
    shared -= 1;
  }
  const remainder = dependency.slice(shared);
  return ALL_DIGITS.test(remainder) ? remainder : dependency;
}

/**
 * CR-CRU-109 §S1/AC8 — how many dependency ids a wave row STATES before it
 * states the count of the rest. The ONE definition of the number: zone 2's
 * call site (`RoadmapFlowNode`, public/app.js) bounds its list by this name,
 * never by a literal of its own.
 *
 * TWO, by measurement rather than by taste. The unbounded list put the live
 * wave box at 332.4px against the design's ~300px budget
 * (.lavish/crucible-workflow-flowchart.html §14, measured at 1600px), and
 * `bareDependencyId` has already shortened each id as far as it goes — what
 * was left to bound is HOW MANY. §S1 measured the alternatives on the running
 * board: three ids still overflow at 321.0px, two fit at 292.5px. It is also
 * what the approved artifact draws (`deps 091, 092`).
 *
 * DISPLAY ONLY, exactly like the abbreviation it composes with: `dependsOn`
 * carries every full id on the wire, zone 3's `deps` column still states the
 * whole set, and every consumer that RESOLVES a dependency reads them all.
 * The row says how many it withheld (a COUNT, never an ellipsis), so a reader
 * is never misled about the size of what the table below holds.
 */
export const DEPENDENCY_ANNOTATION_CAP = 2;

/** The id prefix a CR's own H1 opens with, and the separator that ends it. */
const TITLE_ID_SEPARATOR = /^\s*[—–:·|-]+\s*/;

/**
 * CR-CRU-078 §S5/AC11 — the table's BRIEF title: the CR's own H1 with the id
 * the row already carries in its own column removed from the front.
 *
 * §S5 calls the full title bloat ("the identifier competes with a sentence"),
 * and on this board every H1 opens `CR-CRU-078 — …`, so the row rendered the
 * id twice. Only that leading self-reference goes, and only when a real
 * separator follows it: `CR-CRU-077 is superseded` on CR-CRU-078's row is
 * CONTENT, and a title that never names itself is returned exactly as
 * authored. Nothing is truncated here — a clamp is the stylesheet's job, and
 * cutting the string would make the row's own copy unsearchable.
 */
export function briefCrTitle(title, cr) {
  if (typeof title !== "string") return "";
  const text = title.trim();
  if (typeof cr !== "string" || cr === "" || !text.startsWith(cr)) return text;
  const rest = text.slice(cr.length);
  const stripped = rest.replace(TITLE_ID_SEPARATOR, "");
  return stripped === rest ? text : stripped.trim();
}

/**
 * CR-CRU-078 AC27 — the SECOND AXIS as one badge, or nothing.
 *
 * CR-CRU-091 §S2 stores `lifecycle.state` deliberately OUTSIDE `QueueStatus`,
 * so the two axes are additive and this never replaces a status: `SUPERSEDED`
 * names its successor (the work still happens, elsewhere) and `VOID` reads as
 * abandoned (it does not). Neither wording repeats a status value, so neither
 * can be mistaken for `PENDING`.
 *
 * An absent, malformed or unrecognised axis yields `null` — never a default.
 * A `SUPERSEDED` record with no `by` still says superseded rather than naming
 * an `undefined` successor.
 *
 * It also carries the table's STATUS-cell words (`label`) and the status
 * badge's tooltip (`tip`). A dead row's cell names the lifecycle in place of
 * the derived status: `VOID`, or `SUPERSEDED → <successor>`. That is DISPLAY
 * only; the entry's `status` field is never touched. The tooltip's head reads
 * state · date · who, where who is the lifecycle's own `author` (ruling 6),
 * dropped when absent and never replaced by a placeholder. The reason is
 * carried whole, because the row never renders it.
 */
export function lifecycleBadge(lifecycle, timeZone) {
  if (lifecycle === null || typeof lifecycle !== "object") return null;
  const nonEmpty = (value) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  const reason = nonEmpty(lifecycle.reason);
  const tip = (state) => {
    const day = typeof lifecycle.at === "number" ? formatReleaseDate(lifecycle.at / 1000, timeZone) : "";
    const head = [state, day === "" ? null : day, nonEmpty(lifecycle.author)]
      .filter((part) => part !== null)
      .join(" · ");
    return { head, reason };
  };
  if (lifecycle.state === "SUPERSEDED") {
    const by = nonEmpty(lifecycle.by);
    return {
      state: "SUPERSEDED",
      text: by === null ? "superseded" : `superseded by ${by}`,
      label: by === null ? "SUPERSEDED" : `SUPERSEDED → ${by}`,
      tip: tip("SUPERSEDED"),
    };
  }
  if (lifecycle.state === "VOID") {
    return {
      state: "VOID",
      text: reason === null ? "void · abandoned" : `void · abandoned — ${reason}`,
      label: "VOID",
      tip: tip("VOID"),
    };
  }
  return null;
}

/** A declared container label, or `undefined` when the entry declares none —
 *  an empty string is not a wave, and `"Wave undefined"` is not a heading. */
const declaredLabel = (entry, field) => {
  const raw = entry === null || entry === undefined ? undefined : entry[field];
  if (raw === undefined || raw === null) return undefined;
  const text = String(raw).trim();
  return text === "" ? undefined : text;
};

/** The distinct declared labels, in first-appearance (authored) order. */
const distinctLabels = (rows, field) => {
  const seen = new Set();
  for (const row of rows) {
    const label = declaredLabel(row, field);
    if (label !== undefined) seen.add(label);
  }
  return [...seen];
};

/** §S5 — the row grammar every table carries: id, brief title, bare
 *  depends-on, derived status, then the CR's own facts: its ACs (met of
 *  approved), the goal it serves and its repairs both ways. `wave` and
 *  `track` are the two AC12 extras. */
const ROADMAP_BASE_COLUMNS = ["cr", "title", "deps", "status", "acs", "goal", "repairs"];

/**
 * CR-CRU-078 §S5/AC12 — which columns zone 3 shows for the rows it was given.
 *
 * `wave` only when the region spans more than one, `track` only when more than
 * one is REPORTED: a column whose every cell repeats the same value states
 * nothing the region's own heading does not, and this is AC16's "a single
 * container carries no information" applied to the table.
 *
 * The decision is made from the ROWS, once, so the head and every cell cannot
 * disagree about which columns exist.
 *
 * `projectTracks` is the PROJECT's declared track list (`focusedReleaseView`'s
 * `projectTracks`). In a multi-track project — more than one — the `track`
 * column goes with the lanes: it shows when the rows declare ONE track or
 * more, and a release whose rows declare none has no lanes, so it has no
 * column either. Absent, or one track or none, the rows' own rule stands.
 * `track` is always the last column.
 */
export function roadmapTableColumns(entries, projectTracks) {
  const rows = Array.isArray(entries) ? entries : [];
  const columns = [...ROADMAP_BASE_COLUMNS];
  if (distinctLabels(rows, "wave").length > 1) columns.push("wave");
  const rowTracks = distinctLabels(rows, "track").length;
  const multiTrackProject = Array.isArray(projectTracks) && projectTracks.length > 1;
  if (rowTracks > 1 || (multiTrackProject && rowTracks > 0)) columns.push("track");
  return columns;
}

/**
 * §S1 AC5 — the browser's ONE dead-CR rule, a state-based mirror of
 * `isDeadCr` in `src/types.ts` (this module cannot import `src/`, so it keeps
 * this copy, and tests/unit/dead-cr-rule-parity.test.ts holds the two to the same
 * answer on every fixture). Dead iff `lifecycle.state` is `VOID` or
 * `SUPERSEDED`; no lifecycle, a `null` one, or a state it does not recognise
 * is live. A null or undefined `entry` is live too: the optional chain answers
 * `undefined`, which is neither state. Exported by name just below.
 */
function isDeadCr(entry) {
  const state = entry?.lifecycle?.state;
  return state === "VOID" || state === "SUPERSEDED";
}
export { isDeadCr };

/**
 * CR-CRU-096 §S5/AC9/AC9a — ACTIONABLE: `PENDING` on the server-derived status
 * axis AND not dead under `isDeadCr` above (a `lifecycle.state` of `VOID` or
 * `SUPERSEDED`).
 *
 * The second half is load-bearing: `deriveQueueStatus` cannot see `lifecycle`
 * by signature, so a VOID or SUPERSEDED CR with no plan reads
 * `status: "PENDING"`. It is not work, so it gets no row — and no information
 * is lost, because zone 3's table carries the disposition
 * (`roadmap-lifecycle-badge`, CR-CRU-078 AC27's column).
 *
 * The test is on the STATE, not on whether a `lifecycle` key is present: a
 * PENDING member carrying `lifecycle: null`, or a state `isDeadCr` does not
 * recognise, is live work and gets its row. A null member short-circuits on
 * the status read.
 */
const roadmapActionable = (entry) => entry?.status === "PENDING" && !isDeadCr(entry);

/**
 * CR-CRU-096 §S3/AC6a — MERGED is `COMPLETED` **or** `COMPLETED_UNTRACKED`:
 * one fact at two luminances (the `.app-flow-node.completed_untracked` rule
 * in `public/styles.css` — "the SAME green, DIMMED"), the second being the
 * same merge recorded before plan tracking existed. The roll-up counts this
 * set and neither row predicate admits it, so the two readings cannot
 * disagree — an earlier draft of AC6 that counted only `COMPLETED` would have
 * left an untracked-merged member counted nowhere and drawn nowhere.
 */
const roadmapMerged = (entry) =>
  entry?.status === "COMPLETED" || entry?.status === "COMPLETED_UNTRACKED";

/**
 * CR-CRU-096 §S7/AC22 — the leading-integer READING of a wave label, or `null`
 * when the label carries no digit at all. `wave` is free TEXT on the wire, so
 * this is the same digit `waveNumber` (`src/store.ts`) reads server-side —
 * except that "no integer" answers `null` here rather than lane `0`: the
 * server needs a lane to compute a seq block in, and this needs to know the
 * label has no numeric reading so it can join no run (AC22b). `/\d+/` is the
 * SAME digit this module's `numericLabelCompare` already reads out of
 * a wave or track label — one reading of a wave's number, three questions
 * asked of it, never three spellings.
 */
const waveLabelNumber = (label) => {
  const digits = /\d+/.exec(label);
  return digits === null ? null : Number(digits[0]);
};

/**
 * CR-CRU-096 §S7/AC22/AC22a/AC22b — the delivered summary's wave labels,
 * compressed into RUNS. The approved artifact's `waves 1–4`
 * (`.lavish/crucible-workflow-flowchart.html` §2) for a release that spanned
 * four consecutive waves, and the plain list for a set with a gap in it.
 *
 * The rule, in one pass:
 *   1. the labels are a SET — a release spanned a wave or it did not, and it
 *      cannot have spanned it twice;
 *   2. every label with a numeric reading sorts ASCENDING by that reading,
 *      ties keeping first-appearance order (`sort` is stable);
 *   3. a label whose reading is exactly the previous one plus one CONTINUES
 *      the open run; anything else opens a new one;
 *   4. a run of two or more renders `first–last` with an EN DASH (U+2013), the
 *      artifact's own glyph; a run of one renders as itself. The endpoints are
 *      the LABELS, not their readings, so nothing invents a spelling the
 *      release never declared;
 *   5. a label with NO numeric reading joins no run and follows the numbered
 *      ones in first-appearance order.
 *
 * AC22b is explicit that this is not the client re-sort CR-CRU-091 AC18
 * outlaws: that rule governs the QUEUE's order of CRs, which is authored data
 * consumed verbatim (and still is — nothing here touches an entry). A
 * delivered release's SET of wave labels has no authored order to preserve.
 *
 * The caller joins the answer; `", "` is the separator live already renders.
 */
export function compressWaveRuns(labels) {
  const distinct = new Set();
  for (const label of Array.isArray(labels) ? labels : []) {
    if (typeof label === "string" && label !== "") distinct.add(label);
  }
  const numbered = [];
  const unnumbered = [];
  for (const label of distinct) {
    const number = waveLabelNumber(label);
    if (number === null) unnumbered.push(label);
    else numbered.push({ label, number });
  }
  numbered.sort((one, two) => one.number - two.number);
  const runs = [];
  let open = null;
  for (const { label, number } of numbered) {
    if (open !== null && number === open.last + 1) {
      open.lastLabel = label;
      open.last = number;
      continue;
    }
    open = { firstLabel: label, lastLabel: label, last: number };
    runs.push(open);
  }
  return [
    ...runs.map((run) =>
      run.firstLabel === run.lastLabel ? run.firstLabel : `${run.firstLabel}\u2013${run.lastLabel}`,
    ),
    ...unnumbered,
  ];
}

/**
 * CR-CRU-078 §S4/§S5 — everything zones 2 and 3 draw for ONE focused release.
 * Pure: the gate the strip focused, the release ledger, and the queue as
 * `listQueue` published it — the one canonical order (`compareQueueOrder`,
 * CR-CRU-095 §S1: wave, release, seq), consumed verbatim.
 *
 * MEMBERSHIP has two sources, because a release has two lives (DN §8/§9):
 *   - shipped  — the ledger's `crs`, a settled fact frozen at ship time. A row
 *                absent from `crs` is not in the release, and a ledger with no
 *                `crs` at all shipped nothing this surface can name.
 *   - proposed — the CRs the orchestrator DECLARED into it (`entry.release`),
 *                revisable until it ships. The same join the server makes for
 *                a proposal's `waves[]` (`proposalBrief` in `src/v2.ts`).
 * Either way the ORDER is the queue's own: the payload is already the
 * orchestrator's authored sequence (§S6), so membership filters it and nothing
 * re-sorts it.
 *
 * WAVES are that membership's LIVE part (§S1 AC3: a dead member that is not
 * running is skipped) grouped by declared wave in FIRST-APPEARANCE
 * order, so a wave interleaved by the authoring still appears exactly once
 * (AC16) with its own CRs in the order they were authored (AC9). A member
 * declaring no wave groups under `wave: null` — a real group the renderer
 * draws without chrome, never a heading reading `Wave `.
 *
 * `crCount` is what the release DELIVERED: for a shipped tag that is the
 * ledger's own `crs.length`, the measured fact, not how many of them the queue
 * still lists.
 *
 * `packagesState` keeps CR-CRU-084 AC4's distinction alive on the surface:
 * `empty` is a ceremony that looked and delivered none, `absent` is a ledger
 * row recorded before packages existed. AC8 forbids either reading as an
 * apparently complete release, but they are not the same fact.
 */
export function focusedReleaseView(gate, releases, entries) {
  const version = typeof gate?.version === "string" ? gate.version : "";
  const kind = gate?.kind === "shipped" ? "shipped" : "proposed";
  const rows = Array.isArray(entries) ? entries : [];
  const ledger = Array.isArray(releases) ? releases : [];
  const record = kind === "shipped" ? ledger.find((rel) => rel?.version === version) : undefined;

  let members;
  if (kind === "shipped") {
    const shipped = new Set(record?.crs ?? []);
    members = rows.filter((entry) => shipped.has(entry?.cr));
  } else {
    members = rows.filter((entry) => entry?.release === version);
  }

  // CR-CRU-116 §S4 (2026-09-09) — each box carries whether ITS OWN WAVE is
  // the wave with work in flight. This SUPERSEDES CR-CRU-096 §S1/AC1's
  // release-level reading (`const active = kind === "proposed"`, copied into
  // every box): a release holds SEVERAL waves, so one release fact marked all
  // of them at once and the board drew `· active` on every box.
  //
  // The rule is the one §S1's wave guard uses, read off the `IN_PROGRESS`
  // status the queue already publishes — this view writes no second in-flight
  // rule of its own. The box whose wave holds a running member carries the
  // marker; no other box does.
  //
  // The `false` branch is now REACHABLE and asserted rather than reasoned
  // about: a focused release with nothing running carries NO marker on any
  // box, and that is a state, not an error
  // (tests/integration/roadmap-wave-active-marker.test.ts).
  const waves = [];
  const boxOf = new Map();
  for (const entry of members) {
    // §S1 AC3 (rulings 2, 4 and 5) — the Wave Card holds only LIVE membership:
    // a member `isDeadCr` rules dead joins no box (so no header count, row,
    // lane, `+N more` or roll-up, waved or loose) UNLESS it is still
    // `IN_PROGRESS`. A running dead member stays drawn and counted, because
    // `next` holds its lane as in-flight (AC9c's carve-out). The skip comes
    // BEFORE the box lookup, so a wave with no live or running member never
    // gets a box at all: no box, header or count (ruling 5). `members` itself
    // is NOT filtered: it feeds zone 3's table, where a dead row stays visible.
    if (isDeadCr(entry) && entry?.status !== "IN_PROGRESS") continue;
    const wave = declaredLabel(entry, "wave") ?? null;
    let box = boxOf.get(wave);
    if (box === undefined) {
      box = {
        wave,
        active: false,
        entries: [],
        rows: [],
        hiddenCount: 0,
        mergedCount: 0,
        lanes: [],
        soloRows: [],
        untrackedRows: [],
      };
      boxOf.set(wave, box);
      waves.push(box);
    }
    box.entries.push(entry);
    // §S4 — the wave's own activeness, decided on the pass that already walks
    // every member, so it can never be a scan out of step with membership.
    //
    // The `wave: null` LOOSE group is EXCLUDED, and the exclusion is §S1's,
    // not this module's: "a CR with no declared wave is outside this
    // constraint entirely — never blocked, never blocking, and never confers
    // activeness on any wave". The store says the same thing in one line
    // (`if (row.wave === "") continue;`, the loop in `waveScopeRefusal`
    // (src/store.ts) — cited by line until it was rewritten by symbol; that
    // line cite was re-pinned 2026-09-10 (CR-CRU-118 §S4a added
    // 11 comment lines above it), and before that 2026-09-09 off the
    // `let active` declaration three lines above it, miscited on arrival
    // rather than staled later), and a view that
    // flipped the flag anyway would publish `active: true` on a container the
    // server holds outside the rule — a release whose only runner declares no
    // wave would report an active wave that does not exist. The two halves of
    // one fact must not disagree.
    if (wave !== null && entry?.status === "IN_PROGRESS") box.active = true;
  }

  // The PROJECT's declared tracks, read over the WHOLE queue this view was
  // handed — every release, status and lifecycle — through the same
  // `distinctLabels` rule that mirrors `declaredTracks` (src/store.ts), the
  // count `next` uses to ask for `--track`. A project declaring more than one
  // is multi-track: every wave is laned by its own live members' tracks (one
  // lane or more), and an untracked row is flagged, because in such a project
  // it falls to Mainline. A project declaring one track or none keeps the
  // per-wave rule and flags nothing (the implicit solo lane, DN §4).
  const projectTracks = distinctLabels(rows, "track");
  const multiTrack = projectTracks.length > 1;

  // CR-CRU-096 §S5.2/§S5.3 + AC11a — what each box DRAWS, decided beside the
  // membership it is a window on so the two cannot drift. `entries` stays the
  // WHOLE LIVE membership (a dead member that is not running was never
  // grouped, see above), which is the one fact the header states (AC3); `rows` is
  // the members the box draws, and `hiddenCount` the SCHEDULED remainder the
  // `+N more` pointer states.
  //
  // AC18a — the `wave: null` LOOSE group takes AC8's row ARRANGEMENT but NOT
  // the trim: it renders no header, so it has nowhere to state whole
  // membership and no anchor for the pointer. It therefore DRAWS its
  // membership entire, and publishes exactly that — all of `entries` as
  // `rows`, and a `hiddenCount` of `0`. Publishing the trimmed five there
  // would describe a render that never happens and claim rows are hidden that
  // are on screen anyway.
  //
  // Merged members (AC6a — `COMPLETED` and `COMPLETED_UNTRACKED` alike) are
  // excluded from a TRIMMED box by construction: neither predicate below
  // admits them, so they roll up (§S3) and are never rows. The loose group
  // draws them like everything else. A dispositioned member reaches the loose
  // group (and AC9b's lifecycle badge there) only while it is `IN_PROGRESS`;
  // otherwise it never entered `entries` (§S1 AC3, above).
  //
  // A wave box publishes its UNBUDGETED drawn order: every running and every
  // actionable member, re-projected by ONE filter over `entries`, which is the
  // server's published order (`compareQueueOrder`) consumed verbatim: no
  // sort, no `seq` read, nothing that could answer a different order than the
  // payload's own. How many of them the box
  // draws is its measured room's answer, not this view's: the renderer deals
  // them with `dealWaveRows`, which also answers the `+N more` remainder, so
  // the view's `hiddenCount` is `0` for every box.
  for (const box of waves) {
    if (box.wave === null) {
      box.rows = box.entries.slice();
    } else {
      box.rows = box.entries.filter(
        (entry) => entry?.status === "IN_PROGRESS" || roadmapActionable(entry),
      );
    }
    box.hiddenCount = 0;
    // §S3/AC6 — the merged work the roll-up states: counted over the WHOLE
    // live membership, independently of the trim, so it is never the merged rows
    // shown (zero, by AC9) and never the project total.
    box.mergedCount = box.entries.filter(roadmapMerged).length;
    // CR-CRU-085 §S2/AC1/AC4/AC7 — the box's LANES, decided here beside the
    // membership they partition, for the same reason `rows` and `hiddenCount`
    // are: the renderer draws a published answer instead of deriving a second
    // one.
    //
    // AC7 — the tracks are `distinctLabels(…, "track")`, the SAME rule the
    // table's `track` column already applies (`roadmapTableColumns`), over the
    // queue row's DECLARED `track` (CR-CRU-091 §S2's wire field) and never the
    // plan's. One derivation, so the lanes and that column cannot disagree.
    //
    // §S2's row-cap ruling — the lane SET comes from the box's WHOLE
    // membership while a lane's ROWS are a subset of the rows the box already
    // draws: a track whose every member is merged or beyond the cap still gets
    // its lane, labelled and empty, and laning never widens the drawn set.
    // AC4 — the cap, the roll-up and the single wave-level `+N more` stay
    // CR-CRU-096's, untouched.
    //
    // Design §7/AC2/§S3 — the chrome exists only above ONE track: a single
    // declared track, or none at all, publishes NO lanes, and neither is an
    // error state.
    //
    // CR-CRU-085 §S3/AC9 — the lanes partition the DECLARED-track rows only.
    // A member declaring no track is the IMPLICIT SOLO LANE
    // (`docs/research/DN-model-b-language.md`, LOCKED: "`track` absent =
    // implicit solo lane (no UI noise, byte-identical lens output)"), so it is
    // published as `soloRows` — the rows drawn in the wave BODY, outside the
    // grid, with no lane, no label and no divider. The split is ONE PASS over
    // `box.rows` appending each row to exactly one bucket, so the lane rows and
    // `soloRows` are `box.rows` entire, in the published order, BY
    // CONSTRUCTION: the renderer cannot lose a row the box counts. An unlaned
    // box (one declared track, or none) publishes no lanes and ALL its rows as
    // `soloRows` — which is exactly the flat list CR-CRU-078 draws (AC2/AC6).
    //
    // AC18a — and the `wave: null` LOOSE GROUP is never laned, whatever its
    // members declare: it has no box, no header and no grid, and its renderer
    // draws `rows` flat. Publishing lanes there would publish a partition
    // nothing draws, so what it publishes is no lanes and `soloRows` entire —
    // the shape always describes what is actually drawn.
    const laneTracks = box.wave === null ? [] : distinctLabels(box.entries, "track");
    //
    // In a MULTI-TRACK project (`projectTracks` above) the chrome's floor
    // drops to ONE track: a wave whose live members all sit on one track
    // still draws that lane, so it never reads as Mainline's own work. A wave
    // whose members declare no track still publishes no lanes.
    const laneFloor = multiTrack ? 1 : 2;
    const laned = laneTracks.length >= laneFloor ? laneTracks : [];
    const laneRows = new Map(laned.map((track) => [track, []]));
    box.soloRows = [];
    for (const entry of box.rows) {
      (laneRows.get(declaredLabel(entry, "track")) ?? box.soloRows).push(entry);
    }
    box.lanes = laned.map((track) => ({ track, rows: laneRows.get(track) }));
    // The drawn rows that carry the `no track` marker: in a multi-track
    // project, every drawn row declaring no track that is not merged, the
    // loose group's included. A solo project flags none.
    box.untrackedRows = multiTrack
      ? box.rows.filter(
          (entry) => declaredLabel(entry, "track") === undefined && !roadmapMerged(entry),
        )
      : [];
  }

  // CR-CRU-096 §S4/AC12b — `nextCr` is a VIEW-level fact, not a per-box one:
  // "what to take up next" is a single statement about the focused release, so
  // exactly ONE row in the whole zone is marked and a wave box may carry no
  // marker at all. It is the first actionable member among the rows the zone
  // actually DRAWS — the boxes in their first-appearance order, each box's
  // `rows` in the server's published order, the `wave: null` loose group
  // included (AC12c). `rows` is now the drawn set for EVERY box, the loose
  // group's included, so there is no group left to special-case here.
  //
  // AC12a — a `find` over arrays that are ALREADY in the published order
  // (`compareQueueOrder`, CR-CRU-095 §S1) is the whole derivation: no sort, no
  // `seq` read, no dependency walk, no in-flight trigger and no gating. The
  // marker states position in that order and nothing else; the plan pointer's
  // NEXT/HOLD/DRAINED reading is CR-CRU-098's, and re-deriving it here is what
  // CR-CRU-091 AC18 outlawed.
  let nextCr = null;
  for (const box of waves) {
    const first = box.rows.find(roadmapActionable);
    if (first !== undefined) {
      nextCr = typeof first.cr === "string" ? first.cr : null;
      break;
    }
  }

  const packages =
    kind === "shipped" && Array.isArray(record?.packages) ? record.packages : undefined;

  return {
    version,
    kind,
    date: typeof gate?.date === "string" ? gate.date : "",
    dateState: gate?.dateState ?? "absent",
    members,
    waves,
    // CR-CRU-096 §S7/AC22 — the wave labels the focused release spans, already
    // COMPRESSED. Stamped here rather than derived by the renderer, exactly
    // like `rows`, `hiddenCount`, `mergedCount` and `nextCr` above: the view
    // answers, the renderer draws. The loose group (`wave: null`) spans no
    // wave, so it contributes no label.
    waveRuns: compressWaveRuns(waves.map((box) => box.wave)),
    nextCr,
    crCount: kind === "shipped" ? (record?.crs ?? []).length : members.length,
    packages,
    packagesState:
      packages === undefined ? "absent" : packages.length === 0 ? "empty" : "listed",
    tracks: distinctLabels(members, "track"),
    projectTracks,
  };
}

/** The nine measured inputs a wave box's deal reads, all pixels. */
const WAVE_DEAL_METRICS = [
  "room",
  "head",
  "rowHeight",
  "rowGap",
  "laneChrome",
  "laneDivider",
  "laneGap",
  "laneMinHeight",
  "pointerHeight",
];

/** Whether every metric is a finite, non-negative number and the room and
 *  the row are above zero. */
function waveMetricsMeasured(metrics) {
  const each = WAVE_DEAL_METRICS.every((key) => {
    const value = metrics?.[key];
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  });
  return each && metrics.room > 0 && metrics.rowHeight > 0;
}

/** `count` items of height `size` with a gap `gap` between each. */
function stackHeight(count, size, gap) {
  return count * size + Math.max(count - 1, 0) * gap;
}

/**
 * A wave box's height under its measured `metrics`, every gap counted once
 * where the layout draws it: `laneRows` the rows in each lane, in drawn
 * order (`[]` for an unlaned box), `looseRows` the rows outside any lane.
 *   a lane cell i of L   laneChrome + (i < L ? laneDivider : 0)
 *                          + stack(n, rowHeight, rowGap)
 *   the grid             Σ max(laneMinHeight, cell) + (L − 1)·laneGap
 *   the body             its children — the grid (laned only), each loose
 *                          row (rowHeight), the pointer (pointerHeight,
 *                          always reserved) — plus a rowGap between each
 *   the box              head + body
 */
function waveBoxHeight(metrics, laneRows, looseRows) {
  const { head, rowHeight, rowGap, laneChrome, laneDivider, laneGap, laneMinHeight } = metrics;
  const children = [];
  if (laneRows.length > 0) {
    const cells = laneRows.map((rows, index) => {
      const divider = index < laneRows.length - 1 ? laneDivider : 0;
      return Math.max(laneMinHeight, laneChrome + divider + stackHeight(rows, rowHeight, rowGap));
    });
    children.push(cells.reduce((sum, cell) => sum + cell, 0) + (cells.length - 1) * laneGap);
  }
  for (let row = 0; row < looseRows; row += 1) children.push(rowHeight);
  children.push(metrics.pointerHeight);
  return head + children.reduce((sum, child) => sum + child, 0) + (children.length - 1) * rowGap;
}

/** The untracked bucket's key: below every lane, never a declared track. */
const WAVE_UNTRACKED = Symbol("untracked");

/**
 * A box's members sorted into its buckets — each lane's track in
 * `laneTracks` order, then the untracked bucket — as the running members
 * each bucket draws (`running`) and the scheduled members it queues
 * (`queued`), both in published order. An unlaned box is the untracked bucket
 * alone.
 */
function waveBuckets(entries, laneTracks) {
  const keys = [...laneTracks, WAVE_UNTRACKED];
  const buckets = new Map(keys.map((key) => [key, { running: [], queued: [] }]));
  for (const entry of entries) {
    const track = laneTracks.length > 0 ? declaredLabel(entry, "track") : undefined;
    const bucket = buckets.get(laneTracks.includes(track) ? track : WAVE_UNTRACKED);
    if (entry?.status === "IN_PROGRESS") bucket.running.push(entry);
    else if (roadmapActionable(entry)) bucket.queued.push(entry);
  }
  return keys.map((key) => buckets.get(key));
}

/**
 * The even deal — which of ONE wave box's members it draws within its
 * measured room. Pure: the box (`entries` in the server's published order,
 * `laneTracks` the box's lanes in drawn order, `[]` for an unlaned box) and
 * the box's measured `metrics` (`room`, `head`, `rowHeight`, `rowGap`,
 * `laneChrome`, `laneDivider`, `laneGap`, `laneMinHeight`, `pointerHeight`).
 *
 * UNMEASURED — any metric missing, not a finite number or negative, or a
 * `room` or `rowHeight` that is not above zero — answers no row and no
 * pointer: `{ rows: [], hiddenCount: 0, budget: 0 }`.
 *
 * The height is `waveBoxHeight`'s, with every drawn row (running and
 * scheduled) counted. A box fits when its height ≤ room; the pointer's line
 * is always reserved.
 *
 * A member's bucket is its lane when its declared track is one of
 * `laneTracks`, else the untracked bucket; an unlaned box is one bucket.
 * Every `IN_PROGRESS` member is drawn and uses room. The scheduled members
 * are the actionable ones (`roadmapActionable`); a bucket holding one is
 * served, and every served bucket draws its head even past the room. The
 * deal then goes round-robin over the served buckets — lanes in
 * `laneTracks` order, the untracked bucket last — and stops at the first
 * row that would not fit. Merged and dead members are never drawn.
 *
 * `rows` is the drawn members in published order, `budget` the scheduled
 * rows dealt and `hiddenCount` the scheduled members left undealt.
 */
export function dealWaveRows(box, metrics) {
  if (!waveMetricsMeasured(metrics)) return { rows: [], hiddenCount: 0, budget: 0 };
  const entries = Array.isArray(box?.entries) ? box.entries : [];
  const laneTracks = Array.isArray(box?.laneTracks) ? box.laneTracks : [];
  const buckets = waveBuckets(entries, laneTracks);
  const lanes = buckets.slice(0, laneTracks.length);
  const untracked = buckets[buckets.length - 1];

  // Every running member is drawn; `dealt` counts each bucket's scheduled rows.
  const drawn = new Set(buckets.flatMap((bucket) => bucket.running));
  const dealt = new Map(buckets.map((bucket) => [bucket, 0]));
  const rowsIn = (bucket) => bucket.running.length + dealt.get(bucket);
  const height = () => waveBoxHeight(metrics, lanes.map(rowsIn), rowsIn(untracked));
  const take = (bucket) => {
    drawn.add(bucket.queued[dealt.get(bucket)]);
    dealt.set(bucket, dealt.get(bucket) + 1);
  };

  // The floor: every served bucket draws its head of queue, room or not.
  const served = buckets.filter((bucket) => bucket.queued.length > 0);
  for (const bucket of served) take(bucket);

  // Round-robin from round two, stopping at the first row that does not fit.
  dealing: for (let round = 1; ; round += 1) {
    let dealtThisRound = false;
    for (const bucket of served) {
      if (round >= bucket.queued.length) continue;
      take(bucket);
      if (height() > metrics.room) {
        drawn.delete(bucket.queued[round]);
        dealt.set(bucket, round);
        break dealing;
      }
      dealtThisRound = true;
    }
    if (!dealtThisRound) break;
  }

  const budget = served.reduce((sum, bucket) => sum + dealt.get(bucket), 0);
  const scheduledTotal = buckets.reduce((sum, bucket) => sum + bucket.queued.length, 0);
  return {
    rows: entries.filter((entry) => drawn.has(entry)),
    hiddenCount: scheduledTotal - budget,
    budget,
  };
}

/**
 * One rendered compile-diagnostic line, carrying its location only as far as
 * the diagnostic has it: `file:line:col`, `file:line`, `file`, or (no file)
 * no location at all, so the line is the message alone. The column is shown
 * only when `withCol` is set: the drill-in shows it, the card preview omits it.
 */
export function diagnosticLine(diag, withCol) {
  const has = (v) => v !== undefined && v !== null && v !== "";
  let loc = "";
  if (has(diag.file)) {
    loc = String(diag.file);
    if (has(diag.line)) {
      loc += `:${diag.line}`;
      if (withCol && has(diag.col)) loc += `:${diag.col}`;
    }
  }
  return loc === "" ? `${diag.message}` : `${loc} \u2014 ${diag.message}`;
}

/**
 * When a quota window resets, as the Plans strip says it: the time left in its
 * largest whole unit (`resets in 2d`, `in 3h`, `in 12m`), so a window's reset
 * never reads like another window's name. A reset already passed reads `""`.
 */
export function quotaResetText(resetsAt, now) {
  const left = resetsAt - now;
  if (!Number.isFinite(left) || left <= 0) return "";
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (left >= day) return `resets in ${Math.floor(left / day)}d`;
  if (left >= hour) return `resets in ${Math.floor(left / hour)}h`;
  if (left >= minute) return `resets in ${Math.floor(left / minute)}m`;
  return "resets in <1m";
}

/**
 * A window's parts in whole percents that add up to its figure rounded, by
 * largest remainder: each part is floored, and the points the floors fall short
 * by go to the parts with the largest remainders (taken back from the smallest
 * when the parts overshoot). Parts are answered in the order given.
 */
export function roundSharesTo(total, values) {
  const target = Math.round(total);
  const kept = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const floors = kept.map((v) => Math.floor(v));
  let gap = target - floors.reduce((sum, v) => sum + v, 0);
  if (values.length === 0 || gap === 0) return floors;
  const order = kept.map((v, i) => ({ i, rest: v - floors[i] }));
  if (gap > 0) {
    order.sort((x, y) => y.rest - x.rest || x.i - y.i);
    for (let k = 0; gap > 0; k = (k + 1) % order.length) {
      floors[order[k].i] += 1;
      gap -= 1;
    }
  } else {
    order.sort((x, y) => x.rest - y.rest || y.i - x.i);
    for (let k = 0; gap < 0; k = (k + 1) % order.length) {
      if (floors[order[k].i] > 0) {
        floors[order[k].i] -= 1;
        gap += 1;
      }
    }
  }
  return floors;
}

/**
 * What a session cost and whose figure it is: the board's own derived cost when
 * there is one (notional on a plan, not notional pay-per-token, and with no
 * `notional` key when the session never said how it is billed: unknown), else
 * the cost its harness reported, never notional; `null` when neither was
 * reported. `over` is true when that cost exceeds the session's cap in dollars,
 * so the board's figure decides it whenever the board has one.
 */
export function sessionCost(session) {
  const derived = session?.derivedCost;
  const reported = session?.spend?.costUsd;
  let cost = null;
  if (derived !== null && typeof derived === "object" && Number.isFinite(derived.usd)) {
    cost =
      typeof derived.notional === "boolean"
        ? { usd: derived.usd, source: "board", notional: derived.notional }
        : { usd: derived.usd, source: "board" };
  } else if (Number.isFinite(reported)) {
    cost = { usd: reported, source: "harness", notional: false };
  }
  if (cost === null) return null;
  const cap = session?.cap?.costUsd;
  return { ...cost, over: Number.isFinite(cap) && cost.usd > cap };
}

/**
 * A session's tokens: the work's (every reported count but the context), the
 * start-of-session context apart, and the two together; `null` when no token
 * was reported.
 */
export function sessionTokens(session) {
  const spend = session?.spend;
  const counts = spend?.tokens !== null && typeof spend?.tokens === "object" ? Object.values(spend.tokens) : [];
  const reported = counts.filter((n) => Number.isFinite(n));
  const hasContext = Number.isFinite(spend?.contextTokens);
  if (reported.length === 0 && !hasContext) return null;
  const work = reported.reduce((sum, n) => sum + n, 0);
  const context = hasContext ? spend.contextTokens : 0;
  return { work, context, total: work + context };
}

/**
 * Which spend a cycle's sessions are, by the cycle's kind: red-green (the
 * default kind) is build, verify is check, fix is rework; `null` for a kind
 * none of these names.
 */
export function cycleSpendKind(kind) {
  if (kind === undefined || kind === "red-green") return "build";
  if (kind === "verify") return "check";
  if (kind === "fix") return "rework";
  return null;
}

/**
 * Sessions' spend summed: their tokens (work and context, `null` when none
 * reported any), one sum per kind of cost (whose figure, and whether it is
 * notional, a cost whose billing was never said summed apart from both; costs
 * of two kinds are never added together), board billed first, then board
 * notional, board unsaid and the harness's, and how many sessions had no cost
 * at all.
 */
export function sumSessionSpend(sessions) {
  let tokens = null;
  let unpriced = 0;
  const costs = [];
  for (const s of sessions ?? []) {
    const t = sessionTokens(s);
    if (t !== null) tokens = (tokens ?? 0) + t.total;
    const cost = sessionCost(s);
    if (cost === null) {
      unpriced += 1;
      continue;
    }
    const held = costs.find((c) => c.source === cost.source && c.notional === cost.notional);
    if (held !== undefined) held.usd += cost.usd;
    else if (cost.notional === undefined) costs.push({ source: cost.source, usd: cost.usd });
    else costs.push({ source: cost.source, notional: cost.notional, usd: cost.usd });
  }
  const rank = (c) => (c.source === "harness" ? 3 : c.notional === undefined ? 2 : c.notional ? 1 : 0);
  costs.sort((a, b) => rank(a) - rank(b));
  return { tokens, costs, unpriced };
}

// ── The Timeline tab ────────────────────────────────────────────────────────
// What the Timeline works out without the page: the stretch a view shows, how
// it zooms and fits, what is still to be read, the axis's ticks in the board's
// zone, and how a lane's sessions, idle spells and spend are laid out.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** The widest view, and the longest stretch one read asks for: 31 days. */
export const TIMELINE_MOST_MS = 31 * DAY_MS;
/** The page's width of one character of its words, px. */
export const TIMELINE_CHAR_PX = 7.2;
/** An event's icon, px wide; a joined icon's number stands this gap after it. */
export const TIMELINE_ICON_PX = 14;
export const TIMELINE_ICON_NUMBER_GAP_PX = 4;
/** Closer than this to what a group of events draws, an icon joins it. */
export const TIMELINE_ICON_CLEAR_PX = 3;
/** The events' icons, the most pressing first. */
export const TIMELINE_FLAG_RANK = ["gate-failed", "question", "ruling", "decision", "gate-passed", "note", "other"];
/** The narrowest view: five minutes. */
export const TIMELINE_LEAST_MS = 5 * MINUTE_MS;
const TIMELINE_ZOOM_STEP = 1.5;

/**
 * The view fitted to a scope's records `[first, last]`: the whole of it with a
 * tenth either side, however long it is, and at least the narrowest view.
 */
export function timelineFitView(extent) {
  const len = Math.max(0, extent.last - extent.first);
  const pad = Math.round(len / 10);
  if (len + 2 * pad < TIMELINE_LEAST_MS) {
    const since = Math.round((extent.first + extent.last - TIMELINE_LEAST_MS) / 2);
    return { since, until: since + TIMELINE_LEAST_MS };
  }
  return { since: extent.first - pad, until: extent.last + pad };
}

/**
 * A held session the board now takes for lost: never ended, said at work,
 * not an orchestrator's (`orchestrators`), and silent since its last sign of
 * life for the read's own `lostAfterMs`. Without both facts, never.
 */
export function timelineSessionLost(session, orchestrators, lostAfterMs, now) {
  if (orchestrators || session.endedAt !== undefined || session.status !== "running") return false;
  if (!Number.isFinite(session.lastSeen) || !Number.isFinite(lostAfterMs)) return false;
  return now - session.lastSeen >= lostAfterMs;
}

/** After a read at a time to be lost that failed, the page asks again no sooner than this. */
export const TIMELINE_ASK_AGAIN_MS = 5_000;

/**
 * Whether a page left open asks the board now who is lost: one place decides
 * it for the held sessions and the scope's extent together. It asks once some
 * session (none of an orchestrator's) still said at work has been silent for
 * `lostAfterMs` since its last sign of life as the page knows it, or the
 * scope's extent's sessions at work (`atWork`, not said lost yet) have; never
 * within `TIMELINE_ASK_AGAIN_MS` of a read that failed (`failedAt`). Nobody
 * near a threshold: no ask.
 */
export function timelineLostAskDue(sessions, lostAfterMs, atWork, now, failedAt) {
  if (Number.isFinite(failedAt) && now - failedAt < TIMELINE_ASK_AGAIN_MS) return false;
  if (sessions.some((s) => timelineSessionLost(s, false, lostAfterMs, now))) return true;
  return (
    atWork !== undefined &&
    atWork !== null &&
    atWork.lost !== true &&
    Number.isFinite(atWork.lastSeen) &&
    Number.isFinite(atWork.lostAfterMs) &&
    now - atWork.lastSeen >= atWork.lostAfterMs
  );
}

/**
 * A scope's extent as it stands at `now`, as a read made then would give it:
 * where sessions at work made it reach now, it reaches now still while one of
 * them is at work, or while the other records reached the read's now too (a
 * session the board never takes for lost, a cycle still open); once those
 * sessions are all lost (the latest of them heard from `lostAfterMs` ago) and
 * nothing else reaches now, it ends at the last of their signs of life and of
 * the other records. Whether those sessions are lost is the board's to say
 * where `lost` is given (as its last answer said), else goes by the time.
 */
export function timelineExtentAt(extent, now, lost) {
  const atWork = extent.atWork;
  if (atWork === undefined || !Number.isFinite(atWork.lastSeen) || !Number.isFinite(atWork.lostAfterMs)) {
    return { first: extent.first, last: extent.last };
  }
  const restReachesNow = Number.isFinite(atWork.restLast) && atWork.restLast >= extent.last;
  const atWorkStill = typeof lost === "boolean" ? !lost : now - atWork.lastSeen < atWork.lostAfterMs;
  if (restReachesNow || atWorkStill) return { first: extent.first, last: Math.max(extent.last, now) };
  const rest = Number.isFinite(atWork.restLast) ? atWork.restLast : atWork.lastSeen;
  return { first: extent.first, last: Math.max(rest, atWork.lastSeen) };
}

/**
 * The view zoomed one step `in` or `out` about `about` (its middle when not
 * given), never narrower than five minutes nor wider than `most`.
 */
export function timelineZoomView(view, which, most = TIMELINE_MOST_MS, about = (view.since + view.until) / 2) {
  const span = view.until - view.since;
  const next =
    which === "in"
      ? Math.max(TIMELINE_LEAST_MS, Math.round(span / TIMELINE_ZOOM_STEP))
      : Math.max(span, Math.min(most, Math.round(span * TIMELINE_ZOOM_STEP)));
  const share = span > 0 ? (about - view.since) / span : 0.5;
  const since = Math.round(about - share * next);
  return { since, until: since + next };
}

/** Whether the view can zoom one step further `in` or `out`, `most` its widest. */
export function timelineCanZoom(view, which, most = TIMELINE_MOST_MS) {
  const span = view.until - view.since;
  return which === "in" ? span > TIMELINE_LEAST_MS : span < most;
}

/**
 * The stretches still to read for a view: the time it shows and half its
 * width either side, less every stretch already asked for (read, in flight or
 * failed), each piece 31 days at most.
 */
export function timelineReadsToMake(asked, view) {
  const margin = Math.floor((view.until - view.since) / 2);
  const from = view.since - margin;
  const to = view.until + margin;
  const held = [...asked].filter((s) => s.since < to && s.until > from).sort((a, b) => a.since - b.since);
  const gaps = [];
  let at = from;
  for (const s of held) {
    if (s.since > at) gaps.push({ since: at, until: Math.min(s.since, to) });
    at = Math.max(at, s.until);
    if (at >= to) break;
  }
  if (at < to) gaps.push({ since: at, until: to });
  const out = [];
  for (const gap of gaps) {
    for (let since = gap.since; since < gap.until; since += TIMELINE_MOST_MS) {
      out.push({ since, until: Math.min(gap.until, since + TIMELINE_MOST_MS) });
    }
  }
  return out;
}

const TICK_STEPS = [
  MINUTE_MS,
  2 * MINUTE_MS,
  5 * MINUTE_MS,
  10 * MINUTE_MS,
  15 * MINUTE_MS,
  30 * MINUTE_MS,
  HOUR_MS,
  2 * HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
  2 * DAY_MS,
  7 * DAY_MS,
];

/** How far the board's zone is ahead of UTC at `ms`. */
function zoneOffset(ms, timeZone) {
  const { day, clock } = zonedReading(ms, timeZone);
  return Date.parse(`${day}T${clock}:00Z`) - (ms - (((ms % MINUTE_MS) + MINUTE_MS) % MINUTE_MS));
}

/**
 * The axis's ticks across `[since, until]`, on round times of the board's
 * zone, or, given an `anchor` and ticks under a day apart, on whole steps from
 * it: `HH:MM` within a day, the day (`MM-DD`) named on the first tick and
 * wherever it changes; `MM-DD` alone once the ticks are a day or more apart.
 * Each tick has its `clock` (null when ticks are days apart) and `day` apart.
 */
export function timelineAxisTicks(since, until, timeZone, anchor) {
  const span = until - since;
  const step = TICK_STEPS.find((s) => span / s <= 8) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const offset = zoneOffset(since, timeZone);
  const unit = step >= DAY_MS ? DAY_MS : step;
  let at =
    anchor !== undefined && step < DAY_MS
      ? anchor + Math.ceil((since - anchor) / step) * step
      : Math.ceil((since + offset) / unit) * unit - offset;
  const ticks = [];
  let lastDay = null;
  for (; at <= until; at += step) {
    const { day, clock } = zonedReading(at, timeZone);
    const md = day.slice(5);
    const dayNamed = step >= DAY_MS || day !== lastDay;
    ticks.push({
      at,
      label: step >= DAY_MS ? md : dayNamed ? `${md} ${clock}` : clock,
      dayNamed,
      clock: step >= DAY_MS ? null : clock,
      day: md,
    });
    lastDay = day;
  }
  return ticks;
}

/** `ms` as the axis says the time since a CR began: `H:MM`. */
export function timelineElapsed(ms) {
  const minutes = Math.floor(Math.max(0, ms) / MINUTE_MS);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** How long a scope has run, in the words the line above the lanes uses: 37m, 2h 40m, 5h, 9 days. */
export function timelineLengthWords(ms) {
  const minutes = Math.round(Math.max(0, ms) / MINUTE_MS);
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
  }
  const days = Math.round(minutes / (24 * 60));
  return days === 1 ? "1 day" : `${days} days`;
}

/**
 * A lane's sessions on rows: each on the first row free at its start, so
 * sessions end to end share a row and those that overlap stand apart. A
 * session still open reaches `now`.
 */
export function timelineSessionRows(sessions, now) {
  const sorted = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
  const ends = [];
  const rows = new Map();
  for (const s of sorted) {
    let row = ends.findIndex((end) => end <= s.startedAt);
    if (row < 0) row = ends.length;
    ends[row] = s.endedAt ?? now;
    rows.set(s.id, row);
  }
  return { rows, count: Math.max(1, ends.length) };
}

/** The idle spells between a lane's sessions: wherever none of them is open. */
export function timelineIdleSpells(sessions, now) {
  const sorted = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
  const spells = [];
  let reached = null;
  for (const s of sorted) {
    if (reached !== null && s.startedAt > reached) spells.push({ start: reached, end: s.startedAt });
    reached = Math.max(reached ?? s.startedAt, s.endedAt ?? now);
  }
  return spells;
}

/**
 * An orchestrator's idle spells: within each of its sessions, wherever its
 * spend, as reported, stands still between two of its reports while agents it
 * started (`started`, their sessions) are at work. Before its reports are whole
 * (`telemetryWholeSince`), and where it reported nothing along the way,
 * nothing is said.
 */
export function timelineOrchestratorIdle(sessions, started, now, telemetryWholeSince) {
  const work = [];
  for (const s of [...started].sort((a, b) => a.startedAt - b.startedAt)) {
    const end = s.endedAt ?? now;
    const last = work.at(-1);
    if (last !== undefined && s.startedAt <= last.end) last.end = Math.max(last.end, end);
    else work.push({ start: s.startedAt, end });
  }
  const spells = [];
  for (const s of sessions) {
    const reports = [...(s.spend ?? [])].sort((a, b) => a.at - b.at);
    const end = s.endedAt ?? now;
    for (let i = 1; i < reports.length; i++) {
      if (reports[i].cost.usd !== reports[i - 1].cost.usd) continue;
      if (telemetryWholeSince !== undefined && reports[i - 1].at < telemetryWholeSince) continue;
      const from = Math.max(reports[i - 1].at, s.startedAt);
      const to = Math.min(reports[i].at, end);
      for (const w of work) {
        const start = Math.max(from, w.start);
        const stop = Math.min(to, w.end);
        if (stop > start) spells.push({ start, end: stop });
      }
    }
  }
  return spells.sort((a, b) => a.start - b.start);
}

const costRank = (c) => (c.source === "harness" ? 3 : c.notional === undefined ? 2 : c.notional ? 1 : 0);

function addCostTo(into, cost) {
  const held = into.find((c) => c.source === cost.source && c.notional === cost.notional);
  if (held !== undefined) held.usd = Math.round((held.usd + cost.usd) * 100) / 100;
  else into.push({ ...cost });
  into.sort((a, b) => costRank(a) - costRank(b));
}

/**
 * A lane's sessions' spend, by the one cost rule the card and the indices
 * read: one sum per kind of cost, in the board's order; the sum of their caps
 * in dollars when any has one, and over once the capped sessions' costs pass
 * it; how many sessions are unpriced.
 */
export function timelineLaneSpend(sessions) {
  const costs = [];
  const capped = [];
  let unpriced = 0;
  let capUsd;
  for (const s of sessions) {
    const cap = s.cap?.costUsd;
    const hasCap = typeof cap === "number" && Number.isFinite(cap);
    if (hasCap) capUsd = (capUsd ?? 0) + cap;
    if (s.cost === undefined || s.cost === null) {
      unpriced += 1;
      continue;
    }
    addCostTo(costs, s.cost);
    if (hasCap) addCostTo(capped, s.cost);
  }
  const cappedUsd = capped.reduce((sum, c) => sum + c.usd, 0);
  const out = { sessions: sessions.length, costs, unpriced, over: false };
  if (capUsd !== undefined) {
    out.capUsd = Math.round(capUsd * 100) / 100;
    out.over = cappedUsd > capUsd;
  }
  return out;
}

/**
 * The lanes top to bottom: the orchestrators, then the roles in the order
 * each began work (`began`, a lane's id to the instant; a lane it lacks after
 * those it has), then the unknown. No role is known by its name.
 */
export function timelineLaneOrder(lanes, began = new Map()) {
  const weight = (lane) => (lane.kind === "orchestrator" ? 0 : lane.kind === "unknown" ? 2 : 1);
  const when = (lane) => began.get(lane.id) ?? Number.POSITIVE_INFINITY;
  return [...lanes].sort((a, b) => {
    const byKind = weight(a) - weight(b);
    if (byKind !== 0) return byKind;
    const wa = when(a);
    const wb = when(b);
    if (wa !== wb) return wa < wb ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * What a role's lane says within a scope `[first, last]` beyond its idle
 * spells, over its sessions on record whichever CRs they belong to: not
 * started from the scope's start to its first session or its first run in
 * the scope's stretch, whichever came first (the whole scope with neither),
 * whatever it did before the stretch began; and after its last session (the
 * one that ended latest, one after the scope's end included), done,
 * abandoned or end unknown as that session ended, to the scope's end. A
 * session still running claims nothing after it.
 */
export function timelineLaneWords(sessions, scope, now, runs = []) {
  const fromScope = sessions.filter((s) => (s.endedAt ?? now) > scope.first);
  const runsIn = runs.filter((r) => r.at >= scope.first && r.at <= scope.last);
  const began = Math.min(...fromScope.map((s) => s.startedAt), ...runsIn.map((r) => r.at));
  if (!Number.isFinite(began)) return [{ word: "not-started", start: scope.first, end: scope.last }];
  const words = [];
  if (began > scope.first) words.push({ word: "not-started", start: scope.first, end: Math.min(began, scope.last) });
  if (fromScope.length === 0) return words;
  const last = fromScope.reduce((a, b) => ((b.endedAt ?? now) > (a.endedAt ?? now) ? b : a));
  const ENDS = { done: "done", abandoned: "abandoned", unknown: "end-unknown" };
  const word = ENDS[last.status];
  if (last.endedAt !== undefined && last.endedAt < scope.last && word !== undefined) {
    words.push({ word, start: last.endedAt, end: scope.last });
  }
  return words;
}

/**
 * Every word a role's lane says about a scope, one at a time, sorted: its
 * words (`timelineLaneWords`) and its idle spells between two of its sessions
 * on record, from the scope's start on: before it the lane says nothing of
 * the scope, and an idle spell gives way where the lane has not started. The
 * chart's lane and the line's word at a moment (`timelineLaneWordAt`) both
 * read it, so the two say the same.
 */
export function timelineLaneSays(sessions, scope, now, runs = []) {
  const words = timelineLaneWords(sessions, scope, now, runs);
  const from = words.find((w) => w.word === "not-started")?.end ?? scope.first;
  const idle = [];
  for (const i of timelineIdleSpells(sessions, now)) {
    const start = Math.max(i.start, from);
    if (i.end > start) idle.push({ word: "idle", start, end: i.end });
  }
  return [...words, ...idle].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** A lane's models in words: two named, three or more counted, model unknown when none was given. */
export function timelineModelWords(sessions) {
  const models = [...new Set(sessions.map((s) => s.model).filter((m) => typeof m === "string" && m !== ""))];
  if (models.length === 0) return "model unknown";
  if (models.length >= 3) return `${models.length} models`;
  return models.join(", ");
}

/**
 * A priced session's spend as it rose: from nothing at its start through each
 * report kept, on to its end (now while open) at its cost, `reported`; where
 * its reports are no longer kept (none, or it began before telemetry is whole
 * since), one `straight` rise. Over once its cost passes its cap.
 */
export function timelineSpendRise(session, now, telemetryWholeSince) {
  const end = session.endedAt ?? now;
  const usd = session.cost.usd;
  const kept =
    Array.isArray(session.spend) &&
    session.spend.length > 0 &&
    (telemetryWholeSince === undefined || session.startedAt >= telemetryWholeSince);
  const points = [{ at: session.startedAt, usd: 0 }];
  if (kept) {
    for (const p of [...session.spend].sort((a, b) => a.at - b.at)) points.push({ at: p.at, usd: p.cost.usd });
  }
  points.push({ at: Math.max(end, session.startedAt), usd });
  const cap = session.cap?.costUsd;
  const capUsd = typeof cap === "number" && Number.isFinite(cap) ? cap : undefined;
  return { rise: kept ? "reported" : "straight", points, capUsd, over: capUsd !== undefined && usd > capUsd };
}

/** The first wait before a threshold the board did not yet agree with is asked again; it doubles each time. */
const THRESHOLD_ASK_AGAIN_MS = 5_000;

/** Who is an orchestrator: one by its role or by its session's actor, as the board takes it. */
function isOrchestrator(of) {
  return of?.role === "ORCHESTRATOR" || of?.actor === "orchestrator";
}

/**
 * The thresholds a page left open still asks the board about, each with when
 * it is next asked. A threshold is spent once the board's answer agrees with
 * it: past quiet the agent is `stale` or `tombstoned`; past lost `tombstoned`,
 * its open session no longer open; past removed it is gone, and so is not
 * among `agents`. An orchestrator by its row's role or by its held open
 * session has no lost, removed or abandoned threshold while that session is
 * open. One never asked is asked at its time; one asked `tries` times, last
 * at `last`, is asked again 5 s after that, then 10, 20, 40 s, doubling.
 * `asked` holds the asks by threshold key; a report gives new thresholds, so
 * new keys. Answers `{ thresholds: [{ key, askAt }], next }`.
 */
export function thresholdAsks(agents, sessionOf, windowOf, asked) {
  const thresholds = [];
  let next = Infinity;
  const add = (agent, kind, at) => {
    if (!Number.isFinite(at)) return;
    const key = `${agent.projectKey}\u0000${agent.agentId}\u0000${kind}\u0000${at}`;
    const ask = asked.get(key);
    const askAt = ask === undefined ? at : ask.last + THRESHOLD_ASK_AGAIN_MS * 2 ** (ask.tries - 1);
    thresholds.push({ key, askAt });
    if (askAt < next) next = askAt;
  };
  for (const agent of agents) {
    if (!Number.isFinite(agent.lastSeen)) continue;
    const w = windowOf(agent.projectKey);
    const session = sessionOf(agent);
    const open = session?.status === "open";
    const orchestrator = open && (isOrchestrator({ role: agent.role }) || isOrchestrator(session));
    if (agent.liveness === "online") add(agent, "quiet", agent.lastSeen + w.staleAfterMs);
    if (orchestrator) continue;
    if (agent.liveness !== "tombstoned") add(agent, "lost", agent.lastSeen + w.tombstoneAfterMs);
    add(agent, "removed", agent.lastSeen + w.pruneAfterMs);
    if (open) add(agent, "abandoned", session.lastSeen + w.tombstoneAfterMs);
  }
  return { thresholds, next };
}

// Bridge for the nomodule app shell (app.js consumes window.CrucibleLogic).
if (typeof window !== "undefined") {
  window.CrucibleLogic = {
    thresholdAsks,
    filterEvents,
    diagnosticLine,
    quotaResetText,
    roundSharesTo,
    sessionCost,
    sessionTokens,
    cycleSpendKind,
    sumSessionSpend,
    relativeTime,
    formatReleaseDate,
    calendarDaysBetween,
    targetDayEnd,
    shippedOutcomeText,
    releaseStartedText,
    clockTime,
    resolveGateDate,
    releaseStripGates,
    releaseStripFocusIndex,
    stripWindowSize,
    releaseStripPage,
    livenessGlyph,
    routeParse,
    workspaceTabs,
    TAB_GROUPS,
    bddIndexRows,
    focusedReleaseView,
    isDeadCr,
    compressWaveRuns,
    roadmapTableColumns,
    dealWaveRows,
    briefCrTitle,
    lifecycleBadge,
    crStatusMark,
    bareDependencyId,
    DEPENDENCY_ANNOTATION_CAP,
    projectRollupLabel,
    projectStatus,
    projectActivity,
    orderProjects,
    emptyStates,
    pairTransitions,
    planCycleIndex,
    timelineRows,
    isTestRun,
    foldRepeatedRuns,
    workflowLens,
    gateDecisionSummaryText,
    releaseGateStopStage,
    releaseGateChipText,
    waveLatestSealedGate,
    drillinDefaultMode,
    agentRole,
    foldSuites,
    digestFailures,
    COVERAGE_LEVEL_ORANGE_MAX,
    COVERAGE_LEVEL_YELLOW_MAX,
    coverageLevelClass,
    coarsenCoverageTrend,
    unfoldCoverageBucket,
    unfoldCoverageSubset,
    coverageHeatSlices,
    TIMELINE_MOST_MS,
    TIMELINE_LEAST_MS,
    timelineFitView,
    timelineSessionLost,
    timelineLostAskDue,
    TIMELINE_ASK_AGAIN_MS,
    timelineExtentAt,
    timelineZoomView,
    timelineCanZoom,
    timelineReadsToMake,
    timelineAxisTicks,
    timelineElapsed,
    timelineLengthWords,
    timelineLaneWords,
    timelineLaneSays,
    timelineModelWords,
    timelineSessionRows,
    timelineIdleSpells,
    timelineOrchestratorIdle,
    timelineLaneSpend,
    timelineLaneOrder,
    timelineSpendRise,
    timelineNameLines,
    timelineDurationWords,
    timelineRunResultWords,
    timelineRunStart,
    timelineFarCrs,
    timelineCrWork,
    timelineDays,
    timelineWorkedStretches,
    timelineLinks,
    timelineOtherProjects,
    timelineJoinLinks,
    timelineLineTick,
    timelineLineSnap,
    timelineLineClamp,
    timelineLineParts,
    timelineLineFromParts,
    timelineLineStep,
    timelineSpendAt,
    timelineSpendSumAt,
    timelineAtWork,
    timelineCrsAtWork,
    timelineLaneWordAt,
    timelineAddressOf,
    timelineAddressRead,
    timelineMessageFacts,
    timelineLinkFacts,
    timelineHandoffFacts,
    timelineRunFacts,
    timelineSessionFacts,
    TIMELINE_FLAG_RANK,
    timelineFlagIcon,
    TIMELINE_CHAR_PX,
    TIMELINE_ICON_PX,
    TIMELINE_ICON_NUMBER_GAP_PX,
    timelineFlagsNumber,
    timelineFlagsDrawnPx,
    timelineJoinFlags,
    noun,
    goalCard,
    // The shell's timer intervals (ms), built fresh on every evaluation so a
    // mount can replace them without touching any exported constant.
    intervals: {
      pollMs: 5000,
      cycleTickMs: 10_000,
      runTickMs: 1000,
      watchdogMs: 5000,
      silenceMs: 20_000,
      reconnectMs: 5000,
    },
  };
}

/**
 * Names laid out along a band, in order of where they start: each stands on
 * the first line where it lies over no other name, so none is left out and
 * none lies on another. `items` are `{ left, right }`, sorted by `left`;
 * answers each one's line, 0 the top.
 */
export function timelineNameLines(items, gap = 8) {
  const ends = [];
  return items.map((item) => {
    let line = ends.findIndex((end) => item.left >= end + gap);
    if (line === -1) {
      line = ends.length;
      ends.push(item.right);
    } else ends[line] = item.right;
    return line;
  });
}

/** How long a run took, spelled out: 41 seconds, 1 minute 30 seconds. */
export function timelineDurationWords(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (seconds < 60) return unit(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? unit(minutes, "minute") : `${unit(minutes, "minute")} ${unit(rest, "second")}`;
}

/** A test run's suite and result in words (unit: 2 of 37 failed, unit: all 12 passed); null without a result. */
export function timelineRunResultWords(run) {
  if (!Number.isFinite(run.total)) return null;
  const suite = run.tier ?? run.kind;
  const failed = Number.isFinite(run.failed) ? run.failed : 0;
  if (failed > 0) return `${suite}: ${failed} of ${run.total} failed`;
  return run.total === 1 ? `${suite}: 1 passed` : `${suite}: all ${run.total} passed`;
}

/** Where a run starts: its reported length before its end, else at its end. */
export function timelineRunStart(run) {
  return Number.isFinite(run.durationMs) && run.durationMs > 0 ? run.at - run.durationMs : run.at;
}

/**
 * The CRs drawn far out, where their work can't be told apart: once the view
 * is a week or more, or holds more than `crowd` sessions, those whose records
 * in hand (`sessions`, `runs`, `cycles`, and `states` by their session's CR),
 * from the first one's start to the last one's end, span less than half of
 * it. Each is drawn as one shape per role, in place of its sessions and runs.
 */
const TIMELINE_FAR_MS = 7 * DAY_MS;
export function timelineFarCrs(records, viewMs, now, onShow = 0, crowd = 150) {
  const far = new Set();
  if (viewMs < TIMELINE_FAR_MS && onShow <= crowd) return far;
  const spans = new Map();
  const note = (cr, first, last) => {
    if (typeof cr !== "string") return;
    const held = spans.get(cr);
    spans.set(cr, held === undefined ? { first, last } : { first: Math.min(held.first, first), last: Math.max(held.last, last) });
  };
  const crOf = new Map();
  for (const s of records.sessions ?? []) {
    crOf.set(s.id, s.cr);
    note(s.cr, s.startedAt, s.endedAt ?? now);
  }
  for (const r of records.runs ?? []) note(r.cr, timelineRunStart(r), r.at);
  for (const c of records.cycles ?? []) note(c.cr, c.startedAt, c.endedAt ?? now);
  for (const st of records.states ?? []) note(crOf.get(st.session), st.at, st.at);
  for (const [cr, span] of spans) if ((span.last - span.first) * 2 < viewMs) far.add(cr);
  return far;
}

/**
 * Each role's work on each far CR, one per lane and CR, oldest first: from the
 * role's first session on it to its last one's end, or, where the role ran
 * for it with no session, from its first run's start to its last one's end;
 * with those sessions, its runs on that CR, how many of them failed, and a
 * count for each state its sessions changed to (`states`).
 */
export function timelineCrWork(sessions, runs, far, now, states = []) {
  const groups = new Map();
  for (const s of sessions) {
    if (!far.has(s.cr)) continue;
    const key = `${s.lane}|${s.cr}`;
    const end = s.endedAt ?? now;
    const held = groups.get(key);
    if (held === undefined) groups.set(key, { id: key, lane: s.lane, cr: s.cr, startedAt: s.startedAt, endedAt: end, sessions: [s], runs: 0, failed: 0, states: {} });
    else {
      held.startedAt = Math.min(held.startedAt, s.startedAt);
      held.endedAt = Math.max(held.endedAt, end);
      held.sessions.push(s);
    }
  }
  const bySession = new Set(groups.keys());
  for (const r of runs) {
    if (typeof r.cr !== "string" || !far.has(r.cr)) continue;
    const key = `${r.lane}|${r.cr}`;
    let g = groups.get(key);
    if (g === undefined) {
      g = { id: key, lane: r.lane, cr: r.cr, startedAt: timelineRunStart(r), endedAt: r.at, sessions: [], runs: 0, failed: 0, states: {} };
      groups.set(key, g);
    } else if (!bySession.has(key)) {
      g.startedAt = Math.min(g.startedAt, timelineRunStart(r));
      g.endedAt = Math.max(g.endedAt, r.at);
    }
    g.runs += 1;
    if (r.outcome === "failed") g.failed += 1;
  }
  const groupOf = new Map();
  for (const g of groups.values()) for (const s of g.sessions) groupOf.set(s.id, g);
  for (const st of states) {
    const g = groupOf.get(st.session);
    if (g !== undefined) g.states[st.state] = (g.states[st.state] ?? 0) + 1;
  }
  return [...groups.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * Each day of the board's zone from the one `since` falls in to the one
 * `until` falls in, oldest first: its first instant and its day (MM-DD).
 */
export function timelineDays(since, until, timeZone) {
  const startOf = (ms) => {
    const offset = zoneOffset(ms, timeZone);
    return Math.floor((ms + offset) / DAY_MS) * DAY_MS - offset;
  };
  const days = [];
  for (let at = startOf(since); at <= until; at = startOf(at + DAY_MS + HOUR_MS)) {
    days.push({ at, day: zonedReading(at, timeZone).day.slice(5) });
  }
  return days;
}

/**
 * The stretches a role was at work on a CR: its sessions, those that overlap
 * or touch made one, oldest first, each with its share of their cost (by
 * their dollars, or by their time when none is priced), the shares summing to 1.
 */
export function timelineWorkedStretches(sessions, now) {
  const sorted = [...sessions].sort((a, b) => a.startedAt - b.startedAt);
  const usdOf = (s) => (s.cost !== undefined && Number.isFinite(s.cost.usd) ? s.cost.usd : 0);
  const out = [];
  for (const s of sorted) {
    const end = s.endedAt ?? now;
    const held = out.at(-1);
    if (held !== undefined && s.startedAt <= held.until) {
      held.until = Math.max(held.until, end);
      held.usd += usdOf(s);
    } else out.push({ since: s.startedAt, until: end, usd: usdOf(s) });
  }
  const usd = out.reduce((sum, w) => sum + w.usd, 0);
  const ms = out.reduce((sum, w) => sum + Math.max(0, w.until - w.since), 0);
  return out.map((w) => ({
    since: w.since,
    until: w.until,
    share: usd > 0 ? w.usd / usd : ms > 0 ? Math.max(0, w.until - w.since) / ms : 1 / out.length,
  }));
}

/**
 * The joining's one constant: arrows of the same two lanes, kind and
 * direction standing less than this many pixels after their group's first are
 * drawn as one.
 */
export const TIMELINE_JOIN_PX = 14;

/**
 * A party's lane, as a link reaches it: this project's registered address
 * (whose party carries its `orchestrator`) its orchestrator's lane, another
 * address of this project a lane of its own, any other project's party its
 * project's lane; with whether the party is this project's.
 */
function timelinePartyLane(party, projectKey) {
  const ours = party.projectKey === projectKey && party.external !== true;
  if (!ours) return { lane: `project:${party.address}`, ours };
  if (typeof party.orchestrator === "string" && party.orchestrator !== "") return { lane: `orchestrator:${party.orchestrator}`, ours };
  return { lane: `address:${party.address}`, ours };
}

/**
 * Every link of the records, in order of time (a tie in the records' order):
 * a start from a session's dispatcher's lane to its own at its start; a
 * report back from a session that ended by itself to its dispatcher's lane
 * at its end; and a message, one arrow for each party at the other end from
 * this project: sent by us, to each recipient that isn't the sender; sent to
 * us or to us in copy, from the sender; none between two other projects.
 * Between this project's own addresses a link is among `agents`, with
 * another project among `projects`.
 */
export function timelineLinks(records, projectKey) {
  const links = [];
  for (const s of records.sessions ?? []) {
    if (typeof s.dispatchedBy !== "string" || s.dispatchedBy === "") continue;
    const dispatcher = `orchestrator:${s.dispatchedBy}`;
    links.push({ kind: "start", among: "agents", from: dispatcher, to: s.lane, at: s.startedAt, session: s.id });
    if (s.status === "done" && Number.isFinite(s.endedAt)) {
      links.push({ kind: "report", among: "agents", from: s.lane, to: dispatcher, at: s.endedAt, session: s.id });
    }
  }
  for (const m of records.messages ?? []) {
    const from = timelinePartyLane(m.from, projectKey);
    const seen = new Set();
    for (const r of m.recipients ?? []) {
      if (r.address === m.from.address) continue;
      const to = timelinePartyLane(r, projectKey);
      if (!from.ours && !to.ours) continue;
      if (seen.has(to.lane)) continue;
      seen.add(to.lane);
      links.push({
        kind: "message",
        among: from.ours && to.ours ? "agents" : "projects",
        from: from.lane,
        to: to.lane,
        at: m.at,
        message: { store: m.store, id: m.id },
        subject: m.subject,
        cc: r.role === "cc",
      });
    }
  }
  // A stable sort keeps a tie in the records' order.
  return links.sort((a, b) => a.at - b.at);
}

/**
 * The other projects' parties a link reaches, once each by address, in order
 * of their first message: `projectKey` only for a project of this board.
 */
export function timelineOtherProjects(messages, projectKey) {
  const found = new Map();
  for (const m of [...messages].sort((a, b) => a.at - b.at)) {
    const parties = [m.from, ...(m.recipients ?? [])];
    for (const link of timelineLinks({ messages: [m] }, projectKey)) {
      for (const lane of [link.from, link.to]) {
        if (!lane.startsWith("project:") || found.has(lane)) continue;
        const party = parties.find((p) => `project:${p.address}` === lane);
        found.set(lane, {
          lane,
          address: party.address,
          project: party.project,
          ...(party.external !== true && typeof party.projectKey === "string" ? { projectKey: party.projectKey } : {}),
        });
      }
    }
  }
  return [...found.values()];
}

/**
 * The arrows as drawn over `view` `widthPx` wide, in order of time: links of
 * the same two lanes and kind, whichever way they point, taken in order of
 * time, join from a group's first while they stand less than
 * `TIMELINE_JOIN_PX` after it. One walk over the links; each group `{ kind,
 * among, from, to, at, last, links }`, `from`, `to` and `at` its first's and
 * `last` its last's time; `links` holds both directions in time order.
 */
export function timelineJoinLinks(links, view, widthPx) {
  const msPerPx = (view.until - view.since) / Math.max(1, widthPx);
  const reach = TIMELINE_JOIN_PX * msPerPx;
  const sorted = [...links].sort((a, b) => a.at - b.at);
  const open = new Map();
  const groups = [];
  for (const link of sorted) {
    const pair = link.from < link.to ? [link.from, link.to] : [link.to, link.from];
    const key = JSON.stringify([link.kind, ...pair]);
    const held = open.get(key);
    if (held !== undefined && link.at - held.at < reach) {
      held.links.push(link);
      held.last = link.at;
      continue;
    }
    const group = { kind: link.kind, among: link.among, from: link.from, to: link.to, at: link.at, last: link.at, links: [link] };
    open.set(key, group);
    groups.push(group);
  }
  return groups;
}

/** The orange line's ticks, finest first. */
const TIMELINE_LINE_TICKS = [1_000, 10_000, MINUTE_MS, 15 * MINUTE_MS, HOUR_MS];

/**
 * The orange line's tick: the smallest of 1 s, 10 s, 1 min, 15 min and 1 h
 * that is at least three quarters of a pixel wide on a chart `widthPx` wide
 * showing `viewMs`; 1 h when none is.
 */
export function timelineLineTick(viewMs, widthPx) {
  return TIMELINE_LINE_TICKS.find((t) => (t * widthPx) / viewMs >= 0.75) ?? HOUR_MS;
}

/** The whole tick of the zone's clock nearest `at`. */
export function timelineLineSnap(at, tickMs, timeZone) {
  const offset = zoneOffset(at, timeZone);
  return Math.round((at + offset) / tickMs) * tickMs - offset;
}

/** `at` held between the board's first record and now. */
export function timelineLineClamp(at, first, now) {
  return Math.min(now, Math.max(first, at));
}

/** `{ day, hour, minute }` of `at` on the zone's clock. */
export function timelineLineParts(at, timeZone) {
  const { day, clock } = zonedReading(at, timeZone);
  return { day, hour: Number(clock.slice(0, 2)), minute: Number(clock.slice(3, 5)) };
}

/**
 * The moment a day, hour and minute name on the zone's clock, at the minute's
 * first second: of an hour that comes twice the first of the two; of an hour
 * that doesn't come, the next that does, at the same minute.
 */
export function timelineLineFromParts({ day, hour, minute }, timeZone) {
  const [y, m, d] = day.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, hour, minute);
  const before = naive - zoneOffset(naive - 14 * HOUR_MS, timeZone);
  const after = naive - zoneOffset(naive + 14 * HOUR_MS, timeZone);
  const reads = (at) => {
    const p = timelineLineParts(at, timeZone);
    return p.day === day && p.hour === hour && p.minute === minute;
  };
  const found = [before, after].sort((a, b) => a - b).find(reads);
  return found ?? before;
}

/**
 * One arrow of the line's row: an hour and a minute are their own length of
 * time; a day is the calendar's, at the same hour, minute and second.
 */
export function timelineLineStep(at, unit, by, timeZone) {
  if (unit === "minute") return at + by * MINUTE_MS;
  if (unit === "hour") return at + by * HOUR_MS;
  const parts = timelineLineParts(at, timeZone);
  const [y, m, d] = parts.day.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10);
  const seconds = ((at % MINUTE_MS) + MINUTE_MS) % MINUTE_MS;
  return timelineLineFromParts({ day: next, hour: parts.hour, minute: parts.minute }, timeZone) + seconds;
}

/**
 * A session's spend by `at`, `{ usd, approx }`: the height of the rise the
 * page draws there (timelineSpendRise). Nothing before or at its start; at one
 * of the rise's points, its figure; between two points the rise's height,
 * approximate unless the rise is flat there; its cost from its end (now while
 * open) on. Null once a session of unknown cost has begun.
 */
export function timelineSpendAt(session, at, now, telemetryWholeSince) {
  if (at < session.startedAt) return { usd: 0, approx: false };
  if (session.cost === undefined || session.cost === null) return null;
  if (at === session.startedAt) return { usd: 0, approx: false };
  const end = session.endedAt ?? now;
  if (at >= end) return { usd: session.cost.usd, approx: false };
  const { points } = timelineSpendRise(session, now, telemetryWholeSince);
  const exact = points.filter((p) => p.at === at).at(-1);
  if (exact !== undefined) return { usd: exact.usd, approx: false };
  const after = points.findIndex((p) => p.at > at);
  const from = points[after - 1];
  const to = points[after];
  if (from.usd === to.usd) return { usd: from.usd, approx: false };
  return { usd: from.usd + ((to.usd - from.usd) * (at - from.at)) / (to.at - from.at), approx: true };
}

/**
 * The spend of `sessions` by `at`, as the summary sums it: one sum for each
 * kind of cost of the sessions begun by then, in the board's order, to the
 * cent, approximate where any part is a straight share; how many of them are
 * of unknown cost.
 */
export function timelineSpendSumAt(sessions, at, now, telemetryWholeSince) {
  const costs = [];
  let unpriced = 0;
  for (const s of sessions) {
    if (at < s.startedAt) continue;
    const spent = timelineSpendAt(s, at, now, telemetryWholeSince);
    if (spent === null) {
      unpriced += 1;
      continue;
    }
    const held = costs.find((c) => c.source === s.cost.source && c.notional === s.cost.notional);
    if (held !== undefined) {
      held.usd += spent.usd;
      held.approx = held.approx || spent.approx;
    } else costs.push({ ...s.cost, usd: spent.usd, approx: spent.approx });
  }
  costs.sort((a, b) => costRank(a) - costRank(b));
  for (const c of costs) c.usd = Math.round(c.usd * 100) / 100;
  return { costs, unpriced };
}

/** The sessions at work at `at`, in the order they began: from the start to just before the end; one open to now. */
export function timelineAtWork(sessions, at, now) {
  return sessions
    .filter((s) => s.startedAt <= at && (s.endedAt === undefined || s.endedAt === null ? at <= now : at < s.endedAt))
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** The CRs at work at `at`, in the order their first session then at work began, each with its roles once. */
export function timelineCrsAtWork(sessions, at, now) {
  const out = [];
  for (const s of timelineAtWork(sessions, at, now)) {
    if (typeof s.cr !== "string" || s.cr === "") continue;
    let held = out.find((c) => c.cr === s.cr);
    if (held === undefined) {
      held = { cr: s.cr, roles: [] };
      out.push(held);
    }
    if (!held.roles.includes(s.role)) held.roles.push(s.role);
  }
  return out;
}

/**
 * What a lane says at `at` within `scope`, in its own words: null while one
 * of its sessions in the scope is at work; else the word its lane says then
 * (`timelineLaneSays`): idle between two of its sessions, not started, done,
 * abandoned, end unknown.
 */
export function timelineLaneWordAt(sessions, scope, at, now, runs = []) {
  const inScope = sessions.filter((s) => s.startedAt < scope.last && (s.endedAt ?? now) > scope.first);
  if (timelineAtWork(inScope, at, now).length > 0) return null;
  const says = timelineLaneSays(sessions, scope, now, runs);
  if (says.some((w) => w.word === "idle" && at >= w.start && at < w.end)) return "idle";
  const word = says.find((w) => w.word !== "idle" && at >= w.start && at <= w.end);
  return word?.word ?? null;
}

// ── The Timeline's address, its cards' facts, and its events' icons ────────

/**
 * The Timeline's address for what is on show: nothing with no view; while a
 * scope is fitted, that scope alone; once the reader has moved from the fit,
 * or with no scope, the stretch on show in whole milliseconds.
 */
export function timelineAddressOf({ view, scope, fitted }) {
  if (view === null || view === undefined) return "";
  const params = new URLSearchParams();
  if (fitted && scope) {
    if (scope.kind === "cr") params.set("cr", scope.cr);
    else {
      params.set("release", scope.release);
      if (scope.kind === "wave") params.set("wave", scope.wave);
    }
  } else {
    params.set("since", String(Math.round(view.since)));
    params.set("until", String(Math.round(view.until)));
  }
  return `?${params.toString()}`;
}

/**
 * What an address names: a scope the queue holds, a stretch (cut to the
 * widest view within it, or widened to the narrowest around it), or null for
 * none and for nonsense.
 */
export function timelineAddressRead(search, queue) {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const rows = queue ?? [];
  if (params.has("cr")) {
    const cr = params.get("cr");
    return cr !== "" && rows.some((r) => r.cr === cr) ? { scope: { kind: "cr", cr } } : null;
  }
  if (params.has("release")) {
    const release = params.get("release");
    if (release === "") return null;
    if (params.has("wave")) {
      const wave = params.get("wave");
      return rows.some((r) => r.release === release && String(r.wave) === wave) ? { scope: { kind: "wave", release, wave } } : null;
    }
    return rows.some((r) => r.release === release) ? { scope: { kind: "release", release } } : null;
  }
  const since = params.get("since");
  const until = params.get("until");
  if (since === null || until === null || !/^\d+$/.test(since) || !/^\d+$/.test(until)) return null;
  let a = Number(since);
  let b = Number(until);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a >= b) return null;
  if (b - a > TIMELINE_MOST_MS) a = b - TIMELINE_MOST_MS;
  else if (b - a < TIMELINE_LEAST_MS) {
    a = Math.floor((a + b) / 2 - TIMELINE_LEAST_MS / 2);
    b = a + TIMELINE_LEAST_MS;
  }
  return { view: { since: a, until: b } };
}

/** A party as a card names it: its address and its project. */
function timelinePartyNamed(party) {
  return { address: party.address, project: party.project };
}

/**
 * A message's card: its subject whole, from whom, to whom and who had a copy,
 * when, the message it answers (its subject where the page holds it, else
 * null) and when it was first answered. Each unknown null.
 */
export function timelineMessageFacts(message, messages) {
  const recipients = message.recipients ?? [];
  let answers = null;
  if (message.inReplyTo !== undefined && message.inReplyTo !== null) {
    const asked = (messages ?? []).find((m) => m.store === message.store && m.id === message.inReplyTo);
    answers = { subject: asked ? asked.subject : null };
  }
  return {
    subject: message.subject,
    from: timelinePartyNamed(message.from),
    to: recipients.filter((r) => r.role !== "cc").map(timelinePartyNamed),
    cc: recipients.filter((r) => r.role === "cc").map(timelinePartyNamed),
    at: message.at,
    answers,
    answeredAt: Number.isFinite(message.answeredAt) ? message.answeredAt : null,
  };
}

/**
 * An arrow's card, one or joined: how many arrive at its `to` and at its
 * `from`, the first's and the last's time, and every one in time order.
 */
export function timelineLinkFacts(group) {
  const links = [...group.links].sort((a, b) => a.at - b.at);
  return {
    kind: group.kind,
    from: group.from,
    to: group.to,
    toCount: links.filter((l) => l.to === group.to).length,
    fromCount: links.filter((l) => l.to === group.from).length,
    first: links[0]?.at ?? group.at,
    last: links[links.length - 1]?.at ?? group.last,
    items: links.map((l) => ({ at: l.at, from: l.from, to: l.to, subject: typeof l.subject === "string" ? l.subject : null })),
  };
}

/**
 * A start's card (who started whom, of what role, when) or a report's (who
 * reported to whom, when, how its session ended, how long it ran, its cost).
 */
export function timelineHandoffFacts(link, sessions) {
  const s = (sessions ?? []).find((x) => x.id === link.session);
  if (link.kind === "start") {
    return { kind: "start", who: link.from, whom: s?.agentId ?? null, role: s?.role ?? null, at: link.at };
  }
  const length = s !== undefined && Number.isFinite(s.endedAt) && Number.isFinite(s.startedAt) ? s.endedAt - s.startedAt : null;
  return { kind: "report", who: s?.agentId ?? null, whom: link.to, at: link.at, ended: s?.status ?? null, lengthMs: length, cost: s?.cost ?? null };
}

/** A run's card: its suite, its tests in numbers, its length, whose, its cycle and CR. */
export function timelineRunFacts(run) {
  const total = Number.isFinite(run.total) ? run.total : null;
  const failed = total !== null && Number.isFinite(run.failed) ? run.failed : null;
  const suite = typeof run.tier === "string" && run.tier !== "" ? run.tier : run.kind;
  return {
    suite,
    total,
    passed: failed !== null ? total - failed : null,
    failed,
    lengthMs: Number.isFinite(run.durationMs) ? run.durationMs : null,
    agentId: run.agentId,
    cycleId: Number.isFinite(run.cycleId) ? run.cycleId : null,
    cr: typeof run.cr === "string" && run.cr !== "" ? run.cr : null,
    outcome: run.outcome,
  };
}

/** A session's card: its role, id, model, start, end, how it ended, cost against its cap, runs and failures. */
export function timelineSessionFacts(session, runs, _now) {
  const own = (runs ?? []).filter((r) => r.session === session.id);
  const running = session.status === "running";
  return {
    role: session.role,
    agentId: session.agentId,
    model: typeof session.model === "string" && session.model !== "" ? session.model : null,
    startedAt: session.startedAt,
    endedAt: !running && Number.isFinite(session.endedAt) ? session.endedAt : null,
    ended: session.status,
    cost: session.cost ?? null,
    capUsd: Number.isFinite(session.cap?.costUsd) ? session.cap.costUsd : null,
    runs: own.length,
    failed: own.filter((r) => r.outcome === "failed").length,
  };
}


/** An event's or a gate's icon: by the event's type whatever its case, a gate by its outcome. */
export function timelineFlagIcon(flag) {
  if (flag.kind === "gate") return flag.outcome === "failed" ? "gate-failed" : "gate-passed";
  const type = String(flag.type ?? "").toLowerCase();
  if (type === "ruling") return "ruling";
  if (type === "question" || (type.endsWith("-asked") && type.length > "-asked".length)) return "question";
  if (type === "decision" || type === "gate-decision") return "decision";
  if (type === "note") return "note";
  return "other";
}

/** The number a joined icon draws for `n` events: its digits, 99+ from a hundred on. */
export function timelineFlagsNumber(n) {
  return n >= 100 ? "99+" : String(n);
}

/** What a group of `n` events draws from its first's place, px: its icon, and for more than one a gap and its number. */
export function timelineFlagsDrawnPx(n) {
  if (n <= 1) return TIMELINE_ICON_PX;
  return TIMELINE_ICON_PX + TIMELINE_ICON_NUMBER_GAP_PX + TIMELINE_CHAR_PX * timelineFlagsNumber(n).length;
}

/**
 * One lane's flags as drawn over `view` `widthPx` wide, in time order, in one
 * walk: a flag joins the open group while its icon would stand closer than
 * `TIMELINE_ICON_CLEAR_PX` to what that group draws so far (its icon, and its
 * number once it holds more than one), whatever its kind; each group
 * `{ at, last, icon, flags }`, its icon the most pressing of its flags'.
 */
export function timelineJoinFlags(flags, view, widthPx) {
  const msPerPx = (view.until - view.since) / Math.max(1, widthPx);
  const groups = [];
  let open = null;
  for (const flag of [...flags].sort((a, b) => a.at - b.at)) {
    const icon = timelineFlagIcon(flag);
    if (open !== null && flag.at - open.at < (timelineFlagsDrawnPx(open.flags.length) + TIMELINE_ICON_CLEAR_PX) * msPerPx) {
      open.flags.push(flag);
      open.last = flag.at;
      if (TIMELINE_FLAG_RANK.indexOf(icon) < TIMELINE_FLAG_RANK.indexOf(open.icon)) open.icon = icon;
      continue;
    }
    open = { at: flag.at, last: flag.at, icon, flags: [flag] };
    groups.push(open);
  }
  return groups;
}

/** A count with its noun agreeing: 1 CR, 2 CRs. */
export function noun(n, word) {
  return n === 1 ? word : `${word}s`;
}

const GOAL_NO_SUMMARY = "no summary for this goal";
const GOAL_UNREADABLE = "its summary can't be read now";

/**
 * A goal's card, as facts: what the card beside a goal says, and the goal's
 * button's title before any click. `read` is the project's goals as
 * `GET …/goals` answers them, or `null` while that read has not come or where
 * it failed; `entries` the CRs of the release on show (the whole queue where
 * none is), `release` that release or `null`. The goal is compared as written;
 * a dead CR is not counted; merged is `roadmapMerged`'s rule.
 */
export function goalCard(goal, read, entries, release) {
  const held = read === null ? undefined : (read.goals ?? []).find((g) => g.id === goal);
  const summary = read === null ? "unreadable" : held === undefined ? "none" : "registered";
  const withdrawn = summary === "registered" && held.withdrawn === true;
  const promise =
    summary === "registered" ? held.promise ?? GOAL_NO_SUMMARY : summary === "none" ? GOAL_NO_SUMMARY : GOAL_UNREADABLE;
  const under = summary === "registered" && typeof held.under === "string" && held.under !== "" ? held.under : null;
  const oneLine = promise.replace(/[\r\n]+/g, " ");
  const title = withdrawn ? `withdrawn · ${oneLine}` : oneLine;
  let crs = 0;
  let points = 0;
  let merged = 0;
  let unpointed = 0;
  for (const entry of entries) {
    if (entry?.goal !== goal || isDeadCr(entry)) continue;
    crs += 1;
    if (typeof entry.points === "number" && Number.isFinite(entry.points)) {
      points += entry.points;
      if (roadmapMerged(entry)) merged += entry.points;
    } else {
      unpointed += 1;
    }
  }
  const figures =
    `${release ?? "all releases"}: ${crs} ${noun(crs, "CR")}, ${points} ${noun(points, "point")}, ${merged} merged` +
    (unpointed > 0 ? `, ${unpointed} without points` : "");
  return { goal, summary, withdrawn, promise, under, title, release: release ?? null, crs, points, merged, unpointed, figures };
}
