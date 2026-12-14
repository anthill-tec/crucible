"""A python tier verb with no `--start-dir` runs the suite its project's
`[targets."<tier>"]` entry declares, as `pre-merge-gate` reads it.

  * **One entry:** `unit` runs the `[targets."unit"]` entry's suite -- its own
    start dir, its own pattern, under its own framework (unittest or pytest)
    -- and files it as tier `unit`, measuring no coverage.
  * **Labelled entries:** with `unit/fast` and `unit/slow`, `unit` runs each
    as its own run, in key order, and answers in ONE envelope with a
    `suites[]` row per entry, in the shape of the gate's composed envelope's
    rows: its `suite`, its `passed` and `failed` counts, its `outcome`. The
    envelope is not ok when one entry fails. Another tier's entry is not run.
  * **The invocation still wins:** `unit --start-dir <dir>` runs `<dir>`,
    whether or not an entry is declared; `--runner` or `--pattern` without
    `--start-dir` is a usage error naming `--start-dir`, and nothing runs.
  * **An entry at fault** refuses `unit` exactly as it refuses
    `pre-merge-gate` on the same project, before anything runs.
  * **Nothing declared:** `unit` refuses with `tier-run-undeclared`, its help
    naming both ways to declare the tier.

Every drive is the real `python-crucible.py`, as an OS subprocess over a
scratch project, against a recording board, with the project's interpreter a
recording wrapper that runs the real one: what a verb ran is read from that
wrapper's log, what it filed from the board's posts.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.python.integration.test_a_python_tier_verb_runs_the_suites_its_targets_entries_declare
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
    PLANS_ANSWER,
    START,
    RecordingBoard,
    junit_sent,
    load_toon,
    stream_sent,
)

TOON = load_toon()
TIER_VERB = "unit"
GATE_VERB = "pre-merge-gate"
TIMEOUT = 180
#: The fleet's usage exit: a call the client resolved as incomplete.
EXIT_USAGE = 2
TIER_RUN_UNDECLARED = "tier-run-undeclared"

#: The routes a filed run's ingest is posted to.
RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")
INGEST = "/api/v2/runs"

#: The one test each probe file declares, by the suite it sits in.
DECLARED_PROBE = "test_the_declared_probe_passes"
PYTEST_PROBE = "test_the_pytest_probe_passes"
OTHER_PROBE = "test_the_other_probe_passes"
INTEG_PROBE = "test_the_integration_probe_is_another_tiers"
FAST_ONE = "test_the_first_fast_probe_passes"
FAST_TWO = "test_the_second_fast_probe_passes"
SLOW_GREEN_PROBE = "test_the_slow_probe_passes"
SLOW_FAIL = "test_the_slow_probe_fails_on_purpose"

#: The labelled keys, in key order.
FAST, SLOW = "unit/fast", "unit/slow"


def _unittest_file(*tests):
    """A unittest module of one case: each `(name, body)` a test."""
    methods = "".join(f"    def {name}(self):\n        {body}\n\n"
                      for name, body in tests)
    return "import unittest\n\n\nclass ProbeCase(unittest.TestCase):\n" + methods


def _passing(name):
    return (name, "self.assertEqual(1, 1)")


def _failing(name):
    return (name, "self.assertEqual(2, 3)")


#: A declared unittest suite whose pattern leaves its directory's
#: `test_*.py` file out, and a pytest suite: neither is unittest's default
#: discovery from `tests`.
DECLARED_FILES = {
    "tests/declared/check_probe.py": _unittest_file(_passing(DECLARED_PROBE)),
    "tests/declared/test_stray_probe.py": _unittest_file(
        _failing("test_the_stray_probe_is_outside_the_declared_pattern")),
    "tests/pyt/test_pyt_probe.py": f"def {PYTEST_PROBE}():\n    assert 1 == 1\n",
    "tests/other/test_other_probe.py": _unittest_file(_passing(OTHER_PROBE)),
    "tests/integ/test_integ_probe.py": _unittest_file(_passing(INTEG_PROBE)),
}


def _labelled_files(slow_fails):
    """The two labelled suites: `fast` two passing tests, `slow` one passing
    and one failing (`slow_fails`) or passing test; with another tier's."""
    slow_second = _failing(SLOW_FAIL) if slow_fails else _passing(SLOW_FAIL)
    return {**DECLARED_FILES,
            "tests/fast/test_fast_probe.py": _unittest_file(
                _passing(FAST_ONE), _passing(FAST_TWO)),
            "tests/slow/test_slow_probe.py": _unittest_file(
                _passing(SLOW_GREEN_PROBE), slow_second)}


def _target(key, framework, start_dir=None, pattern=None):
    lines = [f'[targets."{key}"]', f'framework = "{framework}"']
    if start_dir is not None:
        lines.append(f'start_dir = "{start_dir}"')
    if pattern is not None:
        lines.append(f'pattern = "{pattern}"')
    return "\n".join(lines) + "\n\n"


UNITTEST_ENTRY = _target("unit", "unittest", "tests/declared", "check_*.py")
PYTEST_ENTRY = _target("unit", "pytest", "tests/pyt")
INTEGRATION_ENTRY = _target("integration", "unittest", "tests/integ")
LABELLED_ENTRIES = (_target(FAST, "unittest", "tests/fast")
                    + _target(SLOW, "unittest", "tests/slow")
                    + INTEGRATION_ENTRY)


# ── the board ───────────────────────────────────────────────────────────────

class _Board:
    """A recording board in the server's shapes: every ingest answered with
    one passing test unless a test scripts its own answers, and the plans
    read holding every plan `file_plan` filed."""

    def __init__(self, name):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.key = f"{name}-key"
        self._plans = []
        self.recording.script_run(passed=1)

    def file_plan(self, cr):
        """One open plan for `cr` with one done cycle; returns the cycle id."""
        cycle_id = 3100 + len(self._plans)
        self._plans.append({
            "planId": len(self._plans) + 1, "projectKey": self.key, "cr": cr,
            "status": "open", "orchestrator": f"{cr}-orchestrator",
            "cycles": [{"id": cycle_id, "label": "solo", "kind": "red-green",
                        "status": "done"}]})
        self.recording.answer("GET", f"/api/v2/projects/{self.key}/plans",
                              {**PLANS_ANSWER, "plans": self._plans,
                               "filed": len(self._plans)}, prefix=True)
        return cycle_id

    def answer_next_ingests(self, *counts):
        """Answer the next ingests, one each in order, with these
        `(passed, failed)` counts."""
        # The answer set last is given first.
        for passed, failed in reversed(counts):
            self.recording.answer(
                "POST", INGEST,
                {"ok": True, "changed": True,
                 "run": {"passed": passed, "failed": failed, "pending": 0,
                         "total": passed + failed}}, times=1)

    def close(self):
        self.recording.close()


# ── a scratch project, and one drive over it ───────────────────────────────

def _write(directory, files):
    for name, text in files.items():
        path = Path(directory, name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")


def _project(board, targets, files):
    """A python project keyed to `board`, holding `files`, with `targets`
    appended to its `crucible.toml`; with the recording interpreter in a bin
    dir of its own. Returns `(project, bin_dir)`."""
    project = _make_project_dir("python")
    (project / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={board.key}\n",
                                  encoding="utf-8")
    _write(project, files)
    if targets:
        _append_to_config(project, targets)
    bin_dir = Path(tempfile.mkdtemp(prefix="python-tier-entry-bin-"))
    wrapper = bin_dir / _PYTHON_WRAPPER
    wrapper.write_text(
        "#!/usr/bin/env python3\n" + _LOG_SNIPPET
        + f"_o.execv({sys.executable!r}, [{sys.executable!r}] + _s.argv[1:])\n",
        encoding="utf-8")
    wrapper.chmod(0o755)
    return project, bin_dir


def _drive(board, project, bin_dir, cr, verb=TIER_VERB, extra=()):
    """One run of `verb` over `project`: what it ran (the wrapper's log, the
    project's path written `<dir>`), what it posted, and its stdout."""
    log = bin_dir / INVOCATION_LOG
    if log.exists():
        log.unlink()
    cycle_id = board.file_plan(cr)
    before = len(board.recording.posts())
    argv = [verb, "--agent", f"{cr}-agent", "--project-dir", str(project),
            "--cycle", str(cycle_id), "--python", str(bin_dir / _PYTHON_WRAPPER),
            *extra]
    result = drive_verb(CLIENT_FILES["python"], argv, project, bin_dir,
                        timeout=TIMEOUT, board=board.url)
    ran = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    for directory in sorted({str(project), os.path.realpath(project)},
                            key=len, reverse=True):
        ran = [line.replace(directory, "<dir>") for line in ran]
    return {"verb": verb, "result": result, "ran": ran,
            "posts": board.recording.posts()[before:]}


def _envelopes(stdout):
    """Every envelope on stdout, decoded, in order."""
    out = stdout or ""
    found = []
    for match in re.finditer(r"(?m)^axi:", out):
        following = re.search(r"(?m)^axi:", out[match.end():])
        text = out[match.start():match.end() + following.start()
                   if following else len(out)]
        try:
            decoded = TOON.decode(text)
        except ValueError:
            decoded = None
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        found.append(axi if isinstance(axi, dict) else {"undecoded": text})
    return found


def _transcript(drive):
    result = drive["result"]
    return (f"exit={result.returncode} stdout={(result.stdout or '')[-2500:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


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


# ── reading what a drive ran and filed ──────────────────────────────────────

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


def _coverage_calls(ran):
    """Each interpreter call that ran coverage.py."""
    return [line for line in ran
            if line.split()[:1] == [_PYTHON_WRAPPER] and "coverage" in line.split()]


def _runs_filed(board, drive):
    """The runs the drive filed, in the order filed: `{id, codec, tier,
    tests, coverage}`, its `tests` each test the run's record names, with its
    status."""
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


def _row(row):
    """A `suites[]` row as `pre-merge-gate`'s composed envelope shapes it:
    `(suite, (passed, failed), outcome)`."""
    return (row.get("suite"), (row.get("passed"), row.get("failed")),
            row.get("outcome"))


class _PythonTierCase(unittest.TestCase):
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
    def project(cls, targets, files):
        project, bin_dir = _project(cls.board, targets, files)
        cls._dirs += [project, bin_dir]
        return project, bin_dir

    def envelope(self, drive):
        """The drive's ONE envelope on stdout, which is its verb's."""
        envelopes = _envelopes(drive["result"].stdout)
        self.assertEqual(len(envelopes), 1,
                         f"exactly one envelope on stdout; {_transcript(drive)}")
        envelope = envelopes[0] if envelopes else {}
        self.assertEqual(envelope.get("verb"), drive["verb"], _transcript(drive))
        return envelope

    def assertRanNothing(self, drive):
        self.assertEqual(drive["ran"], [],
                         f"the interpreter never ran; {_transcript(drive)}")
        self.assertEqual(drive["posts"], [],
                         f"the board records no post; {_transcript(drive)}")

    def assertOneUnitRun(self, drive, tests):
        """Exit 0, an ok envelope, and one run filed as tier `unit` holding
        exactly `tests`, measured with no coverage."""
        self.assertEqual(drive["result"].returncode, 0, _transcript(drive))
        self.assertIs(self.envelope(drive).get("ok"), True, _transcript(drive))
        runs = _runs_filed(self.board, drive)
        self.assertEqual([(run["tier"], run["tests"]) for run in runs],
                         [("unit", tests)], f"runs={runs!r}; {_transcript(drive)}")
        self.assertEqual([run["coverage"] for run in runs], [None],
                         f"a tier run carries no coverage; runs={runs!r}")
        self.assertEqual(_coverage_calls(drive["ran"]), [],
                         f"coverage.py never ran; invocations={drive['ran']!r}")


# ── one entry: its suite, under its framework, filed as its tier ───────────

class AUnitVerbRunsItsOneDeclaredEntryTest(_PythonTierCase):
    """`unit` with no `--start-dir` over a project declaring one
    `[targets."unit"]` entry, under unittest and under pytest, beside another
    tier's entry."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project(UNITTEST_ENTRY + INTEGRATION_ENTRY,
                                       DECLARED_FILES)
        cls.unittest_drive = _drive(cls.board, project, bin_dir,
                                    "python-tier-entry-unittest")
        project, bin_dir = cls.project(PYTEST_ENTRY + INTEGRATION_ENTRY,
                                       DECLARED_FILES)
        cls.pytest_drive = _drive(cls.board, project, bin_dir,
                                  "python-tier-entry-pytest")

    def test_a_unittest_entry_runs_its_start_dir_with_its_pattern(self):
        ran = self.unittest_drive["ran"]
        self.assertEqual(_discoveries(ran), [("tests/declared", "check_*.py")],
                         f"one discovery, the entry's; invocations={ran!r}; "
                         f"{_transcript(self.unittest_drive)}")
        self.assertEqual(_pytest_runs(ran), [], f"invocations={ran!r}")

    def test_a_unittest_entry_is_filed_as_one_unit_run_of_its_suite(self):
        self.assertOneUnitRun(self.unittest_drive, {DECLARED_PROBE: "pass"})

    def test_a_pytest_entry_runs_through_pytest_over_its_start_dir(self):
        ran = self.pytest_drive["ran"]
        self.assertEqual(_pytest_runs(ran), ["tests/pyt"],
                         f"one pytest run, over the entry's start dir; "
                         f"invocations={ran!r}; {_transcript(self.pytest_drive)}")
        self.assertEqual(_discoveries(ran), [],
                         f"no unittest discovery beside it; invocations={ran!r}")

    def test_a_pytest_entry_is_filed_as_one_unit_run_of_its_suite(self):
        self.assertOneUnitRun(self.pytest_drive, {PYTEST_PROBE: "pass"})

    def test_an_entry_run_by_the_tier_verb_measures_no_coverage(self):
        for name, drive in (("unittest", self.unittest_drive),
                            ("pytest", self.pytest_drive)):
            with self.subTest(framework=name):
                runs = _runs_filed(self.board, drive)
                self.assertEqual(len(runs), 1, f"runs={runs!r}; {_transcript(drive)}")
                self.assertEqual([run["coverage"] for run in runs], [None],
                                 f"no run carries coverage; runs={runs!r}")
                self.assertEqual(_coverage_calls(drive["ran"]), [],
                                 f"coverage.py never ran; "
                                 f"invocations={drive['ran']!r}")


# ── labelled entries: one run each, one envelope ───────────────────────────

class AUnitVerbRunsEachLabelledEntryTest(_PythonTierCase):
    """`unit` over a project declaring `unit/fast` (two passing tests) and
    `unit/slow` (one passing, one failing), beside an `integration` entry."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project(LABELLED_ENTRIES, _labelled_files(True))
        cls.board.answer_next_ingests((2, 0), (1, 1))
        cls.drive = _drive(cls.board, project, bin_dir, "python-tier-labelled-red")

    def test_each_entry_is_discovered_once_in_key_order(self):
        ran = self.drive["ran"]
        self.assertEqual([start for start, _ in _discoveries(ran)],
                         ["tests/fast", "tests/slow"],
                         f"one discovery per entry of the tier, fast first; "
                         f"invocations={ran!r}; {_transcript(self.drive)}")

    def test_each_entry_is_filed_as_its_own_unit_run_in_key_order(self):
        runs = _runs_filed(self.board, self.drive)
        self.assertEqual(
            [(run["tier"], run["tests"]) for run in runs],
            [("unit", {FAST_ONE: "pass", FAST_TWO: "pass"}),
             ("unit", {SLOW_GREEN_PROBE: "pass", SLOW_FAIL: "fail"})],
            f"runs={runs!r}; {_transcript(self.drive)}")

    def test_the_verb_answers_in_one_envelope_with_a_row_per_entry(self):
        rows = self.envelope(self.drive).get("suites")
        self.assertIsInstance(rows, list, _transcript(self.drive))
        rows = [row for row in rows or [] if isinstance(row, dict)]
        self.assertEqual(
            [_row(row) for row in rows],
            [(FAST, (2, 0), "pass"), (SLOW, (1, 1), "fail")],
            f"rows={rows!r}; {_transcript(self.drive)}")

    def test_the_envelope_is_not_ok_and_exits_non_zero_when_one_entry_fails(self):
        runs = _runs_filed(self.board, self.drive)
        self.assertEqual(len(runs), 2, f"both entries ran before the verdict; "
                                       f"runs={runs!r}; {_transcript(self.drive)}")
        self.assertIs(self.envelope(self.drive).get("ok"), False,
                      _transcript(self.drive))
        self.assertNotEqual(self.drive["result"].returncode, 0,
                            _transcript(self.drive))


class AUnitVerbWhoseLabelledEntriesAllPassTest(_PythonTierCase):
    """`unit` over the labelled project, every test passing."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project(LABELLED_ENTRIES, _labelled_files(False))
        cls.board.answer_next_ingests((2, 0), (2, 0))
        cls.drive = _drive(cls.board, project, bin_dir, "python-tier-labelled-green")

    def test_the_envelope_is_ok_and_exits_zero_with_both_rows_ok(self):
        envelope = self.envelope(self.drive)
        self.assertEqual((envelope.get("ok"), self.drive["result"].returncode),
                         (True, 0), _transcript(self.drive))
        rows = [row for row in envelope.get("suites") or [] if isinstance(row, dict)]
        self.assertEqual([(suite, outcome) for suite, _, outcome in map(_row, rows)],
                         [(FAST, "pass"), (SLOW, "pass")], f"rows={rows!r}")

    def test_another_tiers_entry_is_not_run(self):
        ran = self.drive["ran"]
        self.assertNotIn("tests/integ", [start for start, _ in _discoveries(ran)],
                         f"invocations={ran!r}; {_transcript(self.drive)}")
        runs = _runs_filed(self.board, self.drive)
        self.assertFalse([run for run in runs if INTEG_PROBE in run["tests"]],
                         f"runs={runs!r}")
        self.assertEqual(len(runs), 2, f"runs={runs!r}; {_transcript(self.drive)}")


# ── the invocation still wins ───────────────────────────────────────────────

class AUnitVerbHandedAStartDirRunsItTest(_PythonTierCase):
    """`unit --start-dir tests/other` over a project declaring a pytest
    `unit` entry, and over one declaring none."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        start = ["--start-dir", "tests/other"]
        project, bin_dir = cls.project(PYTEST_ENTRY, DECLARED_FILES)
        cls.declared = _drive(cls.board, project, bin_dir,
                              "python-tier-start-dir-declared", extra=start)
        project, bin_dir = cls.project("", DECLARED_FILES)
        cls.bare = _drive(cls.board, project, bin_dir,
                          "python-tier-start-dir-bare", extra=start)

    def test_the_start_dir_is_run_and_the_entry_ignored(self):
        for name, drive in (("entry declared", self.declared),
                            ("nothing declared", self.bare)):
            with self.subTest(project=name):
                ran = drive["ran"]
                self.assertEqual(_discoveries(ran), [("tests/other", "test_*.py")],
                                 f"invocations={ran!r}; {_transcript(drive)}")
                self.assertEqual(_pytest_runs(ran), [],
                                 f"the entry's framework is not used; "
                                 f"invocations={ran!r}")
                self.assertOneUnitRun(drive, {OTHER_PROBE: "pass"})


class AUnitVerbRefusesARunnerOrPatternWithoutAStartDirTest(_PythonTierCase):
    """`unit --runner pytest`, and `unit --pattern 'check_*.py'`, with no
    `--start-dir`, over a project declaring a unittest `unit` entry."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project(UNITTEST_ENTRY, DECLARED_FILES)
        cls.runner = _drive(cls.board, project, bin_dir, "python-tier-runner",
                            extra=["--runner", "pytest"])
        project, bin_dir = cls.project(UNITTEST_ENTRY, DECLARED_FILES)
        cls.pattern = _drive(cls.board, project, bin_dir, "python-tier-pattern",
                             extra=["--pattern", "check_*.py"])

    def assertUsageErrorNamingStartDir(self, drive):
        envelope = self.envelope(drive)
        self.assertEqual((envelope.get("ok"), drive["result"].returncode),
                         (False, EXIT_USAGE), _transcript(drive))
        self.assertIn("--start-dir", str(envelope.get("error")),
                      f"the error names --start-dir; {_transcript(drive)}")
        self.assertNotIn(TIER_RUN_UNDECLARED, _codes(envelope), _transcript(drive))
        self.assertRanNothing(drive)

    def test_a_runner_without_a_start_dir_is_a_usage_error(self):
        self.assertUsageErrorNamingStartDir(self.runner)

    def test_a_pattern_without_a_start_dir_is_a_usage_error(self):
        self.assertUsageErrorNamingStartDir(self.pattern)


# ── an entry at fault: the gate's own refusal ──────────────────────────────

class AUnitVerbRefusesAnEntryAtFaultAsTheGateDoesTest(_PythonTierCase):
    """`unit` and `pre-merge-gate` over the same project, its `unit` entry at
    fault: a blank pattern, a framework no stack runs, a start dir that is a
    file."""

    FAULTS = (
        ("a blank pattern", _target("unit", "unittest", "tests/declared", "   ")),
        ("a framework no stack runs", _target("unit", "trial", "tests/declared")),
        ("a start dir that is a file", _target("unit", "unittest",
                                               "tests/declared/check_probe.py")),
    )

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.drives = {}
        for index, (fault, targets) in enumerate(cls.FAULTS):
            project, bin_dir = cls.project(targets, DECLARED_FILES)
            cls.drives[fault] = (
                _drive(cls.board, project, bin_dir, f"python-tier-fault-{index}"),
                _drive(cls.board, project, bin_dir, f"python-gate-fault-{index}",
                       verb=GATE_VERB))

    def refusal(self, drive):
        """An ok:false envelope with a non-zero exit, having run and posted
        nothing: `(error, help, warnings, exit)`."""
        envelope = self.envelope(drive)
        self.assertIs(envelope.get("ok"), False, _transcript(drive))
        self.assertNotEqual(drive["result"].returncode, 0, _transcript(drive))
        self.assertRanNothing(drive)
        return (envelope.get("error"), envelope.get("help"),
                envelope.get("warnings"), drive["result"].returncode)

    def test_the_tier_verb_gives_the_gates_own_refusal_before_anything_runs(self):
        for fault, (tier_drive, gate_drive) in self.drives.items():
            with self.subTest(fault=fault):
                gate = self.refusal(gate_drive)
                self.assertIsInstance(gate[0], str, _transcript(gate_drive))
                self.assertEqual(self.refusal(tier_drive), gate,
                                 f"tier: {_transcript(tier_drive)}; "
                                 f"gate: {_transcript(gate_drive)}")


# ── nothing declared ────────────────────────────────────────────────────────

class AUnitVerbWithNothingDeclaredIsRefusedTest(_PythonTierCase):
    """`unit` with no `--start-dir` over a project declaring no python entry,
    and over one declaring only another tier's."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        project, bin_dir = cls.project("", DECLARED_FILES)
        cls.bare = _drive(cls.board, project, bin_dir, "python-tier-undeclared")
        project, bin_dir = cls.project(INTEGRATION_ENTRY, DECLARED_FILES)
        cls.other_tier = _drive(cls.board, project, bin_dir,
                                "python-tier-other-tier-only")

    def assertUndeclared(self, drive):
        envelope = self.envelope(drive)
        self.assertEqual((envelope.get("ok"), drive["result"].returncode),
                         (False, 1), _transcript(drive))
        self.assertTrue(TIER_RUN_UNDECLARED in _codes(envelope)
                        or TIER_RUN_UNDECLARED in drive["result"].stderr,
                        f"answers {TIER_RUN_UNDECLARED}; {_transcript(drive)}")
        self.assertRanNothing(drive)
        return " ".join(str(line) for line in envelope.get("help") or [])

    def test_the_refusal_names_the_entry_and_the_flags(self):
        help_text = self.assertUndeclared(self.bare)
        for name in ('[targets."unit"]', "--start-dir", "--pattern"):
            with self.subTest(names=name):
                self.assertIn(name, help_text, f"help={help_text!r}")

    def test_another_tiers_entry_does_not_declare_the_unit_tier(self):
        self.assertUndeclared(self.other_tier)
        runs_line = next(
            (str(line) for line in self.envelope(self.other_tier).get("help") or []
             if str(line).startswith("tier verbs this client runs today:")), "")
        runnable = runs_line.partition(":")[2].replace(",", " ").split()
        self.assertEqual(sorted(runnable), ["integration", "regression"],
                         f"the declared tier runs; {_transcript(self.other_tier)}")


if __name__ == "__main__":
    unittest.main()
