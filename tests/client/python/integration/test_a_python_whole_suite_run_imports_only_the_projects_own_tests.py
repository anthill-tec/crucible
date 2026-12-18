"""A python whole-suite run imports only the project's own tests.

A python project that declares no `[targets]` runs its whole suite by unittest
discovery from `tests`. Another `tests` package reachable first on the
inherited `PYTHONPATH` is never the project's: a whole-suite run runs none of
its tests, whatever the project holds.

  * **No `tests/` directory:** the project's own tests are none, so a
    whole-suite run -- `regression`, and `test` with no `--tests` -- reports
    no tests discovered (`no-tests-discovered`), exits non-zero, and runs and
    files none of the other package's tests.
  * **Its own `tests/` package:** a whole-suite run runs the project's own
    tests -- a test importing the project's own `tests` package included --
    and none of the other package's.
  * **A project that declares `[targets]`** runs as it does today: its tier
    verb runs its entry's suite, filed under the entry's tier, and none of the
    other package's tests.

The other `tests` package is a scratch package placed first on `PYTHONPATH`.
Its one test appends to a marker file when it runs and then fails, so a run
that reached it is seen both on disk and on the board.

Every drive is the real `python-crucible.py`, as an OS subprocess over a
scratch project, against a recording board on loopback: what a run filed is
read from the board's posts and the streams it holds.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/python/integration \
        --pattern test_a_python_whole_suite_run_imports_only_the_projects_own_tests.py
"""

import json
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _append_to_config,
    _make_project_dir,
    drive_verb,
)
from tests.client.live_run_harness import (
    PLANS_ANSWER,
    RecordingBoard,
    load_toon,
    stream_sent,
)

TOON = load_toon()
TIMEOUT = 180
NO_TESTS_DISCOVERED = "no-tests-discovered"

#: The routes a filed run's ingest is posted to.
RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")
STREAM_ROUTE = re.compile(r"^/api/v2/runs/([^/]+)/stream$")

#: The other package's one test, and the project's own.
DECOY_TEST = "test_the_other_tests_package_must_never_run"
OWN_TEST = "test_the_projects_own_probe_runs"
OWN_HELPER_TEST = "test_the_projects_own_tests_package_is_imported"
#: The value the project's own `tests` helper holds, and the other
#: package's helper of the same name.
OWN_HELPER_VALUE = "the project's own tests package"
DECOY_HELPER_VALUE = "the other tests package"

#: The one test the project's `[targets."unit"]` entry runs.
ENTRY_TEST = "test_the_declared_entry_probe_runs"


def _write(directory, files):
    for name, text in files.items():
        path = Path(directory, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def _unittest_file(*tests):
    """A unittest module of one case: each `(name, body)` a test."""
    methods = "".join(f"    def {name}(self):\n        {body}\n\n"
                      for name, body in tests)
    return "import unittest\n\n\nclass ProbeCase(unittest.TestCase):\n" + methods


class _Decoy:
    """Another `tests` package, in a directory of its own to put first on
    `PYTHONPATH`. Its one test appends to `marker` when it runs, then
    fails."""

    def __init__(self):
        self.root = Path(tempfile.mkdtemp(prefix="other-tests-package-"))
        self.marker = self.root / "the-other-package-ran.txt"
        _write(self.root, {
            "tests/__init__.py": "",
            "tests/own_helpers.py": f"VALUE = {DECOY_HELPER_VALUE!r}\n",
            "tests/test_other_probe.py": (
                "import unittest\n\n\n"
                "class OtherProbeCase(unittest.TestCase):\n"
                f"    def {DECOY_TEST}(self):\n"
                f"        with open({str(self.marker)!r}, 'a') as fh:\n"
                "            fh.write('ran\\n')\n"
                "        self.fail('the other tests package ran')\n"),
        })

    def ran(self):
        return self.marker.exists()

    def close(self):
        shutil.rmtree(self.root, ignore_errors=True)


class _Board:
    """A recording board in the server's shapes, its plans read holding one
    open plan with one cycle the drives bind to."""

    CYCLE_ID = 4100

    def __init__(self):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.key = "whole-suite-own-tests-key"
        self.recording.script_run(passed=1)
        plans = [{"planId": 1, "projectKey": self.key, "cr": "WHOLE-SUITE",
                  "status": "open", "orchestrator": "whole-suite-orchestrator",
                  "cycles": [{"id": self.CYCLE_ID, "label": "solo",
                              "kind": "red-green", "status": "active"}]}]
        self.recording.answer("GET", f"/api/v2/projects/{self.key}/plans",
                              {**PLANS_ANSWER, "plans": plans, "filed": 1},
                              prefix=True)

    def close(self):
        self.recording.close()


def _project(board, *, own_tests, targets=None, files=None):
    """A python project keyed to `board`: with its own `tests/` package
    (`own_tests`) or none at all, `files` written into it, and `targets`
    appended to its `crucible.toml`."""
    project = _make_project_dir("python")
    (project / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={board.key}\n",
                                  encoding="utf-8")
    shutil.rmtree(project / "tests")
    if own_tests:
        _write(project, {
            "tests/__init__.py": "",
            "tests/own_helpers.py": f"VALUE = {OWN_HELPER_VALUE!r}\n",
            "tests/test_own_probe.py": _unittest_file(
                (OWN_TEST, "self.assertEqual(1, 1)")),
            "tests/test_own_helper_probe.py": (
                "import unittest\n\nfrom tests.own_helpers import VALUE\n\n\n"
                "class OwnHelperCase(unittest.TestCase):\n"
                f"    def {OWN_HELPER_TEST}(self):\n"
                f"        self.assertEqual(VALUE, {OWN_HELPER_VALUE!r})\n"),
        })
    if files:
        _write(project, files)
    if targets:
        _append_to_config(project, targets)
    return project


def _drive(board, project, decoy, verb, extra=()):
    """One run of `verb` over `project`, bound to the board's cycle, the
    other `tests` package first on `PYTHONPATH`: its result, and the posts
    it made."""
    bin_dir = Path(tempfile.mkdtemp(prefix="whole-suite-own-tests-bin-"))
    try:
        before = len(board.recording.posts())
        argv = [verb, "--agent", "whole-suite-agent", "--project-dir",
                str(project), "--cycle", str(board.CYCLE_ID),
                "--python", sys.executable, *extra]
        result = drive_verb(CLIENT_FILES["python"], argv, project, bin_dir,
                            timeout=TIMEOUT, board=board.url,
                            extra_env={"PYTHONPATH": str(decoy.root)})
    finally:
        shutil.rmtree(bin_dir, ignore_errors=True)
    return {"verb": verb, "result": result,
            "posts": board.recording.posts()[before:]}


def _transcript(drive):
    result = drive["result"]
    return (f"{drive['verb']}: exit={result.returncode} "
            f"stdout={(result.stdout or '')[-2500:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


def _envelope(stdout):
    """The last envelope on stdout, decoded (`{}` when none decodes)."""
    out = stdout or ""
    starts = [m.start() for m in re.finditer(r"(?m)^axi:", out)]
    if not starts:
        return {}
    try:
        decoded = TOON.decode(out[starts[-1]:])
    except ValueError:
        return {}
    axi = decoded.get("axi") if isinstance(decoded, dict) else None
    return axi if isinstance(axi, dict) else {}


def _codes(value):
    """Every value of a `code` key anywhere in an envelope."""
    if isinstance(value, dict):
        return [inner for key, inner in value.items()
                if key == "code" and isinstance(inner, str)] + [
            code for key, inner in value.items() if key != "code"
            for code in _codes(inner)]
    if isinstance(value, list):
        return [code for inner in value for code in _codes(inner)]
    return []


def _runs_filed(board, drive):
    """The runs the drive filed, in order: `{tier, tests}`, `tests` each test
    the run's stream names with its status."""
    runs = []
    for path, body in drive["posts"]:
        if path not in RUN_ROUTES or not isinstance(body, dict):
            continue
        run_id = body.get("runId")
        decoded = stream_sent(board.recording, run_id) if run_id else {}
        runs.append({
            "tier": body.get("tier"),
            "tests": {child.get("name"): child.get("status")
                      for node in decoded.get("tree") or []
                      for child in node.get("children") or []}})
    return runs


def _everything_sent(board, drive):
    """Every body the drive posted and every stream the board holds for it,
    as one text."""
    texts = [json.dumps(body) for _, body in drive["posts"]]
    for path, _ in drive["posts"]:
        match = STREAM_ROUTE.match(path)
        if match:
            texts.append(board.recording.held_stream(match.group(1)))
    return "\n".join(texts)


class _WholeSuiteCase(unittest.TestCase):
    """A board and another `tests` package for the class; each test's
    projects removed after it."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = _Board()
        cls.addClassCleanup(cls.board.close)

    def setUp(self):
        self.decoy = _Decoy()
        self.addCleanup(self.decoy.close)

    def project(self, **kwargs):
        project = _project(self.board, **kwargs)
        self.addCleanup(shutil.rmtree, project, True)
        return project

    def assert_the_other_package_never_ran(self, drive):
        self.assertFalse(
            self.decoy.ran(),
            f"the other tests package on PYTHONPATH ran under "
            f"{drive['verb']}: {_transcript(drive)}")
        self.assertNotIn(
            DECOY_TEST, _everything_sent(self.board, drive),
            f"{drive['verb']} filed the other tests package's test: "
            f"{_transcript(drive)}")


class AWholeSuiteRunOfAProjectWithNoTestsDirectoryTest(_WholeSuiteCase):
    """A project with no `tests/` directory and no `[targets]`: its own
    tests are none, so a whole-suite run discovers none and says so."""

    def assert_no_tests_discovered(self, drive):
        result = drive["result"]
        self.assertNotEqual(
            result.returncode, 0,
            f"a whole-suite run that discovers no tests exits non-zero: "
            f"{_transcript(drive)}")
        axi = _envelope(result.stdout)
        self.assertIs(axi.get("ok"), False,
                      f"the envelope is not ok: {_transcript(drive)}")
        self.assertIn(
            NO_TESTS_DISCOVERED, _codes(axi),
            f"a whole-suite run of a project with no tests/ directory reports "
            f"{NO_TESTS_DISCOVERED}: {_transcript(drive)}")
        tests_filed = [name for run in _runs_filed(self.board, drive)
                       for name in run["tests"]]
        self.assertEqual(
            tests_filed, [],
            f"no test is filed for a project with no tests: "
            f"{_transcript(drive)}")

    def test_regression_reports_no_tests_discovered_and_runs_none_of_the_other_package(self):
        project = self.project(own_tests=False)
        drive = _drive(self.board, project, self.decoy, "regression")
        self.assert_the_other_package_never_ran(drive)
        self.assert_no_tests_discovered(drive)

    def test_test_with_no_targets_reports_no_tests_discovered_and_runs_none_of_the_other_package(self):
        project = self.project(own_tests=False)
        drive = _drive(self.board, project, self.decoy, "test")
        self.assert_the_other_package_never_ran(drive)
        self.assert_no_tests_discovered(drive)

    def test_regression_of_a_project_that_declares_targets_runs_none_of_the_other_package(self):
        project = self.project(
            own_tests=False,
            targets=('[targets."unit"]\nframework = "unittest"\n'
                     'start_dir = "suite/unit"\n\n'),
            files={"suite/unit/test_entry_probe.py": _unittest_file(
                (ENTRY_TEST, "self.assertEqual(1, 1)"))})
        drive = _drive(self.board, project, self.decoy, "regression")
        self.assert_the_other_package_never_ran(drive)
        self.assert_no_tests_discovered(drive)


class AWholeSuiteRunOfAProjectWithItsOwnTestsPackageTest(_WholeSuiteCase):
    """A project with its own `tests/` package and no `[targets]`: a
    whole-suite run runs exactly its own tests."""

    def assert_runs_exactly_the_projects_own_tests(self, drive, tier):
        result = drive["result"]
        self.assertEqual(result.returncode, 0,
                         f"the project's own tests pass: {_transcript(drive)}")
        runs = _runs_filed(self.board, drive)
        self.assertEqual(len(runs), 1,
                         f"one run is filed: {runs!r} {_transcript(drive)}")
        self.assertEqual(runs[0]["tier"], tier, _transcript(drive))
        self.assertEqual(
            runs[0]["tests"], {OWN_TEST: "pass", OWN_HELPER_TEST: "pass"},
            f"the run holds exactly the project's own tests, its own tests "
            f"package imported: {_transcript(drive)}")

    def test_regression_runs_the_projects_own_tests_and_none_of_the_other_package(self):
        project = self.project(own_tests=True)
        drive = _drive(self.board, project, self.decoy, "regression")
        self.assert_the_other_package_never_ran(drive)
        self.assert_runs_exactly_the_projects_own_tests(drive, "regression")

    def test_test_with_no_targets_runs_the_projects_own_tests_and_none_of_the_other_package(self):
        project = self.project(own_tests=True)
        drive = _drive(self.board, project, self.decoy, "test")
        self.assert_the_other_package_never_ran(drive)
        result = drive["result"]
        self.assertEqual(result.returncode, 0,
                         f"the project's own tests pass: {_transcript(drive)}")
        runs = _runs_filed(self.board, drive)
        self.assertEqual(len(runs), 1,
                         f"one run is filed: {runs!r} {_transcript(drive)}")
        self.assertEqual(
            runs[0]["tests"], {OWN_TEST: "pass", OWN_HELPER_TEST: "pass"},
            f"the run holds exactly the project's own tests: "
            f"{_transcript(drive)}")


class AProjectThatDeclaresTargetsRunsAsTodayTest(_WholeSuiteCase):
    """A project that declares a `[targets."unit"]` entry: its tier verb
    runs the entry's suite, filed under its tier, with the other `tests`
    package first on `PYTHONPATH`."""

    ENTRY = ('[targets."unit"]\nframework = "unittest"\n'
             'start_dir = "suite/unit"\n\n')

    def test_the_declared_tier_verb_runs_its_entrys_suite_and_none_of_the_other_package(self):
        project = self.project(
            own_tests=False, targets=self.ENTRY,
            files={"suite/unit/test_entry_probe.py": _unittest_file(
                (ENTRY_TEST, "self.assertEqual(1, 1)"))})
        drive = _drive(self.board, project, self.decoy, "unit")
        self.assert_the_other_package_never_ran(drive)
        result = drive["result"]
        self.assertEqual(result.returncode, 0,
                         f"the entry's suite passes: {_transcript(drive)}")
        self.assertIs(_envelope(result.stdout).get("ok"), True,
                      _transcript(drive))
        runs = _runs_filed(self.board, drive)
        self.assertEqual(
            runs, [{"tier": "unit", "tests": {ENTRY_TEST: "pass"}}],
            f"one run, the entry's one test, filed under tier unit: "
            f"{_transcript(drive)}")


if __name__ == "__main__":
    unittest.main()
