"""A perfboard run's envelope states the tool versions installed in the
interpreter it ran with: `tools: {perfboardStudio, skidl}`.

A tier verb reaching an `eda-perfboard` entry probes the interpreter's
`crucible_gate.perfboard` with the client's EXISTING perfboard probe
(`_PERFBOARD_PROBE`, `clients/eda-crucible.py`). That same probe reads the
installed `perfboard-studio` and `skidl` distributions' versions, and the
run's one envelope states them as `tools: {perfboardStudio, skidl}`, each
`null` when its distribution is absent -- beside `gateHelper: {apiVersion,
version}`, the shape the probe's sibling already set. The versions are the
envelope's alone: the board is sent no new field (no file under `src/`
changes), and the client spawns no probe beyond the two it already made
(the `crucible_gate` probe and the perfboard probe).

Tier: integration. Every run drives the REAL `clients/eda-crucible.py` as an
OS subprocess against a REAL throwaway board behind a recording proxy
(`tests/client/real_board.py`), its interpreter a recording wrapper that logs
each argv and then `exec`s a scratch venv holding the gate wheel built from
the checkout (`tests/client/eda_gate_interpreter.py`). The installed
distributions are fake `*.dist-info` directories (a `METADATA` naming the
distribution and its version) written into that venv's site-packages, which
`importlib.metadata` reads as installed. The board is the committed
`tests/fixtures/perfboard/led_board.perf` and its `led_board-results/`
(captured by Perfboard Studio 0.23.0 under a 21.6 mm limit). A missing `bun`
or `uv` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.integration.test_a_perfboard_runs_envelope_states_the_installed_tool_versions
"""

import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path

from tests.client.eda_gate_interpreter import (
    GATE_API_VERSION,
    GATE_WHEEL_VERSION,
    build_gate_wheel,
    gate_python,
)
from tests.client.eda_project_harness import EdaProject, diagnostics, envelope, scratch
from tests.client.live_run_harness import REPO_ROOT
from tests.client.real_board import RealBoard

_MODULE = {}

FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "perfboard"
FIXTURE_PERF = FIXTURE_DIR / "led_board.perf"
FIXTURE_RESULTS = FIXTURE_DIR / "led_board-results"

DOCUMENT = "layout/led_board.perf"
RESULTS = "layout/led_board-results"
KEY = "module/layout/led_board"
TIER = "module"
CAPTURED_LIMIT = "21.6"

PERFBOARD_ENTRY = (
    '[eda.traits]\nlayout = "perfboard"\n\n'
    "[[eda.perfboard.boards]]\n"
    f'document = "{DOCUMENT}"\nresults = "{RESULTS}"\nheight_limit_mm = {CAPTURED_LIMIT}\n'
)

#: The versions the fake distributions state: neither is the captured 0.23.0
#: nor the committed netlists' SKiDL 3.0.0, so a value in the envelope can
#: only have been read from the installed distribution.
PERFBOARD_STUDIO = "0.24.1"
SKIDL = "2.0.1"

#: The probe of the interpreter's `crucible_gate.perfboard`, as its program
#: begins.
PERFBOARD_PROBE_START = "import crucible_gate.perfboard"

_RECORDING_INTERPRETER = '''#!{real}
import json
import os
import sys

with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{"argv": sys.argv[1:]}}) + "\\n")
os.execv({real!r}, [{real!r}, *sys.argv[1:]])
'''


class RecordingInterpreter:
    """An executable at `path` that logs each call's argv and then `exec`s
    `real`."""

    def __init__(self, path, real):
        self.path = str(path)
        self.log = f"{self.path}.calls.jsonl"
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_RECORDING_INTERPRETER.format(real=str(real), log=self.log),
                                   encoding="utf-8")
        os.chmod(self.path, 0o700)

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]

    def programs(self):
        """The `-c` program of every call that ran one."""
        return [call["argv"][1] for call in self.calls()
                if call["argv"][:1] == ["-c"] and len(call["argv"]) > 1]


def install_distribution(python, name, version):
    """`name` at `version` among `python`'s installed distributions: a
    `<name>-<version>.dist-info` in its site-packages whose `METADATA` states
    them."""
    purelib = subprocess.run([python, "-c", "import sysconfig; print(sysconfig.get_path('purelib'))"],
                             capture_output=True, text=True, check=False, timeout=60)
    if purelib.returncode != 0:
        raise RuntimeError(f"{python} names no site-packages: {purelib.stderr[-1500:]!r}")
    dist_info = Path(purelib.stdout.strip()) / f"{name.replace('-', '_')}-{version}.dist-info"
    dist_info.mkdir()
    (dist_info / "METADATA").write_text(
        f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n", encoding="utf-8")


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    if shutil.which("uv") is None:
        _MODULE["gap"] = "uv is not on PATH: the gate wheel is installed through it"
        return
    _MODULE["board"] = RealBoard(bun, "eda-perfboard-tools", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class Drive:
    """One client run: its exit, its envelope, what it sent the board and
    the interpreter calls it made."""

    def __init__(self, result, records, interpreter):
        self.returncode = result.returncode
        self.stdout = result.stdout or ""
        self.stderr = result.stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.interpreter = interpreter

    def diag(self):
        return (f"exit={self.returncode} stdout={self.stdout[-2500:]!r} "
                f"stderr={self.stderr[-2500:]!r}")


class APerfboardRunsEnvelopeStatesTheInstalledToolVersionsTest(unittest.TestCase):
    """AC13: `tools: {perfboardStudio, skidl}` from the existing probe."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.wheel = build_gate_wheel(scratch(cls, "eda-perfboard-tools-wheel-"))
        cls.drives = {
            "both": cls.drive("both", {"perfboard-studio": PERFBOARD_STUDIO, "skidl": SKIDL}),
            "neither": cls.drive("neither", {}),
            "skidl-only": cls.drive("skidl-only", {"skidl": SKIDL}),
        }

    @classmethod
    def drive(cls, name, distributions):
        """Lay the LED board into a scratch project, install `distributions`
        (`{name: version}`) beside the gate wheel, register an agent and run
        `module` once with a recording interpreter."""
        python = gate_python(cls, cls.wheel)
        for distribution, version in distributions.items():
            install_distribution(python, distribution, version)
        agent = f"eda-perfboard-tools-{name}"
        project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        project.declare_only_the_board()
        document = Path(project.path(DOCUMENT))
        document.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(FIXTURE_PERF, document)
        shutil.copytree(FIXTURE_RESULTS, project.path(RESULTS))
        project.declare(PERFBOARD_ENTRY)
        interpreter = RecordingInterpreter(
            Path(scratch(cls, "eda-perfboard-tools-python-"), "bin", "python"), python)
        registered = project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        result = project.drive(TIER, agent=agent, python=interpreter.path, env=project.env())
        return Drive(result, cls.board.proxy.since(mark), interpreter)

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    def the_envelope(self, name):
        drive = self.drives[name]
        if drive.axi is None:
            self.fail(f"stdout must be one AXI envelope; {drive.diag()}")
        self.assertEqual(drive.axi.get("verdict"), "pass", drive.diag())
        self.assertEqual(drive.returncode, 0, drive.diag())
        self.assertEqual([(e.get("key"), e.get("verdict")) for e in drive.axi.get("entries") or []],
                         [(KEY, "pass")], f"one entry, passing; {drive.diag()}")
        return drive.axi

    def test_both_installed_distributions_versions_are_stated(self):
        axi = self.the_envelope("both")
        self.assertEqual(axi.get("tools"), {"perfboardStudio": PERFBOARD_STUDIO, "skidl": SKIDL},
                         self.drives["both"].diag())

    def test_neither_distribution_installed_states_each_as_null(self):
        axi = self.the_envelope("neither")
        self.assertIn("tools", axi, f"the envelope states tools; {self.drives['neither'].diag()}")
        self.assertEqual(axi["tools"], {"perfboardStudio": None, "skidl": None},
                         self.drives["neither"].diag())

    def test_each_distribution_is_stated_on_its_own_one_absent_one_installed(self):
        axi = self.the_envelope("skidl-only")
        self.assertIn("tools", axi, f"the envelope states tools; {self.drives['skidl-only'].diag()}")
        self.assertEqual(axi["tools"], {"perfboardStudio": None, "skidl": SKIDL},
                         self.drives["skidl-only"].diag())

    def test_the_gate_helper_is_stated_beside_tools_in_its_own_shape(self):
        axi = self.the_envelope("both")
        self.assertEqual(axi.get("gateHelper"),
                         {"apiVersion": GATE_API_VERSION, "version": GATE_WHEEL_VERSION},
                         self.drives["both"].diag())
        self.assertIn("tools", axi, f"the envelope states tools; {self.drives['both'].diag()}")

    def test_the_versions_come_from_the_existing_perfboard_probe_and_no_new_one(self):
        """Regression pin: the client probes the interpreter twice, as it did
        -- its `crucible_gate`, then its `crucible_gate.perfboard`."""
        for name, drive in self.drives.items():
            with self.subTest(drive=name):
                programs = drive.interpreter.programs()
                self.assertEqual(len(programs), 2, f"two probes, no more; {programs!r}")
                self.assertEqual(len([p for p in programs if p.startswith(PERFBOARD_PROBE_START)]),
                                 1, f"one perfboard probe; {programs!r}")

    def test_the_board_is_sent_no_tool_versions(self):
        """Regression pin: the versions are the envelope's alone; nothing the
        board is sent carries them, so the board needs no change."""
        drive = self.drives["both"]
        self.assertTrue(drive.records, f"the run reached the board; {drive.diag()}")
        sent = json.dumps([record.get("body") for record in drive.records])
        for needle in ("perfboardStudio", f'"{SKIDL}"', f"skidl {SKIDL}"):
            with self.subTest(needle=needle):
                self.assertNotIn(needle, sent)


if __name__ == "__main__":
    unittest.main()
