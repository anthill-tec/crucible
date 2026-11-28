"""`crucible_gate` writes each check and skip a gate script makes as one
`crucible-events` line, and prints it as one PASS/FAIL/SKIP line.

Tier: unit. The package source (`packages/crucible-gate/src/crucible_gate/
__init__.py`) is loaded by file path into a FRESH module for every test, so
the counts and the open stream one test leaves never reach the next. Every
test owns a temp directory for its stream file, sets or clears
`CRUCIBLE_STREAM` through a patched `os.environ`, captures stdout and stderr
in memory, and patches `atexit.register`, `sys.excepthook` and `sys.modules`
for the whole test: the module's exit hook is never registered in the runner's own
process, and the hook it chains is restored afterwards. No child process, no
socket, no wait.

The events asserted are the shapes the board's `crucible-events` decoder
(`readEvent`, src/codecs/crucible-events.ts) reads: a `run-start` with no
`total`, a `test-end` per call with `name`, `status` (`pass`, `fail` or
`pending`), `suite` and `failure.message`, and each step an object
`{name, status, failure: {message}}`.

The lifecycle that needs a real exit -- `run-end` and its counts, the exit
status, an escaped exception -- is proved with real scripts beside this
module, in `tests/client/integration/
test_a_gate_script_reports_its_checks_through_crucible_gate.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_crucible_gate_writes_each_check_as_a_crucible_event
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
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[3]

#: Where the package source lives in the checkout.
PACKAGE_SOURCE = REPO_ROOT / "packages" / "crucible-gate" / "src" / "crucible_gate" / "__init__.py"

STREAM_VAR = "CRUCIBLE_STREAM"

#: A file that opens but refuses every write (ENOSPC), on Linux.
FULL_DEVICE = "/dev/full"


class CrucibleGateWritesEachCheckAsACrucibleEventTest(unittest.TestCase):

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="crucible-gate-unit-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.stream = self.tmp / "stream.ndjson"
        self.out = io.StringIO()
        self.err = io.StringIO()
        self.enterContext(mock.patch.dict(os.environ))
        os.environ.pop(STREAM_VAR, None)
        self.enterContext(mock.patch("atexit.register"))
        self.enterContext(mock.patch.dict(sys.modules))
        self.enterContext(mock.patch.object(sys, "excepthook", sys.excepthook))
        self.enterContext(contextlib.redirect_stdout(self.out))
        self.enterContext(contextlib.redirect_stderr(self.err))

    # -- helpers ------------------------------------------------------------

    def load_gate(self):
        """A fresh `crucible_gate` module, executed from its source file."""
        if not PACKAGE_SOURCE.is_file():
            self.fail(f"crucible_gate has no source at {PACKAGE_SOURCE.relative_to(REPO_ROOT)}: "
                      "the package does not exist yet")
        spec = importlib.util.spec_from_file_location("crucible_gate", PACKAGE_SOURCE)
        if spec is None or spec.loader is None:
            self.fail(f"crucible_gate's source at {PACKAGE_SOURCE} cannot be loaded as a module")
        module = importlib.util.module_from_spec(spec)
        sys.modules["crucible_gate"] = module
        spec.loader.exec_module(module)
        # The exit hook that would close the stream is never registered here, so
        # the test closes it: no open file outlives the test that opened it.
        self.addCleanup(module._stream.close)
        return module

    def streaming_gate(self, path=None):
        """A fresh module with `CRUCIBLE_STREAM` naming `path` (the temp stream by default)."""
        os.environ[STREAM_VAR] = str(self.stream if path is None else path)
        return self.load_gate()

    def events(self):
        """Every line of the stream file, decoded."""
        lines = self.stream.read_text(encoding="utf-8").splitlines()
        return [json.loads(line) for line in lines if line.strip()]

    def results(self):
        """The `test-end` events in the stream, in order."""
        return [event for event in self.events() if event.get("event") == "test-end"]

    def only_result(self):
        results = self.results()
        self.assertEqual(len(results), 1, f"expected exactly one test-end, got {results}")
        return results[0]

    # -- the module's surface ----------------------------------------------

    def test_the_api_version_is_the_integer_one(self):
        gate = self.load_gate()
        self.assertIs(type(gate.API_VERSION), int)
        self.assertEqual(gate.API_VERSION, 1)

    def test_an_uninstalled_module_states_its_version_as_unknown(self):
        absent = mock.Mock(side_effect=importlib.metadata.PackageNotFoundError("crucible-gate"))
        with mock.patch("importlib.metadata.version", absent):
            gate = self.load_gate()
        absent.assert_called_once_with("crucible-gate")
        self.assertEqual(gate.__version__, "0+unknown")

    def test_an_installed_module_states_its_distributions_version(self):
        installed = mock.Mock(return_value="4.5.6")
        with mock.patch("importlib.metadata.version", installed):
            gate = self.load_gate()
        installed.assert_called_once_with("crucible-gate")
        self.assertEqual(gate.__version__, "4.5.6")

    # -- one check, one test-end -------------------------------------------

    def test_a_passing_check_writes_a_pass_test_end_carrying_no_failure(self):
        gate = self.streaming_gate()
        gate.check("rowA", True, suite="nets")
        result = self.only_result()
        self.assertEqual(result["event"], "test-end")
        self.assertEqual(result["name"], "rowA")
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["suite"], "nets")
        self.assertNotIn("failure", result)

    def test_a_failing_check_names_its_detail_as_the_failure_message(self):
        gate = self.streaming_gate()
        gate.check("rowB", False, "U4 B3 unconnected", suite="nets")
        result = self.only_result()
        self.assertEqual(result["name"], "rowB")
        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["failure"]["message"], "U4 B3 unconnected")

    def test_a_failing_check_with_no_detail_is_named_by_its_own_name(self):
        for index, detail in enumerate((None, "")):
            with self.subTest(detail=detail):
                self.stream = self.tmp / f"stream-{index}.ndjson"
                gate = self.streaming_gate()
                gate.check("rowC", False, detail, suite="nets")
                result = self.only_result()
                self.assertEqual(result["status"], "fail")
                self.assertEqual(result["failure"]["message"], "rowC")

    def test_a_skip_writes_a_pending_test_end_carrying_its_reason(self):
        gate = self.streaming_gate()
        gate.skip("bench", "not populated")
        result = self.only_result()
        self.assertEqual(result["event"], "test-end")
        self.assertEqual(result["name"], "bench")
        self.assertEqual(result["status"], "pending")
        self.assertEqual(result["failure"], {"message": "not populated"})

    def test_a_check_is_filed_under_the_suite_it_is_given(self):
        gate = self.streaming_gate()
        gate.check("rail", True, suite="power")
        self.assertEqual(self.only_result()["suite"], "power")

    def test_the_suite_defaults_to_the_scripts_file_name(self):
        script = str(self.tmp / "board_check.py")
        self.enterContext(mock.patch.object(sys, "argv", [script]))
        self.enterContext(mock.patch.object(sys.modules["__main__"], "__file__", script, create=True))
        gate = self.streaming_gate()
        gate.check("rowA", True)
        gate.skip("bench", "not populated")
        self.assertEqual([result["suite"] for result in self.results()],
                         ["board_check.py", "board_check.py"])

    # -- steps --------------------------------------------------------------

    def test_each_step_is_written_with_its_status_and_a_failing_steps_message(self):
        gate = self.streaming_gate()
        gate.check("rails", False, "3V3 low", suite="power",
                   steps=[("5V", True), ("3V3", False, "2.9 V"), ("1V8", False)])
        self.assertEqual(self.only_result()["steps"], [
            {"name": "5V", "status": "pass"},
            {"name": "3V3", "status": "fail", "failure": {"message": "2.9 V"}},
            {"name": "1V8", "status": "fail", "failure": {"message": "1V8"}},
        ])

    def test_a_passing_steps_detail_is_not_written(self):
        gate = self.streaming_gate()
        gate.check("rails", True, suite="power", steps=[("5V", True, "5.02 V")])
        self.assertEqual(self.only_result()["steps"], [{"name": "5V", "status": "pass"}])

    def test_a_failing_step_does_not_by_itself_fail_its_check(self):
        gate = self.streaming_gate()
        gate.check("rails", True, suite="power", steps=[("3V3", False, "2.9 V")])
        result = self.only_result()
        self.assertEqual(result["status"], "pass")
        self.assertNotIn("failure", result)
        self.assertEqual(result["steps"],
                         [{"name": "3V3", "status": "fail", "failure": {"message": "2.9 V"}}])

    def test_passing_steps_do_not_pass_a_failing_check(self):
        gate = self.streaming_gate()
        gate.check("bus", False, "no ack", suite="i2c", steps=[("sda", True), ("scl", True)])
        result = self.only_result()
        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["failure"]["message"], "no ack")

    # -- run-start and the stream's life -----------------------------------

    def test_nothing_is_written_before_the_first_check(self):
        self.streaming_gate()
        self.assertFalse(self.stream.exists(), "the stream file was made before any check or skip")

    def test_run_start_is_written_once_before_the_first_result_with_no_total(self):
        gate = self.streaming_gate()
        gate.check("rowA", True, suite="nets")
        gate.check("rowB", False, "U4 B3 unconnected", suite="nets")
        gate.skip("bench", "not populated")
        events = self.events()
        self.assertEqual(events[0]["event"], "run-start")
        self.assertNotIn("total", events[0])
        self.assertEqual([event["event"] for event in events],
                         ["run-start", "test-end", "test-end", "test-end"])

    def test_a_skip_first_also_writes_run_start(self):
        gate = self.streaming_gate()
        gate.skip("bench", "not populated")
        self.assertEqual([event["event"] for event in self.events()], ["run-start", "test-end"])

    def test_each_line_is_in_the_file_as_soon_as_its_call_returns(self):
        gate = self.streaming_gate()
        gate.check("rowA", True, suite="nets")
        self.assertEqual([(event["event"], event.get("name")) for event in self.events()],
                         [("run-start", None), ("test-end", "rowA")])
        gate.skip("bench", "not populated")
        self.assertEqual([(event["event"], event.get("name")) for event in self.events()],
                         [("run-start", None), ("test-end", "rowA"), ("test-end", "bench")])

    def test_the_stream_variable_is_removed_once_the_stream_is_open(self):
        gate = self.streaming_gate()
        gate.check("rowA", True, suite="nets")
        self.assertNotIn(STREAM_VAR, os.environ)
        self.assertEqual(len(self.results()), 1)

    # -- stdout -------------------------------------------------------------

    def test_each_call_prints_its_result_line(self):
        gate = self.streaming_gate()
        gate.check("rowA", True)
        gate.check("rowB", False, "U4 B3 unconnected")
        gate.skip("bench", "not populated")
        self.assertEqual(self.out.getvalue(),
                         "PASS rowA\nFAIL rowB: U4 B3 unconnected\nSKIP bench: not populated\n")

    def test_a_failing_check_with_no_detail_prints_its_own_name_as_the_detail(self):
        gate = self.load_gate()
        gate.check("rowC", False)
        gate.check("rowD", False, "")
        self.assertEqual(self.out.getvalue(), "FAIL rowC: rowC\nFAIL rowD: rowD\n")

    def test_with_no_stream_named_the_calls_only_print(self):
        gate = self.load_gate()
        gate.check("rowA", True)
        gate.check("rowB", False, "U4 B3 unconnected")
        gate.skip("bench", "not populated")
        self.assertEqual(self.out.getvalue(),
                         "PASS rowA\nFAIL rowB: U4 B3 unconnected\nSKIP bench: not populated\n")
        self.assertEqual(sorted(os.listdir(self.tmp)), [], "a file was written with no stream named")
        self.assertEqual(self.err.getvalue(), "")

    # -- argument types -------------------------------------------------------

    def test_an_argument_that_is_not_a_string_is_refused_before_anything_is_written_or_printed(self):
        calls = {
            "check name": lambda gate: gate.check(7, True),
            "check detail": lambda gate: gate.check("rowB", False, 404),
            "check suite": lambda gate: gate.check("rowA", True, suite=["nets"]),
            "step name": lambda gate: gate.check("rails", True, steps=[("5V", True), (3.3, True)]),
            "skip name": lambda gate: gate.skip(b"bench", "not populated"),
            "skip reason": lambda gate: gate.skip("bench", None),
        }
        for index, (label, call) in enumerate(calls.items()):
            with self.subTest(argument=label):
                self.stream = self.tmp / f"stream-{index}.ndjson"
                gate = self.streaming_gate()
                with self.assertRaises(TypeError):
                    call(gate)
                self.assertFalse(self.stream.exists(), f"the refused {label} wrote the stream")
                self.assertEqual(self.out.getvalue(), "", f"the refused {label} printed a line")

    def test_a_refused_argument_after_a_check_adds_nothing_to_the_stream(self):
        gate = self.streaming_gate()
        gate.check("rowA", True, suite="nets")
        with self.assertRaises(TypeError):
            gate.check("rowB", False, detail=12, suite="nets")
        self.assertEqual([(event["event"], event.get("name")) for event in self.events()],
                         [("run-start", None), ("test-end", "rowA")])
        self.assertEqual(self.out.getvalue(), "PASS rowA\n")

    # -- a stream that cannot be written -----------------------------------

    def test_a_stream_that_cannot_be_opened_is_reported_once_and_printing_goes_on(self):
        unopenable = self.tmp / "no-such-dir" / "stream.ndjson"
        gate = self.streaming_gate(unopenable)
        gate.check("rowA", True)
        first_report = self.err.getvalue()
        self.assertNotEqual(first_report.strip(), "", "the unopenable stream was not reported on stderr")
        gate.check("rowB", False, "U4 B3 unconnected")
        gate.skip("bench", "not populated")
        self.assertEqual(self.err.getvalue(), first_report, "the stream's failure was reported more than once")
        self.assertEqual(self.out.getvalue(),
                         "PASS rowA\nFAIL rowB: U4 B3 unconnected\nSKIP bench: not populated\n")
        self.assertFalse(unopenable.parent.exists())

    def test_a_stream_that_cannot_be_written_is_reported_once_and_printing_goes_on(self):
        self.assertTrue(os.path.exists(FULL_DEVICE), f"{FULL_DEVICE} is this test's unwritable file")
        gate = self.streaming_gate(FULL_DEVICE)
        gate.check("rowA", True)
        first_report = self.err.getvalue()
        self.assertNotEqual(first_report.strip(), "", "the failed write was not reported on stderr")
        gate.check("rowB", False, "U4 B3 unconnected")
        gate.skip("bench", "not populated")
        self.assertEqual(self.err.getvalue(), first_report, "the stream's failure was reported more than once")
        self.assertEqual(self.out.getvalue(),
                         "PASS rowA\nFAIL rowB: U4 B3 unconnected\nSKIP bench: not populated\n")


if __name__ == "__main__":
    unittest.main()
