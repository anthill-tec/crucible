"""A declared Perfboard Studio layout is gated from its committed results: seven
checks, each failing on its own fault, and the results' freshness.

A project maps `layout = "perfboard"` in `[eda.traits]` and declares each
board as a `[[eda.perfboard.boards]]` table naming a `.perf` document, the
results directory its capture wrote, and optionally a `height_limit_mm`. Each
board is one entry keyed `module/layout/<document stem>`, of framework
`eda-perfboard` on the board. A tier verb that reaches it
probes the interpreter's `crucible_gate` and then that `crucible_gate.perfboard`
imports (absent: refused before any POST, the help naming
`<interpreter> -m pip install --upgrade <wheel>` and
`uv pip install --python <interpreter> <wheel>`); opens one run under the
entry's tier, stack `eda`, framework `eda-perfboard`; runs
`<interpreter> -m crucible_gate.perfboard ingest --document <document>
--results <results> [--height-limit-mm N]` in the project dir with absolute
arguments, headless, `CRUCIBLE_STREAM` naming the stream; relays the stream to
the open run and closes it with codec `crucible-events`.

The ingest reads the four check files and runs no MCP client. It emits, in this
order: `lvs-matches-schematic`, `lvs-no-opens`, `lvs-no-shorts`,
`lvs-no-floating-copper` (from `run_lvs`), `drc-no-errors` (`run_drc`),
`erc-no-errors` (`run_erc`) and `heights-under-limit` (`check_heights`). Each
fails on its own fault, its message naming the offender (an `unrouted-net`
issue is one of the opens); a DRC warning is a passing step of
`drc-no-errors`, named by its rule and message. Freshness is checked first: a
document whose sha256 differs from the captured one fails every check as
stale, naming both digests and the capture command; no results dir fails
every check with "no captured results; run `python -m crucible_gate.perfboard
capture <document> <results>`"; a missing, unparseable, wrongly formatted or
keyless file fails the checks that read it, naming the file (and the key); a
count that is not a number, or a height list that is not a list, fails the
check reading it, naming the file and the key. A declared
height limit must be the one the capture was made with. A declared entry never
yields a pending check.

The fixture is the committed `tests/fixtures/perfboard/led_board.perf` and the
five result files its capture wrote against the real Perfboard Studio 0.23.0
server under a 21.6 mm height limit (`led_board-results/`, see that
directory's README). Each case lays both into a scratch copy of
`tests/fixtures/eda-project` (`layout/led_board.perf`,
`layout/led_board-results/`); a fault case edits its own copy of the results.

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess, its
interpreter a recording wrapper (`#!<gate venv python>`) that logs each argv,
working directory and environment it is spawned with and then `exec`s a
scratch venv holding the gate wheel built from the checkout. A run that must
reach the board files to a REAL throwaway board behind a recording proxy
(`tests/client/real_board.py`); a refusal is driven against a
`RecordingBoard`. A missing `bun` or `uv` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_perfboard_layout_is_gated_from_its_committed_results
"""

import hashlib
import json
import os
import re
import shutil
import unittest
from pathlib import Path

from tests.client.eda_gate_interpreter import (
    build_gate_wheel,
    gate_python,
    install_wheel_dir,
    own_install,
    perfboardless_gate_python,
)
from tests.client.eda_project_harness import (
    EdaProject,
    diagnostics,
    envelope,
    said,
    scratch,
)
from tests.client.live_run_harness import REPO_ROOT, RecordingBoard
from tests.client.real_board import RealBoard

_MODULE = {}

FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "perfboard"
FIXTURE_PERF = FIXTURE_DIR / "led_board.perf"
FIXTURE_RESULTS = FIXTURE_DIR / "led_board-results"

#: Where each scratch project holds the document and its results.
DOCUMENT = "layout/led_board.perf"
RESULTS = "layout/led_board-results"
#: The entry the board declares: `module/layout/<document stem>`.
KEY = "module/layout/led_board"
TIER = "module"
FRAMEWORK = "eda-perfboard"
STREAM_CODEC = "crucible-events"

#: The height limit the committed results were captured under.
CAPTURED_LIMIT = "21.6"

#: The seven checks, in the order the ingest emits them.
CHECKS = ["lvs-matches-schematic", "lvs-no-opens", "lvs-no-shorts",
          "lvs-no-floating-copper", "drc-no-errors", "erc-no-errors",
          "heights-under-limit"]
LVS_CHECKS = CHECKS[:4]

#: The ingest's argv after the interpreter.
INGEST_ARGV = ["-m", "crucible_gate.perfboard", "ingest"]
#: What every freshness failure names: the capture command.
CAPTURE_COMMAND = "-m crucible_gate.perfboard capture"
SERVER_NAME = "perfboard-studio-mcp"

RUN_START = "/api/v2/runs/start"
RUN_CLOSE = "/api/v2/runs"
RUN_COMPILE = "/api/v2/runs/compile"
STREAM_ROUTE = re.compile(r"^/api/v2/runs/(?P<run>[^/]+)/stream$")
ABORT_ROUTE = re.compile(r"^/api/v2/runs/(?P<run>[^/]+)/abort$")
TIER_SKIPPED = "tier-skipped"

#: What the client is handed as its own display, which no ingest may see.
CLIENT_DISPLAY = ":77"
CLIENT_WAYLAND_DISPLAY = "wayland-77"

#: The variables the recording interpreter logs for each call.
RECORDED_ENV = ("QT_QPA_PLATFORM", "DISPLAY", "WAYLAND_DISPLAY", "CRUCIBLE_STREAM", "PATH")

_RECORDING_GATE_INTERPRETER = '''#!{real}
import json
import os
import sys

with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{
        "argv": sys.argv[1:],
        "cwd": os.getcwd(),
        "env": {{name: os.environ.get(name) for name in {watched!r}}},
        "set": {{name: name in os.environ for name in {watched!r}}},
    }}) + "\\n")
os.execv({real!r}, [{real!r}, *sys.argv[1:]])
'''


class RecordingGateInterpreter:
    """An executable at `path` that logs each call (its argv after the
    interpreter, its working directory, and `RECORDED_ENV`) and then `exec`s
    `real`, the gate venv's interpreter."""

    def __init__(self, path, real):
        self.path = str(path)
        self.log = f"{self.path}.calls.jsonl"
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_RECORDING_GATE_INTERPRETER.format(
            real=str(real), log=self.log, watched=RECORDED_ENV), encoding="utf-8")
        os.chmod(self.path, 0o700)

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]

    def ingest_calls(self):
        return [c for c in self.calls() if c["argv"][:len(INGEST_ARGV)] == INGEST_ARGV]


#: The trait that maps the layout to Perfboard Studio.
LAYOUT_TRAIT = '[eda.traits]\nlayout = "perfboard"\n'


def board_table(document=DOCUMENT, results=RESULTS,
                height_limit_mm: str | None = CAPTURED_LIMIT):
    """One `[[eda.perfboard.boards]]` table over `document` and `results`;
    `height_limit_mm` None declares no limit."""
    lines = ["[[eda.perfboard.boards]]", f'document = "{document}"',
             f'results = "{results}"']
    if height_limit_mm is not None:
        lines.append(f"height_limit_mm = {height_limit_mm}")
    return "\n".join(lines) + "\n"


def perfboard_entry(height_limit_mm: str | None = CAPTURED_LIMIT):
    """`layout = "perfboard"` and one board over the scratch project's
    document and results, which declare the `module/layout/led_board`
    entry; `height_limit_mm` None declares no limit."""
    return f"{LAYOUT_TRAIT}\n{board_table(height_limit_mm=height_limit_mm)}"


def lay_down(project, results=True, edit=None, perf_edit=None):
    """Copy the fixture document (then `perf_edit` it) and, with `results`,
    its captured results (then `edit` them) into `project`."""
    document = Path(project.path(DOCUMENT))
    document.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(FIXTURE_PERF, document)
    if perf_edit is not None:
        perf_edit(document)
    if results:
        target = Path(project.path(RESULTS))
        shutil.copytree(FIXTURE_RESULTS, target)
        if edit is not None:
            edit(target)


def edit_record(tool, change):
    """An edit that rewrites `<results>/<tool>.json` after `change(record)`."""
    def apply(results):
        path = Path(results, f"{tool}.json")
        record = json.loads(path.read_text(encoding="utf-8"))
        change(record)
        path.write_text(json.dumps(record, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    return apply


def edit_result(tool, **fields):
    """An edit setting `fields` in `<tool>.json`'s `result`."""
    return edit_record(tool, lambda record: record["result"].update(fields))


def remove_file(tool):
    def apply(results):
        Path(results, f"{tool}.json").unlink()
    return apply


def overwrite_file(tool, text):
    def apply(results):
        Path(results, f"{tool}.json").write_text(text, encoding="utf-8")
    return apply


def flip_last_byte(document):
    """Change the document's last byte, keeping its length."""
    data = bytearray(document.read_bytes())
    data[-1] = ord(" ") if data[-1] != ord(" ") else ord("\n")
    document.write_bytes(bytes(data))


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def number(text):
    """A pattern for `text` as a number standing alone: not part of a ref,
    a pin (`D1.2`), a digest or a longer number."""
    return re.compile(rf"(?<![\w.]){re.escape(text)}(?:\.0+)?(?![\w.])")


def leaves(tree):
    """Every leaf of a stored run's tree, as `(name, status, failure message,
    steps)`."""
    found = []
    for node in tree or []:
        children = node.get("children")
        if children:
            found += leaves(children)
        else:
            found.append((node.get("name"), node.get("status"),
                          (node.get("failure") or {}).get("message"),
                          node.get("steps")))
    return found


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    if shutil.which("uv") is None:
        _MODULE["gap"] = "uv is not on PATH: the gate wheel is installed through it"
        return
    _MODULE["board"] = RealBoard(bun, "eda-perfboard-layouts", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class Drive:
    """One client run: its exit, its envelope, what it sent the board, the
    project it ran on and the interpreter calls it made."""

    def __init__(self, agent, result, records, project, interpreter):
        self.agent = agent
        self.returncode = result.returncode
        self.stdout = result.stdout or ""
        self.stderr = result.stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.project = project
        self.interpreter = interpreter

    def posted(self, path):
        return [r.get("body") or {} for r in self.records
                if r.get("method") == "POST" and r.get("path") == path]

    def posted_matching(self, route):
        return [r for r in self.records
                if r.get("method") == "POST" and route.match(str(r.get("path")))]

    def opened(self):
        return [(r.get("answer") or {}).get("runId") for r in self.records
                if r.get("method") == "POST" and r.get("path") == RUN_START]

    def stream_batches(self):
        return [r.get("body") or {} for r in self.posted_matching(STREAM_ROUTE)]

    def streamed_events(self):
        """Every `crucible-events` line the run's stream carried, decoded."""
        text = "".join(str(batch.get("data") or "") for batch in self.stream_batches())
        events = []
        for line in text.splitlines():
            if line.strip():
                events.append(json.loads(line))
        return events

    def envelope_lines(self):
        return [line for line in self.stdout.splitlines() if line.startswith("axi:")]

    def diag(self):
        return (f"exit={self.returncode} stdout={self.stdout[-2500:]!r} "
                f"stderr={self.stderr[-2500:]!r}")


class _PerfboardRunOnARealBoard(unittest.TestCase):
    """One interpreter with the gate wheel installed per class, on the
    module's real board; each case is a scratch project of its own declaring
    only its one board (`module/layout/led_board`), driven once with `module`
    in `drive_all`."""

    maxDiff = 8000
    PREFIX = "eda-perfboard"

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.gate = gate_python(cls, build_gate_wheel(scratch(cls, "eda-perfboard-wheel-")))
        cls.drives = {}
        cls.drive_all()

    @classmethod
    def drive_all(cls):
        """Drive this class's cases, each kept in `cls.drives`."""

    @classmethod
    def drive(cls, name, *, height_limit_mm: str | None = CAPTURED_LIMIT, results=True, edit=None,
              perf_edit=None, path=None, in_venv=False):
        """Lay a project down for case `name`, register its agent and drive
        `module` once with a recording interpreter; `path`, when given, is the
        client's whole `PATH`. With `in_venv`, the recording interpreter's
        `bin/` sits in a venv: its parent holds a `pyvenv.cfg`."""
        agent = f"{cls.PREFIX}-{name}"
        project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        project.declare_only_the_board()
        lay_down(project, results=results, edit=edit, perf_edit=perf_edit)
        project.declare(perfboard_entry(height_limit_mm))
        interpreter_root = scratch(cls, "eda-perfboard-python-")
        interpreter = RecordingGateInterpreter(Path(interpreter_root, "bin", "python"), cls.gate)
        if in_venv:
            Path(interpreter_root, "pyvenv.cfg").write_text(
                f"home = {os.path.dirname(cls.gate)}\n", encoding="utf-8")
        registered = project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")
        extra = {"DISPLAY": CLIENT_DISPLAY, "WAYLAND_DISPLAY": CLIENT_WAYLAND_DISPLAY}
        if path is not None:
            extra["PATH"] = path
        mark = cls.board.proxy.count()
        result = project.drive(TIER, agent=agent, python=interpreter.path,
                               env=project.env(**extra))
        cls.drives[name] = Drive(agent, result, cls.board.proxy.since(mark), project,
                                 interpreter)
        return cls.drives[name]

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, drive):
        if drive.axi is None:
            self.fail(f"stdout must be one AXI envelope; {drive.diag()}")
        return drive.axi

    def stored(self, drive):
        """The one run the drive's agent filed, as the board's list holds it."""
        events = self.board.test_events(drive.agent)
        self.assertEqual(len(events), 1,
                         f"one run is stored for {drive.agent}; {events!r} {drive.diag()}")
        return events[0]

    def checks(self, drive):
        """`{check: (status, message, steps)}` of the stored run: exactly the
        seven checks, each once."""
        event = self.board.event(self.stored(drive)["id"])
        found = leaves(event.get("tree"))
        self.assertEqual(sorted(name for name, *_ in found), sorted(CHECKS),
                         f"one leaf per check, nothing else; {event.get('tree')!r} {drive.diag()}")
        return {name: (status, message or "", steps) for name, status, message, steps in found}

    def the_one_opened_run(self, drive):
        opened = drive.opened()
        self.assertEqual(len(opened), 1, f"exactly one run is opened; {drive.diag()}")
        self.assertTrue(opened[0], f"the board answered the start with a runId; {drive.diag()}")
        return opened[0]

    def the_ingest_call(self, drive):
        calls = drive.interpreter.ingest_calls()
        self.assertEqual(len(calls), 1,
                         f"the ingest is spawned once; {drive.interpreter.calls()!r} "
                         f"{drive.diag()}")
        return calls[0]

    def assert_verdict(self, drive, verdict, exit_code):
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        axi = self.the_envelope(drive)
        self.assertEqual(axi.get("verdict"), verdict, drive.diag())
        self.assertEqual(drive.returncode, exit_code, drive.diag())
        return axi

    def assert_fails_alone(self, drive, failing, *offenders):
        """The run fails exactly the checks in `failing`, each message naming
        every offender (a string, or a pattern searched for); the rest pass,
        none is pending, the verdict is `fail` and the client exits 1."""
        found = self.checks(drive)
        self.assertEqual({n for n, (status, _m, _s) in found.items() if status == "fail"},
                         set(failing), f"the failing checks; {found!r}")
        self.assertEqual({n for n, (status, _m, _s) in found.items() if status == "pass"},
                         set(CHECKS) - set(failing), f"the passing checks; {found!r}")
        for name in failing:
            message = found[name][1]
            for offender in offenders:
                if isinstance(offender, re.Pattern):
                    self.assertRegex(message, offender,
                                     f"{name}'s failure names {offender.pattern}")
                else:
                    self.assertIn(offender, message, f"{name}'s failure names {offender!r}")
        stored = self.stored(drive)
        self.assertEqual({k: stored.get(k) for k in ("total", "passed", "failed", "pending")},
                         {"total": 7, "passed": 7 - len(failing), "failed": len(failing),
                          "pending": 0}, f"the stored counts; {stored!r}")
        self.assert_verdict(drive, "fail", 1)


class AClearedLayoutPassesEverySevenChecksTest(_PerfboardRunOnARealBoard):
    """`module` over the fixture's results as captured (declaring the 21.6 mm
    limit they were captured under); over a copy holding one DRC warning; and
    with no height limit declared and no `perfboard-studio-mcp` reachable."""

    PREFIX = "eda-perfboard-cleared"
    DRC_WARNING = {"rule": "solder-trace-proximity", "severity": "warning",
                   "message": "the trace from F4 runs within 0.3 mm of the joint at F5",
                   "holes": ["F4", "F5"]}

    @classmethod
    def drive_all(cls):
        cls.drive("clean")
        cls.drive("warned", edit=edit_result("run_drc", warnings=1,
                                             violations=[dict(cls.DRC_WARNING)]))
        empty = scratch(cls, "eda-perfboard-empty-path-")
        cls.no_server_path = os.pathsep.join([empty, "/usr/bin", "/bin"])
        if shutil.which(SERVER_NAME, path=cls.no_server_path) is not None:
            raise RuntimeError(f"fixture broken: {SERVER_NAME} is on {cls.no_server_path}")
        if Path(cls.gate).parent.joinpath(SERVER_NAME).exists():
            raise RuntimeError(f"fixture broken: {SERVER_NAME} sits beside {cls.gate}")
        cls.drive("unreachable-server", height_limit_mm=None, path=cls.no_server_path,
                  in_venv=True)

    def test_module_opens_one_run_under_module_on_stack_eda_with_framework_eda_perfboard(self):
        drive = self.drives["clean"]
        self.the_one_opened_run(drive)
        start = drive.posted(RUN_START)[0]
        self.assertEqual({k: start.get(k) for k in ("tier", "stack", "framework")},
                         {"tier": TIER, "stack": "eda", "framework": FRAMEWORK},
                         f"the run start; {drive.diag()}")

    def test_the_run_is_streamed_and_closed_once_with_codec_crucible_events(self):
        drive = self.drives["clean"]
        run_id = self.the_one_opened_run(drive)
        batches = drive.stream_batches()
        self.assertGreaterEqual(len(batches), 1, f"the stream reached the open run; {drive.diag()}")
        self.assertEqual({b.get("codec") for b in batches}, {STREAM_CODEC}, drive.diag())
        self.assertEqual({str(r.get("path")).split("/")[4]
                          for r in drive.posted_matching(STREAM_ROUTE)}, {run_id},
                         f"every batch goes to the opened run; {drive.diag()}")
        closes = drive.posted(RUN_CLOSE)
        self.assertEqual(len(closes), 1, f"the run is closed once; {drive.diag()}")
        self.assertEqual((closes[0].get("codec"), closes[0].get("runId")), (STREAM_CODEC, run_id),
                         f"the close names the stream codec and the opened run; {closes[0]!r}")
        self.assertEqual(drive.posted(RUN_COMPILE), [], drive.diag())
        self.assertEqual(drive.posted_matching(ABORT_ROUTE), [],
                         f"a filed run is not aborted; {drive.diag()}")

    def test_the_board_files_seven_checks_all_passing_and_none_pending(self):
        drive = self.drives["clean"]
        stored = self.stored(drive)
        self.assertEqual({k: stored.get(k) for k in ("tier", "stack", "codec", "framework")},
                         {"tier": TIER, "stack": "eda", "codec": STREAM_CODEC,
                          "framework": FRAMEWORK}, f"the stored run; {stored!r}")
        self.assertEqual({k: stored.get(k) for k in ("total", "passed", "failed", "pending")},
                         {"total": 7, "passed": 7, "failed": 0, "pending": 0},
                         f"the stored counts; {stored!r}")
        found = self.checks(drive)
        self.assertEqual({name: status for name, (status, _m, _s) in found.items()},
                         dict.fromkeys(CHECKS, "pass"), f"every check passes; {found!r}")

    def test_the_seven_checks_are_streamed_once_each_in_their_order(self):
        drive = self.drives["clean"]
        ended = [e.get("name") for e in drive.streamed_events() if e.get("event") == "test-end"]
        self.assertEqual(ended, CHECKS, f"the streamed checks, in order; {drive.diag()}")

    def test_the_envelope_states_a_pass_verdict_for_the_entry_and_the_client_exits_zero(self):
        drive = self.drives["clean"]
        axi = self.assert_verdict(drive, "pass", 0)
        self.assertIs(axi.get("ok"), True, drive.diag())
        self.assertEqual([(e.get("key"), e.get("verdict")) for e in axi.get("entries") or []],
                         [(KEY, "pass")], f"one entry, passing; {drive.diag()}")
        self.assertEqual(axi.get("skipped") or [], [], drive.diag())

    def test_the_ingest_runs_as_a_module_in_the_project_dir_with_absolute_arguments(self):
        drive = self.drives["clean"]
        call = self.the_ingest_call(drive)
        project = drive.project
        self.assertEqual(call["argv"],
                         [*INGEST_ARGV, "--document", project.path(DOCUMENT),
                          "--results", project.path(RESULTS),
                          "--height-limit-mm", CAPTURED_LIMIT],
                         f"the ingest's argv; {drive.diag()}")
        self.assertEqual(call["cwd"], project.dir, f"the ingest runs in the project dir; {call!r}")

    def test_the_ingest_runs_headless_with_the_stream_named(self):
        drive = self.drives["clean"]
        call = self.the_ingest_call(drive)
        self.assertEqual(call["env"]["QT_QPA_PLATFORM"], "offscreen", f"{call!r}")
        self.assertEqual((call["set"]["DISPLAY"], call["set"]["WAYLAND_DISPLAY"]), (False, False),
                         f"the client's display never reaches the ingest; {call!r}")
        self.assertTrue(call["set"]["CRUCIBLE_STREAM"], f"the stream is named; {call!r}")
        self.assertTrue(os.path.isabs(call["env"]["CRUCIBLE_STREAM"] or ""),
                        f"the stream is an absolute path; {call!r}")

    def test_a_drc_warning_is_one_passing_step_of_drc_no_errors_named_by_rule_and_message(self):
        drive = self.drives["warned"]
        found = self.checks(drive)
        self.assertEqual({name: status for name, (status, _m, _s) in found.items()},
                         dict.fromkeys(CHECKS, "pass"), f"a warning fails nothing; {found!r}")
        steps = found["drc-no-errors"][2] or []
        self.assertEqual(len(steps), 1, f"one step per warning; {steps!r}")
        self.assertEqual(steps[0].get("status"), "pass", f"the warning's step passes; {steps!r}")
        self.assertIn(self.DRC_WARNING["rule"], steps[0].get("name") or "", f"{steps!r}")
        self.assertIn(self.DRC_WARNING["message"], steps[0].get("name") or "", f"{steps!r}")
        self.assert_verdict(drive, "pass", 0)

    def test_with_no_height_limit_declared_the_ingest_is_given_none(self):
        drive = self.drives["unreachable-server"]
        call = self.the_ingest_call(drive)
        self.assertEqual(call["argv"],
                         [*INGEST_ARGV, "--document", drive.project.path(DOCUMENT),
                          "--results", drive.project.path(RESULTS)],
                         f"no --height-limit-mm when none is declared; {drive.diag()}")

    def test_with_no_perfboard_studio_server_reachable_every_check_still_passes(self):
        drive = self.drives["unreachable-server"]
        call = self.the_ingest_call(drive)
        venv_bin = os.path.dirname(drive.interpreter.path)
        self.assertEqual(call["env"]["PATH"], os.pathsep.join([venv_bin, self.no_server_path]),
                         f"the ingest ran with its interpreter's venv bin/ first, then the "
                         f"client's PATH; {call!r}")
        self.assertIsNone(shutil.which(SERVER_NAME, path=call["env"]["PATH"]),
                          f"the ingest ran with no server on its PATH; {call!r}")
        stored = self.stored(drive)
        self.assertEqual({k: stored.get(k) for k in ("total", "passed", "failed", "pending")},
                         {"total": 7, "passed": 7, "failed": 0, "pending": 0},
                         f"the stored counts; {stored!r}")
        self.assert_verdict(drive, "pass", 0)


class EachCheckFailsAloneOnItsOwnFaultTest(_PerfboardRunOnARealBoard):
    """`module` over ten copies of the results, each edited to break exactly
    one check."""

    PREFIX = "eda-perfboard-fault"
    UNROUTED = {"kind": "unrouted-net", "message": "net LED_A has pins on the board but none joined",
                "nets": ["LED_A"], "pins": ["R1.2", "D1.1"]}
    OPENS = [{"kind": "open", "message": "net VCC is split between J1.1 and R1.1",
              "nets": ["VCC"], "pins": ["J1.1", "R1.1"]},
             {"kind": "open", "message": "net GND is split between D1.2 and J1.2",
              "nets": ["GND"], "pins": ["D1.2", "J1.2"]}]
    SHORT = {"kind": "short", "message": "nets VCC and GND share one physical net",
             "nets": ["VCC", "GND"], "pins": ["J1.1", "J1.2"]}
    FLOATING = {"kind": "floating-conductor", "message": "a bare wire from K2 to K5 joins no pin",
                "nets": [], "pins": []}
    DRC_ERROR = {"rule": "component-body-overlap", "severity": "error",
                 "message": "R1 and D1 overlap", "holes": ["G6", "G7"],
                 "components": ["R1", "D1"]}
    ERC_ERROR = {"rule": "polarity-reversed", "severity": "error",
                 "message": "D1's anode sits on GND", "parts": ["D1"], "pins": ["D1.1"],
                 "nets": ["GND"]}

    @classmethod
    def drive_all(cls):
        cls.drive("unmatched", edit=edit_result(
            "run_lvs", matches_schematic=False, matched_nets=2, issues=[dict(cls.UNROUTED)]))
        cls.drive("opens", edit=edit_result("run_lvs", opens=2, issues=[dict(i) for i in cls.OPENS]))
        cls.drive("unrouted", edit=edit_result("run_lvs", opens=1, issues=[dict(cls.UNROUTED)]))
        cls.drive("shorts", edit=edit_result("run_lvs", shorts=1, issues=[dict(cls.SHORT)]))
        cls.drive("floating", edit=edit_result("run_lvs", issues=[dict(cls.FLOATING)]))
        cls.drive("drc-error", edit=edit_result("run_drc", errors=1,
                                                violations=[dict(cls.DRC_ERROR)]))
        cls.drive("erc-error", edit=edit_result("run_erc", errors=1,
                                                findings=[dict(cls.ERC_ERROR)]))
        cls.drive("over-limit", edit=edit_result("check_heights", over_limit=["D1"]))
        cls.drive("too-tall", edit=edit_result("check_heights", tallest_mm=25.4))
        cls.drive("unknown-footprint", edit=edit_result("check_heights",
                                                        unknown_footprints=["U7"]))

    def test_a_layout_that_does_not_match_its_schematic_fails_lvs_matches_schematic_alone(self):
        self.assert_fails_alone(self.drives["unmatched"], {"lvs-matches-schematic"},
                                number("2"), number("3"), self.UNROUTED["message"])

    def test_two_opens_fail_lvs_no_opens_alone_naming_the_count_and_each_open(self):
        self.assert_fails_alone(self.drives["opens"], {"lvs-no-opens"}, number("2"),
                                self.OPENS[0]["message"], self.OPENS[1]["message"])

    def test_an_unrouted_net_counted_as_an_open_fails_lvs_no_opens_alone_naming_it(self):
        # Perfboard Studio counts an `unrouted-net` issue among the opens.
        self.assert_fails_alone(self.drives["unrouted"], {"lvs-no-opens"}, number("1"),
                                self.UNROUTED["kind"], self.UNROUTED["message"])

    def test_a_short_fails_lvs_no_shorts_alone_naming_it(self):
        self.assert_fails_alone(self.drives["shorts"], {"lvs-no-shorts"}, self.SHORT["message"])

    def test_a_floating_conductor_fails_lvs_no_floating_copper_alone_naming_it(self):
        self.assert_fails_alone(self.drives["floating"], {"lvs-no-floating-copper"},
                                self.FLOATING["message"])

    def test_a_drc_error_fails_drc_no_errors_alone_naming_its_rule_message_and_holes(self):
        self.assert_fails_alone(self.drives["drc-error"], {"drc-no-errors"},
                                self.DRC_ERROR["rule"], self.DRC_ERROR["message"], "G6", "G7")

    def test_an_erc_error_fails_erc_no_errors_alone_naming_the_finding(self):
        self.assert_fails_alone(self.drives["erc-error"], {"erc-no-errors"},
                                self.ERC_ERROR["rule"], self.ERC_ERROR["message"])

    def test_a_part_over_the_limit_fails_heights_under_limit_alone_naming_it_and_its_height(self):
        self.assert_fails_alone(self.drives["over-limit"], {"heights-under-limit"},
                                "D1", number("8.6"))

    def test_a_tallest_part_above_the_declared_limit_fails_heights_under_limit_alone(self):
        self.assert_fails_alone(self.drives["too-tall"], {"heights-under-limit"},
                                number("25.4"), number(CAPTURED_LIMIT))

    def test_an_unknown_footprint_fails_heights_under_limit_alone_naming_it(self):
        self.assert_fails_alone(self.drives["unknown-footprint"], {"heights-under-limit"}, "U7")


class StaleOrMissingResultsFailAndNeverSkipTest(_PerfboardRunOnARealBoard):
    """`module` over a changed document, absent results, absent, unparseable,
    wrongly formatted or keyless result files, and a declared height limit
    the capture was not made with."""

    PREFIX = "eda-perfboard-fresh"

    @classmethod
    def drive_all(cls):
        cls.drive("stale", perf_edit=flip_last_byte)
        cls.drive("no-results", results=False)
        cls.drive("no-drc-file", edit=remove_file("run_drc"))
        cls.drive("wrong-format", edit=edit_record(
            "run_erc", lambda record: record.update(format="crucible-perfboard-result/1")))
        cls.drive("unparseable", edit=overwrite_file("check_heights", "{ this is not json\n"))
        cls.drive("missing-result-key", edit=edit_record(
            "check_heights", lambda record: record["result"].pop("unknown_footprints")))
        cls.drive("missing-digest", edit=edit_record(
            "run_lvs", lambda record: record.pop("document_sha256")))
        cls.drive("other-limit", height_limit_mm="20")
        cls.drive("limit-without-capture-limit", edit=edit_record(
            "check_heights", lambda record: (record.update(arguments={}),
                                             record["result"].update(height_limit_mm=None))))

    def test_a_one_byte_change_to_the_document_fails_all_seven_as_stale_naming_both_digests(self):
        drive = self.drives["stale"]
        captured = sha256(FIXTURE_PERF)
        current = sha256(drive.project.path(DOCUMENT))
        self.assertNotEqual(captured, current, "the document was changed")
        self.assert_fails_alone(drive, set(CHECKS), "stale", captured, current, CAPTURE_COMMAND)

    def test_no_results_dir_fails_all_seven_naming_the_capture_command(self):
        self.assert_fails_alone(self.drives["no-results"], set(CHECKS),
                                "no captured results", CAPTURE_COMMAND,
                                f"no captured results; run `python {CAPTURE_COMMAND} ")

    def test_a_missing_run_drc_file_fails_drc_no_errors_alone_naming_it_and_the_command(self):
        self.assert_fails_alone(self.drives["no-drc-file"], {"drc-no-errors"},
                                "run_drc.json", CAPTURE_COMMAND)

    def test_a_wrong_format_fails_the_checks_of_that_file_alone_naming_it(self):
        self.assert_fails_alone(self.drives["wrong-format"], {"erc-no-errors"}, "run_erc.json")

    def test_a_file_that_does_not_parse_fails_the_checks_of_that_file_alone_naming_it(self):
        self.assert_fails_alone(self.drives["unparseable"], {"heights-under-limit"},
                                "check_heights.json")

    def test_a_missing_result_key_fails_the_checks_of_that_file_naming_file_and_key(self):
        self.assert_fails_alone(self.drives["missing-result-key"], {"heights-under-limit"},
                                "check_heights.json", "unknown_footprints")

    def test_a_missing_document_digest_fails_every_lvs_check_naming_file_and_key(self):
        self.assert_fails_alone(self.drives["missing-digest"], set(LVS_CHECKS),
                                "run_lvs.json", "document_sha256")

    def test_a_declared_limit_of_20_against_a_capture_at_21_6_fails_heights_naming_both(self):
        self.assert_fails_alone(self.drives["other-limit"], {"heights-under-limit"},
                                number("20"), number(CAPTURED_LIMIT))

    def test_a_declared_limit_against_a_capture_with_none_fails_heights_naming_it(self):
        self.assert_fails_alone(self.drives["limit-without-capture-limit"],
                                {"heights-under-limit"}, number(CAPTURED_LIMIT))

    def test_no_fault_leaves_a_check_pending_or_the_entry_skipped(self):
        for name, drive in sorted(self.drives.items()):
            with self.subTest(case=name):
                stored = self.stored(drive)
                self.assertEqual((stored.get("total"), stored.get("pending")), (7, 0),
                                 f"seven checks, none pending; {stored!r}")
                statuses = {status for status, _m, _s in self.checks(drive).values()}
                self.assertNotIn("pending", statuses, drive.diag())
                axi = self.assert_verdict(drive, "fail", 1)
                self.assertEqual(axi.get("skipped") or [], [], drive.diag())
                coded = [w for w in axi.get("warnings") or []
                         if isinstance(w, dict) and w.get("code") == TIER_SKIPPED]
                self.assertEqual(coded, [], f"no {TIER_SKIPPED} warning; {drive.diag()}")


class AResultValueOfTheWrongTypeFailsTheCheckReadingItTest(_PerfboardRunOnARealBoard):
    """`module` over copies of the results whose counts are not numbers, or
    whose height lists are not lists: the check reading the value fails alone,
    naming the file and the key -- a string `"0"` or a `false` is never read
    as zero."""

    PREFIX = "eda-perfboard-type"

    @classmethod
    def drive_all(cls):
        cls.drive("matched-nets", edit=edit_result("run_lvs", matched_nets="3"))
        cls.drive("opens", edit=edit_result("run_lvs", opens="0"))
        cls.drive("shorts", edit=edit_result("run_lvs", shorts=False))
        cls.drive("drc-errors", edit=edit_result("run_drc", errors="0"))
        cls.drive("erc-errors", edit=edit_result("run_erc", errors=None))
        cls.drive("heights", edit=edit_result("check_heights", tallest_mm="8.6",
                                              over_limit="D1", unknown_footprints={"U7": 1}))

    def test_a_net_count_that_is_not_a_number_fails_lvs_matches_schematic_alone(self):
        self.assert_fails_alone(self.drives["matched-nets"], {"lvs-matches-schematic"},
                                "run_lvs.json", "`matched_nets`")

    def test_an_opens_count_that_is_a_string_fails_lvs_no_opens_alone_naming_it(self):
        self.assert_fails_alone(self.drives["opens"], {"lvs-no-opens"},
                                "run_lvs.json", "`opens`")

    def test_a_shorts_count_that_is_a_boolean_fails_lvs_no_shorts_alone_naming_it(self):
        self.assert_fails_alone(self.drives["shorts"], {"lvs-no-shorts"},
                                "run_lvs.json", "`shorts`")

    def test_a_drc_error_count_that_is_a_string_fails_drc_no_errors_alone_naming_it(self):
        self.assert_fails_alone(self.drives["drc-errors"], {"drc-no-errors"},
                                "run_drc.json", "`errors`")

    def test_an_erc_error_count_that_is_null_fails_erc_no_errors_alone_naming_it(self):
        self.assert_fails_alone(self.drives["erc-errors"], {"erc-no-errors"},
                                "run_erc.json", "`errors`")

    def test_heights_of_the_wrong_type_fail_heights_under_limit_alone_naming_each_key(self):
        self.assert_fails_alone(self.drives["heights"], {"heights-under-limit"},
                                "check_heights.json", "`tallest_mm`", "`over_limit`",
                                "`unknown_footprints`")


class AnInterpreterWithoutThePerfboardModuleIsRefusedTest(unittest.TestCase):
    """`module` over the one board with an interpreter whose `crucible_gate`
    speaks this client's API version but ships no `crucible_gate.perfboard`,
    on a `RecordingBoard` of its own, through an install holding the gate
    wheel in `wheels/`."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.python = perfboardless_gate_python(cls)
        cls.interpreter = RecordingGateInterpreter(
            Path(scratch(cls, "eda-perfboardless-python-"), "bin", "python"), cls.python)
        cls.install = own_install(cls, "http://127.0.0.1:9")
        cls.wheel = build_gate_wheel(install_wheel_dir(cls.install))
        board = RecordingBoard()
        cls.addClassCleanup(board.close)
        cls.project = EdaProject(cls, board=board)
        cls.project.declare_only_the_board()
        lay_down(cls.project)
        cls.project.declare(perfboard_entry())
        cls.result = cls.project.drive(TIER, python=cls.interpreter.path,
                                       client=Path(cls.install, "clients", "eda-crucible.py"))

    def refused(self):
        where = diagnostics(self.result)
        self.assertNotEqual(self.result.returncode, 0, f"the verb is refused; {where}")
        axi = envelope(self.result.stdout)
        self.assertIsNotNone(axi, f"one envelope on stdout; {where}")
        self.assertIs((axi or {}).get("ok"), False, where)
        return axi or {}, where

    def test_it_is_refused_before_any_post_the_help_naming_the_wheels_install_commands(self):
        axi, where = self.refused()
        self.assertEqual(self.project.posts(), [], f"refused before any POST; {where}")
        self.assertEqual(self.interpreter.ingest_calls(), [], f"the ingest never runs; {where}")
        steps = axi.get("help") or []
        help_text = " ".join([steps] if isinstance(steps, str) else [str(s) for s in steps])
        self.assertIn(f"{self.interpreter.path} -m pip install --upgrade {self.wheel}", help_text,
                      f"the help names pip's install of the wheel; {where}")
        self.assertIn(f"uv pip install --python {self.interpreter.path} {self.wheel}", help_text,
                      f"the help names uv's install of the wheel; {where}")

    def test_the_refusal_names_the_module_the_interpreter_cannot_import(self):
        axi, where = self.refused()
        self.assertIn("crucible_gate.perfboard", said(axi),
                      f"the refusal names crucible_gate.perfboard; {where}")


# The shared base drives no run of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _PerfboardRunOnARealBoard

if __name__ == "__main__":
    unittest.main()
