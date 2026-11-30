"""Every ingest a client sends states the stack that produced it.

Three layers, each driven for real:

* the shared ingest path (`post_ingest` in `clients/_crucible_axi.py`) refuses
  a call that names no stack, and puts the stack it is given on the body it
  sends to each run-ingest route, whether or not the body closes a started run;
* a census over the five clients' sources finds every `post_ingest` call, however
  it is reached, and requires each to hand over the client's own `_STACK`;
* each client x route cell is driven through the client's own code with a
  recording `_post`, once with the run's start accepted (a runId came back) and
  once with it refused, and the ingest body must name that client's stack.

Every HTTP call goes to the recording `_post`/`_get` stubs, and each fixture
project declares an unreachable board besides, so no live board is touched.
"""

import argparse
import ast
import contextlib
import importlib.util
import io
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client.fake_nextest import read_calls
from tests.client.live_run_harness import (
    STREAM_CODEC,
    STREAM_ROUTE,
    get_answering_health,
    write_fake_bun,
    write_fake_cargo,
    write_fake_mvnw,
)
from tests.client.client_fleet_envelope_census_helpers import (
    EDA_PROBE_DIR,
    declare_board,
    declare_eda_entries,
    fake_go_body,
    install_project_limits,
    seed_eda_run,
    write_eda_project,
    write_go_module,
)
from tests.client import CLIENT_SOURCE_DIR, TEST_INSTALL_CLIENTS

REPO = Path(__file__).resolve().parents[3]
CLIENTS_DIR = TEST_INSTALL_CLIENTS
AXI_PATH = CLIENTS_DIR / "_crucible_axi.py"

RUN_START = "/api/v2/runs/start"
RUNS = "/api/v2/runs"
PARSED = "/api/v2/runs/parsed"
COMPILE = "/api/v2/runs/compile"
INGEST_ROUTES = (RUNS, PARSED, COMPILE)

# Each client's own stack name, as the board will store it.
CLIENT_STACKS = {"arduino": "arduino", "bun": "bun", "mvn": "mvn",
                 "python": "python", "rust": "rust", "go": "go",
                 "eda": "eda"}

AGENT = "stack-census-probe"
PROJECT_KEY = "stack-census-project-key"
RUN_ID = "run-stack-census-0001"
UNREACHABLE_BOARD = "http://127.0.0.1:1"

START_ACCEPTED = {"ok": True, "runId": RUN_ID}
START_REFUSED = {"ok": False, "error": "run lifecycle unavailable on this board"}
# A board that answers the start `ok` but opens no run: the ingest is then the
# single-shot body, exactly as after a refusal.
START_OPENED_NONE = {"ok": True}
INGEST_OK = {"ok": True, "event": "evt-stack-census",
             "run": {"total": 1, "passed": 1, "failed": 0, "pending": 0}}
BOARD_OFFLINE = {"ok": False, "error": "connection failed: board offline"}

ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID",
            "WORKFLOW_CYCLE")

JUNIT_ONE_PASS = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<testsuites name="probe" tests="1" failures="0" errors="0">\n'
    '  <testsuite name="probe::probe_tests" tests="1" failures="0" errors="0">\n'
    '    <testcase name="it_passes" classname="probe::probe_tests" time="0.001"/>\n'
    '  </testsuite>\n'
    '</testsuites>\n')

SUMMARY_ONE_PASS = {"total": 1, "passed": 1, "failed": 0, "pending": 0,
                    "duration_ms": 1}


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _load_client(client):
    return _load(CLIENTS_DIR / f"{client}-crucible.py",
                 f"{client}_crucible_under_stack_census")


class _RecordingPost:
    """A client's `_post` seam: records every (path, body) and answers the run
    start with the reply the test chose, a stream batch with the bytes it
    makes held (as the board answers it, CR-CRU-200), every other POST with
    `ok`."""

    def __init__(self, start_reply=START_ACCEPTED):
        self.start_reply = start_reply
        self.calls = []

    def __call__(self, path, payload=None, *_args, **_kwargs):
        self.calls.append((path, dict(payload or {})))
        if path == RUN_START:
            return dict(self.start_reply)
        if STREAM_ROUTE.match(path):
            body = payload or {}
            held = int(body.get("from") or 0) + len(str(body.get("data") or "").encode("utf-8"))
            return {"ok": True, "runId": RUN_ID, "held": held}
        return dict(INGEST_OK)

    def bodies(self, path):
        return [body for posted, body in self.calls if posted == path]

    def paths(self):
        return [posted for posted, _body in self.calls]


# ── the shared ingest path ────────────────────────────────────────────────


class PostIngestRequiresAndCarriesTheStackTest(unittest.TestCase):
    """`post_ingest(post_fn, path, payload, *, stack, release=None)`."""

    def setUp(self):
        self.axi = _load(AXI_PATH, "crucible_axi_under_stack_census")

    def _send(self, path, payload, **kwargs):
        recorder = _RecordingPost()
        with contextlib.redirect_stderr(io.StringIO()):
            self.axi.post_ingest(recorder, path, payload, **kwargs)
        return recorder

    def _body(self, payload_run_id=None):
        body = {"projectKey": PROJECT_KEY, "agentId": AGENT,
                "summary": dict(SUMMARY_ONE_PASS)}
        if payload_run_id:
            body["runId"] = payload_run_id
        return body

    def test_a_call_naming_no_stack_is_refused_with_a_type_error_and_posts_nothing(self):
        recorder = _RecordingPost()
        with self.assertRaises(TypeError) as raised, \
                contextlib.redirect_stderr(io.StringIO()):
            self.axi.post_ingest(recorder, PARSED, self._body())
        self.assertIn("stack", str(raised.exception),
                      "the refusal must name the missing `stack` keyword")
        self.assertEqual(recorder.calls, [],
                         "a refused call must send nothing to the board")

    def _assert_route_carries_the_stack(self, path):
        for run_id in (None, RUN_ID):
            with self.subTest(route=path, run_id=run_id):
                recorder = self._send(path, self._body(run_id), stack="x")
                bodies = recorder.bodies(path)
                self.assertEqual(
                    len(bodies), 1,
                    f"exactly one body must go to {path}; posted to "
                    f"{recorder.paths()!r}")
                self.assertEqual(
                    bodies[0].get("stack"), "x",
                    f"the body sent to {path} must carry the stack it was "
                    f"given; got keys={sorted(bodies[0])!r}")
                self.assertEqual(bodies[0].get("runId"), run_id,
                                 "the runId (or its absence) is left as given")
                self.assertEqual(bodies[0].get("projectKey"), PROJECT_KEY,
                                 "the rest of the body is left as given")

    def test_a_raw_run_ingest_carries_the_given_stack_with_and_without_a_run_id(self):
        self._assert_route_carries_the_stack(RUNS)

    def test_a_parsed_run_ingest_carries_the_given_stack_with_and_without_a_run_id(self):
        self._assert_route_carries_the_stack(PARSED)

    def test_a_compile_ingest_carries_the_given_stack_with_and_without_a_run_id(self):
        self._assert_route_carries_the_stack(COMPILE)

    def test_a_release_run_ingest_carries_the_stack_beside_the_release(self):
        for path in INGEST_ROUTES:
            with self.subTest(route=path):
                recorder = self._send(path, self._body(RUN_ID), stack="x",
                                      release="0.4.0")
                bodies = recorder.bodies(path)
                self.assertEqual(len(bodies), 1)
                self.assertEqual(
                    (bodies[0].get("stack"), bodies[0].get("release")),
                    ("x", "0.4.0"),
                    f"a release run's ingest states both its stack and its "
                    f"release; got keys={sorted(bodies[0])!r}")


# ── the census over the five clients' sources ─────────────────────────────

# The shared ingest (`clients/_crucible_axi.py`): a client's call to it is an
# ingest call exactly as a `post_ingest` call is, and must hand over `_STACK`.
SHARED_INGEST = "ingest_reports"
INGEST_CALLEES = ("post_ingest", SHARED_INGEST)


def _shared_ingest_name():
    """`SHARED_INGEST`, once the shared module is shown to define it: a census
    keyed to a name the shared module does not carry would recognise nothing."""
    axi = _load(AXI_PATH, "crucible_axi_shared_ingest_name")
    return getattr(axi, SHARED_INGEST).__name__


def _callee(call):
    func = call.func
    return (func.attr if isinstance(func, ast.Attribute)
            else func.id if isinstance(func, ast.Name) else None)



def _post_ingest_calls(source):
    """Every ingest call in `source` \u2014 `post_ingest`, or the shared ingest
    (`SHARED_INGEST`) \u2014 however it is reached
    (`_axi().post_ingest(...)`, `axi.post_ingest(...)`, `post_ingest(...)`),
    each paired with the name of the function it sits in."""
    found = []

    def visit(node, owner):
        for child in ast.iter_child_nodes(node):
            child_owner = owner
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                child_owner = child.name
            if isinstance(child, ast.Call):
                func = child.func
                name = (func.attr if isinstance(func, ast.Attribute)
                        else func.id if isinstance(func, ast.Name) else None)
                if name in INGEST_CALLEES:
                    found.append((child_owner, child))
            visit(child, child_owner)

    visit(ast.parse(source), "<module>")
    return found


def _states_its_own_stack(call):
    """True only for an explicit `stack=_STACK` keyword."""
    for keyword in call.keywords:
        if keyword.arg == "stack":
            return (isinstance(keyword.value, ast.Name)
                    and keyword.value.id == "_STACK")
    return False


def _route_of(call):
    if _callee(call) == SHARED_INGEST:
        # The shared ingest has one route: it sends `/api/v2/runs`.
        return RUNS
    if len(call.args) >= 2 and isinstance(call.args[1], ast.Constant):
        return call.args[1].value
    return "<computed route>"


def _call_sites_without_own_stack(source):
    return [f"{owner} -> {_route_of(call)}"
            for owner, call in _post_ingest_calls(source)
            if not _states_its_own_stack(call)]


_SYNTHETIC_CLIENT = '''
def states_it():
    return _axi().post_ingest(_post, "/api/v2/runs", body, stack=_STACK)

def names_none():
    return axi.post_ingest(_post, "/api/v2/runs/parsed", body)

def names_a_literal():
    return post_ingest(_post, "/api/v2/runs/compile", body, stack="rust")

def hides_it_in_kwargs():
    return _axi().post_ingest(_post, "/api/v2/runs", body, release=r, **extra)
'''


class EveryPostIngestCallStatesTheClientsOwnStackTest(unittest.TestCase):
    """Zero `post_ingest` call sites without `stack=_STACK`, in any client."""

    def assert_census_reads_the_synthetic_client(self):
        found = _post_ingest_calls(_SYNTHETIC_CLIENT)
        self.assertEqual(
            [owner for owner, _call in found],
            ["states_it", "names_none", "names_a_literal", "hides_it_in_kwargs"],
            "the census must find a call however `post_ingest` is reached")
        self.assertEqual(
            _call_sites_without_own_stack(_SYNTHETIC_CLIENT),
            ["names_none -> /api/v2/runs/parsed",
             "names_a_literal -> /api/v2/runs/compile",
             "hides_it_in_kwargs -> /api/v2/runs"],
            "the census must flag every call that does not pass `stack=_STACK` "
            "and only those")

    def assert_client_states_its_stack_everywhere(self, client):
        self.assert_census_reads_the_synthetic_client()
        source = (CLIENT_SOURCE_DIR / f"{client}-crucible.py").read_text()
        found = _post_ingest_calls(source)
        self.assertTrue(
            found,
            f"the census found no `post_ingest` call in {client}-crucible.py, "
            f"so it measured nothing; every ingest goes through it")
        missing = _call_sites_without_own_stack(source)
        self.assertEqual(
            missing, [],
            f"{len(missing)} of {len(found)} `post_ingest` calls in "
            f"{client}-crucible.py do not pass `stack=_STACK`: {missing!r}")

    def test_every_arduino_ingest_call_passes_its_own_stack(self):
        self.assert_client_states_its_stack_everywhere("arduino")

    def test_every_bun_ingest_call_passes_its_own_stack(self):
        self.assert_client_states_its_stack_everywhere("bun")

    def test_every_mvn_ingest_call_passes_its_own_stack(self):
        self.assert_client_states_its_stack_everywhere("mvn")

    def test_every_python_ingest_call_passes_its_own_stack(self):
        self.assert_client_states_its_stack_everywhere("python")

    def test_every_rust_ingest_call_passes_its_own_stack(self):
        self.assert_client_states_its_stack_everywhere("rust")


_SYNTHETIC_SHARED_INGEST_CLIENT = '''
def files_through_the_shared_ingest(rc):
    return _axi().{shared}(_post, _get, codec="junit", report_paths=paths,
                           stack=_STACK, runner_exit=rc)

def shares_but_names_no_stack(rc):
    return axi.{shared}(_post, _get, codec="junit", report_paths=paths,
                        runner_exit=rc)

def shares_a_literal_stack(rc):
    return {shared}(_post, _get, codec="junit", report_paths=paths,
                    stack="python", runner_exit=rc)

def still_posts_directly():
    return _axi().post_ingest(_post, "/api/v2/runs/parsed", body, stack=_STACK)
'''


class TheCensusReadsTheSharedIngestAsAnIngestCallTest(unittest.TestCase):
    """A client-module call to the shared ingest is an ingest call: found
    however it is reached, and flagged unless it hands over `stack=_STACK`.
    Proved on a synthetic client, never on the live clients."""

    def setUp(self):
        self.source = _SYNTHETIC_SHARED_INGEST_CLIENT.replace(
            "{shared}", _shared_ingest_name())

    def test_every_shared_ingest_call_is_found_beside_a_post_ingest_call(self):
        self.assertEqual(
            [owner for owner, _call in _post_ingest_calls(self.source)],
            ["files_through_the_shared_ingest", "shares_but_names_no_stack",
             "shares_a_literal_stack", "still_posts_directly"],
            "the census must find a shared-ingest call however it is reached")

    def test_a_shared_ingest_call_handed_its_own_stack_is_not_flagged(self):
        flagged = _call_sites_without_own_stack(self.source)
        self.assertNotIn("files_through_the_shared_ingest -> /api/v2/runs",
                         flagged)
        self.assertNotIn("still_posts_directly -> /api/v2/runs/parsed", flagged)

    def test_a_shared_ingest_call_without_its_own_stack_is_flagged_on_the_runs_route(self):
        self.assertEqual(
            _call_sites_without_own_stack(self.source),
            ["shares_but_names_no_stack -> /api/v2/runs",
             "shares_a_literal_stack -> /api/v2/runs"],
            "the census must flag every shared-ingest call that does not pass "
            "`stack=_STACK`, and only those")


# ── each client x route, driven through the client ────────────────────────


class _ClientIngestCase(unittest.TestCase):
    """One throwaway project per test, the client loaded fresh, and every POST
    and GET it makes answered by stubs."""

    CLIENT = ""

    def setUp(self):
        self.module = _load_client(self.CLIENT)
        self.stack = CLIENT_STACKS[self.CLIENT]
        self.project_dir = tempfile.mkdtemp(prefix=f"stack-census-{self.CLIENT}-")
        self.addCleanup(shutil.rmtree, self.project_dir, ignore_errors=True)
        with open(os.path.join(self.project_dir, ".env"), "w") as handle:
            handle.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n")
        install_project_limits(self.project_dir)
        declare_board(Path(self.project_dir) / "crucible.toml", UNREACHABLE_BOARD)
        saved = {key: os.environ.get(key) for key in ENV_KEYS}
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        self.addCleanup(self._restore_env, saved)

    @staticmethod
    def _restore_env(saved):
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def drive(self, start_reply, body):
        """Run `body` with the client's `_post` recording and its `_get` offline
        but for the board's health;
        a verb's exit is part of the drive, not an error of it."""
        recorder = _RecordingPost(start_reply)
        with mock.patch.object(self.module, "_post", side_effect=recorder,
                               create=True), \
                mock.patch.object(self.module, "_get", create=True,
                                  side_effect=get_answering_health(BOARD_OFFLINE)), \
                contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()), \
                contextlib.suppress(SystemExit):
            body()
        return recorder

    def start_then(self, start_reply, ingest):
        """Open the run through the client's own `_start_run`, then hand
        whatever runId came back (None when refused) to `ingest`."""
        def body():
            run_id, _warnings = self.module._start_run(self.project_dir, AGENT)
            ingest(run_id)
        return self.drive(start_reply, body)

    def assert_ingest_states_the_stack(self, recorder, route, start_reply):
        bodies = recorder.bodies(route)
        self.assertEqual(
            len(bodies), 1,
            f"{self.CLIENT}: exactly one body must reach {route}; posted to "
            f"{recorder.paths()!r}")
        body = bodies[0]
        if start_reply is START_ACCEPTED:
            self.assertEqual(
                body.get("runId"), RUN_ID,
                f"{self.CLIENT} {route}: the accepted start's runId must ride "
                f"the ingest, or this drive closed no started run; "
                f"got keys={sorted(body)!r}")
        else:
            self.assertNotIn(
                "runId", body,
                f"{self.CLIENT} {route}: with no run opened the ingest is the "
                f"single-shot body; got keys={sorted(body)!r}")
        self.assertEqual(
            body.get("stack"), self.stack,
            f"{self.CLIENT} {route}: the ingest body must name the stack that "
            f"produced it ({self.stack!r}); got stack={body.get('stack')!r} "
            f"keys={sorted(body)!r}")

    def write_junit(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        Path(path).write_text(JUNIT_ONE_PASS)
        return path


class ArduinoStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """arduino: `/runs/compile` through `_ingest_compile`, `/runs` through
    the native-test body `_run_native_tests_body` and the shared ingest (its
    `make` spawn replaced by a fake that writes one passing report)."""

    CLIENT = "arduino"

    def _compile(self):
        self.module._ingest_compile(self.project_dir, PROJECT_KEY, AGENT,
                                    "probe.ino:1:1: error: boom", context={})

    def test_a_compile_ingest_states_the_arduino_stack_with_no_run_opened(self):
        """The arduino compile ingest closes no run: it is sent before any run
        opens, so it is always the single-shot body."""
        recorder = self.drive(START_ACCEPTED, self._compile)
        self.assertNotIn(RUN_START, recorder.paths(),
                         "the arduino compile ingest opens no run")
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_REFUSED)

    def _native_tests(self):
        native_dir = os.path.join(self.project_dir, "tests", "native")
        os.makedirs(native_dir, exist_ok=True)
        args = argparse.Namespace(agent=AGENT, release=None, dir=None,
                                  reports=None, log=None, cycle=None)

        def fake_make(cmd, _cwd, env, _log_path, _narrator=None, capture=False):
            self.write_junit(os.path.join(env["REPORTS_DIR"], "TEST-probe.xml"))
            return subprocess.CompletedProcess(cmd, 0, stdout="1 Tests 0 Failures\n",
                                               stderr="")

        with mock.patch.object(self.module._axi(), "run_streamed",
                               side_effect=fake_make):
            self.module._run_native_tests_body(args, "test", None, False,
                                               self.project_dir)

    def assert_report_ingest_states_the_stack(self, start_reply):
        recorder = self.drive(start_reply, self._native_tests)
        self.assert_ingest_states_the_stack(recorder, RUNS, start_reply)
        self.assertEqual(recorder.bodies(PARSED), [],
                         f"arduino files no report on {PARSED}; posted to "
                         f"{recorder.paths()!r}")

    def test_a_report_ingest_states_the_arduino_stack_when_its_start_was_accepted(self):
        self.assert_report_ingest_states_the_stack(START_ACCEPTED)

    def test_a_report_ingest_states_the_arduino_stack_when_its_start_was_refused(self):
        self.assert_report_ingest_states_the_stack(START_REFUSED)


class BunStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """bun: `regression` (its run opened through `_start_run`, its report sent
    through the shared ingest), and `_start_run` then `_ingest_compile` with
    whatever runId came back."""

    CLIENT = "bun"

    def _regression(self):
        fake = write_fake_bun(self.project_dir, 1)
        args = argparse.Namespace(
            project_dir=self.project_dir, package_dir=self.project_dir,
            bun=fake, agent=AGENT, reports="reports", coverage=False, log=None,
            cycle=None, release=None, no_lifecycle=False)
        self.module.cmd_regression(args)

    def _compile(self, run_id):
        self.module._ingest_compile(self.project_dir, AGENT,
                                    "src/a.ts(1,1): error TS2304: boom",
                                    run_id=run_id)

    def test_a_report_ingest_states_the_bun_stack_when_its_start_was_accepted(self):
        recorder = self.drive(START_ACCEPTED, self._regression)
        self.assert_ingest_states_the_stack(recorder, RUNS, START_ACCEPTED)
        self.assertEqual(recorder.bodies(PARSED), [],
                         f"bun files no report on {PARSED}; posted to "
                         f"{recorder.paths()!r}")

    def test_a_report_ingest_states_the_bun_stack_when_its_start_was_refused(self):
        recorder = self.drive(START_REFUSED, self._regression)
        self.assert_ingest_states_the_stack(recorder, RUNS, START_REFUSED)
        self.assertEqual(recorder.bodies(PARSED), [],
                         f"bun files no report on {PARSED}; posted to "
                         f"{recorder.paths()!r}")

    def test_a_compile_ingest_states_the_bun_stack_when_its_start_was_accepted(self):
        recorder = self.start_then(START_ACCEPTED, self._compile)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_ACCEPTED)

    def test_a_compile_ingest_states_the_bun_stack_when_its_start_was_refused(self):
        recorder = self.start_then(START_REFUSED, self._compile)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_REFUSED)


class MvnStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """mvn: the `test` and `regression` verbs (`main`), which open the run
    themselves and send their reports through the shared ingest over a fake
    `mvnw` writing one passing report, and `_start_run` then
    `_ingest_compile` with whatever runId came back."""

    CLIENT = "mvn"

    def _verb(self, verb):
        write_fake_mvnw(self.project_dir)
        argv = ["mvn-crucible.py", verb, "--project-dir", self.project_dir,
                "--agent", AGENT]
        with mock.patch.object(sys, "argv", argv):
            self.module.main()

    def _compile(self, run_id):
        self.module._ingest_compile(self.project_dir, AGENT,
                                    "[ERROR] /src/A.java:[1,1] boom",
                                    context={}, run_id=run_id)

    def assert_report_ingest_states_the_stack(self, verb, start_reply):
        recorder = self.drive(start_reply, lambda: self._verb(verb))
        self.assert_ingest_states_the_stack(recorder, RUNS, start_reply)
        self.assertEqual(recorder.bodies(PARSED), [],
                         f"mvn files no report on {PARSED}; posted to "
                         f"{recorder.paths()!r}")

    def test_a_test_report_ingest_states_the_mvn_stack_when_its_start_was_accepted(self):
        self.assert_report_ingest_states_the_stack("test", START_ACCEPTED)

    def test_a_test_report_ingest_states_the_mvn_stack_when_its_start_was_refused(self):
        self.assert_report_ingest_states_the_stack("test", START_REFUSED)

    def test_a_regression_report_ingest_states_the_mvn_stack_when_its_start_was_accepted(self):
        self.assert_report_ingest_states_the_stack("regression", START_ACCEPTED)

    def test_a_regression_report_ingest_states_the_mvn_stack_when_its_start_was_refused(self):
        self.assert_report_ingest_states_the_stack("regression", START_REFUSED)

    def test_a_compile_ingest_states_the_mvn_stack_when_its_start_was_accepted(self):
        recorder = self.start_then(START_ACCEPTED, self._compile)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_ACCEPTED)

    def test_a_compile_ingest_states_the_mvn_stack_when_its_start_was_refused(self):
        recorder = self.start_then(START_REFUSED, self._compile)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_REFUSED)


_PYTHON_FIXTURE_PKG = "stack_census_python_fixture_pkg"
_PYTHON_FIXTURE_TEST = """import unittest


class FixtureTest(unittest.TestCase):
    def test_passes(self):
        self.assertTrue(True)
"""
# An interpreter that dies before writing any report: the client's
# collection-failure path, which files the captured output as a compile ingest.
_PYTHON_DIES_BEFORE_ANY_REPORT = (
    "#!/bin/sh\n"
    "echo 'SyntaxError: invalid syntax (stack census probe)' >&2\n"
    "exit 1\n")


class PythonStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """python: the whole `test` verb (`main`), which opens the run itself — a
    real unittest run over a one-test fixture for `/runs` (closed from the
    runner's stream, CR-CRU-224), and an interpreter that dies before writing
    anything for `/runs/compile`. A unittest run whose start opened no run
    files nothing at all (CR-CRU-224 section S3): its run start is then the
    one body that states the stack."""

    CLIENT = "python"

    def _test_verb(self, python):
        argv = ["python-crucible.py", "test", "--project-dir", self.project_dir,
                "--python", python, "--tests", f"{_PYTHON_FIXTURE_PKG}.test_fixture",
                "--reports", "reports", "--agent", AGENT]
        with mock.patch.object(sys, "argv", argv):
            self.module.main()

    def _passing_suite(self):
        pkg = Path(self.project_dir, _PYTHON_FIXTURE_PKG)
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "__init__.py").write_text("")
        (pkg / "test_fixture.py").write_text(_PYTHON_FIXTURE_TEST)
        self._test_verb(sys.executable)

    def _dying_interpreter(self):
        fake = Path(self.project_dir, "python-that-dies")
        fake.write_text(_PYTHON_DIES_BEFORE_ANY_REPORT)
        fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
        self._test_verb(str(fake))

    def assert_closed_from_its_stream(self, recorder):
        closes = recorder.bodies(RUNS)
        # CR-CRU-224: a unittest run closes once from its runner's stream.
        self.assertEqual(
            [(body.get("codec"), "data" in body) for body in closes],
            [(STREAM_CODEC, False)],
            f"python: a unittest run is closed once from its runner's stream, "
            f"carrying no report; posted to {recorder.paths()!r}")

    def assert_nothing_filed_and_the_start_states_the_stack(self, recorder):
        """CR-CRU-224 section S3: an open that answers no `runId` sets no
        stream and files nothing -- no `/runs`, no `/runs/compile`, no
        `/runs/parsed` -- so the run start is the one body naming the stack."""
        filed = [path for path in recorder.paths() if path in INGEST_ROUTES]
        self.assertEqual(
            filed, [],
            f"python: a unittest run whose start opened no run files nothing; "
            f"posted to {recorder.paths()!r}")
        starts = recorder.bodies(RUN_START)
        self.assertEqual(
            [body.get("stack") for body in starts], [self.stack],
            f"python: the one run start names the python stack; "
            f"posted to {recorder.paths()!r}")

    def test_a_report_ingest_states_the_python_stack_when_its_start_was_accepted(self):
        recorder = self.drive(START_ACCEPTED, self._passing_suite)
        self.assert_closed_from_its_stream(recorder)
        self.assert_ingest_states_the_stack(recorder, RUNS, START_ACCEPTED)

    def test_a_refused_start_files_no_python_unittest_run_and_the_start_states_the_stack(self):
        """Refused start, CR-CRU-224 section S3 — a start that opened no run: the unittest run
        files nothing, where before it filed a single-shot body."""
        recorder = self.drive(START_REFUSED, self._passing_suite)
        self.assert_nothing_filed_and_the_start_states_the_stack(recorder)

    def test_a_start_that_opened_no_run_files_no_python_unittest_run(self):
        """A board that answers the start `ok` with no runId opened nothing:
        the unittest run files nothing (CR-CRU-224 section S3)."""
        recorder = self.drive(START_OPENED_NONE, self._passing_suite)
        self.assert_nothing_filed_and_the_start_states_the_stack(recorder)

    def test_a_compile_ingest_states_the_python_stack_when_its_start_was_accepted(self):
        recorder = self.drive(START_ACCEPTED, self._dying_interpreter)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_ACCEPTED)

    def test_a_refused_start_files_no_compile_ingest_for_a_python_unittest_run(self):
        """An interpreter that dies with no run opened: nothing is filed, the
        compile ingest included (CR-CRU-224 section S3)."""
        recorder = self.drive(START_REFUSED, self._dying_interpreter)
        self.assert_nothing_filed_and_the_start_states_the_stack(recorder)


class RustStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """rust: the `test` and `regression-ingest` verbs (`main`), which open
    the run themselves and stream their tests through nextest (the shared fake
    `cargo` first on PATH, running one passing test), closing the run from
    that stream; and `_start_run` then `_ingest_rustc_stderr` with whatever
    runId came back. A rust run whose start opened no run still runs its
    tests with the stream on and files nothing: one `ok: false` envelope names
    the refusal, and the run start is the one body that states the stack."""

    CLIENT = "rust"
    REFUSAL = START_REFUSED["error"]

    def setUp(self):
        super().setUp()
        self.bin_dir = tempfile.mkdtemp(prefix="stack-census-rust-bin-")
        self.addCleanup(shutil.rmtree, self.bin_dir, ignore_errors=True)
        write_fake_cargo(self.bin_dir)
        self.calls_path = os.path.join(self.project_dir, "cargo-calls.jsonl")
        Path(self.project_dir, "Cargo.toml").write_text(
            '[package]\nname = "probe"\nversion = "0.1.0"\nedition = "2021"\n')
        self.stdout = ""

    def _compile(self, run_id):
        self.module._ingest_rustc_stderr(self.project_dir, AGENT,
                                         "error[E0425]: cannot find value `x`",
                                         run_id=run_id)

    def drive_verb(self, start_reply, verb, *extra):
        """The whole verb through `main`, its every POST recorded (`_post`,
        and the transport under it), its streams real files, and the fake
        `cargo` first on PATH. The envelope it printed is kept as
        `self.stdout`."""
        recorder = _RecordingPost(start_reply)
        health = get_answering_health(BOARD_OFFLINE)

        def request(method, path, payload=None, timeout=None):
            if method == "POST":
                return recorder(path, payload)
            return health(path)

        env = {"PATH": self.bin_dir + os.pathsep + os.environ.get("PATH", ""),
               "FAKE_CARGO_CALLS": self.calls_path, "FAKE_TOTAL": "1"}
        argv = ["rust-crucible.py", verb, "--project-dir", self.project_dir,
                "--agent", AGENT, *extra]
        out_path = os.path.join(self.project_dir, "drive-stdout.txt")
        err_path = os.path.join(self.project_dir, "drive-stderr.txt")
        with open(out_path, "w") as out, open(err_path, "w") as err, \
                mock.patch.dict(os.environ, env), \
                mock.patch.object(sys, "argv", argv), \
                mock.patch.object(self.module, "_post", side_effect=recorder,
                                  create=True), \
                mock.patch.object(self.module, "_request", side_effect=request,
                                  create=True), \
                mock.patch.object(self.module, "_get", create=True, side_effect=health), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                contextlib.suppress(SystemExit):
            for key in ("NEXTEST_EXPERIMENTAL_LIBTEST_JSON", "CARGO_TARGET_DIR",
                        "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY"):
                os.environ.pop(key, None)
            self.module.main()
        self.stdout = Path(out_path).read_text()
        self.stderr = Path(err_path).read_text()
        return recorder

    def assert_the_tests_ran_streamed(self, recorder):
        runs = [c for c in read_calls(self.calls_path) if c["argv"][:2] == ["nextest", "run"]]
        where = f"posted to {recorder.paths()!r} stderr={self.stderr[-1200:]!r}"
        self.assertEqual(len(runs), 1, f"rust: the tests ran once; {where}")
        self.assertIn("libtest-json-plus", runs[0]["argv"] if runs else [],
                      f"rust: the run writes nextest's stream; {where}")
        self.assertEqual((runs[0]["env"] if runs else {}).get(
            "NEXTEST_EXPERIMENTAL_LIBTEST_JSON"), "1",
            f"rust: the run has the stream on; {where}")

    def assert_closed_from_its_stream(self, recorder):
        closes = recorder.bodies(RUNS)
        self.assertEqual(
            [(body.get("codec"), "data" in body) for body in closes],
            [("nextest", False)],
            f"rust: a run is closed once from its nextest stream, carrying no "
            f"report; posted to {recorder.paths()!r}")

    def assert_report_ingest_states_the_stack(self, verb, extra):
        recorder = self.drive_verb(START_ACCEPTED, verb, *extra)
        self.assert_the_tests_ran_streamed(recorder)
        self.assert_closed_from_its_stream(recorder)
        self.assert_ingest_states_the_stack(recorder, RUNS, START_ACCEPTED)
        self.assertEqual(recorder.bodies(PARSED), [],
                         f"rust files no report on {PARSED}; posted to "
                         f"{recorder.paths()!r}")

    def assert_a_refused_start_runs_streamed_and_files_nothing(self, verb, extra):
        recorder = self.drive_verb(START_REFUSED, verb, *extra)
        self.assert_the_tests_ran_streamed(recorder)
        filed = [path for path in recorder.paths() if path in INGEST_ROUTES]
        self.assertEqual(
            filed, [],
            f"rust: a run whose start opened no run files nothing, never a "
            f"single-shot body; posted to {recorder.paths()!r}")
        starts = recorder.bodies(RUN_START)
        self.assertEqual(
            [body.get("stack") for body in starts], [self.stack],
            f"rust: the one run start names the rust stack; posted to "
            f"{recorder.paths()!r}")
        envelopes = [line for line in self.stdout.splitlines() if line == "axi:"]
        self.assertEqual(len(envelopes), 1, f"one envelope; stdout={self.stdout!r}")
        self.assertIn("ok: false", self.stdout, f"stdout={self.stdout!r}")
        self.assertIn(self.REFUSAL, self.stdout,
                      f"the envelope names the refusal; stdout={self.stdout!r}")

    def test_a_compile_ingest_states_the_rust_stack_when_its_start_was_accepted(self):
        recorder = self.start_then(START_ACCEPTED, self._compile)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_ACCEPTED)

    def test_a_compile_ingest_states_the_rust_stack_when_its_start_was_refused(self):
        recorder = self.start_then(START_REFUSED, self._compile)
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_REFUSED)

    def test_a_test_report_ingest_states_the_rust_stack_when_its_start_was_accepted(self):
        self.assert_report_ingest_states_the_stack("test", ("--crate", "probe"))

    def test_a_refused_start_runs_the_rust_test_streamed_and_files_nothing(self):
        self.assert_a_refused_start_runs_streamed_and_files_nothing(
            "test", ("--crate", "probe"))

    def test_a_regression_ingest_report_states_the_rust_stack_when_its_start_was_accepted(self):
        self.assert_report_ingest_states_the_stack("regression-ingest", ("--crates", "probe"))

    def test_a_refused_start_runs_the_rust_regression_ingest_streamed_and_files_nothing(self):
        self.assert_a_refused_start_runs_streamed_and_files_nothing(
            "regression-ingest", ("--crates", "probe"))



class GoStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """go: each running verb (`test`, `regression`, `pre-merge-gate`) opens
    its run and streams `go test -json` (a fake `go` first on PATH, its tests
    passing) to it, closing the run from that stream: the run start and the
    close each name the go stack. A start that opened no run files nothing,
    and one `ok: false` envelope names the refusal."""

    CLIENT = "go"
    REFUSAL = START_REFUSED["error"]

    def setUp(self):
        super().setUp()
        self.bin_dir = tempfile.mkdtemp(prefix="stack-census-go-bin-")
        self.addCleanup(shutil.rmtree, self.bin_dir, ignore_errors=True)
        go = Path(self.bin_dir, "go")
        go.write_text(fake_go_body("pass"))
        go.chmod(go.stat().st_mode | stat.S_IEXEC)
        write_go_module(self.project_dir)
        self.stdout = ""
        self.stderr = ""

    def drive_verb(self, start_reply, verb):
        """The whole verb through `main`, from inside the module, its every
        POST recorded and its every read answered as a board that decodes
        `go-test`."""
        recorder = _RecordingPost(start_reply)
        health = get_answering_health(BOARD_OFFLINE)

        def request(method, path, payload=None, timeout=None):
            if method == "POST":
                return recorder(path, payload)
            return health(path)

        env = {"PATH": self.bin_dir + os.pathsep + os.environ.get("PATH", "")}
        argv = ["go-crucible.py", verb, "--project-dir", self.project_dir,
                "--agent", AGENT]
        out, err = io.StringIO(), io.StringIO()
        with contextlib.chdir(self.project_dir), \
                mock.patch.dict(os.environ, env), \
                mock.patch.object(sys, "argv", argv), \
                mock.patch.object(self.module, "_post", side_effect=recorder,
                                  create=True), \
                mock.patch.object(self.module, "_request", side_effect=request,
                                  create=True), \
                mock.patch.object(self.module, "_get", create=True, side_effect=health), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                contextlib.suppress(SystemExit):
            for key in ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY",
                        "GO_CRUCIBLE_MODULE_DIR", "GO_CRUCIBLE_PROJECT_DIR"):
                os.environ.pop(key, None)
            self.module.main()
        self.stdout, self.stderr = out.getvalue(), err.getvalue()
        return recorder

    def assert_the_run_states_the_go_stack(self, verb):
        recorder = self.drive_verb(START_ACCEPTED, verb)
        where = f"posted to {recorder.paths()!r} stderr={self.stderr[-1200:]!r}"
        self.assertEqual([body.get("stack") for body in recorder.bodies(RUN_START)],
                         ["go"], f"go {verb}: one run start, naming the go stack; {where}")
        closes = recorder.bodies(RUNS)
        self.assertEqual([(body.get("codec"), body.get("stack")) for body in closes],
                         [("go-test", "go")],
                         f"go {verb}: the run is closed once from its go-test "
                         f"stream, naming the go stack; {where}")
        self.assert_ingest_states_the_stack(recorder, RUNS, START_ACCEPTED)
        # The gate's lint stage files its one lint run on the compile route;
        # every other verb files no report.
        lint_posts = ([("go vet", "go")] if verb == "pre-merge-gate" else [])
        self.assertEqual([(body.get("lint"), body.get("stack"))
                          for body in recorder.bodies(COMPILE)], lint_posts,
                         f"go {verb}: its lint post names the go stack; {where}")
        self.assertEqual([path for path in recorder.paths() if path in (PARSED, COMPILE)],
                         [COMPILE] * len(lint_posts), f"go {verb} files no report; {where}")

    def assert_a_refused_start_files_nothing(self, verb):
        recorder = self.drive_verb(START_REFUSED, verb)
        filed = [path for path in recorder.paths() if path in INGEST_ROUTES]
        self.assertEqual(filed, [], f"go {verb}: a run whose start opened no run "
                                    f"files nothing; posted to {recorder.paths()!r}")
        self.assertEqual([body.get("stack") for body in recorder.bodies(RUN_START)],
                         ["go"], f"go {verb}: the one run start names the go stack")
        envelopes = [line for line in self.stdout.splitlines() if line == "axi:"]
        self.assertEqual(len(envelopes), 1, f"one envelope; stdout={self.stdout!r}")
        self.assertIn("ok: false", self.stdout, f"stdout={self.stdout!r}")

    def test_a_test_run_states_the_go_stack_on_its_start_and_its_close(self):
        self.assert_the_run_states_the_go_stack("test")

    def test_a_refused_start_files_no_go_test_run(self):
        self.assert_a_refused_start_files_nothing("test")

    def test_a_regression_run_states_the_go_stack_on_its_start_and_its_close(self):
        self.assert_the_run_states_the_go_stack("regression")

    def test_a_refused_start_files_no_go_regression_run(self):
        self.assert_a_refused_start_files_nothing("regression")

    def test_a_pre_merge_gate_run_states_the_go_stack_on_its_start_and_its_close(self):
        self.assert_the_run_states_the_go_stack("pre-merge-gate")


class EdaStatesItsStackOnEveryIngestTest(_ClientIngestCase):
    """eda: each running verb (`test`, `regression`, `pre-merge-gate`) opens
    its run and runs a real pytest over the project's one `unit` entry (this
    suite's interpreter, named by `[eda] python`), filing its JUnit report on
    the run it opened: the run start and the ingest each name the eda
    stack. Its `check` files a failing ERC script's compile ingest, naming
    the eda stack too."""

    CLIENT = "eda"

    def setUp(self):
        super().setUp()
        write_eda_project(self.project_dir)
        declare_eda_entries(self.project_dir, ("unit",))
        self.stderr = ""

    def drive_verb(self, start_reply, verb, *extra):
        """The whole verb through `main`, its every POST recorded (`_post`,
        and the transport under it) and its every read answered offline."""
        recorder = _RecordingPost(start_reply)
        health = get_answering_health(BOARD_OFFLINE)

        def request(method, path, payload=None, timeout=None):
            if method == "POST":
                return recorder(path, payload)
            return health(path)

        argv = ["eda-crucible.py", verb, "--project-dir", self.project_dir,
                "--agent", AGENT, *extra]
        err = io.StringIO()
        with mock.patch.object(sys, "argv", argv), \
                mock.patch.object(self.module, "_post", side_effect=recorder,
                                  create=True), \
                mock.patch.object(self.module, "_request", side_effect=request,
                                  create=True), \
                mock.patch.object(self.module, "_get", create=True, side_effect=health), \
                mock.patch.dict(os.environ), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err), \
                contextlib.suppress(SystemExit):
            for key in ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY",
                        "EDA_CRUCIBLE_PYTHON", "PYTEST_ADDOPTS"):
                os.environ.pop(key, None)
            self.module.main()
        self.stderr = err.getvalue()
        return recorder

    def assert_the_run_states_the_eda_stack(self, verb, *extra):
        recorder = self.drive_verb(START_ACCEPTED, verb, *extra)
        where = f"posted to {recorder.paths()!r} stderr={self.stderr[-1200:]!r}"
        self.assertEqual([body.get("stack") for body in recorder.bodies(RUN_START)],
                         ["eda"], f"eda {verb}: one run start, naming the eda stack; {where}")
        self.assert_ingest_states_the_stack(recorder, RUNS, START_ACCEPTED)
        self.assertEqual([path for path in recorder.paths() if path in (PARSED, COMPILE)],
                         [], f"eda {verb} files no other report; {where}")

    def test_a_test_run_states_the_eda_stack_on_its_start_and_its_ingest(self):
        self.assert_the_run_states_the_eda_stack("test", "--tests", EDA_PROBE_DIR)

    def test_a_regression_run_states_the_eda_stack_on_its_start_and_its_ingest(self):
        self.assert_the_run_states_the_eda_stack("regression")

    def test_a_pre_merge_gate_run_states_the_eda_stack_on_its_start_and_its_ingest(self):
        self.assert_the_run_states_the_eda_stack("pre-merge-gate")

    def test_a_check_compile_ingest_states_the_eda_stack_with_no_run_opened(self):
        """eda `check` over one `[eda.skidl] scripts` script whose ERC finds an error:
        it opens no run and files one compile ingest, naming the eda stack
        and carrying no runId."""
        seed_eda_run(self.project_dir, "check")
        recorder = self.drive_verb(START_ACCEPTED, "check")
        where = f"posted to {recorder.paths()!r} stderr={self.stderr[-1200:]!r}"
        self.assertEqual(recorder.bodies(RUN_START), [],
                         f"eda check opens no run; {where}")
        self.assert_ingest_states_the_stack(recorder, COMPILE, START_REFUSED)
        self.assertEqual([path for path in recorder.paths() if path in (RUNS, PARSED)],
                         [], f"eda check files no test run; {where}")


if __name__ == "__main__":
    unittest.main()
