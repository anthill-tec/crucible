"""A python project declares its suites in `crucible.toml`, and its
`pre-merge-gate` composes them as every other stack's gate composes its own.

A python suite is a `[targets."<tier>"]` or `[targets."<tier>/<label>"]` table
whose `framework` is `unittest` or `pytest`, with a required `start_dir` and an
optional `pattern`. The `framework` is what makes the entry python's: an eda
entry in the same `[targets]` table is not python's, and is neither run nor
refused by it.

  * **Composed:** each declared suite runs as its own run -- its own start
    dir and pattern, under its own runner, filed under its own tier -- and is
    a `suites[]` row of its own; an `e2e` suite is listed and excluded, as on
    every stack. The gate's verdict follows its suites: one failing suite
    fails the gate and is named.
  * **No suite declared:** the gate keeps its one whole-suite discovery, and
    `unit` / `integration --start-dir` run the discovery they are given.
  * **Refused before anything runs:** a python entry with no `start_dir`, or
    naming a framework no stack reserves, is refused naming the entry; the
    gate then runs nothing and posts nothing.

Every drive is the real `python-crucible.py`, as an OS subprocess over a
scratch project, against a recording board, with the project's interpreter a
recording wrapper that runs the real one: what the gate ran is read from that
wrapper's log, what it filed from the board's posts.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/python/integration \
        --pattern 'test_a_python_project_declares_the_suites_its_gate_composes.py'
"""

import os
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    EDA_FRAMEWORK,
    _append_to_config,
    _make_project_dir,
    drive_verb,
)
from tests.client.every_verb_that_files_a_run_is_refused_while_a_cycle_is_active_helpers import (
    _LOG_SNIPPET,
    _PYTHON_WRAPPER,
    INVOCATION_LOG,
)
from tests.client.live_run_harness import (
    MILESTONE_POSTED_STATUS,
    PLANS_ANSWER,
    START,
    RecordingBoard,
    junit_sent,
    load_toon,
    milestone_posted,
    stream_sent,
)

TOON = load_toon()
GATE_VERB = "pre-merge-gate"
TIMEOUT = 180

#: The run routes a filed run's ingest is posted to.
RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")
#: The milestone route.
MILESTONES = "/api/v2/milestones"

#: The suites the composed projects declare, by their `[targets]` key.
UNIT, FLEET, E2E = "unit", "integration/fleet", "e2e"
#: An eda entry declared beside python's own: python must neither run nor
#: refuse it.
EDA_KEY = "module/board"
EDA_DIR = "eda_board"

#: Each test file a scratch project holds, and the one test each declares.
UNIT_PROBE = "test_the_unit_probe_passes"
FLEET_PROBE = "test_the_fleet_probe_passes"
FLEET_FAILING = "test_the_fleet_probe_fails_on_purpose"
STRAY_PROBE = "test_the_stray_probe_is_outside_the_fleet_pattern"
E2E_PROBE = "test_the_e2e_probe_is_excluded_from_the_gate"
PYTEST_PROBE = "test_the_pytest_probe_passes"
OTHER_PROBE = "test_the_other_probe_passes"
OTHER_PATTERNED_PROBE = "test_the_other_patterned_probe_passes"
WHOLE_PROBE = "test_probe_passes"


def _unittest_file(test_name, body="self.assertEqual(1, 1)"):
    return ("import unittest\n\n\n"
            "class ProbeCase(unittest.TestCase):\n"
            f"    def {test_name}(self):\n"
            f"        {body}\n")


#: The files every composed project lays down: a unit suite, a fleet suite
#: whose pattern leaves a stray file of the same directory out, and an e2e
#: suite.
SUITE_FILES = {
    "tests/unit/test_unit_probe.py": _unittest_file(UNIT_PROBE),
    "tests/integration/fleet_probe.py": _unittest_file(FLEET_PROBE),
    "tests/integration/test_stray_probe.py": _unittest_file(STRAY_PROBE),
    "tests/e2e/test_e2e_probe.py": _unittest_file(E2E_PROBE),
    f"{EDA_DIR}/test_board.py": "def test_board_passes():\n    assert 1 == 1\n",
}

#: The discovery start dirs a project can hand `unit` / `integration`
#: itself, beside its declared suites.
OTHER_FILES = {
    "tests/other/test_other_probe.py": _unittest_file(OTHER_PROBE),
    "tests/other/other_probe.py": _unittest_file(OTHER_PATTERNED_PROBE),
}


def _target(key, framework, start_dir=None, pattern=None):
    lines = [f'[targets."{key}"]', f'framework = "{framework}"']
    if start_dir is not None:
        lines.append(f'start_dir = "{start_dir}"')
    if pattern is not None:
        lines.append(f'pattern = "{pattern}"')
    return "\n".join(lines) + "\n\n"


#: The composed project's declaration: the three python suites, and an eda
#: entry over a directory of its own.
COMPOSED_TARGETS = (
    _target(UNIT, "unittest", "tests/unit")
    + _target(FLEET, "unittest", "tests/integration", "fleet_*.py")
    + _target(E2E, "unittest", "tests/e2e")
    + f'[targets."{EDA_KEY}"]\nframework = "{EDA_FRAMEWORK}"\n'
      f'paths = ["{EDA_DIR}"]\n\n')

#: An eda entry alone: python declares nothing.
EDA_ONLY_TARGETS = (f'[targets."{EDA_KEY}"]\nframework = "{EDA_FRAMEWORK}"\n'
                    f'paths = ["{EDA_DIR}"]\n\n')


# ── the board ───────────────────────────────────────────────────────────────

class _Board:
    """A recording board in the server's shapes: health stating that it
    records a gate's scope and suites, every ingest answered with one passing
    test, a milestone answered 201, and the plans read holding every plan
    `file_plan` filed."""

    def __init__(self, name):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.key = f"{name}-key"
        self._plans = []
        health = self.recording.default_health()
        health["milestones"] = {"gate": ["scope", "suites", "scopeSelection",
                                         "wouldScope"]}
        self.recording.script_health(health)
        self.recording.script_run(passed=1)
        self.recording.answer("POST", MILESTONES,
                              milestone_posted(self.recording.mint_event_id()),
                              status=MILESTONE_POSTED_STATUS)

    def file_plan(self, cr):
        """One open plan for `cr` with one done cycle; returns the cycle id."""
        cycle_id = 2100 + len(self._plans)
        self._plans.append({
            "planId": len(self._plans) + 1, "projectKey": self.key, "cr": cr,
            "status": "open", "orchestrator": f"{cr}-orchestrator",
            "cycles": [{"id": cycle_id, "label": "solo", "kind": "red-green",
                        "status": "done"}]})
        self.recording.answer("GET", f"/api/v2/projects/{self.key}/plans",
                              {**PLANS_ANSWER, "plans": self._plans,
                               "filed": len(self._plans)}, prefix=True)
        return cycle_id

    def close(self):
        self.recording.close()


# ── a scratch project, and one drive over it ───────────────────────────────

def _write(directory, files):
    for name, text in files.items():
        path = Path(directory, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def _project(board, targets="", files=None):
    """A python project keyed to `board`: the census's tests (one whole-suite
    probe under `tests/`), `files`, and `targets` appended to its
    `crucible.toml`; with the recording interpreter in a bin dir of its own.
    Returns `(project, bin_dir)`."""
    project = _make_project_dir("python")
    (project / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={board.key}\n",
                                  encoding="utf-8")
    _write(project, files or {})
    if targets:
        _append_to_config(project, targets)
    bin_dir = Path(tempfile.mkdtemp(prefix="python-suites-bin-"))
    wrapper = bin_dir / _PYTHON_WRAPPER
    wrapper.write_text(
        "#!/usr/bin/env python3\n" + _LOG_SNIPPET
        + f"_o.execv({sys.executable!r}, [{sys.executable!r}] + _s.argv[1:])\n",
        encoding="utf-8")
    wrapper.chmod(0o755)
    return project, bin_dir


def _drive(board, project, bin_dir, cr, verb=GATE_VERB, extra=()):
    """One run of `verb` over `project`: what it ran (the wrapper's log, its
    paths written `<dir>`), what it posted, and its envelope."""
    agent = f"{cr}-agent"
    cycle_id = board.file_plan(cr)
    before = len(board.recording.posts())
    argv = [verb, "--agent", agent, "--project-dir", str(project),
            "--cycle", str(cycle_id), "--python", str(bin_dir / _PYTHON_WRAPPER),
            *extra]
    result = drive_verb(CLIENT_FILES["python"], argv, project, bin_dir,
                        timeout=TIMEOUT, board=board.url)
    log = bin_dir / INVOCATION_LOG
    ran = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    for directory in sorted({str(project), os.path.realpath(project)},
                            key=len, reverse=True):
        ran = [line.replace(directory, "<dir>") for line in ran]
    return {"cr": cr, "verb": verb, "result": result, "ran": ran,
            "posts": board.recording.posts()[before:],
            "envelope": _envelope(result.stdout, verb)}


def _envelope(stdout, verb):
    """The LAST `verb` envelope on stdout, or None."""
    out = stdout or ""
    for match in reversed(list(re.finditer(r"(?m)^axi:", out))):
        try:
            decoded = TOON.decode(out[match.start():])
        except ValueError:
            continue
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        if isinstance(axi, dict) and axi.get("verb") == verb:
            return axi
    return None


def _transcript(drive):
    result = drive["result"]
    return (f"exit={result.returncode} stdout={(result.stdout or '')[-2000:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


# ── reading what a drive ran ────────────────────────────────────────────────

def _relative(value):
    """A start dir as the project names it: `<dir>/` and `./` dropped."""
    if value is None:
        return None
    for prefix in ("<dir>/", "./"):
        if value.startswith(prefix):
            value = value[len(prefix):]
    return value.rstrip("/") or "."


def _after(argv, flag):
    return argv[argv.index(flag) + 1] if flag in argv[:-1] else None


def _discoveries(ran):
    """Each unittest discovery the interpreter ran: `(start dir, pattern)`."""
    found = []
    for line in ran:
        argv = line.split()
        if argv[:1] == [_PYTHON_WRAPPER] and "discover" in argv:
            found.append((_relative(_after(argv, "-s")), _after(argv, "-p")))
    return found


def _pytest_runs(ran):
    """The path each pytest run the interpreter ran was given (its last
    argument)."""
    found = []
    for line in ran:
        argv = line.split()
        if argv[:1] != [_PYTHON_WRAPPER]:
            continue
        if any(argv[i] == "-m" and argv[i + 1] == "pytest"
               for i in range(len(argv) - 1)):
            found.append(_relative(argv[-1]))
    return found


def _runs_filed(board, drive):
    """The runs the drive filed: `{id, codec, tier, tests, coverage}`, its
    `tests` each test the run's record names, with its status."""
    starts = {b.get("runId"): b for p, b in drive["posts"]
              if p == START and isinstance(b, dict) and b.get("runId")}
    runs = []
    for path, body in drive["posts"]:
        if path not in RUN_ROUTES or not isinstance(body, dict):
            continue
        codec, run_id = body.get("codec"), body.get("runId")
        if codec == "junit":
            decoded = junit_sent(body) or {}
        else:
            decoded = stream_sent(board.recording, run_id) if run_id else {}
        tests = {child.get("name"): child.get("status")
                 for node in decoded.get("tree") or []
                 for child in node.get("children") or []}
        runs.append({"id": run_id, "codec": codec, "tests": tests,
                     "tier": body.get("tier") or starts.get(run_id, {}).get("tier"),
                     "coverage": body.get("coverage")})
    return runs


def _gate_milestones(drive):
    return [b for p, b in drive["posts"]
            if p == MILESTONES and isinstance(b, dict)
            and b.get("type") == GATE_VERB and b.get("label") == drive["cr"]]


class _PythonProjectCase(unittest.TestCase):
    """One board per class, every scratch directory removed after it."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = _Board(cls.__name__.lower())
        cls._dirs = []

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        for directory in cls._dirs:
            shutil.rmtree(directory, ignore_errors=True)
        super().tearDownClass()

    @classmethod
    def project(cls, targets="", files=None):
        project, bin_dir = _project(cls.board, targets, files)
        cls._dirs += [project, bin_dir]
        return project, bin_dir

    def envelope(self, drive):
        envelope = drive["envelope"]
        self.assertIsNotNone(envelope, f"a `{drive['verb']}` envelope on "
                                       f"stdout; {_transcript(drive)}")
        return envelope or {}

    def milestone(self, drive):
        mine = _gate_milestones(drive)
        self.assertEqual(len(mine), 1,
                         f"the gate posts exactly one `{GATE_VERB}` milestone; "
                         f"got {mine!r}; {_transcript(drive)}")
        return mine[0] if mine else {}

    def rows(self, drive):
        """The envelope's `suites[]` rows, by suite."""
        rows = self.envelope(drive).get("suites")
        self.assertIsInstance(rows, list, f"the gate's envelope carries "
                                          f"`suites`; {_transcript(drive)}")
        return {str(row.get("suite")): row for row in rows or []
                if isinstance(row, dict)}

    def run_naming(self, runs, test_name):
        """The ONE filed run whose record names `test_name`."""
        mine = [run for run in runs if test_name in run["tests"]]
        self.assertEqual(len(mine), 1, f"exactly one filed run names "
                                       f"`{test_name}`; runs={runs!r}")
        return mine[0] if mine else {"tests": {}, "tier": None}


# ── composed: each declared suite its own run ───────────────────────────────

class APythonGateComposesItsDeclaredSuitesTest(_PythonProjectCase):
    """A full gate over a project declaring `unit`, `integration/fleet` (its
    own pattern) and `e2e`, beside an eda entry."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project(COMPOSED_TARGETS, SUITE_FILES)
        cls.drive = _drive(cls.board, project, bin_dir, "python-suites-composed")

    def test_each_gated_suite_runs_once_from_its_own_start_dir(self):
        discoveries = _discoveries(self.drive["ran"])
        self.assertEqual(sorted(start for start, _ in discoveries),
                         ["tests/integration", "tests/unit"],
                         f"one discovery per gated suite, from its own start "
                         f"dir; discoveries={discoveries!r}; "
                         f"{_transcript(self.drive)}")

    def test_a_suite_declaring_a_pattern_is_discovered_with_it(self):
        patterns = dict(_discoveries(self.drive["ran"]))
        self.assertEqual(patterns.get("tests/integration"), "fleet_*.py",
                         f"discoveries={_discoveries(self.drive['ran'])!r}")
        self.assertIn(patterns.get("tests/unit"), ("test_*.py", None),
                      "a suite declaring no pattern takes unittest's own")

    def test_neither_the_whole_suite_nor_the_excluded_suite_is_discovered(self):
        starts = [start for start, _ in _discoveries(self.drive["ran"])]
        self.assertNotIn("tests", starts,
                         f"a project declaring its suites runs no whole-suite "
                         f"discovery beside them; discoveries={starts!r}")
        self.assertNotIn("tests/e2e", starts,
                         f"e2e is excluded from the gate; discoveries={starts!r}")

    def test_the_eda_entry_is_neither_run_nor_refused(self):
        envelope = self.envelope(self.drive)
        self.assertEqual((envelope.get("ok"), self.drive["result"].returncode),
                         (True, 0), _transcript(self.drive))
        self.assertNotIn(EDA_KEY, self.rows(self.drive),
                         "an eda entry is no python suite")
        self.assertEqual(_pytest_runs(self.drive["ran"]), [],
                         f"nothing runs pytest over the eda entry; "
                         f"invocations={self.drive['ran']!r}")

    def test_each_suite_is_filed_as_its_own_run_under_its_tier(self):
        runs = _runs_filed(self.board, self.drive)
        self.assertEqual(len(runs), 2, f"one run per gated suite; runs={runs!r}; "
                                       f"{_transcript(self.drive)}")
        unit = self.run_naming(runs, UNIT_PROBE)
        fleet = self.run_naming(runs, FLEET_PROBE)
        self.assertEqual((unit["tier"], fleet["tier"]), ("unit", "integration"),
                         f"each run is filed under its suite's tier; runs={runs!r}")
        self.assertEqual(unit["tests"], {UNIT_PROBE: "pass"},
                         f"the unit run is the unit suite alone; unit={unit!r}")
        self.assertEqual(fleet["tests"], {FLEET_PROBE: "pass"},
                         f"the fleet run holds only what its pattern selects; "
                         f"fleet={fleet!r}")

    def test_the_envelope_has_a_row_per_suite_and_lists_e2e_as_excluded(self):
        rows = self.rows(self.drive)
        self.assertEqual(sorted(rows), sorted([UNIT, FLEET, E2E]),
                         f"rows={rows!r}")
        for key in (UNIT, FLEET):
            with self.subTest(suite=key):
                row = rows.get(key, {})
                self.assertEqual((row.get("stack"), row.get("gated"),
                                  row.get("outcome")), ("python", True, "pass"),
                                 f"row={row!r}")
                self.assertNotIn("coveredBy", row,
                                 f"a declared suite is its own run, never "
                                 f"covered by a whole-suite run; row={row!r}")
        excluded = rows.get(E2E, {})
        self.assertIs(excluded.get("gated"), False, f"row={excluded!r}")
        self.assertIsInstance(excluded.get("excluded"), str, f"row={excluded!r}")
        self.assertTrue((excluded.get("excluded") or "").strip(),
                        f"the excluded row says why; row={excluded!r}")

    def test_the_gate_milestone_records_each_gated_suite_passing(self):
        record = self.milestone(self.drive)
        self.assertEqual((record.get("outcome"), record.get("scope")),
                         ("pass", "full"), f"record={record!r}")
        suites = record.get("suites") or []
        self.assertEqual(sorted((str(e.get("target")), e.get("outcome"))
                                for e in suites if isinstance(e, dict)),
                         [(FLEET, "pass"), (UNIT, "pass")],
                         f"one entry per gated suite, e2e not among them; "
                         f"record={record!r}")


class APythonGateRunsAPytestSuiteThroughPytestTest(_PythonProjectCase):
    """A project declaring its `unit` suite under pytest, beside a unittest
    `integration/fleet` suite."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        files = {**SUITE_FILES,
                 "tests/pyt/test_pyt_probe.py":
                     f"def {PYTEST_PROBE}():\n    assert 1 == 1\n"}
        targets = (_target(UNIT, "pytest", "tests/pyt")
                   + _target(FLEET, "unittest", "tests/integration", "fleet_*.py"))
        project, bin_dir = cls.project(targets, files)
        cls.drive = _drive(cls.board, project, bin_dir, "python-suites-pytest")

    def test_the_pytest_suite_runs_through_pytest_over_its_start_dir(self):
        ran = self.drive["ran"]
        self.assertEqual(_pytest_runs(ran), ["tests/pyt"],
                         f"one pytest run, over the suite's start dir; "
                         f"invocations={ran!r}; {_transcript(self.drive)}")
        self.assertEqual([start for start, _ in _discoveries(ran)],
                         ["tests/integration"],
                         f"the unittest suite alone is a unittest discovery; "
                         f"invocations={ran!r}")

    def test_each_runner_files_its_suite_under_its_tier(self):
        runs = _runs_filed(self.board, self.drive)
        self.assertEqual(len(runs), 2, f"runs={runs!r}; {_transcript(self.drive)}")
        pytest_run = self.run_naming(runs, PYTEST_PROBE)
        self.assertEqual((pytest_run["tier"], pytest_run["tests"]),
                         ("unit", {PYTEST_PROBE: "pass"}), f"runs={runs!r}")
        self.assertEqual(self.run_naming(runs, FLEET_PROBE)["tier"], "integration",
                         f"runs={runs!r}")
        self.assertEqual(self.envelope(self.drive).get("ok"), True,
                         _transcript(self.drive))


class APythonGateFailsWhenADeclaredSuiteFailsTest(_PythonProjectCase):
    """The composed project, its fleet suite holding a failing test."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        files = {**SUITE_FILES,
                 "tests/integration/fleet_probe.py": _unittest_file(
                     FLEET_FAILING, body="self.assertEqual(2, 3)")}
        project, bin_dir = cls.project(COMPOSED_TARGETS, files)
        cls.drive = _drive(cls.board, project, bin_dir, "python-suites-red")

    def test_the_gate_is_not_ok_and_exits_non_zero(self):
        envelope = self.envelope(self.drive)
        self.assertIs(envelope.get("ok"), False, _transcript(self.drive))
        self.assertNotEqual(self.drive["result"].returncode, 0,
                            _transcript(self.drive))

    def test_the_failing_suite_alone_is_named_failing(self):
        rows = self.rows(self.drive)
        self.assertEqual((rows.get(FLEET, {}).get("outcome"),
                          rows.get(UNIT, {}).get("outcome")), ("fail", "pass"),
                         f"rows={rows!r}")
        failed = [w for w in self.envelope(self.drive).get("warnings") or []
                  if isinstance(w, dict) and w.get("code") == "gate-suite-failed"]
        self.assertEqual(len(failed), 1, f"one failed suite; warnings={failed!r}")
        self.assertIn(FLEET, str((failed or [{}])[0].get("detail")),
                      f"the warning names the failing suite; warnings={failed!r}")

    def test_the_milestone_records_the_gate_and_the_suite_failing(self):
        record = self.milestone(self.drive)
        entries = {str(e.get("target")): e.get("outcome")
                   for e in record.get("suites") or [] if isinstance(e, dict)}
        self.assertEqual((record.get("outcome"), entries),
                         ("fail", {UNIT: "pass", FLEET: "fail"}),
                         f"record={record!r}")

    def test_the_failing_run_is_filed_naming_its_failed_test(self):
        runs = _runs_filed(self.board, self.drive)
        fleet = self.run_naming(runs, FLEET_FAILING)
        self.assertEqual((fleet["tier"], fleet["tests"]),
                         ("integration", {FLEET_FAILING: "fail"}), f"runs={runs!r}")


# ── no suite declared: unchanged ────────────────────────────────────────────

class APythonProjectDeclaringNoSuiteKeepsItsOneSuiteGateTest(_PythonProjectCase):
    """A project declaring no python suite -- nothing in `[targets]`, or only
    an eda entry -- and the tier verbs handed a start dir beside a project
    that declares its suites."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project("", SUITE_FILES)
        cls.bare = _drive(cls.board, project, bin_dir, "python-suites-bare")
        project, bin_dir = cls.project(EDA_ONLY_TARGETS, SUITE_FILES)
        cls.eda_only = _drive(cls.board, project, bin_dir, "python-suites-eda-only")
        files = {**SUITE_FILES, **OTHER_FILES}
        project, bin_dir = cls.project(COMPOSED_TARGETS, files)
        cls.unit_verb = _drive(cls.board, project, bin_dir, "python-suites-unit-verb",
                               verb="unit", extra=["--start-dir", "tests/other"])
        project, bin_dir = cls.project(COMPOSED_TARGETS, files)
        cls.integration_verb = _drive(
            cls.board, project, bin_dir, "python-suites-integration-verb",
            verb="integration",
            extra=["--start-dir", "tests/other", "--pattern", "other_*.py"])

    def assertWholeSuiteGate(self, drive):
        self.assertEqual(drive["result"].returncode, 0, _transcript(drive))
        self.assertEqual(_discoveries(drive["ran"]), [("tests", "test_*.py")],
                         f"one whole-suite discovery; {_transcript(drive)}")
        runs = _runs_filed(self.board, drive)
        self.assertEqual(len(runs), 1, f"runs={runs!r}")
        run = (runs or [{}])[0]
        self.assertEqual((run.get("tier"), run.get("tests")),
                         ("regression", {WHOLE_PROBE: "pass"}), f"runs={runs!r}")
        self.assertEqual((run.get("coverage") or {}).get("codec"), "lcov",
                         f"the gate measures its coverage; runs={runs!r}")

    def test_a_gate_with_nothing_declared_runs_its_one_whole_suite(self):
        self.assertWholeSuiteGate(self.bare)

    def test_a_gate_whose_targets_hold_only_an_eda_entry_runs_its_one_whole_suite(self):
        self.assertWholeSuiteGate(self.eda_only)

    def assertTierRun(self, drive, start, pattern, tier, test_name):
        self.assertEqual(drive["result"].returncode, 0, _transcript(drive))
        self.assertEqual(_discoveries(drive["ran"]), [(start, pattern)],
                         f"the discovery the verb was handed, and nothing "
                         f"declared; {_transcript(drive)}")
        runs = _runs_filed(self.board, drive)
        self.assertEqual([(run["tier"], run["tests"]) for run in runs],
                         [(tier, {test_name: "pass"})], f"runs={runs!r}")

    def test_unit_with_a_start_dir_runs_that_discovery_beside_declared_suites(self):
        self.assertTierRun(self.unit_verb, "tests/other", "test_*.py", "unit",
                           OTHER_PROBE)

    def test_integration_with_a_start_dir_and_pattern_runs_that_discovery(self):
        self.assertTierRun(self.integration_verb, "tests/other", "other_*.py",
                           "integration", OTHER_PATTERNED_PROBE)


# ── refused before anything runs ────────────────────────────────────────────

class APythonSuiteDeclarationIsRefusedBeforeAnythingRunsTest(_PythonProjectCase):
    """A gate over a project one of whose python entries is invalid."""

    NO_START_KEY = "integration/nostart"
    UNKNOWN_FRAMEWORK_KEY = "unit/legacy"
    UNKNOWN_FRAMEWORK = "trial"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project(
            _target(UNIT, "unittest", "tests/unit")
            + _target(cls.NO_START_KEY, "unittest"), SUITE_FILES)
        cls.no_start_dir = _drive(cls.board, project, bin_dir,
                                  "python-suites-no-start-dir")
        project, bin_dir = cls.project(
            _target(UNIT, "unittest", "tests/unit")
            + _target(cls.UNKNOWN_FRAMEWORK_KEY, cls.UNKNOWN_FRAMEWORK,
                      "tests/unit"), SUITE_FILES)
        cls.unknown_framework = _drive(cls.board, project, bin_dir,
                                       "python-suites-unknown-framework")

    def assertRefusedBeforeAnything(self, drive):
        """An ok:false gate envelope with an error and a non-zero exit, having
        run nothing and posted nothing. Returns its error and help as one
        text."""
        envelope = drive["envelope"] or {}
        self.assertEqual((envelope.get("verb"), envelope.get("ok")),
                         (GATE_VERB, False), _transcript(drive))
        self.assertNotEqual(drive["result"].returncode, 0, _transcript(drive))
        self.assertEqual(drive["ran"], [], "the interpreter never ran")
        self.assertEqual(drive["posts"], [], "the board records no post")
        error = envelope.get("error")
        self.assertIsInstance(error, str, f"envelope={envelope!r}")
        return " ".join([str(error)] + [str(h) for h in envelope.get("help") or []])

    def test_an_entry_with_no_start_dir_is_refused_naming_it(self):
        text = self.assertRefusedBeforeAnything(self.no_start_dir)
        self.assertIn(self.NO_START_KEY, text)
        self.assertIn("start_dir", text)

    def test_an_entry_naming_a_framework_no_stack_reserves_is_refused_naming_it(self):
        text = self.assertRefusedBeforeAnything(self.unknown_framework)
        self.assertIn(self.UNKNOWN_FRAMEWORK_KEY, text)
        self.assertIn(self.UNKNOWN_FRAMEWORK, text)


if __name__ == "__main__":
    unittest.main()
