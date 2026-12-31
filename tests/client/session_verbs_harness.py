"""The fixtures the session-verb suites share: the four verbs' contract (their
routes, their flags and the body each report sends), a recording double of
the board's session routes, a project directory that declares a board and its
key and nothing else, and one subprocess drive of a client verb.

Not a test module: it holds no `TestCase`.

THE CONTRACT the suites pin, on every client:

- `session-start --agent <id>` posts `POST /api/v2/sessions/start` and answers
  the session id the board gives, as the envelope's `session`. It alone may
  name who dispatched the session (`--dispatched-by <actor>`, sent as
  `dispatchedBy`) and the provider plan it uses (`--plan <name>`, sent as
  `plan`).
- `session-state`, `session-spend` and `session-end` post
  `/api/v2/sessions/{state,spend,end}` and name the session by `--session
  <id>` (sent as `session`) or by `--agent <id>` (sent as `agentId`, meaning
  that agent's open session).
- A report is given by flags, one per field, or whole as JSON in the shape of
  the session report schema (`--report <file>` or `--report -` for stdin).
  The body the board receives is the same either way, and is exactly
  `projectKey`, the session's target, and the fields given: a field not
  given is not sent, and a given 0 is sent as 0.

THE BOARD DOUBLE answers the four session routes the way `src/v2.ts` does on
success (`handleSessionStart` 201 `{ok, changed, session, help}`, the others
200 with the session they reported on), records every request, and answers
anything else 404. Any session route may be scripted to answer otherwise
(`answer(route, status, body)`).
"""

import http.server
import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from unittest import mock

from tests.client import CLIENT_SOURCE_DIR
from tests.client.project_create_harness import decode_envelope

#: The four verbs, in the order a session goes through them.
SESSION_VERBS = ("session-start", "session-state", "session-spend", "session-end")

#: The board route each verb posts to.
ROUTES = {
    "session-start": "/api/v2/sessions/start",
    "session-state": "/api/v2/sessions/state",
    "session-spend": "/api/v2/sessions/spend",
    "session-end": "/api/v2/sessions/end",
}

#: The session report schema, shipped beside the clients, and the manifest
#: key that lists it.
SCHEMA_NAME = "crucible-session-report.schema.json"
PACKAGED_SCHEMA = CLIENT_SOURCE_DIR / SCHEMA_NAME
MANIFEST_KEY = "session_report_schema"

#: The shared module that carries the verbs on every client.
SESSION_MODULE = "_crucible_session.py"

#: The project the scripted board serves.
PROJECT_KEY = "6f1c2a9e-3b4d-4e5f-8a7b-1c2d3e4f5a6b"

#: The id the scripted board gives a started session.
STARTED_SESSION = "ses-scripted-0001"

#: The usage exit a refusal before anything is sent owes.
USAGE_EXIT = 2

#: The exit a refusal the board answered owes, as every other verb's.
REFUSED_EXIT = 1

#: The help the scripted board attaches to every accepted report.
BOARD_HELP = ["GET /api/v2/projects/<key>/sessions/<id> — read the session back"]

# ── the reports, given by flags and the body each sends ────────────────────

#: The spend flags every verb that carries a spend takes, and the field each
#: sets, as a path into the body.
SPEND_FLAGS = (
    ("--input-tokens", ("spend", "tokens", "input")),
    ("--output-tokens", ("spend", "tokens", "output")),
    ("--cache-read-tokens", ("spend", "tokens", "cacheRead")),
    ("--cache-creation-tokens", ("spend", "tokens", "cacheCreation")),
    ("--thinking-tokens", ("spend", "tokens", "thinking")),
    ("--context-tokens", ("spend", "contextTokens")),
    ("--cost-usd", ("spend", "costUsd")),
)

#: Each verb's own field flags (besides `--agent`, `--session` and `--report`),
#: and the field each sets.
FIELD_FLAGS = {
    "session-start": (
        ("--role", ("role",)),
        ("--actor", ("actor",)),
        ("--harness", ("harness",)),
        ("--provider", ("provider",)),
        ("--model", ("model",)),
        ("--effort", ("effort",)),
        ("--billing", ("billing",)),
        ("--cap-cost-usd", ("cap", "costUsd")),
        ("--cap-tokens", ("cap", "tokens")),
        ("--started-at", ("startedAt",)),
        ("--cycle", ("cycleId",)),
        ("--cr", ("cr",)),
        ("--dispatched-by", ("dispatchedBy",)),
        ("--plan", ("plan",)),
    ) + SPEND_FLAGS,
    "session-state": (
        ("--state", ("state",)),
        ("--message", ("message",)),
    ),
    "session-spend": SPEND_FLAGS,
    "session-end": (
        ("--end-state", ("endState",)),
        ("--verdict", ("verdict",)),
        ("--acs-met", ("acsMet",)),
        ("--ended-at", ("endedAt",)),
    ) + SPEND_FLAGS,
}

#: A spend with every figure, as running totals.
FULL_SPEND = {
    "tokens": {"input": 1200, "output": 340, "cacheRead": 56000,
               "cacheCreation": 7800, "thinking": 910},
    "contextTokens": 193485,
    "costUsd": 0.42,
}

#: Each verb's report with every field it takes, as the JSON report holds it
#: (the schema's `version` aside).
FULL_REPORTS = {
    "session-start": {
        "role": "VERIFY", "actor": "agent", "harness": "pi",
        "provider": "anthropic", "model": "claude-opus-4-5", "effort": "high",
        "billing": "plan", "cap": {"costUsd": 4.5, "tokens": 2000000},
        "startedAt": 1797930000000, "cycleId": 12, "cr": "ALPHA-1",
        "dispatchedBy": "Mainline – Crucible",
        "plan": "max",
        "spend": FULL_SPEND,
    },
    "session-state": {"state": "blocked", "message": "waiting on a ruling"},
    "session-spend": {"spend": FULL_SPEND},
    "session-end": {
        "endState": "done", "verdict": "PASS with two notes", "acsMet": 5,
        "endedAt": 1797930600000, "spend": FULL_SPEND,
    },
}


def _value_at(report, path):
    value = report
    for key in path:
        if not isinstance(value, dict) or key not in value:
            return None
        value = value[key]
    return value


def flags_for(verb, report):
    """The flags that give `report` (a dict in the JSON report's shape) to
    `verb`: one flag per leaf field the report holds, in the contract's
    order."""
    argv = []
    for flag, path in FIELD_FLAGS[verb]:
        value = _value_at(report, path)
        if value is not None:
            argv += [flag, str(value)]
    return argv


def body_for(report, target):
    """The body a report sends: `projectKey`, its target (`{"agentId": …}` or
    `{"session": …}`) and the report's fields, nothing else."""
    return {"projectKey": PROJECT_KEY, **target, **report}


# ── the schema ─────────────────────────────────────────────────────────────

def read_schema(test):
    """The packaged session report schema, parsed; `test.fail` when it is
    missing or is not a JSON object with an integer `version`."""
    if not PACKAGED_SCHEMA.is_file():
        test.fail(f"no session report schema ships beside the clients at "
                  f"{PACKAGED_SCHEMA}")
    try:
        document = json.loads(PACKAGED_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise test.failureException(f"{PACKAGED_SCHEMA} is not JSON: {exc}") from exc
    if not isinstance(document, dict) or type(document.get("version")) is not int:
        test.fail(f"{PACKAGED_SCHEMA} states no integer `version`: {document!r}")
    return document


def json_report(test, verb, report=None, version=None):
    """`report` (default: the verb's full report) as the JSON report a
    dispatcher writes: the schema's `version`, then the fields."""
    if version is None:
        version = read_schema(test)["version"]
    fields = FULL_REPORTS[verb] if report is None else report
    return {"version": version, **fields}


# ── the board double ───────────────────────────────────────────────────────

class SessionBoard:
    """A recording, scriptable double of the board's four session routes."""

    def __init__(self):
        self._lock = threading.Lock()
        self.requests = []
        self._scripted = {}
        board = self

        class _Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"

            def _answer(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else None
                except (UnicodeDecodeError, json.JSONDecodeError):
                    body = {"__undecodable__": raw.decode("latin-1")}
                path = self.path.split("?", 1)[0]
                with board._lock:
                    board.requests.append((self.command, path, body))
                status, answer = board._answer_for(self.command, path, body)
                data = json.dumps(answer).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _answer

            def log_message(self, format, *args):  # noqa: A002 -- the base's own name
                pass

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.base_url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def _answer_for(self, method, path, body):
        if method == "POST" and path in self._scripted:
            return self._scripted[path]
        if method == "POST" and path == ROUTES["session-start"]:
            return 201, {"ok": True, "changed": True, "session": STARTED_SESSION,
                         "help": BOARD_HELP}
        if method == "POST" and path in ROUTES.values():
            named = body.get("session") if isinstance(body, dict) else None
            return 200, {"ok": True, "changed": True,
                         "session": named or STARTED_SESSION, "help": BOARD_HELP}
        return 404, {"ok": False, "error": f"unknown route: {method} {path}"}

    def reset(self):
        with self._lock:
            self.requests = []
            self._scripted = {}

    def answer(self, verb, status, body):
        """Script `verb`'s route to answer `status` with `body`."""
        self._scripted[ROUTES[verb]] = (status, body)

    def writes(self):
        """Every request that is not a GET, as `(method, path, body)`."""
        with self._lock:
            return [r for r in self.requests if r[0] != "GET"]

    def posts(self, verb):
        """The bodies posted to `verb`'s route."""
        with self._lock:
            return [body for method, path, body in self.requests
                    if method == "POST" and path == ROUTES[verb]]

    def paths(self):
        with self._lock:
            return [(method, path) for method, path, _ in self.requests]

    def close(self):
        self._server.shutdown()
        self._server.server_close()


# ── the project and the drive ──────────────────────────────────────────────

def make_session_project(board_url, project_key=PROJECT_KEY):
    """A temp project root holding only what reporting a session needs: a
    `.env` naming the project's key and a `crucible.toml` declaring the board."""
    root = Path(tempfile.mkdtemp(prefix="session-verbs-project-"))
    (root / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={project_key}\n", encoding="utf-8")
    (root / "crucible.toml").write_text(f'[client]\nurl = "{board_url}"\n',
                                        encoding="utf-8")
    return root


#: Environment a drive never inherits: the workflow lane, any project or agent
#: identity (the orchestrator's too, which an offered line names), and the
#: project-dir steering.
STRIPPED_ENV = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_ORCHESTRATOR",
                "WORKFLOW_CYCLE", "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY",
                "CRUCIBLE_URL", "CRUCIBLE_BASE", "AGENT_ID",
                "PY_CRUCIBLE_PROJECT_DIR", "BUN_CRUCIBLE_PROJECT_DIR",
                "RUST_CRUCIBLE_PROJECT_DIR", "MVN_CRUCIBLE_PROJECT_DIR",
                "ARDUINO_CRUCIBLE_PROJECT_DIR", "GO_CRUCIBLE_PROJECT_DIR",
                "EDA_CRUCIBLE_PROJECT_DIR", "CRUCIBLE_SESSION_WRITER")


def drive(script, verb, project_dir, *argv, stdin=None, env=None,
          python_flags=(), cwd=None):
    """One `<verb> --project-dir <project_dir> <argv...>` run of the client
    at `script`, as a subprocess, `stdin` written to its standard input.
    Returns `(CompletedProcess, axi)`, `axi` being `{}` when stdout holds no
    envelope."""
    command = [sys.executable, *python_flags, str(script), verb,
               "--project-dir", str(project_dir), *argv]
    if env is None:
        full_env = {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}
    else:
        full_env = dict(env)
    result = subprocess.run(
        command, cwd=str(cwd or Path(project_dir).parent), env=full_env,
        input=stdin if stdin is not None else "", capture_output=True,
        text=True, timeout=120, check=False)
    return result, decode_envelope(result.stdout) or {}


def why(result, axi):
    """What a failed drive's assertion message carries."""
    return (f"exit={result.returncode} envelope={axi!r} "
            f"stdout={result.stdout[-600:]!r} stderr={result.stderr[-1200:]!r}")


def write_report(directory, name, document):
    """Write `document` as JSON to `<directory>/<name>`; answer the path."""
    path = Path(directory) / name
    text = document if isinstance(document, str) else json.dumps(document)
    path.write_text(text, encoding="utf-8")
    return path


def scratch_dir(test, prefix="session-verbs-scratch-"):
    directory = Path(tempfile.mkdtemp(prefix=prefix))
    test.addCleanup(shutil.rmtree, directory, True)
    return directory


# ── a sandboxed install ────────────────────────────────────────────────────

def _stub_stage(name):
    """A stage runner that does nothing and reports a converged row."""

    def _runner(target_dir, _switch=False, **_kwargs):
        return {"path": os.path.join(target_dir, name), "converged": True}

    return _runner


class SandboxedInstallMixin:
    """A real `crucible_axi.install.run_install` into a scratch target, under a
    scratch `$HOME`, `$XDG_DATA_HOME` and `$BUN_INSTALL`, with the `[server]`
    and `[unit]` stages stubbed: no service is installed and no port is probed.
    `[fleet]`, `[manifest]`, `[config]` and `[store]` are real. Mixed into a
    `unittest.TestCase`."""

    def setUp(self):
        super().setUp()  # type: ignore[misc]
        self.install = importlib.import_module("crucible_axi.install")
        self.manifest = self.install.manifest
        self.root = tempfile.mkdtemp(prefix="session-schema-install-", dir="/tmp")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)  # type: ignore[attr-defined]
        self.target_dir = os.path.join(self.root, "target")
        self.env = {
            "HOME": os.path.join(self.root, "home"),
            "XDG_DATA_HOME": os.path.join(self.root, "xdg"),
            "BUN_INSTALL": os.path.join(self.root, "bun"),
            "CRUCIBLE_NO_SERVICE": "1",
            "CRUCIBLE_NO_BUN_BOOTSTRAP": "1",
        }
        for key in ("HOME", "XDG_DATA_HOME", "BUN_INSTALL"):
            os.makedirs(self.env[key], exist_ok=True)
        self.installed_clients = os.path.join(self.target_dir, "clients")
        self.installed_schema = os.path.join(self.installed_clients, SCHEMA_NAME)
        self.manifest_file = os.path.join(self.target_dir, self.manifest.MANIFEST_FILENAME)

    def install_once(self):
        stubs = {name: _stub_stage(name) for name in ("server", "unit")
                 if name in self.install.DEFAULT_STAGE_RUNNERS}
        with mock.patch.dict(os.environ, self.env), \
                mock.patch.dict(self.install.DEFAULT_STAGE_RUNNERS, stubs):
            ok, stages, warnings = self.install.run_install(
                self.target_dir, force=False, no_service=True, no_bun_bootstrap=True)
        self.assertTrue(  # type: ignore[attr-defined]
            ok, f"the install must succeed; warnings={warnings} stages={stages}")
        return stages


__all__ = [
    "BOARD_HELP", "FIELD_FLAGS", "FULL_REPORTS", "FULL_SPEND", "MANIFEST_KEY",
    "PACKAGED_SCHEMA", "PROJECT_KEY", "REFUSED_EXIT", "ROUTES", "SCHEMA_NAME",
    "SESSION_MODULE", "SESSION_VERBS", "SPEND_FLAGS", "STARTED_SESSION",
    "SandboxedInstallMixin", "SessionBoard", "USAGE_EXIT", "body_for", "drive", "flags_for",
    "json_report", "make_session_project", "read_schema", "scratch_dir",
    "why", "write_report",
]
