# Crucible architecture

## Goals

**The primary goal:** one board where the user sees what every agent did, is doing and will do next, and can trust it.

| Id | Goal | How we know |
|---|---|---|
| `truth` | **What the board says is true.** Every figure comes from a report, agrees wherever it is shown, and reads unknown when nobody reported it. | CRs that correct a wrong or disagreeing figure. |
| `whole-story` | **The workflow's whole story is on record.** Plans, runs, gates, agents' sessions, decisions and messages are kept, and outlive the agent that made them. | Kinds of workflow event Model B names that the board can't record. |
| `at-a-glance` | **The user can see where things stand without asking an agent.** What is running, what waits on them, and when a release will land, on a desktop or a phone. | Questions the user has to ask that the board should have answered. |
| `every-stack` | **Any project can report.** Each stack and harness reports the same way, through one client with one set of rules. | Stacks served, and verbs that behave differently between clients. |
| `safe-release` | **A release ships only after the checks and the user agree.** No finding is passed over, and none is answered for the user. | Releases that needed a patch for something a gate should have caught. |
| `light` | **Crucible stays out of the way.** It installs in one step, never loses data in an upgrade, and costs the workflow little time. | Gate minutes per CR, and upgrades that needed repair by hand. |

Crucible records and shows. It never acts, and judges no agent or model. That is a principle that bounds every goal, not a goal.

The user approved these goals on 2026-12-23. A CR declares the goal it serves by its id: `cr-plan --cr <cr> --goal <id>`.

## Reporting and telemetry: what is told, by whom, and what is read back

What this part covers: how an agent's work, its cost and an orchestrator's decisions reach the board, and what the board makes of them. Definitions stand in one place only, and are linked here.

**How to read the marks:** *shipped* is in 1.0.1, the published release. *1.1.0* is built on `develop` and not released. *proposed* is not built, and not approved as a whole. *Planned* is another project's own plan.

```mermaid
flowchart LR
  subgraph MB["Model B owns"]
    D["dispatcher: a command,<br/>one process per agent<br/><i>planned, not built</i>"]
    A["agents and orchestrators"]
  end
  subgraph SA["Sandesh owns"]
    SR["its relay reports<br/>its own messages"]
  end
  subgraph CC["Crucible: the clients, seven stacks, one core"]
    RUN["_crucible_run<br/>runs and their reports<br/><i>shipped</i>"]
    SES["_crucible_session<br/>sessions, events, quota<br/><i>1.1.0</i>"]
    NXT["_crucible_next<br/>what each answer names next<br/><i>1.1.0</i>"]
    CAL["_crucible_caller<br/>the caller's session, read<br/><i>1.1.0</i>"]
    PRJ["_crucible_project<br/>a CR's facts, activity<br/><i>1.1.0</i>"]
    LIS["reader of a session's usage<br/><i>proposed</i>"]
  end
  subgraph CS["Crucible: the server"]
    V2["v2: the routes"]
    ST[("store<br/>SQLite")]
    ACT["activity: the indices<br/><i>1.1.0</i>"]
    TL["timeline<br/><i>1.1.0</i>"]
    AN["analytics: velocity,<br/>burndown, forecast<br/><i>shipped</i>"]
  end
  UI["the board's pages"]
  D -- "starts, limits" --> A
  D -- "its agents' sessions" --> SES
  A -- "test runs" --> RUN
  A -- "today: their own sessions" --> SES
  A -- "plans, a CR's facts" --> PRJ
  LIS -. "what no dispatcher starts" .-> SES
  NXT -. "help[]: the next command" .-> A
  CAL -- "GET its newest session" --> V2
  CAL -. "the report due, silence" .-> NXT
  RUN --> V2
  SES --> V2
  PRJ --> V2
  SR -- "POST /api/v2/messages" --> V2
  V2 --> ST
  ST --> ACT
  ST --> TL
  ST --> AN
  ACT --> UI
  TL --> UI
  AN --> UI
  ACT -- "activity" --> PRJ
```

### The modules, and what each owns

| Module | Owns | Rests on | Release | Decided in |
|---|---|---|---|---|
| `clients/_crucible_axi.py` | the envelope every command answers with, the one request function, each verb's own next steps; from 1.1.0, what that function saw of each request and the one rule for a refused answer's `resend` (`resend_word`) | `_crucible_board.py`, `toon.py` | shipped; `resend` 1.1.0 | [the clients' contract](../clients/STATUS-CONTRACT.md); `resend`: [the dispatcher's contract](CONTRACT-dispatcher-and-crucible.md) §6, CR-CRU-343 |
| `clients/_crucible_next.py` | what every answer names next: the chain from the home view to every command, filled from what the answer holds; no server address in a `help[]` or an `error` | the core, each client's verb list | 1.1.0 | the clients' contract, "What every answer names next"; CR-CRU-343 |
| `clients/_crucible_caller.py` | who the caller is: the newest session of the agent a call names, read before the verb's first request; the report that is due, the warning of silence, the home view's `caller`; nothing of it when `CRUCIBLE_SESSION_WRITER=dispatcher` | the core, `_crucible_next.py` | 1.1.0 | the clients' contract, "The caller's session"; CR-CRU-343 |
| `clients/_crucible_run.py` | running the tests and filing them: one writer for each run | the core | shipped | [RUNBOOK](RUNBOOK.md) |
| `clients/_crucible_session.py` | the session commands, `orchestrator-event`, `quota` | the core, the report's schema | 1.1.0 | [the dispatcher's contract](CONTRACT-dispatcher-and-crucible.md) §5 |
| `clients/crucible-session-report.schema.json` | the form of a report, versioned | | 1.1.0 | the same |
| `clients/_crucible_goal.py` | `goal`: a project's goals listed, one read with its journal, registered, changed and withdrawn; what the client refuses before sending. Which answers lead to it stands in `_crucible_next.py` | the core, `src/goals.ts`'s routes | 1.1.0 | the clients' contract, "The goal envelope"; CR-CRU-344 |
| `clients/_crucible_project.py` | what a CR declares, project metadata, `activity` | the core | 1.1.0 (metadata shipped) | [agent activity](research/DN-crucible-agent-activity.md) |
| `src/agent-sessions.ts` | sessions and their telemetry, when a silent one reads abandoned | `prices`, `session-cost` | 1.1.0 | agent activity §3, §4 |
| `src/interactions.ts` | orchestrators' events, Sandesh's messages (never their text) | `report-fields` | 1.1.0 | agent activity §3 |
| `src/plan-quota.ts` | what is left of a provider's plan, shared out by project | `agent-sessions`, `prices` | 1.1.0 | agent activity |
| `src/prices.ts`, `src/session-cost.ts` | the price table, and the one rule for what a cost is | the board's `crucible.toml` | 1.1.0 | [RUNBOOK: what work costs](RUNBOOK.md#what-work-costs-prices-budgets-and-plan-quota) |
| `src/wave-budgets.ts` | a wave's budget and the spend against it | `session-cost` | 1.1.0 | agent activity |
| `src/goals.ts` | a project's goals: the rules of their texts and of a write, the goals as they stand (`project_goals`) and every change to them (`project_goal_journal`) | the queue, for the goals CRs name | 1.1.0 | CR-CRU-344 |
| `src/activity.ts` | the indices of a CR, a wave or a release, and spend by role, harness, provider or model | `session-cost` | 1.1.0 | agent activity §6; [RUNBOOK: reading the indices](RUNBOOK.md#reading-the-indices) |
| `src/timeline.ts`, `src/timeline-sqlite.ts` | one read of a stretch of time, behind a data layer that no SQL crosses; each message carries what it answers (`inReplyTo`) and when it was first answered (`answeredAt`), from which the page draws who handed work to whom. The page keeps what is on show in its own address (`?cr=`, `?release=&wave=`, `?release=`, `?since=&until=`), so a view can be kept and sent | `agent-sessions`, `interactions`, `session-cost`, `wave-budgets` | 1.1.0 | [the Timeline](research/DN-crucible-timeline.md) |
| `src/analytics.ts` | velocity, burndown, forecast | the queue and the plans | shipped, corrected in 1.1.0 | [analytics](research/DN-crucible-analytics.md) |
| the usage reader | the sessions no dispatcher starts, an orchestrator's above all; bound to one session's id | the session commands, a harness's own usage | **proposed** | the dispatcher's contract §2 |
| the event record | one entry and one record behind every view | | planned, 1.2.0: CR-CRU-351 to 356 | [the event layer](research/DN-crucible-event-layer.md) |

`src/store.ts` holds the connection, every transaction and the schema's steps. The modules above hold their own tables, shapes and SQL, and are called by it. Step 37 adds only an index, by which the timeline finds the answers to a message. Step 38 adds a project's goals and their journal, two tables, empty in an older store.

### The rules that hold them together

- **One writer.** A session is reported by whoever started it. A test run is filed by the agent's client, or handed on by a dispatcher, as the project has set it, never both.
- **Records are kept, telemetry is not.** Sessions, events, messages, quota reports, plans, gates and milestones are records. Runs and a session's single reports are telemetry, and the oldest go past the project's limits.
- **Unknown is an answer.** What nobody reported is absent, never 0. Costs of different kinds (billed, notional, unsaid, the harness's own) are never added.
- **A figure is worked out when it is read,** and says what it rests on. No index, sum or forecast is stored.
- **Meaning stays with its owner.** Event types, goals and a report's words are the reporter's; Crucible counts them. What the indices are used for, their targets, and a CR's class are [Model B's](https://github.com/anthill-tec/model-b/tree/develop/docs/research).

### Open, and not to be built upon yet

| What | State | Where |
|---|---|---|
| Each answer names the next command; a dispatcher tells the client that it reports | CR-CRU-343, 1.1.0, approved | [spec](changes/CR-CRU-343-every-command-can-be-found-from-the-answers-of-others.md) |
| A board read whole, a release followed to its evidence; which boards there are is Genesis's to know | CR-CRU-347, CR-CRU-348, 1.2.0; [the design](design/crucible-monitoring.html) approved | [347](changes/CR-CRU-347-one-command-reads-how-a-whole-instance-stands.md), [348](changes/CR-CRU-348-a-release-is-followed-down-to-the-run-that-proves-it.md) |
| One record of events; any role name, the topology as data, what passes between two agents | CR-CRU-351 to 356, 1.2.0, approved for planning | [the event layer](research/DN-crucible-event-layer.md) |
| How long a CR took to design and to build; a project's own measurements | CR-CRU-349, CR-CRU-350, 1.2.0, approved | [349](changes/CR-CRU-349-the-indices-say-how-long-a-cr-took-to-design-and-to-build.md), [350](changes/CR-CRU-350-a-project-keeps-its-own-measurements-on-the-board.md) |
| A CR's class in the store, quality by model and effort | put off until there is evidence | |

**This part is kept with the code:** a CR that changes an interface here, or adds a module, changes this section in the same CR.
