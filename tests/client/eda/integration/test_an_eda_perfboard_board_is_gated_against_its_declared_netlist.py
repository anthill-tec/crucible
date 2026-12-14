"""A Perfboard Studio board that declares the netlist its layout was imported
from is gated against it: the ingest checks the capture's netlist is the one
committed, and that the netlist matched the document's nets when it was
captured; a format /1 capture fails, and a gate wheel reading another
result format than the client's is refused for every perfboard board.

A board in `[[eda.perfboard.boards]]` may declare `netlist`, an existing
`.net` file. Its entry then runs `<interpreter> -m crucible_gate.perfboard
ingest --document <document> --results <results> --netlist <net>`, still
reporting seven checks:

- **a changed netlist** -- the committed `.net`'s canonical digest differs
  from the `netlist_digest` the capture recorded, or the board declares
  another netlist path than the capture recorded (one captured without a
  netlist among them) -- fails all seven as stale, each naming the netlist,
  the re-import into the document through Perfboard Studio, and the
  re-capture `python -m crucible_gate.perfboard capture <document> <results>
  --netlist <net>`. A comment-only edit of the `.net` (same circuit, same
  digest) passes all seven.
- **an import mismatch** -- the capture's `netlist_import.json` records
  `matches: false` -- fails `lvs-matches-schematic` alone, naming the nets
  that differ and the re-import; the other six pass.
- **a document that disagrees with the netlist's components** -- the real
  capture `led_board_from_netlist-results-changed-components/`, re-captured
  against `led_board-changed-circuit.net` (fresh, its net import matched)
  while the document still lacks `R2` (on no net) and holds `R1` at `1k`, not
  `2k2` -- fails `lvs-matches-schematic` alone, naming `R2`, `R1` and both
  values; the other six pass.
- **a format /1 capture** fails all seven naming the re-capture (with
  `--netlist <net>` when the board declares one).
- **a gate wheel reading another result format** -- an interpreter whose
  `crucible_gate.perfboard` reads a result format other than the client's
  (format /1, or a later one), states none, or answers the probe in a line
  that cannot be read, is refused before any post for EVERY perfboard board,
  whether or not it declares `netlist`, the help naming the wheel's pip and
  uv install lines. The stale wheel's ingest never runs, so its own advice
  ("re-capture", which cannot fix it) is never printed. The refusal does not
  claim the wheel cannot check a netlist (false for a board declaring none),
  and claims no direction between the formats: they are compared by
  equality.
- **the boundaries** -- a venv holding only the gate wheel imports nothing
  outside the standard library, and its ingest of a netlist board starts no
  `perfboard-studio-mcp` server.

The fixtures are real: `tests/fixtures/perfboard/led_board_from_netlist.perf`
(made by the real `import_netlist` of `tests/fixtures/skidl-netlists/
led_board.net`) and its two format /2 captures against the real Perfboard
Studio 0.23.0 server -- `led_board_from_netlist-results/` with `--netlist
layout/led_board.net` (`matches: true`) and
`led_board_from_netlist-results-not-reimported/` with `--netlist
layout/led_board-rewired.net` (`matches: false`: `LED_A` missing, `MID`
changed) -- see that directory's README. Each case lays the document, one
capture and its netlists into a scratch copy of `tests/fixtures/eda-project`
(`layout/...`); a fault case edits its own copy.

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess, its
interpreter a recording wrapper that logs each argv and working directory and
then `exec`s a scratch venv holding the gate wheel built from the checkout. A
run that must reach the board files to a REAL throwaway board behind a
recording proxy (`tests/client/real_board.py`); a refusal is driven against
a `RecordingBoard`. A missing `bun` or `uv` FAILS every real-board test
here, naming it. The wheels reading another format than /1 are the format /1
interpreter's scratch venv with its `perfboard.py` rewritten in place.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_perfboard_board_is_gated_against_its_declared_netlist
"""

import json
import os
import re
import shutil
import subprocess
import unittest
from pathlib import Path

from tests.client.eda_gate_interpreter import (
    build_gate_wheel,
    format_one_perfboard_gate_python,
    gate_python,
    install_wheel_dir,
    own_install,
)
from tests.client.eda_project_harness import (
    EdaProject,
    diagnostics,
    envelope,
    said,
    scratch,
)
from tests.client.eda.integration.test_an_eda_perfboard_layout_is_gated_from_its_committed_results import (
    CAPTURE_COMMAND,
    CHECKS,
    CLIENT_DISPLAY,
    CLIENT_WAYLAND_DISPLAY,
    FIXTURE_DIR,
    LAYOUT_TRAIT,
    TIER,
    Drive,
    RecordingGateInterpreter,
    leaves,
    sha256,
)
from tests.client.live_run_harness import REPO_ROOT, RecordingBoard
from tests.client.real_board import RealBoard

_MODULE = {}

#: The board made from a netlist, and its two real captures.
FROM_NETLIST_PERF = FIXTURE_DIR / "led_board_from_netlist.perf"
MATCHING_RESULTS = FIXTURE_DIR / "led_board_from_netlist-results"
NOT_REIMPORTED_RESULTS = FIXTURE_DIR / "led_board_from_netlist-results-not-reimported"
#: The real capture re-captured against changed components, never fixed.
CHANGED_COMPONENTS_RESULTS = FIXTURE_DIR / "led_board_from_netlist-results-changed-components"
#: The hand-drawn board and its capture made without a netlist.
HAND_DRAWN_PERF = FIXTURE_DIR / "led_board.perf"
HAND_DRAWN_RESULTS = FIXTURE_DIR / "led_board-results"
#: The committed SKiDL netlists: the LED board, the same circuit after a
#: comment-only edit, and the circuit rewired (a new net, a changed one).
NETLIST_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists"
LED_NET = NETLIST_FIXTURES / "led_board.net"
COMMENT_EDIT_NET = NETLIST_FIXTURES / "led_board-comment-edit.net"
REWIRED_NET = NETLIST_FIXTURES / "led_board-rewired.net"
CHANGED_CIRCUIT_NET = NETLIST_FIXTURES / "led_board-changed-circuit.net"

#: Where each scratch project holds the document, its results and its
#: netlists: the paths the captures recorded.
DOCUMENT = "layout/led_board_from_netlist.perf"
RESULTS = "layout/led_board_from_netlist-results"
NETLIST = "layout/led_board.net"
REWIRED = "layout/led_board-rewired.net"
CHANGED_CIRCUIT = "layout/led_board-changed-circuit.net"
#: The same netlist at a path no capture recorded.
MOVED_NETLIST = "layout/nets/led_board.net"
HAND_DRAWN_DOCUMENT = "layout/led_board.perf"
HAND_DRAWN_RESULTS_DIR = "layout/led_board-results"

#: The result file holding the capture's netlist comparison.
NETLIST_IMPORT_FILE = "netlist_import.json"
#: The format an older capture states.
FORMAT_ONE = "crucible-perfboard-result/1"

#: The result format the client reads, and one later than any wheel ships.
CLIENT_FORMAT = "crucible-perfboard-result/2"
LATER_FORMAT = "crucible-perfboard-result/3"
#: How the format /1 interpreter's `crucible_gate.perfboard` states its format.
FORMAT_ONE_LINE = f'RESULT_FORMAT = "{FORMAT_ONE}"\n'
#: What that module's stand-in ingest says on stderr whenever it runs.
STALE_INGEST_RAN = "the format /1 perfboard module ran"
#: A last stdout line the client's perfboard probe cannot read as its answer.
UNREADABLE_ANSWER = "an answer that is not the probe's JSON line"
#: What the old refusal said, which is false for a board declaring no netlist.
NETLIST_CLAIM = "cannot check a board's netlist"
#: Words that claim a direction between two result formats, which the client
#: compares by equality only.
DIRECTION = re.compile(r"\b(newer|older|outdated|later|earlier|upgrade|downgrade)\b",
                       re.IGNORECASE)
#: How a refusal over the result format names it.
RESULT_FORMAT_NAMED = re.compile(r"result[ _]format", re.IGNORECASE)
#: The Perfboard Studio MCP server's executable.
MCP_SERVER = "perfboard-studio-mcp"

#: What every netlist failure names: the re-import into the document.
REIMPORT = re.compile(r"re-?import", re.IGNORECASE)
#: The nets the rewired netlist changes in the document: `LED_A` is missing
#: from it, `MID` holds other pins.
DIFFERING_NETS = (re.compile(r"\bLED_A\b"), re.compile(r"\bMID\b"))


def recapture_with_netlist(net):
    """A pattern for the re-capture command naming `--netlist <net>` (the
    path relative to the project dir or absolute)."""
    return re.compile(rf"-m crucible_gate\.perfboard capture \S+ \S+.*--netlist "
                      rf"\S*{re.escape(net)}")


def board_table(document=DOCUMENT, results=RESULTS, netlist: str | None = NETLIST):
    """One `[[eda.perfboard.boards]]` table over `document` and `results`,
    declaring no height limit; `netlist` None declares no netlist."""
    lines = ["[[eda.perfboard.boards]]", f'document = "{document}"', f'results = "{results}"']
    if netlist is not None:
        lines.append(f'netlist = "{netlist}"')
    return "\n".join(lines) + "\n"


def lay_down(project, *, perf=FROM_NETLIST_PERF, document=DOCUMENT,
             results=MATCHING_RESULTS, results_dir=RESULTS, netlists=None, edit=None):
    """Copy `perf` to `document`, `results` to `results_dir` (then `edit`
    them), and each `{rel: source}` of `netlists` into `project`."""
    target = Path(project.path(document))
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(perf, target)
    copied = Path(project.path(results_dir))
    shutil.copytree(results, copied)
    if edit is not None:
        edit(copied)
    for rel, source in (netlists or {}).items():
        path = Path(project.path(rel))
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, path)


def as_format_one(results):
    """Turn a format /2 capture into the format /1 capture it would have
    been: each record states `/1` and holds no `netlist` or
    `netlist_digest`, and there is no `netlist_import.json`."""
    Path(results, NETLIST_IMPORT_FILE).unlink(missing_ok=True)
    for path in sorted(Path(results).glob("*.json")):
        record = json.loads(path.read_text(encoding="utf-8"))
        record["format"] = FORMAT_ONE
        record.pop("netlist", None)
        record.pop("netlist_digest", None)
        path.write_text(json.dumps(record, sort_keys=True, indent=2) + "\n", encoding="utf-8")


def _replaced_once(text, old, new):
    if text.count(old) != 1:
        raise RuntimeError(f"fixture broken: the format /1 perfboard module states "
                           f"{old!r} {text.count(old)} times, not once")
    return text.replace(old, new)


def reading_a_later_format(text):
    """The format /1 module made to read `LATER_FORMAT`."""
    return _replaced_once(text, FORMAT_ONE_LINE, f'RESULT_FORMAT = "{LATER_FORMAT}"\n')


def stating_no_result_format(text):
    """The format /1 module with no `RESULT_FORMAT` at all, as a
    `crucible_gate` from before it had one."""
    return _replaced_once(text, FORMAT_ONE_LINE, "")


def answering_unreadably(text):
    """The format /1 module stating the client's own format, but printing
    `UNREADABLE_ANSWER` as the interpreter exits, so the probe's last stdout
    line is not its answer."""
    return (_replaced_once(text, FORMAT_ONE_LINE, f'RESULT_FORMAT = "{CLIENT_FORMAT}"\n')
            + f"\nimport atexit\n\natexit.register(print, {UNREADABLE_ANSWER!r})\n")


def rewrite_perfboard_module(python, rewrite, states):
    """Rewrite the `crucible_gate/perfboard.py` of `python`'s scratch venv
    (a `format_one_perfboard_gate_python`) by `rewrite(text)`, dropping its
    bytecode cache, and check that importing it then prints `states` (the
    lines: its `RESULT_FORMAT`, or None, then whatever it prints on exit)."""
    def run(code):
        return subprocess.run([python, "-c", code], capture_output=True, text=True,
                              check=False, timeout=120)
    located = run("import crucible_gate.perfboard as p; print(p.__file__)")
    if located.returncode != 0:
        raise RuntimeError(f"{python} cannot locate crucible_gate.perfboard: "
                           f"{located.stderr[-1500:]!r}")
    module = Path(located.stdout.strip())
    module.write_text(rewrite(module.read_text(encoding="utf-8")), encoding="utf-8")
    shutil.rmtree(module.parent / "__pycache__", ignore_errors=True)
    read = run("import crucible_gate.perfboard as p; print(getattr(p, 'RESULT_FORMAT', None))")
    if read.returncode != 0 or read.stdout.splitlines() != states:
        raise RuntimeError(f"fixture broken: the rewritten {module} prints "
                           f"{read.stdout.splitlines()!r} ({read.stderr[-500:]!r}), not {states!r}")


def setUpModule():
    bun = shutil.which("bun")
    if bun is None:
        _MODULE["gap"] = "bun is not on PATH: these runs file to a real board"
        return
    if shutil.which("uv") is None:
        _MODULE["gap"] = "uv is not on PATH: the gate wheel is installed through it"
        return
    _MODULE["board"] = RealBoard(bun, "eda-perfboard-netlists", proxy=True)


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()


class _NetlistBoardRunOnARealBoard(unittest.TestCase):
    """One interpreter with the gate wheel installed per class, on the
    module's real board; each case is a scratch project of its own declaring
    only its one board, driven once with `module` in `drive_all`."""

    maxDiff = 8000
    PREFIX = "eda-netlist"

    @classmethod
    def setUpClass(cls):
        cls.gap = _MODULE.get("gap")
        if cls.gap:
            return
        cls.board = _MODULE["board"]
        cls.gate = gate_python(cls, build_gate_wheel(scratch(cls, "eda-netlist-wheel-")))
        cls.drives = {}
        cls.drive_all()

    @classmethod
    def drive_all(cls):
        """Drive this class's cases, each kept in `cls.drives`."""

    @classmethod
    def drive(cls, name, *, table=None, **laid):
        """Lay a project down for case `name` (`lay_down(**laid)`), declare
        `table` (the default board over the matching capture and
        `layout/led_board.net`), register its agent and drive `module` once
        with a recording interpreter."""
        agent = f"{cls.PREFIX}-{name}"
        project = EdaProject(cls, board=cls.board, project_key=cls.board.key)
        project.declare_only_the_board()
        laid.setdefault("netlists", {NETLIST: LED_NET})
        lay_down(project, **laid)
        project.declare(f"{LAYOUT_TRAIT}\n{table or board_table()}")
        interpreter = RecordingGateInterpreter(
            Path(scratch(cls, "eda-netlist-python-"), "bin", "python"), cls.gate)
        registered = project.drive("register", "--role", "report", agent=agent)
        if registered.returncode != 0:
            raise RuntimeError(f"register {agent}: {diagnostics(registered)}")
        mark = cls.board.proxy.count()
        result = project.drive(TIER, agent=agent, python=interpreter.path,
                               env=project.env(DISPLAY=CLIENT_DISPLAY,
                                               WAYLAND_DISPLAY=CLIENT_WAYLAND_DISPLAY))
        cls.drives[name] = Drive(agent, result, cls.board.proxy.since(mark), project,
                                 interpreter)
        return cls.drives[name]

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    # ── readers ────────────────────────────────────────────────────────────
    def stored(self, drive):
        """The one run the drive's agent filed, as the board's list holds it."""
        events = self.board.test_events(drive.agent)
        self.assertEqual(len(events), 1,
                         f"one run is stored for {drive.agent}; {events!r} {drive.diag()}")
        return events[0]

    def checks(self, drive):
        """`{check: (status, message)}` of the stored run: exactly the seven
        checks, each once."""
        event = self.board.event(self.stored(drive)["id"])
        found = leaves(event.get("tree"))
        self.assertEqual(sorted(name for name, *_ in found), sorted(CHECKS),
                         f"one leaf per check, nothing else; {event.get('tree')!r} {drive.diag()}")
        return {name: (status, message or "") for name, status, message, _steps in found}

    def assert_verdict(self, drive, verdict, exit_code):
        self.assertEqual(len(drive.envelope_lines()), 1, f"one envelope; {drive.diag()}")
        axi = drive.axi
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {drive.diag()}")
        self.assertEqual(axi.get("verdict"), verdict, drive.diag())
        self.assertEqual(drive.returncode, exit_code, drive.diag())
        return axi

    def assert_passes_all_seven(self, drive):
        found = self.checks(drive)
        self.assertEqual({n: status for n, (status, _m) in found.items()},
                         dict.fromkeys(CHECKS, "pass"), f"every check passes; {found!r}")
        stored = self.stored(drive)
        self.assertEqual({k: stored.get(k) for k in ("total", "passed", "failed", "pending")},
                         {"total": 7, "passed": 7, "failed": 0, "pending": 0},
                         f"the stored counts; {stored!r}")
        self.assert_verdict(drive, "pass", 0)

    def assert_fails_alone(self, drive, failing, *offenders):
        """The run fails exactly the checks in `failing`, each message naming
        every offender (a string, or a pattern searched for); the rest pass,
        none is pending, the verdict is `fail` and the client exits 1."""
        found = self.checks(drive)
        self.assertEqual({n for n, (status, _m) in found.items() if status == "fail"},
                         set(failing), f"the failing checks; {found!r}")
        self.assertEqual({n for n, (status, _m) in found.items() if status == "pass"},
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

    def the_netlist_argument(self, drive):
        """The one ingest call's `--netlist` value, resolved against the
        directory the ingest ran in."""
        calls = drive.interpreter.ingest_calls()
        self.assertEqual(len(calls), 1, f"the ingest is spawned once; {drive.diag()}")
        argv = calls[0]["argv"]
        self.assertEqual(argv.count("--netlist"), 1, f"one --netlist; {argv!r}")
        at = argv.index("--netlist")
        self.assertLess(at + 1, len(argv), f"--netlist takes a value; {argv!r}")
        return os.path.realpath(os.path.join(calls[0]["cwd"], argv[at + 1]))


class AChangedNetlistFailsEverySevenChecksAsStaleTest(_NetlistBoardRunOnARealBoard):
    """`module` over the matching capture with the board's netlist as
    captured, rewritten with another circuit, rewritten with only a comment
    moved, declared at another path, and declared over a capture made
    without a netlist."""

    PREFIX = "eda-netlist-fresh"

    @classmethod
    def drive_all(cls):
        cls.drive("as-captured")
        cls.drive("rewired", netlists={NETLIST: REWIRED_NET})
        cls.drive("comment-edit", netlists={NETLIST: COMMENT_EDIT_NET})
        cls.drive("moved", netlists={MOVED_NETLIST: LED_NET},
                  table=board_table(netlist=MOVED_NETLIST))
        cls.drive("captured-without-netlist", perf=HAND_DRAWN_PERF,
                  document=HAND_DRAWN_DOCUMENT, results=HAND_DRAWN_RESULTS,
                  results_dir=HAND_DRAWN_RESULTS_DIR,
                  table=board_table(HAND_DRAWN_DOCUMENT, HAND_DRAWN_RESULTS_DIR))

    def test_the_netlist_as_captured_passes_all_seven_checks(self):
        self.assert_passes_all_seven(self.drives["as-captured"])

    def test_the_ingest_is_handed_the_boards_netlist(self):
        drive = self.drives["as-captured"]
        self.assertEqual(self.the_netlist_argument(drive),
                         os.path.realpath(drive.project.path(NETLIST)))

    def test_a_netlist_holding_another_circuit_fails_all_seven_naming_both_fixes(self):
        self.assertNotEqual(sha256(LED_NET), sha256(REWIRED_NET), "the netlist was rewritten")
        self.assert_fails_alone(self.drives["rewired"], set(CHECKS), NETLIST, REIMPORT,
                                "Perfboard Studio", recapture_with_netlist(NETLIST))

    def test_a_comment_only_edit_of_the_netlist_passes_all_seven_checks(self):
        self.assertNotEqual(sha256(LED_NET), sha256(COMMENT_EDIT_NET),
                            "the comment-edited netlist's bytes differ")
        self.assert_passes_all_seven(self.drives["comment-edit"])

    def test_a_netlist_declared_at_another_path_than_captured_fails_all_seven(self):
        self.assert_fails_alone(self.drives["moved"], set(CHECKS), MOVED_NETLIST, REIMPORT,
                                recapture_with_netlist(MOVED_NETLIST))

    def test_a_netlist_declared_over_a_capture_made_without_one_fails_all_seven(self):
        self.assert_fails_alone(self.drives["captured-without-netlist"], set(CHECKS), NETLIST,
                                REIMPORT, recapture_with_netlist(NETLIST))


class ANetlistTheDocumentWasNotReimportedFromFailsLvsAloneTest(_NetlistBoardRunOnARealBoard):
    """`module` over the real capture whose netlist changed without a
    re-import, the board declaring that netlist as captured."""

    PREFIX = "eda-netlist-import"

    @classmethod
    def drive_all(cls):
        cls.drive("not-reimported", results=NOT_REIMPORTED_RESULTS,
                  netlists={REWIRED: REWIRED_NET}, table=board_table(netlist=REWIRED))

    def test_the_capture_recorded_the_mismatch(self):
        record = json.loads(Path(NOT_REIMPORTED_RESULTS, NETLIST_IMPORT_FILE)
                            .read_text(encoding="utf-8"))
        self.assertEqual(record["result"], {"matches": False, "missing": ["LED_A"],
                                            "extra": [], "changed": ["MID"]})
        self.assertEqual(record["netlist"], REWIRED)

    def test_lvs_matches_schematic_fails_alone_naming_the_differing_nets_and_the_reimport(self):
        self.assert_fails_alone(self.drives["not-reimported"], {"lvs-matches-schematic"},
                                *DIFFERING_NETS, REIMPORT)


class ABoardReCapturedButNeverFixedFailsLvsNamingItsPartsTest(_NetlistBoardRunOnARealBoard):
    """`module` over the real capture re-captured against changed
    components, the board declaring that netlist as captured: fresh, its net
    import matched, every check passing before the gate compares parts."""

    PREFIX = "eda-netlist-components"

    @classmethod
    def drive_all(cls):
        cls.drive("changed-components", results=CHANGED_COMPONENTS_RESULTS,
                  netlists={CHANGED_CIRCUIT: CHANGED_CIRCUIT_NET},
                  table=board_table(netlist=CHANGED_CIRCUIT))

    def test_the_capture_is_fresh_and_its_net_import_matched(self):
        record = json.loads(Path(CHANGED_COMPONENTS_RESULTS, NETLIST_IMPORT_FILE)
                            .read_text(encoding="utf-8"))
        self.assertEqual(record["result"], {"matches": True, "missing": [], "extra": [],
                                            "changed": []})
        self.assertEqual(record["netlist"], CHANGED_CIRCUIT)

    def test_lvs_matches_schematic_fails_alone_naming_the_missing_part_and_the_differing_value(self):
        self.assert_fails_alone(self.drives["changed-components"], {"lvs-matches-schematic"},
                                re.compile(r"\bR2\b"), re.compile(r"\bR1\b"),
                                re.compile(r"\b1k\b"), re.compile(r"\b2k2\b"))


class AFormatOneCaptureFailsEverySevenChecksTest(_NetlistBoardRunOnARealBoard):
    """`module` over the matching capture turned into format /1, the board
    declaring its netlist, and declaring none."""

    PREFIX = "eda-netlist-format"

    @classmethod
    def drive_all(cls):
        cls.drive("with-netlist", edit=as_format_one)
        cls.drive("without-netlist", edit=as_format_one, table=board_table(netlist=None))

    def test_with_a_netlist_declared_all_seven_fail_naming_the_recapture_with_it(self):
        self.assert_fails_alone(self.drives["with-netlist"], set(CHECKS),
                                recapture_with_netlist(NETLIST))

    def test_without_a_netlist_all_seven_fail_naming_the_recapture(self):
        drive = self.drives["without-netlist"]
        self.assert_fails_alone(drive, set(CHECKS), CAPTURE_COMMAND)
        for name, (_status, message) in self.checks(drive).items():
            with self.subTest(check=name):
                self.assertNotIn("--netlist", message,
                                 "a board without a netlist is re-captured without one")


class _AFormatOneGateWheel(unittest.TestCase):
    """`module` with an interpreter whose `crucible_gate` speaks this
    client's API version and whose `crucible_gate.perfboard` reads only
    format /1, on a `RecordingBoard` of its own, through an install holding
    the gate wheel in `wheels/`; the board is declared by `TABLE`. With
    `PERFBOARD`, the venv's `crucible_gate.perfboard` is rewritten by it
    (`rewrite_perfboard_module`, then printing `STATES`); with `EDIT`, the
    laid-down capture is edited by it."""

    maxDiff = 8000
    TABLE = ""
    PERFBOARD = None
    STATES = None
    EDIT = None

    @classmethod
    def setUpClass(cls):
        cls.python = format_one_perfboard_gate_python(cls)
        if cls.PERFBOARD is not None:
            rewrite_perfboard_module(cls.python, cls.PERFBOARD, cls.STATES)
        cls.interpreter = RecordingGateInterpreter(
            Path(scratch(cls, "eda-format-one-python-"), "bin", "python"), cls.python)
        cls.install = own_install(cls, "http://127.0.0.1:9")
        cls.wheel = build_gate_wheel(install_wheel_dir(cls.install))
        board = RecordingBoard()
        cls.addClassCleanup(board.close)
        cls.project = EdaProject(cls, board=board)
        cls.project.declare_only_the_board()
        lay_down(cls.project, netlists={NETLIST: LED_NET}, edit=cls.EDIT)
        cls.project.declare(f"{LAYOUT_TRAIT}\n{cls.TABLE}")
        cls.result = cls.project.drive(TIER, python=cls.interpreter.path,
                                       client=Path(cls.install, "clients", "eda-crucible.py"))


class AFormatOneGateWheelIsRefusedForABoardWithANetlistTest(_AFormatOneGateWheel):

    TABLE = board_table()

    def refused(self):
        where = diagnostics(self.result)
        self.assertNotEqual(self.result.returncode, 0, f"the verb is refused; {where}")
        axi = envelope(self.result.stdout)
        self.assertIsNotNone(axi, f"one envelope on stdout; {where}")
        self.assertIs((axi or {}).get("ok"), False, where)
        return axi or {}, where

    def test_it_is_refused_before_any_post_the_help_naming_the_wheels_upgrade(self):
        axi, where = self.refused()
        self.assertEqual(self.project.posts(), [], f"refused before any POST; {where}")
        self.assertEqual(self.interpreter.ingest_calls(), [], f"the ingest never runs; {where}")
        steps = axi.get("help") or []
        help_text = " ".join([steps] if isinstance(steps, str) else [str(s) for s in steps])
        self.assertIn(f"{self.interpreter.path} -m pip install --upgrade {self.wheel}", help_text,
                      f"the help names pip's upgrade of the wheel; {where}")
        self.assertIn(f"uv pip install --python {self.interpreter.path} {self.wheel}", help_text,
                      f"the help names uv's install of the wheel; {where}")

    def test_the_refusal_names_the_module_that_reads_an_older_format(self):
        axi, where = self.refused()
        self.assertIn("crucible_gate.perfboard", said(axi),
                      f"the refusal names crucible_gate.perfboard; {where}")


class _AWheelTheClientCannotReadIsRefusedForABoardWithoutANetlist(_AFormatOneGateWheel):
    """The board declares NO netlist: a wheel whose result format is not the
    client's is refused all the same, before any POST, and its ingest never
    runs. Only the client's probes run, so the gate starts no capture and no
    MCP server."""

    TABLE = board_table(netlist=None)

    def refused(self):
        where = diagnostics(self.result)
        self.assertNotEqual(self.result.returncode, 0, f"the verb is refused; {where}")
        axi = envelope(self.result.stdout)
        self.assertIsNotNone(axi, f"one envelope on stdout; {where}")
        self.assertIs((axi or {}).get("ok"), False, where)
        return axi or {}, where

    def error(self):
        """The refusal's error, which must be the perfboard probe's: a
        wording check never passes on a run that was not refused by it."""
        axi, where = self.refused()
        error = str(axi.get("error") or "")
        self.assertIn("crucible_gate.perfboard", error,
                      f"refused by the perfboard probe; {where}")
        return error, where

    def test_it_is_refused_before_any_post(self):
        _axi, where = self.refused()
        self.assertEqual(self.project.posts(), [], f"refused before any POST; {where}")

    def test_the_stale_ingest_never_runs_so_nothing_it_says_is_printed(self):
        where = diagnostics(self.result)
        self.assertEqual(self.interpreter.ingest_calls(), [], f"the ingest never runs; {where}")
        self.assertNotIn(STALE_INGEST_RAN, self.result.stdout + self.result.stderr,
                         f"nothing the stale wheel's ingest says reaches the user; {where}")

    def test_only_the_probes_run_so_the_gate_starts_no_capture_and_no_mcp_server(self):
        where = diagnostics(self.result)
        calls = self.interpreter.calls()
        self.assertGreaterEqual(len(calls), 1, f"the perfboard probe ran; {where}")
        self.assertLessEqual(len(calls), 2, f"the gate and perfboard probes, nothing more; "
                                            f"{calls!r} {where}")
        for call in calls:
            with self.subTest(argv=call["argv"][:2]):
                self.assertEqual(call["argv"][:1], ["-c"],
                                 f"every interpreter call is a `-c` probe; {call!r}")

    def test_the_help_names_pips_upgrade_and_uvs_install_of_the_clients_wheel(self):
        axi, where = self.refused()
        steps = axi.get("help") or []
        help_text = " ".join([steps] if isinstance(steps, str) else [str(s) for s in steps])
        self.assertIn(f"{self.interpreter.path} -m pip install --upgrade {self.wheel}", help_text,
                      f"the help names pip's upgrade of the wheel; {where}")
        self.assertIn(f"uv pip install --python {self.interpreter.path} {self.wheel}", help_text,
                      f"the help names uv's install of the wheel; {where}")

    def test_the_refusal_names_crucible_gate_perfboard_and_that_nothing_was_run(self):
        error, where = self.error()
        self.assertIn("nothing was run", error, where)

    def test_the_refusal_does_not_say_the_wheel_cannot_check_a_netlist(self):
        _error, where = self.error()
        axi = envelope(self.result.stdout)
        self.assertNotIn(NETLIST_CLAIM, said(axi),
                         f"false for a board declaring no netlist; {where}")
        self.assertNotIn(NETLIST_CLAIM, self.result.stderr, where)


class _AWheelReadingAnotherFormatIsRefusedForABoardWithoutANetlist(
        _AWheelTheClientCannotReadIsRefusedForABoardWithoutANetlist):
    """The wheel states a result format, `READS`, other than the client's."""

    READS = FORMAT_ONE

    def test_the_refusal_names_the_result_format_the_wheel_reads(self):
        error, where = self.error()
        self.assertIn(self.READS, error, f"the refusal names {self.READS}; {where}")

    def test_the_refusal_claims_no_direction_between_the_formats(self):
        error, where = self.error()
        self.assertIsNone(DIRECTION.search(error),
                          f"formats are compared by equality: no newer/older/later/upgrade "
                          f"wording in the refusal; {where}")


class AFormatOneGateWheelIsRefusedBeforeAnyPostForABoardWithoutANetlistTest(
        _AWheelReadingAnotherFormatIsRefusedForABoardWithoutANetlist):
    """A format /1 wheel over the committed format /2 capture: the stale
    wheel's ingest would have said "re-capture", which cannot fix it."""


class AFormatOneGateWheelIsRefusedForABoardWithoutANetlistOverAFormatOneCaptureTest(
        _AWheelReadingAnotherFormatIsRefusedForABoardWithoutANetlist):
    """A format /1 wheel over the capture turned into format /1: a pairing
    that would have passed, refused all the same."""

    EDIT = staticmethod(as_format_one)

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        states = {json.loads(path.read_text(encoding="utf-8")).get("format")
                  for path in Path(cls.project.path(RESULTS)).glob("*.json")}
        if states != {FORMAT_ONE}:
            raise RuntimeError(f"fixture broken: the laid-down capture states {states!r}, "
                               f"not only {FORMAT_ONE!r}")


class AGateWheelReadingALaterFormatIsRefusedForABoardWithoutANetlistTest(
        _AWheelReadingAnotherFormatIsRefusedForABoardWithoutANetlist):
    """A wheel reading a format LATER than the client's, over the committed
    format /2 capture: refused the same way, with no direction claimed."""

    PERFBOARD = staticmethod(reading_a_later_format)
    STATES = [LATER_FORMAT]
    READS = LATER_FORMAT


class AGateWheelStatingNoResultFormatIsRefusedForABoardWithoutANetlistTest(
        _AWheelTheClientCannotReadIsRefusedForABoardWithoutANetlist):
    """A wheel whose `crucible_gate.perfboard` states no `RESULT_FORMAT`."""

    PERFBOARD = staticmethod(stating_no_result_format)
    STATES = ["None"]

    def test_the_refusal_names_the_result_format_it_could_not_read(self):
        error, where = self.error()
        self.assertRegex(error, RESULT_FORMAT_NAMED,
                         f"the refusal names the unstated result format; {where}")


class AProbeAnswerThatCannotBeReadIsRefusedForABoardWithoutANetlistTest(
        _AWheelTheClientCannotReadIsRefusedForABoardWithoutANetlist):
    """A wheel stating the client's own format whose probe answer is not the
    last stdout line: the answer cannot be read, so the format is unknown."""

    PERFBOARD = staticmethod(answering_unreadably)
    STATES = [CLIENT_FORMAT, UNREADABLE_ANSWER]

    def test_the_refusal_names_the_result_format_it_could_not_read(self):
        error, where = self.error()
        self.assertRegex(error, RESULT_FORMAT_NAMED,
                         f"the refusal names the unread result format; {where}")


class _ScratchProject:
    """A bare project dir for `lay_down`."""

    def __init__(self, root):
        self.root = root

    def path(self, rel):
        return os.path.join(self.root, rel)


_RECORDING_SERVER = """#!/bin/sh
echo "$0 $*" >> {marker}
exit 1
"""


class TheGateKeepsToItsBoundariesTest(unittest.TestCase):
    """A venv built `--without-pip` holding only the gate wheel (`uv pip
    install --no-deps`), its ingest run over a netlist board in a scratch
    project with a recording `perfboard-studio-mcp` (it logs its start and
    exits; it is no server) both beside its interpreter and first on PATH."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        cls.gap = None if shutil.which("uv") else "uv is not on PATH: the gate wheel is installed through it"
        if cls.gap:
            return
        cls.python = gate_python(cls, build_gate_wheel(scratch(cls, "eda-boundary-wheel-")))
        servers = scratch(cls, "eda-boundary-server-")
        cls.marker = Path(servers, "started.log")
        for where in (servers, os.path.dirname(cls.python)):
            server = Path(where, MCP_SERVER)
            server.write_text(_RECORDING_SERVER.format(marker=cls.marker), encoding="utf-8")
            os.chmod(server, 0o700)
        root = scratch(cls, "eda-boundary-project-")
        lay_down(_ScratchProject(root), netlists={NETLIST: LED_NET})
        env = {name: value for name, value in os.environ.items()
               if name not in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV", "CRUCIBLE_STREAM")}
        env["PATH"] = os.pathsep.join([servers, env.get("PATH", "")])
        cls.ingest = subprocess.run(
            [cls.python, "-m", "crucible_gate.perfboard", "ingest", "--document", DOCUMENT,
             "--results", RESULTS, "--netlist", NETLIST],
            cwd=root, env=env, capture_output=True, text=True, check=False, timeout=300)
        cls.imports = subprocess.run(
            [cls.python, "-c",
             "import json, sys\n"
             "before = set(sys.modules)\n"
             "import crucible_gate, crucible_gate.perfboard\n"
             "loaded = {name.split('.')[0] for name in set(sys.modules) - before}\n"
             "print(json.dumps(sorted(loaded - set(sys.stdlib_module_names))))"],
            cwd=root, env=env, capture_output=True, text=True, check=False, timeout=120)

    def setUp(self):
        if self.gap:
            self.fail(f"missing toolchain: {self.gap}")

    def test_the_ingest_of_a_netlist_board_passes_all_seven_and_starts_no_mcp_server(self):
        where = f"exit={self.ingest.returncode} stdout={self.ingest.stdout[-2000:]!r} " \
                f"stderr={self.ingest.stderr[-2000:]!r}"
        self.assertEqual(self.ingest.returncode, 0, where)
        passed = [line.split()[1] for line in self.ingest.stdout.splitlines()
                  if line.startswith("PASS ")]
        self.assertEqual(sorted(passed), sorted(CHECKS), f"each check passes once; {where}")
        self.assertFalse(self.marker.exists(),
                         f"no {MCP_SERVER} was started: "
                         f"{self.marker.read_text() if self.marker.exists() else ''!r}")

    def test_the_gate_package_imports_nothing_outside_the_standard_library(self):
        where = f"exit={self.imports.returncode} stderr={self.imports.stderr[-2000:]!r}"
        self.assertEqual(self.imports.returncode, 0, where)
        lines = self.imports.stdout.splitlines()
        self.assertEqual(json.loads(lines[-1]) if lines else None, ["crucible_gate"],
                         f"only crucible_gate itself is loaded beside the standard library; "
                         f"{where}")


# The shared bases drive no run of their own: out of the module's namespace,
# so unittest's loader collects only the concrete classes above.
del _NetlistBoardRunOnARealBoard
del _AFormatOneGateWheel
del _AWheelTheClientCannotReadIsRefusedForABoardWithoutANetlist
del _AWheelReadingAnotherFormatIsRefusedForABoardWithoutANetlist

if __name__ == "__main__":
    unittest.main()
