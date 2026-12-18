"""A declared eda gate script is run, streams its checks to an open run, and is
filed by how it ended.

An `eda-gate` entry names one `.py` script and the stream it writes
(`{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }`). A tier verb
that reaches it, for that entry and in this order: probes the interpreter's
`crucible_gate` (absent, or an `API_VERSION` other than the client's own
`GATE_API_VERSION`, is refused before any POST, the help naming
`<interpreter> -m pip install --upgrade <wheel>` and
`uv pip install --python <interpreter> <wheel>` with the wheel the install's
manifest lists as `gate_helper.path`, else the one wheel in
`<client dir>/../wheels/`, else `crucible-axi install`); refuses a board
whose health lists no `crucible-events` under `codecs.stream`, before the run
opens; opens the run under the entry's tier, stack `eda`, framework
`eda-gate`; runs `<interpreter> <script>` in the script's own directory,
headless, with `CRUCIBLE_STREAM` naming a fresh stream file; relays the
stream to the open run and closes it with codec `crucible-events`. No pytest
is needed to run a gate script.

How it ended decides the filing: checks streamed are filed from the stream
(an exception after them fails the run); no event and a non-zero exit is
filed through the compile ingest (`python` format) carrying the script's
output; no event and exit 0 is aborted as having run nothing; a stream that
ends with a `run-end` stating a total but holds no `test-end`, from a script
that exits non-zero, is aborted as having run nothing, with one envelope; a
SIGTERM to the client while the script runs aborts the run, which keeps what
it streamed, and the client exits 143 with one envelope.

A `unit` gate run whose wall time outruns its child's CPU time carries the
fleet's `unit-run-wall-exceeds-cpu` warning; a gate run whose every call is a
skip states `verdict: skip` and carries `tier-skipped` naming its entry. An
interpreter that prints at startup still answers the `crucible_gate` probe.

The envelope states `gateHelper: {apiVersion, version}` (the probed
package's), the `verdict`, and `skipped[]` read from the stream's `pending`
events (`{test, reason}`).

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project`, with a REAL interpreter: a
scratch venv the gate wheel is installed into (and no pytest), a bare venv,
or one holding a stub `crucible_gate` (`tests/client/eda_gate_interpreter.py`).
A run that must reach the board files to a REAL throwaway board behind a
recording proxy (`tests/client/real_board.py`); a refusal is driven against a
`RecordingBoard`, so "nothing was posted" is read from what it took.

A missing `bun` or `uv` FAILS every test here, naming it.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_gate_script_runs_and_is_filed_by_how_it_ended
"""

import json
import os
import re
import shutil
import signal
import subprocess
import time
import unittest
from pathlib import Path

from tests.client.eda_gate_interpreter import (
    GATE_API_VERSION,
    GATE_WHEEL_VERSION,
    build_gate_wheel,
    gate_python,
    install_wheel_dir,
    no_gate_python,
    own_install,
    startup_printing_gate_python,
    stub_gate_python,
    write_manifest,
)
from tests.client.eda_project_harness import (
    TIMEOUT,
    EdaProject,
    diagnostics,
    envelope,
    said,
    scratch,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.real_board import RealBoard

_MODULE = {}

RUN_START = "/api/v2/runs/start"
RUN_CLOSE = "/api/v2/runs"
RUN_COMPILE = "/api/v2/runs/compile"
STREAM_ROUTE = re.compile(r"^/api/v2/runs/(?P<run>[^/]+)/stream$")
ABORT_ROUTE = re.compile(r"^/api/v2/runs/(?P<run>[^/]+)/abort$")
STREAM_CODEC = "crucible-events"
GATE_FRAMEWORK = "eda-gate"
GATE_STREAM = '{ codec = "crucible-events", path = "env:CRUCIBLE_STREAM" }'
#: What the client is handed as its own display, which no gate script may see.
CLIENT_DISPLAY = ":77"
CLIENT_WAYLAND_DISPLAY = "wayland-77"
#: How long the board is given to receive what a held script streamed.
RELAY_WAIT = 30

# The three calls a gate script makes, as an operator's script makes them.
ROWS_GATE = '''"""Two checks, one failing, and a check that cannot be made."""

from crucible_gate import check, skip

check("rowA", True)
check("rowB", False, "U4 B3 unconnected")
skip("bench", "not populated")
'''
ROWS_SCRIPT = "gates/rows_gate.py"
ROWS_SUITE = "rows_gate.py"

# A script that writes, beside itself, the directory it runs in and whether
# and how the display variables are set, then makes one check.
ENV_RECORD = "gate-env.json"
ENV_GATE = f'''"""Records the working directory and the display it was given."""

import json
import os
from pathlib import Path

WATCHED = ("QT_QPA_PLATFORM", "DISPLAY", "WAYLAND_DISPLAY")
Path(__file__).resolve().parent.joinpath({ENV_RECORD!r}).write_text(json.dumps({{
    "cwd": os.getcwd(),
    "env": {{name: os.environ.get(name) for name in WATCHED}},
    "set": {{name: name in os.environ for name in WATCHED}},
}}))

from crucible_gate import check  # noqa: E402

check("the environment is recorded", True)
'''
# Its own directory is neither the project dir nor `gates/`, as a board's
# tools live under `hardware/controller-board/`.
ENV_SCRIPT = "boards/controller/env_gate.py"

RAISED = "the bench probe dropped its link"
RAISING_GATE = f'''"""Two passing checks, then an exception escapes."""

from crucible_gate import check

check("rowA", True)
check("rowB", True)
raise RuntimeError({RAISED!r})
'''
RAISING_SCRIPT = "gates/raising_gate.py"

SILENT_FAILING_OUTPUT = "the netlist exporter is missing: NETLIST-EXPORT-7f3a"
SILENT_FAILING_GATE = f'''"""Writes no event and exits 3."""

import sys

print({SILENT_FAILING_OUTPUT!r}, flush=True)
sys.exit(3)
'''
SILENT_FAILING_SCRIPT = "gates/silent_failing_gate.py"

SILENT_PASSING_GATE = '''"""Writes no event and exits 0."""

print("nothing on this board needed checking")
'''
SILENT_PASSING_SCRIPT = "gates/silent_passing_gate.py"

# Two passing checks, then it says it has started (a file beside it) and
# holds the run open until released, so a signal lands while it runs.
HOLDING_GATE = '''"""Two passing checks, then the run is held open until released."""

import time
from pathlib import Path

from crucible_gate import check

HERE = Path(__file__).resolve().parent
check("rowA", True)
check("rowB", True)
(HERE / "held-started").write_text("started")
deadline = time.monotonic() + 60
while not (HERE / "held-release").exists() and time.monotonic() < deadline:
    time.sleep(0.05)
'''
HOLDING_SCRIPT = "gates/holding_gate.py"

# A script that says it ran (a file beside it) before its first check.
RAN_MARKER = "gate-ran"
MARKED_GATE = f'''"""Says it ran, then makes one check."""

from pathlib import Path

Path(__file__).resolve().parent.joinpath({RAN_MARKER!r}).write_text("ran")

from crucible_gate import check  # noqa: E402

check("rowA", True)
'''
MARKED_SCRIPT = "gates/marked_gate.py"

# A stream that starts and ends, stating a total, with no `test-end` between,
# written by hand, and a non-zero exit.
ENDED_EMPTY_GATE = '''"""Writes `run-start` and a `run-end` stating a total, no test, and exits 4."""

import json
import os
import sys

with open(os.environ["CRUCIBLE_STREAM"], "a", encoding="utf-8") as stream:
    stream.write(json.dumps({"event": "run-start"}) + "\\n")
    stream.write(json.dumps({"event": "run-end", "total": 0, "passed": 0,
                             "failed": 0, "pending": 0}) + "\\n")
print("the bench answered nothing", flush=True)
sys.exit(4)
'''
ENDED_EMPTY_SCRIPT = "gates/ended_empty_gate.py"

#: How long the waiting script waits before its one check.
WAIT_SECONDS = 3.0
WAITING_GATE = f'''"""Waits on the bench, then makes one passing check."""

import time

from crucible_gate import check

time.sleep({WAIT_SECONDS!r})
check("the bench settled", True)
'''
WAITING_SCRIPT = "gates/waiting_gate.py"
WALL_VS_CPU = "unit-run-wall-exceeds-cpu"
#: The factor the fleet's one definition warns at, as its warning prints it.
WALL_VS_CPU_FACTOR = "2x"
_WALL_AND_CPU = re.compile(r"(\d+(?:\.\d+)?)s of wall time against (\d+(?:\.\d+)?)s of child CPU")

# Every call a skip: nothing passed or failed.
SKIPPING_GATE = '''"""Two checks that cannot be made."""

from crucible_gate import skip

skip("bench", "not populated")
skip("scope", "no probe attached")
'''
SKIPPING_SCRIPT = "gates/skipping_gate.py"
TIER_SKIPPED = "tier-skipped"
RUN_ABORTED = "run-aborted"


def gate_entry(key, script):
    """An `eda-gate` entry's TOML under `key`, naming `script`."""
    return (f'[targets."{key}"]\nframework = "{GATE_FRAMEWORK}"\n'
            f'script = "{script}"\nstream = {GATE_STREAM}\n')


def leaves(tree):
    """Every leaf of a stored run's tree, as `(name, status, failure message)`."""
    found = []
    for node in tree or []:
        children = node.get("children")
        if children:
            found += leaves(children)
        else:
            found.append((node.get("name"), node.get("status"),
                          (node.get("failure") or {}).get("message")))
    return found


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    _MODULE["board"] = RealBoard(bun, "eda-gate-scripts", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class Drive:
    """One client run: its exit, its envelope and what it sent the board."""

    def __init__(self, returncode, stdout, stderr, records, reached=True, relayed=True):
        self.returncode = returncode
        self.stdout = stdout or ""
        self.stderr = stderr or ""
        self.axi = envelope(self.stdout)
        self.records = records
        self.reached = reached
        self.relayed = relayed

    def posted(self, path):
        return [r.get("body") or {} for r in self.records
                if r.get("method") == "POST" and r.get("path") == path]

    def posted_matching(self, route):
        return [r for r in self.records
                if r.get("method") == "POST" and route.match(str(r.get("path")))]

    def opened(self):
        return [(r.get("answer") or {}).get("runId") for r in self.records
                if r.get("method") == "POST" and r.get("path") == RUN_START]

    def aborts(self):
        return [r.get("path") for r in self.posted_matching(ABORT_ROUTE)]

    def stream_batches(self):
        return [r.get("body") or {} for r in self.posted_matching(STREAM_ROUTE)]

    def envelope_lines(self):
        return [line for line in self.stdout.splitlines() if line.startswith("axi:")]

    def diag(self):
        return (f"exit={self.returncode} stdout={self.stdout[-2500:]!r} "
                f"stderr={self.stderr[-2500:]!r}")


def _streamed_text(records):
    return "".join(str((r.get("body") or {}).get("data") or "") for r in records
                   if r.get("method") == "POST" and STREAM_ROUTE.match(str(r.get("path"))))


class _GateRunOnARealBoard(unittest.TestCase):
    """One scratch copy declaring only gate entries, and one interpreter with
    the gate wheel installed and no pytest, per class, on the module's real
    board; each class drives its runs once, in `drive_all`."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        cls.project.declare_only_the_board()
        cls.python = gate_python(cls, build_gate_wheel(scratch(cls, "eda-gate-wheel-")))
        cls.prepare()
        cls.drives = {}
        cls.drive_all()

    @classmethod
    def prepare(cls):
        """Write this class's scripts and their entries into its copy."""

    @classmethod
    def drive_all(cls):
        """Drive this class's runs, each kept in `cls.drives`."""

    @classmethod
    def client_env(cls):
        """The client's own environment: a display no gate script may see."""
        return cls.project.env(DISPLAY=CLIENT_DISPLAY, WAYLAND_DISPLAY=CLIENT_WAYLAND_DISPLAY)

    @classmethod
    def register(cls, agent):
        registered = cls.project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")

    @classmethod
    def drive(cls, name, verb, *argv, agent):
        """Register `agent`, then drive `verb` once and keep it as `name`."""
        cls.register(agent)
        mark = cls.board.proxy.count()
        result = cls.project.drive(verb, *argv, agent=agent, python=cls.python,
                                   env=cls.client_env())
        cls.drives[name] = Drive(result.returncode, result.stdout, result.stderr,
                                 cls.board.proxy.since(mark))
        return cls.drives[name]

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, drive):
        if drive.axi is None:
            self.fail(f"stdout must be one AXI envelope; {drive.diag()}")
        return drive.axi

    def stored(self, agent, drive):
        """The one run `agent` filed, as the board's list holds it."""
        events = self.board.test_events(agent)
        self.assertEqual(len(events), 1,
                         f"one run is stored for {agent}; {events!r} {drive.diag()}")
        return events[0]

    def the_one_opened_run(self, drive):
        opened = drive.opened()
        self.assertEqual(len(opened), 1, f"exactly one run is opened; {drive.diag()}")
        self.assertTrue(opened[0], f"the board answered the start with a runId; {drive.diag()}")
        return opened[0]

    def assert_closed_by_its_stream(self, drive, run_id):
        """The open run was fed its stream and closed with it, once, and never
        through the compile ingest."""
        batches = drive.stream_batches()
        self.assertGreaterEqual(len(batches), 1, f"the stream reached the open run; {drive.diag()}")
        self.assertEqual({b.get("codec") for b in batches}, {STREAM_CODEC},
                         f"every stream batch carries codec {STREAM_CODEC}; {drive.diag()}")
        self.assertEqual({str(r.get("path")).split("/")[4]
                          for r in drive.posted_matching(STREAM_ROUTE)}, {run_id},
                         f"every batch goes to the opened run; {drive.diag()}")
        closes = drive.posted(RUN_CLOSE)
        self.assertEqual(len(closes), 1, f"the run is closed once; {drive.diag()}")
        self.assertEqual((closes[0].get("codec"), closes[0].get("runId")), (STREAM_CODEC, run_id),
                         f"the close names the stream codec and the opened run; {closes[0]!r}")
        self.assertEqual(drive.posted(RUN_COMPILE), [],
                         f"a streamed run is never filed as a compile record; {drive.diag()}")
        self.assertEqual(drive.aborts(), [], f"a filed run is not aborted; {drive.diag()}")


class AGateScriptRunReachesTheBoardTest(_GateRunOnARealBoard):
    """`integration` over `integration/net`, a script with a passing check, a
    failing one and a skip; `module` over `module/env`, a script in a
    directory of its own that records where and how it was run."""

    ROWS = "eda-gate-rows"
    ENV = "eda-gate-env"

    @classmethod
    def prepare(cls):
        cls.project.write(ROWS_SCRIPT, ROWS_GATE)
        cls.project.write(ENV_SCRIPT, ENV_GATE)
        cls.project.declare(gate_entry("integration/net", ROWS_SCRIPT))
        cls.project.declare(gate_entry("module/env", ENV_SCRIPT))

    @classmethod
    def drive_all(cls):
        cls.drive("rows", "integration", agent=cls.ROWS)
        cls.drive("env", "module", agent=cls.ENV)

    def test_it_opens_one_run_under_integration_on_stack_eda_with_framework_eda_gate(self):
        drive = self.drives["rows"]
        self.the_one_opened_run(drive)
        start = drive.posted(RUN_START)[0]
        self.assertEqual({k: start.get(k) for k in ("tier", "stack", "framework")},
                         {"tier": "integration", "stack": "eda", "framework": GATE_FRAMEWORK},
                         f"the run start; {drive.diag()}")

    def test_the_run_is_streamed_and_closed_with_codec_crucible_events(self):
        drive = self.drives["rows"]
        self.assert_closed_by_its_stream(drive, self.the_one_opened_run(drive))

    def test_the_board_files_one_passed_one_failed_one_pending_and_complete(self):
        drive = self.drives["rows"]
        stored = self.stored(self.ROWS, drive)
        self.assertEqual({k: stored.get(k) for k in ("tier", "stack", "codec", "framework")},
                         {"tier": "integration", "stack": "eda", "codec": STREAM_CODEC,
                          "framework": GATE_FRAMEWORK}, f"the stored run; {stored!r}")
        self.assertEqual({k: stored.get(k) for k in ("total", "passed", "failed", "pending")},
                         {"total": 3, "passed": 1, "failed": 1, "pending": 1},
                         f"the stored counts; {stored!r}")
        event = self.board.event(stored["id"])
        self.assertIsNone(event.get("incomplete"),
                          f"a script that ended its run is filed complete; {event!r}")
        self.assertNotEqual(event.get("status"), "aborted", f"the run is filed; {event!r}")

    def test_the_failing_leaf_carries_the_scripts_detail(self):
        drive = self.drives["rows"]
        event = self.board.event(self.stored(self.ROWS, drive)["id"])
        found = {name: (status, message) for name, status, message in leaves(event.get("tree"))}
        self.assertEqual(sorted(found), ["bench", "rowA", "rowB"],
                         f"one leaf per check and skip, nothing else; {event.get('tree')!r}")
        self.assertEqual(found["rowB"], ("fail", "U4 B3 unconnected"),
                         f"the failing check's message is its detail; {found!r}")
        self.assertEqual(found["rowA"][0], "pass", f"the passing check; {found!r}")

    def test_the_envelope_lists_the_skip_with_its_reason_and_states_a_fail_verdict(self):
        drive = self.drives["rows"]
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        axi = self.the_envelope(drive)
        self.assertEqual(axi.get("skipped"), [{"test": "bench", "reason": "not populated"}],
                         f"the skip, with the reason the script gave; {drive.diag()}")
        self.assertEqual(axi.get("verdict"), "fail", f"a failed check fails the run; {drive.diag()}")
        self.assertEqual(drive.returncode, 1, drive.diag())

    def test_the_envelope_states_the_gate_helper_the_script_ran_with(self):
        drive = self.drives["rows"]
        axi = self.the_envelope(drive)
        self.assertEqual(axi.get("gateHelper"),
                         {"apiVersion": GATE_API_VERSION, "version": GATE_WHEEL_VERSION},
                         f"the installed package's API version and version; {drive.diag()}")

    def test_the_envelope_names_the_entry_its_counts_and_its_event(self):
        drive = self.drives["rows"]
        axi = self.the_envelope(drive)
        event = self.stored(self.ROWS, drive)["id"]
        self.assertEqual(axi.get("entries"),
                         [{"key": "integration/net", "verdict": "fail", "passed": 1, "failed": 1,
                           "pending": 1, "event": event}],
                         f"the entry the tier ran; {drive.diag()}")

    def test_an_interpreter_without_pytest_runs_the_script(self):
        drive = self.drives["rows"]
        probe = subprocess.run([self.python, "-c", "import pytest"], capture_output=True,
                               text=True, timeout=TIMEOUT, check=False)
        self.assertNotEqual(probe.returncode, 0, f"{self.python} cannot import pytest")
        self.the_one_opened_run(drive)
        stored = self.stored(self.ROWS, drive)
        self.assertEqual(stored.get("total"), 3,
                         f"the script ran and its three calls were filed; {stored!r}")

    def test_the_script_runs_in_its_own_directory_headless_whatever_display_the_client_had(self):
        drive = self.drives["env"]
        record = Path(self.project.path(ENV_SCRIPT)).parent / ENV_RECORD
        if not record.is_file():
            self.fail(f"the script never ran: it records {ENV_RECORD} beside itself; {drive.diag()}")
        recorded = json.loads(record.read_text(encoding="utf-8"))
        self.assertEqual(recorded["cwd"], os.path.realpath(os.path.dirname(self.project.path(ENV_SCRIPT))),
                         f"the script's working directory is its own directory; {recorded!r}")
        self.assertEqual(
            (recorded["env"]["QT_QPA_PLATFORM"], recorded["set"]["DISPLAY"],
             recorded["set"]["WAYLAND_DISPLAY"]),
            ("offscreen", False, False),
            f"Qt draws offscreen and no display reaches the script, though the client had "
            f"DISPLAY={CLIENT_DISPLAY} and WAYLAND_DISPLAY={CLIENT_WAYLAND_DISPLAY}; {recorded!r}")
        stored = self.stored(self.ENV, drive)
        self.assertEqual({k: stored.get(k) for k in ("tier", "passed", "failed")},
                         {"tier": "module", "passed": 1, "failed": 0}, f"the run; {stored!r}")


def _wait_until(predicate, proc, timeout):
    """Whether `predicate()` holds within `timeout` while `proc` still runs."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        if proc.poll() is not None:
            return False
        time.sleep(0.05)
    return False


class AGateScriptIsFiledByHowItEndedTest(_GateRunOnARealBoard):
    """Four entries, each a tier of its own: `unit/raises` (two passing
    checks, then an exception), `module/silent-fail` (no event, exit 3),
    `bdd/silent-pass` (no event, exit 0) and `e2e/held` (two passing checks,
    then held open while the client is sent SIGTERM)."""

    RAISES = "eda-gate-raises"
    SILENT_FAIL = "eda-gate-silent-fail"
    SILENT_ZERO = "eda-gate-silent-zero"
    HELD = "eda-gate-held"

    @classmethod
    def prepare(cls):
        for script, text in ((RAISING_SCRIPT, RAISING_GATE),
                             (SILENT_FAILING_SCRIPT, SILENT_FAILING_GATE),
                             (SILENT_PASSING_SCRIPT, SILENT_PASSING_GATE),
                             (HOLDING_SCRIPT, HOLDING_GATE)):
            cls.project.write(script, text)
        cls.project.declare(gate_entry("unit/raises", RAISING_SCRIPT))
        cls.project.declare(gate_entry("module/silent-fail", SILENT_FAILING_SCRIPT))
        cls.project.declare(gate_entry("bdd/silent-pass", SILENT_PASSING_SCRIPT))
        cls.project.declare(gate_entry("e2e/held", HOLDING_SCRIPT))

    @classmethod
    def drive_all(cls):
        cls.drive("raises", "unit", agent=cls.RAISES)
        cls.drive("silent-fail", "module", agent=cls.SILENT_FAIL)
        cls.drive("silent-pass", "bdd", agent=cls.SILENT_ZERO)
        cls.drives["held"] = cls.signalled("e2e", cls.HELD)

    @classmethod
    def signalled(cls, verb, agent):
        """Drive `verb` and send the client SIGTERM once the held script has
        started and the board holds both its checks."""
        cls.register(agent)
        gates = Path(cls.project.path(HOLDING_SCRIPT)).parent
        started, release = gates / "held-started", gates / "held-release"
        mark = cls.board.proxy.count()
        proc = cls.project.spawn(verb, python=cls.python, agent=agent, env=cls.client_env())
        relayed = False
        try:
            reached = _wait_until(started.exists, proc, 60)
            if reached:
                relayed = _wait_until(
                    lambda: all(f'"{name}"' in _streamed_text(cls.board.proxy.since(mark))
                                for name in ("rowA", "rowB")), proc, RELAY_WAIT)
                proc.send_signal(signal.SIGTERM)
            stdout, stderr = proc.communicate(timeout=TIMEOUT)
        finally:
            release.write_text("go", encoding="utf-8")
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
        return Drive(proc.returncode, stdout, stderr, cls.board.proxy.since(mark),
                     reached=reached, relayed=relayed)

    def test_a_script_that_raises_after_two_checks_is_filed_from_its_stream_and_fails(self):
        drive = self.drives["raises"]
        self.assert_closed_by_its_stream(drive, self.the_one_opened_run(drive))
        stored = self.stored(self.RAISES, drive)
        self.assertEqual({k: stored.get(k) for k in ("tier", "passed", "failed")},
                         {"tier": "unit", "passed": 2, "failed": 1},
                         f"both checks are filed, and the script's failed exit fails the run; "
                         f"{stored!r}")
        found = {name: status for name, status, _m in leaves(self.board.event(stored["id"]).get("tree"))}
        self.assertEqual((found.get("rowA"), found.get("rowB")), ("pass", "pass"),
                         f"the streamed checks are kept; {found!r}")
        axi = self.the_envelope(drive)
        self.assertEqual(axi.get("verdict"), "fail", drive.diag())
        self.assertNotEqual(drive.returncode, 0, drive.diag())

    def test_a_script_that_writes_no_event_and_exits_non_zero_is_filed_as_a_compile_record(self):
        drive = self.drives["silent-fail"]
        run_id = self.the_one_opened_run(drive)
        records = drive.posted(RUN_COMPILE)
        self.assertEqual(len(records), 1, f"one compile record; {drive.diag()}")
        self.assertEqual((records[0].get("format"), records[0].get("runId")), ("python", run_id),
                         f"a python-format record closing the opened run; {records[0]!r}")
        self.assertIn(SILENT_FAILING_OUTPUT, str(records[0].get("errors") or ""),
                      f"the record carries the script's output; {records[0]!r}")
        self.assertEqual(drive.posted(RUN_CLOSE), [], f"no stream close; {drive.diag()}")
        self.assertEqual(drive.aborts(), [], f"the run is filed, not aborted; {drive.diag()}")
        axi = self.the_envelope(drive)
        self.assertEqual(axi.get("verdict"), "fail", drive.diag())
        self.assertNotEqual(drive.returncode, 0, drive.diag())

    def test_a_script_that_writes_no_event_and_exits_zero_is_aborted_as_having_run_nothing(self):
        drive = self.drives["silent-pass"]
        run_id = self.the_one_opened_run(drive)
        self.assertEqual(drive.aborts(), [f"/api/v2/runs/{run_id}/abort"],
                         f"the opened run is aborted, once; {drive.diag()}")
        self.assertEqual(drive.posted(RUN_CLOSE), [], f"nothing is closed; {drive.diag()}")
        self.assertEqual(drive.posted(RUN_COMPILE), [], f"nothing is filed; {drive.diag()}")
        axi = self.the_envelope(drive)
        self.assertIs(axi.get("ok"), False, drive.diag())
        self.assertEqual(axi.get("verdict"), "fail", drive.diag())
        self.assertNotEqual(drive.returncode, 0, drive.diag())

    def test_a_sigterm_while_the_script_runs_exits_143_with_one_envelope(self):
        drive = self.drives["held"]
        self.assertTrue(drive.reached, f"the held script started; {drive.diag()}")
        self.assertEqual(drive.returncode, 128 + signal.SIGTERM, drive.diag())
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        axi = self.the_envelope(drive)
        self.assertIs(axi.get("ok"), False, drive.diag())
        self.assertEqual(axi.get("signal"), "SIGTERM", drive.diag())

    def test_a_sigterm_while_the_script_runs_aborts_the_run_keeping_its_streamed_checks(self):
        drive = self.drives["held"]
        self.assertTrue(drive.reached, f"the held script started; {drive.diag()}")
        self.assertTrue(drive.relayed,
                        f"both checks reached the open run while the script ran; {drive.diag()}")
        run_id = self.the_one_opened_run(drive)
        self.assertEqual(drive.aborts(), [f"/api/v2/runs/{run_id}/abort"],
                         f"the interrupted run is aborted, once; {drive.diag()}")
        self.assertEqual(drive.posted(RUN_CLOSE), [], f"no close follows the abort; {drive.diag()}")
        self.assertEqual(drive.posted(RUN_COMPILE), [], drive.diag())
        event = self.board.event(self.stored(self.HELD, drive)["id"])
        self.assertEqual(event.get("status"), "aborted", f"the run is aborted; {event!r}")
        self.assertEqual(sorted((name, status) for name, status, _m in leaves(event.get("tree"))),
                         [("rowA", "pass"), ("rowB", "pass")],
                         f"the aborted run keeps the checks it streamed; {event!r}")


class AGateRunStatesWhatItsStreamAndItsTimeSayTest(_GateRunOnARealBoard):
    """Three entries, each a tier of its own: `bdd/ended-empty` (a hand-written
    stream holding `run-start` and a `run-end` stating a total, no
    `test-end`, then exit 4), `unit/wait` (waits, then one passing check) and
    `module/skips` (two skips, nothing else)."""

    ENDED_EMPTY = "eda-gate-ended-empty"
    WAITS = "eda-gate-waits"
    SKIPS = "eda-gate-skips"

    @classmethod
    def prepare(cls):
        for script, text in ((ENDED_EMPTY_SCRIPT, ENDED_EMPTY_GATE),
                             (WAITING_SCRIPT, WAITING_GATE),
                             (SKIPPING_SCRIPT, SKIPPING_GATE)):
            cls.project.write(script, text)
        cls.project.declare(gate_entry("bdd/ended-empty", ENDED_EMPTY_SCRIPT))
        cls.project.declare(gate_entry("unit/wait", WAITING_SCRIPT))
        cls.project.declare(gate_entry("module/skips", SKIPPING_SCRIPT))

    @classmethod
    def drive_all(cls):
        cls.drive("ended-empty", "bdd", agent=cls.ENDED_EMPTY)
        started = time.monotonic()
        cls.drive("waits", "unit", agent=cls.WAITS)
        cls.waited_for = time.monotonic() - started
        cls.drive("skips", "module", agent=cls.SKIPS)

    def coded(self, drive, code):
        axi = self.the_envelope(drive)
        return [w for w in axi.get("warnings") or []
                if isinstance(w, dict) and w.get("code") == code]

    def test_a_run_end_with_no_test_and_a_failed_exit_writes_one_envelope(self):
        drive = self.drives["ended-empty"]
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        axi = self.the_envelope(drive)
        self.assertIs(axi.get("ok"), False, drive.diag())
        self.assertEqual(axi.get("verdict"), "fail", drive.diag())
        self.assertEqual([(row.get("key"), row.get("verdict")) for row in axi.get("entries") or []],
                         [("bdd/ended-empty", "fail")], f"the one entry, failed; {drive.diag()}")
        self.assertNotEqual(drive.returncode, 0, drive.diag())

    def test_a_run_end_with_no_test_and_a_failed_exit_is_aborted_as_having_run_nothing(self):
        drive = self.drives["ended-empty"]
        run_id = self.the_one_opened_run(drive)
        self.assertEqual(drive.aborts(), [f"/api/v2/runs/{run_id}/abort"],
                         f"the opened run is aborted, once; {drive.diag()}")
        self.assertEqual(drive.posted(RUN_CLOSE), [], f"nothing is closed; {drive.diag()}")
        self.assertEqual(drive.posted(RUN_COMPILE), [], f"nothing is filed; {drive.diag()}")
        aborted = self.coded(drive, RUN_ABORTED)
        self.assertEqual(len(aborted), 1, f"the envelope carries the abort, once; {drive.diag()}")
        self.assertIn(str(run_id), str(aborted[0].get("detail")),
                      f"the abort names the opened run; {aborted!r}")
        event = self.board.event(self.stored(self.ENDED_EMPTY, drive)["id"])
        self.assertEqual(event.get("status"), "aborted", f"the run is aborted; {event!r}")

    def test_a_unit_gate_run_that_waits_carries_the_wall_vs_cpu_warning(self):
        drive = self.drives["waits"]
        warnings = self.coded(drive, WALL_VS_CPU)
        self.assertEqual(len(warnings), 1, f"exactly one {WALL_VS_CPU} warning; {drive.diag()}")
        detail = str((warnings[0] if warnings else {}).get("detail"))
        self.assertIn("eda unit", detail, f"the warning names the stack and tier; {detail!r}")
        self.assertIn(WALL_VS_CPU_FACTOR, detail, f"the warning names the factor; {detail!r}")
        figures = _WALL_AND_CPU.search(detail)
        if figures is None:
            self.fail(f"the warning names its wall and CPU figures; {drive.diag()}")
        wall, cpu = float(figures.group(1)), float(figures.group(2))
        self.assertGreaterEqual(wall, WAIT_SECONDS, f"the wall time covers the wait; {detail!r}")
        self.assertLessEqual(wall, self.waited_for,
                             f"the wall time is no longer than the whole drive's; {detail!r}")
        self.assertLess(cpu * 2, wall, f"the CPU figure is under half the wall; {detail!r}")

    def test_the_wall_vs_cpu_warning_leaves_the_filed_run_and_its_verdict_unchanged(self):
        drive = self.drives["waits"]
        self.assert_closed_by_its_stream(drive, self.the_one_opened_run(drive))
        axi = self.the_envelope(drive)
        self.assertEqual((axi.get("ok"), axi.get("verdict"), drive.returncode), (True, "pass", 0),
                         drive.diag())

    def test_a_gate_run_of_only_skips_states_a_skip_verdict_and_tier_skipped_naming_its_entry(self):
        drive = self.drives["skips"]
        self.assert_closed_by_its_stream(drive, self.the_one_opened_run(drive))
        axi = self.the_envelope(drive)
        self.assertEqual(axi.get("verdict"), "skip", f"every call a skip; {drive.diag()}")
        skipped = self.coded(drive, TIER_SKIPPED)
        self.assertEqual(len(skipped), 1, f"exactly one {TIER_SKIPPED} warning; {drive.diag()}")
        self.assertTrue(str(skipped[0].get("detail")).startswith("module/skips:"),
                        f"the warning names the entry; {skipped!r}")
        self.assertEqual(axi.get("skipped"),
                         [{"test": "bench", "reason": "not populated"},
                          {"test": "scope", "reason": "no probe attached"}],
                         f"both skips, with their reasons; {drive.diag()}")
        self.assertEqual(drive.returncode, 0, drive.diag())


class AnInterpreterThatPrintsAtStartupIsProbedTest(_GateRunOnARealBoard):
    """`integration` over `integration/net`, a script with one passing check,
    run by an interpreter with the gate wheel installed whose startup prints
    a line on stdout ahead of anything it runs."""

    AGENT = "eda-gate-startup-printing"

    @classmethod
    def prepare(cls):
        cls.python = startup_printing_gate_python(
            cls, build_gate_wheel(scratch(cls, "eda-gate-startup-wheel-")))
        cls.project.write(MARKED_SCRIPT, MARKED_GATE)
        cls.project.declare(gate_entry("integration/net", MARKED_SCRIPT))

    @classmethod
    def drive_all(cls):
        cls.drive("startup", "integration", agent=cls.AGENT)

    def test_its_startup_line_is_not_read_as_a_missing_crucible_gate(self):
        drive = self.drives["startup"]
        self.assertTrue(Path(self.project.path(MARKED_SCRIPT)).parent.joinpath(RAN_MARKER).exists(),
                        f"the script ran; {drive.diag()}")
        self.assert_closed_by_its_stream(drive, self.the_one_opened_run(drive))
        axi = self.the_envelope(drive)
        self.assertEqual((axi.get("ok"), axi.get("verdict"), drive.returncode), (True, "pass", 0),
                         drive.diag())
        self.assertEqual(axi.get("gateHelper"),
                         {"apiVersion": GATE_API_VERSION, "version": GATE_WHEEL_VERSION},
                         f"the probe read the installed package past the startup line; "
                         f"{drive.diag()}")


class AGateScriptIsRefusedBeforeItRunsTest(unittest.TestCase):
    """`integration` over `integration/net`, a script that says it ran, each
    drive on a `RecordingBoard` of its own: an interpreter without
    `crucible-gate`, or with a stub stating `API_VERSION` 2, is refused before
    anything is posted, the help naming how to install the wheel the client's
    install holds; a board that decodes no `crucible-events` is refused
    before the run opens."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.no_gate = no_gate_python(cls)
        cls.stub = stub_gate_python(cls)
        cls.gate = gate_python(cls, build_gate_wheel(scratch(cls, "eda-gate-refusal-wheel-")))
        cls.results = {}
        # An install holding the wheel in `wheels/`, and no manifest.
        cls.wheels_install = own_install(cls, "http://127.0.0.1:9")
        cls.wheels_wheel = build_gate_wheel(install_wheel_dir(cls.wheels_install))
        # An install whose manifest lists a wheel elsewhere, beside another
        # one in `wheels/`: the manifest's is the one named.
        cls.manifest_install = own_install(cls, "http://127.0.0.1:9")
        build_gate_wheel(install_wheel_dir(cls.manifest_install), "1.1.1")
        cls.manifest_wheel = build_gate_wheel(Path(cls.manifest_install, "elsewhere"))
        write_manifest(cls.manifest_install, cls.manifest_wheel)
        # An install with neither.
        cls.bare_install = own_install(cls, "http://127.0.0.1:9")
        cls.refusal("no-gate", cls.no_gate, cls.wheels_install)
        cls.refusal("stub", cls.stub, cls.wheels_install)
        cls.refusal("manifest", cls.no_gate, cls.manifest_install)
        cls.refusal("neither", cls.no_gate, cls.bare_install)
        cls.refusal("no-stream-codec", cls.gate, cls.wheels_install,
                    board=RecordingBoard(stream_codec=False))

    @classmethod
    def refusal(cls, name, python, install, board=None):
        """Drive `integration` with `python` and `install`'s client on a
        board of its own; keep `(result, project)` as `name`."""
        board = board or RecordingBoard()
        cls.addClassCleanup(board.close)
        project = EdaProject(cls, board=board)
        project.declare_only_the_board()
        project.write(MARKED_SCRIPT, MARKED_GATE)
        project.declare(gate_entry("integration/net", MARKED_SCRIPT))
        result = project.drive("integration", python=python,
                               client=Path(install, "clients", "eda-crucible.py"))
        cls.results[name] = (result, project)

    def refused(self, name):
        """The refusal's envelope, once it is shown to have run nothing."""
        result, project = self.results[name]
        where = diagnostics(result)
        self.assertNotEqual(result.returncode, 0, f"the verb is refused; {where}")
        axi = envelope(result.stdout)
        self.assertIsNotNone(axi, f"one envelope on stdout; {where}")
        self.assertIs((axi or {}).get("ok"), False, where)
        self.assertFalse(Path(project.path(MARKED_SCRIPT)).parent.joinpath(RAN_MARKER).exists(),
                         f"the script never runs; {where}")
        return axi or {}, project, where

    def help_text(self, axi):
        steps = axi.get("help") or []
        return [steps] if isinstance(steps, str) else [str(step) for step in steps]

    def assert_install_commands(self, name, python, wheel):
        axi, project, where = self.refused(name)
        self.assertEqual(project.posts(), [], f"refused before any POST; {where}")
        help_text = " ".join(self.help_text(axi))
        self.assertIn(f"{python} -m pip install --upgrade {wheel}", help_text,
                      f"the help names pip's install of the wheel; {where}")
        self.assertIn(f"uv pip install --python {python} {wheel}", help_text,
                      f"the help names uv's install of the wheel; {where}")

    def test_an_interpreter_without_crucible_gate_is_refused_naming_the_installs_wheel(self):
        self.assert_install_commands("no-gate", self.no_gate, self.wheels_wheel)

    def test_a_crucible_gate_of_another_api_version_is_refused_the_same_way(self):
        self.assert_install_commands("stub", self.stub, self.wheels_wheel)

    def test_the_wheel_the_manifest_lists_is_the_one_named(self):
        self.assert_install_commands("manifest", self.no_gate, self.manifest_wheel)

    def test_with_no_manifest_and_no_wheel_the_help_names_crucible_axi_install_first(self):
        axi, project, where = self.refused("neither")
        self.assertEqual(project.posts(), [], f"refused before any POST; {where}")
        steps = self.help_text(axi)
        self.assertGreaterEqual(len(steps), 1, f"the refusal says what to do; {where}")
        self.assertIn("crucible-axi install", steps[0],
                      f"the first step lays the wheel down; {where}")

    def test_a_board_that_decodes_no_crucible_events_is_refused_before_the_run_opens(self):
        axi, project, where = self.refused("no-stream-codec")
        self.assertTrue(project.board.health_reads(), f"the board's health is read; {where}")
        self.assertEqual(project.run_route_posts(), [], f"no run is opened; {where}")
        self.assertIn(STREAM_CODEC, said(axi), f"the refusal names the codec; {where}")


# The shared base drives no run of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _GateRunOnARealBoard

if __name__ == "__main__":
    unittest.main()
