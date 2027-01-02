# Changelog

All notable changes to Crucible — the `@anthill-tec/crucible-server` npm package and the
`crucible-axi` PyPI package, which are released together under one version — are recorded here.

The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the
project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each release's section is
also the body of its [GitHub Release](https://github.com/anthill-tec/crucible/releases).
Releases before 0.3.0 are described only on GitHub Releases.

## [Unreleased]

### Upgrading

- **Re-run the install after upgrading:** the clients load two new shared modules, `_crucible_next.py` and
  `_crucible_caller.py`, which only the install lays down beside them.

### Fixed

- **Every command can be found from the answers of others** (CR-CRU-343). An agent learns what to do next from each
  answer's `help[]` alone, but 17 of a client's 55 commands were named by no answer, and `register` named only `test`.
  - Every answer now adds at most two lines naming what its caller likely needs next. Starting from the home view
    (a client called with nothing) and following them reaches every command of every client. The home view opens a
    few doors by the state it finds, and each of them opens the next.
  - What an answer holds is filled in: its agent, cycle, session, CR, release, plan and run. A value that is not one
    plain word is quoted for a shell in one way for every line, and one that begins with a dash is given as
    `--agent=-lead`.
  - Every line names every option its verb needs, so it runs as it stands: those its parser requires, what the
    board needs (`plan-file --cycle-kind red-green`, `activity --cr <cr>`), and `--agent` wherever the verb takes
    one, the call's own. From a folder with no `.env`, the home view names `project-create --project-dir <dir>
    --name <name> --token <token> --agent <id> --write-env`; a `project-create` that wrote no `.env` offers the same
    call with `--write-env` first.
  - An orchestrator's command (`cycle-done`, `cr-close`, `plan-file` and their like) offered to an agent of another
    role names `--agent` with `WORKFLOW_ORCHESTRATOR`, or `<orchestrator>`, and says it is the orchestrator's.
    Whoever calls an orchestrator's verb gets its own id.
  - `unit`, `integration`, `module`, `e2e` and `bdd` are offered only where the project declares their target;
    `scope`'s answer names every tier. A line of words that begins with a verb is never completed as a command
    (rust's `check the Crucible server …`). Maven's `compile` with no agent answers with an envelope.
  - A refused answer (nothing filed) gains none of those lines: it names what puts it right, in its own words and
    the board's. Left with nothing, it names `project-create` for a project the board does not know, else the read
    that shows the state it was refused on (`plans`, `queue`), else its own `--help`. A run filed that failed its
    tests keeps its next steps; a gate that failed offers no `cr-close`. `cycle-done` with a cycle still to run
    offers no gate; the last one does, with the caller's own `--agent`. A cycle added is a fix (`--kind fix`).
  - No `help[]` line or `error` a client prints tells its caller to call a server address. A board line that does is
    said as the client command that does it (`session-start`, `register`, `cycle-activate`, `cycle-add`,
    `cr-close`, `project-create`), or left out. The server's own answers keep their addresses.
  - Only an answer whose board was never reached says to check that the Crucible server is running. A busy board's
    says "the board was busy and kept nothing: send this again in a moment"; a refusal with no help of the board's
    names a read or the verb's `--help`; a write whose answer was lost names first the read that shows whether it
    was stored (the home view for a session, `plans`, `landings`, `history`, `project-meta`, `runs --cycle <id>`),
    or says that no command shows it (`orchestrator-event`, `release-propose`, `gate-report`) and names the
    project's page. A run refused for want of its cycle names the call again with the active cycle's `--cycle`,
    then `register` with its role and that cycle.
  - The plain stderr line of a refusal holds the board's words, none of its addresses or its help: its `error=` is
    the envelope's `error`. A refused `stop` and `gate-run` carry `error` in their envelope too.
  - The rules and the table live in one module for the seven clients, `clients/_crucible_next.py`; a client adds only
    the commands it alone has.
- **An agent is told which session report is due, and when it has gone quiet** (CR-CRU-343). A call that names
  an agent first reads the agent's newest session from the board (5 s at most in all; a read that fails changes
  nothing).
  - After `register`, `test`, `check` and `pre-merge-gate`, the first added `help[]` line is the report that is due:
    `session-start` when the board confirms no open session, `session-state … --state working` when one is open.
    `unregister` names `session-end` only for an open session. `session-start` is never offered to an agent whose
    session is open, nor when the board can't say. The session commands name the next report in turn.
  - An open session silent for half the project's `tombstoneAfterMs` (300 s by default), and no orchestrator's,
    gains one `session-silent` warning naming the `session-state` command that puts it right; past the whole time,
    that the board took it for lost and the same command brings it back. The silence is counted on the board's
    clock, the `Date` of its answer against `lastSeen`, never the client's; a board that gives no time warns of
    nothing. A gate over several suites warns once.
  - `<client> --agent <id>` with no command answers the home view with `caller`: the session (or `null`, or
    `unknown`), its state and message, its spend and `silentFor`.
  - With `CRUCIBLE_SESSION_WRITER=dispatcher`, no answer names a session command or warns of silence: the
    dispatcher reports the session.
  - The read lives in `clients/_crucible_caller.py`. Rust's `smoke-test` now follows `clippy`, and eda's `scope`
    follows `integration`, so every command is still reached.
- **A refused answer says whether to send it again** (CR-CRU-343). Every `ok:false` envelope of every verb, on all
  seven clients, carries `resend` beside `error`; an accepted one carries none, and `error`, the exit and the plain
  stderr line keep their form.
  - `yes` when the board was never reached, answered busy (503), or a read got no answer; `no` for a wrong call, a
    refusal of the client's own, a 4xx, or a run or gate that was filed; `check` when a write was sent and its answer
    lost (timed out, cut, no JSON, another 5xx), or a write was stored and a later call failed. The word comes from
    what the transport saw, never from the words of `error`. A heartbeat is harmless, and the caller's session read
    never counts. The table is the contract's, `docs/CONTRACT-dispatcher-and-crucible.md` §6.
  - A run whose tests ran and whose filing got `yes` names `auto-ingest --agent <id> --reports <folder>` where it
    left its reports in a folder (bun, mvn, arduino).
  - A client's refusal for a project with no key in its `.env` is now an `ok:false` envelope with its words, not a
    bare line on stderr. Maven's `auto-ingest` with no reports now answers with an envelope.
  - `cycle-add`, `cycle-done` and `milestone` refused by the board carry the board's words in `error`; a `milestone`
    the board refused is no longer said to be unreachable. eda's compile record that the board refused carries its
    words too.
  - Every refusal now carries `error`, never empty. Gained it: `cr-close` (no open plan, several, or the board's
    refusal, whose help is now `cycle-done <id>` of the cycle still open, else `plans`), `checkpoint`, `abort` and
    `cycle-add` (no open plan, or several), `cycle-activate` and `cycle-done` (a cycle in no open plan),
    `gate-run` and `gate-respond` (refused by the tool), `next` (an unreadable roadmap, several live tracks) and
    `unregister`.
  - A run the board did not file (refused, busy, lost, never reached), whether its tests passed or failed, names
    only what puts it right: no `run <event>`, next tier, gate, `cycle-done` or `status`; an unknown project, the
    one `project-create` line.
  - A project's `.env` is written whole in one step, so a call reading it at the same moment never finds it half
    written.
  - The lines that offer `abort` (after `checkpoint`, `stop`, and in the board's lane refusal) and `cycle-skip` name
    `--reason`, `--cause` and `--spec-ref`, which the command requires, so they run as they stand.
  - Writes keep having no time bound: a board that takes a write and never answers holds the client.
- **A click the page gives itself right after a pull of the Timeline is no longer lost** (CR-CRU-338). A pull still
  swallows the click its own release makes.
- **The Timeline tab keeps up with now, draws older CRs far out, and keeps its lists and marks off its words**
  (CR-CRU-338). A tab left open now says at each moment what a freshly opened tab says. When an agent's time to be
  lost comes, the page asks the board once, for the stretch about now and the scope's extent, and the board's answer
  decides: an agent still at work stays running, and a read that fails ends nobody. Between those moments nothing is
  read. A fitted scope stays fitted: it follows now while its records reach now, and stands at their extent once they
  don't. Far out, a CR is drawn as a whole by all its records (runs,
  cycles and state changes too, not its sessions alone), so a CR built before sessions were kept is one shape per role
  that ran for it, of unknown cost; a shape's card sums its states. A lane stands while something of it is on show or it
  has a session in the scope picked, and a lane with no session says `cost unknown`. The CR, wave and release lists
  open over the chart, below the bar, and no longer move or cover the summary. A state's mark moves aside from a word
  of the chart, within its lane.

### Added

- **The Timeline tab shows who handed work to whom** (CR-CRU-338). An arrow goes from whoever started an agent, reported
  back or sent a message to whoever received it: a start orange and solid, a report blue and dashed, a message purple and
  dotted. Arrows of one kind between the same two lanes that stand less than 14 px apart are one arrow with its number;
  both ways, it has a head and a number at each end. A click on it zooms until they part. Messages with other projects
  stand on lanes of their own, under the orchestrators; more than two fold into one lane, which opens with a click. A
  project of this board links to its Timeline. Two switches, `agent links` (off at first) and `other projects` (on at
  first), follow `events`. The timeline's answer gives each message what it answers and when it was answered. The store
  moves to schema version 37 on its first start, by itself; the step adds an index and changes no row.
- **Every mark on the Timeline has a card** (CR-CRU-338). Resting the pointer on a mark, or reaching it by the keyboard,
  opens a card that says who, when and how it ended, in the project's zone. It stands within the chart and never over its
  mark.
- **The Timeline draws events as icons** (CR-CRU-338). Each kind of event and gate has its own icon, on one line above
  its lane. Icons too close to tell apart are one icon with their number, the most pressing shown. A click pins its card.
- **The Timeline's address can be kept and sent** (CR-CRU-338). It names the CR, wave, release or stretch on show, and
  opens the tab on it again.
- **A run or a cycle opens from the Timeline** (CR-CRU-338). A click opens Runs or Workflow at it, and **← timeline**
  there goes back to the chart as it was left.
- **The Timeline tab has an orange line** (CR-CRU-338). It follows the pointer over the chart, and stands at now
  otherwise. Its handle, under the line on the axis, puts it where it is dragged, on a whole second, ten seconds, minute,
  quarter hour or hour of the project's clock, whichever is the smallest step the zoom can show. The left and right keys
  move it one such step, Home and End take it to the view's edges, and Escape or a click on the handle lets it go. Its
  label says the time and what had been spent by then, each kind of cost apart. For a CR it also says what each lane was
  doing; for a wave or a release, which CRs were at work and with which roles. A row under the chart shows the line's day,
  hour and minute, and moves it: an arrow at each, a calendar for the day, an hour or a minute typed. A moment off the
  screen brings the view to it.
- **A project registers what its goals mean** (CR-CRU-344). The board keeps each goal a CR names with its promise, in
  one sentence, and what belongs under it: registered, changed and withdrawn by the orchestrator, read by anyone, each
  change journalled whole with its author and time. A withdrawn goal stays on its CRs, said withdrawn; registered again, it
  stands again. The same registration sent again changes nothing and says so. A promise holds up to 200 characters,
  what belongs under it up to 400; longer, empty or of two lines is refused, never cut. A CR is never refused for its goal.
  The store moves to schema version 38 on its first start, by itself; the step adds two tables.
- **Every client keeps a project's goals with `goal`** (CR-CRU-344). Alone it lists them, and the goals CRs name that
  nobody registered; `--id` reads one with its journal; `--promise` and `--under` register or change one, `--withdraw`
  withdraws it, with `--agent`. The queue names `goal` where a CR names a goal, and `cr-plan --goal` for a goal nobody
  registered names its registering; a project without goals sees none of it. The clients' contract is 3.6.0.
- **A goal on the page says what it means** (CR-CRU-344). Wherever a goal is named, in the Roadmap's table and in *Work
  by goal* on the Indices tab, it is a button underlined with dots. Its title is its promise. A click, Enter, Space or a
  tap opens its card beside it: the promise, what belongs under it, and how much of the release on show serves it
  (`1.1.0: 7 CRs, 47 points, 21 merged`). Escape, a click elsewhere or leaving the tab closes it. A goal nobody
  registered says *no summary for this goal*, and a withdrawn one says *withdrawn*. The page reads the goals once, and
  again when the queue changes.

### Changed

- **The project panel folds by itself on the Timeline** (CR-CRU-338). The choice made there is kept apart from the other
  tabs', which stand as they were left.
- **The Timeline keeps its bars in sight while its lanes scroll** (CR-CRU-338). The scope bar, the switches, the axis,
  the orange line's row and the slider stay in the window; only the lanes scroll, their labels with them, by the wheel
  over the labels or by their own scroll bar. A mark the keyboard walks to on a lane out of sight comes into sight above
  the axis. The orange line's handle stands between the lanes and the axis's words. The line's label gives the spend the
  chart draws at its moment, `~` between two reports, and no line of it begins with a dot.
- **The dashboard no longer loads the daisyUI stylesheet** (CR-CRU-346). The page used none of its components, and took
  only its text colour and its scrollbar colour from it, which the dashboard's own stylesheet now sets. The board looks
  exactly as before and loads two fewer stylesheets, and the package no longer ships them.
- **A quiet orchestrator is no longer reported as lost, and a message is no longer called a run** (CR-CRU-342). An
  orchestrator with an open session, whether its role or its session's actor makes it one, reads `stale` however long it
  is silent, and still counts among the agents online; its unfinished runs are closed for silence as before. An agent's
  idle line now names its last run by that run's own outcome and age, never by whatever the agent said since. The store
  moves to schema version 36 on its first start, by itself. After the upgrade an agent's `last run …` stays empty until
  its next run.
- **An agent's card says what it does not know, and cuts no word** (CR-CRU-342). Each fact the board lacks is named,
  such as `model unknown` or `spend unknown`, never a bare "unknown". Beside the name the card says when the agent was
  last heard, or how long it has been quiet or not heard. While a run streams it reads `running 212 of 415`. Opened, the
  card also shows what the session said last and the agent's whole running time. Lengths of time read `40s`, `12m` or
  `9h 59m`. When the card is narrow, the model goes first, then the time, and a line breaks only between its parts.

## [1.0.1] - 2026-12-19

### Upgrading

- **Re-run the install after upgrading,** as the README's
  [Upgrade](https://github.com/anthill-tec/crucible/blob/master/README.md#upgrade) section shows. Only the install lays
  down the clients' new `release-gate` and `release-remove` behaviour, and the new client limit
  `release_gate_wait_ms`. The board's store stays at schema version 26, and no migration runs.

### Fixed

- **A release gate waits out a long no-mistakes step** (CR-CRU-330, CR-CRU-331).
  - `release-gate` used to start its no-mistakes run with no `--wait`, so no-mistakes' 8-minute default applied. It
    read the "wait elapsed" answer as a failure and recorded `stopped` with no stages, although the run went on.
  - Now every `axi run` and `axi respond` call passes `--wait`. On a refusal the gate reads `axi status`, and while
    the run is still going it reattaches and keeps waiting.
  - The total wait is bounded by the client limit `release_gate_wait_ms` (2 hours by default), kept in whole
    milliseconds. Once it is spent with the run still going, the gate answers `ok: false` with outcome `running`.
    Its record lists the stages reached, and nothing is brought home. Running `release-gate` again reattaches the
    same run and keeps the findings it had already recorded.
  - A refusal's record also lists the stages the run reached.
- **A started release keeps its start date** in its History row once a gate or verification run is filed
  (CR-CRU-330).
- **`release-remove` keeps a release's only shipped record** (CR-CRU-322). The board refuses to remove a shipped record
  when no other shipped record carries its label: 409 with `code: only-shipped-record`, and nothing is removed. So
  only a duplicate can be removed, and the client gives no `--user-approved` retry after this refusal.

### Added

- **`release-remove` lists and removes a release's proposal** (CR-CRU-330). The proposals read carries each record's
  `id`, and the verb lists a label's records marked `shipped` or `proposal`. A proposal is removed by its id, with
  deletion allowed and `--user-approved`, so a release start can be rolled back and the release proposed again.

## [1.0.0] - 2026-12-18

### Upgrading

- **Re-run the install after upgrading.** Upgrade as the README's
  [Upgrade](https://github.com/anthill-tec/crucible/blob/master/README.md#upgrade) section shows. Only the install
  lays down the clients' new verbs (`scope`, `release-start`, `release-gate`, `release-remove`) and the declaration
  schema at version 14.
- **The board's store stays at schema version 26.** No migration runs, and a 0.5.0 store opens as it is.
- **`queue-file` is gone.** Declare the queue on the board with `cr-plan`, `cr-depends` and `wave-sequence`. Model B
  orchestrators that still call `queue-file` must switch.
- **`cr-close` accepts a CR's passing scoped gate** (`pre-merge-gate --scope`). A full gate is no longer required for
  every CR; the full gate belongs to the release (`release-gate`) and CI.

### Added

- **A shipped CR's lost landing can be recorded from its merge** (CR-CRU-309).
  - `milestone --type cr-merged --cr <id> --label <id> --commit <merge>`, on every client, resolves the commit in
    git to its full sha and posts it with `mergedAt`, the merge's committer date in epoch seconds. A commit git
    cannot resolve is refused and nothing is posted; a board refusal is relayed with its error and help.
  - The board stores a `cr-merged` milestone carrying `mergedAt`, read back on the milestones read at its merge date,
    and `landings` shows it beside the closed plans, marked `recovered`. It refuses it (409, nothing stored) for a
    CR whose landing it already holds, as a closed plan with a merge or a `cr-merged` record, and for a CR no stored
    release names; a closed CR's missing marker, posted from its plan's own merge commit as `cr-close`'s help names,
    is stored. A malformed `mergedAt` or a missing `label` is refused 400. The marker `cr-close` posts is unchanged.

- **A release gate reviews the whole release against the last one** (CR-CRU-310).
  - `release-gate --release X.Y.Z --agent <id>`, on every client, runs no-mistakes on the release branch against
    the git-flow production branch, with push, PR and CI always skipped. It is refused before anything runs off the
    release branch, when origin's production tip lacks the newest release tag, and without a usable no-mistakes
    (1.106.1 or newer) or its remote.
  - It drives the run to its end and never aborts it. Findings on documentation (`*.md`, `docs/**`, `CHANGELOG*`)
    are fixed; others are ignored, then approved, and each is recorded once in `stopped` with its step.
  - After the run, `axi sync --recover` brings the fix commits onto the local release branch, listed in `fixes`.
    Nothing is pushed.
  - Run again, it resumes: an active run is reattached, and a finished run's preserved commits are recovered before
    a new run starts.
  - The envelope carries `release`, `branch`, `base`, `baseTag`, `run`, `outcome`, `steps`, `fixes` and `stopped`.
    It is `ok: true` and exit 0 only when nothing stopped and the outcome is `passed`; otherwise `ok: false`, exit
    1, with a help saying that a stopping finding the user rules on becomes a release-fix CR, and to re-run
    `release-gate` once it lands.

- **The release gate runs the release's own checks, then its full gate** (CR-CRU-311).
  - **When they run.** Once no-mistakes passes and its fixes are home, `release-gate` runs two more stages.
  - **Stage 7, `release-checks`.**
    - It first requires a dated `## [X.Y.Z] - YYYY-MM-DD` section, with notes, in `CHANGELOG.md` as committed.
    - It then runs the project's declared `[release] check` from `crucible.toml`, with `{release}` replaced by the
      label and no shell. A non-zero exit stops the gate, showing the command's output.
    - A project that declares no check passes on the CHANGELOG alone, and the gate says so.
  - **Stage 8, `verification`.**
    - It runs one full `pre-merge-gate --release X.Y.Z` through the same client, never scoped. Every suite is filed
      under the release.
    - No separate `regression --release` runs.
  - **The envelope.** Each stage that ran is listed in `steps` after no-mistakes' steps, as `{step, status,
    detail}`. A stop names its stage and what failed. `ok: true` now means every stage passed.
  - **`scripts/release.sh check X.Y.Z`** checks, in one place:
    - the dated release notes;
    - `package.json` as committed stating X.Y.Z. Otherwise it names `scripts/release.sh set-version X.Y.Z`; a committed
      `package.json` that is empty, not JSON, or has no version is refused by name;
    - an empty `gitflow.prefix.versiontag`;
    - every `crucible-axi` command in the `<!-- install-guide:… -->` sections of the README as committed, parsed by the
      CLI's own parser and never run.

    It runs only on a release or hotfix branch and writes nothing. `finish` makes the same checks after aligning
    `package.json`. Crucible's own `crucible.toml` declares it as the release check.

- **Crucible's release driver runs the release gate, and `finish` needs it passed** (CR-CRU-313).
  - `scripts/release.sh gate X.Y.Z --agent <id>` runs `release-gate` on the release branch through the bun client.
  - `release-gate --release X.Y.Z --status`, on every client, reads the last gate run's outcome from the board and
    runs nothing. Each gate record now carries the commit it was filed on (`head`).
  - `scripts/release.sh finish` on a release branch is refused, before it writes anything, unless the last release
    gate passed on the branch's `HEAD`; a board it cannot read refuses too. A hotfix finish has no gate guard.
  - RELEASING.md and the RUNBOOK describe the gate in the release sequence.

- **The board records a release gate and shows its stages** (CR-CRU-312).
  - **The record.** A new reserved milestone type, `release-gate`, posted to `POST /api/v2/milestones` with the
    release's `label` and a `releaseGate` object: `gateRun`, `base`, `baseTag`, `noMistakesRun`, `outcome`
    (`running`, `passed` or `stopped`), `stages` (the eight stages reached, in order, each with its status and
    duration; push, PR and CI are never listed), `fixes` and `stopped`. It is validated whole: an ill-formed record is
    refused with 400 and a help naming the shape, and a label the board holds no release for with 404. Nothing is
    stored in either case. A project can no longer declare `release-gate` as its own milestone type.
  - **The client files it as it goes.** `release-gate`, on every client, posts a full snapshot after each
    no-mistakes answer, after `release-checks`, as `verification` starts and at the end, all under one `gateRun` per
    invocation. It keeps no-mistakes' step durations and times stages 7 and 8 itself. A filing the board refuses, or
    cannot be reached for, is a `release-gate-not-filed` warning in the envelope; the gate's outcome never changes.
  - **The History.** A release's workflow shows its release gate: the newest run in full (its stages with status
    and duration, the base, then up to 5 fixes and 5 stopping findings, each with "and N more"), then each earlier
    run as one line (its outcome, the stage that stopped it, and its day). A release with a release-gate record
    counts as filed, and never reads "no gate recorded".
  - **The roadmap.** The focused release shows a one-line chip of its newest run: `gate: passed`,
    `gate: stopped at <stage>` or `gate: <stage> running`. It reads only that release's records, through a new
    `label` filter on `GET /api/v2/projects/<key>/milestones` (`?type=release-gate&label=X.Y.Z`); an empty `label`
    narrows nothing.

- **A client says what a change would select, without running it** (CR-CRU-303). Seeing a scoped gate's
  `scopeSelection` used to cost a gate run.
  - `scope [--project-dir DIR]`, on every client, answers what `pre-merge-gate --scope`
    would select for the current change. It runs no test, lint, check or unit-check, files nothing and sends the
    board no request, so it needs no `--agent` and no cycle.
  - It takes the flags its client's gate uses to locate the project: maven's `scope` also takes `--maven-dir`, and
    bun's takes `--package-dir`, so each reads the same declared suites the gate reads with the same flag.
  - Its envelope (verb `scope`, `ok: true`, exit 0) carries the gate's own `scopeSelection`, built by the same
    selection path from the same table and change. Its `help` names `pre-merge-gate --scope`.
  - It is refused with the gate's own `error` and `help` wherever a `--scope` gate is refused before it runs: no
    `[gate.scope]` table, an invalid one, a map naming a suite the project cannot run, or an unreadable graph.
  - On the go, rust and maven clients it reads the gate's own dependency graph and states the gate's `units` (and
    maven's `upstream`). Go and rust decide `ranWhole` by the gate's own listing (`go list`/`go test -list`, `cargo
    nextest list`), factored into one function the gate and `scope` share, so they may compile to list tests. Maven
    learns that a narrowed suite runs whole only by running it, so its `scope` states no `ranWhole` and instead warns
    once per narrowed suite, `{code: "ran-whole-undecided", detail}`, the detail naming the suite.

- **A stray release record can be removed through the client** (CR-CRU-316). A label could gain a record it should
  never have had, such as a second `1.0.0`, and the only way to remove it was a raw `DELETE /api/v2/events/<id>`,
  which never checked that the event was a release.
  - `DELETE /api/v2/projects/<key>/releases/<id>` removes one release record (a delivered release or a proposal) of
    the project. It is gated exactly as run deletion is: the project's `allowRunDeletion` (403) and the body's
    `userApproved: true` (409). Any other id is refused with 404 and nothing is removed. The answer names the
    `removed` record.
  - `GET …/releases`: each record carries `id`, its event id.
  - `release-remove --label <version> [--id <id>] [--user-approved]`, on every client. Without `--id` it lists the
    label's records and removes nothing. An `--id` that is not one of them is refused before anything is sent.

- **A release is recorded as started once its branch is cut** (CR-CRU-305). Nothing recorded that a release had
  begun, so a cut release read "not started" until its first run was filed under it.
  - `POST /api/v2/projects/<key>/release-proposals/<label>/start`, body `{agentId, commit}`, writes the start on the
    release's own proposal record: `startedAt` (epoch seconds, set by the board) and `startCommit`, never `commit`,
    so a started release stays a proposal. The first start answers `changed: true` with `release: {label,
    startedAt, startCommit}`; a repeat answers `changed: false` with the start already held. A shipped label is
    refused with 409 (checked first), an unproposed one with 404 and a `release-propose` help; nothing is stored on
    a refusal or a repeat. A re-proposal carries the start onto its new record, and the ship keeps it.
  - `GET …/release-proposals` and `GET …/history` carry `startedAt` and `startCommit` on a started release; both
    are absent on one never started.
  - `release-start --label <X> [--commit <sha>]`, on every client. `--commit` defaults to the project's HEAD. A
    refusal is relayed `ok: false` with the board's `error` and `help`, exit 1.
  - `scripts/release.sh start X.Y.Z` runs `git flow release start X.Y.Z`, then records the start at the new branch's
    HEAD. A git flow failure records nothing; a refused record leaves the branch and exits non-zero. RELEASING.md's
    "Cutting a release" uses it, and the RUNBOOK's "Starting a release" documents the verb, the route and the reads.
  - **History:** a started release with nothing filed under it reads `release workflow · started <MM-DD>`, never
    "not started". A row with runs filed reads as before.
  - **The roadmap:** a started proposal's gate carries `data-started="<YYYY-MM-DD>"` and a `started <MM-DD>` span
    (`roadmap-gate-started`) beside its target date.
  - Both days are the board's UTC release day, and a release never started reads as before in both places.

### Changed

- **A CR closes on its passing scoped gate** (CR-CRU-317). `cr-close` used to refuse a CR whose only gate result was
  a scoped one ("a scoped gate counts only after a full one"), so every CR paid for a full gate. The full gate is now
  the release's.
  - A passing `pre-merge-gate --scope` on the CR's cycle closes it. A `--suites` re-run of the suites a gate failed
    still counts after it, but is never enough on its own.
  - From the first full or `--scope` gate on, every suite any gate ran counts its latest result, so a red suite is
    never forgotten by a later gate that did not run it.
  - No gate records a red suite the project no longer declares. The refusal's help used to offer a full gate for
    it, which could never clear it. It now names the suite as no longer declared and offers `--accept-failing-gate`
    with a reason, after the `--suites` re-run of the red suites still declared. A red whole-suite entry ("the whole
    `<stack>` suite this gate ran") is still offered the full gate re-run, which records it again.
  - A CR with no gate result is refused with "has no recorded pre-merge-gate result", and the help names the
    `--scope` gate first, then the full one, saying the full gate is the release's, then `--accept-failing-gate`.
  - `cr-close --help`, on every client, and the RUNBOOK say so.

- **The board derives a release's CRs** (CR-CRU-315). A release's CR list had two sources: the board's own records,
  which `history` and `release-notes` read, and a hand-typed `milestone --type release --crs …` copy stored on the
  release record, which the Roadmap read. They diverged: a release shipped without `--crs` showed "0 CRs" on the
  Roadmap. Now one list, built once in the store, serves every read. It holds the CRs assigned to the release (by
  their queue entry or the declaration journal) that were merged and closed, in queue order, then the CRs a stored
  list names that have no merged plan anywhere (pre-board history).
  - `GET …/releases`: each delivered record's `crs` is the derived list, always present. `superseded` and `void`
    list the assigned CRs with that status, and `storedCrs` shows a record's own stored list when its set differs.
  - `GET …/history`: a shipped release's completed CRs are the derived list; its other assigned CRs count as pending.
  - `POST /api/v2/milestones`, type `release`: a `crs` in the body is never stored. It is compared with the derived
    list, and a difference answers `ok: true` with a `crs-differ` warning and `crsDiffer: {onlyInCall, onlyOnBoard}`.
    The lossy-replay refusal (CR-CRU-129) is removed, since no post writes a list.
  - `--repair-provenance` writes only the `releasedAt` and `packages` it carries, never `crs`. An empty `crs` no
    longer blocks a date correction.
  - Every client's `milestone` relays the `crs-differ` warning in its envelope's `warnings` and on stderr as
    `milestone: warning — <detail>`, and exits 0. The client's relay of the lossy-replay refusal is removed with it.
  - `release.sh` still passes its tag-range `--crs`, now as the cross-check, so a ceremony shows any difference.
    Its help, every client's `milestone --crs` and `release-propose` help, the board's milestone and cut-release
    hints, and the RUNBOOK say that the board derives the list.
- **The shared client module is back under its 9,120-line ceiling** (CR-CRU-308). The gate's composition over a
  project's declared suites (the sibling-client dispatch, the declared-suite enumeration, `run_gate_suites` and its
  helpers, and the scoped-gate refusals) moves out of `clients/_crucible_axi.py` into a new sibling module,
  `clients/_crucible_gate.py`, loaded and re-exported like the others, so every name stays reachable as
  `_axi().<name>`. `gate_regression` and the gate's per-suite results stay in the core. The installer lays the new
  module down with the fleet. The core drops from 9,399 to 8,631 lines. No client's behaviour, output or envelope
  changes.

- **A run refused for carrying no cycle is documented** (CR-CRU-306). Since 0.4.0 a run whose agent is bound to no
  cycle, with no `--cycle` and no `--release`, is refused (`unattributed-run-refused`) while the project has an
  active cycle, and a board that does not answer lets it go ahead. Every client's `--cycle` help on the verbs that
  file a run now says so, and the RUNBOOK's
  [Agent liveness and cycle bindings](docs/RUNBOOK.md#agent-liveness-and-cycle-bindings) names the three ways
  through. The refusal itself is unchanged.

### Fixed

- **`cr-close --commit <ref name>` records the sha the ref named, so its `cr-merged` repost is stored**
  (CR-CRU-320). A non-hex ref (`develop`) is resolved in git to its full sha, which the plan records and the
  `cr-merged` post and the repost `help[]` line both carry; a hex commit is recorded exactly as given, as before,
  unless it is also the name of a branch or tag (`cafe`), which is resolved to the sha it names. A ref git cannot
  resolve is refused, naming it, after the gate verdict and before anything is closed or posted; the re-run its
  `help[]` offers carries `--accept-failing-gate "<reason>"` when the close was given that flag. The
  refusal's never-reached "cannot run a scoped gate" wording is removed (overrides CR-CRU-317 §S5).
- **A python whole-suite run imports only the project's own tests** (CR-CRU-319). A unittest run with no start dir
  stated (`regression`, `test` with no `--tests`, the gate's whole suite) in a project with no `tests/` directory no
  longer reaches another `tests` package on the inherited path: it runs nothing and reports `no-tests-discovered`.
- **A usage refusal answers in the format asked for** (CR-CRU-307). A usage error on any client's verb that takes
  `--format`, with `--format json` anywhere among the verb's options (also `--format=json`, or an abbreviation of
  `--format` the verb accepts), now prints its `ok: false` envelope as one JSON object, the same plain object
  `--format json` prints elsewhere, with the same fields as the TOON one. Without it, with a `--format` value that
  is itself invalid, with it only after a `--`, or at the top level, which takes no `--format`, the refusal stays
  TOON. The exit status stays 2.
- **A provenance repair that matches no recorded release is refused** (CR-CRU-314). `milestone --type release
  --repair-provenance` found the release to correct only by its exact commit, and a repair that matched none (no
  `--commit`, or one the label does not hold) went through as an ordinary release post: it inserted a second record
  for the label beside the original. The board now answers such a repair `409` and writes nothing. Its `error` names
  the label and the commits it holds (`release <label> repair refused: no recorded release of <label> has commit
  <commit>; it holds <c1>, <c2>`), `heldCommits` lists them in record order, and `help` gives the form that names one
  (`milestone --type release --label <label> --repair-provenance --commit <sha> …`). Every client reports it as a
  refused repair: one `milestone: REFUSED to repair …` line, an envelope with `refused: true`, `recorded: false` and
  the warning `repair-unmatched`, and exit status 3, which the release ceremony counts as "REFUSED (nothing
  written)". A repair whose commit matches a recorded release, and an ordinary release post, behave as before. The
  `--repair-provenance` help and the RUNBOOK say that a repair names its release by `--commit`. Records already
  duplicated are left as they are.
- **The velocity day view draws the last seven days** (CR-CRU-302). The Project band's Velocity card drew one day
  bar per day since the release started, so a release past about 75 days left its bars no width and the day view
  showed only the dashed line. It now draws the last seven days, today included, or every day of a younger release.
  The bars' scale is the greater of 1, the release's rate and the drawn days' points, so the dashed line, still the
  release's rate since it started, always sits within the chart. The meta line names the drawn span
  (`last 7 days · 12/03 … 12/09 · dashed = the release's rate · today counts`) and the bars' accessible label says
  `… merged per day over the last 7 days`. The figure, the covers line, the week view, the phone foot strip, the
  release band and the forecast read as before.
- **The forecast of a shipped release answers how it shipped** (CR-CRU-301). `GET …/analytics/forecast` used to
  simulate a shipped release from the moment it was read, so a release with nothing left forecast "today" on every
  read. A release the board records as shipped now answers `status: "shipped"` with `deliveredAt`, its ship date in
  epoch seconds: the earliest `deliveredAt` among the label's delivered records. Against a declared target it adds
  `outcome` (`ahead`, `on-time` or `behind`) and `outcomeDays`, by UTC calendar day: whole days, never negative, `0`
  for `on-time`. It carries no `p50Ts`, `p80Ts` or `scheduleHealth`, and it reads the same on any later day. Its
  `remainingPoints` and `unpointed` are read as of the ship, from the CRs that were in the release then and not
  merged by then, so a CR planned into it after it shipped changes neither. An unshipped release forecasts as before. The release's target is now read from the first record for the label that
  carries one, so a duplicate record without a target no longer hides it, from the forecast or from the burndown's
  target line. The board reads a shipped release the same way: its burndown, chart and thumbnail, ends at the ship
  date, with no "today" marker and no P50/P80 band, and keeps its target line. The roadmap's release band, the
  analytics pane's forecast card and the chart's caption name the ship day and the outcome against the target day,
  with the days it was off (`shipped 12-06 · 1 day ahead of 12-07`), or say that no target was declared. One
  formatter in `app-logic.mjs`, `shippedOutcomeText`, builds that line for all three. An unshipped release draws and
  reads as before.
- **The declaration schema names bun's default stream codec** (CR-CRU-300). Schema version 14 gives bun's
  `stream.codec` the default `crucible-events`, the codec the shipped Vitest and Playwright reporters write, and no
  longer requires it. It is still any codec the board lists under `codecs.stream`. `bun-crucible.py` reads a
  `crucible.targets` `stream` entry that has no `codec` key as that default, taken from the schema it ships beside;
  a board that does not list it refuses the entry as taking the schema's default. A stated codec is checked against
  the board as before, and a blank or `null` one is still refused. The clients manifest's
  `declaration_schema.version` moves to 14 with the schema.
- **Each client's `regression` and `pre-merge-gate` keep a full log.** rust `regression`, and the rust, Maven and
  arduino `pre-merge-gate`, now take `--log`, so every client's `test`, `regression` and `pre-merge-gate` accept it.
  A gate's log used to hold only its own whole-suite regression. It now holds the gate's whole run, in the order
  the gate ran it: its check stage where it has one (eda's check and drc among them), lint, unit-check, Maven's
  `docker-up`, each declared suite, a suite dispatched to another client included, or the whole-suite regression.
  Each stage's output is headed by a line naming the stage, and a gate that stops at a stage leaves its log up to
  and including that stage. Without `--log`, a gate runs as before.
- **A python tier verb runs the suites its `[targets]` entries declare** (CR-CRU-299). With no `--start-dir`,
  `unit`, `module`, `integration`, `e2e` and `bdd` run their tier's `[targets."<tier>"]` entries, each under its
  own framework, start dir and pattern, filed under the verb's tier, with no coverage. They used to refuse with
  `tier-run-undeclared` even when the project declared the tier. Several labelled entries run in the order
  `crucible.toml` declares them and answer in one envelope with a `suites` row per entry, in the gate's row shape;
  it is not ok when any entry fails.
  An entry at fault gets the gate's own refusal. A stated `--start-dir` still wins, and `--runner` or `--pattern`
  without it is a usage error. With nothing declared, the refusal's help names both the entry and the flags.

### Removed

- **`queue-file` is retired; the board holds the queue** (CR-CRU-321). The verb is gone from every client, so
  `queue-file` is now refused as an unknown verb, and `docs/changes/README.md` is deleted. The queue, its waves,
  order and dependencies are declared on the board with `cr-plan`, `cr-depends` and `wave-sequence`. A `next` hold
  on a voided or superseded dependency now names `cr-depends` and `wave-sequence` instead of the README.

## [0.5.0] - 2026-12-06

### Upgrading

- **Re-run the install after upgrading.** Upgrade as the README's
  [Upgrade](https://github.com/anthill-tec/crucible/blob/master/README.md#upgrade) section shows. Upgrading the
  package alone leaves the 0.4.0 client fleet in place: only the install lays down what 0.5.0 adds, the eda client,
  three new shared modules, the shipped `crucible.toml`'s `[hermetic]` table, the declaration schema at version 13
  and the `crucible-gate` wheel. The RUNBOOK's "Upgrading TO 0.5.0" section lists them.
- **The board's store moves from schema version 25 to 26 on its first start, by itself.** The
  migration clears each agent's binding to a cycle that has finished (done, or in a plan that is closed
  or aborted); a binding to a failed cycle of an open plan is kept. No table or column changes, and no
  run, plan or milestone record is touched. Before migrating, the server writes its usual recovery
  point beside the store, `<store>.pre-upgrade-<epoch>`. A 0.4.0 server refuses a version-26 store and
  touches nothing, so going back to 0.4.0 means restoring that recovery point.
- **A second CR's plan on a lane is now refused.** The board used to accept a plan for a CR while
  another CR's plan was open in the same wave; it now answers HTTP 409 with `code: in-flight` and
  stores nothing. A Solo project (its queue declares at most one track) has one lane; a multi-track
  project's lanes are its tracks, and a plan with no track is on the Mainline lane. Model B's
  orchestrators act on `code: in-flight`: close or abort the CR the refusal names (`openCr`), then
  file again. Plans already open on a board are left as they are.
- **A gate whose only run fails now answers `ok: false`.** A `pre-merge-gate` on a project that
  declares no suites runs one whole-suite regression, and that run's envelope is the gate's answer.
  When that run fails, the gate now answers `ok: false` with a `gate-suite-failed` warning, in every
  client, as a gate that composes declared suites already did. Its exit and its help are unchanged.
  A stack file that reads the gate's exit sees no difference; one that reads `ok` now sees the
  failure. A lone run that is filed with no counts now also answers `ok: false`, with a
  `gate-suite-unreported` warning, while its exit stays 0.
- **Stack files that run some tier verbs must declare the tier.** rust `e2e` now runs only with `[profile.e2e]`
  declared, and `e2e --profile` is now a usage error (exit 2). Maven `e2e` needs a declared profile, and `module`
  needs `--module` or a declared profile. Without one, each answers `tier-run-undeclared`. A rust, Maven or arduino
  tier run that selects no test is now refused with `tier-selection-empty`. See Changed.

### Added

- **A pre-merge gate can be scoped to the suites a change affects.** A project may declare a `[gate.scope]` table in
  its `crucible.toml`: `suites` maps each declared suite name to the path globs that affect it, `full` lists globs
  that force the full gate, `ignore` lists globs of paths that affect no suite (`docs/**`, `**/*.md`), and `base` is
  the git ref a change is measured from (default `develop`). Globs are git-style and anchored at the repository root:
  `*.md` matches top-level files only, and `**/*.md` every markdown file. An absolute glob (`/src/**`) or one ending
  in `/` (`docs/`) could never match a path, and is refused as malformed, naming it. A `full` glob wins over
  `ignore`. A change is every path that differs between the working tree and the merge base of `base` and `HEAD`,
  plus the untracked files git does not ignore. Every client's `pre-merge-gate` takes `--scope`: the gate then runs
  only the suites the change selects, each on its own as its declared target rather than the stack's whole suite,
  filed under its own tier and without coverage, and records itself as `scope: scoped`. A changed path matching a
  `full` glob, a changed path that matches no suite and no `ignore` glob, or a change with no path outside `ignore`
  runs the full gate instead. A `--scope` gate's envelope and milestone carry `scopeSelection`,
  `{scope, reason, base, changedPaths, suites, full, unmapped}`: `reason` is null when scoped, and when the gate
  runs in full it is `full-glob` (a path matched a `full` glob), `unmapped` (a path matched no suite and no `ignore`
  glob), `all-ignored` (every changed path matched an `ignore` glob) or `no-narrowable-suite` (below);
  `changedPaths` is the count of changed paths, `suites` each selected suite with the globs that selected it, `full`
  the matched `full` globs and `unmapped` the unmapped paths, which a `full-glob` answer lists too. `--scope` is refused before anything runs or posts beside `--suites` or `--release`
  (a release gate runs in full), with no `[gate.scope]` table, with an invalid one, with a map naming a suite the
  project does not declare or declares excluded, on a board whose `/api/health` does not state that it records a
  gate's scope, and when git cannot be run. Without `--scope` the gate runs in full exactly as before; when the
  project declares the table it also carries `wouldScope`, the same object `--scope` would have stated, and no
  `scopeSelection`. When the change cannot be measured (git cannot be run, say), it states no `wouldScope` and says
  why on stderr. The board stores both on the gate milestone and names them in `/api/health`'s `milestones.gate`.
  The RUNBOOK's new "Scoped gates — `[gate.scope]` and `--scope`" section describes it.
- **A python project declares its gate's suites.** One `[targets."<tier>"]` or `[targets."<tier>/<label>"]` entry
  each, naming `framework = "unittest"` or `"pytest"`, a `start_dir` and optionally a `pattern`. Its
  `pre-merge-gate` composes them, each run alone under its own runner and its key's tier, `e2e` excluded, and
  `--suites` and `--scope` select among them. A python project that declares none keeps its one whole-suite gate.
  An entry with no `start_dir`, a `start_dir` that is a file, a blank `pattern`, a framework no stack runs or a key
  that is no `<tier>[/<label>]` is refused before anything runs, naming the entry; an entry naming another stack's
  framework, or none, is skipped. The RUNBOOK's new "Python declared suites" section describes it.
- **A scoped rust, Maven or go gate runs only the units a change reaches, with no map needed.** On these three
  stacks `pre-merge-gate --scope` places each changed path in the unit (crate, module or package) that holds it, and
  runs each selected suite narrowed to those units and every unit depending on them. With no `[gate.scope]` table
  every declared suite of the stack is selected, so `--scope` is no longer refused there; with one, the table selects
  the suites and its `full` and `ignore` globs apply as before. A changed path no unit holds runs the full gate with
  reason `unmapped`, naming it, unless `ignore` matches it. A project that declares no suite of the stack runs the
  full gate with reason `no-narrowable-suite`. `scopeSelection` gains `units`, mapping each narrowed suite to its
  units, each with the changed paths that led to it. A suite whose reached units hold no test of its kind runs whole,
  and `scopeSelection.ranWhole` names it with why. A full gate without `--scope` reads no graph when the project
  declares no `[gate.scope]` table; with one, it states the narrowed answer in `wouldScope`. The graph cannot see a test that spawns another
  unit's binary, fixtures read across units, `build.rs`, `go:embed`, Maven resources, or config and CI files, so
  `[gate.scope]` `full` globs cover them.
- **rust: a scoped gate narrows by the workspace's crates.** The client reads the crates from `cargo metadata` and
  runs each selected nextest profile with `-E 'rdeps(<crate>) | …'`. A crate at the workspace root holds only
  `src/`, `tests/`, `benches/`, `examples/` and `build.rs`, so the root `Cargo.toml`, `Cargo.lock`, `.cargo/`,
  toolchain files, READMEs and CI files run the full gate. A profile whose reached crates hold no test
  (`cargo nextest list` names none) runs whole instead of failing on nextest's "no tests to run".
- **Maven: a scoped gate narrows by the reactor's modules.** The client reads the modules, nested ones included, from
  the root `pom.xml`'s `<modules>`, and runs each selected profile with `-pl <reached modules> -am`: the changed
  modules and every module depending on them, with every module those depend on built and tested too, so the
  reactor builds offline and never against a stale published copy. `scopeSelection` names those upstream modules
  in `upstream`, beside `units`, in the same shape. The root `pom.xml` is in no module, so a change to it runs the
  full gate. A narrowed profile run that runs no test runs whole.
- **go: a scoped gate narrows by the package graph.** The client reads every module's packages and their imports,
  tests' imports included, from `go list -json ./...`, untagged and under each tier's build tag, and runs `go test`
  over the reached packages in place of `./...`. A package holds the files of its own directory and of its
  `testdata/` subtree, a README in a root package included, but never `go.mod` or `go.sum`, so a change to either
  runs the full gate.
- **A gate script reports each check through the new `crucible-gate` package.** `crucible-gate` (import name
  `crucible_gate`) is a stdlib-only package for Python 3.12 and later. It exports `API_VERSION` (`1`), `__version__`,
  `check(name, ok, detail=None, *, suite=None, steps=None)` and `skip(name, reason)`; each `steps` item is
  `(name, ok[, detail])`; a name, detail, reason, suite or step name that is not a string raises `TypeError`. Every
  call prints `PASS <name>`, `FAIL <name>: <detail or name>` or `SKIP <name>: <reason>`, and with `CRUCIBLE_STREAM`
  unset that is all it does (by hand). With it set, each check is also written to that file as a `crucible-events`
  stream (`run-start`, one `test-end` per check, `run-end`). A failed check, or an exception that escapes the script,
  exits 1 through `os._exit`, so exit handlers the script registered before importing `crucible_gate` do not run
  (exit handlers run newest first). A check made from such a handler after the module's exit hook has run only
  prints: it is not streamed, does not decide the exit, and is reported once on stderr.
  `crucible-axi install`'s `fleet` stage builds the wheel as
  `<target-dir>/wheels/crucible_gate-<version>-py3-none-any.whl` (one wheel; an upgrade replaces the old one), and
  the manifest lists it under `gate_helper` as `{path, version}`. Install it into a project's venv as the README's
  [EDA projects](https://github.com/anthill-tec/crucible/blob/master/README.md#eda-projects) section shows, and do
  not pin the wheel by its path. The eda client runs such a script as an `eda-gate` entry (below). The README
  and the RUNBOOK's "EDA tier verbs" section describe it.
- **A Perfboard Studio layout's checks are captured once into committed result files.** The `crucible-gate` wheel
  now also carries `crucible_gate.perfboard`. `python -m crucible_gate.perfboard capture <document> <results>
  [--height-limit-mm N] [--agent ID] [--project-dir DIR]`, run in the project venv, starts `perfboard-studio-mcp`
  headless (`QT_QPA_PLATFORM=offscreen`, no `DISPLAY` or `WAYLAND_DISPLAY`) and drives it through a small built-in
  stdio MCP client, standard library only, so no `mcp` SDK is needed. It opens the document, calls `run_lvs`,
  `run_drc`, `run_erc` and `check_heights` (through `set_height_limit` when `--height-limit-mm` is given), and writes
  five files to `<results>`: `open_document.json`, `run_lvs.json`, `run_drc.json`, `run_erc.json` and
  `check_heights.json`. Each is in the format `crucible-perfboard-result/2` (below), with sorted keys: the tool, its
  arguments, `perfboard_studio_version`, the document and its sha256, `captured_at`, `captured_by` (`--agent`, else
  `$CRUCIBLE_AGENT_ID`) and the tool's answer verbatim. The server runs in the project dir and opens the document by
  its project-relative path, so no file holds the capturer's absolute path. The files replace `<results>` all at
  once (the earlier set is moved aside first), so a failed capture leaves an earlier set as it was. It exits 0 on
  success, 2 for a missing or unreadable document or an unknown sub-command, 3 when `open_document` does not answer
  `ok`, and 5 when the server cannot be found or started, answers an incompatible protocol version, errors on a
  call, refuses the height limit or exits mid-call, or when the results dir cannot be written. The results are
  committed beside the `.perf`; the board designer and FIX run the capture after any layout change, VERIFY never
  re-captures, and no client verb captures. A declared `[[eda.perfboard.boards]]` board gates the committed results
  (below). The README and the RUNBOOK's "EDA tier verbs" section describe it.
- **The eda client gates a Perfboard Studio layout from its committed results.** A project that maps
  `layout = "perfboard"` in `[eda.traits]` declares each board as one `[[eda.perfboard.boards]]` table, naming a
  `document` (an existing `.perf` file), a `results` directory (which may not exist yet, but is never an existing
  file), each relative to the project dir or absolute, and an optional `height_limit_mm`, a finite number above 0
  (see "The eda declaration" below). Each board is its own eda entry, keyed `module/layout/<stem>` (`<stem>` the
  document's file name without `.perf`). The client
  runs `<interpreter> -m crucible_gate.perfboard ingest --document <document> --results <results>
  [--height-limit-mm N]` in the project dir with absolute arguments, headless, relaying its stream to one run
  opened under `module`, framework `eda-perfboard`; before any run opens it also probes that
  `crucible_gate.perfboard` imports, refusing with the same install help when it does not. No MCP runs at gate
  time: the ingest reads the committed result files only. It files seven checks: `lvs-matches-schematic`,
  `lvs-no-opens`, `lvs-no-shorts`, `lvs-no-floating-copper`, `drc-no-errors`, `erc-no-errors` and
  `heights-under-limit`, each failure naming its offenders (an `unrouted-net` issue is one of the opens
  `lvs-no-opens` names, as Perfboard Studio counts it). A DRC warning never fails: each is a passing step of
  `drc-no-errors`, named by its rule and message. When the board declares `height_limit_mm`, the results must have
  been captured with the same limit; a capture with none, or with another, fails `heights-under-limit`, naming
  both. A declared board whose results are missing or stale (captured for another sha256 of the `.perf`) fails
  every check that reads them, naming the capture command to re-run: with no results dir, every check fails with
  "no captured results; run `python -m crucible_gate.perfboard capture <document> <results>`". A result file of
  another format also fails every check that reads it, naming the file and the command. A file that does not
  parse fails the checks that need it, naming the file; one that lacks a key, or holds a count that is not a
  number or a height list that is not a list, fails the checks that need that key, naming the file and the key.
  A declared board is never SKIP, and a stale result fails only its own board's row. `module` and `--entry` run it as
  its own run; `regression` files one run per board under `regression`, keyed by its entry, beside the pytest union
  run (only when an `eda-pytest` entry exists) and the `eda-gate` runs; `pre-merge-gate` runs each as its own suite
  with a row of its own, `--suites` selecting one by key. A project of only boards needs no pytest. The README and
  the RUNBOOK's "Gating a Perfboard Studio layout" section describe it.
- **A Perfboard layout is checked against its current netlist, and `check` keeps each netlist fresh.** A KiCad
  netlist is compared by its canonical form, never as bytes: its components (`ref`, `value`, `footprint`,
  `libsource` lib and part) and its nets (name → set of `REF.PIN`), ignoring `date`, `source`, `tool`, the fields
  (`SKiDL Line` among them), `tstamps` and `sheet`; its digest is the sha256 of that form in a fixed order. The eda
  client and `crucible_gate.perfboard` each carry the reader, standard library only, and a text that is not a KiCad
  netlist is reported naming the file. `[eda.skidl] netlists` lists the `.net` files the scripts write: `check`
  (and the gate's check stage, `--hermetic` too) reads each before the scripts run and compares it after. An
  unchanged circuit has the bytes it read written back, so a `check` leaves no date-only change; a changed circuit
  fails naming the netlist, and the regenerated file is left to commit; a declared netlist no script rewrote fails
  naming `[eda.skidl] scripts`. With `--agent` each failing netlist is filed as a message-only `skidl` compile run.
  A board's optional `netlist` names the `.net` file its layout was imported from. `python -m
  crucible_gate.perfboard capture <document> <results> [--netlist NET]`, once the five answers are in, calls
  `get_nets`, `import_netlist` on the open document and `get_nets` again, never saving the document, and writes
  the comparison as a sixth file, `netlist_import.json` (`{matches, missing, extra, changed}`); it exits 2 for a
  netlist it cannot read or parse, and 5 for an `import_netlist` error or a `get_nets` answer that is not nets.
  The result format is `crucible-perfboard-result/2`, every file recording `netlist` (project-relative) and
  `netlist_digest`, both `null` without `--netlist`. A board declaring `netlist` runs the ingest with `--netlist`:
  a capture made without that netlist, from another path or with another digest fails all seven checks as stale,
  naming the re-import through Perfboard Studio and the re-capture with `--netlist`; a comment-only change to the
  `.net` passes; a `netlist_import.json` recording `matches: false` fails `lvs-matches-schematic`, naming the
  differing nets and the re-import. The ingest also compares the `.perf` document's parts with the declared
  netlist's components: a part the netlist names that the document lacks, leaves unplaced, or holds at another
  value fails `lvs-matches-schematic`, naming it and the edit to make in Perfboard Studio, then the re-capture (a part
  both missing and on a differing net is one failure), and a `ref` the document holds more than once fails it too,
  naming it; a part the netlist does not name is a passing step naming it. Values compare as plain strings, never
  normalised, and footprints are not compared. It reads the committed `.perf`. A board without a netlist keeps the
  checks above. For every perfboard board, with or without `netlist`, the client's probe refuses a
  `crucible_gate.perfboard` whose result format is not the client's (`/2`, compared by equality) before any post,
  naming the format it reads, so that wheel's ingest never runs; the help names the wheel's install commands.
  The README and the RUNBOOK's "Capturing a Perfboard Studio layout", "Gating a Perfboard Studio layout" and "SKiDL
  ERC" sections describe it; see "Stack declaration changes".
- **The eda client runs declared gate scripts.** An eda entry with `framework = "eda-gate"` names a `script` (an
  existing `.py` file, relative to the project dir or absolute) and `stream = { codec = "crucible-events", path =
  "env:CRUCIBLE_STREAM" }`. The client runs `<interpreter> <script>` in the script's own directory (resolve paths
  from `__file__`), headless, with `CRUCIBLE_STREAM` naming a fresh stream file it relays to one run opened under the
  entry's tier, framework `eda-gate`. A script that streamed its checks is filed from the stream; one that wrote no
  event is filed as a compile record when it exited non-zero, and aborted as having run nothing when it exited 0; a
  SIGTERM aborts the run, keeping the checks it streamed. Before any run opens, an interpreter whose `crucible_gate`
  is missing or states another `API_VERSION` than the client's is refused with `ok: false`, the help naming
  the install commands with the wheel's path from the manifest's `gate_helper`; a board that decodes no `crucible-events` stream is refused the same
  way. The envelope states `gateHelper: {apiVersion, version}`, the `verdict` and `skipped[]` with each skip's reason.
  pytest is probed only when an `eda-pytest` entry runs, so a project of only gate scripts needs no pytest. The tier
  verbs and `--entry` run a gate entry as its own run; `regression` files one run per gate entry beside the pytest
  union run (filed only when an `eda-pytest` entry exists, keyed `regression` in `entries[]`), all under
  `regression`, and sums them; `pre-merge-gate` runs each gate entry as its own suite, with `--suites` scoping it and
  `e2e` excluded.
- **The eda client checks a project's SKiDL netlists with `check`.** A project that maps `netlist = "skidl"` in
  `[eda.traits]` lists its SKiDL scripts in `[eda.skidl] scripts` (see "The eda declaration" below and "Stack
  declaration changes"), and `check` runs each one as `<interpreter> <script>`, in the
  script's own directory, headless, in the client's child environment with `[eda.skidl] env` set over it (below),
  every script run even after one fails. The interpreter is the eda client's own resolver, and it is not probed for pytest. SKiDL's `ERC()` exits 0
  even when it finds errors, so `check` reads the ERC summary line each script prints: a script fails when it
  exits non-zero, when its `ERC INFO: <N> errors found while running ERC.` line states N > 0, or when it prints
  neither that line nor `ERC INFO: No errors or warnings found while running ERC.` (then ERC did not run). The
  `No errors or warnings found` line reads as 0 errors and 0 warnings, and warnings never fail a script. The
  envelope carries `erc: [{script, exit, errors, warnings}]`, with `null` where no summary line was found. With
  `--agent`, every failing script is filed as one compile run in the new `skidl` format, carrying its stderr; a
  clean check files nothing. The board decodes each `ERC ERROR:` line as an error and each `ERC WARNING:` line as a
  warning, decodes a crashed script's traceback as the `python` format does, and never stores a `skidl` report as
  clean: a report with no error line is stored as one error. Without `netlist = "skidl"`, an explicit `check` is
  refused, `ok: false`, naming `[eda.traits] netlist`, before anything is posted. With it, `pre-merge-gate` runs
  `check` first, on every gate, scoped by `--suites` or not: a failing ERC stops it at `stage: check` with the
  shared step-abort help and warning, and no suite runs; `--skip-check` skips the stage. Without it the gate has no
  check stage and gives no warning. A project that maps `netlist = "skidl"` and declares no eda entry gates on its
  check alone; one with no stage and no entry is refused, naming the eda entries, `[eda.traits]`, `--skip-check` and
  `--skip-drc`. The project declares `KICAD8_SYMBOL_DIR` in `[eda.skidl] env`, or the script sets it before it
  imports `skidl`.
- **An eda tool's runs get the environment its tool table declares.** `[eda.skidl]` and `[eda.kicad]` each accept an
  optional `env`, a table of names to string values: `[eda.skidl] env = { KICAD8_SYMBOL_DIR =
  "/usr/share/kicad/symbols" }`. A name matches `[A-Za-z_][A-Za-z0-9_]*`; a value is read literally (no `~`, no
  `$VAR`, no resolution against the project dir), and an empty string is allowed. `[eda.skidl] env` is set over the
  client's child environment on every script `check` and the gate's check stage run, and `[eda.kicad] env` on every
  kicad-cli run of `drc` and the gate's drc stage. A declared value wins over the same name in the caller's
  environment, and it is set before the hermetic wrap, which keeps it, so a run sees it with and without
  `--hermetic`. No other child gets it: `eda-pytest` runs, `eda-gate` scripts and the perfboard ingest run as before.
  `env` that is not a table, a name off the pattern, a value that is not a string and a protected name (`PATH`,
  `HOME`, `DOCKER_HOST`, `XDG_*`, `LD_*`, `PYTHON*`, `CRUCIBLE_*`, `HERMETIC_*`, `EDA_CRUCIBLE_*`,
  `QT_QPA_PLATFORM`, `DISPLAY`, `WAYLAND_DISPLAY` and the operator-registry names the hermetic wrap removes) are
  refused when the declaration is read, before anything is posted, naming the file, the table, `env` and the name.
  `env` names no file, so an `[eda.kicad]` holding only `env` is still refused naming `pcb` and `sch`. An absolute
  path in a value is host-specific. The `--hermetic` help now says what the wrap does: it keeps the caller's
  environment less the four XDG base-directory variables (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`,
  `XDG_STATE_HOME`) and the operator-registry names, with an empty `HOME` and an unreachable `DOCKER_HOST`.
  The README's "The eda declaration" and the RUNBOOK's "The eda declaration" and "Hermetic runs" sections describe
  it; under `--hermetic` KiCad's global library tables are hidden, and a project's tables belong beside its
  `.kicad_pro`. See "Stack declaration changes".
- **The eda client runs KiCad's DRC and ERC with `drc`.** A project that maps `drc = "kicad"` in `[eda.traits]` names
  its KiCad files in `[eda.kicad]`: `pcb` (`.kicad_pcb` files) and `sch` (`.kicad_sch` files), at least one a
  non-empty list (see "Stack declaration changes"). `drc` runs `kicad-cli pcb drc` on each `pcb` file, then
  `kicad-cli sch erc` on each `sch` file, with `--format json --severity-error --exit-code-violations`, in the
  project dir, headless, every file run even after one fails. Each report is numbered,
  `<reports>/<i>-<stem>.drc.json` or `.erc.json`, so two files of the same stem keep both. kicad-cli is found on the
  PATH every eda child gets, the declared interpreter's venv `bin/` first; with none there, `drc` is refused naming
  it, before anything is posted. `drc` needs no interpreter. Exit 0 passes a file and anything else fails it; exit 5
  means kicad-cli found errors. The envelope carries `drc: [{file, command, exit}]`. With `--agent`, each failing
  file is filed as one compile run in the new `kicad` format: an exit 5's report as written, otherwise the line
  `kicad-cli <command> exited <n> on <path> (error)` and kicad-cli's output without its wx Debug lines. The compile
  post takes an optional `source`, the checked file's declared path, under which the board files each `kicad`
  diagnostic; any value but a non-empty string is refused, nothing stored. The board decodes a kicad-cli JSON
  report's violations, unconnected items and schematic-parity items (a sub-sheet's under `<file>:<sheet path>`), and never stores a `kicad`
  report as clean. The project's `.kicad_pro` is the policy: what it ignores never fails `drc`. Without
  `drc = "kicad"`, an explicit `drc` is refused naming `[eda.traits] drc`, before anything is posted. With it,
  `pre-merge-gate` runs its drc stage after its check stage and before any suite, scoped by `--suites` or not: a
  failing file, or no kicad-cli, stops it at `stage: drc` with the shared step-abort help and warning, and no suite
  runs; `--skip-drc` skips the stage. Without the capability the gate has no drc stage and gives no warning. A
  project that declares no eda entry gates on its stages alone (a drc-only gate needs no interpreter); one left with
  no stage and no entry is refused, naming the eda entries, `[eda.traits]`, `--skip-check` and `--skip-drc`.
- **An electronics project runs its pytest gates through its own client.** The new `clients/eda-crucible.py`
  (stack `eda`) runs each `[targets."<tier>"]` or `[targets."<tier>/<label>"]` entry with
  `framework = "eda-pytest"` as its own pytest run, in the project's own interpreter: `--python`, then
  `$EDA_CRUCIBLE_PYTHON`, then `[eda] python`. A verb that runs the interpreter with none of the three is refused
  naming them and posts nothing (on `pre-merge-gate`, no outcome milestone); no interpreter is ever substituted,
  neither a `<project-dir>/.venv/bin/python` nor the client's own. When the interpreter sits in a venv (its
  directory's parent holds `pyvenv.cfg`), every eda child runs with that venv's `bin/` first on `PATH`,
  `--hermetic` included; an interpreter in no venv leaves `PATH` as it is. The key comes from `<project-dir>/.env`
  only, so a sub-project such as `hardware/` reports under its own key. Every eda child runs headless
  (`QT_QPA_PLATFORM=offscreen`, no `DISPLAY` or `WAYLAND_DISPLAY`).
  Each run's envelope carries a `verdict` (`pass`, `fail` or `skip`), and a tier verb's one envelope lists its
  `entries[]`, a `tier-skipped` warning for an entry whose tests were all skipped, and `skipped[]` with each
  skipped test's node id and reason (20 listed, the rest counted in `skippedNotListed`). The tier verbs,
  `test`, `regression` and `pre-merge-gate` take `--hermetic`; the gate runs each entry as its own suite, with
  `e2e` entries excluded. The board groups an `eda-pytest` run's cases by class, as it does a pytest run. Each
  run streams live under an agent the board has not seen: the verb opens its agent identity before its first run
  and, once the run is over, removes it only when this run created it, so an agent you registered first keeps its
  row and its cycle binding. `--cycle` binds the identity. A SIGTERM or SIGINT during the run aborts the open run
  and removes the identity, exiting 128+signal with one envelope. The installer lays the client down with the fleet, and the schema
  declares its `eda` stack (see "Stack declaration changes").
- **The eda declaration: an eda project declares its capabilities and each tool's settings.** `[eda.traits]` maps
  each capability the project uses to the tool that provides it, and each tool's settings live in its own table:
  `netlist = "skidl"` with `[eda.skidl] scripts` (`check` and the gate's check stage), `layout = "perfboard"`
  with `[[eda.perfboard.boards]]` (one `module/layout/<stem>` entry per board), and `drc = "kicad"` with
  `[eda.kicad]` `pcb` and `sch` (`drc` and the gate's drc stage). A capability the project does not
  map adds no step, no gate stage and no warning, and a project with no traits runs its `[targets]` entries and
  nothing else; pytest entries and gate scripts need no capability. An unknown capability or tool is refused naming
  the vocabulary (`netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)`). A trait whose table is missing or empty is refused naming
  the key to declare, and a tool table no trait names is refused naming the trait to add. Two boards whose
  documents share a file name, or a board whose key equals a `[targets]` key, are refused naming both. `[eda]`,
  `[eda.traits]`, `[eda.skidl]`, `[eda.perfboard]`, `[eda.kicad]` and each board are closed: an unknown key is refused naming the
  keys they accept. `[eda] erc` and a `[targets]` entry of framework `eda-perfboard` are retired names, refused
  naming their new homes (`[eda.skidl] scripts` with `netlist = "skidl"`; a `[[eda.perfboard.boards]]` table with
  `layout = "perfboard"`). Every refusal is made when the declaration is read, before anything is posted. The
  README's "The eda declaration" and the RUNBOOK's "The eda declaration" sections describe it, with a full example
  for a perfboard project.
- **A gate runs the project's declared unit check.** A project may declare a `[unit-check]` table in its
  `crucible.toml` (`command`, a non-empty list of non-empty strings, and an optional `name`). Every client's
  `pre-merge-gate` runs it right after its lint stage, in lint's directory, with the gate's environment
  unchanged. A non-zero exit stops the gate at `stage: unit-check` with a `unit-check-gate-abort` warning, the
  command's output on stderr, and no regression run. With no table the gate goes on, warning
  `unit-check-not-declared`; `--skip-unit-check` skips the stage, and a malformed table is refused, naming the
  file and the field. Crucible's own new `scripts/hermetic/unit-check.sh [bun|python]...` runs each unit tier
  with its recording hooks and judges the logs with `unit-verdict.py`; CI now runs that script for each tier,
  so the local gate can check the unit tiers as CI does. The RUNBOOK has a new "Unit check" section.
- **A run can be hermetic, behind a tripwire.** Every client takes `--hermetic` on its six tier verbs,
  `test` and `pre-merge-gate`, and eda's `drc` takes it too. The flag runs the test runner in an unprivileged Linux
  user and network namespace: only `lo` is up, every capability is dropped, `HOME` is empty, the four XDG
  base-directory variables (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME`) and the operator
  registry variables are unset, and `DOCKER_HOST` points nowhere. A tripwire guards the board ports: the project's and the install's
  `[client] url` port, the shipped `default_board_port` 3849, and any `[hermetic] tripwires`. Each connection it
  catches is filed on the run as a leak record, naming the endpoint, the port and, when the runner names it, the test.
  The record adds a failing `tripwire` suite, so the run goes red, and the envelope carries `leaks` and exits
  non-zero.

  `[hermetic] allow_env` passes extra variables through, and a malformed `[hermetic]` table is refused, naming the
  file and the field. Under `pre-merge-gate --hermetic`, `[unit-check]` and every test suite run hermetically, and
  `check` and `[lint]` do not. `--hermetic` is Linux-only. Without `unshare`, `setpriv` and `ip`, or when the kernel
  refuses the namespace, it is refused before anything runs or is filed. Maven refuses `--with-docker --hermetic`.

  The wrapper ships with the client fleet; it also runs board-free. The RUNBOOK has a new "Hermetic runs" section.
- **A Perfboard capture and run record the tool versions they ran with.** The ingest compares each capture's
  `perfboard_studio_version` with the installed `perfboard-studio` distribution's, as plain strings, never ordered.
  A difference adds one passing step to `lvs-matches-schematic` naming the captured version, the installed one and
  the re-capture command; a capture that recorded no version (`null`) adds one passing step saying so and naming the
  re-capture, whatever is installed. No verdict changes, the run still reports seven checks, and `drc-no-errors` is
  untouched. Equal versions, and no installed `perfboard-studio` beside a recorded version (the usual CI case), add
  no step: there is nothing to compare. The capture now falls back to `open_document`'s `status.version` when the server's
  `serverInfo` states no version; before, such a server recorded `null`. When the running server's version is not
  the capture interpreter's own `perfboard-studio`, the capture says so on stderr, naming both, and still writes
  every file and exits 0. With `--netlist` every result file records the netlist header's tool string verbatim as
  `netlist_tool` (`"SKiDL (3.0.0)"`, `"Eeschema 8.0.4"`); without it, `null`. `netlist_tool` is a record only. It
  never enters the canonical form, so no `netlist_digest` moves, and a SKiDL difference is never a step or a warning.
  It is an optional key, so the result format stays `crucible-perfboard-result/2`: a capture made before it ingests
  unchanged, and nothing needs re-capturing. A perfboard run's envelope states `tools: {perfboardStudio, skidl}`, the
  installed versions (each `null` when absent), beside `gateHelper`, read by the existing perfboard probe. The board
  is sent no tool versions. The RUNBOOK's perfboard sections describe it.
- **An eda project's ngspice decks run as `integration` entries against declared bounds.** `sim = "ngspice"` in
  `[eda.traits]` names `[[eda.ngspice.decks]]`: each deck is an existing `.cir` file (`deck`) with optional
  `meas` bounds (`vmax = { min = 4.9, max = 5.0 }`, one side may be open), and `[eda.ngspice]` takes an optional
  `env`, set on ngspice's runs and no other child's. Each deck is the entry `integration/sim/<stem>`, framework
  `eda-ngspice`, so it runs under `integration`, `integration --entry`, `regression` (its own run beside the pytest
  run) and the gate (its own suite, which `--suites` can name); there is no `sim` verb. A run holds a `runs` case,
  passing when `ngspice -b` exits 0, then one case per bound, read from the first exponent-form `<name> = <value>`
  line of ngspice's stdout, names compared lowercased, inclusive, to 6 significant digits; a miss fails as
  `<name> = <value> outside [<min>, <max>]` or `<name> was not measured`. No passing value reaches the board, and a
  run's `raw` is ngspice's stderr. A project whose only entries are decks needs no interpreter and its envelope
  carries no `gateHelper`. `ngspice` must be on the PATH every eda child gets (venv `bin/` first): with none, every
  verb that would run a deck is refused naming it before any run opens, in the gate after its check and drc stages.
  Under `--hermetic` ngspice gets a scratch `HOME`, so a user `~/.spiceinit` is not read. The vocabulary every
  refusal names is now `netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)`, and the declaration schema
  gains the `ngspice` table (version 12). The README's "The eda declaration" and the RUNBOOK's "ngspice decks"
  sections describe it.

### Changed

- **One lane holds at most one open CR.** `POST /api/v2/projects/<key>/plans` (`plan-file`) refuses a
  plan while another CR has an open plan on the lane it would take, in any wave, whether or not either
  CR is in the queue, and stores nothing. In a Solo project every plan is on the one lane. In a
  multi-track project a plan's lane is its track normalised to `track-<n>` (`2`, `track-2` and
  `Track 2` are one lane), and a plan with no track, or with `mainline`, is on the Mainline lane. The
  refusal is HTTP 409 with `code: in-flight` (the word `next`'s `HOLD` uses), `openCr`, `openPlanId`
  and `lane` (`track-<n>`, or `null` for the Solo and the Mainline lane), naming the lowest plan id
  when a lane already holds more than one, and a `help` that names `cr-close` and `abort` for that CR
  and `next`. Every client's `plan-file` answers `ok: false` with the same `code`, `openCr`,
  `openPlanId`, `lane` and `help`, with `cr` still the requested CR. The wave guard still answers
  first (`already-active`, `out-of-order`), and re-filing a CR whose own plan is open is still refused
  400. `already-active`'s help no longer suggests filing another CR of the active wave in a Solo
  project; in a multi-track project it suggests another track. This replaces CR-CRU-116's rule that
  one active wave, never one open plan, is the limit.
- **`next` and the lane guard agree.** `next`'s `in-flight` `HOLD` now names the CR whose open plan holds
  the lane asked about (the `--track` value, or no track), by the guard's own rule: every open plan counts
  by its own track, in any wave or release, queued or not. `next` holds exactly when the lane refusal (409
  `in-flight`) would refuse `plan-file` for the CR it names. The wave guard answers first and is not what `next`
  reports: where it refuses (`already-active`, `out-of-order`), `plan-file` is refused 400 instead. A queue entry reading `IN_PROGRESS` no longer holds `next` by
  itself, so a CR whose plan sits on another lane leaves this one free. `next`'s target, its `DRAINED`
  reasons, its scopes and its multi-track `needs: [track]` refusal are unchanged.
- **A trackless plan's roadmap lane reads `no track`.** The roadmap's lane badge for an open plan
  filed with no track read `undefined ▶`; it now reads `no track ▶`, with the cycle position after it
  as before. A tracked plan's badge is unchanged.

- **A run repeated back-to-back on the active cycle folds into one chip.** In the Workflow tab's Now pane,
  the active cycle's line folds consecutive settled runs by one agent with equal passed, failed and total figures
  into one chip, `<agent> <passed>/<total> ×<n> <time>`, so a re-run no longer reads as a duplicate. The chip is
  the latest run: its id, colour and click, with `<time>` its clock time (dated when it is from another UTC day).
  Back-to-back aborted runs by one agent fold the same way (`aborted ×<n> <time>`), and an aborted run never
  folds with a finished one. A run that differs breaks the fold, running entries never fold, and a run that
  repeats nothing is drawn as before. The earlier runs stay reachable through the cycle's `→ Runs` badge.

- **A multi-track project's waves always show their track.** A project whose queue declares more than one
  track, in any release, status or lifecycle, now lanes every wave on the roadmap by its own CRs' tracks. A
  wave on one track draws that one lane, and its header reads `· 1 track`. A CR that declares no track in such a
  project carries a `no track` marker in place of its `deps` annotation, because it falls to Mainline until it
  is given one. The table's `track` column shows in such a project too, for any release that declares a track.
  A project declaring one track or none is unchanged.

- **A wave box draws as many CRs as its room holds.** On the roadmap, a wave box used to draw at most
  five scheduled CRs. It now draws as many as fit its room, which is a share of the viewport's height
  (`40dvh`). The box re-deals when the window is resized. Every track's head of queue is drawn first, and
  the remaining rows are dealt evenly across the lanes, so no lane goes without its next CR. A running CR
  is still always drawn, but it now takes a scheduled row's room instead of extending the list. The
  `+N more — see the table below` pointer counts what the room left out. The dashed divider under a
  lane's label now spans the label instead of the whole lane, and in a lane taller than its label the
  track name now sits at the lane's top instead of its middle. Wave boxes that wrap onto more than one
  line each take the whole room, so together they can exceed it.

- **A rust tier verb runs the tests its kind names.** The rust client's `unit` now runs the lib, bin and
  proc-macro tests (`-E "kind(lib) | kind(bin) | kind(proc-macro)"`), and `integration` only the `tests/`
  targets (`-E "kind(test)"`), instead of `--lib` and `--tests`. A declared `[profile.unit]` or
  `[profile.integration]` is run instead, and an explicit `--profile` against it is refused. An undeclared tier
  runs `--profile`, else a declared `ci`, else nextest's `default`; an undeclared `--profile` and an unparseable
  `.config/nextest.toml` are refused. A selection that lists no test is refused with `tier-selection-empty`.
  **`e2e` is now declared-only and loses `--profile`:** it runs only with `[profile.e2e]` declared, answers
  `tier-run-undeclared` otherwise, and `e2e --profile <p>` is now an argparse error (exit 2). The RUNBOOK has a
  new "Rust tier verbs" section.
- **A maven tier verb runs the tests its plugin names.** The maven client's `integration` now runs
  `mvn clean verify -Dtest='!*' -Dsurefire.failIfNoSpecifiedTests=false` and files only failsafe's reports,
  instead of `clean integration-test` filing surefire's too; a `--system-prop` setting `test` on it is refused.
  A `pom.xml` profile whose id is the tier now takes the verb over (`clean test -P<tier>` for `unit` and
  `module`, `clean verify -P<tier>` for the rest) and files every report its run wrote. **`e2e` is now
  declared-only, and `module` needs `--module` or a declared profile:** otherwise each answers
  `tier-run-undeclared`. `e2e --failsafe-only` files only the reports its run wrote. A `--profile` on a declared
  tier, or naming an id no project `pom.xml` and no `~/.m2/settings.xml` declares, is refused before Maven runs
  (`?id`, `!id`, `-id` and `+id` pass through). A selection that ran no test is refused with `tier-selection-empty`: the run
  is aborted, and no compile record is filed. A tier run with no `--agent` now sends Maven's console to
  stderr, so stdout carries only an envelope. The gate's row for a declared profile says the profile was not
  activated. The RUNBOOK has a new "Maven tier verbs" section.
- **An arduino tier verb runs host or target tests by its tier.** The arduino client's `integration` now runs
  `make junit` in `tests/sim` and `e2e` in `tests/hil`, beside `unit` in `tests/native`, instead of refusing
  without a declared target. A `junit-<tier>` target declared in `tests/native/Makefile` runs instead, on `unit`
  too, and `--dir` names another directory whose Makefile alone is read. `integration` and `e2e` with neither a
  place nor a declaration answer `tier-run-undeclared`, naming both. **A `unit`, `integration` or `e2e` run whose
  reports hold no case, or only skipped ones, is now refused** with `tier-selection-empty` and files nothing; a
  narrowed `unit` run that matched nothing takes this refusal too. `regression` and the gate are unchanged. The RUNBOOK has a new "Arduino tier verbs" section.
- **The source package carries only what builds the wheel.** The `crucible-axi` sdist now holds the
  `crucible_axi` package and the client fleet, plus the project metadata (`pyproject.toml`, the
  README, the licence and this changelog), instead of the whole repository. The wheel built from it
  is unchanged. The package's PyPI page now shows the README as its description.

### Fixed

- **Each client's `pre-merge-gate --help` names the stages its gate runs, in order.** The help described the
  gate as it ran before the unit-check stage and declared suites: no client named `unit-check`, the bun, python,
  rust, Maven and arduino helps described one regression with coverage, and the eda client had no stage
  description at all. Every client's help now names its gate's stages in the order they run: its check stage
  where it has one (python's py_compile check, bun's tsc check, arduino's `arduino-cli compile`, eda's ERC check),
  `lint`, `unit-check`, Maven's `docker-up` and eda's `drc`, then its tests and Maven's `docker-down`. The tests
  read as the gate runs them: python runs the declared suites, each its own run, or its regression with
  coverage.py when none is declared; bun, rust, Maven and arduino run their whole-suite regression plus each
  declared suite it does not run; go runs its untagged regression, then its declared suites; eda runs only its
  declared suites. Each help also says that `--scope` narrows the tests to the suites a change selects. The skip
  flags' help, and what each gate runs, are unchanged.
- **An orchestrator stays registered and closes its own CR.** `cr-close` closed the plan and then had its
  `cr-merged` milestone refused 409 ("bound cycle … is done" or "… is in closed plan …"), because the
  pre-merge gate's heartbeat had bound the orchestrator to the cycle it gated. A cycle that becomes done, and
  every cycle of a plan that is closed or aborted, now frees every agent bound to it, so `cr-close` completes
  with no unregister and register in between; on upgrade, the board clears the bindings it already held to such
  cycles. Only the binding is cleared: each agent's registration, role and
  liveness are unchanged. A cycle that fails while its plan stays open keeps its bindings, and a run from an
  agent still bound to it is refused as before. An agent registered as `ORCHESTRATOR` is also no longer
  deleted for silence: past the project's prune window it reads tombstoned but stays registered until it
  unregisters, so its next verb succeeds. Every other role is pruned as before. When the board still refuses the
  marker, the close's remedy no longer asks for a re-registration: it names only the `milestone --type cr-merged`
  step that posts the marker again.
- **rust's `docker-e2e-gate` leaves no agent row behind.** It now does the same as its `smoke-test`: it opens its
  agent identity after its refusals, `--cycle` binds it, and once the run is over it removes the agent row it
  created, and only that one.
- **A gate refused before its suites ran records no outcome.** A `pre-merge-gate` refused before any of its suites
  ran posted a `pre-merge-gate` milestone with `outcome: fail` and no counts, and so turned `cr-close`'s verdict
  red. That happened when python, rust and go found that the board decodes none of the gate's codecs, when rust found
  a cargo-nextest it cannot run or a `[targets]` entry at fault, when go found
  no usable toolchain or module, when bun found a non-`bun-test` target it cannot run, and when eda refused an
  interpreter, `crucible_gate` or the board's stream before its suites. Such a gate now posts no milestone, and no
  heartbeat or unregister for one, as a raised refusal already did, so `cr-close` finds no result for it. Its
  envelope and exit are unchanged. A gate whose step or suite ran keeps its milestone: bun, mvn, arduino and eda run
  their suite before a board's codec refusal and still post `fail`.
- **A gate drive no longer hangs on the tool's own output.** `gate-run` and `gate-respond` no
  longer hang when no-mistakes prints more than 64 KiB. Its output is read once it exits, and its
  snapshot is sealed and relayed as before, whatever its size.
- **Agents seen in the same millisecond now list newest-registered first.** The agent list put
  agents last seen in the same millisecond oldest-registered first, or in agent-id order within one
  project, although it lists every other agent most recently seen first. Such agents now list newest-registered
  first. A heartbeat does not move an agent in this order. The project list, the open-run list and
  the stale-run sweep also keep a fixed order now when two rows share a millisecond: the order they
  were written in.
- **The go client's `regression --coverage` help now says coverage is opt-in.** It opens with the
  sentence every other client's does: without the switch the whole suite runs coverage-free, and no
  coverage is measured or filed. Its own wording about the merged coverprofile follows. What the
  switch does is unchanged.
- **The go client's `project-meta` help now says the map is openly readable.** It now reads
  "Readable by anything that reaches the board: non-secret facts only", as every other client's does,
  and names `--format json`; its `--agent` help says a read needs no agent and an unregistered id is
  refused (409). The help of `project-meta`, its `--agent`, `history`, `landings` and `queue` is now one
  shared text that every client composes, so go's `history`, `landings` and `queue` help now
  name the route and `--format json`, and `history`'s names `--release <label>`. The other five
  clients' help is unchanged, and so is what each verb does.
- **Filing verbs now state the cycle the board attached their filing to, a failing compile included.** `lint`
  on the six clients that have it, rust's `clippy` and `workspace-clippy`, mvn's `compile`, go's and eda's
  `check`, eda's `drc` and eda's `pre-merge-gate` filed their run and left `context.cycleId` out of their
  envelope. Each now states, as `context.cycleId`, the cycle the board answered the filing with; a run that
  filed nothing still states none. A gate stopped at its lint stage, or at eda's check or drc stage, states it
  too, and so does a gate that composed declared suites in this process. A gate whose suites were all run by
  another client still states none.
- **A failing compile states the cycle its compile record was attached to.** `check` on bun, python, rust and
  mvn, arduino's `check` and `compile`, and the check step that stops bun's, python's and arduino's
  `pre-merge-gate` filed the compile failure and stated no cycle; each now states the one the board answered.
  So does a test run whose tests do not compile and whose run is closed by a compile record: python's `test`,
  `regression` and tier verbs (under unittest and pytest), bun's `test`, every rust verb that builds its tests
  (`test`, the tier verbs, `regression`, `workspace-regression`, `regression-ingest`, `smoke-test`,
  `docker-e2e-gate` and the gate), and mvn's `test`, tier verbs, `regression` and gate. mvn's `test` in that
  case printed no envelope at all; it now prints the no-report envelope its tier verbs print.
- **The board's answer to a compile or lint record states its cycle.** `POST /api/v2/runs/compile` now states,
  as `context.cycleId`, the cycle the record was attached to, as its run answer does, so the verbs above can
  echo it against a real board; a record attached to no cycle answers no `context`.
- **Every client prints one `status` help.** `status` and its alias `plans` now print one shared text on all
  seven clients: the bun, python and rust wording, which those three print unchanged. mvn's and arduino's help
  now says `status` is read-only and `plans` is its alias, and go's and eda's now names the route
  (`GET …/plans?status=open`). What the verb does is unchanged.
- **bun's `auto-ingest` with no report now answers in its envelope.** When `junit.xml` is absent it printed only
  a line on stderr and exited 1 with nothing on stdout, so an agent reading stdout saw no failure. It now prints
  one `ok:false` envelope, as python's and arduino's `auto-ingest` do: a `no-test-reports` warning naming the
  report it looked for, and `help[]` with the next step. The stderr line stays, it still exits 1, and nothing is
  posted to the board.
- **A usage error on any client now answers in an envelope.** An unknown flag, a missing required value, a stray
  argument or an unknown verb printed argparse's usage on stderr and left stdout empty. Each now prints one
  `ok:false` envelope naming the verb, or what was typed in its place for an unknown verb, with argparse's cause
  as `error` and `help[]` naming the `--help` to read: `<verb> --help` for a known verb, `--help` otherwise.
  argparse's usage text stays on stderr, it still exits 2, and nothing runs or reaches the board. `--help` is
  unchanged.
- **A gate that runs several suites states the tier it ran.** A `pre-merge-gate` that composed declared suites
  stated the tier of the last run its own client filed: `compile` from its type check when the only suite ran
  through another stack's client, or one suite's tier when suites of several tiers ran. A full gate now states
  `regression`. A scoped gate states the tier every suite it ran shares, or `regression` when they differ, and a
  suite run through another client counts with the tier its own run was filed under. Each row of the gate's
  `suites` table now states its suite's tier too. A gate that ran no suite states its tier as before, and so does
  every other verb.

### Stack declaration changes

The stack declaration schema:

- **Version 4 adds the `eda` stack.** `crucible-declaration.schema.json` gains an `eda` stack: an entry is a
  `[targets."<tier>"]` or `[targets."<tier>/<label>"]` table in `crucible.toml` with `framework = "eda-pytest"`
  and `paths`, and the stack's own `[eda]` table declares `python`. `reserved_frameworks.eda` is
  `["eda-pytest"]`, and `skip_rule.readers` names `eda`.
- **The new vocabulary.** A field's `values` can be a `list` (`{list: {min, items}}`), and a `path` can say it must
  `exist` (`exists: true`) and may carry a pytest node id after a separator (`node_id: "::"`). A path can also be
  required to be an executable file (`{path: {is: "executable"}}`). An entry's `key` can name its `tiers` and its
  `label` rule (`"non-empty"`), for a key of the form `tier[/label]`. An entry's `frameworkless` says what its
  reader does with an entry that names no framework (`"skipped"` for eda, which leaves such an entry to rust).
- **Version 5 adds the `eda-gate` framework.** `stacks.eda` gains `script` and `stream`, and its `framework` field
  states each framework's rules; `reserved_frameworks.eda` is `["eda-pytest", "eda-gate"]`.
- **Its vocabulary.** A field's `when` rule for one framework value may now carry `excludes` (fields that framework
  refuses as belonging to the other one) and `refused` (fields it refuses outright) beside `requires`. A path can be
  required to be a file with a given suffix (`{"path": {"is": "file", "suffix": ".py"}}`).
- **Version 8 adds the eda capability declaration.** The eda `stack_table` (`[eda]`) is `closed`, its only field is
  `python`, and its `tables` are `traits`, a capability `map` (`{"netlist": ["skidl"], "layout": ["perfboard"]}`),
  `skidl` (`scripts`, a list of at least one existing `.py` file, `{"list": {"min": 1, "items": {"path": {"is":
  "file", "suffix": ".py"}}}}`, required) and `perfboard`, an array of tables (`array: "boards"`) whose elements hold
  `document` (`{"path": {"is": "file", "suffix": ".perf"}}`, required), `results` (required) and `height_limit_mm`.
  `named_by` ties `skidl` to `netlist = "skidl"` and `perfboard` to `layout = "perfboard"`. The stack table's
  `retired` names `erc`, whose new home is `skidl`'s `scripts` with `netlist = "skidl"`, and the entry's `framework`
  field's `retired` names `eda-perfboard`, whose new home is `perfboard` with `layout = "perfboard"`. The entry's
  `framework` values are `eda-pytest` and `eda-gate`; `reserved_frameworks.eda` is
  `["eda-pytest", "eda-gate", "eda-perfboard"]`, so every other reader keeps skipping a retired `eda-perfboard` entry.
- **Its vocabulary: the new forms.** A `stack_table` may carry `tables`, its sub-tables, each written
  `[<table>.<name>]`: either a capability `map` (`{<capability>: [<tool>, ...]}`) or a table with its own `fields`.
  A sub-table with `array` is an array of tables, written `[[<table>.<name>.<array>]]` once per element. A
  sub-table's `named_by` (`{<capability>: <tool>}`) is the agreement: the table is declared exactly when the map
  names that pair. `retired` lists the fields a table no longer reads, and a `framework` field's `retired` the
  frameworks, each naming its new home. A `closed` table or element refuses a key it does not list, naming the keys
  it accepts. A path can be a directory that may not exist yet (`{"path": {"is": "directory", "exists":
  "optional"}}`), and a value can be a positive number (`{"number": {"above": 0}}`).
- **Version 9 adds `drc` → `kicad` and `[eda.kicad]`.** The `traits` map gains `"drc": ["kicad"]`, and the eda
  `[eda]` table gains the `kicad` table, `closed`, `named_by` `{"drc": "kicad"}`, with `pcb` (a list of existing
  `.kicad_pcb` files) and `sch` (a list of existing `.kicad_sch` files), neither required, at least one a non-empty
  list.
- **Version 10 adds `env` on `skidl` and `kicad`.** Both tables gain `env`, not required, in the new `mapping` form:
  `{"mapping": {"names": "[A-Za-z_][A-Za-z0-9_]*", "protected": [...], "values": "string"}}`, a table of names to
  literal string values, each name matching `names` and none matching a `protected` entry (an entry ending in `*`
  is a prefix). `kicad`'s `requires.one_of` is still `["pcb", "sch"]`.
- **Version 11 adds the netlists.** `skidl` gains `netlists`, not required, a list of at least one existing `.net`
  file (`{"list": {"min": 1, "items": {"path": {"is": "file", "suffix": ".net"}}}}`), and each `perfboard` board
  gains `netlist`, not required, an existing `.net` file (`{"path": {"is": "file", "suffix": ".net"}}`). The
  `eda-pytest` and `eda-gate` `when` rules add `netlist` to the board fields they refuse.
- **Version 12 adds `sim` → `ngspice` and `[eda.ngspice]`.** The `traits` map gains `"sim": ["ngspice"]`, and the
  eda `[eda]` table gains the `ngspice` table, `closed`, `named_by` `{"sim": "ngspice"}`, an array of tables
  (`array: "decks"`) whose elements hold `deck` (an existing `.cir` file, required) and `meas` (optional), with
  `env` as a field of the table itself.
- **Its vocabulary: the new value forms.** A `mapping` may list `reserved` names it refuses and say its names must
  be `distinct` once lowercased. A value can be `bounds`, a table of the listed `keys` (`min`, `max`) each holding
  its `items` form, and a number can be required to be `finite`. A sub-table's `table_fields` lists the fields of
  the table itself, beside its array's elements.
- **Version 13 adds `[gate.scope]` and python's `[targets]` entry.** The schema documents the project's gate scope
  map: `suites` (suite names to lists of path globs), `full` and `ignore` (lists of path globs) and `base` (a git
  ref, default `develop`), each optional. An unknown key, a field of the wrong shape or a blank glob is refused,
  naming the table and the entry. The `python` stack's entry is now a
  `[targets."<tier>[/<label>]"]` table (`location` `targets.<key>`) with `framework` (`unittest` or `pytest`,
  required), `start_dir` (a directory, required) and `pattern` (optional), and `skip_rule.readers` names `python`.

For the rust, arduino, maven and python stacks (`crucible.toml`):

- **`eda-pytest`, `eda-gate` and the retired `eda-perfboard` join the skip set.** An `eda-pytest`, `eda-gate` or
  `eda-perfboard` entry is another stack's entry to each of them: it is skipped, and nothing in it is refused.

For the eda stack (`crucible.toml`):

- **The `eda-gate` framework.** An entry `[targets."<tier>"]` or `[targets."<tier>/<label>"]` with
  `framework = "eda-gate"` requires `script` (an existing `.py` file) and `stream = { codec = "crucible-events",
  path = "env:CRUCIBLE_STREAM" }`, and refuses `paths`, `junit`, `console` and `coverage`. An `eda-pytest` entry
  now refuses `script` and `stream`.
- **`[eda.traits]`.** The capability map: `netlist = "skidl"`, `layout = "perfboard"`, `drc = "kicad"` and
  `sim = "ngspice"`. An
  unknown capability or tool (`drc = "perfboard"`) is refused naming the vocabulary. It is optional; a capability not mapped adds no step and no warning.
- **`[eda.skidl] scripts`.** The SKiDL scripts `check` runs, declared exactly when `netlist = "skidl"` is mapped: a
  non-empty list of `.py` paths, relative to the project dir or absolute, each of which must exist. A missing path, a
  path that is not `.py`, an empty list or a value that is not a list is refused, naming `[eda.skidl] scripts` and
  the file.
- **`[[eda.perfboard.boards]]`.** One table per Perfboard Studio board, declared exactly when
  `layout = "perfboard"` is mapped: `document` (an existing `.perf` file) and `results` (a directory, which may not
  exist yet) are required, `height_limit_mm` (a number above 0) and `netlist` (an existing `.net` file, the netlist
  the layout was imported from) are optional. Each board runs as the eda entry `module/layout/<stem>`. An
  `eda-pytest` or `eda-gate` entry refuses `document`, `results`, `height_limit_mm` and `netlist`.
- **`[eda.skidl] netlists`.** Optional: the `.net` files the scripts write, whose freshness `check` confirms; a
  non-empty list of existing `.net` files, relative to the project dir or absolute. A missing file, a wrong suffix,
  an empty list or a value that is not a list is refused, naming `[eda.skidl] netlists` and the file. A board's
  `netlist` need not be listed in it, and two boards may share one.
- **`[eda.kicad]`.** The KiCad files `drc` checks, declared exactly when `drc = "kicad"` is mapped: `pcb`, a list of
  `.kicad_pcb` files, and `sch`, a list of root `.kicad_sch` files, each relative to the project dir or absolute and
  each of which must exist; at least one of the two is a non-empty list. A missing file, a wrong suffix or a value
  that is not a list is refused, naming the field; an unknown key is refused naming `pcb`, `sch` and `env`.
- **`[[eda.ngspice.decks]]`.** One table per ngspice deck, declared exactly when `sim = "ngspice"` is mapped:
  `deck` (an existing `.cir` file, relative to the project dir or absolute) is required, and `meas` is optional, a
  `[eda.ngspice.decks.meas]` sub-table mapping each measurement name to its bounds, `min` and/or `max`, each a
  finite number, `min` at most `max`. A name holds no whitespace or `=`, is never `runs` in any case, and equals
  no other name once lowercased. Each deck runs as the eda entry `integration/sim/<deck stem>`. Two decks whose
  files share a stem, or a deck whose key equals a `[targets]` key, are refused naming both. `[eda.ngspice] env` is
  optional, as for the other tools.
- **`[eda.skidl] env` and `[eda.kicad] env`.** Optional: the environment that tool's runs get, a table of names to
  literal string values, set over the client's child environment before any hermetic wrap. A bad name, a value that
  is not a string and a protected name are refused, naming the file, the table, `env` and the name. `env` never
  counts toward `[eda.kicad]`'s `pcb` or `sch`.
- **The agreement and the closed tables.** A trait whose tool table is missing or empty is refused naming the key to
  declare; a tool table no trait names is refused naming the trait to add. `[eda]` (`python`, `traits`, `skidl`,
  `perfboard`, `kicad`, `ngspice`), `[eda.traits]`, `[eda.skidl]` (`scripts`, `env`, `netlists`), `[eda.perfboard]`,
  `[eda.kicad]`, `[eda.ngspice]` (`decks`, `env`), each board (`document`, `results`, `height_limit_mm`, `netlist`),
  each deck (`deck`, `meas`) and each bound (`min`, `max`) refuse a key they do not list.
- **Retired names.** `[eda] erc` is refused at any value, naming `[eda.skidl] scripts` and `netlist = "skidl"`; a
  `[targets]` entry of framework `eda-perfboard` is refused, naming `[[eda.perfboard.boards]]` and
  `layout = "perfboard"`. Each refusal names the table, the field and the file.
- **`[eda] python`** is the interpreter's third source, after `--python` and `$EDA_CRUCIBLE_PYTHON`; no
  `.venv/bin/python` is ever substituted for it.

- **No board field carries ERC, DRC or LVS counts.** A project's gates assert them, and a failing gate's message
  names them; the board files the gate as a test like any other.

## [0.4.0] - 2026-11-21

### Upgrading

- **Re-run `crucible-axi install` after upgrading.** It fills two settings an older install never wrote,
  and never overwrites a value already set:
  - the install's `crucible.toml` gains `[client] url`, built from the port the board already listens on,
    so the clients reach the board through configuration. A client whose project and install name no
    board refuses rather than posting anywhere;
  - the server's own settings file gains `[server] port`, the port that server already boots on (no
    new port is probed).

  The install output lists each file it `filled`, and each it left alone under `notFilled` with the
  reason. An install with no local server has no port to build the url from: declare
  `[client] url = "http://<host>:<port>"` in its `crucible.toml`. The install output warns under
  `boardUndeclared`, naming the file and the key, whenever it leaves no board declared.
- **The rust gate's lint step is renamed.** A stack file or script that reads the rust
  `pre-merge-gate` envelope now sees `stage: "lint"` instead of `"clippy"`, and the warning
  `lint-gate-abort` instead of `clippy-gate-abort`. `--skip-clippy` still works, as an alias of
  `--skip-lint`.
- **Every gate runs a lint stage.** A project with no `[lint]` table, and no default for its stack,
  gets a `lint-not-declared` warning and its gate goes on; declare the project's linter in a
  `[lint]` table of its `crucible.toml` to lint it.
- **Python 3.14 is now the floor.** `crucible-axi` requires Python 3.14 or later; 0.3.0 required
  3.10. uv keeps a tool environment's interpreter across an upgrade, so the install one-liner
  rebuilds an environment that runs an older Python on 3.14, and says so first, naming the Python
  it ran. To upgrade by hand, run `uv tool install --upgrade crucible-axi --python 3.14`.
- **The store migrates from schema v20 to v25.** The first 0.4.0 boot upgrades a 0.3.0 store.
  Before migrating, it writes a recovery copy beside the store, `crucible.db.pre-upgrade-<epoch>`,
  and the boot log names the migration and the backup. A store written by a newer build is refused
  rather than touched.
- **Ingests are bounded by two new server limits.** Both live in the server's own `crucible.toml`,
  beside its database.
  - `ingest_body_bytes`, by default `134217728` (128 MiB), bounds an ingest's request body and a
    run's whole test stream. A larger body, or a stream batch that would pass it, is refused with a
    JSON 413 naming the limit. `GET /api/health` advertises it under `limits`, and the clients
    refuse an oversized body before sending it.
  - `raw_output_chars`, by default `2000000`, bounds the captured runner output a run stores.
    Longer output keeps its first and last halves around a line naming how much was cut. A server
    with no operator file now cuts output that 0.3.0 stored whole.
- **`regression` measures coverage only when asked.** Every client's `regression` runs the whole
  suite as the `regression` tier without coverage unless `--coverage` is given. Without it, maven
  applies no coverage profile and sends no `jacoco.csv`, and rust runs nextest with no
  `cargo llvm-cov` and no `cargo clean`. A coverage-only flag given without `--coverage`
  (`--coverage-profile`, `--lcov-output`, `--keep-target`, `--cov-source`) is refused. The
  `pre-merge-gate` is unchanged.

### Added

- **A Go project reports through its own client.** `go-crucible.py` joins the fleet as its sixth
  client: the install lays it down beside the other five, and the manifest lists it under
  `clients.go`. It runs the toolchain's own `go test -json`, needs go 1.24 or later on `PATH`, and
  streams every test run to the board's `go-test` codec, its total counted first with
  `go test -list`. `test` runs one module; `regression` and `pre-merge-gate` run every module under
  the project dir into one run. Its compile, coverage and tiers are described below, and its
  declaration under "Stack declaration changes".
- **An open run shows its tests as they finish.** A client streams its runner's results to the run
  it opened, through `POST /api/v2/runs/<runId>/stream`, in throttled batches as it is written. The
  board holds each batch it acknowledges, so a restart loses none, and fills the run's live state
  as the batches land.
  - `GET /api/health` gains `codecs.stream`, the codecs whose stream is a run's record
    (`crucible-events`, `go-test`, `nextest`), and `codecs.view`, the codecs that only fill the live
    view (`bun-console`, `surefire-console`).
  - A record stream is decoded into the run at its close, and no final test report is read. The
    `crucible-events` shape is newline-delimited JSON: a `run-start`, one `test-end` per test and a
    `run-end` with the runner's totals. A run whose tests disagree with its `run-end`, that has no
    `run-end`, holds lines that cannot be decoded or was cut at `ingest_body_bytes` is stored
    flagged incomplete. An aborted streamed run keeps the tests it streamed.
  - The Runs tab's running card shows a progress bar, done of total, the current file, the
    failures so far and the timer. It opens a live drill-in at `/run/<runId>` that lists each
    failure as it happens and becomes the run's own page when the run settles. The agent's card
    reads `running N/M · <file>` from the same state, which `GET /api/v2/runs/<runId>/live` serves.
  - Each stack's runner streams. Python's own unittest runner, `subtest_runner.py`, writes the
    stream: the python client no longer uses xmlrunner, and `unittest-xml-reporting` leaves the
    `dev` extras. A pytest run keeps its JUnit report. bun relays `bun test`'s console to the
    `bun-console` view codec and keeps its JUnit report as the record. Vitest and Playwright stream
    through the shipped reporters. rust streams through nextest, arduino through its native
    harness, maven shows its surefire console live, and go streams `go test -json` (see "Stack
    declaration changes").
- **The install ships Vitest and Playwright reporters.** `reporters/vitest-crucible.ts` and
  `reporters/playwright-crucible.ts` land under `<target-dir>/clients/`. The bun client names that
  directory to a run in `CRUCIBLE_REPORTERS`, so a project's Vitest or Playwright config adds the
  reporter from it without naming a machine path. The reporter writes the `crucible-events` stream
  to the file `CRUCIBLE_STREAM` names, and a script declares it in its `crucible.targets` entry
  with `"stream": {"codec": "crucible-events", "path": "env:CRUCIBLE_STREAM"}`.
  - A Vitest run states no total up front, so its live view shows a count with no total.
  - The Playwright reporter files one test per scenario and browser, from its last attempt, with
    its Gherkin steps under it, so a BDD run is counted by scenario, not by step.
- **The board decodes every stack's reports.** Every client sends its runner's own reports to
  `POST /api/v2/runs` and parses nothing itself: its JUnit or stream, its coverage report (`lcov`,
  `jacoco` or `go-coverprofile`) and its captured output, inline. The stored run names the codec
  that decoded it, and every figure a client prints is the board's answer.
  - `data` may be one report or a list of them, merged into one run. A report that cannot be
    decoded is skipped with a warning, and coverage that cannot be decoded is dropped with one.
  - No client posts to `/api/v2/runs/parsed` any more.

- **Every client has a `lint` verb.** `python`, `bun`, `rust`, `go`, `mvn` and `arduino-crucible.py lint
  [--agent ID] [--cycle N]` run the linter a project declares in a `[lint]` table of its `crucible.toml`
  (`command`, a list; optional `format` and `name`) and, with `--agent`, file its output on the compile
  route as a lint record carrying `lint`, `format` and `runnerExit`. The linter's exit is the verdict.
  - The table resolves as `[gate]` does: the project's file, then the install's. A project with no file
    of its own inherits an install-wide `[lint]`, which replaces its stack's default.
  - The defaults: rust runs `cargo clippy --workspace --all-targets --all-features -- -D warnings`, go
    runs `go vet ./...` in each module. Other stacks have none, and answer `skipped: not-declared`.
  - Each `pre-merge-gate` gains a fail-fast lint stage in its own order: python and bun `check` → lint
    → tests, arduino `compile` → lint → tests, rust lint → regression, go lint → its regression run,
    maven lint → docker-up. A failing lint stops the gate with `lint-gate-abort`; nothing declared
    goes on with a `lint-not-declared` warning; `--skip-lint` skips the stage.
  - `runs` and `run` word a lint record as `lint` and its tool; its brief keeps `kind: "compile"`.
  - `check`'s next step names `lint`; a clean lint's names `test`, a failing one's `lint` again.
  - The shipped `crucible.toml` documents `[lint]` in a commented block and declares none.

- **A lint finding reaches the board as a marked compile record.** A linter's run posts to
  `POST /api/v2/runs/compile` with `lint: "<tool>"` and the linter's `runnerExit`, and is stored as a
  lint record: a compile event carrying its linter's name, with no new kind, route or column.
  - The linter's exit is the verdict: a clean exit with no output is filed clean, and a non-zero exit
    whose output records no error gains one synthetic error naming the exit. A lint record answers
    `LINT FAILED — N errors, M warnings` or `LINT OK — M warnings`.
  - Two decoders, `ruff` and `clippy`, and the hint aliases `go vet` and `clang-tidy`. On a lint post
    stating its exit, gcc's no-error fallback to raw is off, so clang-tidy warnings are decoded.
  - The Compile tab draws a Lint group beside the Compile group, each headed with its count. A lint
    card names its tool, carries a broom glyph and reads `N lint errors` (`1 lint error` for one) or
    `lint clean`; its drill-in is headed `<tool> lint` and shows each finding's rule code.
  - `/api/v2/status` gains `lastLint`, and `lastCompile` never holds a lint record. The projects
    rollup gains `lastEventNotLint`, so a project's status line reads as if lint records did not
    exist. Lint records count toward retention as compile records do.
- **A run's coverage is kept and shown file by file.** The board keeps each file of a green run's
  coverage report with the run: its name, its lines and, where the report states them, its
  functions. The Coverage tab lists the files of the project's latest green coverage run beneath
  its totals, least covered first, and a test run's own page shows one coverage line above its
  test tree that unfolds the same table. A run of more than 50 files opens on its first 50, with
  one `show all` control.
  - An `lcov` file is an `SF:` record and a `go-coverprofile` file is a file of the profile's
    blocks, with lines only. A `jacoco` file is a class, since the CSV names no source file.
  - A row shows the name without the directories every file of the run shares. A name too long
    for its cell is cut on the left, and the row's hover title is the whole name. On touch media
    the name is shown whole and wrapped instead.
  - `GET /api/v2/events/<id>?depth=coverage` reads a run's files without its tree or its raw
    output: `coverageFileCount`, `coverageFiles` and `coverageRoot` inside `event`. `&files=<n>`
    answers only the first `n` files. `?depth=suites` carries `coverageFileCount` when the run has
    files.
  - The answer of `POST /api/v2/runs` gains `coverageFileCount` and `coverageFiles` (the first 10
    files) in its `run` block when the run kept files.
  - A failing run keeps no coverage and so no files. A run filed before this change, or through
    `/api/v2/runs/parsed`, has totals only, and the board says `no per-file coverage for this run`.
  - A run's coverage keeps only the files inside the run's tree. A file whose name climbs out of
    the run's tree, such as `../../tmp/x/c.mjs`, is not kept, and the run's `lines` and `functions`
    totals are the sums the report states, less the counters of the files left out, each percent
    taken from what remains. An absolute name is kept. A report whose every file lies outside the
    run's tree keeps no coverage, with one `coverage-dropped` warning.
- **A coverage run's envelope names its least covered files.** Every stack's run that kept coverage
  states a `coverage` block in its envelope: `lines` and `functions`, the run's percents
  (`functions` absent for a run with no functions axis), then `event`, the run's id, `fileCount`,
  how many files the run has, `moreFiles`, how many of them are not listed, and `files`, its 10
  least covered files, least covered first.
  - A row of `files` is `file`, `linesPercent`, `linesCovered`, `linesTotal`, `functionsPercent`,
    `functionsCovered` and `functionsTotal`. The three function keys are null for a file with no
    functions axis. Every figure is the board's own.
  - A run whose answer carries no files states `lines` and `functions` alone. A run that kept no
    coverage states no block.
  - `run <event-id> --files <n>|all` lists a stored run's files in the same block, after
    `failingTests`: the `n` least covered, 10 by default, or every file with `all`. A value that
    is neither is refused before any request, exit 2. A run without files prints as before, and
    a file list that cannot be read refuses the verb.
  - A gate composed of several runs states `coverageRuns`: one row per run whose envelope carried
    a block, in the order the runs ran. A row is `suite`, the whole-suite label or the suite's
    target, `stack`, then the block's own keys. The key is absent when no run carried a block,
    and the gate states no total across its runs. A gate that is one run alone prints that run's
    envelope, with its `coverage`.
- **`test` runs the script a bun project marks.** A `crucible.targets` entry marked `"test": true` is
  the script every `test` runs, with the files and `--name` passed on in the flag its framework takes
  (`-t` for `bun-test` and `vitest`, `--grep` for `playwright` and `playwright-bdd`). The run carries
  the entry's framework. With no files, `test` runs the whole script. With no entry marked, `test`
  runs `bun test`, as before.
- **The bun gate runs every declared framework.** `pre-merge-gate` runs each `test:` script whose
  entry names a framework other than `bun-test` (Vitest, Playwright) as a suite of its own, filed under
  the tier its name names, with its own row, counts and outcome, and its counts in the gate's totals.
  Before this, such a target was reported as covered by `bun test` without running.
  - The whole `bun test` run is skipped only when the package declares at least one bun suite and
    every bun suite, excluded ones included, runs under another framework. The envelope's
    `wholeSuite` field then says so.
  - `--suites <target>` on a non-`bun-test` target runs only that target.
  - These suites measure no coverage, and the gate warns of none.
  - The other stacks' gates are unchanged.
- **The Go client compiles and measures coverage.** `check` runs `go build ./...` in the module
  `test` resolves; `check --tests` compiles every package and test file instead, running no test and
  no vet check. With `--agent`, a failing compile is filed as one compile run of format `go`; a clean
  one files nothing. `--coverage` on `test` and `regression` writes each module's coverprofile in the
  run's own reports dir and sends them all with the run's close, codec `go-coverprofile`.
  - Go coverage is statement coverage, stored on the run's `lines` axis: covered statements over all
    statements, a block listed more than once counted once. The run has no functions axis.
  - The client adds no `-coverpkg`. A project that wants it sets `GOFLAGS=-coverpkg=./...`, which
    every `go` command the client runs inherits.
  - A `--coverage` run is refused before it opens when the board's health does not list
    `go-coverprofile`. When a module's profile was not written, the run is closed with no coverage
    and a `coverage-not-measured` warning naming the module.
- **A Go project declares its tiers by build tag.** The Go client's tier verbs, `unit`, `module`,
  `integration`, `e2e` and `bdd`, run a tier the project declares with `//go:build <tier>` in a
  `_test.go` file that declares a test. A tier verb runs only the tests its tag adds, never an
  untagged test, into one run filed under its tier. A tier no module declares is refused, and so is a
  tier test whose name is also declared in a test file the untagged build compiles, since `-run`
  cannot select it alone. `regression` runs the untagged tests and then every declared tier's tests,
  in one run. The `pre-merge-gate` runs each declared tier as a suite with its own row, filed under
  that tier, beside the `untagged` row, the whole run, filed under `regression`; `e2e` is listed and
  excluded.
  - The Go client's `check --tests` also compiles each declared tier's test files under its tag
    (`-tags <tier>`). Every compile runs, and the failing ones are filed as one compile run, each
    error once.
  - The Go client's `unit` run carries the `unit-run-wall-exceeds-cpu` warning when it spends its
    wall time waiting, as the other clients' `unit` runs do.
- **A Go run ticks its progress.** While the relay lands no batch, a Go run posts `running N/M`,
  with N its top-level test results so far and M its listed total (`running N` when its listing
  failed), as every other stack does. Subtests are not counted. Under a gated run, the ticks are
  observed by the run's gated identity.
- **A release's notes are drafted from the board.** Every client's `release-notes --release <label>`
  drafts the release's `CHANGELOG.md` section: its `## [<label>] - YYYY-MM-DD` heading, then one
  `### Changed` line per CR the release completed, each carrying the CR's title and its id, in the
  order the CRs landed. The lines are a draft, to be edited and sorted into their groups before the
  notes are committed.
  - `--format markdown` prints the section alone, ready to paste. Under `toon`, the default, and
    `json`, the envelope carries the section as `lines`, with `release`, `state`, `date` and
    `count`.
  - The heading's date is the UTC day the release shipped, else today's UTC date.
    `--date YYYY-MM-DD` sets it.
  - A title is the CR's latest merged plan's, else its queue entry's, and is written on one line.
    A CR with neither is its id alone.
  - The verb only reads the board and takes no `--agent`.
- **A project registers itself on the board.** Every client's `project-create --project-dir <root>
  --name <name> --token <token> --agent <id>` creates the project, or finds it, and prints its key.
  The key is derived from the token, so a re-run with the same token answers the same project with
  `created: false`, whatever its `--name`. A UUID key already in the project's `.env` is used and
  never replaced; one the board does not know, or whose project is archived, is refused.
  - `--project-dir` is required: the verb never looks for the root in the working directory or git.
  - The same call registers `--agent` as the project's ORCHESTRATOR and seeds its metadata:
    `PROJECT_TOKEN`, `PROJECT_ACRONYM` (with `--acronym`) and each `--set KEY=VALUE`.
  - `--write-env` writes `CRUCIBLE_PROJECT_KEY=<key>` into `<root>/.env` when its key line is
    empty or missing, keeping every other byte. Without it, `.env` is never written.
- **`runs` and `run` read stored runs back.** Every client's `runs --cycle <id>` or
  `runs --release <label>` lists that cycle's or release's stored test and compile runs, newest
  first, a compile row with its errors and warnings and a test row with its counts.
  `run <event-id>` shows one run of the client's own project, with its failing tests. Both only
  read the board and take no `--agent`.
- **The python client runs a pytest project.** `[python] runner = "pytest"` in the project's own
  `crucible.toml` (or `"unittest"`, the default) chooses the runner for `test`, `regression`, the
  tier verbs and `pre-merge-gate`, and `--runner <name>` overrides it for one call. A value that is
  neither name, or `pytest` with an interpreter that cannot import it, is refused before anything
  is posted. A pytest collection error is filed as a failed test. A run whose passing subtests
  pytest left uncounted carries a `subtests-uncounted` warning.
- **An arduino agent can run only its own native tests.** `test` and `unit` take
  `--tests <stem> …`, handed to `make` as `TESTS`, and `--name <names>`, handed to `make` as
  `TEST_NAME` for Unity's `-f`. Ill-formed input is refused with `narrowing-refused` before
  anything reaches the board. The tier verbs, `regression`, `auto-ingest` and the gate never
  narrow.
- **A scoped re-run after a red gate can close the CR.** `pre-merge-gate --suites <targets>` runs
  only the named declared suites. Each gate milestone records its `scope` (`full` or `scoped`) and
  one `suites` entry per suite it ran, with its outcome, counts and failing tests, and
  `GET /api/health` states `milestones: {gate: ["scope", "suites"]}`. `cr-close` judges suite by
  suite: the latest full gate is the base, and a later result for one of its suites replaces that
  suite's. Every envelope also states `events`, the ids of the runs the call filed.
- **The arduino stack's compile errors are decoded.** The board gains a `gcc` compile codec for
  GCC and g++ diagnostics and both linker shapes of `undefined reference`, and the arduino client
  names it on its compile ingest. A `note:` belongs to the diagnostic above it. A `gcc` report with
  no error falls back to the raw report, so a failed build never reads clean. The Compile pane
  omits a missing line or column instead of printing `undefined`.

### Changed

- **A client with no board declared refuses.** A client whose project and install `crucible.toml`
  name no `[client] url` now refuses every verb that must reach the board, with one envelope naming
  each file and why it was passed over, instead of posting to the server's packaged port. The
  shipped `clients/crucible.toml` declares no board; the installer writes the install's. An install
  with no local server must declare `[client] url = "http://<host>:<port>"`. An upgraded install whose
  file never named a board has none until `crucible-axi install` is re-run, which fills it from the
  local server's port. A verb that sends nothing still runs, and every client's `--help` ends with a
  "Board:" paragraph naming where its board comes from.
- **The `junit` readings follow the framework.** pytest's grouping by classname applies to a run of
  framework `pytest` whose report holds one suite named `pytest`, and bun's console reading to a run
  of framework `bun-test`, whatever the run's stack. A close that states no framework reads under the
  one its run was started with. A run that states none (any client older than 0.4.0) gets neither
  reading.
- **The python client states its runner as the framework.** Every run `test`, `regression` and each
  `pre-merge-gate` tier file states `pytest` or `unittest`. `auto-ingest`, which runs nothing, states
  the runner `[python] runner` declares in the project's `crucible.toml`, else `unittest`.
- **The store migrates to schema v25.** The runs filed through the `playwright` codec move to
  framework `playwright-bdd`, in the shape the stream stores: a suite per feature and browser, a case
  per scenario, its steps under it. They are recounted by scenario, not by step, so a run whose
  scenario failed with no failing step turns red. Each keeps `codec` `playwright` as the record of
  how it was filed. A suite's `feature` is now set only on a `playwright-bdd` run.
  - Days already folded into the rollups keep their step counts.
- **The specification view is chosen by framework.** The run detail opens a test run of framework
  `playwright-bdd` as feature → scenario → step, whatever its codec.
- **A bun project's `regression` and gate run the script it marks.** On a project whose
  `crucible.targets` entry is marked `"test": true`, `regression` and the `pre-merge-gate`'s
  whole-suite step run that script in place of `bun test`, filed under `regression`, and a full gate
  never skips that run. The gate runs every other declared bun suite on its own, whatever its
  framework, and records only the marked script's suite as covered by the whole-suite run. Coverage
  flags go only to a `bun-test` entry with `junit: flag` (or a script with no entry); any other
  script run with `--coverage` carries one `coverage-not-measured` warning. An unmarked project runs
  as before.
- **A client finds its board in the install when its project names none.** A client takes
  `[client] url` from the first `crucible.toml` that declares a non-empty one: the project's, then
  the install's. A file without one, or one that does not parse, is passed over, and when neither
  declares one the client refuses. Before this, a project file without `[client]` sent every verb to
  the server's packaged port and the install's file was never read. The limits and `[gate] skip`
  keep the first file that parses. An envelope names `context.board` only when the board differs
  from the install's declared `url`, or always when the install declares none.
- **A re-install fills in the connection an older install never wrote, keeping the live port.** An
  existing server `crucible.toml` with no `[server] port` gains the port its server boots on today,
  the template's own `port`, with no probe. An existing install `crucible.toml` with no `[client] url`
  gains the board url built from that port. Only an absent key is filled; a value already set, in
  any form, is never overwritten. The `[manifest]` stage names each file it filled with its key and
  value under `filled`, and each file it could not safely touch with the reason under `notFilled`.
  The range is probed only for a server file the install lays down fresh.
- **The project's ruff rule set is pinned.** `pyproject.toml` declares `[tool.ruff.lint]` with
  `select = ["E4", "E7", "E9", "F"]`, so `ruff check` reads the same rules on every machine, and
  `ruff` joins the `dev` optional dependencies (`pip install '.[dev]'`). `clients`, `crucible_axi`
  and `tests` pass it clean. The installer's own tests now declare only ephemeral ports in the
  server templates they provision, never one in the shipped 3800–3899 window.
- **No project is anyone's default.** `[bun] package_dir` and `[python] runner` are read from the
  project's own `crucible.toml` only, never the install's. The bun client's `integrations/pi`
  fallback is gone: the package dir is `--package-dir`, then `$BUN_CRUCIBLE_PACKAGE_DIR`, then
  `[bun] package_dir`, then the project root. A declared package dir that holds no `package.json`
  is refused before anything is posted.
- **No client creates a project.** The arduino client no longer registers the key its `.env`
  names, so a run under a key no project holds is refused by every client. The envelope carries the
  board's `unknown project: <key>`, its `help[]` on registering a project, and a warning naming the
  `.env` the key was read from. The arduino client no longer reads `CRUCIBLE_PROJECT_NAME`.
- **`finish` refuses a release with no notes.** `scripts/release.sh finish` reads the version's
  `CHANGELOG.md` section as committed at the release branch's HEAD, through
  `scripts/release-notes.sh`, the extractor the release workflow also uses. It refuses, before it
  writes anything, when the section is missing or empty or its heading carries no date. Its
  provenance report reads the queue through `queue --format json`, which every client now accepts,
  and no longer lists voided CRs as work that never landed.
- **A gate files a python suite under the tier its start directory names.** When a gate's python
  suite is a `python -m unittest discover -s <dir>` script whose `<dir>` ends in a tier the gate
  covers (`unit`, `integration`, …), the gate runs it as that tier's verb, so the board shows its
  run as that tier. Any other start directory still runs as `regression`.
- **The suites declare their tiers by directory.** `test:client` is replaced by `test:client-unit`
  and `test:client-integration` (`tests/client/<tier>`), and `test:unit` / `test:integration` run
  `./tests/unit` and `./tests/integration` by path. The source-text classifier
  `scripts/test-targets.ts` is gone; a test's tier is the directory that holds it.
- **The client suite runs offline from its own caches.** Run `scripts/provision-test-caches.sh` once,
  online, to fill the suite's maven repository under `.cache/test-suite/`; the suite fills its go
  and uv caches there itself. The `dev` extra now also carries `hatchling` and `hatch-vcs`, so the
  suite builds its wheels with `--no-isolation`.

### Removed

- **⚠ The bun client's older declaration keys are refused.** A `package.json` declaring
  `crucible.reportPath`, `crucible.rawReport` or `crucible.testScript` is refused by `test`,
  `regression`, every tier verb and `pre-merge-gate`, before anything is filed. Declare
  `crucible.targets` instead:
  - `crucible.reportPath.<script>` becomes the entry's `junit` (`flag` or `env:<VAR>`);
  - `crucible.rawReport` becomes the entry's `stream`;
  - `crucible.testScript` becomes `"test": true` on the script's entry.
- **⚠ The `playwright` codec.** The board no longer accepts Playwright's JSON report: a
  `POST /api/v2/runs` naming `codec: "playwright"` is refused with 400 `unknown codec: playwright`,
  and nothing is stored. `GET /api/health` no longer lists `playwright` under `codecs.test`, which
  now lists `crucible-events`, `go-test`, `junit` and `nextest`. A
  Playwright run files through the shipped reporter's `crucible-events` stream instead.

### Fixed

- **A filed lint run is named in its envelope's `events`.** `lint --agent` lists the board's event
  for its run in `events`, as every verb that files a run does; `events` stays empty when nothing
  was filed.
- **The Runs tab stays responsive while a run streams.** A streamed batch updates only the running
  cards, which sit in a container of their own; the timeline of settled runs is no longer rebuilt
  and re-styled on every batch. The timeline's rows skip their style and layout while off screen.
  The same holds on the home timeline.
  - A run card's agent id wider than the card now ends in an ellipsis inside the card.
  - The dashboard no longer loads the Tailwind browser runtime. What it generated (its theme
    variables, base reset and two utilities) is served as a static, vendored stylesheet
    (`/vendor/tailwind-4.2.4.css`) linked after the dashboard's own, so a class name entering the
    page no longer rewrites a stylesheet. The page looks as before.
- **A run keeps the stack it was made on.** Every client states its stack on every ingest, and the
  board carries a run's start stack and tier onto the event that closes it. A closing ingest whose
  stack, tier or framework differs from its start's is refused with 400, and nothing is written.
  `stack` now comes back on the events list and every brief, not only on the detail read.
- **Every python subtest is counted, pass or fail.** A unittest run counts each passing subtest as
  its own case, so a suite's total no longer shrinks when its subtests pass.
- **A python project's coverage config decides what is measured.** With no `--cov-source`, the
  python client reads the project's own coverage.py configuration. When it declares what to
  measure, the run passes no `--source`; when it declares nothing, the run measures the project
  root and warns `coverage-source-undeclared`. An earlier run's coverage data is erased first, so
  it is never merged into the next run.
- **An interrupted run leaves nothing behind.** A SIGINT or SIGTERM anywhere in a test verb's run
  removes the agent's run identity, aborts the opened run and exits 128 plus the signal number, with
  one envelope naming the signal. A signal during the ingest lets the ingest finish first, so the
  results the runner earned are kept.
  - An interrupted runner's whole process tree is taken down, so a server it started no longer
    outlives it.
  - The bun client gives every test runner it spawns a run-scoped `TMPDIR` and removes it when the
    runner exits.
  - A runner that exits non-zero with an empty report is a failure, never a `total: 0` run.
- **A runner that failed is never filed as green.** Every client sends its runner's exit code with
  each test ingest as `runnerExit`. When it is non-zero and the report records no failure, the
  board adds one failing case, suite `runner`, case `exit <n>`. A verb exits non-zero whenever its
  runner did or its run has a failure, and each bun test file that fails to load is a failing case.
- **A bun test run refuses an entry that names no test.** `bun-crucible.py test --tests` reads its
  entries as paths relative to the package directory. When one names nothing that exists
  (`tests-not-found`) or names a file that is not a test (`tests-not-a-test-file`), nothing runs,
  no run is opened, and one envelope lists the refused entries; before, bun read a missing entry as
  a file-name filter that matched nothing and ran the rest green. The entries reach `bun test` as
  `./` paths, so an entry no longer also selects other files whose path contains it. A script the
  `crucible.targets` table marks as `test` still receives the entries unchanged, as its runner's
  filters.
- **A python run through a symlinked install imports the project's own modules.** When the
  install's `clients` directory is a symlink, the python runner still puts the working directory
  first on the module search path, so a project's tests import its own modules (CR-CRU-260).
- **A rust project outside git takes no gate lock.** The rust gate lock is no longer placed in the
  parent directory of a project outside git, where every such project shared it. Such a run goes
  on unlocked and says so on stderr.
- **A dropped connection is answered.** When the board resets or drops a connection mid-request, a
  client answers `connection lost: …` naming the board instead of failing with a traceback. It
  reports the run as it reports one an unreachable board never took, and tries to abort the open
  run: `run-aborted` when the board takes the abort, `run-left-open` when it cannot reach the board
  either, and a warning that the board may hold the run when it was already settled.
- **A gate decision and a release are reported as they happened.** `gate-respond` judges a decision
  by whether the step it answered moved on, so a decision no-mistakes accepted is recorded and
  reported as accepted even when the wait ran out. A held run's report names the reattaching
  command, `gate-run --intent "<intent>"`. A gate snapshot posted with no release keeps the release
  of the run's earlier snapshots, and `history --release` tells a planned release the project holds
  from an unknown one.
- **Board fixes.**
  - On a phone, a tap on a history cycle line opens its runs: `→ Runs` sits only in the expanded
    runs there, and on a touch screen the pill has a target of at least 44 px wherever it shows.
  - A milestone, gate or compile result is never drawn as a run chip on a cycle line, the collapsed
    cue counts only test runs, and an aborted run's chip reads `aborted`. The project's status line
    reads its newest test run or compile result, never a `0/0` milestone.
  - The run detail's failure jump counts the failures not yet opened (`▸ 1 more failure`), its first
    press opens the first failure, and once every failure has been opened it reads
    `▸ failure k of N`.
  - An agent's card follows its streaming run's live counts from the first batch.
  - An agent's card keeps a long running file inside it: the count stays whole and the path is cut
    from its start, with the whole path as its hover title.
  - A tombstoned agent's runtime is never negative.

### Stack declaration changes

The stack declaration schema:

- **The installer ships `crucible-declaration.schema.json`, version 3.** It lands beside the clients
  at `<target-dir>/clients/crucible-declaration.schema.json` (`~/.crucible/clients/` by default).
  An upgrade overwrites it; an uninstall leaves it, like every fleet file.
- **The manifest lists it.** `crucible-clients.json` gains `declaration_schema: {path, version}`,
  the version read from the packaged copy. A packaged schema that is missing, is not JSON or has no
  integer `version` fails the install fail-fast, naming its path.
- **The writer rule.** A declaration writer writes only the stacks and fields it knows. It warns
  when the schema's `version` is newer than the one it was built for. It never removes a field it
  does not know. With no schema installed it writes nothing it cannot check.
- **Version 2 adds the `go` stack.** `crucible-declaration.schema.json` gains a `go` stack, which
  reads no `[targets]` entry and declares only its `[go] module_dir` table.
- **Version 3 exempts the marked entry from the bun gate's key rule.** The bun `entry.key.gate`
  descriptor gains `"marked": "exempt"`, and the bun `marker` descriptor gains
  `"read_by": ["test", "regression", "pre-merge-gate"]`: `test`, `regression` and the gate read
  the marked entry. A reader computing the gate rule from version 2 would refuse it.

For the bun stack (`package.json`'s `crucible` block):

- **Refused keys.** `crucible.reportPath`, `crucible.rawReport` and `crucible.testScript` are refused,
  with or without `crucible.targets`, by every verb and by `pre-merge-gate` before its tsc step. The
  refusal (`declaration-refused`) names each key and what replaces it, exits non-zero and files
  nothing.
  - `reportPath.<script>` becomes `crucible.targets.<script>.junit`.
  - `rawReport` becomes `crucible.targets.<script>.stream`.
  - `testScript` becomes `crucible.targets.<script>.test: true`.
- **The `"test": true` marker.** `test`, `regression` and the gate (`pre-merge-gate`) read the
  marker; the tier verbs ignore it.
  - Each of them refuses it when two entries carry it, when it is anything but `true` (an unmarked
    entry omits the field, so `false` is refused too), or when the marked script is missing from
    `scripts` or has an empty body. The gate refuses before its tsc step, posting nothing.
  - The gate also refuses, before its tsc step, a marked entry whose own entry is refused, and a
    marked entry whose key names a tier the gate excludes (`test:e2e`), which `regression` runs.
  - `--name` is passed as `-t` to `bun-test` and `vitest`, and as `--grep` to `playwright` and
    `playwright-bdd`.
- **The gate.**
  - `pre-merge-gate` runs each non-`bun-test` target as its own suite.
  - It refuses a non-`bun-test` entry whose key is not a `test:` script, or is a `test:` key with
    no script of that name in `scripts`, because it could not otherwise run it. The marked entry is
    exempt: it is the gate's whole-suite run.
- **Playwright's JSON report.** A Playwright config needs no `json` reporter: the client no longer
  points one (`PLAYWRIGHT_JSON_OUTPUT_NAME`) into a stream run's reports dir, and the board no longer
  reads it. Remove the `json` reporter from the config. The `junit` reporter stays, still pointed by
  `PLAYWRIGHT_JUNIT_OUTPUT_NAME`.
- **Model B surfaces to reword.** The `block-direct-bun-test` hook and the bun agent templates name
  `crucible.testScript` and `crucible.reportPath`. They should name the `crucible.targets` entry's
  `"test": true` marker and its `junit` instead.

For the python stack (`crucible.toml`):

- **`auto-ingest` reads `[python] runner`.** It states that runner as the run's framework, so a
  pytest project that files through `auto-ingest` declares `[python] runner = "pytest"`. With nothing
  declared, its runs state `unittest` and get no pytest grouping. A declared value that is neither
  `pytest` nor `unittest` is refused, with an envelope and nothing posted, as the running verbs
  refuse it. `auto-ingest` takes no `--runner` and does not check that pytest imports.

For the rust stack (`crucible.toml` and `.config/nextest.toml`):

- **Every run streams through nextest.** With an agent, `test`, `unit`, `integration`, `e2e`,
  `regression-ingest`, `smoke-test`, `docker-e2e-gate`, `workspace-regression`, `regression` and
  `pre-merge-gate` list their tests, run them with nextest's `libtest-json-plus` stream on, and the
  board files the run from that stream. They no longer file nextest's JUnit report; `auto-ingest`
  still does.
- **The `[targets.<profile>]` table.** A project declares its runs in its own `crucible.toml`, keyed
  by nextest profile, with bun's `crucible.targets` vocabulary. The rust entry is
  `framework = "nextest"` with `stream = { codec = "nextest", path = "stdout" }`. Undeclared
  profiles (no entry, or no `crucible.toml`) stream by default as if they declared it. Another
  stack's entry (one naming another stack's framework, `go-test` included) is now skipped rather
  than refused. Any other entry, or a project file that does not parse, is refused before anything
  runs. The install's file
  never declares.
- **The standard profiles.** A scaffold sets up `default` and `ci` (every test but the docker tier)
  and `e2e` (the docker tier alone, run by `docker-e2e-gate`) in `.config/nextest.toml`. A declared
  tier profile no longer needs a `junit` table.
- **The minimum nextest.** cargo-nextest 0.9.130 or later is required; an older one, or one whose
  version cannot be read, is refused before anything runs.
- **`--ignore-run-fail` is retired.** `workspace-regression` and `regression` refuse it: a coverage
  run now always writes its lcov with `cargo llvm-cov report --failure-mode all`.
- **A board that lists no `nextest` under `codecs.stream`** refuses the run before anything runs.
- **The gate's clippy step is its lint stage.** `pre-merge-gate` runs `lint` first, whose rust default
  is the same workspace clippy command, so a project with no `[lint]` lints as before. A declared
  `[lint]` replaces it. Model B's stack files read the gate's envelope; the mapping:

  | Before | After |
  |---|---|
  | `stage: "clippy"` | `stage: "lint"` |
  | `errors`, `lints` | `errors`, `lints` (unchanged), null when the board refuses the lint post |
  | `clippy-gate-abort` | `lint-gate-abort`, the same in every client |
  | `--skip-clippy` | `--skip-lint`; `--skip-clippy` stays as its alias |
  | `CARGO_BUILD_JOBS` env | unchanged |

  `clippy` and `workspace-clippy` keep their arguments; their records now carry `lint: "clippy"`,
  and a failing `clippy` exits non-zero.

For the arduino stack (`crucible.toml` and the native `Makefile`):

- **A declared target streams its tests.** A project declares a native run in its own
  `crucible.toml`, keyed by native dir (`--dir`, relative to `--project-dir`) joined by `/` to the
  make target: `[targets."tests/native/junit"]` with `framework = "arduino-native"` and
  `stream = { codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }`. Every field is required;
  `junit`, `console` and `coverage` are refused, as is a project file that does not parse. Another
  stack's entry is skipped, and `go-test` now joins that skip set: a `go-test` entry, refused before,
  is skipped. An undeclared target runs as before.
- **The `CRUCIBLE_STREAM` make contract.** On a declared run with an agent, `make` is handed
  `CRUCIBLE_STREAM`, the absolute `<REPORTS_DIR>/crucible-events.ndjson`, emptied first. The
  harness appends one `test-end` line per test as it ends (`pass`, `fail` or `pending`), in one
  write, flushing after each line. It writes no `run-start` and no `run-end`: the client appends the
  `run-end` from the run's `TEST-*.xml`, which the harness still writes. When the variable is unset,
  the harness writes nothing.
- **A board that lists no `crucible-events` under `codecs.stream`**, or no `lcov` for a coverage
  run, refuses a declared run before anything runs.
- **Model B surfaces to update.** Native harness templates adopt the stream; Crucible ships none.

For the maven stack (`crucible.toml`):

- **The `[targets.<tier>]` table.** A project declares a tier's console in its own `crucible.toml`,
  keyed by the client's tier vocabulary (`unit`, `module`, `integration`, `e2e`, `bdd`,
  `regression`; `test` reads `unit`, and `pre-merge-gate` reads `regression`). The maven entry is
  `framework = "surefire"` with `console = "surefire-console"`. Both fields are required; `junit`,
  `stream` and `coverage` are refused, as is a project file that does not parse, before any board
  call, `docker-up` or maven. Another stack's entry is skipped, and `go-test` now joins that skip
  set: a `go-test` entry, refused before, is skipped. A tier with no entry runs as before.
- **The `surefire-console` view codec.** A declared console is read on the board by the
  `surefire-console` view codec. A board whose health lists no `surefire-console` under
  `codecs.view` refuses a declared run before anything runs; a health that cannot be read refuses
  nothing.

For the go stack (`crucible.toml`):

- **The `[go] module_dir` table.** A project may declare the directory holding its `go.mod` as
  `[go] module_dir = "<dir>"`, relative to the project dir. `test` reads it after `--module-dir`,
  `GO_CRUCIBLE_MODULE_DIR` and the nearest `go.mod` at or above the working directory. A project
  file that does not parse declares nothing. `regression` and `pre-merge-gate` read no declaration:
  they run every module under the project dir (skipping `vendor`, `testdata`, `node_modules` and
  hidden dirs) into one run.
- **`TestMain` runs twice per run.** The `go test -list` that counts the run's total builds and
  starts every test binary once more, so a package's `TestMain` runs twice: once for the list and
  once for the run. A `TestMain` with side effects should tolerate that.
- **Below Go 1.27 the board reads the text form.** That form cannot tell a `t.Log` line from a
  `t.Error` line. So a test's log lines are carried in its failure message, and a parent's own
  error beside a failing subtest is carried by the subtest's failure, not counted as its own case.

## [0.3.0] - 2026-10-10

38 change requests (wave 7).

### Upgrading

- **The store migrates itself.** The first 0.3.0 boot upgrades a 0.2.x store from schema v13 to
  v20. Before migrating, it writes a recovery copy beside the store,
  `crucible.db.pre-upgrade-<epoch>`. Each step runs in its own transaction, and the boot log
  names the migration and the backup. A store written by a newer build is refused rather than
  touched.
- After upgrading the `crucible-axi` package, run `crucible-axi install` to lay the clients down
  again.

### Added

- **Workflow is two panes: Now and History.**
  - Now shows the work in flight, including a running gate as a live run whose held step reads
    "awaiting your decision".
  - History is told by release, with waves folded inside each release. It shows only the past,
    with a count of what is still pending.
  - A cycle's recorded change sits beneath its line.
- **A gate's decisions are recorded** beneath its step ladder, and a sealed gate summarises them
  in History.
- **Responsive layout.** The phone band is one column with nothing hidden, the tablet band stacks
  the pane while the main column stays, and every tab (Roadmap, Workflow, Runs, Coverage, Compile,
  BDD) reads at both sizes.
- **Analytics.** SCRUM velocity in the Project band, read per day or per week; a release burndown
  that fills its pane and draws the projection; velocity and the forecast follow the release so
  far.
- **BDD.** The tab is an index of runs, with one Gherkin renderer that reads as a specification.
  The e2e suite reaches the board with its scenarios intact.
- **Clients:**
  - `queue --fields` shows each CR's place in the plan, with a `warning` column; `--full` shows
    every column.
  - A new `history` verb, in all five clients, lists releases with their CRs and what is pending.
  - Test runs are filed per cycle with `--cycle`, and release verification under its release with
    `--release`.
  - A project can declare the gate steps it never runs in `crucible.toml` `[gate]`, so `gate-run`
    no longer needs `--skip` on every call.
- **A project carries its own metadata,** mirrored from the project's own settings.

### Changed

- **⚠ The connection is configuration now, not environment.**
  - `$CRUCIBLE_PORT` and `$CRUCIBLE_HOST` are no longer read. The server takes its listener from
    the `[server]` table of the `crucible.toml` beside its database, falling back to the shipped
    default (`127.0.0.1:3849`).
  - The clients no longer read `$CRUCIBLE_URL` (or arduino's `$CRUCIBLE_BASE`). They take the
    board from the project's `crucible.toml` `[client]` table.
  - If you set any of these variables, move the value into the file.
- **`status`** shows the work in flight, not the project's history.
- **Plans** grow only by fix cycles, and a skipped cycle is recorded as a failure.
- **Storage and reads.** A run's detail is stored as rows, not JSON text. A list read loads no
  run's detail, and a plan read is cheap enough that analytics need no cache.
- **Release process.** Every push to a `release/**` or `hotfix/**` branch is the TestPyPI and npm
  dry-run rehearsal (`scripts/release.sh checkpoint` only re-runs one), and a rehearsal is
  versioned as the release it rehearses (`0.3.0.devN`, not `0.2.3.devN`).

### Fixed

- **The board:**
  - The agent card tells the truth about the agent.
  - A heat-strip click brings its test into view.
  - A voided CR's row is struck through and names its state.
  - The phone Compile pane no longer collapses.
  - The history cycle row is clickable where it looks clickable.
  - The Projects manager drawer fits its width, and each setting says what it does.
  - A run's detail stays responsive while agents are running.
- **The clients:**
  - Interrupting `gate-run` (SIGINT/SIGTERM) always removes its run identity from the board, even
    when the signal lands while the identity is still being opened.
  - A closed output pipe (`| head`) no longer leaves a run open.
  - Each test run keeps its reports to itself, and a run nothing will file is closed at once.
- **CI passes on a clean runner again:**
  - the client tests no longer read a developer's configuration;
  - the e2e drive counts the phone feature once per browser engine;
  - the WebKit phone tap is engine-neutral.

[1.0.1]: https://github.com/anthill-tec/crucible/compare/1.0.0...1.0.1
[1.0.0]: https://github.com/anthill-tec/crucible/compare/0.5.0...1.0.0
[0.5.0]: https://github.com/anthill-tec/crucible/compare/0.4.0...0.5.0
[0.4.0]: https://github.com/anthill-tec/crucible/compare/0.3.0...0.4.0
[0.3.0]: https://github.com/anthill-tec/crucible/compare/0.2.2...0.3.0
