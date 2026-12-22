"""In-process drives of one client's `cr-plan`, `cr-close` and `queue` over a
scripted board, for the suites on a CR's declared facts: its goal, the CRs
it corrects and its acceptance criteria (`cr-plan --goal`, `--corrects`,
`--acs`, `--withdraw`), the late spec edits its close records
(`cr-close --late-spec-edits`), and the queue's read of them
(`queue --fields`).

Not a test module: it holds no `TestCase`.

A drive runs a client's real `main()` in this process with its `_post`,
`_get` and `_patch` replaced by a `ScriptedBoard`, which answers each GET
and POST by its exact path, answers every PATCH with one scripted answer,
and records every request it is sent. No socket is opened and no process
is started: a `cr-close` drive holds the client's git lookup to its own
project directory (`git_lookup_held_to`), so a hex commit is never handed
to git.
"""

import contextlib
import io
import json
import os
import shlex
import shutil
import sys
import tempfile
import unittest
from typing import TYPE_CHECKING
from unittest import mock

from tests.client import load_client
from tests.client.a_project_dirs_git_lookup_stops_at_the_project_helpers import (
    git_lookup_held_to,
)
from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    enumerate_verbs,
    install_project_limits,
)

#: The seven clients, by stack, and the script each one is.
CLIENT_SCRIPTS = {
    "python": "python-crucible.py",
    "bun": "bun-crucible.py",
    "rust": "rust-crucible.py",
    "mvn": "mvn-crucible.py",
    "arduino": "arduino-crucible.py",
    "go": "go-crucible.py",
    "eda": "eda-crucible.py",
}

PROJECT_KEY = "declared-facts-project-key"
PLAN_PATH = f"/api/v2/projects/{PROJECT_KEY}/queue/plan"
QUEUE_PATH = f"/api/v2/projects/{PROJECT_KEY}/queue"
PLANS_PATH = f"/api/v2/projects/{PROJECT_KEY}/plans"
PROPOSALS_PATH = f"/api/v2/projects/{PROJECT_KEY}/release-proposals"
GATE_MILESTONES_PATH = (f"/api/v2/projects/{PROJECT_KEY}/milestones"
                        f"?type=pre-merge-gate")
MERGED_MILESTONES_PATH = (f"/api/v2/projects/{PROJECT_KEY}/milestones"
                          f"?type=cr-merged")
MILESTONE_POST_PATH = "/api/v2/milestones"

#: The usage exit: a refusal made before anything is sent.
USAGE_EXIT = 2

#: The facts `queue --fields` offers for a CR.
DECLARED_FACT_FIELDS = ("goal", "corrects", "correctedBy", "acs", "acsMet",
                        "lateSpecEdits")

#: The queue's default columns.
QUEUE_DEFAULT_COLUMNS = ["cr", "wave", "status", "planId", "title", "lifecycle"]

#: The environment a drive never inherits: the workflow lane and any project
#: or agent identity.
_ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID",
             "WORKFLOW_CYCLE", "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY",
             "CRUCIBLE_PROJECT_NAME", "AGENT_ID")

_TOON = load_client("toon.py")


def unscripted(method, path):
    """The answer a request the board was not scripted for gets: a 404."""
    return {"ok": False,
            "error": f'HTTP 404: {{"ok":false,"error":"unscripted {method} {path}"}}'}


class ScriptedBoard:
    """The board a drive reaches: GET and POST answers by exact path, one
    PATCH answer, and every request recorded as `(method, path, body)`."""

    def __init__(self, gets=None, posts=None, patch=None):
        self.gets = dict(gets or {})
        self.posts = dict(posts or {})
        self.patch_answer = patch if patch is not None else {"ok": True}
        self.requests = []

    def get(self, path, *_args, **_kwargs):
        self.requests.append(("GET", path, None))
        return self.gets.get(path, unscripted("GET", path))

    def post(self, path, payload, *_args, **_kwargs):
        self.requests.append(("POST", path, payload))
        return self.posts.get(path, unscripted("POST", path))

    def patch(self, path, payload, *_args, **_kwargs):
        self.requests.append(("PATCH", path, payload))
        return self.patch_answer

    def sent(self, method, path=None):
        """The bodies of every `method` request (to `path`, when given)."""
        return [body for m, p, body in self.requests
                if m == method and (path is None or p == path)]


def board_refusal(status, error, help_steps):
    """A refusal as a client's transport answers it: `ok: false` and an
    `HTTP <status>: <json body>` error carrying the board's `error` and
    `help`."""
    body = json.dumps({"ok": False, "error": error, "help": list(help_steps)},
                      ensure_ascii=False)
    return {"ok": False, "error": f"HTTP {status}: {body}"}


def decode_envelope(stdout_text):
    """The `axi` object of a TOON or JSON envelope, or `{}` when stdout
    holds none."""
    text = (stdout_text or "").strip()
    if not text:
        return {}
    if text.startswith("{"):
        try:
            decoded = json.loads(text)
        except ValueError:
            return {}
        if isinstance(decoded, dict):
            return decoded.get("axi", decoded)
        return {}
    try:
        decoded = _TOON.decode(text)
    except Exception:  # noqa: BLE001 -- an undecodable stdout holds no envelope
        return {}
    if isinstance(decoded, dict) and isinstance(decoded.get("axi"), dict):
        return decoded["axi"]
    return {}


def command_flags(line, verb):
    """The flags of the `verb …` command `line` offers, as `{flag: value}`
    (shell-split, so a value is read quoted or bare alike), or None when the
    line offers no such command."""
    marker = f"{verb} --"
    at = line.find(marker)
    if at < 0:
        return None
    words = shlex.split(line[at:])
    flags = {}
    for index, word in enumerate(words):
        if word.startswith("--"):
            following = words[index + 1] if index + 1 < len(words) else None
            flags[word] = (None if following is None or following.startswith("--")
                           else following)
    return flags


def ids_in(cell):
    """The CR ids a queue cell names: a list's items, or a text cell's ids
    split on spaces or commas."""
    if isinstance(cell, list):
        return [str(item) for item in cell]
    return [part for part in str(cell).replace(",", " ").split() if part]


def verb_parser(client, verb):
    """`client`'s real subparser for `verb`, read from its own argparse."""
    return enumerate_verbs(f"declared-facts-{client}", CLIENT_FILES[client]).get(verb)


# A static checker reads the mixin as the TestCase it is mixed into; at run
# time it is a plain class, so discovery never collects it.
_MixinBase = unittest.TestCase if TYPE_CHECKING else object


class ClientDriveCase(_MixinBase):
    """Drives ONE client (`CLIENT`) in process. A mixin: only the concrete
    per-client classes inherit `unittest.TestCase`."""

    CLIENT: str = ""

    def setUp(self):
        self.module = load_client(CLIENT_SCRIPTS[self.CLIENT])
        self.project_dir = tempfile.mkdtemp(prefix=f"declared-facts-{self.CLIENT}-")
        self.addCleanup(shutil.rmtree, self.project_dir, True)
        with open(os.path.join(self.project_dir, ".env"), "w", encoding="utf-8") as fh:
            fh.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n")
            fh.write("CRUCIBLE_PROJECT_NAME=declared-facts-project\n")
        install_project_limits(self.project_dir)
        saved = {k: os.environ.get(k) for k in _ENV_KEYS}
        for k in _ENV_KEYS:
            os.environ.pop(k, None)
        self.addCleanup(self._restore_env, saved)

    @staticmethod
    def _restore_env(saved):
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def drive(self, argv, board):
        """Run `argv` (plus `--project-dir`) against `board`. Returns
        `(exit code, axi)`; stdout and stderr are kept on `self.out` and
        `self.err`."""
        out, err = io.StringIO(), io.StringIO()
        code = 0
        full_argv = ["client", *argv, "--project-dir", self.project_dir]
        with mock.patch.object(self.module, "_post", side_effect=board.post, create=True), \
                mock.patch.object(self.module, "_get", side_effect=board.get, create=True), \
                mock.patch.object(self.module, "_patch", side_effect=board.patch,
                                  create=True), \
                git_lookup_held_to(self.module, self.project_dir), \
                mock.patch.object(sys, "argv", full_argv), \
                mock.patch.dict(os.environ), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                self.module.main()
            except SystemExit as exc:
                code = (exc.code if isinstance(exc.code, int)
                        else (0 if exc.code is None else 1))
        self.out, self.err = out.getvalue(), err.getvalue()
        return code, decode_envelope(self.out)

    def why(self, code, axi):
        """What a failed assertion about a drive carries."""
        if axi:
            return f"{self.CLIENT}: exit={code} axi={axi!r}"
        return (f"{self.CLIENT}: exit={code} no envelope; "
                f"stdout={self.out[-400:]!r} stderr={self.err[-400:]!r}")
