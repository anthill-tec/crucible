"""A stand-in for Model B's dispatcher, for the suites that hold Crucible to
its contract with the dispatcher (`docs/CONTRACT-dispatcher-and-crucible.md`).

Not a test module: it holds no `TestCase`.

THE DISPATCHER does what the contract's §4 asks, and only through §5's
commands: it runs the project's client as a subprocess, one command per
report, and never calls the board itself. It reports every agent it starts
and only those; none of them is ever registered (`register` is never run).
Each agent is reported through the client it was given, so one dispatcher
reports through several clients. Every call is kept, with its answer, its
times and the requests the board received during it (when the board stands
behind a `RecordingProxy`), for the suites to read.

- `report(...)` runs one command. It is sent again only as the contract's §6
  says: a command that exits 1 with an error that says *connection failed*,
  or that the board is busy, is kept in the outbox and sent again by
  `flush()`, in order; nothing else is ever sent again, a lost connection or
  a timeout included, since the report may have arrived. The dispatcher
  never waits for the board (§4, point 11).
- `open_sessions()` is the dispatcher's own record of what it started and
  ended (§6: no command asks the board whether an agent has an open
  session): each start the board took opens the agent's session, a second
  taking the first's place, and each end it took closes it.
- `launch(...)` starts a stand-in agent, a subprocess told nothing of
  Crucible: its environment holds no Crucible or workflow variable, and its
  instructions are its work alone. The start is reported as it starts,
  before anything else about it (§4, point 3). `hear(...)` reads what the
  agent says on its standard output, one JSON object a line, and reports
  each as it comes: `{"state", "message"}` as a state, `{"spend"}` (running
  totals) as a spend, `{"tests": <folder>}` as a test run handed on. When
  the agent exits 0 its end is reported *done*; `kill(...)` kills it and
  reports *abandoned* (§4, point 8).

THE STAND-IN AGENT (`AGENT_SCRIPT`) runs the steps of its instructions file:
`{"say": {...}}` prints one line, `{"reports": <folder>, "document": ...}`
(`tests_step`) writes that `junit.xml` there and says `{"tests": <folder>}`,
`{"wait": "stdin"}` blocks until its input closes. It writes its own
environment to the file its instructions name, so a suite can see it was
told nothing of Crucible.

`RestartableBoard` is `RealBoard` that can be stopped and started again on
its port and over its store, so a suite can stop the board without waiting a
minute and see what it kept.
"""

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from tests.client.real_board import REPO_ROOT, RealBoard
from tests.client.session_verbs_harness import STRIPPED_ENV, drive, make_session_project

#: How each spend figure an agent says is given to the client.
SPEND_FLAG_OF = {
    "input": "--input-tokens",
    "output": "--output-tokens",
    "cacheRead": "--cache-read-tokens",
    "cacheCreation": "--cache-creation-tokens",
    "thinking": "--thinking-tokens",
    "contextTokens": "--context-tokens",
    "costUsd": "--cost-usd",
}

#: The words of an exit-1 error that §6 says to send again on: the board was
#: not reached (the error begins with them, or, for a verb that reads the
#: board first, names them as its cause), or it was busy. The envelope
#: carries no code for either: a dispatcher reads its words.
SEND_AGAIN_EXIT = 1
SEND_AGAIN_WORDS = ("connection failed", "busy")

#: The board's own answer when it was too busy to take a report
#: (`busyAnswer`, src/server.ts), for a proxy to answer in its place.
BUSY_STATUS = 503
BUSY_ANSWER = {"ok": False, "error": "the board was busy: another process held its store; "
                                     "nothing was stored, send it again"}


def answer_busy(method, path, body):  # noqa: ARG001 -- a RecordingProxy intercept
    """A `RecordingProxy` intercept that answers every request as the busy
    board does."""
    return BUSY_STATUS, json.dumps(BUSY_ANSWER).encode()

#: The variable names an agent told nothing of Crucible never holds: any that
#: names Crucible or the workflow, or a client's project-dir steering.
def told_of_crucible(name):
    upper = name.upper()
    return "CRUCIBLE" in upper or upper.startswith("WORKFLOW_") or name in STRIPPED_ENV


def now_ms():
    return int(time.time() * 1000)


def spend_argv(spend):
    """The flags giving `spend` (`{input, output, ..., contextTokens,
    costUsd}`, running totals) to a client."""
    argv = []
    for key, value in spend.items():
        argv += [SPEND_FLAG_OF[key], str(value)]
    return argv


# ── the board ──────────────────────────────────────────────────────────────

class RestartableBoard(RealBoard):
    """`RealBoard`, whose process can be stopped and started again on the same
    port over the same store."""

    def stop(self):
        proc, self.proc = self.proc, None
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=10)

    def start(self):
        if self.proc is not None:
            return
        bun = self.bun
        self.proc = subprocess.Popen(
            [bun, "run", "--no-env-file", "src/server.ts"], cwd=str(REPO_ROOT),
            env={**os.environ, "CRUCIBLE_DB": os.path.join(self.tmpdir, "crucible.db")},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self._await()


def boot_board(name, proxy=True, restartable=False):
    bun = shutil.which("bun")
    if bun is None:
        raise RuntimeError("bun is required to boot the real scratch board")
    kind = RestartableBoard if restartable else RealBoard
    return kind(bun, name, proxy=proxy)


# ── a call ─────────────────────────────────────────────────────────────────

class Call:
    """One command the dispatcher ran: what it ran, what it answered, when,
    and the requests the board received during it."""

    def __init__(self, client, verb, argv, stdin, result, axi, started, ended, records):
        self.client = client
        self.verb = verb
        self.argv = tuple(argv)
        self.stdin = stdin
        self.result = result
        self.axi = axi
        self.started = started
        self.ended = ended
        self.records = records

    @property
    def ok(self):
        return self.result.returncode == 0 and self.axi.get("ok") is True

    @property
    def error(self):
        return str(self.axi.get("error") or "")

    @property
    def not_taken(self):
        """Whether §6 says to send it again: exit 1, and an error that says
        the connection failed or the board is busy."""
        if self.ok or self.result.returncode != SEND_AGAIN_EXIT:
            return False
        return any(words in self.error for words in SEND_AGAIN_WORDS)

    def posted(self, route):
        return [r for r in self.records
                if r["method"] == "POST" and r["path"].split("?", 1)[0] == route]

    def why(self):
        routes = [(r["method"], r["path"], r.get("status")) for r in self.records]
        return (f"{self.client} {self.verb} {' '.join(self.argv)}: "
                f"exit={self.result.returncode} envelope={self.axi!r} "
                f"stdout={self.result.stdout[-600:]!r} "
                f"stderr={self.result.stderr[-900:]!r} requests={routes!r}")


# ── the dispatcher ─────────────────────────────────────────────────────────

AGENT_SCRIPT = r'''
import json, os, sys
steps = json.load(open(sys.argv[1], encoding="utf-8"))
with open(steps["env_file"], "w", encoding="utf-8") as out:
    json.dump(dict(os.environ), out)
def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()
for step in steps["steps"]:
    if "say" in step:
        say(step["say"])
    elif "reports" in step:
        os.makedirs(step["reports"], exist_ok=True)
        with open(os.path.join(step["reports"], "junit.xml"), "w", encoding="utf-8") as out:
            out.write(step["document"])
        say({"tests": step["reports"]})
    elif step.get("wait") == "stdin":
        sys.stdin.read()
'''


class Agent:
    """An agent the dispatcher started: its id, its client, its process and
    its session's id as the board gave it."""

    def __init__(self, agent_id, client, process, session, env_file):
        self.id = agent_id
        self.client = client
        self.process = process
        self.session = session
        self.env_file = env_file

    def environment(self):
        return json.loads(Path(self.env_file).read_text(encoding="utf-8"))


class StandInDispatcher:
    """A dispatcher of one project, reporting through the clients of `fleet`
    to `board` (its `url`: the proxy, when it has one)."""

    def __init__(self, board, fleet, scratch, name="dispatcher-one", url=None):
        self.board = board
        self.fleet = fleet
        self.name = name
        self.scratch = Path(scratch)
        self.root = make_session_project(url or board.url, board.key)
        self.calls = []
        self.outbox = []
        self.agents = {}

    def close(self):
        for agent in self.agents.values():
            if agent.process is not None and agent.process.poll() is None:
                agent.process.kill()
                agent.process.wait(timeout=10)
            for stream in (agent.process.stdin, agent.process.stdout) if agent.process else ():
                if stream is not None:
                    stream.close()
        shutil.rmtree(self.root, ignore_errors=True)

    # ── one command ──

    def run(self, client, verb, *argv, stdin=None):
        """Run one command of `client` and keep it. Never resent."""
        proxy = getattr(self.board, "proxy", None)
        mark = proxy.count() if proxy is not None else 0
        started = now_ms()
        result, axi = drive(self.fleet.script(client), verb, self.root, *argv, stdin=stdin)
        ended = now_ms()
        records = proxy.since(mark) if proxy is not None else []
        call = Call(client, verb, argv, stdin, result, axi, started, ended, records)
        self.calls.append(call)
        return call

    def report(self, client, verb, *argv, stdin=None):
        """Run one command; one the board did not take is kept to send again."""
        call = self.run(client, verb, *argv, stdin=stdin)
        if call.not_taken:
            self.outbox.append((client, verb, argv, stdin))
        return call

    def flush(self):
        """Send again, in order, what the board did not take; answers the
        calls made, and keeps what is still not taken."""
        waiting, self.outbox = self.outbox, []
        calls = []
        for client, verb, argv, stdin in waiting:
            calls.append(self.report(client, verb, *argv, stdin=stdin))
        return calls

    def open_sessions(self):
        """`{agent: session id}`: the dispatcher's own record, from the calls
        it made, of each agent it started and has not ended."""
        record = {}
        for call in self.calls:
            if not call.ok or "--agent" not in call.argv:
                continue
            agent = call.argv[call.argv.index("--agent") + 1]
            if call.verb == "session-start":
                record[agent] = call.axi.get("session")
            elif call.verb == "session-end":
                record.pop(agent, None)
        return record

    # ── the session commands, for an agent ──

    def start(self, agent, role, client="python", **fields):
        """`session-start` for `agent`, naming the dispatcher; `fields` are
        further flags, by their name (`harness="pi"` gives `--harness pi`)."""
        argv = ["--agent", agent, "--role", role, "--dispatched-by", self.name]
        for name, value in fields.items():
            argv += [f"--{name.replace('_', '-')}", str(value)]
        return self.report(client, "session-start", *argv)

    def state(self, agent, state, message=None, client="python"):
        argv = ["--agent", agent, "--state", state]
        if message is not None:
            argv += ["--message", message]
        return self.report(client, "session-state", *argv)

    def spend(self, agent, spend, client="python"):
        return self.report(client, "session-spend", "--agent", agent, *spend_argv(spend))

    def end(self, agent, end_state, client="python", **fields):
        argv = ["--agent", agent, "--end-state", end_state]
        for name, value in fields.items():
            if name == "spend":
                argv += spend_argv(value)
            else:
                argv += [f"--{name.replace('_', '-')}", str(value)]
        return self.report(client, "session-end", *argv)

    def hand_on(self, agent, folder, client="python", cycle=None):
        argv = ["--agent", agent, "--reports", str(folder)]
        if cycle is not None:
            argv += ["--cycle", str(cycle)]
        return self.report(client, "auto-ingest", *argv)

    # ── an agent's process ──

    def launch(self, agent, role, steps, client="python", **fields):
        """Report `agent`'s start, then start it: a stand-in agent running
        `steps`, told nothing of Crucible. Answers the `Agent`."""
        call = self.start(agent, role, client=client, **fields)
        if not call.ok:
            raise AssertionError(f"the start of {agent} was refused: {call.why()}")
        home = self.scratch / f"agent-{agent}"
        home.mkdir(parents=True, exist_ok=True)
        script = home / "agent.py"
        script.write_text(AGENT_SCRIPT, encoding="utf-8")
        env_file = home / "environment.json"
        instructions = home / "instructions.json"
        instructions.write_text(json.dumps({"env_file": str(env_file), "steps": steps}),
                                encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if not told_of_crucible(k)}
        process = subprocess.Popen(
            [sys.executable, str(script), str(instructions)], cwd=str(home), env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True)
        handle = Agent(agent, client, process, call.axi.get("session"), env_file)
        self.agents[agent] = handle
        return handle

    def hear(self, agent, cycle=None, lines=None, **end_fields):
        """Report what `agent` says, line by line, as it comes: `lines` of
        them, or until its output ends, when its end is reported (with
        `end_fields`). Answers the calls made."""
        handle = self.agents[agent]
        calls = []
        heard = 0
        while lines is None or heard < lines:
            line = handle.process.stdout.readline()
            if not line:
                break
            heard += 1
            said = json.loads(line)
            if "state" in said:
                calls.append(self.state(agent, said["state"], said.get("message"),
                                        client=handle.client))
            elif "spend" in said:
                calls.append(self.spend(agent, said["spend"], client=handle.client))
            elif "tests" in said:
                calls.append(self.hand_on(agent, said["tests"], client=handle.client,
                                          cycle=cycle))
        if lines is None:
            code = handle.process.wait(timeout=60)
            calls.append(self.end(agent, "done" if code == 0 else "abandoned",
                                  client=handle.client, **end_fields))
        return calls

    def kill(self, agent):
        """Kill `agent` where it stands, and report its end: *abandoned*."""
        handle = self.agents[agent]
        handle.process.kill()
        handle.process.wait(timeout=10)
        return self.end(agent, "abandoned", client=handle.client)


# ── what the board shows, read back ────────────────────────────────────────

def read(board, path):
    """A read of the board itself (never through the proxy): the suites read
    what came of the dispatcher's reports, the dispatcher never does."""
    return board.http(path)


def sessions(board, agent=None):
    query = f"?agentId={agent}" if agent else ""
    answer = read(board, f"/api/v2/projects/{board.key}/sessions{query}")
    if not answer.get("ok"):
        raise AssertionError(f"the sessions read failed: {answer!r}")
    return answer["sessions"]


def session(board, session_id):
    answer = read(board, f"/api/v2/projects/{board.key}/sessions/{session_id}")
    if not answer.get("ok"):
        raise AssertionError(f"the session read failed: {answer!r}")
    return answer["session"]


def telemetry(board, session_id):
    """The session's state and spend reports, oldest first."""
    answer = read(board, f"/api/v2/projects/{board.key}/sessions/{session_id}/telemetry?limit=1000")
    if not answer.get("ok"):
        raise AssertionError(f"the telemetry read failed: {answer!r}")
    return list(reversed(answer["telemetry"]))


def runs(board, agent):
    """Every run `agent` filed, oldest first, each read whole."""
    return list(reversed([board.event(str(e["id"])) for e in board.test_events(agent)]))


def rail(board):
    answer = read(board, f"/api/v2/agents?project={board.key}")
    if not answer.get("ok"):
        raise AssertionError(f"the agents read failed: {answer!r}")
    return {row["agentId"]: row for row in answer.get("agents") or []}


def active_cycle(board, name):
    """A plan whose one cycle is active, as the orchestrator files it: a
    fixture of the board's own state, made over HTTP before the dispatcher
    reports anything. Answers `(cycle id, the plan's CR)`."""
    orchestrator = f"{name}-orchestrator"
    cr = f"{name.upper()}-1"
    registered = board.http("/api/v2/agents/register", {
        "projectKey": board.key, "agentId": orchestrator, "role": "ORCHESTRATOR"})
    if not registered.get("ok"):
        raise RuntimeError(f"fixture: orchestrator register refused {registered!r}")
    filed = board.http(f"/api/v2/projects/{board.key}/plans", {
        "agentId": orchestrator, "cr": cr, "cycles": [{"label": "solo"}]})
    if not filed.get("ok"):
        raise RuntimeError(f"fixture: plan file refused {filed!r}")
    cycle_id = filed["cycles"][0]["id"]
    _patch(board, f"/api/v2/projects/{board.key}/plans/{filed['planId']}/cycles/{cycle_id}",
           {"agentId": orchestrator, "status": "active"})
    return cycle_id, cr


def _patch(board, path, payload):
    request = urllib.request.Request(  # noqa: S310 -- a loopback scratch board
        board.base + path, data=json.dumps(payload).encode(), method="PATCH",
        headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as answer:  # noqa: S310
            moved = json.loads(answer.read().decode())
    except urllib.error.HTTPError as exc:
        moved = json.loads(exc.read().decode())
    if not moved.get("ok"):
        raise RuntimeError(f"fixture: cycle activation refused {moved!r}")


def junit_document(outcomes):
    """A `junit.xml` document of `outcomes` (`(name, "pass"|"fail"|"skip")`),
    as a runner writes it."""
    cases = []
    for name, outcome in outcomes:
        if outcome == "pass":
            cases.append(f'<testcase classname="work" name="{name}" time="0.01"/>')
        elif outcome == "fail":
            cases.append(f'<testcase classname="work" name="{name}" time="0.01">'
                         '<failure message="expected 2, got 3">expected 2, got 3</failure>'
                         '</testcase>')
        else:
            cases.append(f'<testcase classname="work" name="{name}" time="0.01">'
                         '<skipped/></testcase>')
    failed = sum(1 for _, o in outcomes if o == "fail")
    skipped = sum(1 for _, o in outcomes if o == "skip")
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<testsuites><testsuite name="work" '
            f'tests="{len(outcomes)}" failures="{failed}" errors="0" skipped="{skipped}" '
            f'time="0.1">{"".join(cases)}</testsuite></testsuites>\n')


def tests_step(folder, outcomes):
    """A stand-in agent's step: write a `junit.xml` of `outcomes` in
    `folder`, and say so."""
    return {"reports": str(folder), "document": junit_document(outcomes)}


def write_junit(folder, outcomes):
    """A `junit.xml` of `outcomes` in `folder`; answers the folder."""
    Path(folder).mkdir(parents=True, exist_ok=True)
    (Path(folder) / "junit.xml").write_text(junit_document(outcomes), encoding="utf-8")
    return Path(folder)


__all__ = ["AGENT_SCRIPT", "Agent", "BUSY_ANSWER", "BUSY_STATUS", "Call",
           "RestartableBoard", "SEND_AGAIN_EXIT", "answer_busy",
           "SEND_AGAIN_WORDS", "SPEND_FLAG_OF",
           "StandInDispatcher", "active_cycle", "boot_board", "junit_document", "now_ms", "rail", "read",
           "runs", "session", "sessions", "spend_argv", "telemetry", "tests_step",
           "told_of_crucible", "write_junit"]
