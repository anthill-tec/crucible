# CR-CRU-085 — multi-track swimlanes inside a wave

- **Type**: feature
- **Wave**: 5 (0.2.0)
- **Depends on**: 078
- **Status**: COMPLETED (0.2.0) — shipped 2026-09-06 — moved into 0.2.0 by user direction 2026-08-28 — re-scoped 2026-08-28: the wave container ships in CR-078; this CR owns lanes only — gap-analysed 2026-09-05 (§S1 collapsed, §S2 names the track source, AC5/AC7 simplified, row-cap ruled by the user, Risk corrected) — amended 2026-09-06 at branch cut by user ruling: design §4's laned header segment is in scope (new AC8, AC4 narrowed to the container's drawing rules) — amended 2026-09-06 mid-cycle by user ruling: a mixed-membership wave draws every node, the untracked members as the ontology's implicit solo lane with NO chrome (new AC9, §S3, AC5 narrowed to declared-track nodes)
- **Design document — READ IT FIRST**: `/home/antonyj/Documents/data_projects/crucible/.lavish/crucible-workflow-flowchart.html` §4, §5, §7 (approved 2026-08-28). Absolute path so it resolves from a worktree; it carries the lane grammar, the shape/colour vocabulary it must reuse, and the conditional-chrome rule.

> The design document is the contract for this CR. Implement what it specifies — do not
> re-derive the model, the vocabulary or the look from scratch.

## Problem

Split out of CR-CRU-077 with approval, so that CR's scope is honest.

The roadmap design carries two pieces of wave/track chrome (roadmap-view DN, decisions 2 and 4):

- a **wave container** drawn around the CRs it holds, and
- **track swimlanes** inside it — horizontal lane boxes, one per track, with the lane count
  **data-driven** (N tracks → N lanes; one track → no lane chrome; no track data → no lanes, and
  that is not an error).

Both are approved design. Neither delivers anything to **this** project, and together they are the
riskiest part of the graph to build:

- Per `DN-crucible-wave-track-release.md`, a wave is an abstract temporal container of one or more
  parallel tracks and is **largely a synchronization indicator for orchestrators**. In a
  **single-track (trackless)** project it carries almost no information — and **Crucible is
  single-track**.
- Because lanes are data-driven, on Crucible's own board this machinery correctly renders
  **nothing at all**. The work would be unobservable in the only project consuming it today.
- It is also the layout-fragile part: lanes are **nested** subgraphs inside a wave container, which
  is where a dagre-style layered layout is most likely to fight back. Carrying that risk inside
  CR-077 would put the release's headline feature behind its least valuable third.

So this is deferred rather than dropped: the design stands, and it is built when a genuinely
**multi-track** project needs to read its own board.

## Scope

### §S1 Wave container — its drawing rules are shipped, not this CR's

The container is CR-CRU-078's (`RoadmapFlowWave`) and CR-CRU-096's; its DRAWING RULES live there —
when the box appears, the membership count its header states, its merged roll-up, its row cap and
its one `+N more`. This CR adds lanes INSIDE it and changes none of those (AC4).

It does add ONE segment to the header, because the approved design's multi-track wave states three
facts, not two — `<h4><span>Wave 5 · active · 2 tracks</span><span>20</span></h4>` (design §4). The
lane count is a fact about the wave, so the wave says it in words (§S8's greyscale invariant: never
a colour or a shape alone), and it appears under exactly the lanes' own condition (AC8). *User
ruling 2026-09-06: the design artifact is the authority; AC4's "unchanged" governs the drawing
rules, not this segment.*

### §S2 Track swimlanes

Within a wave container, each track renders as its own lane, in the design's §4 grammar: a grid
of `label cell · row`, one pair per track, the label being the declared track id.

**The track source is the queue row's declared `track`** (`entry.track`, CR-CRU-091 §S2's wire
field, the metadata that rode in with `wave-sequence` — design §10 step 3), read through the SAME
derivation the table's `track` column already uses (`roadmapTableColumns`' distinct-labels rule,
CR-CRU-078 AC12), so lanes and column cannot disagree. It is NOT the plan's `track`: CR-CRU-078's
`roadmap-lane-badge` reads `plan.track` for an ACTIVE row and stays as it is. The project's mainline
orchestrator decides how many tracks exist; Crucible neither sets nor caps that number.

**The wave's row cap is unchanged — user ruling 2026-09-05.** The box still shows CR-CRU-096
§S5.2's rows (the top of the scheduled queue union every running member) and one wave-level
`+N more`; lanes PARTITION those shown rows. The lane count comes from the wave's WHOLE membership,
so a track whose members are all beyond the cap still draws its lane, with its label and no rows.

*Revised by CR-CRU-284:* the box draws the rows its measured room holds, every track's head of queue first and then dealt evenly across the lanes, so the lanes no longer partition a fixed cap.

### §S3 Degenerate cases render nothing, not an error

One track → no lane chrome. No track data → no lanes. A single wave in a single release → no wave
container. None of these are error states, and none produce a warning or an empty-state message.

**A laned wave whose membership is MIXED keeps every node — user ruling 2026-09-06, corrected the
same day against the locked ontology.** Some members declaring a track while others declare none is
reachable data (a two-track project with unassigned CRs), and laning must not answer it by drawing
a node nowhere: the box's count, its `+N more` and its visible nodes would then disagree, and a
`nextCr` naming an untracked member would mark nothing.

Such a member is not homeless — it is the **implicit solo lane**: `docs/research/DN-model-b-language.md`
(LOCKED) reads "`track` absent = implicit solo lane (**no UI noise, byte-identical lens output**)".
So it has a home in the model AND that home draws no chrome: its node renders in the wave body
outside the lane grid, with no lane, no label and no divider, byte-identical to the arrangement
CR-078 gives it today. A labelled residual lane — an earlier reading of this same case — is exactly
the UI noise that sentence forbids, and it would also mint lane vocabulary design §4 does not carry.

Nothing new is DECLARED for any of this. Design §11 settles that too: the distinction "becomes
required the moment more than one track is reported … so nothing new has to be declared", the same
conditional-chrome rule §7 gives the lanes. The renderer reads the tracks the queue rows already
report, through the one derivation AC7 names.

## Acceptance criteria

- **AC1** — with **N** distinct tracks reported in a wave, the graph renders **N** lanes, and each
  CR sits in the lane of its reported track.
- **AC2** — with exactly **one** track, **no** lane chrome renders; with **no** track data, no
  lanes render and **no error or warning** is produced.
- **AC3** — no test asserts a hard-coded track count; lane count is always derived from fixture
  data, so the "Crucible is single-track" case and a multi-track case are both expressible.
- **AC4** — lanes render **only** when more than one track is reported; the wave container's
  DRAWING RULES are CR-078's and CR-096's and must be unchanged by this CR: when the box is drawn,
  the whole-membership count in its header, its merged roll-up, its row cap and its single
  `+N more` all render exactly as they do today. *Amended 2026-09-06 (user ruling)* — the header's
  new track-count segment (AC8) is this CR's, and is the only header change it may make.
  *Revised by CR-CRU-284:* the row cap is the box's measured room, dealt evenly across the lanes; no `+N more` inside a lane still stands.
- **AC5** — laning is a partition over the members that DECLARE a track, asserted on the rendered
  DOM: every `roadmap-node` of a declared-track member in a laned wave is a descendant of exactly
  ONE lane, lanes are siblings in the design's grid form (label cell then row), and the wave's node
  count and `+N more` are identical with and without lanes.
  *Simplified 2026-09-05:* the earlier "no overlap or clipping on rendered output" defended
  against a layered graph layout CR-CRU-078 deleted; zone 2 is plain DOM and the lanes are a CSS
  grid, which cannot overlap by construction.
  *Narrowed 2026-09-06 (user ruling):* the partition is over declared-track nodes because an
  untracked member belongs to the implicit solo lane, which draws no lane at all (AC9).
  *Revised by CR-CRU-284:* the node count and `+N more` are each render's own deal in the same room; laning changes both, through the even deal and the lane chrome.
- **AC6** — CR-078's behaviour is unchanged when this chrome is absent: removing track data from
  the fixture reproduces exactly the CR-078 render.
- **AC7** — the table's `track` column is UNCHANGED: it already appears under exactly the lanes'
  condition (CR-CRU-078 AC12, `roadmapTableColumns`), and the lanes read that same derivation
  rather than adding a second rule. A test asserts lanes and column appear and disappear together.
- **AC8** — a laned wave's header states its track count in WORDS, as the design's third segment
  (`Wave 5 · active · 2 tracks`), and states it under exactly the lanes' own condition: a wave that
  draws no lanes carries no such segment, and the count it states is the same one the lanes are
  derived from, never a second derivation. The header's other facts (identity, active marker,
  whole-membership count) are untouched — AC4. *Added 2026-09-06 (user ruling)*, from design §4;
  the AC list carried the lanes but not the header segment the same case draws.
- **AC9** — in a laned wave, a member declaring NO track is the **implicit solo lane**
  (`DN-model-b-language.md`, LOCKED: "`track` absent = implicit solo lane (no UI noise,
  byte-identical lens output)"): its `roadmap-node` is drawn in the wave body OUTSIDE the lane grid,
  with no lane, no label and no divider — byte-identical to the arrangement CR-078 gives it. So the
  box draws every node it counts: no member is drawn nowhere, the node total and `+N more` are the
  un-laned render's, and a `nextCr` naming an untracked member still marks it. The implicit lane is
  NOT a track: AC8's header count and the table's `track` column both stay the count of DECLARED
  tracks, so a mixed wave states the same number of tracks it would state with the untracked members
  removed. *Added 2026-09-06 (user ruling), rewritten the same day against the locked ontology* —
  GREEN surfaced that the first implementation drew such a member nowhere; the first remedy drew it
  in a labelled residual lane, which is the UI noise the ontology forbids.
  *Revised by CR-CRU-284:* the node total and `+N more` are the laned render's own deal, not the un-laned render's; the untracked members are one bucket of that deal, last.

## Estimated size

M — nested containers plus lane assignment, and the layout verification that goes with them.

## Risk

*Corrected 2026-09-05:* the layered-layout risk this section carried is gone — CR-CRU-078 replaced
the cytoscape graph with plain DOM, and the lanes are the design's CSS grid. The remaining risk is
the row cap: a lane must partition the rows the wave already shows, never widen or re-derive them
(§S2's ruling), or the box's count, `+N more` and AC6's identical-render guarantee all break.
*Revised by CR-CRU-284:* the lanes now deal the box's measured room evenly, re-deriving its rows from the room; the deal is a pure function of the measured inputs. The measured box can leave up to one lane gap, one divider and one row gap per lane unused (22px at four lanes).

Second risk: this CR is unobservable on Crucible's own board (single-track), so it must be proven
against multi-track fixtures rather than by looking at the live dog-food instance.

## Non-goals

- The graph itself — CR-077.
- The table, its grouping, or the graph/table relationship — CR-078.
- Deciding how many tracks a project runs — that is the project's mainline orchestrator's call,
  never Crucible's.
