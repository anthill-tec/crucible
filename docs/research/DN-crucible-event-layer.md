# DN — the event layer: one entry, one record, every view

**Status:** PROPOSED 2026-12-28. The user approved these parts the same day: the three swarm topologies, the dispatcher within each harness, and waits recorded with what they wait for. The rest, the event form of §4 to §7 and
the work of §11, waits for approval before any CR is filed from it.
**Origin:** the user, 2026-12-28, on storyboard F28: it was meant as the architecture of a new event layer, with the Timeline as its view, and the
dispatcher as a proxy that reports on behalf of all agents.
**Amends:** DN-crucible-agent-activity §2 principle 3 and §5. The dispatcher reports everything its agents do, their runs included, and all reports take one
form.
**Drawing:** `.lavish/crucible-architecture.html` §event-layer.
**Release:** the front of 1.2.0 (the user, 2026-12-28).

## 1 Why

What happens in a workflow reaches the board in pieces. Each kind of report has its own address, form and tables. Each view gathers what it needs from them:
the Timeline's read alone takes from 14 tables. An agent's work is known only if that agent registers and reports it.

Two proxies change that, because everything passes through them:

- **the dispatcher,** for the work of agents. It starts each agent on the tool and model its project chose, hears what it does, and reports it. The agent needs to
  know nothing of Crucible. **It reports through the Crucible client's commands, and never calls the server:** they are its contract with Crucible
  ([the contract](../CONTRACT-dispatcher-and-crucible.md)), and what follows here is the server's own affair;
- **Sandesh,** for the messages between orchestrators. It delivers them, and reports them already.

A scratch board was asked, as a dispatcher would, to take an agent's work (2026-12-28). It took a start for an agent that never registered, its state, spend, end
and runs, and a message sent twice was counted once. But:

| A dispatcher would | The server today |
| --- | --- |
| send a start again when a reply was lost | makes a second session, and the first ends *unknown* |
| send a run again | counts it twice |
| say which session a run belongs to | answers 200 and ignores it |
| report a state late, with the time it happened | refuses the time |
| start a role of a new kind | refuses it: six roles are allowed |

## 2 Principles (binding)

1. **Crucible listens. It never acts** (PRD §1). It starts and stops no agent and delivers no message. That is the proxies' work.
2. **A proxy reports what passes through it,** whole, in its own words. The board adds no meaning.
3. **Sending twice is always harmless.** A proxy that isn't sure sends again.
4. **An event is kept as it was reported,** and never changed. What the board shows is built from events, and can be built again.
5. **Nothing breaks on the way.** Every client of today keeps working, and what it sends becomes the same events.
6. **No fabrication.** What no one reported reads *unknown*.
7. **The topology is told, never built in** (the user, 2026-12-28). When a project is set up, the dispatcher sends its roles and who reports to whom as a JSON tree: a hierarchy, or
   a federation of several roots. Crucible keeps it, journalled, and goes by it. It has no list of roles, and gives none a meaning by its name but one: **every
   topology has an orchestrator.** Agents may stand in named groups, to any depth, and may work with each other as well as with the one that directs them. The tree comes from a swarm
   config that Model B scaffolds from its set of templates; Crucible never reads that.

## 3 The parts

1. **One entry,** `POST /api/v2/reports`, which the client calls: one event, or a list of them, taken together or not at all.
2. **One ordered record** of events, behind the awaited data layer that CR-CRU-329 began, in standard SQL, so that another database can hold it later.
3. **What is built from it:** sessions, runs, cycles and merges, rulings, messages, quota. Today's tables become this, written only from events.
4. **Views:** the Timeline, the agent card, Workflow, the Indices, and the global view across projects.

**The board's own acts are events too:** a cycle started, a CR merged, a release shipped. Their source is the board.

## 4 An event

| Field | Says |
| --- | --- |
| `version` | the form's version |
| `source` | which proxy or client sent it, by an id of its own |
| `id` | the event's id, unique within its source. The same `(source, id)` again answers `changed: false` |
| `kind` | what happened: `session.started`, `run.finished`, `ruling`, … |
| `at` | when it happened, by the source's clock. The board also keeps when it arrived |
| `project` | the project's key. A message names its Sandesh projects instead, as today |
| `session` | the session it belongs to, by the id the source gave it at its start |
| `cycle`, `cr` | what the work was for, given at a session's start and read from it after that |
| `data` | the kind's own facts, in a form published for each kind |

- **The source names its sessions.** The dispatcher gives a session its id before the start is sent, so that a run or a state never waits for the board's reply.
- **Late and out of order is normal.** Events are placed by `at`. One that reaches the board before its session's start is kept, and joined when the start comes.
- **A role is any word.** Its lane stands where the project's topology puts it; with none sent, or for a role not in it, in the order roles began work.
- **A kind the board doesn't support is refused,** with a clear reason, and nothing unvalidated is stored (Genesis, 2026-12-29).
- **A list is taken whole or not at all,** and each error names its place in the list.
- **Two times and one number:** when it happened, for the views; when it arrived; and the board's own commit number, which never goes back and is what a reader resumes by.

## 5 The kinds

| From | Kinds |
| --- | --- |
| the dispatcher | `topology.declared`; `agents.exchanged` (from one session to another, and what for, never the text); `session.started`, `session.state`, `session.spend`, `session.ended`; `run.started`, `run.progress`, `run.finished`; `check.finished` (typecheck, lint); `gate.finished`; the orchestrator's own words, such as `ruling`; `quota` |
| Sandesh | `message.sent`, by its agreed address `POST /api/v2/messages`, which stays as it is and feeds the record |
| the board | `cycle.started`, `cycle.done`, `cr.merged`, `release.shipped` |

A run carries its report as today, in any form the board's codecs read. The dispatcher sends the file on; it doesn't have to understand it.

## 6 What is kept

- **For good:** starts, ends, results, rulings, messages, cycles and merges.
- **For a time,** by the limits of today: states, spend on the way, a run's progress and its full report.
- A project's deletion removes its events, as it removes its records now.

## 7 Live

The live stream carries the event itself, so a view adds it without reading everything again. A view that was away asks for what came after the last event it
has.

## 8 Many projects and swarms

SQLite takes one write at a time, so many agents at once meet there first. A list of events is one write. The first CR measures how many events a second one board takes,
with twenty projects of three tracks, and gives the user the figure. A move to another database is decided from it.

**Three swarm topologies are agreed** (the user, 2026-12-28), and all three are one form of tree:

| Topology | Shape | How they talk |
| --- | --- | --- |
| One harness | the mainline, its tracks as groups, their agents. The mainline runs every track's cycles, one agent at a time on each | inside the harness: a brief, a steer, a result |
| Several harnesses | the mainline, an orchestrator per track, their agents | Sandesh between orchestrators |
| Several projects | the mainlines side by side, as equals | Sandesh between projects |

- **A track is always a node; an orchestrator of its own is optional.** A track can be given one later, and the views don't change.
- **An agent's track** follows from its cycle, whose plan names the track.
- **In one harness the dispatcher reports each brief, steer and result** as `agents.exchanged`, without its text. Its sources are the harness's own notices of its agents and their transcripts.
- **An orchestrator of several tracks** has one session that belongs to no single CR. Where its spend is counted is open: against the wave, as shared, is proposed.
- **Crucible itself runs as one harness with two tracks,** on its development board.

**Waits are recorded with what they wait for** (approved by the user for 1.2.0, 2026-12-28; the picture is F45's *Waiting for a person*). *Blocked* says whether it waits for the user, another agent, a gate or a provider's limit. The dispatcher reports a question as it opens and closes: asked within a turn, from the question to the answer; at a turn's end, to the next message. It names the person, whom the project's setup registers beside the topology as the one an orchestrator answers to; the board knows no people before that. The indices sum the waits by kind, and keep those during which other agents worked apart from those during which nobody did: only the second held the work up.

**A start names the predefined agent it runs,** such as *bun-red-agent*, beside its role (the user, 2026-12-28; F45 *A chore and its tasks*). A lane is named by the role with the agent under it; an agent with no role is named by itself, such as *general-purpose*. It holds for CRs and chores alike. The contract's §7 is to say so before it goes to Model B.

**Amended 2026-12-29** (the user on who owns what; Genesis, his delegate for design, #3425, #3428, #3438). The dispatcher is a command of Model B's, one process for each agent, and lives in no harness: the paragraph below is overtaken where it says so.
Of its listening, a proposal is left: a small listener of Crucible's, for what the command can't see (an orchestrator, agents a harness starts by its own tool, waits for a person). It ships with Crucible, uses the same commands, and stays silent for
an agent that carries a dispatcher's id. Whoever starts a session reports it. Models are chosen in the project's versioned configuration, with the indices read at SCRUM; nothing switches by itself. **The router, when it comes, reads the KPIs** (the user,
2026-12-29): whether the work held (first-pass yield, criteria met, repairs), what it cost (per criterion and point, rework), how hard it was (role, points, class), and what room is left (caps, quota). A CR's quality belongs to the mix of models that
worked on it; a comparison needs matched work and one fixed reviewer.

**The dispatcher listens inside each harness too** (approved by the user, 2026-12-28; overtaken in part, see above; the architecture page, *The dispatcher*). An orchestrator starts agents within its own harness, which the dispatcher doesn't start. A listener in the harness hears them: in Pi an extension (`agent_settled`, `message_end` with its usage, `ui_prompt_start`, `ui_prompt_end`, and the subagent extension's own events); in Claude Code its hooks (`SubagentStart`, `SubagentStop`, `PermissionRequest`, `Notification`, `Stop`, `UserPromptSubmit`) and its OpenTelemetry feed for tokens and cost, which the hooks don't carry; in Codex its hooks (the same names, and `PostModelRequest` with token counts and no cost). In Antigravity its hooks are fewer: a subagent's start is seen by `PreToolUse` on `invoke_subagent`, its end by `Stop` with `rootConversationId`, a question by `PreToolUse` on `ask_question`; none gives tokens. **The dispatcher lives in the harness** (the user, 2026-12-28): in Pi as an extension with its own tools, in the other three as a plugin that holds an MCP server for the tools and hooks to listen, over one shared core that keeps the topology, starts agents on another harness and queues reports while the board is down. A ruling, a verdict and the criteria met can't be heard: an agent says them in the last lines of its answer. On 2026-12-28 reporting by hand took 5.7% of the agents' spend.

## 9 Moving over

1. The entry and the record arrive. Today's addresses stay, and turn what they are sent into events.
2. Today's tables are written from events only.
3. The views read what is built from the record. The Timeline's page doesn't change: only what is behind its one read.
4. A project with a dispatcher stops asking its agents to register and report. While both report, an agent's own report joins the session the dispatcher opened for it, and
   isn't counted twice.
5. Older records are kept, and read as they do now.

## 10 Where roles are fixed in the code today

| Where | What it does by a role's name | What it should go by |
| --- | --- | --- |
| the server's list, the seven clients, the report's form | refuses any role but six | nothing: any word |
| the right to plan and to close a CR | asks for the role ORCHESTRATOR | the session being in control |
| never taking a quiet orchestrator for lost | the same name | the same |
| having to work in a cycle | RED, GREEN, FIX and VERIFY | being a worker while a cycle is active |
| criteria met | counts only VERIFY's word | any session that checks |
| spend split into build, check and rework; first-pass yield | the cycle's kind: *red-green*, *verify*, *fix* | the kind of work the topology gives the role |
| the agent card's colours | four names | a colour from the role's word, the same each time |
| the Timeline's order of lanes | a list of five names, written this week | the order roles began work: put right in CR-CRU-329 |

## 11 The work, if approved

| | CR | Points, a first guess |
| --- | --- | --- |
| 1 | one entry and one record; an agent's session is reported through them, safe to send twice | 8 |
| 2 | runs, checks and gates are events of a session | 8 |
| 3 | rulings, messages, quota and the board's own acts join the record | 5 |
| 4 | the views read from it, and the live stream carries the event | 8 |
| 5 | a project's topology is sent, kept and gone by, and no role is named in the code | 8 |
| 6 | every client's commands speak it, keeping their names and meanings, and a stand-in dispatcher tests the contract | 5 |

Each is scored again at its gap analysis. With what 1.2.0 holds now, 24 points, that makes 66.

### Ruled by Genesis for the user, 2026-12-29 (Sandesh #3511)

Beside what §4 says now: the clients' commands keep their form; no event is made up for older records; one authoritative write, and every view is proven to read the same before and after; SQLite stays, measured for writes, delay and contention at the
load of §8; any role name may come after step 1, once every path takes it; no change index of its own, and no replay.

**Resending is safe only with an id the caller gives,** so a part of step 6 goes with steps 1 to 3: an optional id for a report, the time it happened, and a session's id, on the session commands and on `auto-ingest`.

**Reading what changed** (the user: as it is now, not every change). Each object carries the number of its last commit. A cursor names its board and a number. It can't be used once a removal it should tell of has been cleared, after a backup was restored, or on
another board: the answer then says why, gives no changes, and gives the number to begin from. A reader takes that number first, reads the overview, and then asks from the number.

**Open with the user: the cut.** All six steps at the front of 1.2.0, as he said on 2026-12-28 (with all else asked for: 92 points), or steps 1 to 3 with the client's part in 1.2.0 (74) and the rest in 1.3.0 (18), with which cases 7 and 8 of the contract
would move too.

## 12 To be settled with others

- **Model B:** the contract, sent by the user's word on 2026-12-29 and reviewed the same day (#3434).
- **Sandesh:** nothing changes for it.

## 13 Not in scope

- **For later** (the user, 2026-12-28; the architecture page, *Note for later*): two helpers in the dispatcher. A **router** that chooses harness, model and effort for each start within the project's allowed list, and a **scribe** on a local model that
  writes one line on what a person asked, answered or commented, kept with that touch point. Whether such a line may be stored is open: until now no word of what is said is kept.
- **For later, the core on Nai** (the user, 2026-12-28): Nai, a queue-based event processor with connectors, a network layer and a framework for language-model providers, carries the dispatcher's core. It needs a Crucible connector, which runs the client's own
  commands, and a harness connector, whose near end is the Pi extension or the plugin. The scribe is a step in it that enriches an event and drops the text. To be looked into: how small Nai runs beside one project, and who builds what between Model B, Nai and Crucible.
  Role, cycle, CR and task are types with a schema that Nai carries on topics: sessions, runs, exchanges, starts, and the project's topology, with the kinds of §5. A connector makes a typed event, so a wrong one is refused at its source, and a topic is partitioned by project and session.
- **For later, how the router decides** (the user, 2026-12-28): it gives an agent its provider and model when it starts, through the harness connector. Its decisions become rules in Nai's DSL that weigh cost against quality, written by a dedicated agent from Crucible's
  indices. A harness of our own is a provider inside Nai's component stack. The router has one built in and the scribe has another, each with its own model; the supervisor takes the same. **The dispatcher has two halves:** one runs, on Nai, and one steers it, the rule writer, outside Nai's runtime since it controls it, and part of the dispatcher just the same. The rule writer opens a session with Crucible as any
  agent does, reads the indices, writes the DSL and has it loaded with Nai's tools, after a check and a person's word. **A watcher, a bot with no model and a step on Nai, wakes it** with a reason: the world changed, a rule doesn't hold for several in a row,
  enough was learned, a CR had to be mended, a person asks. A quota spent, a provider down or a stuck agent never wake it: the router's fallback and the supervisor see to those. A new rule is tried on a share of the starts and kept or dropped by comparison; Nai is updated in mid-stream, with recovery and migration built in, so nothing stops for it; agents at work keep the
  rule they began with, by choice; a small share of starts goes on trying other models. What may change without a person's word is the project's to set (proposed, to be thought over). A person approves the rules; caps, the allowed list and the checker's other model stand above them; Crucible gives the figures and judges no model.
  It carries on the earlier Roundhouse idea and is modelled on NVIDIA NeMo Switchyard (Apache 2.0, a Rust core, beta), which we emulate (the user). Its sub-agent
  routing chooses once for a new session and keeps to it, which is our router's rule; its stage routing, which moves to a stronger model after errors, is our supervisor's; its core decides and leaves the calls to the host, so it can be a step in Nai. On its own
  benchmark, planning with the strong model and carrying out with the cheap one saved 82% for 3 points fewer solved, and switching on the way 23%. The model is chosen once, at the start (the user): a change half-way loses the prompt
  cache, which the provider keeps for one model. One of our agents paid $4.29 with it, and would have paid $39.03 without. **Only a supervisory agent, in our own harness, may change the model of a running agent** (the user): it sees the whole run, and weighs the
  gain against the lost cache. It leaves it be, hands over to a fresh agent with a short account, changes when the cache is lost anyway, moves when a quota ends, or stops and asks. Each change is an event with its reason. Nai's queue is partitioned, so that each agent's events stay in order while many are taken side by side.

- building the dispatcher; choosing a tool or a model; stopping an agent; reading a message's text; another database.

**To weigh here, asked for by Genesis (2026-12-29, Sandesh #3378):** a reader that stops and resumes gets every change once, from a cursor that outlives a restart and an upgrade of the board. If one entry is one record, such a feed may come with it for little. It is not a CR yet; the draft is worked out once this note is approved. **Decided by the user the same day:** it comes with this record, not before it, and gives what changed as it is now, not every change.
