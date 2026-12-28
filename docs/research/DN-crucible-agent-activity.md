# DN — agent activity: sessions, spend, interactions and the indices

**Status:** APPROVED 2026-12-19 (the user, in Lavish). Rulings 1–12 were made on 2026-12-19. Model B has
answered #1880 (as #1893), #1881 (as #1895) and #1882. The Sandesh contract is agreed (#1890).
**Origin:** Model B's feature requests #1876 and #1878, both agreed with Model B's user.
**Amends:**

- PRD §1: Crucible records agent sessions, spend and the workflow's decisions, not only tests;
- DN-crucible-analytics §2 principle 1: a dispatcher reports new facts for its agents.

**Storyboard:** `.lavish/crucible-v2-design.html` §telemetry, frames F27–F35.

## 1 Why

Model B now starts each role agent through a **dispatcher**, on the vendor's own program, with a model and effort
chosen per role. Its user chooses each role's model and subscription plan by what the work costs, and today nothing
shows that cost. He also sees an agent's work only when its final report arrives.

Model B asks Crucible for four things:

- spend against a budget;
- a live view of a running agent;
- a timeline of the actors and their interactions;
- four indices read at the SCRUM:
  - quantity: ACs delivered;
  - quality: first-pass yield and repair rate;
  - efficiency: spend per accepted AC, and rulings per CR;
  - value: the goal each CR serves.

## 2 Principles (binding)

1. **Crucible records, rolls up and shows. It never acts** (PRD §1). It stops no agent, enforces no budget and
   judges no model.
2. **The indices support a judgement. They are never a score.** They render as plain figures with their inputs,
   with no target, colour threshold or ranking. No decision is programmed from them.
3. **Each tool reports what it does itself** (the user, 2026-12-19, amending the earlier "one path" ruling at
   Model B's request #1884):
   - Model B's dispatcher reports agent sessions and the orchestrator's own events, through Crucible client verbs
     (dispatcher → Crucible client → backend).
   - Sandesh reports its own message events, directly to a small, stable, versioned REST endpoint.

   Crucible reads no other system: never Sandesh's store, never a vendor's logs.
4. **No fabrication.** A figure the board was not given reads *unknown*, never 0. An interactive vendor session
   reports its tokens only at its end, and some sessions report none at all.
5. **Records and telemetry are kept apart** (ruling 3; CR-CRU-129). A session, an interaction and an orchestrator
   event are records: retention never evicts them, and they are the source of every roll-up. State changes and
   spend ticks are telemetry: they feed the live view, and retention may evict them.
6. **Model B owns its workflow's vocabulary of decisions** (ruling 8). Rulings, overrides and routing changes are
   events whose type the reporting orchestrator names. Crucible stores and counts them, and attaches no meaning of
   its own.

## 3 Concepts

- **Actor:** anything that holds a lane: a role agent (RED, GREEN, VERIFY, FIX, …) or an orchestrator (Mainline,
  Track N).
- **Session:** one run of one actor, from start to end. Its fields:
  - role; harness, provider, model and effort;
  - attribution;
  - started and ended;
  - end state: done, abandoned or unknown;
  - verdict;
  - for VERIFY, the ACs met;
  - spend.

  A session never reported as ended becomes **abandoned** once the agent's liveness decays (F9), and it keeps the
  spend last reported.
- **Attribution:** the most specific of a cycle, a CR or the project.
  - A session bound to a cycle belongs to that cycle and its CR.
  - A session bound to a chore's task belongs to that task and its chore (DN-crucible-chores ruling 15; a task is a
    cycle of kind `task`).
  - Work before a plan exists, such as a gap analysis, belongs to the CR.
  - An orchestrator's own work belongs to the project unless it names a CR.
- **Spend:** tokens (the recorded fact), **cost** and **quota share** (ruling 4). Any of them may be unknown.
  - **Tokens** are reported by category as the harness gives them: input, output, cache read, cache creation, and
    thinking or reasoning. They are split, where the harness reports them apart, into **context loaded at the
    session's start** and **the work's own tokens** (Model B #1893: the same one-word reply cost 193,485 tokens with
    the user's settings and MCP servers loaded, against 3,144 without).
  - **Cost** is derived by Crucible from tokens through a **price table per provider and model**. Each use is
    marked plan or pay-per-token by the dispatcher. On a plan, the cost is **notional**, at list price, and is
    marked as such so providers compare on one scale. A cost the harness reports itself is kept beside the derived
    one. The currency is **US dollars**, one per install.
  - **Quota share** is the real measure for a plan. It is read per provider, by a strategy Model B configures per
    provider, and can be read during a session. Of the programs measured, Claude Code and Codex give quota only on an
    interactive screen; Antigravity documents `agy usage`.
- **Budget** (Model B #1893). Crucible shows budgets and never enforces them; Model B's dispatcher enforces the
  per-role cap.
  - **Per role:** the cap for one agent's run, held in Model B's project configuration beside the role's model and
    effort. The dispatcher reports it with each session.
  - **Per wave:** set by the user at the SCRUM that opens the wave, and declared on the board, in dollars (the user,
    2026-12-23: a plan's window resets while a wave runs, so its share measures no wave).
  - **A CR has no budget of its own:** its spend is shown against the sum of its sessions' role caps.
  - **A budget does not follow the model:** a cost budget stays the same when a role's model changes.
- **Interaction:** an edge from one actor to another:
  - **dispatch:** the orchestrator starts an agent. It is the session's start, from the actor its start names;
  - **report:** the agent reports back. It is the session's end as done, to that actor;
  - **message:** one orchestrator writes to another. This is ruling 7b, a special case of agent-to-agent. It is
    reported mechanically by Sandesh itself, never by an agent (Model B #1884). A send never waits on Crucible and
    never fails because of it: the report is best effort. Until Sandesh reports, no messages appear.
  - **The lane a message belongs to:** Sandesh knows addresses (`Mainline - ModelB`), and Crucible's lanes are agent
    ids (`vidushi-mdb`). The board maps one to the other through the project metadata a project records:
    `SANDESH_PROJECT`, `SANDESH_ADDRESS` and `WORKFLOW_ORCHESTRATOR`. An address no project maps is drawn as an
    external lane under its own name. Track addresses need a mapping too, to be settled with Sandesh.
- **Orchestrator event:** a ruling asked, an override consented, a routing change, a gap analysis started or
  finished, and any other type Model B names. Each carries its type, attribution and a short text.
- **Quota:** a provider plan's remaining allowance in each of its windows, as a dispatcher last reported it. It is
  board-wide, not per project, because every project shares the same logins and providers (ruling 9).

## 4 What the board records

| Record | Kind | Holds |
| --- | --- | --- |
| Session | record | the fields in §3, the reporter (the dispatcher), the last spend reported and when |
| Session state / spend tick | telemetry | working, blocked or done; spend so far. Feeds the live view, evictable |
| Interaction | record | A dispatch and a report are read from the session, which names who dispatched it, and are not reported a second time (the user, 2026-12-23). For a message (Model B #1883): the sender; each recipient, marked To or Cc; kind (request, directive, fyi); subject; the Sandesh message id and the id it replies to; the time sent; each party's Sandesh project. **No body or summary, ever:** the message stays in Sandesh, which is DRY |
| Orchestrator event | record | the reporter-named type, attribution, at, a short text |
| Quota report | record, board-wide | provider, plan, window, share used, reset time, reported at, reporting project |
| CR declarations | journalled, like points | the goal it serves (the project's own goal ids, opaque to Crucible) and the CRs it corrects or overrides, at filing. **The AC count when the user approves the spec** at gap analysis (#1895): a seed has none until then, and a later change is journalled like a re-point and should be rare |
| CR close-out facts | on the plan | ACs met (from its VERIFY session), late spec edits (a git count `cr-close` reports) |

- Today's `agents` row stays the live cursor for the rail, and a session start upserts it. The session is the record
  that remains after the row is pruned (ruling 12): it is kept in the board's store for history and aggregation.
- **Roll-ups** are derived from the records: per cycle, CR, wave and release, and per role, harness, provider and
  model. They are always rebuilt from records, never from telemetry, so retention cannot shrink them.

## 5 The client verbs

A new shared client module carries the verbs on every stack client. `_crucible_axi.py` stands at 8,676 lines against
a ceiling of 9,120. A versioned report schema, like the declaration schema, describes each report.

- **`session-start`, `session-state`, `session-spend`, `session-end`:** the dispatcher reports for an agent. Any
  report also counts as the agent's heartbeat. The start names who dispatched it (`--dispatched-by`).
- **`orchestrator-event`:** a reporter-named type.
- **`quota`:** a plan's windows, as the dispatcher reads them.
- **Sandesh's REST endpoint** (not a client verb). **Agreed with Sandesh 2026-12-19 (#1890), approved by the user;**
  Sandesh ships its side in 0.5.0 (CR-SAN-057).
  - `POST /api/v2/messages`, board-level. The record:

    ```json
    {"version": 1, "store": "<uuid, one per Sandesh store>", "id": 1890, "inReplyTo": 1888,
     "sentAt": "2026-12-19T03:22:56Z", "kind": "request|directive|fyi|reply", "subject": "…",
     "from": {"address": "Mainline - Sandesh", "project": "Sandesh"},
     "recipients": [{"address": "Mainline - Crucible", "project": "Crucible", "role": "to|cc"}]}
    ```

    `inReplyTo` and `kind` are absent when Sandesh has none. There is no body or summary, ever.
  - It is idempotent on `(store, id)`. A new record answers 201, a repeat answers 200 with `changed: false`, and a
    malformed record answers 400 with the reason.
  - The board files, then answers, well within Sandesh's timeout of 1 s, which has no retry. No token: the board has no auth.
  - The board keeps each record once, as sent, and maps its addresses through project metadata when it is read. It draws
    the addresses of projects it doesn't map as external lanes.
  - A 1.0.x board answers 404, which Sandesh ignores.
- **`activity`:** the roll-up, read by the orchestrator at the SCRUM. It is scoped to a cycle, CR, wave or release,
  and grouped by role, harness, provider or model.
- **CR declarations:** `cr-plan` takes the goal and `--corrects` at filing, and the AC count at spec approval (all journalled). `cr-close` takes the
  late spec edits.

## 6 The indices (Model B #1878)

| Index | Derived from |
| --- | --- |
| ACs delivered | the AC counts of merged CRs, and the ACs met from their VERIFY sessions |
| First-pass yield | merged CRs with no fix cycle and no late spec edit |
| Repair rate | CRs that a later CR declares it corrects |
| Spend per accepted AC: build, check, rework | session spend by cycle kind: red-green is build; verify and gates are check; fix is rework. Pre-plan work belongs to its CR. **Cost per accepted AC, read beside first-pass yield, is the lead figure for choosing a role's model** (#1895): a cheap model whose work needs FIX cycles is not cheap. Cost per point sits beside it |
| Points against ACs (sizing drift or spec creep) | each CR's points against its approved AC count (#1895). A 2-point CR carrying 9 ACs means the size was wrong or the spec grew. It is read at the SCRUM, and never blocks a CR |
| Rulings per CR | orchestrator events of a ruling type, attributed to the CR |
| Work by goal | each CR's declared goal; CRs without one are counted as such |

**Story points stay as they are** (ruling 5): velocity, burndown and forecast are unchanged. ACs delivered is a
separate measure (#1895). The forecast stays on points: ACs exist only once a spec is written, and most of a
forecast's work is seeds that have none yet. Model B suggests a backtest of points, ACs and a plain count of CRs
finished per period against past releases, before anything changes (§8).

## 7 The views

| Frame | View |
| --- | --- |
| F27 | The agent card, live, in the Project pane (~300 px): **compact by default**, three short lines (who; state, role, cycle, model, time; spend against budget), and **expands in place** to the full session: harness, provider, model, effort, recent actions (the reported events only, ruling 6), spend with start-of-session context apart. Reviewed 2026-12-19 |
| F28 | Who starts whom: the orchestrator, the dispatcher and the sessions, with each tool reporting its own: the dispatcher for sessions and orchestrator events, Sandesh for messages |
| F29 | A crashed agent leaves an abandoned session |
| F30 | A cycle in Workflow lists its sessions, with build, check or rework spend. A CR shows its pre-plan work |
| F31 | A CR's row carries ACs met, goal and repairs in Workflow. **The Roadmap's CR table gains three columns:** ACs (met of approved; — until the spec is approved), goal, and repairs both ways |
| F32 | **The timeline is its own workspace tab, Timeline**, at the level of Workflow, Runs and Roadmap (the user's review, 2026-12-19, revising ruling 7a). It is scoped to a CR, a wave or a release, and **modelled on neural-swarms**: a lane per actor with its spend against budget, as a label and as a rising area (red over the cap, never stopped); idle spells as boxes; reported runs and state changes as ticks; curved edges for dispatch (solid), report (dashed) and message (dotted), coloured by the sender; cycle boundaries; hover to scrub, click to open the moment, replay at 1×, 4× or 16×. Records replay in full; deleted ticks are drawn as one straight rise. A wave or release scope groups lanes by role. **The time axis scales to the scope** (minutes for a CR, hours for a wave, days for a release), and the view **scrolls horizontally**, with lane labels pinned, zoom, and fit-to-scope (the user's review) |
| F32 | **A message that crosses projects** (the user, 2026-12-19): each project's timeline draws its own orchestrator's lane, with the other project's orchestrator as a thin *external* lane named by its address and project. The edge carries the message id. When both projects are on the same board, clicking the edge opens the other project's view at that message. Nothing is copied between projects; each project's own report records its own end |
| F33 | An Indices tab beside Velocity and Burndown, with **scope chips for a CR, a wave or a release**, opening on the release in focus. Cost per accepted AC beside first-pass yield, points against ACs, and the roll-up by role and model |
| F34 | A thin **Plans strip under the title bar**, above the projects row, on every page: one chip per provider plan with its windows and the time last reported. A click opens its shares by project, plus *outside tracked projects*. On the phone it folds into one chip |
| F35 | Every new surface in the phone and tablet bands. **Deferred to the release after 1.1.0** (the user's review, 2026-12-19) |

**Live updates** come through the existing SSE change feed, as a new change kind.

**Rulings of 2026-12-28** (the user), which revise F32:

- **The timeline has no end.** It scrolls past any CR's, wave's or release's edges; the scope chips are shortcuts that fit the view to one. Its zoom
  is bounded, at about a release's length.
- **A lane per role** at every scope, and one per orchestrator, since an agent's id is new in each cycle.
- **It draws every event of an agent's work that the board holds,** not only test runs: sessions, state changes, every kind of run, cycles, merges,
  orchestrator events and messages. A message names no CR, so those of the stretch on show are drawn.
- **Replay** is a CR of its own, after 1.1.0.
- **The store stays SQLite for now, and may move.** A board of many projects and agent swarms may need another database. New reads go through a small
  data layer, awaited and in standard SQL, from CR-CRU-329 on; the storage written before it moves behind the layer in a CR of its own.

## 8 Open with Model B

- **#1880 → #1893 (answered):** pricing, plan cost, currency, quota and budgets, as §3 describes. Crucible's side,
  ruled by the user 2026-12-19:
  - **The price table is configuration,** like the limits: a shipped default in Crucible's `crucible.toml`, which an
    install can override. A release refreshes the default.
  - **The dispatcher converts** any other currency to dollars before reporting, so the board holds no exchange rate.
  - **The quota view adds up to the vendor's figure:** each tracked project's share, plus the remainder shown as
    *outside tracked projects*. The vendor gives one figure for the login, so a share is an estimate, by what each project
    spent while the figure grew, and is marked as one (the user, 2026-12-23).
- **#1881 → #1895 (answered):** points stay for sizing and the forecast; ACs sit beside them; the points-against-ACs index; the AC count at spec approval; cost per accepted AC beside first-pass yield. **The forecast backtest** (the user, 2026-12-19): Model B runs it on its own board, which holds its history, and reports the result. Crucible never touches the production board.
- **#1882 → #1883 → #1884 (answered):** the message fields, and no body. Sandesh reports messages itself (the user,
  2026-12-19).
- **With Sandesh (`Mainline - Sandesh`, #1888 → #1889 → #1890, AGREED):** Sandesh's design note is
  `DN-crucible-reporting.md` (Sandesh develop @ edf427d), and Sandesh 0.5.0 targets 2026-12-26.
  - **Who calls:** Sandesh's core send path calls the endpoint directly, so its CLI, MCP and Pi surfaces all report.
  - **Best effort:** one POST after the message is committed, with a short timeout and no retry. A report is lost
    if the board is down at that moment; there is no spool.
  - **The board's URL:** a per-project setting in Sandesh's project tracker, set by the project's Mainline, and off
    by default.
  - **Across projects:** each distinct board configured among the sender's and recipients' projects gets one report.
  - **Addresses:** Sandesh sends raw addresses and their Sandesh projects only. **Mapping a Track address to an
    orchestrator id is the board's job**, still open here: a project-declared map, or a rule from its metadata.
  - **Identity:** message ids are unique within one machine's Sandesh store, not across machines. A board that hears
    from more than one machine needs a store identifier in the record's key.
  - **Consequence of no retry:** the timeline may miss a message. The view must not claim it shows every message.
- **The goal list:** a project's architecture document defines its goals. A migrating project without one, or without goals in it, has its orchestrator define them in retrospect and declare them on its CRs (the user's review, 2026-12-19). Until then a CR reads *no goal declared*.

## 9 Release and CRs

All of this goes into **1.1.0** (ruling 10). The CRs follow this DN, once the user approves it and Model B has
answered §8. The split, in order:

1. **Activity records and verbs:**
   - sessions, interactions and orchestrator events, with attribution and the record/telemetry split;
   - the report schema and the new client module;
   - `session-*`, `orchestrator-event`.
2. **CR declarations and close-out facts:** goal and corrects links at filing; the AC count at spec approval; ACs met; late spec edits.
3. **The live agent card and the session history:** F27, F29, F30.
4. **Spend, budgets and quota:** the price table and cost, quota share, role caps and wave budgets, and the
   board-wide quota view (F34).
5. **The roll-up and the indices:** the `activity` verb, the Indices tab and the CR facts (F31, F33).
6. **The Timeline tab** (F32), with its density playbook.
7. ~~The bands (F35)~~: **deferred to the release after 1.1.0** (the user's review).

**Filed 2026-12-19** into 1.1.0 (target 2027-01-02) as **one wave, 13**, in dependency order. Three waves were not
needed (the user).

1. CR-CRU-323, sessions (8 points);
2. CR-CRU-325, CR declarations (5);
3. CR-CRU-324, interactions, orchestrator events and Sandesh's messages (5);
4. CR-CRU-327, spend, budgets and quota (8);
5. CR-CRU-326, the live card and session history (5);
6. CR-CRU-328, the indices (8);
7. CR-CRU-329, the Timeline tab (8);
8. CR-CRU-338, the curves between its lanes and each moment's detail (5).

The user split CR-CRU-329 on 2026-12-28. Its replay is CR-CRU-339 (3), in 1.2.0. CR-CRU-338, the wave's last CR, gates in full. The DN's first CR is split in two, so the Sandesh endpoint lands
early.

## 10 Not in scope

- Stopping an agent, or enforcing a budget.
- Vendor tool calls (ruling 6).
- Reading Sandesh, or any vendor's logs.
- Judging or recommending a model.
- Defining Model B's decision types (ruling 8).
