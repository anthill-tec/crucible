# The dispatcher's commands: an example of each

Each command of [the contract between the dispatcher and Crucible](CONTRACT-dispatcher-and-crucible.md), §5, with its answer, and each refusal with its reason, as the client gives them.

Made from real calls against a scratch board by `tests/client/fleet/integration/test_the_dispatcher_command_examples_are_made_from_real_calls.py`. Never edit it by hand: when the commands change, the test fails, and the file is written anew with `DISPATCHER_EXAMPLES_WRITE=1` set for that test.

Every answer is an envelope that says `ok`; a command exits non-zero when it is refused. **A refusal's exit:** 2 when the call itself is wrong, a field missing or not allowed, so that sending the same again never helps; 1 for every other refusal: a folder with no report in it, or with one that can't be read, a run that needs its cycle, a board that refuses, can't be reached or is busy. **Every refused answer also carries `resend`** beside `error`: `yes`, `no` or `check`, whether to send the same call again as it is (§6). An accepted answer carries none, and the words of `error` and the exit stay as they are. Send a refused call again only when its `resend` says `yes`; on `check`, look at the board first (the contract's §6).

**Placeholders:**

- `<client>`: the project's installed client
- `<project-dir>`: the project's root, where its `.env` and `crucible.toml` are
- `<board>`: the board's address, from the project's `crucible.toml`
- `<project-key>`: the project's key
- `<cycle-id>`: the active cycle's id
- `<session-id-N>`: a session's id, as the board gave it: N tells the sessions apart
- `<run-id-N>`: a stored run's id
- `<event-id>`: an orchestrator event's id
- `<time-ms>`: a time, in epoch milliseconds
- `<reports-folder>`: a folder of JUnit reports
- `<empty-folder>`: a folder holding no report
- `<missing-folder>`: a folder that is not there
- `<unreadable-folder>`: a folder holding a report that can't be read

## `session-start`: an agent starts

### Taken: an agent starts, with what is known of it

```
$ <client> session-start --project-dir <project-dir> --agent red-1 --role RED --actor agent --harness pi --provider anthropic --model claude-opus-4-5 --effort high --billing plan --plan max --cap-cost-usd 4.5 --cap-tokens 2000000 --cycle <cycle-id> --dispatched-by dispatcher-one --input-tokens 100 --output-tokens 10
```

Answer, exit 0:

```
axi:
  verb: session-start
  ok: true
  tier: none
  events: []
  session: <session-id-1>
  changed: true
  help[2]: session-state --session <session-id-1> --agent red-1 --state working — or blocked,session-spend --session <session-id-1> --agent red-1 --cost-usd <usd> — the spend so far
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings: []
```

### Taken: a start given whole as JSON

```
$ <client> session-start --project-dir <project-dir> --agent green-1 --report - <<'JSON'
{
  "version": 1,
  "role": "GREEN",
  "cycleId": <cycle-id>,
  "harness": "claude-code",
  "dispatchedBy": "dispatcher-one"
}
JSON
```

Answer, exit 0:

```
axi:
  verb: session-start
  ok: true
  tier: none
  events: []
  session: <session-id-2>
  changed: true
  help[2]: session-state --session <session-id-2> --agent green-1 --state working — or blocked,session-spend --session <session-id-2> --agent green-1 --cost-usd <usd> — the spend so far
  context:
    projectKey: <project-key>
    agentId: green-1
  warnings: []
```

### Refused: a role not in the list

```
$ <client> session-start --project-dir <project-dir> --agent planner-1 --role PLANNER
```

Answer, exit 2:

```
axi:
  verb: session-start
  ok: false
  tier: none
  events: []
  error: "role must be one of RED | GREEN | FIX | VERIFY | ORCHESTRATOR | report (got \"PLANNER\")"
  resend: no
  help[1]: session-start --help
  context:
  warnings: []
```

### Refused: no agent

```
$ <client> session-start --project-dir <project-dir> --role RED
```

Answer, exit 2:

```
axi:
  verb: session-start
  ok: false
  tier: none
  events: []
  error: "session-start needs --agent <id>: the agent the session is started for (sent as agentId)"
  resend: no
  help[1]: session-start --help
  context:
  warnings: []
```

### Refused: a time more than five minutes ahead of the board's clock

```
$ <client> session-start --project-dir <project-dir> --agent red-2 --role RED --started-at <time-ms>
```

Answer, exit 1:

```
axi:
  verb: session-start
  ok: false
  tier: none
  events: []
  error: "startedAt <time-ms> is more than 5 minutes ahead of the board's clock (<time-ms>); report it on a clock within that of the board's, or leave it out for the board's own"
  resend: no
  help[1]: session-start --agent red-2 --role RED — start the agent's session
  context:
    projectKey: <project-key>
    agentId: red-2
  warnings: []
```

### Refused: a CR that is not the cycle's

```
$ <client> session-start --project-dir <project-dir> --agent red-3 --role RED --cycle <cycle-id> --cr OTHER-1
```

Answer, exit 1:

```
axi:
  verb: session-start
  ok: false
  tier: none
  events: []
  error: "cr OTHER-1 is not the CR of cycle <cycle-id>, which is EXAMPLES-1"
  resend: no
  help[1]: "cycle <cycle-id> belongs to EXAMPLES-1: name that CR, or leave cr out and the cycle's CR is taken"
  context:
    projectKey: <project-key>
    agentId: red-3
  warnings: []
```

### Taken: an agent started for no cycle

```
$ <client> session-start --project-dir <project-dir> --agent report-1 --role report
```

Answer, exit 0:

```
axi:
  verb: session-start
  ok: true
  tier: none
  events: []
  session: <session-id-3>
  changed: true
  help[2]: session-state --session <session-id-3> --agent report-1 --state working — or blocked,session-spend --session <session-id-3> --agent report-1 --cost-usd <usd> — the spend so far
  context:
    projectKey: <project-key>
    agentId: report-1
  warnings: []
```

## `session-state`: its state changes

### Taken: the agent is blocked

```
$ <client> session-state --project-dir <project-dir> --agent red-1 --state blocked --message 'waits on a ruling'
```

Answer, exit 0:

```
axi:
  verb: session-state
  ok: true
  tier: none
  events: []
  session: <session-id-1>
  changed: true
  help[2]: session-state --session <session-id-1> --agent red-1 --state working — when the work goes on,session-spend --session <session-id-1> --agent red-1 --cost-usd <usd> — the spend so far
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings: []
```

### Taken: the agent works again, its session named by its id

```
$ <client> session-state --project-dir <project-dir> --session <session-id-1> --state working
```

Answer, exit 0:

```
axi:
  verb: session-state
  ok: true
  tier: none
  events: []
  session: <session-id-1>
  changed: true
  help[2]: session-spend --session <session-id-1> --cost-usd <usd> — the spend so far,session-state --session <session-id-1> --state blocked — when the work waits on something
  context:
    projectKey: <project-key>
  warnings: []
```

### Refused: a state not in the list

```
$ <client> session-state --project-dir <project-dir> --agent red-1 --state paused
```

Answer, exit 2:

```
axi:
  verb: session-state
  ok: false
  tier: none
  events: []
  error: "state must be one of working | blocked | done (got \"paused\")"
  resend: no
  help[1]: session-state --help
  context:
  warnings: []
```

### Refused: an agent with no open session

```
$ <client> session-state --project-dir <project-dir> --agent never-started --state working
```

Answer, exit 1:

```
axi:
  verb: session-state
  ok: false
  tier: none
  events: []
  error: agent never-started has no open session in this project
  resend: no
  help[1]: session-start --agent never-started --role <role> — start the agent's session
  context:
    projectKey: <project-key>
    agentId: never-started
  warnings: []
```

### Not taken: the board cannot be reached; send it again later

```
$ <client> session-state --project-dir <project-dir> --agent red-1 --state working
```

Answer, exit 1:

```
axi:
  verb: session-state
  ok: false
  tier: none
  events: []
  error: "connection failed: [Errno 111] Connection refused (is Crucible running at <board>? the address is `[client] url` from the project's crucible.toml, then the install's; with neither declaring one the client refuses)"
  resend: yes
  help[2]: "check the Crucible server is running / reachable at <board>",session-state --help
  context:
    projectKey: <project-key>
    board: "<board>"
    agentId: red-1
  warnings: []
```

### Not taken: the board is busy; send it again later

```
$ <client> session-state --project-dir <project-dir> --agent red-1 --state working
```

Answer, exit 1:

```
axi:
  verb: session-state
  ok: false
  tier: none
  events: []
  error: "the board was busy: another process held its store; nothing was stored, send it again"
  resend: yes
  help[1]: "the board was busy and kept nothing: send this again in a moment"
  context:
    projectKey: <project-key>
    board: "<board>"
    agentId: red-1
  warnings: []
```

## `session-spend`: its spend grows

### Taken: the spend, as running totals

```
$ <client> session-spend --project-dir <project-dir> --agent red-1 --input-tokens 1200 --output-tokens 340 --cache-read-tokens 56000 --cache-creation-tokens 7800 --thinking-tokens 910 --context-tokens 193485 --cost-usd 0.42
```

Answer, exit 0:

```
axi:
  verb: session-spend
  ok: true
  tier: none
  events: []
  session: <session-id-1>
  changed: true
  help[2]: session-state --session <session-id-1> --agent red-1 --state working — or blocked,"session-end --session <session-id-1> --agent red-1 --end-state done — the session's end, or abandoned"
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings: []
```

### Refused: no figure

```
$ <client> session-spend --project-dir <project-dir> --agent red-1
```

Answer, exit 2:

```
axi:
  verb: session-spend
  ok: false
  tier: none
  events: []
  error: spend is required
  resend: no
  help[1]: session-spend --help
  context:
  warnings: []
```

## `session-end`: it ends

### Taken: the agent's end

```
$ <client> session-end --project-dir <project-dir> --agent red-1 --end-state done --verdict 'PASS with two notes' --acs-met 5 --input-tokens 2400 --output-tokens 900 --cost-usd 1.37
```

Answer, exit 0:

```
axi:
  verb: session-end
  ok: true
  tier: none
  events: []
  session: <session-id-1>
  changed: true
  help[1]: unregister --agent red-1 — the end of the agent's work
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings: []
```

### Refused: an end not in the list

```
$ <client> session-end --project-dir <project-dir> --agent green-1 --end-state finished
```

Answer, exit 2:

```
axi:
  verb: session-end
  ok: false
  tier: none
  events: []
  error: "endState must be one of done | abandoned | unknown (got \"finished\")"
  resend: no
  help[1]: session-end --help
  context:
  warnings: []
```

### Refused: an end that differs from the one recorded

```
$ <client> session-end --project-dir <project-dir> --session <session-id-1> --end-state abandoned
```

Answer, exit 1:

```
axi:
  verb: session-end
  ok: false
  tier: none
  events: []
  error: session <session-id-1> has ended already; this end differs in endState
  resend: no
  help[1]: "session <session-id-1> has ended already, and an end is final; this end differs in endState"
  context:
    projectKey: <project-key>
  warnings: []
```

## `auto-ingest`: it ran tests

### Taken: a test run handed on

```
$ <client> auto-ingest --project-dir <project-dir> --agent red-1 --reports <reports-folder> --cycle <cycle-id>
```

Answer, exit 0:

```
axi:
  verb: auto-ingest
  ok: true
  tier: unstated
  events[1]: <run-id-1>
  run:
    passed: 1
    failed: 1
    pending: 1
    total: 3
    files: 1
  help[4]: cycle-done 1,status,run <run-id-1> — the run as the board filed it,runs --cycle <cycle-id> — the runs filed
  context:
    projectKey: <project-key>
    agentId: red-1
    cycleId: <cycle-id>
  warnings: []
```

### Taken: a run of an agent whose start named the cycle, with what it must have alone

```
$ <client> auto-ingest --project-dir <project-dir> --agent red-1 --reports <reports-folder>
```

Answer, exit 0:

```
axi:
  verb: auto-ingest
  ok: true
  tier: unstated
  events[1]: <run-id-2>
  run:
    passed: 1
    failed: 1
    pending: 1
    total: 3
    files: 1
  help[4]: cycle-done 1,status,run <run-id-2> — the run as the board filed it,runs --cycle <cycle-id> — the runs filed
  context:
    projectKey: <project-key>
    agentId: red-1
    cycleId: <cycle-id>
  warnings: []
```

### Refused: a folder that holds no report

```
$ <client> auto-ingest --project-dir <project-dir> --agent red-1 --reports <empty-folder> --cycle <cycle-id>
```

Answer, exit 1:

```
axi:
  verb: auto-ingest
  ok: false
  tier: none
  events: []
  error: no junit.xml or TEST-*.xml in <empty-folder>; nothing was filed
  resend: no
  help[2]: re-run auto-ingest --agent <agentId> --reports <folder>,status
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings[1]{code,detail}:
    no-test-reports,no junit.xml or TEST-*.xml in <empty-folder>; nothing was filed
```

### Refused: a folder that is not there

```
$ <client> auto-ingest --project-dir <project-dir> --agent red-1 --reports <missing-folder> --cycle <cycle-id>
```

Answer, exit 1:

```
axi:
  verb: auto-ingest
  ok: false
  tier: none
  events: []
  error: the reports folder <missing-folder> does not exist; nothing was filed
  resend: no
  help[2]: re-run auto-ingest --agent <agentId> --reports <folder>,status
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings[1]{code,detail}:
    no-test-reports,the reports folder <missing-folder> does not exist; nothing was filed
```

### Refused: a folder with a report that can't be read

```
$ <client> auto-ingest --project-dir <project-dir> --agent red-1 --reports <unreadable-folder> --cycle <cycle-id>
```

Answer, exit 1:

```
axi:
  verb: auto-ingest
  ok: false
  tier: none
  events: []
  error: "<unreadable-folder>/TEST-cut.xml can't be read: it is cut short (unterminated opening tag); nothing was filed"
  resend: no
  help[2]: re-run auto-ingest --agent <agentId> --reports <folder>,status
  context:
    projectKey: <project-key>
    agentId: red-1
  warnings: []
```

### Refused: a run that would carry no cycle while one is active

```
$ <client> auto-ingest --project-dir <project-dir> --agent report-1 --reports <reports-folder>
```

Answer, exit 1:

```
axi:
  verb: auto-ingest
  ok: false
  tier: none
  events: []
  error: "the project has an active cycle (<cycle-id>) and this run would carry none: agent report-1 is bound to no cycle and neither --cycle nor --release was given; nothing was filed"
  resend: no
  help[2]: "auto-ingest --project-dir <project-dir> --agent report-1 --reports <reports-folder> --cycle <cycle-id> — the run again, in the project's active cycle","register --agent report-1 --role <role> --cycle <cycle-id> — or register the agent bound to that cycle first, then re-run"
  context:
    projectKey: <project-key>
    agentId: report-1
  warnings: []
```

### Refused: a run that names its session

```
$ <client> auto-ingest --project-dir <project-dir> --agent red-1 --reports <reports-folder> --session <session-id-1>
```

Answer, exit 2:

```
axi:
  verb: auto-ingest
  ok: false
  tier: none
  events: []
  error: "unrecognized arguments: --session <session-id-1>"
  resend: no
  help[1]: auto-ingest --help
  context:
  warnings: []
```

## `orchestrator-event`: an orchestrator decides something

### Taken: an orchestrator's decision

```
$ <client> orchestrator-event --project-dir <project-dir> --agent mainline --type ruling --text 'the spec wins' --cycle <cycle-id> --at <time-ms>
```

Answer, exit 0:

```
axi:
  verb: orchestrator-event
  ok: true
  tier: none
  events: []
  changed: true
  id: <event-id>
  help[1]: "quota — a provider plan's windows, as reported"
  context:
    projectKey: <project-key>
  warnings: []
```

### Refused: no text

```
$ <client> orchestrator-event --project-dir <project-dir> --agent mainline --type ruling
```

Answer, exit 2:

```
axi:
  verb: orchestrator-event
  ok: false
  tier: none
  events: []
  error: "the following arguments are required: --text"
  resend: no
  help[1]: orchestrator-event --help
  context:
  warnings: []
```

## `quota`: a provider reports its quota

### Taken: one window of a plan's quota

```
$ <client> quota --project-dir <project-dir> --agent dispatcher-one --provider anthropic --plan max --window 5h --used-percent 42.5 --resets-at <time-ms>
```

Answer, exit 0:

```
axi:
  verb: quota
  ok: true
  tier: none
  events: []
  changed: true
  help[2]: quota --help,orchestrator-event --agent dispatcher-one --type <type> --text <text> — a decision or an event to record
  context:
    projectKey: <project-key>
    agentId: dispatcher-one
  warnings: []
```

### Taken: several windows, as JSON

```
$ <client> quota --project-dir <project-dir> --agent dispatcher-one --report - <<'JSON'
{
  "version": 1,
  "provider": "anthropic",
  "plan": "max",
  "windows": [
    {
      "name": "5h",
      "usedPercent": 42.5,
      "resetsAt": <time-ms>
    },
    {
      "name": "week",
      "usedPercent": 12,
      "resetsAt": <time-ms>
    }
  ]
}
JSON
```

Answer, exit 0:

```
axi:
  verb: quota
  ok: true
  tier: none
  events: []
  changed: true
  help[2]: quota --help,orchestrator-event --agent dispatcher-one --type <type> --text <text> — a decision or an event to record
  context:
    projectKey: <project-key>
    agentId: dispatcher-one
  warnings: []
```

### Refused: no plan

```
$ <client> quota --project-dir <project-dir> --agent dispatcher-one --provider anthropic
```

Answer, exit 2:

```
axi:
  verb: quota
  ok: false
  tier: none
  events: []
  error: plan is required
  resend: no
  help[1]: quota --help
  context:
  warnings: []
```
