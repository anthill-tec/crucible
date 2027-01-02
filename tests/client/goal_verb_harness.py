"""The fixtures the `goal` suites share: the verb's contract (its flags, the
board routes it reads and writes, the plain line of a write), a project on a
real board put where a goal is named, and the reading of the lines an answer
offers.

Not a test module: it holds no `TestCase`.

THE CONTRACT the suites pin, on every client:

- `goal` lists the project's goals: a table `goals[N]{id,promise,under,
  withdrawn}`, in the order first registered, and `undescribed[N]`, the goals
  CRs name that nobody registered. A project with none of either says so in
  `help`, never by an error. One `GET /api/v2/projects/<key>/goals`.
- `goal --id <goal>` reads that one whole, and its journal, newest last. One
  `GET /api/v2/projects/<key>/goals/<id>`.
- `goal --id <goal> --promise "<words>" [--under "<words>"] --agent <id>`
  registers or changes a goal; `--under` alone changes a registered one;
  `goal --id <goal> --withdraw --agent <id>` withdraws it. Either is one
  `POST /api/v2/projects/<key>/goals` (`{agentId, goal, promise?, under?}` or
  `{agentId, goal, withdraw: true}`). Its answer carries `changed`, and its
  plain line is `goal: ok=True goal=<id> changed=<True|False>`.
- The texts go as given, a leading dash included (`--promise=-5% …`), in
  UTF-8; their lengths and lines are the board's to refuse, in its words.
- Refused before sending, exit 2 and `resend: no`: a write without
  `--agent`, `--withdraw` beside a text, a text without `--id`.
- A read needs no `--agent`.

THE PROJECT (`GoalsProject`): a project of its own on a real board
(`tests/client/real_board.py`), an orchestrator registered on it, a release
proposed, CRs planned through the board's own routes, and a project
directory that declares the board (or a proxy in front of it).
"""

import json
import shlex
import shutil
import urllib.parse

from tests.client.session_verbs_harness import make_session_project

#: The verb.
GOAL_VERB = "goal"

#: The release and wave the project's CRs are planned into.
GOAL_RELEASE = "4.2.0"
GOAL_WAVE = "3"

#: The words an offered `<words>` is given when a line is run as printed.
OFFERED_WORDS = "what the walk promises"

#: The placeholders an offered `--agent` may carry in place of an id.
AGENT_PLACEHOLDERS = ("<orchestrator>", "<agentId>", "<id>", "<agent>")


def goals_route(key):
    return f"/api/v2/projects/{key}/goals"


def goal_route(key, goal):
    return f"{goals_route(key)}/{urllib.parse.quote(goal, safe='')}"


def goal_argv(goal=None, promise=None, under=None, withdraw=False, agent=None):
    """The argv of one `goal` call: `--id`, `--promise`, `--under`,
    `--withdraw` and `--agent`, each only when given. A text that begins with
    a dash is given as `--flag=<text>`, as a caller must."""
    argv = []

    def text(flag, value):
        return [f"{flag}={value}"] if str(value).startswith("-") else [flag, str(value)]

    if goal is not None:
        argv += text("--id", goal)
    if promise is not None:
        argv += text("--promise", promise)
    if under is not None:
        argv += text("--under", under)
    if withdraw:
        argv.append("--withdraw")
    if agent is not None:
        argv += text("--agent", agent)
    return argv


def plain_line(goal, changed):
    """The plain line a write prints."""
    return f"goal: ok=True goal={goal} changed={changed}"


def stderr_lines(result):
    return [line.strip() for line in (result.stderr or "").splitlines() if line.strip()]


def as_json(result):
    """The one JSON object a `--format json` call printed, or `{}`."""
    try:
        decoded = json.loads(result.stdout or "")
    except json.JSONDecodeError:
        return {}
    return decoded if isinstance(decoded, dict) else {}


# ── the lines an answer offers ───────────────────────────────────────────────

def offered_words(line):
    """The words of the command a help line names (the text before ` — `),
    as a shell splits them; `None` when it is no command."""
    command = str(line).split(" — ", 1)[0].strip()
    try:
        words = shlex.split(command)
    except ValueError:
        return None
    return words or None


def offered(axi, verb):
    """The word lists of every line of `axi`'s help that names `verb`."""
    found = []
    for line in axi.get("help") or []:
        words = offered_words(line)
        if words and words[0] == verb:
            found.append(words)
    return found


def option(words, flag):
    """The value `words` give `flag`, as `--flag value` or `--flag=value`;
    `None` when it is not given."""
    for i, word in enumerate(words):
        if word == flag and i + 1 < len(words):
            return words[i + 1]
        if word.startswith(flag + "="):
            return word[len(flag) + 1:]
    return None


def as_printed(words, agent, text=OFFERED_WORDS):
    """`words` with a value put for each `<…>`: `agent` for an `--agent`
    placeholder, `text` for `<words>`; nothing else added."""
    filled = []
    for i, word in enumerate(words):
        before = words[i - 1] if i else ""
        if word in AGENT_PLACEHOLDERS and before == "--agent":
            filled.append(agent)
        elif word == "<words>":
            filled.append(text)
        else:
            filled.append(word)
    return filled


# ── a project on a real board ─────────────────────────────────────────────────

class GoalsProject:
    """A project of its own on `board` (a `RealBoard`), named `name`: an
    orchestrator `orchestrator` registered, the release `GOAL_RELEASE`
    proposed, and a project directory declaring `url` (the board's own by
    default). `close()` removes the directory."""

    def __init__(self, board, name, orchestrator, url=None):
        self.board = board
        self.orchestrator = orchestrator
        created = board.http("/api/v2/projects", {"name": name})
        if not created.get("ok"):
            raise RuntimeError(f"fixture: the board created no project {name!r}: {created!r}")
        self.key = created["project"]["key"]
        self.root = make_session_project(url or board.base, self.key)
        self.post("/api/v2/agents/register",
                  {"projectKey": self.key, "agentId": orchestrator, "role": "ORCHESTRATOR"})
        self.post(f"/api/v2/projects/{self.key}/release-proposals",
                  {"agentId": orchestrator, "label": GOAL_RELEASE, "targetAt": 1_798_761_600})

    def post(self, path, payload):
        answer = self.board.http(path, payload)
        if not answer.get("ok"):
            raise RuntimeError(f"fixture: POST {path} {payload!r} refused: {answer!r}")
        return answer

    def register(self, agent, role):
        """Register `agent` in `role` on the project, through the board."""
        return self.post("/api/v2/agents/register",
                         {"projectKey": self.key, "agentId": agent, "role": role})

    def plan(self, cr, goal=None):
        """Plan `cr` into the release's wave, naming `goal` when given."""
        body = {"agentId": self.orchestrator, "cr": cr, "release": GOAL_RELEASE,
                "wave": GOAL_WAVE, "title": f"{cr} title", "points": 2}
        if goal is not None:
            body["goal"] = goal
        return self.post(f"/api/v2/projects/{self.key}/queue/plan", body)

    def put_goal(self, goal, promise, under=None):
        """Register `goal` through the board's own route."""
        body = {"agentId": self.orchestrator, "goal": goal, "promise": promise}
        if under is not None:
            body["under"] = under
        return self.post(goals_route(self.key), body)

    def goals(self):
        """The board's own list: `{goals, undescribed}`."""
        read = self.board.http(goals_route(self.key))
        if not read.get("ok"):
            raise AssertionError(f"the goals read failed: {read!r}")
        return read

    def goal(self, goal):
        """The board's own read of one goal: `{goal, journal}`, or its refusal."""
        return self.board.http(goal_route(self.key, goal))

    def close(self):
        shutil.rmtree(self.root, ignore_errors=True)


__all__ = [
    "AGENT_PLACEHOLDERS", "GOAL_RELEASE", "GOAL_VERB", "GOAL_WAVE", "GoalsProject",
    "OFFERED_WORDS", "as_json", "as_printed", "goal_argv", "goal_route", "goals_route",
    "offered", "offered_words", "option", "plain_line", "stderr_lines",
]
