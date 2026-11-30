"""An eda `pre-merge-gate` of a project that maps `drc = "kicad"` runs its
`drc` (kicad-cli on every `[eda.kicad]` file) after its `check` and before
any tier suite, on every gate -- scoped by `--suites` or not -- and stops
there when the drc fails.

- A failing drc stops the gate at `stage: drc`, `ok: false`, after a passing
  check, with the shared step-abort help (`gate_step_abort_help`, its remedy
  naming `--skip-drc`) and the shared `gate-step-abort` warning; no tier run
  opens and no pytest runs. The gate's `--agent` files the failing board, as
  `drc` does, as one `kicad` compile run whose `source` is the declared path.
- A failing check stops the gate before its drc: kicad-cli never runs.
- No `kicad-cli` on the child `PATH` stops the gate at `stage: drc` the same
  way, opening and filing nothing.
- `--skip-drc` runs no kicad-cli and files nothing; the tier suites run.
- A clean drc lets the gate go on to its suites.
- A gate scoped with `--suites` runs the drc too, and stops on it.
- Without the `drc` capability the gate runs no drc stage and emits no
  warning about drc or KiCad.
- A project with no `[targets]` entry: mapping `drc` alone, the gate runs
  the drc alone (no interpreter needed) and its passing envelope names
  `stage: drc`; mapping `netlist` and `drc`, it runs the check then the drc,
  its passing envelope `stage: drc`. When the capabilities and the skip flags
  leave no stage to run, the gate is refused before anything is posted,
  naming the eda entries, `[eda.traits]`, `--skip-check` and `--skip-drc`.
- Under `pre-merge-gate --hermetic`, kicad-cli runs inside the hermetic wrap.
- `pre-merge-gate --help` names `--skip-drc`.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, against a `RecordingBoard`. An
interpreter, where the project needs one, is a recording interpreter (this
suite's own, which has pytest); each ERC script writes a committed SKiDL 3.0.0
capture (`tests/fixtures/skidl/`) to stderr and exits 0. kicad-cli is the STUB
of `tests/client/kicad_cli_stub.py`, replaying the committed kicad-cli 10.0.8
captures of `tests/fixtures/kicad/` and recording each call; the client's
`PATH` holds the stub's directory first (or, for a missing kicad-cli, only a
directory of links to the few tools the client itself may call).

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.integration.test_an_eda_gate_runs_its_drc_after_its_check
"""

import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from urllib.parse import urlparse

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
    said,
    scratch,
    skidl_tables,
)
from tests.client.kicad_cli_stub import (
    ARDUINO_PCB_DRC,
    EUROCARD_PCB_DRC,
    KicadCliStub,
    reported,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.skidl_erc_interpreter import CLEAN, ONE_ERROR

AXI = load_client("_crucible_axi.py")

GATE = "pre-merge-gate"
SKIP_CHECK = "--skip-check"
SKIP_DRC = "--skip-drc"
HERMETIC = "--hermetic"
DRC_STAGE = "drc"
CHECK_STAGE = "check"
RUN_START = "/api/v2/runs/start"
RUN_COMPILE = "/api/v2/runs/compile"
TEST_RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")
KICAD_FORMAT = "kicad"
STEP_ABORT = "gate-step-abort"
TIER_RUN_UNDECLARED = "tier-run-undeclared"
#: The `DOCKER_HOST` every hermetic run's child is handed.
HERMETIC_DOCKER_HOST = "unix:///nonexistent"
#: The cycle a scoped gate names.
SCOPED_CYCLE = 7
#: The tools the client itself may call, linked into a PATH that holds no
#: kicad-cli.
CLIENT_TOOLS = ("git",)

#: The one ERC script a netlist project declares, relative to the project dir.
ERC_SCRIPT = "erc/board.py"
#: The one KiCad board a drc project declares, relative to the project dir.
PCB = "pcb/controller.kicad_pcb"
#: A KiCad file's body: the stub never reads it.
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'
#: kicad-cli's own `Found …` lines, printed after its Debug lines.
PCB_SUMMARY = "Found 0 violations\nFound 8 unconnected items\n"
EMPTY_SUMMARY = "Found 0 violations\nFound 0 unconnected items\n"
#: `Arduino_Mega`'s board: 8 error unconnected items, exit 5.
FAILING_BOARD = reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY)
#: `EuroCard160mmX100mm`'s board: clean, exit 0.
CLEAN_BOARD = reported(EUROCARD_PCB_DRC, 0, EMPTY_SUMMARY)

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

# The shared step-abort shapes, read off the shared helpers with markers in
# the places a client fills in (its remedy, its step and its detail).
_MARK_REMEDY = "\x00remedy"
_MARK_STEP = "\x00step"
_MARK_DETAIL = "\x00detail"
SHARED_ABORT_HELP = AXI.gate_step_abort_help(GATE, _MARK_REMEDY)
_SHARED_ABORT_DETAIL = AXI.gate_step_abort_warning(GATE, _MARK_STEP, _MARK_DETAIL)["detail"]
ABORT_DETAIL_HEAD = _SHARED_ABORT_DETAIL.split(_MARK_STEP)[0]
ABORT_DETAIL_TAIL = _SHARED_ABORT_DETAIL.split(_MARK_DETAIL)[1]

#: A warning about the drc stage or KiCad, by any of its words.
_ABOUT_DRC = re.compile(r"\bdrc\b|kicad", re.IGNORECASE)
#: The refusal's words for the eda entries a project may declare.
_EDA_ENTRIES = re.compile(r"eda entr(y|ies)", re.IGNORECASE)


def kicad_tables(pcb=()):
    """The TOML that maps `drc = "kicad"` and names `pcb` in `[eda.kicad]`."""
    return ('[eda.traits]\ndrc = "kicad"\n\n[eda.kicad]\n'
            f"pcb = [{', '.join(json.dumps(p) for p in pcb)}]\n")


def netlist_and_kicad_tables(script, pcb):
    """One `[eda.traits]` mapping both `netlist = "skidl"` and
    `drc = "kicad"`, with `[eda.skidl] scripts` and `[eda.kicad] pcb`."""
    return ('[eda.traits]\nnetlist = "skidl"\ndrc = "kicad"\n\n'
            f"[eda.skidl]\nscripts = [{json.dumps(script)}]\n\n"
            f"[eda.kicad]\npcb = [{json.dumps(pcb)}]\n")


def client_tools_dir(case, prefix):
    """A directory of links to the few tools the client itself may call, and
    never a kicad-cli."""
    directory = os.path.join(scratch(case, prefix), "client-bin")
    os.makedirs(directory)
    for tool in CLIENT_TOOLS:
        found = shutil.which(tool)
        if found is not None:
            os.symlink(found, os.path.join(directory, tool))
    return directory


class _Drive:
    """One gate drive: its result, the POSTs it sent as (path, body), the
    interpreter calls it made and the kicad-cli calls it made."""

    def __init__(self, result, posts, calls, kicad):
        self.result = result
        self.posts = posts
        self.calls = calls
        self.kicad = kicad


class _GateWithDrc(unittest.TestCase):
    """One scratch copy per class on its own `RecordingBoard`: `declare`
    sets the copy up, `drive_all` drives its gates once, in `setUpClass`."""

    maxDiff = 8000
    #: The capture the ERC script replays, or None for no `netlist` trait.
    CAPTURE = CLEAN
    #: Whether the copy declares the `unit` entry.
    TARGETS = True
    #: The board's replay, or None for no `drc` trait.
    BOARD = FAILING_BOARD

    @classmethod
    def setUpClass(cls):
        cls.board = RecordingBoard()
        cls.addClassCleanup(cls.board.close)
        cls.project = EdaProject(cls, board=cls.board)
        cls.project.declare_only_the_board()
        cls.tools = scratch(cls, "eda-gate-stage-tools-")
        cls.client_bin = client_tools_dir(cls, "eda-gate-stage-client-")
        cls.script = None
        if cls.CAPTURE is not None:
            cls.script = real_dir(cls.project.write(
                ERC_SCRIPT, _REPLAYING_SCRIPT.format(capture=str(cls.CAPTURE))))
        if cls.BOARD is not None:
            cls.project.write(PCB, _KICAD_TEXT)
        if cls.CAPTURE is not None and cls.BOARD is not None:
            cls.project.declare(netlist_and_kicad_tables(ERC_SCRIPT, PCB))
        elif cls.CAPTURE is not None:
            cls.project.declare(skidl_tables(ERC_SCRIPT))
        elif cls.BOARD is not None:
            cls.project.declare(kicad_tables([PCB]))
        if cls.TARGETS:
            cls.project.declare(UNIT_ENTRY)
        cls.replay(cls.BOARD)
        cls.python = None
        if cls.CAPTURE is not None or cls.TARGETS:
            cls.python = RecordingInterpreter(
                os.path.join(scratch(cls, "eda-gate-stage-python-"), "bin", "python"))
        cls.drive_all()

    @classmethod
    def replay(cls, board):
        """(Re)write the stub kicad-cli, replaying `board` for the declared
        board (no plan at all when None: any call is recorded and fails)."""
        plans = {} if board is None else {cls.project.path(PCB): board}
        cls.kicad = KicadCliStub(os.path.join(cls.tools, "kicad-bin"), plans)

    @classmethod
    def drive_all(cls):
        cls.drive = cls.drive_gate()

    @classmethod
    def drive_gate(cls, *argv, path=None, env=None):
        """Drive the gate once with `argv`, the client's PATH `path`
        (default: the stub's directory, then the suite's own PATH)."""
        env = dict(env if env is not None else cls.project.env())
        env["PATH"] = path if path is not None else os.pathsep.join(
            [cls.kicad.dir, env.get("PATH", "")])
        posts_before = len(cls.project.posts())
        calls_before = len(cls.python.calls()) if cls.python is not None else 0
        kicad_before = len(cls.kicad.calls())
        result = cls.project.drive(
            GATE, *argv, env=env,
            python=cls.python.path if cls.python is not None else None)
        return _Drive(result, cls.project.posts()[posts_before:],
                      cls.python.calls()[calls_before:] if cls.python is not None else [],
                      cls.kicad.calls()[kicad_before:])

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, drive=None):
        result = (drive or self.drive).result
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        self.assertEqual(axi.get("verb"), GATE,
                         f"the envelope is the gate's own; {diagnostics(result)}")
        return axi

    @staticmethod
    def posted(drive, path):
        return [body for p, body in drive.posts if p == path]

    @staticmethod
    def warnings_coded(axi, code):
        return [w for w in axi.get("warnings") or []
                if isinstance(w, dict) and w.get("code") == code]

    def erc_calls(self, drive):
        """The interpreter calls that ran the declared ERC script."""
        return [index for index, call in enumerate(drive.calls)
                if len(call["argv"]) == 2 and self.script is not None
                and real_dir(os.path.join(call["cwd"], call["argv"][1])) == self.script]

    @staticmethod
    def pytest_calls(drive):
        return [index for index, call in enumerate(drive.calls) if is_pytest_argv(call["argv"])]

    def checked(self, drive):
        """`(command, real path)` of each kicad-cli call the drive made."""
        return [(" ".join(call["argv"][:2]), KicadCliStub.checked(call)) for call in drive.kicad]

    def where(self, drive=None):
        drive = drive or self.drive
        return (f"{diagnostics(drive.result)} "
                f"posts={[p for p, _b in drive.posts]!r} "
                f"calls={[c['argv'][1:] for c in drive.calls]!r} "
                f"kicad={[c['argv'] for c in drive.kicad]!r}")

    # ── shared assertions ──────────────────────────────────────────────────
    def assert_stopped_at_drc(self, drive):
        where = self.where(drive)
        axi = self.the_envelope(drive)
        self.assertIs(axi.get("ok"), False, f"a failing drc fails the gate; {where}")
        self.assertNotEqual(drive.result.returncode, 0, f"the gate exits non-zero; {where}")
        self.assertEqual(axi.get("stage"), DRC_STAGE,
                         f"the gate stopped at its drc stage; {where}")
        self.assertEqual(self.posted(drive, RUN_START), [],
                         f"no tier run opens after a failing drc; {where}")
        self.assertEqual([p for p, _b in drive.posts if p in TEST_RUN_ROUTES], [],
                         f"no test run is filed; {where}")
        self.assertEqual(self.pytest_calls(drive), [],
                         f"no pytest runs after a failing drc; {where}")

    def assert_shared_abort_help_naming_skip_drc(self, drive):
        where = self.where(drive)
        help_steps = self.the_envelope(drive).get("help")
        self.assertIsInstance(help_steps, list, where)
        self.assertEqual(len(help_steps), len(SHARED_ABORT_HELP),
                         f"the shared step-abort help: the remedy, the re-run, "
                         f"status; help={help_steps!r}")
        self.assertEqual(help_steps[1:], SHARED_ABORT_HELP[1:],
                         f"after its remedy, the help re-runs the gate, then status; "
                         f"help={help_steps!r}")
        self.assertIn(SKIP_DRC, str(help_steps[0] if help_steps else ""),
                      f"the drc stage's remedy names {SKIP_DRC}; help={help_steps!r}")

    def assert_one_shared_abort_warning(self, drive):
        axi = self.the_envelope(drive)
        aborts = self.warnings_coded(axi, STEP_ABORT)
        self.assertEqual(len(aborts), 1, f"one {STEP_ABORT} warning; {self.where(drive)}")
        detail = str((aborts[0] if aborts else {}).get("detail"))
        self.assertTrue(detail.startswith(ABORT_DETAIL_HEAD),
                        f"the shared warning's words: {ABORT_DETAIL_HEAD!r}…; detail={detail!r}")
        self.assertTrue(detail.endswith(ABORT_DETAIL_TAIL),
                        f"the shared warning's words: …{ABORT_DETAIL_TAIL!r}; detail={detail!r}")

    def assert_the_board_filed_once_as_kicad(self, drive):
        where = self.where(drive)
        compiles = self.posted(drive, RUN_COMPILE)
        self.assertEqual(len(compiles), 1, f"one compile run, the failing board; {where}")
        body = compiles[0] if compiles else {}
        self.assertEqual((body.get("format"), body.get("agentId")), (KICAD_FORMAT, AGENT),
                         f"filed in the kicad format under the gate's agent; body={body!r}")
        self.assertIn(body.get("source"), (PCB, real_dir(self.project.path(PCB))),
                      f"the filing's source is the declared board; body={body!r}")
        self.assertNotIn("runId", body, f"a drc opens no run; body={body!r}")

    def assert_refused_leaving_nothing_to_gate(self, drive):
        where = self.where(drive)
        axi = self.the_envelope(drive)
        self.assertIs(axi.get("ok"), False, f"nothing left to gate is refused; {where}")
        self.assertNotEqual(drive.result.returncode, 0, where)
        words = said(axi).replace("`", "")
        self.assertRegex(words, _EDA_ENTRIES, f"the refusal names the eda entries; {where}")
        for name in ("[eda.traits]", SKIP_CHECK, SKIP_DRC):
            self.assertIn(name, words, f"the refusal names {name}; {where}")
        self.assertEqual(drive.posts, [], f"refused before anything is posted; {where}")
        self.assertEqual(drive.kicad, [], f"no kicad-cli ran; {where}")
        self.assertEqual(self.erc_calls(drive), [], f"no ERC script ran; {where}")


class AFailingDrcStopsTheGateAfterAPassingCheckTest(_GateWithDrc):
    """`netlist = "skidl"` over a clean ERC, `drc = "kicad"` over a failing
    board, and a `unit` entry: the full gate."""

    def test_the_gate_stops_at_stage_drc_and_no_tier_run_opens(self):
        self.assert_stopped_at_drc(self.drive)

    def test_the_check_passes_and_then_the_drc_runs_on_the_declared_board(self):
        where = self.where()
        self.assertEqual(len(self.erc_calls(self.drive)), 1,
                         f"the ERC script ran exactly once; {where}")
        self.assertEqual(self.checked(self.drive),
                         [("pcb drc", real_dir(self.project.path(PCB)))],
                         f"kicad-cli ran pcb drc once, on the declared board; {where}")

    def test_the_stop_carries_the_shared_step_abort_help_naming_skip_drc(self):
        self.assert_shared_abort_help_naming_skip_drc(self.drive)

    def test_the_stop_carries_one_shared_step_abort_warning(self):
        self.assert_one_shared_abort_warning(self.drive)

    def test_the_failing_board_is_filed_once_as_a_kicad_compile_run(self):
        self.assert_the_board_filed_once_as_kicad(self.drive)


class AFailingCheckStopsTheGateBeforeItsDrcTest(_GateWithDrc):
    """A failing ERC (1 error) and a failing board: the check stops the gate
    first, and kicad-cli never runs."""

    CAPTURE = ONE_ERROR

    def test_the_gate_stops_at_its_check_and_runs_no_kicad_cli(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(axi.get("stage"), CHECK_STAGE, f"the check comes first; {where}")
        self.assertEqual(self.drive.kicad, [], f"no kicad-cli runs after a failing check; {where}")
        self.assertEqual([b.get("format") for b in self.posted(self.drive, RUN_COMPILE)],
                         ["skidl"], f"only the failing script is filed; {where}")


class AMissingKicadCliStopsTheGateAtItsDrcTest(_GateWithDrc):
    """The failing-board project, gated with no kicad-cli on the child
    PATH."""

    @classmethod
    def drive_all(cls):
        cls.drive = cls.drive_gate(path=cls.client_bin)

    def test_the_gate_stops_at_stage_drc_and_no_tier_run_opens(self):
        self.assert_stopped_at_drc(self.drive)

    def test_the_stop_carries_the_shared_step_abort_help_and_warning(self):
        self.assert_shared_abort_help_naming_skip_drc(self.drive)
        self.assert_one_shared_abort_warning(self.drive)

    def test_the_stop_names_kicad_cli_and_files_nothing(self):
        where = self.where()
        self.assertIn("kicad-cli", said(self.the_envelope()), f"the stop names kicad-cli; {where}")
        self.assertEqual([p for p, _b in self.drive.posts if p.startswith("/api/v2/runs")], [],
                         f"nothing is opened or filed; {where}")
        self.assertEqual(self.kicad.calls(), [], f"the unreachable stub never ran; {where}")
        self.assertEqual(len(self.erc_calls(self.drive)), 1,
                         f"the check ran, and passed, first; {where}")


class SkipDrcRunsTheTierSuitesTest(_GateWithDrc):
    """The failing-board project, gated with `--skip-drc`."""

    @classmethod
    def drive_all(cls):
        cls.drive = cls.drive_gate(SKIP_DRC)

    def test_skip_drc_runs_the_tier_suites(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertIs(axi.get("ok"), True, f"the check and the unit suite pass; {where}")
        self.assertEqual(self.drive.result.returncode, 0, where)
        self.assertNotEqual(axi.get("stage"), DRC_STAGE, f"--skip-drc skips the stage; {where}")
        self.assertEqual([s.get("tier") for s in self.posted(self.drive, RUN_START)], ["unit"],
                         f"the unit suite's one run opens; {where}")
        self.assertEqual(len(self.pytest_calls(self.drive)), 1, where)

    def test_skip_drc_runs_no_kicad_cli_and_files_no_compile_run(self):
        where = self.where()
        self.the_envelope()
        self.assertEqual(self.drive.kicad, [], f"--skip-drc runs no kicad-cli; {where}")
        self.assertEqual(self.posted(self.drive, RUN_COMPILE), [],
                         f"--skip-drc files no compile run; {where}")
        self.assertEqual(self.warnings_coded(self.the_envelope(), STEP_ABORT), [], where)


class ACleanDrcLetsTheGateRunItsSuitesTest(_GateWithDrc):
    """A clean ERC, a clean board and a `unit` entry: the full gate."""

    BOARD = CLEAN_BOARD

    def test_the_drc_runs_once_and_the_suites_run(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertEqual(self.checked(self.drive),
                         [("pcb drc", real_dir(self.project.path(PCB)))],
                         f"kicad-cli ran pcb drc once, on the declared board; {where}")
        self.assertIs(axi.get("ok"), True, where)
        self.assertEqual(self.drive.result.returncode, 0, where)
        self.assertEqual([s.get("tier") for s in self.posted(self.drive, RUN_START)], ["unit"],
                         f"the unit suite's one run opens; {where}")
        self.assertEqual(len(self.pytest_calls(self.drive)), 1, where)
        self.assertEqual(self.posted(self.drive, RUN_COMPILE), [],
                         f"a clean drc files nothing; {where}")


class AScopedGateRunsItsDrcTooTest(_GateWithDrc):
    """The failing-board project, gated with `--suites unit --cycle 7` on a
    board whose health states that it records a gate's scope and suites."""

    @classmethod
    def drive_all(cls):
        health = cls.board.default_health()
        health["milestones"] = {"gate": list(AXI.GATE_RECORD_CAPABILITY)}
        cls.board.script_health(health)
        cls.drive = cls.drive_gate("--suites", "unit", "--cycle", str(SCOPED_CYCLE))

    def test_a_scoped_gate_stops_at_its_drc_on_a_failing_board(self):
        self.assert_stopped_at_drc(self.drive)
        self.assertEqual(len(self.drive.kicad), 1,
                         f"kicad-cli ran once on the scoped gate; {self.where()}")


class WithoutTheDrcCapabilityTheGateRunsNoDrcStageTest(_GateWithDrc):
    """A `unit` entry, no `netlist` and no `drc` trait, a stub kicad-cli on
    PATH: the full gate."""

    CAPTURE = None
    BOARD = None

    def test_the_gate_runs_no_kicad_cli_and_emits_no_warning_about_drc(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertEqual(self.drive.kicad, [], f"no drc stage runs kicad-cli; {where}")
        about_drc = [w for w in axi.get("warnings") or []
                     if _ABOUT_DRC.search(json.dumps(w) if not isinstance(w, str) else w)]
        self.assertEqual(about_drc, [], f"the absent drc stage emits no warning; {where}")
        self.assertNotEqual(axi.get("stage"), DRC_STAGE, where)
        self.assertEqual([s.get("tier") for s in self.posted(self.drive, RUN_START)], ["unit"],
                         f"the unit suite's one run opens; {where}")
        self.assertIs(axi.get("ok"), True, where)


class ADrcOnlyProjectGatesOnItsDrcAloneTest(_GateWithDrc):
    """`drc = "kicad"`, no `netlist` trait, no `[targets]` entry and no
    interpreter: the full gate over a clean board, `--skip-drc` on it, and
    the full gate over a failing board."""

    CAPTURE = None
    TARGETS = False
    BOARD = CLEAN_BOARD

    @classmethod
    def drive_all(cls):
        cls.drive = cls.drive_gate()
        cls.skipped = cls.drive_gate(SKIP_DRC)
        cls.replay(FAILING_BOARD)
        cls.failing = cls.drive_gate()

    def test_a_clean_board_passes_the_gate_at_stage_drc(self):
        where = self.where()
        self.assertNotIn(TIER_RUN_UNDECLARED, self.drive.result.stderr,
                         f"a project mapping drc is not refused as declaring no eda entry; {where}")
        axi = self.the_envelope()
        self.assertIs(axi.get("ok"), True, f"the clean drc is the gate's verdict; {where}")
        self.assertEqual(self.drive.result.returncode, 0, where)
        self.assertEqual(axi.get("stage"), DRC_STAGE, f"the passing envelope names its stage; {where}")
        self.assertEqual(len(self.drive.kicad), 1, f"kicad-cli ran once; {where}")
        self.assertEqual(self.posted(self.drive, RUN_START), [],
                         f"no tier run opens: there is no suite; {where}")
        self.assertEqual(self.posted(self.drive, RUN_COMPILE), [],
                         f"a clean drc files nothing; {where}")

    def test_a_passing_drc_only_gate_names_the_step_after_a_passing_gate(self):
        help_steps = self.the_envelope().get("help")
        self.assertEqual(help_steps, AXI.run_help(GATE, True, 0, "unused"),
                         f"the help is what every passing gate's is; {self.where()}")

    def test_a_failing_board_stops_the_drc_only_gate_at_stage_drc(self):
        self.assert_stopped_at_drc(self.failing)
        self.assert_one_shared_abort_warning(self.failing)
        self.assert_the_board_filed_once_as_kicad(self.failing)

    def test_skip_drc_leaves_nothing_to_gate_and_is_refused(self):
        self.assert_refused_leaving_nothing_to_gate(self.skipped)


class ANetlistAndDrcProjectWithNoEntryRunsCheckThenDrcTest(_GateWithDrc):
    """`netlist = "skidl"` over a clean ERC and `drc = "kicad"` over a clean
    board, no `[targets]` entry: the full gate, and one with both stages
    skipped."""

    TARGETS = False
    BOARD = CLEAN_BOARD

    @classmethod
    def drive_all(cls):
        cls.drive = cls.drive_gate()
        cls.skipped = cls.drive_gate(SKIP_CHECK, SKIP_DRC)

    def test_the_gate_runs_the_check_then_the_drc_and_passes_at_stage_drc(self):
        where = self.where()
        axi = self.the_envelope()
        self.assertIs(axi.get("ok"), True, where)
        self.assertEqual(self.drive.result.returncode, 0, where)
        self.assertEqual(axi.get("stage"), DRC_STAGE, f"the passing envelope names stage drc; {where}")
        self.assertEqual(len(self.erc_calls(self.drive)), 1, f"the ERC script ran once; {where}")
        self.assertEqual(len(self.drive.kicad), 1, f"kicad-cli ran once; {where}")
        self.assertEqual(self.posted(self.drive, RUN_START), [], where)

    def test_skipping_both_stages_is_refused(self):
        self.assert_refused_leaving_nothing_to_gate(self.skipped)


class ANetlistOnlyProjectsSkipCheckIsRefusedNamingBothSkipsTest(_GateWithDrc):
    """`netlist = "skidl"`, no `drc` trait and no `[targets]` entry, gated
    with `--skip-check`."""

    TARGETS = False
    BOARD = None

    @classmethod
    def drive_all(cls):
        cls.drive = cls.drive_gate(SKIP_CHECK)

    def test_skip_check_leaves_nothing_to_gate_and_is_refused(self):
        self.assert_refused_leaving_nothing_to_gate(self.drive)


class AProjectWithNoStageAndNoEntryIsRefusedNamingBothSkipsTest(_GateWithDrc):
    """No `netlist` trait, no `drc` trait and no `[targets]` entry."""

    CAPTURE = None
    TARGETS = False
    BOARD = None

    def test_the_gate_is_refused_before_anything_is_posted(self):
        self.assert_refused_leaving_nothing_to_gate(self.drive)


class AHermeticGateRunsItsDrcInsideTheWrapTest(unittest.TestCase):
    """A drc-only project over a clean board, its board's port declared as
    the hermetic board port, gated with and without `--hermetic`; the stub
    records the `HOME` and `DOCKER_HOST` it ran with."""

    maxDiff = 8000

    def setUp(self):
        self.project = EdaProject(self)
        self.project.declare_only_the_board()
        self.project.write(PCB, _KICAD_TEXT)
        self.project.declare(kicad_tables([PCB]))
        port = urlparse(self.project.board.url).port
        self.project.declare(f"[hermetic]\ndefault_board_port = {port}")
        root = scratch(self, "eda-gate-stage-wrap-")
        self.outer_home = os.path.join(root, "outer-home")
        os.makedirs(self.outer_home)
        self.kicad = KicadCliStub(os.path.join(root, "kicad-bin"),
                                  {self.project.path(PCB): CLEAN_BOARD})

    def drive(self, *argv):
        env = self.project.env(HOME=self.outer_home)
        env.pop("DOCKER_HOST", None)
        env["PATH"] = os.pathsep.join([self.kicad.dir, env.get("PATH", "")])
        result = self.project.drive(GATE, *argv, env=env)
        where = diagnostics(result)
        axi = envelope(result.stdout) or {}
        self.assertIs(axi.get("ok"), True, f"the clean drc passes the gate; {where}")
        self.assertEqual(result.returncode, 0, where)
        calls = self.kicad.calls()
        self.assertEqual(len(calls), 1, f"kicad-cli ran once; {where}")
        return (calls[0]["env"] if calls else {}), result

    def test_under_hermetic_kicad_cli_sees_the_wraps_home_and_docker_host(self):
        seen, result = self.drive(HERMETIC)
        where = f"seen={seen!r}; {diagnostics(result)}"
        self.assertTrue(seen.get("HOME"), where)
        self.assertNotEqual(real_dir(seen["HOME"]), real_dir(self.outer_home),
                            f"kicad-cli's HOME is the wrap's, not the caller's; {where}")
        self.assertEqual(seen.get("DOCKER_HOST"), HERMETIC_DOCKER_HOST,
                         f"kicad-cli runs in the wrap's environment; {where}")

    def test_without_hermetic_kicad_cli_sees_the_callers_home(self):
        seen, result = self.drive()
        where = f"seen={seen!r}; {diagnostics(result)}"
        self.assertEqual(real_dir(seen.get("HOME") or ""), real_dir(self.outer_home), where)
        self.assertIsNone(seen.get("DOCKER_HOST"), where)


class TheGatesHelpNamesSkipDrcTest(unittest.TestCase):
    """`pre-merge-gate --help`."""

    def test_the_gates_help_names_skip_drc(self):
        project = EdaProject(self)
        result = subprocess.run([sys.executable, str(EDA_CLIENT), GATE, "--help"],
                                cwd=project.dir, env=project.env(), capture_output=True,
                                text=True, timeout=60, check=False)
        self.assertEqual(result.returncode, 0, diagnostics(result))
        self.assertIn(SKIP_DRC, result.stdout,
                      f"the gate's help names {SKIP_DRC}; {diagnostics(result)}")


# The shared base drives no gate of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _GateWithDrc

if __name__ == "__main__":
    unittest.main()
