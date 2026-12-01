"""A Perfboard capture written before `netlist_tool` was recorded still
ingests as result format `/2`, exactly as it did; and a SKiDL difference is
never a step and never a warning.

`netlist_tool` is an OPTIONAL key of the `/2` result format, so:

- the format stays `crucible-perfboard-result/2`: the gate's `RESULT_FORMAT`
  and the eda client's `_PERFBOARD_RESULT_FORMAT` are unchanged;
- a `/2` capture with no `netlist_tool` key at all (every committed fixture)
  ingests with the key read as `null` and gates exactly as before: seven
  passing checks, no step, nothing on stderr; one stating `netlist_tool: null`
  ingests the same, and so does one stating `"SKiDL (3.0.0)"`;
- the ingest compares no SKiDL version: a recorded `netlist_tool` naming an
  older SKiDL than the one installed -- the write-back case, where the
  committed header trails an upgraded SKiDL whose circuit is unchanged --
  attaches no step to any check and says nothing, and so does a header on
  disk naming another SKiDL than the capture recorded.

Tier: unit. As in the version-comparison suite beside this one, the gate's
package source is loaded fresh by file path under a patched
`importlib.metadata.version` that plays the installed distributions
(`perfboard-studio` at the captured 0.23.0, so its own comparison is silent;
`skidl` at a version per test), with `atexit.register`, `sys.excepthook` and
`sys.modules` patched. Each test lays the committed
`tests/fixtures/perfboard/led_board_from_netlist.perf` and its
`led_board_from_netlist-results/` (captured with `--netlist
layout/led_board.net`, no height limit) or `led_board.perf` and its
`led_board-results/` (21.6 mm) into its own temp project dir with the
committed `tests/fixtures/skidl-netlists/led_board.net`, works in that dir,
and drives the real command-line entry (`perfboard.main(["ingest", ...])`)
with `CRUCIBLE_STREAM` naming a temp file. What is asserted is the
`crucible-events` `test-end` lines with their `steps`, the PASS/FAIL lines on
stdout, an empty stderr and the exit status.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.unit.test_a_perfboard_capture_from_before_netlist_tool_ingests_unchanged_and_skidl_is_never_a_step
"""

import contextlib
import importlib.metadata
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import warnings
from pathlib import Path
from unittest import mock

from tests.client import load_client

REPO_ROOT = Path(__file__).resolve().parents[3]
GATE_PACKAGE = REPO_ROOT / "packages" / "crucible-gate" / "src" / "crucible_gate"
PERFBOARD_SOURCE = GATE_PACKAGE / "perfboard.py"

FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "perfboard"
NETLIST_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists" / "led_board.net"

RESULT_FORMAT = "crucible-perfboard-result/2"

#: The netlist board: its document, results and declared netlist, as the
#: committed capture records them (project-relative).
NETLIST_DOCUMENT = "layout/led_board_from_netlist.perf"
NETLIST_RESULTS = "layout/led_board_from_netlist-results"
NETLIST = "layout/led_board.net"
#: The netlist-less board, captured under a 21.6 mm limit.
PLAIN_DOCUMENT = "layout/led_board.perf"
PLAIN_RESULTS = "layout/led_board-results"
PLAIN_LIMIT = "21.6"

#: The Perfboard Studio version every committed capture records.
CAPTURED = "0.23.0"
#: The tool string the committed netlist's header names.
SKIDL_TOOL = "SKiDL (3.0.0)"
SKIDL_TOOL_LINE = f'(tool "{SKIDL_TOOL}")'

STREAM_VAR = "CRUCIBLE_STREAM"

CHECKS = ["lvs-matches-schematic", "lvs-no-opens", "lvs-no-shorts",
          "lvs-no-floating-copper", "drc-no-errors", "erc-no-errors",
          "heights-under-limit"]


class _ProjectIngest(unittest.TestCase):
    """One ingest in a temp project dir holding both committed boards and
    the LED board's netlist."""

    maxDiff = 8000

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="perfboard-netlist-tool-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        layout = self.tmp / "layout"
        layout.mkdir()
        for name in ("led_board_from_netlist.perf", "led_board.perf"):
            shutil.copyfile(FIXTURE_DIR / name, layout / name)
        for name in ("led_board_from_netlist-results", "led_board-results"):
            shutil.copytree(FIXTURE_DIR / name, layout / name)
        shutil.copyfile(NETLIST_FIXTURE, self.tmp / NETLIST)
        self.stream = self.tmp / "stream.ndjson"
        self.out = io.StringIO()
        self.err = io.StringIO()
        self.enterContext(mock.patch.dict(os.environ))
        os.environ[STREAM_VAR] = str(self.stream)
        self.enterContext(contextlib.chdir(self.tmp))
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))

    # -- the fixture -------------------------------------------------------

    def records(self, results):
        files = sorted((self.tmp / results).glob("*.json"))
        self.assertGreaterEqual(len(files), 5, f"fixture broken: {files}")
        return files

    def assert_no_record_holds_netlist_tool(self, results):
        for path in self.records(results):
            record = json.loads(path.read_text(encoding="utf-8"))
            self.assertNotIn("netlist_tool", record,
                             f"fixture broken: {path.name} predates netlist_tool")

    def record_netlist_tool(self, results, value):
        """Write `netlist_tool: value` into every result file of `results`."""
        for path in self.records(results):
            record = json.loads(path.read_text(encoding="utf-8"))
            record["netlist_tool"] = value
            path.write_text(json.dumps(record, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    def header_names(self, tool):
        """The netlist on disk names `tool` in its header; its circuit is the
        same."""
        path = self.tmp / NETLIST
        text = path.read_text(encoding="utf-8")
        self.assertEqual(text.count(SKIDL_TOOL_LINE), 1, "fixture broken")
        path.write_text(text.replace(SKIDL_TOOL_LINE, f'(tool "{tool}")'), encoding="utf-8")

    # -- the drive ---------------------------------------------------------

    def installed(self, skidl):
        """`importlib.metadata.version`'s stand-in: `perfboard-studio` at the
        captured version, `skidl` at `skidl` (None: absent), nothing else."""
        def version_of(name):
            if name == "perfboard-studio":
                return CAPTURED
            if name == "skidl" and skidl is not None:
                return skidl
            raise importlib.metadata.PackageNotFoundError(name)
        return mock.Mock(side_effect=version_of)

    def ingest_netlist_board(self, skidl=None):
        self.ingested_results = NETLIST_RESULTS
        self.ingest(["--document", NETLIST_DOCUMENT, "--results", NETLIST_RESULTS,
                     "--netlist", NETLIST], skidl)

    def ingest_plain_board(self, skidl=None):
        self.ingested_results = PLAIN_RESULTS
        self.ingest(["--document", PLAIN_DOCUMENT, "--results", PLAIN_RESULTS,
                     "--height-limit-mm", PLAIN_LIMIT], skidl)

    def ingest(self, arguments, skidl):
        with warnings.catch_warnings(record=True) as self.python_warnings, \
                mock.patch("importlib.metadata.version", self.installed(skidl)), \
                contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err):
            warnings.simplefilter("always")
            self.gate = self.load_source("crucible_gate", GATE_PACKAGE / "__init__.py")
            self.addCleanup(self.gate._stream.close)
            perfboard = self.load_source("crucible_gate.perfboard", PERFBOARD_SOURCE)
            self.exit_status = perfboard.main(["ingest", *arguments])
        self.gate._stream.close()

    def load_source(self, name, path):
        spec = importlib.util.spec_from_file_location(name, path)
        if spec is None or spec.loader is None:
            self.fail(f"{path} cannot be loaded as a module")
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        return module

    # -- what the board decodes --------------------------------------------

    def checks(self):
        lines = self.stream.read_text(encoding="utf-8").splitlines() if self.stream.exists() else []
        events = [json.loads(line) for line in lines if line.strip()]
        ends = [event for event in events if event.get("event") == "test-end"]
        self.assertEqual([event["name"] for event in ends], CHECKS,
                         f"the run reports the seven checks once each, in order; stream: {events}")
        return {event["name"]: event for event in ends}

    def drc_warning_steps(self, results):
        """The steps `drc-no-errors` carries today for `results`: one passing
        step per DRC warning its `run_drc.json` records, `<rule>: <message>`
        (CR-CRU-277's precedent), or None when it records none."""
        record = json.loads((self.tmp / results / "run_drc.json").read_text(encoding="utf-8"))
        steps = [{"name": f"{v['rule']}: {v['message']}", "status": "pass"}
                 for v in record["result"]["violations"] if v.get("severity") == "warning"]
        return steps or None

    def assert_gated_exactly_as_before(self):
        """Seven passing checks; no step but `drc-no-errors`' one per DRC
        warning of the ingested results; nothing said; exit 0."""
        results = self.ingested_results
        checks = self.checks()
        for name in CHECKS:
            with self.subTest(check=name):
                self.assertEqual(checks[name]["status"], "pass", f"{name}: {checks[name]}")
                self.assertNotIn("failure", checks[name])
                if name == "drc-no-errors":
                    self.assertEqual(checks[name].get("steps"), self.drc_warning_steps(results),
                                     "drc-no-errors carries its DRC warnings and nothing else")
                else:
                    self.assertNotIn("steps", checks[name], f"{name} carries no step: {checks[name]}")
        self.assertEqual(self.out.getvalue().splitlines(), [f"PASS {name}" for name in CHECKS])
        self.assertEqual(self.err.getvalue(), "", "the ingest says nothing on stderr")
        self.assertEqual([str(w.message) for w in self.python_warnings], [],
                         "the ingest raises no Python warning")
        self.assertEqual(self.exit_status, 0)
        self.assertEqual((self.gate._run.passed, self.gate._run.failed, self.gate._run.pending),
                         (7, 0, 0))


class TheResultFormatStaysTwoTest(unittest.TestCase):
    """AC11: no format bump, in the gate or the client."""

    def setUp(self):
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))

    def test_the_gates_result_format_is_crucible_perfboard_result_2(self):
        for name, path in (("crucible_gate", GATE_PACKAGE / "__init__.py"),
                           ("crucible_gate.perfboard", PERFBOARD_SOURCE)):
            spec = importlib.util.spec_from_file_location(name, path)
            if spec is None or spec.loader is None:
                self.fail(f"{path} cannot be loaded as a module")
            module = importlib.util.module_from_spec(spec)
            sys.modules[name] = module
            with contextlib.redirect_stdout(io.StringIO()):
                spec.loader.exec_module(module)
        stream = getattr(sys.modules["crucible_gate"], "_stream", None)
        if stream is not None:
            self.addCleanup(stream.close)
        self.assertEqual(sys.modules["crucible_gate.perfboard"].RESULT_FORMAT, RESULT_FORMAT)

    def test_the_eda_clients_perfboard_result_format_is_crucible_perfboard_result_2(self):
        client = load_client("eda-crucible.py")
        self.assertEqual(client._PERFBOARD_RESULT_FORMAT, RESULT_FORMAT)


class ACaptureFromBeforeNetlistToolIngestsAsItDidTest(_ProjectIngest):
    """AC11: a `/2` capture with no `netlist_tool` gates exactly as today."""

    def test_a_netlist_capture_with_no_netlist_tool_key_passes_all_seven_without_a_step(self):
        self.assert_no_record_holds_netlist_tool(NETLIST_RESULTS)
        self.ingest_netlist_board()
        self.assert_gated_exactly_as_before()

    def test_a_netlistless_capture_with_no_netlist_tool_key_passes_all_seven_without_a_step(self):
        self.assert_no_record_holds_netlist_tool(PLAIN_RESULTS)
        self.ingest_plain_board()
        self.assert_gated_exactly_as_before()

    def test_a_capture_stating_netlist_tool_null_ingests_as_one_without_the_key(self):
        self.record_netlist_tool(NETLIST_RESULTS, None)
        self.ingest_netlist_board()
        self.assert_gated_exactly_as_before()

    def test_a_capture_stating_its_netlist_tool_ingests_as_one_without_the_key(self):
        self.record_netlist_tool(NETLIST_RESULTS, SKIDL_TOOL)
        self.ingest_netlist_board()
        self.assert_gated_exactly_as_before()


class ASkidlDifferenceIsNeverAStepOrAWarningTest(_ProjectIngest):
    """AC12: the ingest compares no SKiDL version."""

    def test_an_installed_skidl_newer_than_the_recorded_one_attaches_no_step(self):
        self.record_netlist_tool(NETLIST_RESULTS, SKIDL_TOOL)
        self.ingest_netlist_board(skidl="3.1.0")
        self.assert_gated_exactly_as_before()

    def test_the_write_back_case_an_older_skidl_in_header_and_record_attaches_no_step(self):
        """The committed header trails the installed SKiDL: the circuit is
        unchanged, so the capture is fresh and nothing is said."""
        self.header_names("SKiDL (2.0.0)")
        self.record_netlist_tool(NETLIST_RESULTS, "SKiDL (2.0.0)")
        self.ingest_netlist_board(skidl="3.1.0")
        self.assert_gated_exactly_as_before()

    def test_a_header_naming_another_skidl_than_the_capture_recorded_attaches_no_step(self):
        self.header_names("SKiDL (3.1.0)")
        self.record_netlist_tool(NETLIST_RESULTS, SKIDL_TOOL)
        self.ingest_netlist_board(skidl="3.1.0")
        self.assert_gated_exactly_as_before()

    def test_no_skidl_installed_attaches_no_step(self):
        self.record_netlist_tool(NETLIST_RESULTS, SKIDL_TOOL)
        self.ingest_netlist_board(skidl=None)
        self.assert_gated_exactly_as_before()


if __name__ == "__main__":
    unittest.main()
