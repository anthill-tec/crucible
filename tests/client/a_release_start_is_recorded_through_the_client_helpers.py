"""Plain helpers for the `release-start` client suites: the scripted board
transport and the per-client drive, shared by the unit module and the
integration module (which adds a real git repository as the project).

    release-start --label <X> [--commit <sha>] --agent <id>

sends `POST /api/v2/projects/<key>/release-proposals/<X>/start` with the body
`{agentId, commit}`, `commit` defaulting to the project's `git rev-parse HEAD`.
"""

import io
import json
import os
import shutil
import tempfile
import unittest
import urllib.error
import urllib.parse
from email.message import Message
from unittest import mock

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.client_fleet_envelope_census_helpers import declare_and_require_board
from tests.client.live_run_harness import load_toon
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    ENV_KEYS,
    _load_module_by_path,
    _run_main,
)

VERB = "release-start"
AGENT = "release-starter-under-test"
PROJECT_KEY = "3d8e5b1a-7c2f-4e9a-a6b3-9f0e1d2c3b4a"
LABEL = "1.4.0"
UNREACHABLE_BOARD = "http://127.0.0.1:1"
START_PATH = f"/api/v2/projects/{PROJECT_KEY}/release-proposals/{LABEL}/start"


def clients():
    """Every client in the test install, by its script name."""
    scripts = sorted(p for p in TEST_INSTALL_CLIENTS.glob("*-crucible.py"))
    return {p.name[: -len("-crucible.py")]: p for p in scripts}


class _Response:
    """A plain response double, read and closed the way the transport does."""

    def __init__(self, payload):
        self._bytes = json.dumps(payload).encode()

    def read(self):
        return self._bytes

    def close(self):
        pass


class ScriptedBoard:
    """A fake `urllib.request.urlopen`. Records `(method, path, body)` for
    every request; answers a scripted `(status, body)` for a `(method, path)`
    it was given, and an unreachable board for anything else."""

    def __init__(self, answers):
        self.answers = answers
        self.requests = []

    def __call__(self, request, *args, **kwargs):
        path = urllib.parse.urlsplit(request.full_url).path
        data = request.data
        body = json.loads(data.decode()) if data else None
        method = request.get_method()
        self.requests.append((method, path, body))
        if (method, path) not in self.answers:
            raise urllib.error.URLError("the scripted board answers nothing here")
        status, payload = self.answers[(method, path)]
        if status >= 400:
            raise urllib.error.HTTPError(
                request.full_url, status, "refused", Message(),
                io.BytesIO(json.dumps(payload).encode()))
        return _Response(payload)

    def sent(self, method, path=None):
        return [r for r in self.requests
                if r[0] == method and (path is None or r[1] == path)]


class ReleaseStartCase(unittest.TestCase):
    """A scratch project directory declaring an unreachable board (so only
    the scripted transport ever answers), the fleet's context keys cleared,
    and every client driven through its real `main()`."""

    @classmethod
    def setUpClass(cls):
        cls.clients = clients()
        assert cls.clients, f"no client found in {TEST_INSTALL_CLIENTS}"
        cls.toon = load_toon()

    def setUp(self):
        self.tmpdir = os.path.realpath(tempfile.mkdtemp(prefix="release-start-"))
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.prepare_project()
        with open(os.path.join(self.tmpdir, ".env"), "w") as fh:
            fh.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
                     "CRUCIBLE_PROJECT_NAME=release-start-project\n")
        declare_and_require_board(self.tmpdir, UNREACHABLE_BOARD, "a release-start drive")
        saved = {k: os.environ.get(k) for k in ENV_KEYS}
        for k in ENV_KEYS:
            os.environ.pop(k, None)
        self.addCleanup(self._restore_env, saved)

    def prepare_project(self):
        """A hook for a subclass that needs the project directory populated
        before the project's own files are written."""

    @staticmethod
    def _restore_env(saved):
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def drive(self, client, board, *argv):
        module = _load_module_by_path(
            self.clients[client], f"release_start_under_test_{client.replace('-', '_')}")
        with mock.patch("urllib.request.urlopen", board):
            code, out, err = _run_main(module, [
                VERB, *argv, "--agent", AGENT, "--project-dir", self.tmpdir])
        decoded = self.toon.decode(out)
        self.assertIn("axi", decoded,
                      f"[{client}] stdout must be a TOON-AXI envelope; "
                      f"stdout={out!r} stderr={err!r}")
        return code, decoded["axi"], err

    @staticmethod
    def help_lines(axi):
        return [str(line) for line in axi.get("help") or []]
