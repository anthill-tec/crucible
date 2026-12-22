# DN — Crucible Analytics: progress, velocity & delivery estimation

**Author:** Antony John
**Co-author:** claude (orchestrator — crucible)
**Date:** 2026-07-16 · **amended 2026-09-24** (CR-CRU-022 gap analysis + user rulings) ·
**amended 2026-09-27** (velocity follows the flow — CR-CRU-161, user rulings) ·
**amended 2026-10-08** (the release band reads remaining of the release's live total — CR-CRU-174 §S1) ·
**amended 2026-12-22** (accurate clocks, and the project's week first — CR-CRU-337, user rulings)
**Status:** LOCKED 2026-07-16; **AMENDED and APPROVED 2026-09-24** — the SCRUM model below supersedes
the size-weighted, per-wave, snapshot-based model this note first locked. Ships **0.3.0**.
**Consumed by:** [PRD-crucible-v2.md](PRD-crucible-v2.md) (design input) · CR-CRU-022 (implementation) ·
CR-CRU-161 (rolling-window velocity) · CR-CRU-160 (the burndown's size and projection)
**Depends on designs:** [DN-model-b-language.md](DN-model-b-language.md) (Cycle/CR/Wave ontology) ·
[DN-crucible-roadmap-view.md](DN-crucible-roadmap-view.md) (release-focused roadmap) ·
[DN-crucible-responsive-model.md](DN-crucible-responsive-model.md) (bands) · CR-CRU-091 (declared release target)
**Visual contract:** storyboard **F16** (placement + story-point rules) and **F14¾** (the analytics pane),
both approved 2026-09-24.

## What changed on 2026-09-24, and why

The first lock (2026-07-16) was made before the roadmap became release-focused (2026-08-28), before
per-CR declaration verbs replaced the bulk queue post, and without a way to size work. CR-CRU-022's gap
analysis measured the consequences: **0 of 144 queue rows carried a size and no verb could set one**,
the per-wave forecast could not be compared with a target that belongs to a *release*, and the snapshot
table assumed a route that 0.3.0 removes. The user then ruled a SCRUM model:

| Was | Now | Ruling |
| --- | --- | --- |
| Project-wide, per-wave analytics | **Scoped to the focused release**; waves order work inside it | user, 2026-09-24 |
| `size` XS/S/M → "wCR" weights | **Story points**, Fibonacci 1·2·3·5·8·13, declared in the **planning game** | user, 2026-09-24 |
| Velocity = cycles/day + wCR/week | **SCRUM velocity = story points merged per calendar week** | user, 2026-09-24 |
| Burndown from queue snapshots | **SCRUM burndown**: points remaining vs days, ideal line to the target, labelled events | user, 2026-09-24 |
| Per-wave `targetDate` via `queue-file` | The **release's declared target** (CR-CRU-091) | CR-022 re-base, 2026-08-28 |
| Everything in the Roadmap pane | **Hybrid**: velocity in the Project band, release band in zone 3, burndown in the pane | user, 2026-09-24 |

## What changed on 2026-09-27, and why

Measured on the dev board: the calendar-week model read **16 pts/week** from one completed week while
**96 points** had merged since that Monday, and the 0.3.0 forecast could not exist before its own
target (its third completed week closes about two weeks after it). Agentic delivery is continuous and
bursty; the throughput limit is the human approvals, not the agents. The user ruled:

| Was | Now | Ruling |
| --- | --- | --- |
| Velocity = points per completed calendar week, mean of the last 3 | **Points merged in a trailing window of N days, shown per day** | user, 2026-09-27 |
| Forecast samples completed weeks; refuses under 3 | **Forecast samples days in the window; refuses until the history spans one window** | user, 2026-09-27 |
| One fixed iteration | **The window is per project: 3, 7 or 14 days, default 7**, set in the projects manager | user, 2026-09-27 |

## What changed on 2026-10-07, and why

The trailing window of 2026-09-27 (CR-CRU-161 as first filed) was never built; the calendar-week
model still ran. Reviewing the burndown, the user ruled that the forecast's horizon is **the release
itself, so far**, working against its declared target, rather than a fixed window of the project's
history. Measured the same day: 0.3.0's live forecast put P50 and P80 on the same day (10-20),
because whole-week samples give the Monte Carlo only a few distinct outcomes.

| Was (2026-09-27, unbuilt) | Now | Ruling |
| --- | --- | --- |
| Velocity over a trailing 3/7/14-day window of the project's merges | **The focused release's pace so far**: its points merged since the release started ÷ the days since, per day | user, 2026-10-07 |
| Forecast samples the window's days; refuses until the history spans one window | **Forecast samples every day since the release started** (idle days are zeros); **dated as soon as one pointed CR of the release has merged** | user, 2026-10-07 |
| The window is per project, set in the projects manager | **No window setting**: the release's start bounds the history | user, 2026-10-07 |

## What changed on 2026-12-22, and why

Approved by the user on 2026-12-22 with storyboard frames **F40 to F43**. §5 to §11 below state the approved design;
CR-CRU-337 builds it.

**What the user saw.** On the second day of a working week the Velocity card read `0 pts / day`. It was right by the rules:
1.1.0 had merged nothing yet. The rules were the problem. Recomputed from the dev board's plans and queue on 2026-12-22:

| What is wrong | Measured |
| --- | --- |
| A release's clock starts when its first CR is filed, not when work starts | 1.1.0 counted from Sat 12-19, two days before its first cycle, while 1.0.1 was still being finished |
| The clock never stops at the ship | 1.0.0 reads 6.3 pts / day and keeps falling; from its first cycle to its ship it was 12.6 |
| The committed total is the first CR filed; the rest of the plan reads as added scope | 1.1.0 starts at 8 of 60, 1.0.0 at 2 of 88 |
| Days are UTC | 67 of the board's merges, made between 00:00 and 05:30 local time, count for the day before |
| Weeks count from the release's first day | no bar means "this week" |

**The user's rulings, 2026-12-22:**

- The Velocity card's main number is the **project's points this week**, with the release's pace beneath it.
- A part-finished CR earns nothing. Points count at the merge; progress is shown apart.
- The scoring does not change. Only the computation does, to be as accurate as possible.
- The forecast samples the **project's last 14 days**, not the release's own. This replaces the ruling of 2026-10-07.

**The rules:**

1. **Release start:** the earliest `activatedAt` among the cycles of the release's CRs. With none, the release has not
   started, and it has no pace.
2. **Release end:** its ship, else now. Nothing after the ship moves its pace or its burndown.
3. **Pace:** the release's points merged from start to end, over the local days from start to end, both counted.
4. **Pace needed:** the points left, over the days left, today and the target day both counted. It is absent with no target,
   once the target day has passed, and once nothing is left.
5. **Days and weeks** are those of the board's time zone: `time_zone` in the `[server]` table of its `crucible.toml`, UTC
   when unset (the user, 2026-12-22). Times are stored and computed in UTC; the zone decides only where a day or a week
   begins, and what the board prints. A week runs Monday to Sunday. A declared target is a calendar date.
6. **This week:** the points of every CR of the project merged since Monday, whatever its release. The weeks view shows the
   same total for each of the last six weeks.
7. **In progress:** the points of the CRs with an open plan and at least one cycle activated, with their cycles done of
   cycles planned. Never added to a total. A merged, voided or superseded CR is not in progress.
8. **Committed points:** the points of the release's live CRs at its start. Only later declarations are scope steps, so a
   declaration made before the start draws none.

9. **A merged CR belongs to the release that held it at the merge.** Moving it later changes neither release, and a shipped
   release reads its CRs' points as they stood at its ship.
10. **The forecast counts the work ahead** (the user, 2026-12-22): the points left in the unshipped releases ahead of this
    one, in the roadmap's order, are worked through first. A release ships before the next one's work starts.

Chores stay out of every number (DN-crucible-chores).

**Why the forecast's days changed (§7).** Each pace was tested on each of the 85 days of 0.3.0 to 1.0.0, against the pace
the release really held from then on:

| Pace taken from | Average miss | In a release's first 5 days |
| --- | --- | --- |
| the release, from its first filing (before) | 10.9 pts / day | 12.5 |
| the release, from its first cycle | 7.4 | 8.7 |
| **the project's last 14 days (chosen)** | 6.5 | 4.9 |
| the project's last 28 days | 6.7 | 5.4 |

This compares paces, not the forecast's own dates. Every option misses by a wide margin, so the forecast stays a range.

## 1 Why

Model-B execution already stamps every unit of work: runs carry timestamps and durations, cycles carry
`activatedAt`/`doneAt`, plans carry `filedAt`/`closedAt` + the merge commit, and the queue carries each
CR's release, wave and dependencies. What it lacked was an **estimate of size**. SCRUM supplies it the
standard way — each CR is given story points in a planning game at design time — and everything else
(velocity, burndown, forecast) is derived from that declaration plus the data already collected.

## 2 First principles (binding)

1. **One declaration, everything else derived.** The only new input is a CR's story points, declared
   once at design. Every metric derives from that plus data already collected (runs, cycles, plans,
   lifecycle events, queue). No agent reports anything new.
   **Amended 2026-12-19 (the user, DN-crucible-agent-activity):** a dispatcher now reports new facts for its agents:
   sessions, spend and interactions. Points-based velocity, burndown and forecast are unchanged.
2. **Bands, never points.** Estimates are P50/P80 ranges. A single predicted date is never rendered.
3. **No fabrication.** Below the confidence gate, and wherever a CR is unpointed, surfaces show what is
   missing and say so — never an extrapolated value, and never a default weight.
4. **Scope changes are visible, and attributed.** Every declaration that moves the burndown (a CR added,
   voided, superseded or re-pointed) is journalled with its author and time, and renders as a labelled
   step — never rewritten history.
5. **Two clocks, kept apart.** Machine time and loop time measure different things and are never summed
   into one number (§3). Neither is velocity.

## 3 The two-clock model

A cycle's wall-clock (`doneAt − activatedAt`) contains two different things:

| Clock | Definition | Derived from |
|---|---|---|
| **Execution time** `exec(c)` | time agents actually ran for cycle `c` | Σ `duration_ms` of the cycle's `cycleId`-linked runs (compile + test events) |
| **Loop time** `loop(c)` | `doneAt(c) − activatedAt(c)` | cycle stamps (CR-011 C4) |
| **Gate latency** `gate(c)` | `loop(c) − exec(c)`, floored at 0 | derived |

Execution time is *machine velocity* (how fast the agents deliver when
running); gate latency is *loop overhead* (orchestrator attention, user
review, scheduling). Classic trackers cannot make this split; Crucible can
because every run is stamped and cycle-linked. Reported separately, always.

**Amendment (2026-07-17 — CR-CRU-023 §S3, user-sanctioned option (a)):** the
LIVE ticking display on an ACTIVE cycle shows **attention time**
(`activeMs`) — accumulated server-up epochs anchored at
`max(activatedAt, storeBootedAt)` — so service restarts RESUME from the
persisted setpoint and infrastructure downtime is EXCLUDED from the ticking
value. `loop(c)` as defined above (`doneAt − activatedAt`, downtime
INCLUDED) is unchanged and remains what SEALED durations display.
Attention time is a display metric today; if analytics later want it, that
is a new DN decision, not a silent swap.

**Amendment (2026-09-24):** under the SCRUM model these clocks are **flow** metrics, not velocity. They
render as a secondary "flow" line beneath velocity (`exec 38m · gate 22m per cycle`). Every
`cycleId`-linked run counts toward `exec(c)`, **including BDD e2e runs** (CR-CRU-015 landed them
cycle-linked) and orchestrator gate runs bound to a cycle — resolving former open question 2.

## 4 Story points and the planning game

- **Scale:** planning-poker Fibonacci — **1 · 2 · 3 · 5 · 8 · 13**. Any other value is refused.
- **When:** at design, during the CR's **gap analysis** (the planning game): the orchestrator proposes
  points with reasoning; the user confirms or changes them.
- **How:** `cr-plan --points N` — the per-CR declaration verb that already sets release and wave. There
  is no bulk path.
- **Re-pointing** after a release has started is allowed, and is a journalled scope change (§6).
- **Unpointed CRs are never counted as 1.** A release containing unpointed CRs lists them as
  *unpointed* on its band, excludes them from its point totals, and its forecast refuses (§7).

## 5 Velocity (the project's week, and the release's pace)

Amended 2026-12-22. All days are local days: those of the board's `time_zone` setting.

- **This week:** the story points of every CR of the project whose plan closed with a merge since Monday, whatever its
  release. This is the card's main number. The payload also carries last week's days and the last six weeks' totals.
- **In progress:** the points of the CRs with an open plan and at least one activated cycle, with their cycles done of
  cycles planned. Shown on its own line and never added to a total. An unpointed one is named, with no points.
- **The release's clock** starts at the earliest `activatedAt` among the cycles of its CRs, and stops at its ship. A release
  with no activated cycle has not started: it has no pace, and the card says so.
- **The release's pace:** its points merged from start to end (its ship, else now), over the local days from start to end,
  both counted.
- **The pace needed:** its points left, over the days left, today and the target day both counted. Absent before the release
  starts, with no declared target, once the target day has passed, once nothing is left, and once shipped.
- **Unpointed CRs** count in no number, and are named where they would have.
- **Scope:** the card lives in the **Project band**, the same on every tab. The flow line (exec · gate per cycle) stays
  project-level.

## 6 Burndown (release-level)

A SCRUM burndown for the **focused release**:

- **y:** story points remaining in the release; **x:** days, from the release's start to its declared
  target (CR-CRU-091) or to today if later.
- **Release start (amended 2026-12-22):** the release's clock start (§5), its first activated cycle. A release that has not
  started draws its planned points, with no actual line and no ideal line.
- **Release end:** its ship. A shipped release's lines stop there.
- **Committed points (amended 2026-12-22):** the points of the release's live CRs at its start. Planning done before the
  start is in this total and draws no step.
- **Ideal line:** a straight line from the points committed at release start to 0 on the target date.
  With no declared target there is no ideal line (absent, not defaulted).
- **Actual line:** steps **down** when a CR's plan closes with a merge; steps **up** when points are
  added (a CR planned into the release, or re-pointed upward); steps **down** when points leave by
  declaration (a CR voided, superseded, moved out, or re-pointed downward).
- **Every step is labelled** with the CR and what moved it (`−8 · CR-139 merged`,
  `+5 scope · CR-144 filed`), in F14¾'s style.
- **Source of scope events:** an append-only **declaration journal** written by the per-CR verbs
  (`cr-plan` incl. `--points`, `cr-void`, `cr-supersede`), each row carrying the CR, the verb, the
  change, the author (the registered caller) and the time. No queue snapshots.
- A CR whose `lifecycle.state` is VOID or SUPERSEDED contributes nothing to the remaining total
  (CR-CRU-147's dead-CR predicate — whichever of 022 and 147 lands first owns it).
- **On the page,** the large chart and the band's small one draw the same lines in the same colours: the points left as
  an orange stepped line, the ideal line dashed grey, and each step up of scope added after the start drawn thicker, in
  amber. A release not started draws no line, and the pane names its planned points.

## 7 Forecast (Monte Carlo, release-level)

1. From the **project's** daily pointed merges over its **last 14 local days**, today included, build the empirical
   distribution of points per day; days with no merge are zeros (amended 2026-12-22). A project younger than 14 days uses
   the days since its first activated cycle.
2. For each of `N = 1000` draws: sample days until the points left in the **unshipped releases ahead** of this one,
   in the roadmap's order (by version), and then the release's own **remaining points** reach 0; record the completion
   date. A release ships before the next one's work starts. A shipped release ahead counts for nothing. Waves order the
   work inside the release but do not change the total.
3. **P50/P80** completion dates across the draws.

- **Confidence gate (amended 2026-12-22):** with no pointed merge in those days →
  `status: "insufficient_history"`, with no band values. Once dated, the answer says how many days it
  rests on. A release needs no merge of its own to be dated.
- **Unpointed gate:** any remaining CR unpointed, in the release or in a release ahead → `status: "unpointed"`, naming
  them, with no band values.
- **Shipped (amended 2026-12-13):** a release the board records as shipped is not simulated. It answers
  `status: "shipped"` with `deliveredAt`, the ship date in epoch seconds: the earliest `deliveredAt` among
  the label's delivered records. Against a declared target it adds `outcome` (`ahead`, `on-time` or
  `behind`) and `outcomeDays`, comparing the local calendar day of the ship (amended 2026-12-22) with the target's date: whole days,
  never negative, `0` for `on-time`. With no target both are absent. It carries no P50, P80 or schedule
  health, and it reads the same on any later day. Its `remainingPoints` and `unpointed` are read as of
  the ship: the CRs that were in the release at that instant, by the journal as the burndown reads it,
  alive and not merged by then. A CR planned into the release after it shipped changes neither.
- **Determinism for tests:** a seed parameter (test-only) so fixtures assert exact values.
- Never persisted.

## 8 Schedule health

A declared target is a calendar date, and finishing on that date meets it (amended 2026-12-22): the comparisons below are
between dates.

Against the **release's declared target** (CR-CRU-091): `P80 ≤ target` → `ahead`;
`P50 ≤ target < P80` → `at-risk`; `P50 > target` → `behind`. No declared target → the field is
**absent**, never defaulted. There is no per-wave target of any kind.

The target is the live proposal's, else the first record for the label that carries one (amended
2026-12-13): a duplicate record without a target does not hide it. The burndown's target line reads the
same target.

## 9 API surface (additive, 0.3.0)

| Endpoint | Returns |
|---|---|
| `GET /api/v2/projects/<key>/analytics/velocity[?release=<label>]` | `{week:{start, points, days:[{day, points}]}, lastWeek:{start, points, days:[…seven]}, weeks:[{start, points}], inProgress:{points, crs:[{cr, points?, cyclesDone, cyclesPlanned}]}, flow:{execMsPerCycle?, gateMsPerCycle?, sampleCycles}}`, and with a release also `{release, startTs?, pointsPerDay?, days:[{day, points}], sampleDays, stage, totalPoints, pointsLeft, target?, daysLeft?, paceNeeded?, deliveredAt?, outcome?, outcomeDays?}` (amended 2026-10-07; the flow is project-level). Amended 2026-12-22: `release` is optional on this read, and without it every release field is absent. `week` runs Monday to today and `lastWeek` Monday to Sunday, each `start` a Monday's local date; `weeks` holds the last six, oldest first, this one last. `stage` is `not-started`, `under-way` or `shipped`; `startTs` is absent until the release starts. `totalPoints` is the release's total, as on the burndown; `pointsLeft` its live, unmerged points, as of the ship once shipped. `target` is the declared target, epoch seconds. `daysLeft` and `paceNeeded` follow §5's rule. A shipped release carries `deliveredAt`, `outcome` and `outcomeDays` as the forecast does |
| `GET …/analytics/burndown?release=<label>` | `{release, committedPoints, totalPoints, target?, ideal?:[…], points:[{ts, remaining, event, cr, verb, delta}], unpointed:[cr]}` (`totalPoints` is the release's total: the points of the CRs merged while it held them, and of its live CRs not yet merged, voided and superseded excluded, as at its ship once shipped (rule 9); `committedPoints` stays the start total the ideal line starts from) |
| `GET …/analytics/forecast?release=<label>` | `{release, remainingPoints, pointsAhead?, releasesAhead?:[label], p50Ts?, p80Ts?, scheduleHealth?, sampleDays, status, unpointed?:[cr], deliveredAt?, outcome?, outcomeDays?}` (`remainingPoints` is the release's own; `pointsAhead` is the points left in the unshipped releases ahead, worked through first, and `releasesAhead` those with work left, in the roadmap's order, both absent when none is, and on a shipped release, §7; amended 2026-10-07; amended 2026-12-22: `sampleDays` counts the project's sampled days, §7; amended 2026-12-13: `status` is `ok`, `insufficient_history`, `unpointed` or `shipped`; a shipped answer carries `deliveredAt`, plus `outcome` and `outcomeDays` against a declared target, and no `p50Ts`, `p80Ts` or `scheduleHealth`) |

Plus: `points` on queue entries (set via `cr-plan --points`); the declaration journal. JSON only, like
every v2 GET (CR-CRU-132 retired TOON rendering). No new SSE event kinds — the UI recomputes on the
existing plan/queue ticks.

## 10 UI surfaces (F16 + F14¾, approved 2026-09-24)

- **Project band → Velocity card (amended 2026-12-22, F40 and F41):** `N pts this week`, with a **days | weeks** switch.
  - **Days** draws Monday to Sunday, with last week's days outlined behind.
  - **Weeks** draws the last six weeks, the open one outlined.
  - Beneath: the points in progress; then the focused release's pace beside the pace it needs, amber when the release is
    slower than it and green when it is not; then the *flow* line (project-level).
  - Every tab. With no release in focus, the week still shows and the release line says so.
- **Release band** in the **header of zone 3**, above the release-scoped table (testid
  `roadmap-progress`): a small burndown (§6's lines), `<release> · <remaining> of <total> pts left` (amended
  2026-10-08: `<total>` is the release's total, `totalPoints`, so until the ship a CR added, voided,
  superseded, moved out before its merge or re-pointed moves it; the chart's ideal line still starts from the start total,
  `committedPoints`), the release's pace beside the pace it needs (amended 2026-12-22), the P50/P80 chip,
  and the schedule-health chip when a target is declared, plus (amended 2026-10-07) a
  `verified · N runs ↗` chip (`roadmap-verified-chip`, singular `1 run`) when runs are filed under the
  focused release — it opens the Runs tab filtered to that release (`?release=`); none at 0. Tap
  anywhere else on the band → the analytics pane.
  - The pace and the pace needed are the velocity answer's `pointsPerDay` and `paceNeeded`, to one decimal
    (`4.0 pts / day · needs 8.7`). The pace needed is amber when the release is slower than it and green when it is
    not, and shows only when the answer carries it. A shipped release shows its pace alone.
  - A release not started reads `<release> · not started · <committed> pts planned`, with no pace.
- **Forecast's words:** the forecast card and the chart's caption say the forecast draws from the project's last N days
  (`sampleDays`). With work ahead, the card says the points left in the releases ahead and names them, then the release's
  own points left. A refusal for want of history says that no pointed CR of the project merged in them.
- **Analytics pane** (testid `analytics-pane`; F14¾): the Roadmap pane swaps to the release's SCRUM
  burndown (testid `burndown-chart`) and the forecast; `← roadmap`, Esc or back restores the roadmap with
  scroll intact (CR-016 one-rule pane state). Velocity is not duplicated into the pane.
- **Phone** (responsive DN, F43): the band is one tap target of at least 44px. Beside the small burndown, the release and
  its points left are one line, and the pace with the pace needed the line beneath; the chips wrap below them, and nothing
  scrolls sideways. Wide, the band reads as above. Velocity rides the Project band's foot
  strip; the verified-runs chip moves into the analytics pane's header (never both places); the pane
  fills the viewport and the chart scrolls inside its own box.
- **Charting library — picked at CR-022 gap analysis: uPlot 1.6.32** (MIT, ~48 KB single
  `iife.min.js`, zero-build, vendored beside VanJS). Stepped paths draw the actual line, high/low bands
  draw P50/P80, hooks draw event labels and the target line. It renders to canvas, so unit tests assert
  data and options while Playwright asserts pixels; colours are read from CSS variables at draw time so
  the theme holds. Chart.js (~254 KB) was the fallback and buys nothing here.

## 11 Vocabulary

| Term | Meaning |
|---|---|
| story point | the planning-game estimate on a CR; Fibonacci 1·2·3·5·8·13 |
| planning game | the orchestrator proposes points at gap analysis; the user confirms |
| velocity | the project's story points merged this week, Monday to today (amended 2026-12-22) |
| pace | a release's story points merged per local day, from its first activated cycle to its ship, or to today |
| pace needed | the points a release has left, per day left to its declared target |
| flow | the two clocks — exec and gate time per cycle; not velocity |
| committed points | the points of a release's live CRs at its first activated cycle |
| scope-change step | a journalled declaration that moved the release's remaining points |
| band | a P50/P80 range; the only legal estimate form |
| unpointed | a CR with no story points; never defaulted |

## 12 CR mapping & non-goals

- **CR-CRU-022** implements this DN end-to-end (0.3.0).
- Non-goals: cross-project analytics; person/agent productivity scoring; UI-side editing of points or
  targets; Gantt scheduling; persisting forecasts; pointing releases already shipped.

## 13 Open questions (tracked, non-blocking)

- Velocity window controls (last-N-weeks selector) — UI-only; not in 0.3.0.
- ~~Whether BDD-tier runs join `exec(c)`~~ — **resolved 2026-09-24: yes** (§3 amendment).
