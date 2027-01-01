# Crucible `status` envelope contract

**Version: 3.6.0**

This is the stable, versioned contract for the `status` (alias `plans`) read verb
emitted by every `*-crucible.py` client in this directory. It is committed WITH the
clients so it ships and versions alongside the code that Model-B's generated
session-start hook invokes (CR-CRU-035 §S2). A hook pins this VERSION so it always
knows the shape it renders.

`status` is a read-only, hook-safe board query: it never mutates state, never hangs,
and never exits non-zero — so a session-start hook can surface the board (AXI
principle 7, "ambient context") before the agent acts. It shows the **work in
flight**: the project's open plans, read with the single request
`GET …/plans?status=open`. It is not a history of the project — `queue` (with
`cr-plan --full`) is the read for every CR and plan, and `status` has no flag for it.

The envelope is a TOON-AXI document (AXI manifesto, https://axi.md) with a single
top-level `axi` object. The principles each field/behavior satisfies are named inline
below.

## Envelope shape

```
axi:
  verb: status
  ok: <bool>
  tier: <string>
  plans[]{cr,wave,status,activeCycleId}
  lastClosedCr: <string|null>
  count: <int>
  filed: <int|null>
  help[]
  context: { projectKey, agentId?, cycleId?, wave?, cr?, track? }
  warnings[]{code,detail}
```

### Top-level envelope fields

| Field       | Meaning | AXI principle |
|-------------|---------|---------------|
| `ok`        | `true` for every successful or DEGRADED read (a definitive data-state). `status` never returns `ok:false` — an unreachable server is a data-state, not a command error. | 5 (definitive states) |
| `tier`      | The tier of the run this exit ingested; `status` ingests nothing, so it reads `none`. Present on every envelope the fleet emits. | 5 |
| `context`   | The resolved run context: `projectKey`, plus optional `agentId`, `cycleId`, `wave`, `cr`, `track`. | 1 (TOON envelope) |
| `warnings`  | Structured `{code,detail}` entries on STDOUT (never stderr) — e.g. the `status-unavailable` degrade signal. Empty `[]` on a clean read. | 6 (structured, on stdout) |
| `plans`     | The work in flight: one uniform row per open plan (see row schema), in the order the server publishes them. Empty `[]` when no plan is open, or in the unavailable degrade. | 1, 2 (minimal schema) |
| `lastClosedCr` | The `cr` of the plan with the latest `closedAt` (the last CR to close), or `null` when none has closed — never a fabricated guess. Aborted plans have no `closedAt` and never count. Published by the server over all of the project's plans; `null` in the unavailable degrade. | 5 |
| `count`     | The number of `plans[]` rows — the open plans (unaffected by the `--fields` column projection); `0` on an empty or unavailable board. | 5 |
| `filed`     | The number of plans the project has ever filed, whatever their status (open, closed or aborted). Published by the server over all of the project's plans; `null` in the unavailable degrade, where the number is unknown, not zero. | 5 |
| `help`      | A block of CONCRETE next-step commands for the terminal state reached (see Terminal states), and the doors the home view opens (see "What every answer names next"). | 9 (next-steps) |
| `resend`    | On every `ok:false` envelope of every verb, and on no other: whether to send the same call again, as it is — `yes`, `no` or `check` (see "A refused answer says whether to send again"). | 5 |

`lastClosedCr` and `filed` are project facts the SERVER publishes on every
`GET …/plans` response, computed over all of the project's plans whatever `status`,
`cr` or `track` filter the request carried. `status` passes both through unchanged;
no client filters rows or recomputes either value.

### `plans[]` row schema (the §S6 base row)

The minimal default projection is `cr,wave,status,activeCycleId` (AXI principle 2 —
minimal schema; `--fields` ADDS columns such as `activeCycleLabel`, `mergeCommit`,
never replaces the base). Rows are uniform (same scalar-only key set) so the list
round-trips as a TOON table.

| Row field        | Meaning |
|------------------|---------|
| `cr`             | The plan's CR id. |
| `wave`           | The plan's wave. |
| `status`         | The plan lifecycle status — always `open`, because `status` reads only the open plans. |
| `activeCycleId`  | The id of the plan's single `status:"active"` cycle (the active cycle), or `null` when none is active. |

The single active cycle is the `status:"active"` cycle carried by the plan. Its
identity is flattened onto the row as the active-cycle id column (`activeCycleId`)
and, in the extended projection, the active-cycle **label** column
(`activeCycleLabel` — the human-readable name), because a TOON table cell cannot hold
a nested dict.

## Terminal states (all exit 0)

`status` has THREE definitive reachable states (AXI principle 5 — never an ambiguous
blank), all `ok:true`, `warnings:[]`, exit 0, told apart by `count` and `filed`:

| State | `plans` | `count` | `filed` | `lastClosedCr` | `help[]` |
|---|---|---|---|---|---|
| **Work in flight** | the open plans | > 0 | > 0 | as published | `cycle-activate <id>`, then with a cycle active `register … --cycle <its id>` and `cycle-done <its id>`; with none, `plans` and `register … --role ORCHESTRATOR` |
| **None open** | `[]` | 0 | > 0 | as published (`null` on an aborted-only board) | `next`, then `plan-file --cr <cr> --cycle <label>`, then `queue` and `release-propose` |
| **Never filed** | `[]` | 0 | 0 | `null` | `plan-file --cr <cr> --cycle <label>`, then `queue` and `release-propose` |

1. **Work in flight** — at least one plan is open: its rows are `plans[]`.
2. **None open** — plans have been filed, but none is open (every one closed or
   aborted). The `help[]` points at `next` to find the next CR, then `plan-file`.
3. **Never filed** — a REACHABLE server holding no plan at all. The `help[]` points
   at `plan-file` to file the first plan.

`filed` — not `lastClosedCr` — is the signal that separates "none open" from
"never filed": a board whose only plans were aborted has `lastClosedCr: null`
(nothing ever closed) yet `filed > 0`, so it is "none open". Neither empty state
carries a `status-unavailable` warning — each is a definitive empty state, not an
outage.

A fourth exit path, **Unavailable (tolerant degrade)**, is reached when the plans
read fails (server unreachable / non-ok). See below.

## Tolerant-degrade shape (`status-unavailable`)

When the plans fetch fails, `status` does NOT error out. It emits a DEFINITIVE
unavailable data-state and exits 0, so a session-start hook can render "board
unavailable" and continue, never fail (CR-CRU-035 §S1):

- `ok: true` — a definitive DATA-state (AXI principle 5), never a command failure.
- `warnings[]` carries a structured `{code:"status-unavailable", detail:"…"}` entry
  (AXI principle 6 — structured, on stdout). Its presence is the signal that
  distinguishes this state from the reachable "none open" and "never filed" empty
  states.
- `plans: []`, `lastClosedCr: null`, `count: 0`, `filed: null` — an EMPTY board,
  never fabricated or stale rows. `filed` is `null`, not `0`: the board could not be
  read, so the number of plans is unknown.
- `help[]` carries a CONCRETE next-step naming the Crucible server (e.g. "check the
  Crucible server is running / reachable at <base>") — AXI principle 9. A board that
  answered busy was reached, so it is never said to be checked: the one line is
  "the board was busy and kept nothing: send this again in a moment".
- exit code `0`. No traceback, no hang: the underlying fetch is bounded by a short
  `timeout=` (never the default unbounded socket wait).

A hook that receives `ok:true` together with a `status-unavailable` warning renders
"board unavailable" and moves on — it never fails on it.

## What every answer names next

Every answer of every client says in `help[]` what its caller is likely to need
next, as commands of that client that run as they stand. Starting from the home
view (a client called with nothing) and following them, a caller reaches every
command the client has. One module decides it for the seven clients,
`_crucible_next.py`, on every envelope as it is assembled:

- **The chain.** Each command's answer adds at most two lines beyond its own
  help: the next thing likely to be needed, then the next. The home view opens a
  few doors by the state it finds (above); an agent is led from `register` to its
  checks and tiers, its run read back and the end of its work; an orchestrator to
  the queue, the release, a CR and its plan, and with a cycle active to the
  cycle's end, a cycle added or skipped, a pause, the gate and the CR's close; a
  reader to the runs, the history, the landings and the indices. Rare commands
  (`cr-void`, `plan-backfill`, `release-remove`, `abort`) stand where someone who
  may need them is, with the words that say when; never on the home view. A
  client adds only the commands it alone has (`add_next_steps`), each after a
  success where it is likely next, never after a verb the scratch of a project
  without its toolchain always refuses: mvn's `compile`, rust's `clippy` and
  arduino's `compile` after `check`; rust's `workspace-clippy` after `lint`;
  eda's `drc` after `check` and `scope` after `integration`; the containers up
  after `e2e`; rust's `smoke-test` after `clippy`, `workspace-regression` after
  `regression`, and `regression-ingest` after both.
  `cycle-done` with a later cycle still to run adds none: what follows it is
  that cycle. The last one names the gate, with the call's own `--agent`.
- **What the answer holds is filled in**: its agent, its active or pending cycle,
  session, CR, release, plan and run. What it does not hold stays a placeholder
  (`<id>`). A value that is not one plain word is quoted for a shell, in one way
  for every line (`shell_word`, `shell_option`), and one that begins with a dash
  is given as `--agent=-lead`, so the line runs as it stands.
- **A line names every option its verb needs**: those its parser requires, what
  the board needs that the parser does not (`plan-file --cycle-kind red-green`,
  `activity --cr <cr>`), and `--agent` wherever the verb takes one, the call's
  own. A read (`status`, `queue`, `next`, `plans`, `history`, `runs`, `run`,
  `landings`, `activity`, `release-notes`, and `goal` alone or with `--id`)
  answers without a caller's id on every client, and its line names none; the
  home view takes its caller at the top level. The
  home view of a folder with no `.env` names `project-create --project-dir <dir>
  --name <name> --token <token> --agent <id> --write-env`; a `project-create`
  that wrote no `.env` offers the same call, its values as given, with
  `--write-env`, before `register`.
- **Whose command it is.** An orchestrator's command (`cycle-done`, `cr-close`,
  `plan-file` and their like) in the answer to an agent of another role names
  `--agent` with `WORKFLOW_ORCHESTRATOR`, or `<orchestrator>` where it is not
  set, and says it is the orchestrator's. The role is what the call or its reads
  already hold: `--role`, the run's own read of its agent, the caller's session.
  Whoever calls an orchestrator's verb, or reports a plan's `quota`, acts as the
  orchestrator: its answer names the caller's own id, and no further request is
  made for it. So does a caller the board holds no role for. `goal` with
  `--promise`, `--under` or `--withdraw` is the orchestrator's write; without
  them it is a read.
- **A goal is found where one is named**, and nowhere else: the queue's answer
  names `goal` when any of its CRs names a goal; `cr-plan` that declared a goal
  nobody registered names `goal --id <goal> --promise "<words>" --agent <id>`,
  its registering, known by one bounded read after the write that is no part
  of the call (lost or refused, the answer is the same without the line); a
  listing with goals nobody registered names the registering of its first.
  Each is one line more than the same answer in a project without goals.
- **A tier only where it runs.** `unit`, `integration`, `module`, `e2e` and `bdd`
  are offered only where the project declares a target for them (read as the
  tier's run reads it, with no request); `scope`'s answer, refused or not, names
  every tier in one line, so each is still found.
- **Words stay words.** A line of prose that begins with a verb ("check the
  Crucible server is running …") is never completed as a command.
- **No address.** No `help[]` line and no `error` tells its caller to call a server
  address (`GET /api/v2/…`). A line of the board's own help that does is said as
  the client command that does it (`POST /api/v2/sessions/start` becomes
  `session-start --agent <id> --role <role>`), or left out; an `error` that
  carries the board's whole answer (`HTTP 409: {…}`) carries its words. The
  server's own answers keep their addresses for those who call it.
- **A refusal** (`ok` false, nothing filed) gains no line of the chain: it says
  what puts it right, in its own help and the board's, said as commands. Left
  with none, it names one line that is true: `project-create …` when the board
  does not know the project, else the read that shows the state it was refused
  on (`plans — the open plans`, or `queue — …` for a filed CR's verbs), else the
  verb's own `--help`. A run that was filed and failed its tests is no refusal:
  its chain stays, and a gate that ran and failed keeps it less `cr-close`. A
  run the board did not file is one, whether its tests passed or failed: it
  names no run read, next tier, gate, `cycle-done` or `status`.
- **What helps after a failure** is decided in one place (`after_a_failure`),
  from what the transport saw of the call's requests:
  - the board was never reached: "check the Crucible server is running /
    reachable", the only answer that says so;
  - the board was busy (503): one line, "the board was busy and kept nothing:
    send this again in a moment";
  - the board refused (4xx) with no help of its own: a read, or the verb's
    `--help`;
  - the call was sent and its answer lost (`resend: check`): first the read that
    shows whether it was stored, its ids filled in. A session verb names the home
    view, `--agent <id>`. `plan-file` and the cycle verbs name `plans`;
    `cr-close` and `milestone` `landings`; `release-start` `history`;
    `project-meta` itself; `goal` `goal --id <goal>`; a run `runs --cycle
    <id>`. No command shows an
    `orchestrator-event`, a `release-propose` or a `gate-report` stored: their
    first line says so and names the project's page.
  A board that was not reached gains no chain.
- **A run refused for want of its cycle** names the call again with
  `--cycle <the active cycle>`, then `register --agent <id> --role <role> --cycle
  <the active cycle>`.
- **Short:** no answer names the command just called with the same arguments, and
  `--fields` that narrowed `help` away gains none.

### A refused answer says whether to send again

Every `ok:false` envelope carries `resend` right after `error` (after `events`
when it has no `error`); `--format json` carries it too. The plain stderr line
keeps its form, and its `error=` is the envelope's `error`: the board's words,
none of its addresses or its help. Every refusal of every verb carries `error`,
never empty: the board's words, or the client's own reason as its plain line
says it. The word is worked out in one place, `resend_word`
(`_crucible_axi.py`), from what the transport saw of each request the command
made (`http_request`), never from the words of `error`: `no` for a wrong call, a
refusal of the client's own, a 4xx, or a run or gate filed; `yes` for a board
never reached, busy (503), or a read that got no answer; `check` once a write was
sent and its answer lost, or a write was stored and a later call failed. A
heartbeat is harmless, and the caller's session read is no part of the command.
The table and its limits are the contract's:
[`docs/CONTRACT-dispatcher-and-crucible.md` §6](../docs/CONTRACT-dispatcher-and-crucible.md).
Where a run's tests ran and the filing failed with `yes`, the answer names
`auto-ingest --agent <id> --reports <folder>` when the run left its reports in a
folder: file those; where it names none, run the command again, since nothing was
filed. Writes have no time bound.

### The caller's session: the report that is due, and silence

A call that names an agent (`--agent`) reads what the board holds of that
agent's session, before the verb's own first request: a report or a run is a
sign of life to the board, and would hide the silence before it. One module
does it for the seven clients, `_crucible_caller.py`.

- **What is read, and when.** All the reads of one call wait 5 s at most.
  - `GET /api/v2/projects/<key>/sessions?newestOf=<agentId>`: the agent's newest
    session (its status, `lastSeen`, latest state and spend), 2.5 s at most.
  - `GET /api/v2/projects`: the project's `liveness.tombstoneAfterMs`, only for an
    open session that is no orchestrator's and has been silent a second or more.
  - `GET /api/v2/agents?project=<key>`: the agent's registered role, only when
    the board confirmed no open session, `session-start` will be printed, and the
    call gave no `--role`. Failing, or holding no role, the line keeps
    `--role <role>` and is still offered.

  No read for the session verbs, `quota`, `orchestrator-event`, an
  orchestrator's own calls, `--fields` that leave out `help` and `warnings`, or
  a call the parser refused. `--format json` prints the same. **A read that
  fails, is slow or can't be parsed changes nothing:** not the outcome, the exit
  code, the `error` or any other line, and nothing is said about it.
- **The report that is due** is offered as the first of the two lines a chain
  adds, with the caller's ids:
  - after `register`, `test`, `check` and `pre-merge-gate`: `session-start
    --agent <id> --role <role>` when the board confirms no open session (none,
    or the newest one ended); `session-state --session <id> --agent <id> --state
    working` when one is open, or taken for lost (the report brings it back);
  - after `unregister`: `session-end --session <id> --agent <id> --end-state done`
    for an open session only;
  - when the board can't say: neither. `session-start` is never offered to an
    agent whose session is open.

  The session commands name the next report: `session-start` the state and the
  spend; `session-state --state working` the spend and `blocked`; `blocked`
  `working`; `session-spend` the state and the end; `session-end` `unregister`.
  The session's lines carry its `--agent` while the answer holds it, so the end
  names `unregister` with its id.
- **The warning of silence.** An open session that is no orchestrator's (by its
  role or its actor: the board never takes one for lost), silent for at least
  half the project's `tombstoneAfterMs` (300 s unless the project set its own),
  adds one entry to `warnings[]`:

  ```text
  {code: session-silent, detail: "silent for 170 s; the board takes the session
   for lost after 300 s: session-state --session <id> --state working"}
  ```

  Past the whole time: `silent for 420 s, so the board took the session for lost;
  session-state --session <id> --state working brings it back`. Silence is
  counted on the board's clock, never the client's: the `Date` of its answer to
  the session read against `lastSeen`. A board that gives no time warns of
  nothing. A refusal warns too, when the read was made. A gate over several
  suites warns once, itself: it takes no suite's warning of silence. Never on the answers of `session-state`,
  `session-spend` and `session-end`: they have just reported.
- **The dispatcher's variable.** `CRUCIBLE_SESSION_WRITER=dispatcher` says a
  dispatcher reports the session: no answer of any verb, the home view and
  refusals included, names `session-start`, `session-state`, `session-spend` or
  `session-end`, and none warns of silence; no read is made for a hint. Any
  other value, or none, is as without it. Runs, their ingest,
  `orchestrator-event` and `quota` are untouched.
- **The home view given an id**, `<client> --agent <id>`, answers the home view
  with one object more, `caller`, and its `help[]` begins with the report that
  is due:

  | Key | Holds |
  |---|---|
  | `agentId` | the id given |
  | `session` | `{id, status, role}` of the newest session; `null` when the board holds none; `"unknown"` when it can't say |
  | `state`, `message` | the state last reported, and its message |
  | `spend` | `{tokens, costUsd}`: the board's tokens object as it is, and the cost |
  | `silentFor` | the seconds since the session's last sign of life, on the board's clock: the time in its answer (`Date`, whole seconds) less `lastSeen`, never below 0; `null` when the board gave no time |

  Under the variable it still reads, for `caller`. The home view without an id
  is as it was.

## `--format {toon,json}` — JSON for programs

`status` and its alias `plans` accept `--format {toon,json}` in all seven clients.

- `--format toon` is the default, and is the TOON-AXI envelope documented above.
- `--format json` writes the SAME envelope as ONE JSON object on stdout: every key the
  `axi` object carries (`verb`, `ok`, `tier`, `plans`, `lastClosedCr`, `count`,
  `filed`, `help`, `context`, `warnings`) with the same values, unwrapped — there is
  no `axi` key.
- This holds on every exit path: the three reachable states and the unavailable
  degrade, whose signal a program reads as the `warnings[].code` value
  `status-unavailable`. Exit codes and the stderr line are the same in both formats.
- Any other value is refused by argument parsing.
- The no-argument dashboard does not take the flag; it always writes TOON.

`queue` accepts the same flag in all seven clients: `--format json` writes its
envelope (`queue`, `crMerged`, `count`, `help`, `context`, `warnings`) as one
unwrapped JSON object, with `--fields`/`--full` selecting the same columns as in TOON.

`queue --fields` also offers a CR's declared facts: `goal`, `corrects` and
`correctedBy` (the CR ids space-separated), `acs`, `acsMet` and `lateSpecEdits`. Each
reads null when undeclared, and a count of 0 reads 0. `acsMet` is the CR's latest
plan's count, null until that plan's own VERIFY reports one, so after an aborted plan
it reads null until the plan filed after it is verified; a CR with no plan reads the
count of the VERIFY that named it alone. They are not among the default columns, and
`--full` does not add them. A `cr-close` given `--late-spec-edits <n>` states
`lateSpecEdits` in its envelope; one not given it states nothing.

`cr-plan --cr <cr>` with any of `--goal`, `--corrects`, `--acs`, `--withdraw` and
`--points`, and none of `--release`, `--wave` and `--title`, declares on a filed CR
by its name alone: it sends exactly those, with no question asked, and a CR the board
does not hold is refused with the board's error and help. A CR of a shipped release
takes a goal, corrections and ACs, and nothing else; a change to its release, wave,
title or points is refused with the board's error and help. A `--corrects` naming no
CR is refused with exit 2 before anything is sent.

A work-in-flight read with `--format json`:

```json
{
  "verb": "status",
  "ok": true,
  "tier": "none",
  "plans": [
    {"cr": "CR-ABC-012", "wave": "3", "status": "open", "activeCycleId": 42}
  ],
  "lastClosedCr": "CR-ABC-011",
  "count": 1,
  "filed": 12,
  "help": ["cycle-activate <id>",
           "register --agent <agentId> --role <role> --cycle 42 — an agent bound to the active cycle",
           "cycle-done 42 — the orchestrator, when its work is done"],
  "context": {"projectKey": "00000000-0000-7000-8000-000000000000"},
  "warnings": []
}
```

## Agent identity and role (CR-CRU-044 §S4, renamed by CR-CRU-059 §S0)

The `context.agentId` this envelope reports — and the `--agent` value every client's
`register` verb takes — is a **free-form identifier**. It carries no structure the
system reads: it is a label for humans and for joining rows together, nothing more.

The **`--role` flag declares the agent's role**, and that stored declaration is what
classifies the agent everywhere (the dashboard's agent rail, the role filters, the
run attribution). The role is never inferred from the agentId's shape.

- `--role` is **required** on `register` across all seven `*-crucible.py` clients (bun,
  python, rust, mvn, arduino, go, eda) — the whole fleet — and is constrained
  to the enumeration
  `RED | GREEN | FIX | VERIFY | ORCHESTRATOR | report`. Omitting it, or passing a value
  outside the enumeration, fails argument parsing with a non-zero exit and the accepted
  values listed — no registration is sent.
- Use `--role report` for a registration that is not exercising a TDD role.
- RED/GREEN/VERIFY/FIX are **roles** (what the agent is doing), not phases (the scope
  it acts in). CR-CRU-059 §S0 renamed the field fleet-wide as a CLEAN BREAK: there is
  no legacy alias and no dual-key handling on the wire.
- Naming conventions such as `<agent-type>-<project>` or
  `CR-<PROJ>-NNN-<cycle>-<ROLE>` remain useful as **habits for readability only**. They
  are not load-bearing: an agentId ending in `-GREEN` registered with `--role RED`
  classifies as **RED**, because the declaration beats the label.

## The identity source is an enumeration (CR-CRU-059 §S1)

Alongside `--agent` and `--role`, a registration may declare WHERE the agent's identity
came from, via the optional **`--source`** flag (sent on the wire as
`identity.source`). It is constrained — client-side by argparse and server-side at the
route boundary — to exactly four members:

`claude-md | package-json | git-repo | manual`

- A `source` **outside that enumeration is refused by the server** with HTTP `409`,
  `ok:false`, and a `help[]` naming both the received value and the accepted set.
  **Nothing is stored** — no agent row is created by a rejected registration, and a
  rejected heartbeat never overwrites the previously stored value. The refusal covers
  unknown strings, the empty string, and non-string types alike.
- An **absent** `source` stays legal: the field is **optional** and this contract does
  NOT require it. Clients omit it on some paths, and omitting it is always preferable
  to inventing a value.
- `--source` defaults to `claude-md` across the fleet. `displayName` and `repoPath`,
  the sibling `identity` fields, are free-form and unaffected by this enumeration.

## The agent identity is declared, never fabricated (CR-CRU-044 §S5)

An agent identity is **declared with `--agent` or the verb FAILS**. There is no
fallback and no default anywhere in the fleet.

- The gate/milestone verbs (`gate-run`, `gate-report`, `milestone`, and `cr-close`,
  which seals a `cr-merged` milestone) hard-stop when no `--agent` is given: `ok:false`,
  a non-zero exit, and an `agent-identity-required` warning naming `--agent` as how to
  supply it. **Nothing is posted** from that path, so no phantom can reach the agent rail.
- **`$WORKFLOW_ROLE` does not supply an identity.** It carries the track lane
  (`mainline` | `track-n`) and is reported as `context.track`; an agent named after a
  lane is the same category error as one named after the script's filename.
- The resolution lives once, in `clients/_crucible_axi.py` (`require_agent_id`), and
  every client delegates to it — the per-client `_agent_id()` helpers are thin wrappers,
  not independent copies.

## The cycle binding is declared at registration (CR-CRU-056 §S1/§S2)

Attachment to a cycle is a **registration binding**, declared with `--cycle` on
`register`, never resolved by a client at ingest time. The server validates the binding
when the registration is made, and STAMPS that cycle onto every run the bound agent
ingests.

- A TDD-role registration — `--role` one of `RED | GREEN | FIX | VERIFY` — **requires
  `--cycle <id>`, bound to an ACTIVE cycle of an open plan**. Registering such a role
  with no binding is refused: `ok:false`, HTTP `409`, and a `help[]` naming `--cycle` as
  how to supply it. No agent row is created.
- `--role ORCHESTRATOR` and `--role report` **may register unbound** — they do not
  execute a cycle, so they carry no cycle binding and their ingests are not stamped.
- An INVALID binding is refused with a `409` whose message names the ACTUAL state —
  an unknown cycle id, a cycle still `pending`, a cycle already `done`, or a cycle whose
  plan is closed. The state is read from the server, never guessed by the client.
- A bound agent's ingests are **server-stamped to its registered cycle**, even when
  another plan's cycle is simultaneously active. The client sends no resolved cycle of
  its own; an explicit per-ingest `context.cycleId` remains available for the unbound
  roles.

## The session verbs' envelope

`session-start`, `session-state`, `session-spend` and `session-end` report an agent's
session to the board, one report each. Their envelope adds two fields to the top-level
ones above:

```
axi:
  verb: session-start | session-state | session-spend | session-end
  ok: <bool>
  session: <string>
  changed: <bool>
  help[]
  context: { projectKey, agentId? }
  warnings[]
```

| Field     | Meaning |
|-----------|---------|
| `session` | The id of the session the board reported on: the new session's id on `session-start`. |
| `changed` | Whether the report changed the session, as the board says. |

- A report the session report schema (`crucible-session-report.schema.json`) refuses
  sends nothing: `ok:false`, an `error` naming the field, `help[]` naming
  `<verb> --help`, exit 2.
- A report the board refuses, or never answers, is `ok:false` with the board's `error`
  and a `help[]` naming client commands: a board line that names its address is said
  as the command that does it, or left out (see "What every answer names next"),
  exit 1.
- `session-start --dispatched-by <id>` sends `dispatchedBy`, who dispatched the
  session, by its agent id on the board (such as `mainline`): the id a message's
  orchestrator reads as, `WORKFLOW_ORCHESTRATOR`. The board takes any text and
  checks none; an empty or blank one is refused with exit 2.
- `session-start --plan <name>` sends `plan`, the provider plan the session uses,
  exactly as given, by the name the plan's `quota` reports give it. Not given, the
  session's plan is its provider's only plan, or unknown. An empty or blank one is
  refused with exit 2.

## The quota envelope

`quota --agent <id> --provider <provider> --plan <plan> --window <name>
--used-percent <n> --resets-at <ms>` reports one window of a provider plan;
`quota --agent <id> --report <file|->` reports one window or several, as the JSON
object the session report schema describes under `quota`: `version`, `provider`,
`plan` and `windows`, each window `{name, usedPercent, resetsAt}`. Either way it
sends one `POST /api/v2/quota` holding `projectKey`, `agentId`, `provider`, `plan`
and `windows`, in the order given, and nothing else: no registration, no heartbeat.
Its envelope adds one field to the top-level ones above:

```
axi:
  verb: quota
  ok: <bool>
  changed: <bool>
  help[]
  context: { projectKey, agentId? }
  warnings[]
```

| Field     | Meaning |
|-----------|---------|
| `changed` | Whether the report changed the board, as the board says. |

- A report missing `--agent`, or one the schema refuses (a text empty or only
  blanks, no window, a window without a name or a name given twice, a share used
  below 0 or not a finite number, a reset that is not a whole number of 0 or more,
  a field the report does not take, a wrong `version`) sends nothing: `ok:false`,
  an `error` naming the flag or the field, `help[]` naming `quota --help`, exit 2.
  A share used above 100 is sent as given.
- A report the board refuses, or never answers, is `ok:false` with the board's
  `error` and a `help[]` naming client commands, never the board's address,
  exit 1.

## The orchestrator-event envelope

`orchestrator-event --agent <id> --type <type> --text <text> [--cycle <id>]
[--cr <cr>] [--at <ms>]` records one orchestrator's event, as one
`POST /api/v2/orchestrator-events`. `--agent` is the reporter's agent id on the
board (such as `mainline`), the same id `--dispatched-by` names, sent as
`reporter`; the board takes any text and checks none. Its envelope adds two fields to the top-level
ones above, as TOON or, with `--format json`, as one JSON object:

```
axi:
  verb: orchestrator-event
  ok: <bool>
  changed: <bool>
  id: <int>
  help[]
  context: { projectKey }
  warnings[]
```

| Field     | Meaning |
|-----------|---------|
| `changed` | Whether the event changed the board, as the board says. |
| `id`      | The id the board gave the event. |

- An event missing `--agent`, `--type` or `--text`, with one of them blank, or with a
  `--cycle` or `--at` that is not a whole number sends nothing: `ok:false`, an `error`
  naming the flag, `help[]` naming `orchestrator-event --help`, exit 2.
- An event the board refuses, or never answers, is `ok:false` with the board's
  `error` and a `help[]` naming client commands, never the board's address,
  exit 1.

## The activity envelope

`activity --cr <cr> | --release <r> [--wave <w>] [--by role|harness|provider|model]
[--full] [--format toon|json]` reads the indices of one scope and its spend, as one
`GET /api/v2/projects/<key>/analytics/activity` carrying the scope and the grouping
as `cr`, `release`, `wave` and `by`. It is a read: it posts nothing, takes no
`--agent`, and reads the same whether a cycle is active or not. Its envelope carries
the board's read under the board's own names, every figure as the board gave it, as
TOON or, with `--format json`, as one JSON object:

```
axi:
  verb: activity
  ok: <bool>
  scope: { cr } | { release, wave? }
  crs[]: <cr>
  merged[]: <cr>
  indices:
    acsDelivered:       { met, approved, restsOn, of, leftOut[] }
    firstPassYield:     { firstPass, restsOn, of, leftOut[] }
    repairRate:         { repaired, restsOn, of }
    spendPerAcceptedAc: { acceptedAcs, tokensPerAc, costsPerAc[], unpriced,
                          parts: { build, check, rework, outside: { tokensPerAc, costsPerAc[], unpriced } },
                          costsPerPoint[], pointsLeftOut[], restsOn, of, leftOut[] }
    eventsPerCr:        { byType: { <type>: <n> }, perCr: { <type>: <n> }, restsOn, of }
    pointsAgainstAcs:   { rows[]{cr,points,acs}, restsOn, of }
    workByGoal:         { byGoal: { <goal>: <n> }, noGoal, restsOn, of }
  spend: { sessions, tokens, costs[], unpriced,
           parts: { build, check, rework, outside: { sessions, tokens, costs[], unpriced } } }
  by: role | harness | provider | model            # with --by
  groups[]: { key, sessions, tokens, costs[], unpriced, tokensPerAc, costsPerAc[], perAcUnpriced }   # with --by
  totalCount: <int>
  help[]
  context: { projectKey, agentId?, cycleId? }
  warnings[]
```

| Field | Meaning |
|-------|---------|
| `scope` | The scope read, as the board names it. |
| `crs`, `merged` | The scope's CRs, in the queue's order, a voided or superseded CR left out; and those of them that merged. |
| `indices` | The seven indices. Each gives `restsOn`, how many of the scope's CRs it rests on, of `of`, how many it could; `leftOut` lists the CRs left out for want of an input. |
| `spend` | The scope's sessions, tokens, costs and unpriced sessions, whole and by part: `build`, `check` (VERIFY), `rework` (fix) and `outside` any cycle. |
| `groups` | The spend by the `--by` field, one row per value; `key: null` is a session that never reported it, apart from the word `unknown`. Its `sessions`, `tokens`, `costs` and `unpriced` are all the scope's work; its `tokensPerAc`, `costsPerAc` and `perAcUnpriced` count only the sessions of the merged CRs `spendPerAcceptedAc` rests on, so across the groups they add up to that index's own. |
| `totalCount` | How many CRs the scope holds, whatever the per-CR lists show. |

- **A cost** is `{source, notional, usd}`: `source` is `board` (the board's own price)
  or `harness` (the figure the harness reported, the board having none). `notional`
  is `true` for a plan's list price, `false` for a billed cost and for every harness
  figure, and `null` when nobody said how the session is billed: unknown, never
  billed. A list of costs holds one per kind, never added together.
- **An unknown figure is `null`, never 0:** `met`, `approved`, `firstPass`,
  `acceptedAcs`, `tokensPerAc`, `tokens`, a row's `points` and `acs`, and a cost's
  `notional`. Over a scope that holds no CR, `repaired`, `byType` and `noGoal` are
  `null` too. A 0 the board gives reads 0. A cost per AC or per point that is
  unknown is `[]`.
- **Unpriced sessions under a cost per AC:** `unpriced` on `spendPerAcceptedAc` and
  on each of its parts, and `perAcUnpriced` on each group, count the sessions with
  no price among those the cost beside it is summed over.
- **A part with no session** under `spendPerAcceptedAc`, ACs having been accepted,
  is none, not unknown: `tokensPerAc` 0, `costsPerAc` `[]`, `unpriced` 0.
- **`pointsLeftOut`** names the CRs `spendPerAcceptedAc` rests on that declare no
  points; `costsPerPoint` is `[]` while it names any.
- **The per-CR lists**, `crs`, `merged`, each `leftOut`, `pointsLeftOut` and the
  rows of `pointsAgainstAcs`, keep the board's first `roadmap_list_rows` entries unless
  `--full`. The figures, `restsOn`, `of` and the spend are never cut.
- No scope, `--wave` without `--release`, `--cr` beside `--release` or `--wave`, a
  `--by` not one of the four, or an empty value sends nothing: `ok:false`, an `error`
  naming the flag, exit 2.
- A read the board refuses (a CR it does not hold, a release or wave no CR was
  planned into), or never answers, is `ok:false` with the board's `error` and a
  `help[]`, the board's own when it sent one, exit 1.

## The goal envelope

A goal is the word a CR's `goal` names. `goal` keeps what it means: its *promise*,
in one sentence, and *what belongs under it*.

- `goal [--fields <a,b>] [--full] [--format toon|json]` lists the project's goals,
  as one `GET /api/v2/projects/<key>/goals`: `goals[N]{id,promise,under,withdrawn}`
  in the order first registered (`--fields author,at` adds columns after them,
  `--full` adds both), `undescribed[]`, the goals CRs name that nobody
  registered, and `count`. A project with none of either says so in `help`, never
  by an error.
- `goal --id <goal>` reads one whole, as one `GET …/goals/<id>`: `goal` (`id`,
  `promise`, `under`, `withdrawn`, `author`, `at`) and `journal[]`, every change as
  it left the goal, with its author and time, newest last. A goal only a CR names
  reads with its id alone and an empty journal.
- `goal --id <goal> --promise "<words>" [--under "<words>"] --agent <id>`
  registers or changes one; `--under` alone changes what belongs under a
  registered one. `goal --id <goal> --withdraw --agent <id>` withdraws it: it
  stays on its CRs and reads `withdrawn: true`; registered again, it stands again.
  Each is one `POST …/goals` (`{agentId, goal, promise?, under?}` or `{agentId,
  goal, withdraw: true}`), the orchestrator's, under its own registered id. Its
  answer adds `changed` (false when sent again as it stands) and the goal as the
  board holds it; its plain line is `goal: ok=True goal=<id> changed=<bool>`.

A read takes no `--agent` and posts nothing. The texts go as given, in UTF-8, a
leading dash too (`--promise=-5% …`).

- A write without `--agent`, `--withdraw` beside a text, or a text or
  `--withdraw` without `--id` sends nothing: `ok:false`, an `error` naming the flag,
  `resend: no`, exit 2.
- What the board refuses (a promise over 200 characters or of two lines, what
  belongs under it over 400, an empty one, an id over 100, a first registration
  with no promise, a goal never registered withdrawn, a caller that is no
  orchestrator of the project, a goal unknown to a read) is `ok:false` with the
  board's `error` word for word, exit 1; never cut or checked here.
- A write whose answer was lost is `resend: check`, and its first help line is
  `goal --id <goal>`, the read that shows whether it was stored.

## Bounded fetch

`status`'s one read, `GET …/plans?status=open`, is bounded by a short `timeout=` on
the underlying `urlopen` call across all seven clients, so an unreachable or slow
server fails fast and `status` returns promptly regardless of server state — it can
never hang a session-start hook.

## Versioning

This contract is versioned so Model-B's generated hook can pin what it renders. Bump
the VERSION above on any change to the envelope shape, the row schema, the terminal
states, or the tolerant-degrade shape. Additive `--fields` columns do not change the
base contract and do not require a version bump.

- **3.6.0** — additive: the `goal` envelope, and the lines that lead to it.
- **3.5.0** — additive: the `activity` envelope.
- **3.4.0** — additive: `session-start --plan`, and the `quota` envelope.
- **3.3.0** — additive: `session-start --dispatched-by`, and the `orchestrator-event`
  envelope.
- **3.2.0** — additive: the session verbs' envelope.
- **3.1.0** — additive: `queue` accepts `--format json`.
- **3.0.0 (CR-CRU-150)** — a BREAKING change to the rows a consumer gets: `plans[]`
  is now the open plans only (the work in flight, read with `GET …/plans?status=open`),
  no longer every plan the project has filed, and `count` counts those rows. Added:
  the top-level `filed` (every plan ever filed, whatever its status; `null` in the
  unavailable degrade), a `help[]` per state (work in flight / none open / never
  filed, told apart by `filed`), and `--format {toon,json}`. `queue` (with
  `cr-plan --full`) is the read for every CR and plan.

- **2.0.0 (CR-CRU-059)** — a MAJOR bump, because §S0's classification-flag rename to
  `--role` is a CLEAN BREAK with no alias: a hook pinned to 1.x that shells the retired
  1.x flag on `register` no longer parses. The additive §S1 `--source` enumeration
  section rode along in the same release.
- **1.1.0 (CR-CRU-056)** — additive: documented the registration cycle binding.
