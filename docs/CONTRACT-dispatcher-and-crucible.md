# The dispatcher and Crucible: who does what

**For:** Model B. **From:** Crucible.
**Status:** APPROVED FOR NOW by the user, 2026-12-28. Reviewed by Model B and amended 2026-12-29 (Sandesh #3434, #3436 to #3438), under the user's ruling on who owns what and the rulings of Genesis, his delegate for design.
Not final until the dispatcher's own design is made (CR-MDB-147, CR-MDB-149).

## 1 In one minute

- **The dispatcher is Model B's.** It stands between an orchestrator and its agents. It starts each agent, hears it, and reports it. It is a command of Model B's, one process for each agent, which lives as long as that agent.
  It is no service, and no extension or plugin of a harness.
- **The server is Crucible's.** It keeps what it is told, and shows it. It starts, stops and routes nothing.
- **They meet in one place: the Crucible client's commands.** The dispatcher runs those. It never calls the server's API, and never reads its database.

![The dispatcher and Crucible: who does what](dispatcher-and-crucible.svg)

**How to read the drawing:**

- **Orange is Model B's:** the dispatcher, the swarm config it reads, and its ways to the orchestrators and the agents.
- **Green is Crucible's:** the client and the server. **The line from the dispatcher to the client is the whole contract.**
- **Purple is Sandesh's,** which already works this way. The dispatcher has no part in it.
- **What is inside the green server box is for information only.** It is Crucible's plan for 1.2.0, not yet approved or built. The dispatcher neither sees it nor depends on it.

**Why the client and not the API:** Crucible will change its server in 1.2.0 (§7). The commands stay, so the dispatcher won't have to change with it.

## 2 Who owns what

| Question | Decided by |
| --- | --- |
| How an agent is started, on which tool, model and effort | Model B |
| The topology: which roles there are, who controls whom, how roles are routed | Model B, in the swarm config it scaffolds and the dispatcher reads |
| How the dispatcher listens to an agent, and what it is written in | Model B |
| Stopping an agent, or holding it to a cap | Model B |
| Reporting an agent the dispatcher started | the dispatcher, and no one else |
| Reporting what no dispatcher starts: an orchestrator, an agent begun by a harness's own tool, a wait for a person | proposed: one reader of its usage (below). Until then, whoever runs it, by hand |
| Which model an agent gets, and why | Model B, in the project's configuration. Crucible gives the figures; nothing switches by itself |
| How an orchestrator talks to the dispatcher | Model B |
| The words an orchestrator's event is named by (*ruling*, *override*, …) | Model B |
| The set of topology templates, and the swarm config scaffolded from one: its form and its place | Model B. Crucible never reads either |
| The form of the topology that is sent to Crucible | both, together (§3) |
| The commands, their fields and what they answer | Crucible |
| The server's addresses, storage and events inside | Crucible, and no one else need know them |
| What is shown, and how | Crucible |
| Messages between orchestrators, in one project or across projects | Sandesh, which already reports them itself. **The dispatcher never reports those** |
| What passes between two agents of a swarm | the dispatcher carries it, and reports it |
| How a group works together | Model B |

**One writer for each session: whoever starts it.** The dispatcher puts the agent's id into the environment of the program it starts. A listener that finds one there says nothing.

**The dispatcher says so to the agent's client:** it sets `CRUCIBLE_SESSION_WRITER=dispatcher` in the environment of the program it starts. A client that finds it there offers no session command in any answer and warns of no silence; the session is the dispatcher's to report. It is advice to the agent's answers, never authority: the board takes a report from whoever sends it, and runs, their ingest, `orchestrator-event` and `quota` go on as without it. Any other value, or none, and the agent's answers offer the report that is due ([the clients' contract](../clients/STATUS-CONTRACT.md), "The caller's session").

**An orchestrator is metered as any agent is** (Genesis, 2026-12-29). One that a dispatcher starts is reported by it. One that is started directly, as today, may have **one reader of its usage: a proposal, not built.** It ships with Crucible, is set up for the project and bound to the
exact id of its session, never to the newest file; it reads figures only, no text; it reports through the same commands; and it stays out of any session a dispatcher owns. It counts a session's own use once, from a baseline at each resume or change of CR, and keeps apart what was
observed, billed, estimated and unknown. Before it is taken up, each harness is checked for its session's id, its totals with and without children, repeated entries and resuming. Waits for a person would need a listener inside the harness, a later proposal. The dispatcher needs neither,
and an agent's work goes on if they fail.

**An orchestrator's cost** is counted for the CR it works on (`--cr`, or its cycle). One that works on many stands apart, for the wave or the release, and is never spread over the CRs.

## 3 The topology: told once, at setup

Today's workflow is Mainline, then RED, GREEN, VERIFY and FIX. **That is one topology of many. Crucible shows any other without being changed,** because it is told the topology, and
has no list of roles of its own.

**Where it comes from:**

1. Model B has a **set of topology templates,** and scaffolds one into a project as its **swarm config**.
2. The dispatcher reads that config. Its form and place are Model B's, and Crucible never reads it.
3. **When a project is set up in Crucible, the dispatcher sends the topology as a JSON tree:** the roles, and who reports to whom. It sends it again whenever it changes.

**PROPOSED, for 1.2.0: the form of what is sent.** Its fields are for the two of us to agree on:

```json
{
  "version": 1,
  "name": "tdd-with-tracks",
  "roles": {
    "mainline": {"label": "Mainline", "orchestrator": true},
    "track":    {"label": "Track", "orchestrator": true},
    "red":      {"label": "RED", "work": "build"},
    "green":    {"label": "GREEN", "work": "build"},
    "verify":   {"label": "VERIFY", "work": "check"},
    "fix":      {"label": "FIX", "work": "repair"}
  },
  "tree": [
    {"role": "mainline", "reports": [
      {"role": "track", "many": true, "reports": [
        {"role": "red"}, {"role": "green"}, {"role": "verify"}, {"role": "fix"}
      ]}
    ]}
  ]
}
```

and a swarm whose agents work in groups, and with each other:

```json
{
  "version": 1,
  "name": "design-and-review",
  "roles": {
    "lead":     {"label": "Lead", "orchestrator": true},
    "planner":  {"label": "Planner", "work": "build"},
    "coder":    {"label": "Coder", "work": "build"},
    "reviewer": {"label": "Reviewer", "work": "check"}
  },
  "tree": [
    {"role": "lead", "reports": [
      {"role": "planner"},
      {"group": "pair", "many": true, "members": [{"role": "coder"}, {"role": "reviewer"}]},
      {"group": "review panel", "members": [{"role": "reviewer", "many": true}]}
    ]}
  ]
}
```

| It says | What Crucible does with it |
| --- | --- |
| `roles`: each role's own word, and the `label` people read | uses the label everywhere |
| `orchestrator`: this role directs others. **Every topology has at least one,** and it is the only role whose meaning Crucible knows | gives it a lane of its own above those it directs, lets it plan and close work, and doesn't take it for lost when it is quiet |
| `work`: *build*, *check* or *repair* | keeps cost per criterion, first-pass yield and the other indices comparable in any topology |
| `tree`: who reports to whom, to any depth | orders and groups the lanes, and says *not started* for a role that hasn't worked yet |
| `group`: agents that work as one, under a name, with `members` that are roles or further groups | draws them together under that name, to any depth. How a group behaves is the swarm's own affair: Crucible gives its name no meaning |
| `many`: several of this role or group may work at once | gives each its own lanes |

- **A hierarchy** has one root. **A federation** has several: `tree` is a list, and its roots are equals that no one directs.
- **After that, an agent's start needs only its role, who started it, and its group when it is in one.** The rest is known from the tree.
- **Agents may work with each other, not only with their orchestrator.** The tree says who directs whom, never who may speak to whom. What passes between two agents passes through
  the dispatcher, which reports it (§4, 13), and the Timeline draws it as a link from the one to the other.
- **A change is sent whole,** and holds from then on. What was recorded before is shown by the topology it was made under.
- **An agent whose role isn't in the tree is still taken and shown,** and marked as not in the topology. The board never refuses work for that.
- **A project that sends none** works as today.

**How far this is true today:** the server knows six role names and takes no topology. That is Crucible's to build, in 1.2.0 (§7), and asks nothing of the dispatcher until then.

## 4 What Crucible needs from the dispatcher

Each is needed for the board to be true. How it is done is Model B's.

1. **Send the project's topology when the project is set up,** and again when it changes (§3; from 1.2.0).
2. **Report every agent it starts, and only those.** The agent itself reports nothing of its session to Crucible, and needs no instruction about it. Its test runs are point 9's.
3. **Report the start as the agent starts,** before anything else about it, with its role and who started it.
4. **Give each agent an id of its own,** and never use one twice. Crucible keeps one open session for an id: starting a second ends the first.
5. **Say what the work is for:** its cycle, or its CR when there is no plan yet.
6. **Report as it happens,** not at the end: when the agent is blocked and when it works again, and its spend as it grows. A report about once a minute is enough,
   and at least one in five minutes is needed: a session silent for longer reads *abandoned*. Any report of the session is a sign of life, `session-state --state working` too, so a long test run needs one.
7. **Give spend as running totals,** never as differences.
8. **Report every end,** a crash or a kill included: *done* or *abandoned*. Say *unknown* only when it can't tell.
9. **Each test run has one writer, set once for the project,** and there is no other to fall back on:
   - **the agent's own client,** which runs the tests and files them under the agent's id and cycle. The dispatcher gives it both, and never files those runs again. This is Model B's way;
   - **or the dispatcher,** where agents can't run the client: it hands on the folder the reports were written to, untouched, under that agent's id.
10. **Leave out what it doesn't know.** Never send 0 or a guess: a missing figure reads *unknown*.
11. **Never wait for Crucible.** If the board is down or answers 503, the agent's work goes on, and the report is sent again later, within §6's limits: only what an answer's `resend` allows is sent again.
12. **Report plan quota** when the provider tells it: the plan's windows and the share used.
13. **Report what passes between two agents:** from whom, to whom, when, and in a few words what for: *asks*, *answers*, *hands over*. Never the text itself (from 1.2.0).

## 5 The commands, as they are today

Built, and to be released with Crucible 1.1.0. `<client>` is the project's installed client. Every one takes `--project-dir`, answers with an envelope that says `ok`, and exits non-zero when
refused. The session commands and `quota` also take their report whole as JSON with `--report -`, in the published form
`crucible-session-report.schema.json`.

| When | Command | Must have | May have |
| --- | --- | --- | --- |
| an agent starts | `<client> session-start` | `--agent`, `--role` | `--actor`, `--harness`, `--provider`, `--model`, `--effort`, `--billing`, `--plan`, `--cap-cost-usd`, `--cap-tokens`, `--started-at`, `--cycle` or `--cr`, `--dispatched-by`, first spend |
| its state changes | `<client> session-state` | `--agent` or `--session`, `--state working`, `blocked` or `done` | `--message` |
| its spend grows | `<client> session-spend` | `--agent` or `--session`, at least one figure | tokens by kind, `--context-tokens`, `--cost-usd` |
| it ends | `<client> session-end` | `--agent` or `--session`, `--end-state done`, `abandoned` or `unknown` | `--ended-at`, `--verdict`, `--acs-met`, last spend |
| it ran tests | `<client> auto-ingest` | `--agent`, `--reports <folder>` | `--cycle` |
| an orchestrator decides something | `<client> orchestrator-event` | `--agent`, `--type`, `--text` | `--cycle` or `--cr`, `--at` |
| a provider reports its quota | `<client> quota` | `--agent` (who read it), `--provider`, `--plan`, `--window`, `--used-percent`, `--resets-at` | several windows as JSON |

- **Roles today:** RED, GREEN, FIX, VERIFY, ORCHESTRATOR, report.
- **The variable:** the dispatcher starts each agent with `CRUCIBLE_SESSION_WRITER=dispatcher` (§2). Its agents' answers then name none of these four commands, and warn of no silence.
- **An audit** is sent as *report* until any role name is taken (§7). The dispatcher keeps its true role; what audits cost can't be read apart on the board.
- `session-start` answers the session's id. It is enough to make the agent known: **`register` isn't needed** for an agent the dispatcher reports.
- Times are epoch milliseconds, no more than five minutes ahead of the board's clock.
- **Silence is counted on the board's clock:** the time in the board's answer to the agent's session read (its `Date`) less the session's `lastSeen`. A client whose clock runs ahead or behind is
  warned no differently; a board that gives no time warns of nothing.
- **A run needs its cycle while the project has an active one:** named at its agent's start, or with `--cycle` on `auto-ingest`. Without either the run is refused, so that no run is missing from its
  cycle's counts.
- **A refusal's exit:** 2 when the call itself is wrong, a field missing or not allowed, so that sending the same again never helps; 1 for every other refusal: a folder with no report in it, or with one
  that can't be read, a run that needs its cycle, a board that refuses, can't be reached or is busy.
- **A refusal's `resend`:** every refused answer carries it beside `error`: `yes`, `no` or `check`, whether to send the same call again as it is (§6). An accepted answer carries none, and the
  words of `error` and the exit stay as they are.
- **`auto-ingest` takes a folder whole or not at all.** Every `junit.xml` and `TEST-*.xml` in it is read first. If one can't be, because it is cut short or isn't a report, nothing is filed, and the answer names it.
  Mend the folder and send it again: nothing is counted twice. A report of no tests is filed, as a run of 0.
- **Give the folder's full path.** A relative one is read from `--project-dir`, not from where the dispatcher runs.
- **Always give the folder.** Left out, a client does what its own stack does without one. Go's refuses. Maven's runs `mvn clean test-compile` when it finds no report, which empties `target/`. Rust's runs `cargo check`,
  and files a failed compile under the agent if that fails.

## 6 What to be careful of until 1.2.0

| If the dispatcher | Today the server | So, until 1.2.0 |
| --- | --- | --- |
| sends a start twice | opens a second session, and the first ends *unknown* | send it again only on `resend: yes`. A start with no answer (`check`) is noted as uncertain, not started again (below) |
| sends a run twice | counts it twice | send a run once, and don't repeat it when unsure |
| reports a state or a spend late | places it when it arrives | report states and spend as they happen |
| starts a role not in the list | refuses it | use *report* for any other role |
| gets exit 1 and must know whether to send again | says so in `resend`, beside `error` (below) | send again on `yes` only; on `check`, read the board first |
| wants to know whether an agent has an open session | has no command for it | keep its own record of what it started and ended |
| says which session a run belongs to | can't take it | rely on `--agent`: the run joins that agent's open session |

**Sending again, when the board was away:**

- **Exit 0** is taken, and **exit 2** is a wrong call: neither is sent again. **Exit 1** is sent again only when its `resend` says `yes`. The word comes from what the client saw at the transport and the
  status, never from the words of `error`:

| What happened | `resend` |
| --- | --- |
| the call was wrong: a field missing or not allowed, an unknown command or option (exit 2) | `no` |
| the client refused it before anything was sent: no project, no report in the folder, one that can't be read, a run that needs its cycle, a tier with no target | `no` |
| the board answered 4xx | `no` |
| a run or a gate was filed (its tests failed): sending it again would count it twice | `no` |
| the board was never reached: refused connection, unknown host, connect timed out | `yes` |
| the board answered 503, busy: nothing was stored | `yes` |
| a read failed for want of an answer | `yes` |
| a write was sent and no answer came, or only part of one: read timed out, connection cut, an answer that is no JSON, any other 5xx | `check` |
| a command of several calls stored one, and a later call failed | `check` |

- **A heartbeat is harmless,** and never makes a command `check`. The caller's own session read, which a client makes before the command, is no part of it and never counts.
- **`yes` on a run whose tests ran:** where the answer names a folder (`auto-ingest --agent <id> --reports <folder>`), file those reports; where it names none, run the command again, since nothing was
  filed.
- **A write has no time bound.** A board that takes a write and never answers holds the client until it does; only reads are bounded.
- **Send in the order it happened, and of states and spends only the newest.** The board takes the spend that arrives last as the total, and draws a state where it arrives: an old spend would lower the figure, an old
  *blocked* would draw a wait that is over.
- **Give a start and an end their true times,** `--started-at` and `--ended-at`.
- **No blanket replay.** These limits narrow §4's point 11: nothing is sent again because the board was away, only what `resend` says `yes` to.
- **What a `check` answer names first** is the read that shows whether the call was stored, its ids filled in: for a session command the home view, `<client> --agent <id>`, whose `caller` shows the
  session; `plans` for `plan-file` and the cycle commands; `landings` for `cr-close` and `milestone`; `runs --cycle <id>` for a run. No command shows an `orchestrator-event`, a `release-propose` or a
  `gate-report` stored: their first line says so and names the project's page. Only an answer whose board was never reached says to check that the Crucible server is running; a busy board's
  says it kept nothing and to send the call again.
- **A start with no answer** (`check`) is noted as uncertain and isn't started again: a start sent again opens a second session. Wait until the call can no longer arrive, then send `session-state --agent`.
  Start again only if it is refused because the agent *has no open session*.
- **A run with no answer** is not sent again by anyone. The dispatcher notes it as uncertain, so that the loss can be seen.
- ***Abandoned* is no end.** A session that reports again is at work again, so one whose dispatcher died can still be ended by another that finds its record.

## 7 What changes in 1.2.0

**PROPOSED, not built. Nothing here should be built against yet.** The server gets one entry and one record for all events. Seen from the dispatcher, the commands of §5
stay as they are, and gain:

- an id the dispatcher gives each report, so that **sending anything twice is harmless**, and an answer that says plainly whether to send again;
- an id the dispatcher gives each session, so that nothing waits for the board's answer;
- the time it happened, on every report;
- the predefined agent a start runs, such as *bun-red-agent*, beside its role;
- what an agent waits for, when it is blocked: a person, by name, another agent, a gate, or a provider's limit;
- one command more, which sends the topology (§3), and any role name;
- one command more, which reports what passes between two agents;
- a run that names its session;
- many reports in one call.

Crucible will tell Model B when it is released, with the exact names. A dispatcher built on §5 goes on working without a change.

## 8 What Crucible promises

1. The commands and fields of §5 aren't removed or changed in meaning without a version and notice to Model B.
2. A refusal says why, and what to send instead.
3. A report is never half taken.
4. What isn't reported is shown as *unknown*, never as nothing or 0.
5. The board judges no agent or model, and acts on none.

## 9 Each side tests alone

The contract is the commands of §5 and what they answer. **Neither side needs the other to be built, or running, to test against it.**

- **Crucible tests its side with a stand-in dispatcher:** a script that runs the commands as §4 asks, against a scratch board. It becomes part of Crucible's own test
  suite, so that a change which breaks the contract fails there first.
- **Model B tests its side with a stand-in client:** a small program that takes the same commands, checks them against the published form, and answers as the real one
  does. Crucible gives Model B the material for it: the form, and an example of each command with its answer and of each refusal.
- **Each tries its own reporting failing,** and the agent's work and exit stay the same every time: no client, a client that hangs, exit 1 for each of its reasons, exit 2. With a listener beside the dispatcher, one agent makes
  one session, and a listener that dies changes nothing.
- **Both run the same eight cases,** so that they mean the same thing by them:

| | Case | What the board must show |
| --- | --- | --- |
| 1 | two agents of one role on different tools, and one of another role, at once | each in its role's lane, with its own spend and runs |
| 2 | an agent blocked, then working again | both, at their times |
| 3 | an agent killed half-way | *abandoned*, never still running |
| 4 | a test run handed on for an agent | under that agent and its cycle |
| 5 | the board stopped for a minute | no agent's work is held up, and what was reported before is still there |
| 6 | an agent told nothing of Crucible | its session shown in full |
| 7 | another topology sent at setup: a lead, a planner, two pairs of coder and reviewer, and a review panel; and a federation of two equals | each in its own lane, under its own label, grouped as the tree has it |
| 8 | a coder asks its reviewer, and is answered | two links, one each way, between the right two agents |

Case 4 is the dispatcher's only where it is the writer of test runs (§4, 9); elsewhere the agent's client files the run, and the board must show the same, once. Case 6 then holds for the session and not for the runs.

One try with both real ends comes last, to confirm it, and finds nothing new if both have kept to the contract.

Crucible's own side passes cases 1 to 6, with a stand-in dispatcher that uses the commands, as part of its test suite. They are evidence of Crucible's side only, not of a dispatcher's. Cases 7 and 8
wait for 1.2.0.

## 10 What we asked of Model B, and its answers

Answered in #3434, 2026-12-29, from its rulings; the full answers are there.

1. Is the split in §2 right? **Yes,** as amended above.
2. Can the dispatcher meet each point of §3 and §4, and which can't it? **All of §4 but 12 in its first stage,** and 1 and 13, which are 1.2.0's. *Blocked* is told only where the program shows it.
3. Which facts can it read from each tool while an agent runs: state, spend, the plan's quota? **Claude Code:** tokens and a list-price cost. **Codex:** tokens, no cost. **Neither's quota** outside its own screen. The others aren't
   measured.
4. Can the dispatcher send the tree of §3 from a swarm config? What is missing from its form, or in the way: a role with two directors, groups that form while they work, names that change? **Yes, once there is a config;** nothing is missing for its own two shapes.
5. Does everything that passes between two agents pass through the dispatcher, or do some tools let them speak directly? **In Model B none passes.** A program can start agents of its own, which the dispatcher doesn't see.
6. Which templates will the set begin with? **Solo and multi-track,** by Model B's existing definitions (Genesis, 2026-12-29). Each becomes a case that both sides test (§9, case 7), so that a new template never needs a change in Crucible.
7. When is it due? **No date.** It follows Crucible 1.1.0 and Model B's own review.
