"""A scripted board at the transport seam, and one in-process drive of a
client's `main()`, for the rules on one envelope of the session reporting a
client offers: the report that is due, the warning of silence, the
dispatcher's variable and the home view's `caller`.

Not a test module: it holds no `TestCase`.

THE BOARD (`ScriptedSessionBoard`) stands in for `urllib.request.urlopen`, the
one call every request of a client passes through, so no socket is opened and
whichever module of the client makes a read, the board answers it. It answers:

- `GET …/projects/<key>/sessions` (the newest session of each agent named by
  `newestOf=<id>`, as `src/v2.ts`'s `handleSessionsList` does): the session it
  was given for that agent, or none. The read can be made to fail instead
  (`read=`): refused (HTTP 500), a body that is not JSON, a JSON body of the
  wrong shape, a read that times out, a connection reset.
- `GET /api/v2/projects`: the project, with its own `liveness` thresholds when
  it was given some (the store's names, `tombstoneAfterMs`, as the list
  answers them).
- `GET …/plans`: no plans open.
- `POST` to the agents' and the sessions' routes: accepted, as the board
  accepts them (a session report answers the session and the board's own
  `help`, which names an address); `register` can be scripted to be refused.
- anything else: HTTP 404.

Every request is recorded with the `timeout` it was made with.

A session's `lastSeen` is worked out when the read is answered, from the
board's clock less the silence it was given, so the silence a client measures
is the one scripted, give or take the time the call takes. The board's clock
is the real one unless it is given its own (`clock=`); every answer carries
the board's time in its `Date` header, in whole seconds, as the real board's
do, unless it is made a board that gives no time (`dated=False`).
"""

import contextlib
import copy
import email.message
import email.utils
import io
import json
import os
import shlex
import sys
import time
import urllib.error
import urllib.parse
from unittest import mock

from tests.client import load_client
from tests.client.project_create_harness import decode_envelope

PROJECT_KEY = "session-offer-key"
PROJECT_NAME = "session-offer-project"

#: The address the project declares; never dialled, the transport is replaced.
BOARD_URL = "http://127.0.0.1:9"

AGENT = "offer-red"
SESSION = "ses-offer-0001"

#: The board's default time after which a silent session is taken for lost.
DEFAULT_LOST_AFTER_S = 300

#: The variable a dispatcher sets, and the value that means it reports.
WRITER_VARIABLE = "CRUCIBLE_SESSION_WRITER"
DISPATCHER = "dispatcher"

SESSION_VERBS = ("session-start", "session-state", "session-spend", "session-end")

#: The ways the session read can fail.
READ_FAILURES = ("refused", "rubbish-body", "rubbish-shape", "timeout", "reset")

#: The environment a drive never inherits.
STRIPPED = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE",
            "WORKFLOW_ORCHESTRATOR", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_PROJECT_NAME",
            "CRUCIBLE_AGENT_ID", "AGENT_ID", "CRUCIBLE_URL", "CRUCIBLE_BASE",
            WRITER_VARIABLE)

#: The refusal a scripted `register` answers with.
REGISTER_REFUSAL = {
    "ok": False,
    "error": "role RED requires a cycle binding — register with --cycle <cycleId>",
    "help": ["POST /api/v2/agents/register {projectKey, agentId, role, cycleId}"],
}


def now_ms():
    return int(time.time() * 1000)


def a_session(*, silent_s=0.0, status="open", role="RED", actor=None,
              state=None, message=None, spend=None, ended=False):
    """One session of `AGENT` as the board's read answers it; `lastSeen` is
    filled in when it is answered (`silent_s` before then)."""
    session = {"id": SESSION, "agentId": AGENT, "role": role,
               "startedAt": 0, "attribution": {"scope": "project"},
               "status": "ended" if ended else status, "_silent_s": silent_s}
    if actor is not None:
        session["actor"] = actor
    if state is not None:
        session["latestState"] = {"state": state, "at": 0,
                                  **({"message": message} if message else {})}
    if spend is not None:
        session["spend"] = spend
    if ended:
        session["endState"] = "done"
        session["endedAt"] = 0
    return session


class _Answer:
    """A response double: what `http_request` reads of `urlopen`'s answer,
    its headers as `http.client.HTTPResponse` gives them (`headers`,
    `getheader`, `getheaders`, `info`), the board's time in `Date` when
    `date` (seconds) is given."""

    def __init__(self, status, body, date=None):
        self.status = status
        self._body = body
        self.headers = email.message.Message()
        self.headers["Content-Type"] = "application/json"
        if date is not None:
            self.headers["Date"] = email.utils.formatdate(date, usegmt=True)

    def getheader(self, name, default=None):
        return self.headers.get(name, default)

    def getheaders(self):
        return list(self.headers.items())

    def info(self):
        return self.headers

    def read(self):
        return self._body

    def close(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class ScriptedSessionBoard:

    def __init__(self, session=None, read="ok", liveness=None, register="ok", clock=None,
                 dated=True):
        self.session = session
        self.read = read
        self.liveness = liveness
        self.register = register
        #: The board's own clock, in seconds; the real one by default.
        self.clock = clock or time.time
        self.dated = dated
        self.requests = []

    # -- what was asked ---------------------------------------------------

    def session_reads(self):
        """The session reads made, `[(query, timeout)]`."""
        return [(r["query"], r["timeout"]) for r in self.requests
                if r["method"] == "GET" and r["route"].endswith("/sessions")]

    def project_reads(self):
        return [r for r in self.requests
                if r["method"] == "GET" and r["route"] == "/api/v2/projects"]

    def first_other_request(self):
        """The index of the first request that is not a session or projects
        read: the verb's own first request. None when it made none."""
        for index, r in enumerate(self.requests):
            if not (r["method"] == "GET" and (r["route"].endswith("/sessions")
                                              or r["route"] == "/api/v2/projects")):
                return index
        return None

    # -- the transport ----------------------------------------------------

    def urlopen(self, request, timeout=None, **_kwargs):
        url = request.full_url if hasattr(request, "full_url") else str(request)
        method = request.get_method() if hasattr(request, "get_method") else "GET"
        parts = urllib.parse.urlsplit(url)
        data = getattr(request, "data", None)
        try:
            payload = json.loads(data) if data else None
        except ValueError:
            payload = None
        self.requests.append({"method": method, "route": parts.path,
                              "query": urllib.parse.parse_qs(parts.query),
                              "payload": payload, "timeout": timeout})
        return self._answer(method, parts.path, urllib.parse.parse_qs(parts.query),
                            payload, url)

    def _fail(self, url, status, body):
        raise urllib.error.HTTPError(url, status, "scripted", {},  # type: ignore[arg-type]
                                     io.BytesIO(json.dumps(body).encode()))

    def _json(self, body, status=200):
        return _Answer(status, json.dumps(body).encode(),
                       self.clock() if self.dated else None)

    def _answer(self, method, route, query, payload, url):
        sessions_route = f"/api/v2/projects/{PROJECT_KEY}/sessions"
        if method == "GET" and route == sessions_route:
            return self._session_read(query, url)
        if method == "GET" and route == "/api/v2/projects":
            project = {"key": PROJECT_KEY, "name": PROJECT_NAME, "type": "backend",
                       "sutRoot": "", "createdAt": 0}
            if self.liveness is not None:
                project["liveness"] = dict(self.liveness)
            return self._json({"ok": True, "projects": [project]})
        if method == "GET" and route == f"/api/v2/projects/{PROJECT_KEY}/plans":
            return self._json({"ok": True, "plans": [], "lastClosedCr": None, "filed": 0})
        if method == "POST" and route == "/api/v2/agents/register":
            if self.register == "refused":
                self._fail(url, 409, REGISTER_REFUSAL)
            return self._json({"ok": True, "changed": True})
        if method == "POST" and route == "/api/v2/agents/unregister":
            return self._json({"ok": True, "changed": True})
        if method == "POST" and route.startswith("/api/v2/sessions/"):
            board_help = [f"GET /api/v2/projects/<key>/sessions/{SESSION} — the "
                          "session as it stands"]
            return self._json({"ok": True, "changed": True, "session": SESSION,
                               "help": board_help},
                              201 if route.endswith("/start") else 200)
        self._fail(url, 404, {"ok": False, "error": f"no route {method} {route}"})
        return None

    def _session_read(self, query, url):
        if self.read == "refused":
            self._fail(url, 500, {"ok": False, "error": "the store could not be read"})
        if self.read == "rubbish-body":
            return _Answer(200, b"<html><body>a proxy's page</body></html>")
        if self.read == "rubbish-shape":
            return self._json({"ok": True, "sessions": "eleven", "totalCount": "many"})
        if self.read == "timeout":
            raise TimeoutError("timed out")
        if self.read == "reset":
            raise ConnectionResetError(104, "Connection reset by peer")
        asked = query.get("newestOf") or []
        sessions = []
        if self.session is not None and (not asked or self.session["agentId"] in asked):
            session = copy.deepcopy(self.session)
            silent_ms = int(session.pop("_silent_s") * 1000)
            session["lastSeen"] = int(self.clock() * 1000) - silent_ms
            sessions.append(session)
        return self._json({"ok": True, "sessions": sessions, "totalCount": len(sessions)})


# ── one drive of a client's main() ────────────────────────────────────────────

def write_project(directory):
    """A project directory declaring the scripted board and its key."""
    with open(os.path.join(directory, ".env"), "w", encoding="utf-8") as handle:
        handle.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
                     f"CRUCIBLE_PROJECT_NAME={PROJECT_NAME}\n")
    with open(os.path.join(directory, "crucible.toml"), "w", encoding="utf-8") as handle:
        handle.write(f'[client]\nurl = "{BOARD_URL}"\n')


class Drive:
    """What one drive answered: its exit, its envelope, its stdout and
    stderr, and the board it ran against."""

    def __init__(self, code, out, err, board, argv):
        self.code = code
        self.out = out
        self.err = err
        self.board = board
        self.argv = argv
        self.axi = decode_envelope(out) or {}

    def where(self):
        return (f"`{' '.join(self.argv)}`: exit={self.code} envelope={self.axi!r} "
                f"requests={[(r['method'], r['route'], r['query']) for r in self.board.requests]!r} "
                f"stderr={self.err[-600:]!r}")


def drive(client_script, project_dir, argv, board, env=None, project_dir_variable=None):
    """`argv` through a fresh load of the client's `main()`, its transport the
    scripted `board`; with `env` added to an environment stripped of
    `STRIPPED`. A call with no verb (the home view) finds its project by
    `project_dir_variable`; any other is given `--project-dir`."""
    module = load_client(client_script)
    full = ["client", *argv]
    if argv and not argv[0].startswith("-"):
        full += ["--project-dir", str(project_dir)]
    out, err = io.StringIO(), io.StringIO()
    code = 0
    with mock.patch("urllib.request.urlopen", board.urlopen), \
            mock.patch.object(sys, "argv", full), \
            mock.patch.dict(os.environ), \
            contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        for key in STRIPPED:
            os.environ.pop(key, None)
        if project_dir_variable:
            os.environ[project_dir_variable] = str(project_dir)
        os.environ.update(env or {})
        try:
            module.main()
        except SystemExit as exc:
            code = exc.code if isinstance(exc.code, int) else (0 if exc.code is None else 1)
    return Drive(code, out.getvalue(), err.getvalue(), board, full)


# ── reading an answer ─────────────────────────────────────────────────────────

def help_lines(axi):
    return [str(line) for line in (axi.get("help") or [])]


def command_of(line):
    """The words of the command a help line names, cut where the line turns to
    prose (` — `); `[]` when it names none that splits."""
    head = str(line).partition(" — ")[0].strip()
    try:
        return shlex.split(head)
    except ValueError:
        return head.split()


def option(words, flag):
    """The value `words` give `flag`, or None."""
    for index, word in enumerate(words):
        if word == flag and index + 1 < len(words):
            return words[index + 1]
        if word.startswith(flag + "="):
            return word.split("=", 1)[1]
    return None


def session_lines(axi):
    """`[(line, words)]` for each help line naming a session command."""
    return [(line, command_of(line)) for line in help_lines(axi)
            if command_of(line)[:1] and command_of(line)[0] in SESSION_VERBS]


def warning_texts(axi):
    """Each warning as one text: a `{code, detail}` warning's values joined."""
    texts = []
    for warning in axi.get("warnings") or []:
        if isinstance(warning, dict):
            texts.append(" ".join(str(v) for v in warning.values()))
        else:
            texts.append(str(warning))
    return texts


def silence_warnings(axi, session=SESSION):
    """The warnings that name the command saying the session is at work."""
    wanted = ("session-state", "--session", session, "--state", "working")
    found = []
    for text in warning_texts(axi):
        words = text.replace("`", " ").split()
        if any(tuple(words[i:i + len(wanted)]) == wanted for i in range(len(words))):
            found.append(text)
    return found


def human_lines(err):
    """What a drive said on stderr, less the interpreter's own warnings (a
    `ResourceWarning` the collector prints, and the source line under it),
    which come and go with garbage collection, not with the call."""
    kept, skip_next = [], False
    for line in err.splitlines():
        if skip_next and line.startswith("  "):
            skip_next = False
            continue
        skip_next = False
        if "Warning: " in line and ".py:" in line:
            skip_next = True
            continue
        kept.append(line)
    return kept


def numbers_in(text):
    """Every whole number the text says (a decimal's whole part included)."""
    import re
    return [int(n) for n in re.findall(r"(?<![\w.])(\d+)(?:\.\d+)?", text)]
