"""An eda `pre-merge-gate` of a project that maps `netlist = "skidl"` runs its
`check` (SKiDL ERC over every `[eda.skidl] scripts` script) first, before any
tier suite, on every gate -- scoped by `--suites` or not -- and stops there
when the check fails.

- A failing ERC stops the gate at `stage: check`, `ok: false`, with the shared
  step-abort help (`gate_step_abort_help`) and warning
  (`gate-step-abort`, `gate_step_abort_warning`); no tier run opens and no
  pytest runs. The gate's `--agent` files the failing script, as `check`
  does, as one `skidl` compile run.
- A clean ERC lets the gate go on: the script runs once, before the first
  pytest, and the declared suites run.
- `--skip-check` runs no ERC script and files no compile run; the tier suites
  run.
- A gate scoped with `--suites` runs the check too, and stops on it the same
  way.
- A project that maps `netlist = "skidl"` and declares no `[targets]` entry
  gates on its check alone: it is not refused as declaring no eda entry,
  passes on a clean ERC (its help the step after any passing gate) and stops
  at `stage: check` on a failing one; with `--skip-check` it is refused, the
  refusal saying that `--skip-check` left nothing to gate and naming the
  check it skipped, `[eda.skidl] scripts`.
- A script that runs ERC more than once stops the gate when any of its count
  lines states errors, a later clean or zero-error summary notwithstanding;
  its counts are the sums of its count lines.
- With no `netlist` trait, the gate runs no check stage and emits no warning
  for it (no `check-compiled-nothing`): it goes on to its suites.
- `pre-merge-gate --help` names `--skip-check`.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, against a `RecordingBoard`, with
a recording interpreter (this suite's own, which has pytest). Each ERC script
is a real Python script that writes a committed SKiDL 3.0.0 capture
(`tests/fixtures/skidl/`) to stderr and exits 0, as SKiDL's `ERC()` does.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.integration.test_an_eda_gate_checks_its_erc_before_its_suites
"""

import os
import subprocess
import sys
import unittest

from tests.client import load_client
from tests.client.eda_project_harness import (
    AGENT,
    EDA_CLIENT,
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    is_pytest_argv,
    real_dir,
    scratch,
    skidl_tables,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.skidl_erc_interpreter import CLEAN, ONE_ERROR, WARNINGS_ONLY

AXI = load_client("_crucible_axi.py")

GATE = "pre-merge-gate"
SKIP_CHECK = "--skip-check"
RUN_START = "/api/v2/runs/start"
RUN_COMPILE = "/api/v2/runs/compile"
TEST_RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")
SKIDL_FORMAT = "skidl"
STEP_ABORT = "gate-step-abort"
COMPILED_NOTHING = "check-compiled-nothing"
TIER_RUN_UNDECLARED = "tier-run-undeclared"
#: The cycle a scoped gate names.
SCOPED_CYCLE = 7

#: The one ERC script a project declares, relative to the project dir.
ERC_SCRIPT = "erc/board.py"
#: The project's one eda entry: two passing tests of the fixture's `tests/unit`.
UNIT_NODES = ("tests/unit/check_board.py::test_the_netlist_names_every_part",
              "tests/unit/check_board.py::test_the_supply_rail_is_five_volts")
UNIT_ENTRY = ('[targets."unit"]\nframework = "eda-pytest"\npaths = ['
              + ", ".join(f'"{node}"' for node in UNIT_NODES) + "]")

_REPLAYING_SCRIPT = '''"""A SKiDL netlist script stand-in: it writes a committed SKiDL ERC capture
to stderr, as SKiDL's ERC() does, and exits 0."""

import sys

with open({capture!r}, encoding="utf-8") as capture:
    sys.stderr.write(capture.read())
'''

_REPLAYING_IN_TURN = '''"""A SKiDL netlist script stand-in that runs ERC once per capture: it writes
each committed SKiDL ERC capture to stderr in turn, as each ERC() call prints
its own summary, and exits 0."""

import sys

for path in {captures!r}:
    with open(path, encoding="utf-8") as capture:
        text = capture.read()
    sys.stderr.write(text if text.endswith("\\n") else text + "\\n")
'''

# The shared step-abort shapes, read off the shared helpers with markers in
# the places a client fills in (its remedy, its step and its detail).
_MARK_REMEDY = "\x00remedy"
_MARK_STEP = "\x00step"
_MARK_DETAIL = "\x00detail"
SHARED_ABORT_HELP = AXI.gate_step_abort_help(GATE, _MARK_REMEDY)
_SHARED_ABORT_DETAIL = AXI.gate_step_abort_warning(GATE, _MARK_STEP, _MARK_DETAIL)["detail"]
ABORT_DETAIL_HEAD = _SHARED_ABORT_DETAIL.split(_MARK_STEP)[0]
ABORT_DETAIL_TAIL = _SHARED_ABORT_DETAIL.split(_MARK_DETAIL)[1]


class _GateOnAProject(unittest.TestCase):
    """One scratch copy per class on its own `RecordingBoard`, with a
    recording interpreter; `declare_project` sets the copy up and
    `drive_all` drives its gates once, in `setUpClass`."""

    maxDiff = 8000
    #: The capture the ERC script replays, or None for no `netlist` trait.
    CAPTURE = ONE_ERROR
    #: Whether the copy declares the `unit` entry.
    TARGETS = True

    @classmethod
    def setUpClass(cls):
        cls.board = RecordingBoard()
        cls.addClassCleanup(cls.board.close)
        cls.project = EdaProject(cls, board=cls.board)
        cls.project.declare_only_the_board()
        cls.script = None
        if cls.CAPTURE is not None:
            cls.script = real_dir(cls.project.write(
                ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(cls.CAPTURE))))
            cls.project.declare(skidl_tables(ERC_SCRIPT))
        if cls.TARGETS:
            cls.project.declare(UNIT_ENTRY)
        cls.python = RecordingInterpreter(
            os.path.join(scratch(cls, "eda-gate-check-python-"), "bin", "python"))
        cls.drive_all()

    @classmethod
    def drive_all(cls):
        cls.result, cls.posts, cls.calls = cls.drive_gate()

    @classmethod
    def drive_gate(cls, *argv):
        """Drive the gate once with `argv`: `(result, the POSTs it sent as
        (path, body), the interpreter calls it made)`."""
        posts_before = len(cls.project.posts())
        calls_before = len(cls.python.calls())
        result = cls.project.drive(GATE, *argv, python=cls.python.path)
        return (result, cls.project.posts()[posts_before:],
                cls.python.calls()[calls_before:])

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, result=None):
        result = result or self.result
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        self.assertEqual(axi.get("verb"), GATE,
                         f"the envelope is the gate's own; {diagnostics(result)}")
        return axi

    @staticmethod
    def posted(posts, path):
        return [body for p, body in posts if p == path]

    @staticmethod
    def warnings_coded(axi, code):
        return [w for w in axi.get("warnings") or []
                if isinstance(w, dict) and w.get("code") == code]

    def erc_calls(self, calls):
        """The interpreter calls that ran the declared ERC script."""
        return [index for index, call in enumerate(calls)
                if len(call["argv"]) == 2 and self.script is not None
                and real_dir(os.path.join(call["cwd"], call["argv"][1])) == self.script]

    @staticmethod
    def pytest_calls(calls):
        return [index for index, call in enumerate(calls) if is_pytest_argv(call["argv"])]

    def where(self, result=None, posts=None, calls=None):
        return (f"{diagnostics(result or self.result)} "
                f"posts={[p for p, _b in (posts if posts is not None else self.posts)]!r} "
                f"calls={[c['argv'][1:] for c in (calls if calls is not None else self.calls)]!r}")

    # ── shared assertions ──────────────────────────────────────────────────
    def assert_stopped_at_check(self, result, posts, calls):
        where = self.where(result, posts, calls)
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), False, f"a failing ERC fails the gate; {where}")
        self.assertNotEqual(result.returncode, 0, f"the gate exits non-zero; {where}")
        self.assertEqual(axi.get("stage"), "check",
                         f"the gate stopped at its check stage; {where}")
        self.assertEqual(len(self.erc_calls(calls)), 1,
                         f"the ERC script ran exactly once; {where}")
        self.assertEqual(self.posted(posts, RUN_START), [],
                         f"no tier run opens after a failing check; {where}")
        self.assertEqual([p for p, _b in posts if p in TEST_RUN_ROUTES], [],
                         f"no test run is filed; {where}")
        self.assertEqual(self.pytest_calls(calls), [],
                         f"no pytest runs after a failing check; {where}")


class AFailingErcStopsTheGateAtItsCheckTest(_GateOnAProject):
    """A failing ERC (1 error, 17 warnings) and a `unit` entry: the full
    gate."""

    def test_the_gate_stops_at_stage_check_and_no_tier_run_opens(self):
        self.assert_stopped_at_check(self.result, self.posts, self.calls)

    def test_the_stop_carries_the_shared_step_abort_help(self):
        axi = self.the_envelope()
        help_steps = axi.get("help")
        self.assertIsInstance(help_steps, list, self.where())
        self.assertEqual(len(help_steps), len(SHARED_ABORT_HELP),
                         f"the shared step-abort help: the remedy, the re-run, "
                         f"status; help={help_steps!r}")
        self.assertEqual(help_steps[1:], SHARED_ABORT_HELP[1:],
                         f"after its remedy, the help re-runs the gate, then status; "
                         f"help={help_steps!r}")
        remedy = help_steps[0]
        self.assertIsInstance(remedy, str, f"help={help_steps!r}")
        self.assertNotIn(remedy.strip(), ("", *SHARED_ABORT_HELP[1:]),
                         f"the first step is the check's own remedy; help={help_steps!r}")

    def test_the_stop_carries_one_shared_step_abort_warning(self):
        axi = self.the_envelope()
        aborts = self.warnings_coded(axi, STEP_ABORT)
        self.assertEqual(len(aborts), 1, f"one {STEP_ABORT} warning; {self.where()}")
        detail = str((aborts[0] if aborts else {}).get("detail"))
        self.assertTrue(detail.startswith(ABORT_DETAIL_HEAD),
                        f"the shared warning's words: {ABORT_DETAIL_HEAD!r}…; "
                        f"detail={detail!r}")
        self.assertTrue(detail.endswith(ABORT_DETAIL_TAIL),
                        f"the shared warning's words: …{ABORT_DETAIL_TAIL!r}; "
                        f"detail={detail!r}")

    def test_the_failing_script_is_filed_once_as_a_skidl_compile_run(self):
        compiles = self.posted(self.posts, RUN_COMPILE)
        self.assertEqual(len(compiles), 1, f"one compile run; {self.where()}")
        body = compiles[0] if compiles else {}
        self.assertEqual((body.get("format"), body.get("agentId")), (SKIDL_FORMAT, AGENT),
                         f"filed in the skidl format under the gate's agent; body={body!r}")
        self.assertIn("ERC ERROR:", str(body.get("errors")),
                      f"the compile run carries the script's stderr; body={body!r}")
        self.assertNotIn("runId", body, f"a check opens no run; body={body!r}")


class ACleanErcLetsTheGateRunItsSuitesTest(_GateOnAProject):
    """A clean ERC (`No errors or warnings found`) and a `unit` entry: the
    full gate."""

    CAPTURE = CLEAN

    def test_the_erc_runs_once_before_the_first_pytest(self):
        where = self.where()
        erc = self.erc_calls(self.calls)
        pytest_runs = self.pytest_calls(self.calls)
        self.assertEqual(len(erc), 1, f"the ERC script ran exactly once; {where}")
        self.assertEqual(len(pytest_runs), 1, f"the unit suite's one pytest ran; {where}")
        if erc and pytest_runs:
            self.assertLess(erc[0], pytest_runs[0],
                            f"the check runs first, before any suite; {where}")

    def test_after_a_clean_check_the_gate_goes_on_to_its_suite_and_files_no_compile_run(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertEqual(len(self.erc_calls(self.calls)), 1,
                         f"the gate ran its check; {where}")
        self.assertNotEqual(axi.get("stage"), "check", f"the gate did not stop; {where}")
        self.assertEqual(self.warnings_coded(axi, STEP_ABORT), [], where)
        starts = self.posted(self.posts, RUN_START)
        self.assertEqual([s.get("tier") for s in starts], ["unit"],
                         f"the unit suite's one run opens; {where}")
        self.assertEqual(self.posted(self.posts, RUN_COMPILE), [],
                         f"a clean check files nothing; {where}")
        self.assertIs(axi.get("ok"), True, where)
        self.assertEqual(self.result.returncode, 0, where)


class SkipCheckRunsTheTiersTest(_GateOnAProject):
    """A failing ERC and a `unit` entry: the full gate with `--skip-check`."""

    @classmethod
    def drive_all(cls):
        cls.result, cls.posts, cls.calls = cls.drive_gate(SKIP_CHECK)

    def test_skip_check_runs_the_tier_suites(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertNotEqual(axi.get("stage"), "check", f"--skip-check skips the stage; {where}")
        starts = self.posted(self.posts, RUN_START)
        self.assertEqual([s.get("tier") for s in starts], ["unit"],
                         f"the unit suite's one run opens; {where}")
        self.assertEqual(len(self.pytest_calls(self.calls)), 1, where)
        self.assertIs(axi.get("ok"), True, where)

    def test_skip_check_runs_no_erc_script_and_files_no_compile_run(self):
        where = self.where()
        self.the_envelope()
        self.assertEqual(self.erc_calls(self.calls), [],
                         f"--skip-check runs no ERC script; {where}")
        self.assertEqual(self.posted(self.posts, RUN_COMPILE), [],
                         f"--skip-check files no compile run; {where}")
        self.assertEqual(self.warnings_coded(self.the_envelope(), STEP_ABORT), [], where)


class AScopedGateRunsTheCheckTooTest(_GateOnAProject):
    """A `unit` entry, gated with `--suites unit --cycle 7` on a board whose
    health states that it records a gate's scope and suites: once over a
    failing ERC, once over a clean one."""

    @classmethod
    def drive_all(cls):
        health = cls.board.default_health()
        health["milestones"] = {"gate": list(AXI.GATE_RECORD_CAPABILITY)}
        cls.board.script_health(health)
        scoped = ("--suites", "unit", "--cycle", str(SCOPED_CYCLE))
        cls.result, cls.posts, cls.calls = cls.drive_gate(*scoped)
        cls.project.write(ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(CLEAN)))
        cls.clean = cls.drive_gate(*scoped)

    def test_a_scoped_gate_stops_at_its_check_on_a_failing_erc(self):
        self.assert_stopped_at_check(self.result, self.posts, self.calls)

    def test_a_scoped_gate_runs_the_check_before_its_named_suite(self):
        result, posts, calls = self.clean
        where = self.where(result, posts, calls)
        axi = self.the_envelope(result)
        erc = self.erc_calls(calls)
        pytest_runs = self.pytest_calls(calls)
        self.assertEqual(len(erc), 1, f"the ERC script ran exactly once; {where}")
        self.assertEqual(len(pytest_runs), 1, f"the named suite's one pytest ran; {where}")
        if erc and pytest_runs:
            self.assertLess(erc[0], pytest_runs[0], f"the check runs first; {where}")
        self.assertEqual(axi.get("scope"), "scoped", where)
        self.assertEqual([s.get("tier") for s in self.posted(posts, RUN_START)], ["unit"], where)


class AnErcOnlyProjectGatesOnItsCheckAloneTest(_GateOnAProject):
    """`netlist = "skidl"` and no `[targets]` entry: the full gate, once over
    a clean ERC and once over a failing one."""

    CAPTURE = CLEAN
    TARGETS = False

    @classmethod
    def drive_all(cls):
        cls.result, cls.posts, cls.calls = cls.drive_gate()
        cls.skipped = cls.drive_gate(SKIP_CHECK)
        cls.project.write(ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(ONE_ERROR)))
        cls.failing = cls.drive_gate()

    def test_a_passing_erc_only_gate_names_the_step_after_a_passing_gate(self):
        where = self.where()
        help_steps = self.the_envelope().get("help")
        self.assertEqual(help_steps, AXI.run_help(GATE, True, 0, "unused"),
                         f"the help is what every passing gate's is; {where}")
        self.assertEqual([s for s in help_steps or [] if "regression" in str(s)], [],
                         f"a passed gate does not point back at regression; {where}")

    def test_skip_check_is_refused_saying_it_left_nothing_to_gate(self):
        result, posts, calls = self.skipped
        where = self.where(result, posts, calls)
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), False, where)
        self.assertNotEqual(result.returncode, 0, where)
        error = str(axi.get("error") or "")
        self.assertIn(SKIP_CHECK, error,
                      f"the refusal names {SKIP_CHECK} as what removed the check; {where}")
        self.assertIn("[eda.skidl] scripts", error.replace("`", ""),
                      f"the refusal names the check it skipped; {where}")
        self.assertEqual(self.erc_calls(calls), [], f"no ERC script ran; {where}")
        self.assertEqual([p for p, _b in posts if p.startswith("/api/v2/runs")], [],
                         f"nothing is opened or filed; {where}")

    def test_a_clean_erc_passes_the_gate_and_is_not_refused(self):
        where = self.where()
        self.assertNotIn(TIER_RUN_UNDECLARED, self.result.stderr,
                         f"a project mapping netlist = skidl is not refused as declaring "
                         f"no eda entry; {where}")
        axi = self.the_envelope()
        self.assertIs(axi.get("ok"), True, f"the clean check is the gate's verdict; {where}")
        self.assertEqual(self.result.returncode, 0, where)
        self.assertEqual(len(self.erc_calls(self.calls)), 1,
                         f"the ERC script ran exactly once; {where}")
        self.assertEqual(self.posted(self.posts, RUN_START), [],
                         f"no tier run opens: there is no suite; {where}")
        self.assertEqual(self.pytest_calls(self.calls), [], where)
        self.assertEqual(self.posted(self.posts, RUN_COMPILE), [],
                         f"a clean check files nothing; {where}")

    def test_a_failing_erc_stops_the_gate_at_its_check(self):
        result, posts, calls = self.failing
        self.assertNotIn(TIER_RUN_UNDECLARED, result.stderr, self.where(result, posts, calls))
        self.assert_stopped_at_check(result, posts, calls)
        self.assertEqual(len(self.posted(posts, RUN_COMPILE)), 1,
                         f"the failing script is filed; {self.where(result, posts, calls)}")


class AGateReadsEveryErcSummaryOfAScriptTest(_GateOnAProject):
    """`netlist = "skidl"` and no `[targets]` entry, its one script running
    ERC more than once: the full gate, once per sequence of summaries."""

    CAPTURE = CLEAN
    TARGETS = False

    @classmethod
    def drive_in_turn(cls, *captures):
        cls.project.write(ERC_SCRIPT, _REPLAYING_IN_TURN.format(
            captures=[str(capture) for capture in captures]))
        return cls.drive_gate()

    @classmethod
    def drive_all(cls):
        cls.then_clean = cls.drive_in_turn(ONE_ERROR, CLEAN)
        cls.then_zero = cls.drive_in_turn(ONE_ERROR, WARNINGS_ONLY)
        cls.both_zero = cls.drive_in_turn(WARNINGS_ONLY, WARNINGS_ONLY)

    def assert_stopped_counting(self, drive, errors, warnings):
        result, posts, calls = drive
        where = self.where(result, posts, calls)
        self.assert_stopped_at_check(result, posts, calls)
        erc = self.the_envelope(result).get("erc") or []
        self.assertEqual([(e.get("errors"), e.get("warnings")) for e in erc],
                         [(errors, warnings)],
                         f"the script's counts are the sums of its count lines; {where}")
        self.assertEqual(len(self.posted(posts, RUN_COMPILE)), 1,
                         f"the failing script is filed; {where}")

    def test_an_error_summary_followed_by_a_clean_summary_stops_the_gate(self):
        self.assert_stopped_counting(self.then_clean, 1, 17)

    def test_an_error_summary_followed_by_a_zero_error_summary_stops_the_gate(self):
        self.assert_stopped_counting(self.then_zero, 1, 20)

    def test_two_zero_error_summaries_pass_the_gate(self):
        result, posts, calls = self.both_zero
        where = self.where(result, posts, calls)
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), True, f"no count line states errors; {where}")
        self.assertEqual(result.returncode, 0, where)
        self.assertEqual(len(self.erc_calls(calls)), 1, where)
        self.assertEqual(self.posted(posts, RUN_COMPILE), [], f"a passing check files nothing; {where}")


class AGateWithNoNetlistRunsNoCheckStageTest(_GateOnAProject):
    """A `unit` entry and no `netlist` trait: the full gate."""

    CAPTURE = None

    def test_the_gate_runs_no_check_stage_and_emits_no_warning_for_it(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertEqual(self.warnings_coded(axi, COMPILED_NOTHING), [],
                         f"no {COMPILED_NOTHING} warning; {where}")
        about_the_check = [w for w in axi.get("warnings") or []
                           if any(word in str(w) for word in
                                  ("ERC", "netlist", "skidl", "[eda.traits]"))]
        self.assertEqual(about_the_check, [],
                         f"the skipped check stage emits no warning; {where}")
        self.assertNotEqual(axi.get("stage"), "check", where)
        self.assertEqual([s.get("tier") for s in self.posted(self.posts, RUN_START)], ["unit"],
                         f"the unit suite's one run opens; {where}")
        self.assertEqual(self.posted(self.posts, RUN_COMPILE), [],
                         f"a check with nothing to check files nothing; {where}")
        self.assertIs(axi.get("ok"), True, where)


class TheGatesHelpNamesSkipCheckTest(unittest.TestCase):
    """`pre-merge-gate --help`."""

    def test_the_gates_help_names_skip_check(self):
        project = EdaProject(self)
        result = subprocess.run([sys.executable, str(EDA_CLIENT), GATE, "--help"],
                                cwd=project.dir, env=project.env(), capture_output=True,
                                text=True, timeout=60, check=False)
        self.assertEqual(result.returncode, 0, diagnostics(result))
        self.assertIn(SKIP_CHECK, result.stdout,
                      f"the gate's help names {SKIP_CHECK}; {diagnostics(result)}")


# The shared base drives no gate of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _GateOnAProject

if __name__ == "__main__":
    unittest.main()
