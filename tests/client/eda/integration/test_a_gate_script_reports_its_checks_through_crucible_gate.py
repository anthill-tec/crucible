"""A gate script that calls `crucible_gate` prints each check, streams it as
`crucible-events` when `CRUCIBLE_STREAM` names a file, and exits by its checks.

Tier: integration. Each test writes a small script into a temp directory it
owns and runs it as a real `sys.executable` child, the package source
(`packages/crucible-gate/src`) on the child's `PYTHONPATH` and no bytecode
written. The child's environment is built here -- `PATH`, `PYTHONPATH`,
`TMPDIR` and, only when a test streams, `CRUCIBLE_STREAM` -- so nothing of the
runner's own environment reaches it. No board, no socket.

- By hand (no `CRUCIBLE_STREAM`): the script prints `PASS <name>`,
  `FAIL <name>: <detail>`, `SKIP <name>: <reason>`, writes no file, and exits 1
  when a check failed, 0 when every check passed.
- Streamed: the file holds a `run-start` with no total, one `test-end` per
  call (its `suite` the script's file name), and one `run-end` whose counts
  are the calls'; a child the script starts sees no `CRUCIBLE_STREAM`.
- Every exit path: an escaped exception leaves the results so far, a
  `run-end`, and exit 1; a failed check turns any exit status into 1; with
  every check passing the script's own status stands; a script that checks
  nothing writes no file and keeps its status; a stream that cannot be
  opened is said once on stderr while the checks still print and decide; an
  interrupt after passing checks exits 1; a check made from an exit handler
  the script registered before importing the module prints, but is neither
  streamed nor decisive, and is said once on stderr.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_a_gate_script_reports_its_checks_through_crucible_gate
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]

PACKAGE_ROOT = REPO_ROOT / "packages" / "crucible-gate" / "src"
PACKAGE_SOURCE = PACKAGE_ROOT / "crucible_gate" / "__init__.py"

STREAM_VAR = "CRUCIBLE_STREAM"

CHILD_TIMEOUT_SECONDS = 60

#: The gate script every by-hand and streamed case runs: a pass, a fail, a skip.
NET_CHECK = """
    from crucible_gate import check, skip

    check("rowA", True)
    check("rowB", False, "U4 B3 unconnected")
    skip("bench", "not populated")
"""

NET_CHECK_STDOUT = "PASS rowA\nFAIL rowB: U4 B3 unconnected\nSKIP bench: not populated\n"


class AGateScriptReportsItsChecksThroughCrucibleGateTest(unittest.TestCase):

    def setUp(self):
        if not PACKAGE_SOURCE.is_file():
            self.fail(f"crucible_gate has no source at {PACKAGE_SOURCE.relative_to(REPO_ROOT)}: "
                      "the package does not exist yet")
        self.tmp = Path(tempfile.mkdtemp(prefix="crucible-gate-script-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.work = self.tmp / "work"
        self.work.mkdir()
        self.out = self.tmp / "out"
        self.out.mkdir()
        self.stream = self.out / "stream.ndjson"

    # -- helpers ------------------------------------------------------------

    def run_script(self, source, *, stream=None, name="net_check.py"):
        """Run `source` as the script `name` in the work directory; `stream`
        names the `CRUCIBLE_STREAM` file, or leaves it unset when None."""
        script = self.work / name
        script.write_text(textwrap.dedent(source), encoding="utf-8")
        environ = {
            "PATH": os.environ.get("PATH", ""),
            "PYTHONPATH": str(PACKAGE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "TMPDIR": str(self.tmp),
        }
        if stream is not None:
            environ[STREAM_VAR] = str(stream)
        return subprocess.run([sys.executable, str(script)], cwd=self.work, env=environ,
                              capture_output=True, text=True, timeout=CHILD_TIMEOUT_SECONDS,
                              check=False)

    def events(self):
        lines = self.stream.read_text(encoding="utf-8").splitlines()
        return [json.loads(line) for line in lines if line.strip()]

    def of_kind(self, kind):
        return [event for event in self.events() if event.get("event") == kind]

    def assertExit(self, completed, status):
        self.assertEqual(completed.returncode, status,
                         f"exit {completed.returncode}, expected {status}\n"
                         f"stdout:\n{completed.stdout}\nstderr:\n{completed.stderr}")

    def assertRunEnd(self, total, passed, failed, pending):
        run_ends = self.of_kind("run-end")
        self.assertEqual(len(run_ends), 1, f"expected exactly one run-end, got {run_ends}")
        counts = {key: run_ends[0].get(key) for key in ("total", "passed", "failed", "pending")}
        self.assertEqual(counts, {"total": total, "passed": passed, "failed": failed, "pending": pending})

    def work_files(self):
        return sorted(os.listdir(self.work))

    # -- by hand ------------------------------------------------------------

    def test_by_hand_a_script_prints_each_result_writes_no_file_and_exits_one_on_a_failure(self):
        completed = self.run_script(NET_CHECK)
        self.assertEqual(completed.stdout, NET_CHECK_STDOUT, completed.stderr)
        self.assertExit(completed, 1)
        self.assertEqual(self.work_files(), ["net_check.py"], "a file was written with no stream named")
        self.assertEqual(os.listdir(self.out), [])

    def test_by_hand_a_script_whose_checks_all_pass_exits_zero(self):
        completed = self.run_script("""
            from crucible_gate import check

            check("rowA", True)
            check("rowB", True)
        """)
        self.assertEqual(completed.stdout, "PASS rowA\nPASS rowB\n", completed.stderr)
        self.assertExit(completed, 0)

    # -- the stream -----------------------------------------------------------

    def test_a_streamed_script_writes_run_start_each_result_and_a_counted_run_end(self):
        completed = self.run_script(NET_CHECK, stream=self.stream)
        self.assertExit(completed, 1)
        self.assertEqual(completed.stdout, NET_CHECK_STDOUT)
        events = self.events()
        self.assertEqual([event["event"] for event in events],
                         ["run-start", "test-end", "test-end", "test-end", "run-end"])
        self.assertNotIn("total", events[0])
        row_a, row_b, bench = events[1:4]
        self.assertEqual((row_a["name"], row_a["status"], row_a["suite"]), ("rowA", "pass", "net_check.py"))
        self.assertNotIn("failure", row_a)
        self.assertEqual((row_b["name"], row_b["status"], row_b["suite"]), ("rowB", "fail", "net_check.py"))
        self.assertEqual(row_b["failure"]["message"], "U4 B3 unconnected")
        self.assertEqual((bench["name"], bench["status"], bench["suite"]), ("bench", "pending", "net_check.py"))
        self.assertEqual(bench["failure"], {"message": "not populated"})
        self.assertRunEnd(total=3, passed=1, failed=1, pending=1)

    def test_a_streamed_scripts_steps_are_written_and_its_checks_alone_decide_the_counts(self):
        completed = self.run_script("""
            from crucible_gate import check

            check("rails", True, steps=[("5V", True, "5.02 V"), ("3V3", False, "2.9 V")])
            check("bus", False, "no ack", suite="i2c", steps=[("sda", True), ("scl", False)])
            check("clock", True)
        """, stream=self.stream, name="board_check.py")
        self.assertExit(completed, 1)
        rails, bus, clock = self.of_kind("test-end")
        self.assertEqual((rails["status"], rails["suite"]), ("pass", "board_check.py"))
        self.assertEqual(rails["steps"], [
            {"name": "5V", "status": "pass"},
            {"name": "3V3", "status": "fail", "failure": {"message": "2.9 V"}},
        ])
        self.assertEqual((bus["status"], bus["suite"]), ("fail", "i2c"))
        self.assertEqual(bus["steps"], [
            {"name": "sda", "status": "pass"},
            {"name": "scl", "status": "fail", "failure": {"message": "scl"}},
        ])
        self.assertEqual(clock["status"], "pass")
        self.assertRunEnd(total=3, passed=2, failed=1, pending=0)

    def test_a_failing_step_under_passing_checks_leaves_the_script_passing(self):
        completed = self.run_script("""
            from crucible_gate import check

            check("rails", True, steps=[("3V3", False, "2.9 V")])
        """, stream=self.stream)
        self.assertExit(completed, 0)
        self.assertRunEnd(total=1, passed=1, failed=0, pending=0)

    def test_a_child_the_script_starts_after_a_check_sees_no_stream_variable(self):
        completed = self.run_script("""
            import subprocess, sys
            from crucible_gate import check

            check("rowA", True)
            seen = subprocess.run(
                [sys.executable, "-c",
                 "import os; print(os.environ.get('CRUCIBLE_STREAM', '<unset>'), end='')"],
                capture_output=True, text=True, check=True).stdout
            with open("child.txt", "w", encoding="utf-8") as handle:
                handle.write(seen)
        """, stream=self.stream)
        self.assertExit(completed, 0)
        self.assertEqual((self.work / "child.txt").read_text(encoding="utf-8"), "<unset>")
        self.assertEqual(len(self.of_kind("test-end")), 1)
        self.assertRunEnd(total=1, passed=1, failed=0, pending=0)

    # -- every exit path ------------------------------------------------------

    def test_a_script_raising_after_two_checks_leaves_both_results_and_one_run_end_and_exits_one(self):
        completed = self.run_script("""
            from crucible_gate import check

            check("rowA", True)
            check("rowB", True)
            raise RuntimeError("probe lost")
        """, stream=self.stream)
        self.assertExit(completed, 1)
        self.assertIn("RuntimeError: probe lost", completed.stderr)
        self.assertEqual([event["name"] for event in self.of_kind("test-end")], ["rowA", "rowB"])
        self.assertRunEnd(total=2, passed=2, failed=0, pending=0)

    def test_a_script_interrupted_after_a_passing_check_exits_one(self):
        completed = self.run_script("""
            from crucible_gate import check

            check("rowA", True)
            raise KeyboardInterrupt
        """, stream=self.stream)
        self.assertExit(completed, 1)
        self.assertEqual(completed.stdout, "PASS rowA\n")
        self.assertIn("KeyboardInterrupt", completed.stderr)
        self.assertEqual([event["name"] for event in self.of_kind("test-end")], ["rowA"])
        self.assertRunEnd(total=1, passed=1, failed=0, pending=0)

    def test_a_check_made_from_an_exit_handler_registered_first_prints_but_is_neither_streamed_nor_decisive(self):
        completed = self.run_script("""
            import atexit, sys

            def late():
                from crucible_gate import check, skip

                check("teardown", False, "fixture left powered")
                sys.stderr.write("-- first late check done --\\n")
                sys.stderr.flush()
                skip("bench", "not populated")

            atexit.register(late)

            from crucible_gate import check

            check("rowA", True)
        """, stream=self.stream)
        self.assertExit(completed, 0)
        self.assertEqual(completed.stdout,
                         "PASS rowA\nFAIL teardown: fixture left powered\nSKIP bench: not populated\n")
        self.assertEqual([event["name"] for event in self.of_kind("test-end")], ["rowA"])
        self.assertRunEnd(total=1, passed=1, failed=0, pending=0)
        self.assertEqual(self.events()[-1]["event"], "run-end", "an event was written after run-end")
        before, marker, after = completed.stderr.partition("-- first late check done --\n")
        self.assertEqual(marker, "-- first late check done --\n", completed.stderr)
        self.assertNotEqual(before.strip(), "", "the late check was not reported on stderr")
        self.assertEqual(after, "", "the late checks were reported more than once")

    def test_a_late_check_with_no_check_before_it_writes_no_file_and_keeps_the_exit_status(self):
        completed = self.run_script("""
            import atexit

            def late():
                from crucible_gate import check

                check("teardown", False, "fixture left powered")

            atexit.register(late)

            import crucible_gate
        """, stream=self.stream)
        self.assertExit(completed, 0)
        self.assertEqual(completed.stdout, "FAIL teardown: fixture left powered\n")
        self.assertNotEqual(completed.stderr.strip(), "", "the late check was not reported on stderr")
        self.assertFalse(self.stream.exists(), "a late check opened the stream")

    def test_a_script_exiting_two_after_a_failed_check_exits_one(self):
        completed = self.run_script("""
            import sys
            from crucible_gate import check

            check("rowB", False, "U4 B3 unconnected")
            sys.exit(2)
        """, stream=self.stream)
        self.assertExit(completed, 1)
        self.assertEqual(completed.stdout, "FAIL rowB: U4 B3 unconnected\n")
        self.assertRunEnd(total=1, passed=0, failed=1, pending=0)

    def test_a_script_exiting_two_after_a_failed_check_by_hand_exits_one(self):
        completed = self.run_script("""
            import sys
            from crucible_gate import check

            check("rowB", False, "U4 B3 unconnected")
            sys.exit(2)
        """)
        self.assertExit(completed, 1)
        self.assertEqual(completed.stdout, "FAIL rowB: U4 B3 unconnected\n")

    def test_a_script_exiting_three_with_every_check_passing_exits_three(self):
        completed = self.run_script("""
            import sys
            from crucible_gate import check

            check("rowA", True)
            sys.exit(3)
        """, stream=self.stream)
        self.assertExit(completed, 3)
        self.assertEqual(completed.stdout, "PASS rowA\n")
        self.assertRunEnd(total=1, passed=1, failed=0, pending=0)

    def test_a_script_that_checks_nothing_writes_no_file_and_keeps_its_exit_status(self):
        for status in (0, 4):
            with self.subTest(status=status):
                completed = self.run_script(f"""
                    import sys
                    import crucible_gate

                    sys.exit({status})
                """, stream=self.stream)
                self.assertExit(completed, status)
                self.assertFalse(self.stream.exists(), "a script that checked nothing wrote the stream")
                self.assertEqual(completed.stdout, "")

    def test_an_unopenable_stream_is_reported_once_while_the_checks_print_and_decide_the_exit(self):
        unopenable = self.out / "no-such-dir" / "stream.ndjson"
        completed = self.run_script("""
            import sys
            from crucible_gate import check, skip

            check("rowA", True)
            sys.stderr.write("-- first check done --\\n")
            sys.stderr.flush()
            check("rowB", False, "U4 B3 unconnected")
            skip("bench", "not populated")
        """, stream=unopenable)
        self.assertExit(completed, 1)
        self.assertEqual(completed.stdout, NET_CHECK_STDOUT)
        before, marker, after = completed.stderr.partition("-- first check done --\n")
        self.assertEqual(marker, "-- first check done --\n", completed.stderr)
        self.assertNotEqual(before.strip(), "", "the unopenable stream was not reported on stderr")
        self.assertEqual(after, "", "the stream's failure was reported more than once")
        self.assertFalse(unopenable.parent.exists())

    def test_an_unopenable_stream_under_passing_checks_leaves_the_script_passing(self):
        completed = self.run_script("""
            from crucible_gate import check

            check("rowA", True)
        """, stream=self.out / "no-such-dir" / "stream.ndjson")
        self.assertExit(completed, 0)
        self.assertEqual(completed.stdout, "PASS rowA\n")
        self.assertNotEqual(completed.stderr.strip(), "")


if __name__ == "__main__":
    unittest.main()
