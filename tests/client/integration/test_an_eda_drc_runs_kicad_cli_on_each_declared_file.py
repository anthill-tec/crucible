"""An eda project's `drc` runs kicad-cli on each KiCad file it declares and
files what fails.

A project whose `[eda.traits]` maps `drc = "kicad"` names its boards in
`[eda.kicad] pcb` and its schematics in `[eda.kicad] sch`. `drc` runs, in
declared order, every pcb file then every sch file:

    kicad-cli pcb drc --format json --severity-error --exit-code-violations
        -o <reports>/<i>-<stem>.drc.json <pcb>
    kicad-cli sch erc --format json --severity-error --exit-code-violations
        -o <reports>/<i>-<stem>.erc.json <sch>

`<i>` is the file's 1-based place in its list; `<reports>` is
`test-reports/<agent>` in the project dir, or `test-reports` without
`--agent`. Each run happens in the project dir (inside the hermetic wrap
under `--hermetic`), and every declared file runs even after one fails.
kicad-cli's exit decides: 0 passes; 5 fails, and with `--agent` the report's
text is filed untouched as one compile run of format `kicad` whose `source`
is the declared path; any other exit, or an exit 5 that left no report,
fails and is filed as one `kicad` compile run whose text is the line
`kicad-cli <pcb drc|sch erc> exited <n> on <path> (error)` followed by the
captured output with its wx `Debug:` lines dropped. A clean `drc` files
nothing; without `--agent` nothing is filed. The envelope carries
`drc: [{file, command, exit}]` and is `ok: false` when any file failed.

`kicad-cli` is found on the `PATH` every eda child gets: the declared
interpreter's venv `bin/` first, when it sits in a venv, then the client's
`PATH`. A missing `kicad-cli` is refused before anything is posted, naming
it. `drc` spawns no interpreter, so it runs with none declared. Without the
`drc` capability an explicit `drc` is refused, `ok: false` and before any
POST, naming `[eda.traits] drc`.

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project` that declares only its board,
against a `RecordingBoard`. kicad-cli is a STUB (`tests/client/kicad_cli_stub.py`)
replaying the committed kicad-cli 10.0.8 captures of `tests/fixtures/kicad/`
and recording its argv, working directory and environment. The client's
`PATH` holds the stub's directory and a directory of links to the few tools
the client itself may call (never the system's own kicad-cli); the hermetic
drive keeps the suite's `PATH` behind the stub, for the wrap's own tools.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.integration.test_an_eda_drc_runs_kicad_cli_on_each_declared_file
"""

import json
import os
import shutil
import unittest
from pathlib import Path
from urllib.parse import urlparse

from tests.client.eda_project_harness import (
    AGENT,
    PROJECT_KEY,
    EdaProject,
    diagnostics,
    envelope,
    real_dir,
    said,
    scratch,
    skidl_tables,
)
from tests.client.kicad_cli_stub import (
    ARDUINO_PCB_DRC,
    ARDUINO_SCH_ERC,
    EUROCARD_PCB_DRC,
    EUROCARD_SCH_ERC,
    KicadCliStub,
    capture_text,
    debug_lines,
    reported,
    unreported,
)

VERB = "drc"
RUN_COMPILE = "/api/v2/runs/compile"
KICAD_FORMAT = "kicad"
#: The declared KiCad files, relative to the project dir.
PCB = "pcb/controller.kicad_pcb"
SCH = "pcb/controller.kicad_sch"
#: Two boards sharing a stem, each in a directory of its own.
TOP_PCB = "boards/top/main.kicad_pcb"
BOTTOM_PCB = "boards/bottom/main.kicad_pcb"
#: The commands the envelope names.
PCB_DRC = "pcb drc"
SCH_ERC = "sch erc"
#: The severity flags kicad-cli takes other than the project's policy.
OTHER_SEVERITIES = ("--severity-all", "--severity-warning", "--severity-exclusions")
#: The `DOCKER_HOST` every hermetic run's child is handed.
HERMETIC_DOCKER_HOST = "unix:///nonexistent"
HERMETIC = "--hermetic"
#: The tools the client itself may call, linked into the client's PATH.
CLIENT_TOOLS = ("git",)
#: kicad-cli's own `Found …` lines, printed after its Debug lines.
PCB_SUMMARY = "Found 0 violations\nFound 8 unconnected items\n"
SCH_SUMMARY = "Found 4 violations\n"
EMPTY_SUMMARY = "Found 0 violations\nFound 0 unconnected items\n"
#: A line of kicad-cli's own output holding `Debug:` past its start: not a
#: wx debug line, so it is filed.
MID_LINE_DEBUG = "Failed to load the footprint library nicknamed Debug: it is not in the table"
#: Where the first declared board's report is written, in the agent's reports.
PCB_REPORT = "1-controller.drc.json"
#: A KiCad file's body: the stub never reads it.
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'


def kicad_tables(pcb=(), sch=()):
    """The TOML that maps `drc = "kicad"` and names `pcb` and `sch`, each as
    declared, in `[eda.kicad]` (a list left empty is not written)."""
    lines = ['[eda.traits]\ndrc = "kicad"\n', "[eda.kicad]"]
    if pcb:
        lines.append(f"pcb = [{', '.join(json.dumps(p) for p in pcb)}]")
    if sch:
        lines.append(f"sch = [{', '.join(json.dumps(s) for s in sch)}]")
    return "\n".join(lines) + "\n"


def entries(drc):
    """`drc[]`, each entry cut to the three fields the contract names."""
    return [{k: (e or {}).get(k) for k in ("file", "command", "exit")} for e in drc or []]


class _DrcOnAProject(unittest.TestCase):
    """One scratch copy declaring only its board, per test, a directory of
    the client's own tools, and the readers every case shares."""

    maxDiff = 8000

    def setUp(self):
        self.project = EdaProject(self)
        self.project.declare_only_the_board()
        self.tools = scratch(self, "eda-drc-tools-")
        self.client_bin = os.path.join(self.tools, "client-bin")
        os.makedirs(self.client_bin)
        for tool in CLIENT_TOOLS:
            found = shutil.which(tool)
            if found is not None:
                os.symlink(found, os.path.join(self.client_bin, tool))

    # ── the project ────────────────────────────────────────────────────────
    def kicad_file(self, rel):
        """Write the KiCad file at `rel` and answer its real path."""
        return real_dir(self.project.write(rel, _KICAD_TEXT))

    def declare_kicad(self, pcb=(), sch=()):
        """Write each file and map `drc = "kicad"` naming them."""
        for rel in (*pcb, *sch):
            self.kicad_file(rel)
        self.project.declare(kicad_tables(pcb, sch))

    def stub(self, plans, directory=None):
        """A stub kicad-cli in `directory` (default: one of its own outside
        the copy) replaying `plans`: `{declared path: Replay}`."""
        return KicadCliStub(directory or os.path.join(self.tools, "kicad-bin"),
                            {self.project.path(rel): replay for rel, replay in plans.items()})

    def reports_dir(self, agent=AGENT):
        base = os.path.join(real_dir(self.project.dir), "test-reports")
        return os.path.join(base, agent) if agent else base

    # ── the drive ──────────────────────────────────────────────────────────
    def drc(self, *argv, stub=None, agent=AGENT, path=None, env=None):
        """Drive `drc` once with `argv` under `agent` (no `--agent` at all
        when empty), the client's PATH `path` (default: the stub's directory,
        then the client's own tools); answers `(result, the POSTs it sent)`."""
        if path is None:
            path = os.pathsep.join([*([stub.dir] if stub is not None else []), self.client_bin])
        env = dict(env if env is not None else self.project.env())
        env["PATH"] = path
        mark = len(self.project.posts())
        result = self.project.drive(VERB, *argv, agent=agent, env=env)
        return result, self.project.posts()[mark:]

    # ── the readers ────────────────────────────────────────────────────────
    def the_envelope(self, result):
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        self.assertEqual(axi.get("verb"), VERB, diagnostics(result))
        return axi

    def the_drc(self, result):
        drc = self.the_envelope(result).get("drc")
        self.assertIsInstance(drc, list,
                              f"the envelope carries drc[] as a list; {diagnostics(result)}")
        return drc

    def assert_failed(self, result):
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), False, f"a failing drc is ok: false; {diagnostics(result)}")
        self.assertNotEqual(result.returncode, 0, f"a failing drc exits non-zero; {diagnostics(result)}")

    def assert_passed(self, result):
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), True, f"a clean drc is ok: true; {diagnostics(result)}")
        self.assertEqual(result.returncode, 0, f"a clean drc exits 0; {diagnostics(result)}")

    @staticmethod
    def compiles(posts):
        return [body or {} for path, body in posts if path == RUN_COMPILE]

    @staticmethod
    def run_routes(posts):
        return [(path, body) for path, body in posts if path.startswith("/api/v2/runs")]

    def assert_filed_nothing(self, result, posts):
        self.assertEqual(self.run_routes(posts), [],
                         f"no run is opened or filed; {diagnostics(result)}")

    def assert_filed_only_compiles(self, result, posts, count):
        """Exactly `count` compile runs are filed, and nothing else on the
        run routes; answers their bodies."""
        filed = self.compiles(posts)
        self.assertEqual(len(filed), count, f"{count} compile run(s) filed; {diagnostics(result)}")
        others = [path for path, _b in self.run_routes(posts) if path != RUN_COMPILE]
        self.assertEqual(others, [], f"nothing but the compile run is filed; {diagnostics(result)}")
        return filed

    def assert_kicad_filing(self, body, source):
        """`body` is a `kicad` compile run under the agent and the project,
        its `source` the declared path."""
        self.assertEqual({k: body.get(k) for k in ("format", "agentId", "projectKey", "source")},
                         {"format": KICAD_FORMAT, "agentId": AGENT,
                          "projectKey": PROJECT_KEY, "source": source},
                         f"a kicad compile run under the declared path; {body!r}")

    def assert_report_filed_untouched(self, result, posts, source, capture):
        """One `kicad` compile run is filed, carrying the report kicad-cli
        wrote, byte for byte, under the declared path."""
        (body,) = self.assert_filed_only_compiles(result, posts, 1)
        self.assert_kicad_filing(body, source)
        self.assertEqual(body.get("errors"), capture_text(capture),
                         f"the report's text is posted untouched; {diagnostics(result)}")

    def assert_failure_line_filed(self, result, posts, command, code, source, kept=()):
        """One `kicad` compile run is filed whose text's first line is
        `kicad-cli <command> exited <code> on <path> (error)`, holding no wx
        `Debug:` line and each line of `kept`."""
        (body,) = self.assert_filed_only_compiles(result, posts, 1)
        self.assertEqual(body.get("format"), KICAD_FORMAT, f"{body!r}")
        self.assertEqual((body.get("agentId"), body.get("projectKey")), (AGENT, PROJECT_KEY),
                         f"{body!r}")
        text = str(body.get("errors") or "")
        lines = text.splitlines()
        self.assertTrue(lines, f"the filed text is not empty; {body!r}")
        accepted = {f"kicad-cli {command} exited {code} on {where} (error)"
                    for where in (source, self.project.path(source),
                                  os.path.join(real_dir(self.project.dir), source))}
        self.assertIn(lines[0], accepted,
                      f"the filed text starts with the failure line; {text!r}")
        self.assertEqual([line for line in lines if "Debug:" in line], [],
                         f"no wx Debug line is filed; {text!r}")
        for line in kept:
            self.assertIn(line, lines, f"the captured output's {line!r} is kept; {text!r}")


class AFailingBoardIsFiledAsOneKicadCompileRunTest(_DrcOnAProject):
    """`Arduino_Mega`'s pcb drc: 8 error `unconnected_items` and no error
    violation, exit 5."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(pcb=[PCB])
        self.kicad = self.stub({PCB: reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY)})
        self.result, self.posts = self.drc(stub=self.kicad)

    def test_unconnected_items_alone_fail_drc(self):
        self.assert_failed(self.result)

    def test_the_report_is_filed_untouched_as_one_kicad_run_under_the_declared_path(self):
        self.assert_report_filed_untouched(self.result, self.posts, PCB, ARDUINO_PCB_DRC)

    def test_the_envelope_lists_the_board_its_command_and_its_exit(self):
        self.assertEqual(entries(self.the_drc(self.result)),
                         [{"file": PCB, "command": PCB_DRC, "exit": 5}],
                         diagnostics(self.result))


class ACleanBoardAndSchematicPassAndFileNothingTest(_DrcOnAProject):
    """`EuroCard160mmX100mm`'s pcb drc and sch erc: both exit 0."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(pcb=[PCB], sch=[SCH])
        self.kicad = self.stub({PCB: reported(EUROCARD_PCB_DRC, 0, EMPTY_SUMMARY),
                                SCH: reported(EUROCARD_SCH_ERC, 0, "Found 0 violations\n")})
        self.result, self.posts = self.drc(stub=self.kicad)

    def test_a_clean_drc_passes(self):
        self.assert_passed(self.result)

    def test_a_clean_drc_files_nothing(self):
        self.assertEqual(len(self.kicad.calls()), 2,
                         f"both files ran; {diagnostics(self.result)}")
        self.assert_filed_nothing(self.result, self.posts)

    def test_the_envelope_lists_the_board_then_the_schematic(self):
        self.assertEqual(entries(self.the_drc(self.result)),
                         [{"file": PCB, "command": PCB_DRC, "exit": 0},
                          {"file": SCH, "command": SCH_ERC, "exit": 0}],
                         diagnostics(self.result))

    def test_the_board_runs_before_the_schematic(self):
        self.assertEqual([KicadCliStub.checked(c) for c in self.kicad.calls()],
                         [real_dir(self.project.path(PCB)), real_dir(self.project.path(SCH))],
                         diagnostics(self.result))


class AFailingSchematicIsFiledUnderItsDeclaredPathTest(_DrcOnAProject):
    """`Arduino_Mega`'s sch erc: 4 error items on sheet `/`, exit 5."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(sch=[SCH])
        self.kicad = self.stub({SCH: reported(ARDUINO_SCH_ERC, 5, SCH_SUMMARY)})
        self.result, self.posts = self.drc(stub=self.kicad)

    def test_a_failing_erc_fails_drc(self):
        self.assert_failed(self.result)

    def test_the_erc_report_is_filed_untouched_under_the_declared_path(self):
        self.assert_report_filed_untouched(self.result, self.posts, SCH, ARDUINO_SCH_ERC)

    def test_the_envelope_lists_the_schematic_as_sch_erc(self):
        self.assertEqual(entries(self.the_drc(self.result)),
                         [{"file": SCH, "command": SCH_ERC, "exit": 5}],
                         diagnostics(self.result))


class KicadCliIsFoundOnTheChildPathTest(_DrcOnAProject):
    """kicad-cli is resolved on the PATH every eda child gets; a missing one
    is refused before anything is posted, and `drc` needs no interpreter."""

    #: A venv in the copy: its root, its interpreter and its `bin/`.
    VENV = "tools/venv"
    VENV_PYTHON = "tools/venv/bin/python"

    def assert_refused_naming_kicad_cli(self, result, posts, stub):
        where = diagnostics(result)
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), False, f"a missing kicad-cli is refused; {where}")
        self.assertNotEqual(result.returncode, 0, where)
        self.assertIn("kicad-cli", said(axi), f"the refusal names kicad-cli; {where}")
        self.assertEqual(posts, [], f"refused before any POST; {where}")
        self.assertEqual(stub.calls(), [], f"no kicad-cli ran; {where}")

    def test_no_kicad_cli_on_the_child_path_is_refused_before_any_post_naming_it(self):
        self.declare_kicad(pcb=[PCB])
        unreachable = self.stub({PCB: reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY)})
        result, posts = self.drc(path=self.client_bin)
        self.assert_refused_naming_kicad_cli(result, posts, unreachable)

    def test_without_agent_a_missing_kicad_cli_is_refused_the_same_way(self):
        self.declare_kicad(pcb=[PCB])
        unreachable = self.stub({PCB: reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY)})
        result, posts = self.drc(path=self.client_bin, agent="")
        self.assert_refused_naming_kicad_cli(result, posts, unreachable)

    def test_a_stub_in_the_declared_interpreters_venv_is_found_ahead_of_one_elsewhere(self):
        Path(self.project.path(self.VENV), "pyvenv.cfg").parent.mkdir(parents=True, exist_ok=True)
        Path(self.project.path(self.VENV), "pyvenv.cfg").write_text(
            "home = /usr/bin\ninclude-system-site-packages = false\n", encoding="utf-8")
        python_log = self.project.path("tools/python-calls.log")
        interpreter = self.project.write(
            self.VENV_PYTHON, f'#!/bin/sh\necho "$@" >> "{python_log}"\nexit 97\n')
        os.chmod(interpreter, 0o700)
        self.project.declare(f'[eda]\npython = "{self.VENV_PYTHON}"\n')
        self.declare_kicad(pcb=[PCB])
        plans = {PCB: reported(EUROCARD_PCB_DRC, 0, EMPTY_SUMMARY)}
        in_venv = self.stub(plans, directory=os.path.dirname(self.project.path(self.VENV_PYTHON)))
        elsewhere = self.stub(plans)
        result, _posts = self.drc(stub=elsewhere)
        where = diagnostics(result)
        self.assert_passed(result)
        self.assertEqual(len(in_venv.calls()), 1, f"the venv's kicad-cli ran once; {where}")
        self.assertEqual(elsewhere.calls(), [],
                         f"the kicad-cli the client's PATH names first never ran; {where}")
        self.assertFalse(os.path.exists(python_log),
                         f"drc spawns no interpreter; {where}")

    def test_with_no_interpreter_declared_drc_runs(self):
        self.declare_kicad(pcb=[PCB])
        kicad = self.stub({PCB: reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY)})
        result, posts = self.drc(stub=kicad)
        self.assertNotIn("python =", Path(self.project.toml).read_text(encoding="utf-8"),
                         "fixture broken: the copy declares an interpreter")
        self.assertEqual(len(kicad.calls()), 1, f"kicad-cli ran; {diagnostics(result)}")
        self.assert_failed(result)
        self.assert_report_filed_untouched(result, posts, PCB, ARDUINO_PCB_DRC)


class KicadCliItselfFailingIsFiledTest(_DrcOnAProject):
    """kicad-cli exiting 3 with only its Debug lines, and exiting 5 with no
    report: each fails and is filed as the failure line."""

    def test_an_exit_3_printing_only_debug_lines_fails_and_is_filed_as_the_failure_line(self):
        self.declare_kicad(pcb=[PCB])
        kicad = self.stub({PCB: unreported(3)})
        result, posts = self.drc(stub=kicad)
        self.assert_failed(result)
        self.assert_failure_line_filed(result, posts, PCB_DRC, 3, PCB)
        self.assertEqual(entries(self.the_drc(result)),
                         [{"file": PCB, "command": PCB_DRC, "exit": 3}], diagnostics(result))

    def test_an_exit_5_that_leaves_no_report_is_filed_as_the_failure_line_with_its_output(self):
        self.declare_kicad(pcb=[PCB])
        kicad = self.stub({PCB: unreported(5, PCB_SUMMARY)})
        result, posts = self.drc(stub=kicad)
        self.assert_failed(result)
        self.assert_failure_line_filed(result, posts, PCB_DRC, 5, PCB,
                                       kept=("Found 8 unconnected items",))

    def test_an_exit_5_that_leaves_no_report_never_files_an_earlier_runs_report(self):
        self.declare_kicad(pcb=[PCB])
        earlier = os.path.join(self.reports_dir(), PCB_REPORT)
        os.makedirs(os.path.dirname(earlier), exist_ok=True)
        Path(earlier).write_text(capture_text(ARDUINO_PCB_DRC), encoding="utf-8")
        kicad = self.stub({PCB: unreported(5, PCB_SUMMARY)})
        result, posts = self.drc(stub=kicad)
        where = diagnostics(result)
        calls = kicad.calls()
        self.assertEqual(len(calls), 1, f"kicad-cli ran once; {where}")
        self.assertEqual(kicad.report_path(calls[0]), os.path.realpath(earlier),
                         f"fixture broken: the earlier report sits where this run writes; {where}")
        self.assert_failed(result)
        self.assert_failure_line_filed(result, posts, PCB_DRC, 5, PCB,
                                       kept=("Found 8 unconnected items",))

    def test_a_line_holding_debug_past_its_start_is_filed_and_the_wx_debug_lines_are_not(self):
        self.declare_kicad(pcb=[PCB])
        kicad = self.stub({PCB: unreported(3, MID_LINE_DEBUG + "\n")})
        result, posts = self.drc(stub=kicad)
        self.assert_failed(result)
        (body,) = self.assert_filed_only_compiles(result, posts, 1)
        self.assert_kicad_filing(body, PCB)
        lines = str(body.get("errors") or "").splitlines()
        self.assertTrue(lines, f"the filed text is not empty; {body!r}")
        self.assertTrue(lines[0].startswith(f"kicad-cli {PCB_DRC} exited 3 on "),
                        f"the filed text starts with the failure line; {lines!r}")
        self.assertIn(MID_LINE_DEBUG, lines,
                      f"a line holding Debug: past its start is kept; {lines!r}")
        wx = [line for line in debug_lines().splitlines() if line.strip()]
        self.assertTrue(wx, "fixture broken: the capture holds no wx Debug line")
        self.assertEqual([line for line in lines if line in wx], [],
                         f"no wx Debug line is filed; {lines!r}")
        self.assertEqual(lines[1:], [MID_LINE_DEBUG],
                         f"the output past the wx Debug lines is all that is filed; {lines!r}")

    def test_a_schematic_exit_3_names_sch_erc(self):
        self.declare_kicad(sch=[SCH])
        kicad = self.stub({SCH: unreported(3)})
        result, posts = self.drc(stub=kicad)
        self.assert_failed(result)
        self.assert_failure_line_filed(result, posts, SCH_ERC, 3, SCH)

    def test_without_agent_a_kicad_cli_failure_files_nothing(self):
        self.declare_kicad(pcb=[PCB])
        kicad = self.stub({PCB: unreported(3)})
        result, posts = self.drc(stub=kicad, agent="")
        self.assert_failed(result)
        self.assert_filed_nothing(result, posts)


class EveryDeclaredFileRunsTest(_DrcOnAProject):
    """Two boards sharing the stem `main`, the first failing (Arduino_Mega,
    exit 5), the second clean (EuroCard, exit 0)."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(pcb=[TOP_PCB, BOTTOM_PCB])
        self.kicad = self.stub({TOP_PCB: reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY),
                                BOTTOM_PCB: reported(EUROCARD_PCB_DRC, 0, EMPTY_SUMMARY)})
        self.result, self.posts = self.drc(stub=self.kicad)

    def test_both_boards_run_in_declared_order_after_the_first_fails(self):
        self.assertEqual([KicadCliStub.checked(c) for c in self.kicad.calls()],
                         [real_dir(self.project.path(TOP_PCB)),
                          real_dir(self.project.path(BOTTOM_PCB))],
                         diagnostics(self.result))

    def test_each_board_writes_its_own_numbered_report(self):
        reports = self.reports_dir()
        expected = [os.path.join(reports, "1-main.drc.json"),
                    os.path.join(reports, "2-main.drc.json")]
        self.assertEqual([KicadCliStub.report_path(c) for c in self.kicad.calls()], expected,
                         diagnostics(self.result))
        self.assertEqual([Path(p).read_text(encoding="utf-8") for p in expected],
                         [capture_text(ARDUINO_PCB_DRC), capture_text(EUROCARD_PCB_DRC)],
                         f"each run wrote its own report; {diagnostics(self.result)}")

    def test_only_the_failing_first_board_is_filed(self):
        self.assert_report_filed_untouched(self.result, self.posts, TOP_PCB, ARDUINO_PCB_DRC)

    def test_the_envelope_lists_both_boards_and_fails(self):
        self.assert_failed(self.result)
        self.assertEqual(entries(self.the_drc(self.result)),
                         [{"file": TOP_PCB, "command": PCB_DRC, "exit": 5},
                          {"file": BOTTOM_PCB, "command": PCB_DRC, "exit": 0}],
                         diagnostics(self.result))


class KicadCliRunsUnderTheProjectsPolicyTest(_DrcOnAProject):
    """The argv: JSON, error severity only, the violations' exit code, and
    the report under the reports dir, numbered by the file's place."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(pcb=[PCB], sch=[SCH])
        self.kicad = self.stub({PCB: reported(EUROCARD_PCB_DRC, 0, EMPTY_SUMMARY),
                                SCH: reported(EUROCARD_SCH_ERC, 0, "Found 0 violations\n")})
        self.result, self.posts = self.drc(stub=self.kicad)

    def the_call(self, rel):
        calls = [c for c in self.kicad.calls()
                 if KicadCliStub.checked(c) == real_dir(self.project.path(rel))]
        self.assertEqual(len(calls), 1, f"kicad-cli ran once on {rel}; {diagnostics(self.result)}")
        return calls[0]

    def assert_policy_argv(self, call, command, report):
        argv = call["argv"]
        where = f"argv={argv!r}; {diagnostics(self.result)}"
        self.assertEqual(argv[:2], command.split(), where)
        pairs = list(zip(argv[:-1], argv[1:], strict=True))
        self.assertIn(("--format", "json"), pairs, where)
        self.assertIn("--severity-error", argv, where)
        self.assertIn("--exit-code-violations", argv, where)
        for other in OTHER_SEVERITIES:
            self.assertNotIn(other, argv, where)
        self.assertEqual(KicadCliStub.report_path(call), report, where)

    def test_pcb_drc_reports_json_errors_only_exiting_on_violations(self):
        self.assert_policy_argv(self.the_call(PCB), PCB_DRC,
                                os.path.join(self.reports_dir(), "1-controller.drc.json"))

    def test_sch_erc_reports_json_errors_only_exiting_on_violations(self):
        self.assert_policy_argv(self.the_call(SCH), SCH_ERC,
                                os.path.join(self.reports_dir(), "1-controller.erc.json"))

    def test_kicad_cli_runs_in_the_project_dir(self):
        for rel in (PCB, SCH):
            with self.subTest(file=rel):
                self.assertEqual(real_dir(self.the_call(rel)["cwd"]), real_dir(self.project.dir),
                                 diagnostics(self.result))


class DrcWithoutTheDrcCapabilityIsRefusedTest(_DrcOnAProject):
    """A copy that maps no `drc`: an explicit `drc` has nothing to run and is
    refused, naming `[eda.traits] drc`, before any POST."""

    def assert_refused_naming_the_drc_trait(self, result, posts, stub):
        where = diagnostics(result)
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), False, f"drc with no drc capability is refused; {where}")
        self.assertNotEqual(result.returncode, 0, where)
        self.assertIn("[eda.traits] drc", said(axi).replace("`", ""),
                      f"the refusal names [eda.traits] drc; {where}")
        self.assertEqual(posts, [], f"refused before any POST; {where}")
        self.assertEqual(stub.calls(), [], f"no kicad-cli ran; {where}")

    def test_a_project_with_no_eda_table_is_refused_naming_the_drc_trait(self):
        kicad = self.stub({})
        result, posts = self.drc(stub=kicad)
        self.assert_refused_naming_the_drc_trait(result, posts, kicad)

    def test_a_project_mapping_only_its_netlist_is_refused_naming_the_drc_trait(self):
        self.project.write("erc/board.py", "print('never run')\n")
        self.project.declare(skidl_tables("erc/board.py"))
        kicad = self.stub({})
        result, posts = self.drc(stub=kicad)
        self.assert_refused_naming_the_drc_trait(result, posts, kicad)

    def test_without_agent_it_is_refused_the_same_way(self):
        kicad = self.stub({})
        result, posts = self.drc(stub=kicad, agent="")
        self.assert_refused_naming_the_drc_trait(result, posts, kicad)


class DrcWithoutAgentFilesNothingTest(_DrcOnAProject):
    """A failing board driven with no `--agent`: the verdict is the same,
    nothing is filed, and the report goes to `test-reports` itself."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(pcb=[PCB])
        self.kicad = self.stub({PCB: reported(ARDUINO_PCB_DRC, 5, PCB_SUMMARY)})

    def test_a_failing_board_without_agent_fails_and_files_nothing(self):
        result, posts = self.drc(stub=self.kicad, agent="")
        self.assert_failed(result)
        self.assertEqual(len(self.kicad.calls()), 1, f"kicad-cli ran; {diagnostics(result)}")
        self.assert_filed_nothing(result, posts)
        self.assertEqual(entries(self.the_drc(result)),
                         [{"file": PCB, "command": PCB_DRC, "exit": 5}], diagnostics(result))

    def test_without_agent_the_report_is_written_under_test_reports(self):
        result, _posts = self.drc(stub=self.kicad, agent="")
        calls = self.kicad.calls()
        self.assertEqual(len(calls), 1, f"kicad-cli ran once; {diagnostics(result)}")
        self.assertEqual(KicadCliStub.report_path(calls[0]),
                         os.path.join(self.reports_dir(agent=""), "1-controller.drc.json"),
                         diagnostics(result))

    def test_a_cycle_without_agent_files_nothing(self):
        result, posts = self.drc("--cycle", "7", stub=self.kicad, agent="")
        self.assert_failed(result)
        self.assert_filed_nothing(result, posts)


class DrcRunsInsideTheHermeticWrapTest(_DrcOnAProject):
    """A clean board, with and without `--hermetic`; the stub records the
    `HOME` and `DOCKER_HOST` it ran with. The project declares its board's
    port as the hermetic board port."""

    def setUp(self):
        super().setUp()
        self.declare_kicad(pcb=[PCB])
        port = urlparse(self.project.board.url).port
        self.project.declare(f"[hermetic]\ndefault_board_port = {port}")
        self.outer_home = os.path.join(self.tools, "outer-home")
        os.makedirs(self.outer_home)
        self.kicad = self.stub({PCB: reported(EUROCARD_PCB_DRC, 0, EMPTY_SUMMARY)})

    def drive(self, *argv):
        env = self.project.env(HOME=self.outer_home)
        env.pop("DOCKER_HOST", None)
        path = os.pathsep.join([self.kicad.dir, env["PATH"]])
        result, _posts = self.drc(*argv, stub=self.kicad, path=path, env=env)
        self.assert_passed(result)
        calls = self.kicad.calls()
        self.assertEqual(len(calls), 1, f"kicad-cli ran once; {diagnostics(result)}")
        return calls[0]["env"], result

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


class TheDrcVerbsFlagsTest(_DrcOnAProject):
    """`drc` takes `--agent`, `--cycle`, `--project-dir` and `--hermetic`."""

    def test_drc_takes_agent_cycle_project_dir_and_hermetic(self):
        result = self.project.drive(VERB, "--help", agent="", project_dir=False)
        self.assertEqual(result.returncode, 0, f"drc --help answers; {diagnostics(result)}")
        text = " ".join(result.stdout.split())
        for flag in ("--agent", "--cycle", "--project-dir", HERMETIC):
            self.assertIn(flag, text, f"drc takes {flag}; {diagnostics(result)}")


del _DrcOnAProject


if __name__ == "__main__":
    unittest.main()
