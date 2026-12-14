"""`python -m crucible_gate.perfboard capture <document> <results dir>` asks
Perfboard Studio's MCP server for each check of a board and writes each tool's
answer, verbatim, as one result file beside the document.

Tier: integration. Every test runs the capture as a real child process -- the
package source (`packages/crucible-gate/src`) on its `PYTHONPATH`, no bytecode
written -- against the stub `perfboard-studio-mcp`
(`tests/client/perfboard_studio_mcp_stub.py`), a real child the capture spawns
over stdio, put on a `PATH` the test owns. The capture's interpreter is a
symlink to this one in a directory the test owns, so "beside the
interpreter" holds nothing and no real Perfboard Studio server is ever
reached. The child's environment is built here, so nothing of the runner's
own (its `DISPLAY`, its `CRUCIBLE_AGENT_ID`, its `PATH`) reaches it. The
document is a temp file of fixed bytes; no board, no socket.

- The files: `<results dir>/<tool>.json` for `open_document`, `run_lvs`,
  `run_drc`, `run_erc` and `check_heights`; each a JSON object of exactly
  `format` (`crucible-perfboard-result/2`), `tool`, `arguments`,
  `perfboard_studio_version` (the server's `serverInfo.version`),
  `document` (relative to the project dir), `document_sha256`, `netlist` and
  `netlist_digest` (both null: no `--netlist` here), `captured_at`
  (ISO-8601 UTC), `captured_by` (`--agent`, else `$CRUCIBLE_AGENT_ID`, else
  null) and `result` (the tool's answer); sorted keys and one trailing
  newline, so a re-capture differs only in `captured_at` and `captured_by`.
- The conversation: `initialize`, `notifications/initialized`, then
  `open_document`, `run_lvs`, `run_drc`, `run_erc`, `check_heights` (with the
  height limit, through `set_height_limit` or the call itself).
- Headless and all-or-nothing: the server starts with
  `QT_QPA_PLATFORM=offscreen` and no `DISPLAY`/`WAYLAND_DISPLAY`; a tool that
  errors, an incompatible protocol, a server that exits mid-call or none at
  all exits 5 naming it, leaving an earlier results dir as it was;
  `open_document` not ok exits 3 writing nothing; a missing document exits 2;
  a sub-command the module does not know exits 2 naming `capture`. A refused
  height limit, a stalled call and a results dir that cannot be written exit 5
  naming it, with no traceback; the server reads its stdin to the end and is
  gone on every one of those paths.
- Project-relative: the server starts in the project dir and opens the
  document by its project-relative path, so captures of one board from two
  checkouts differ only in who and when, and no file holds a temp path.
- The wire: an answer given only as text content, notifications before an
  answer, and a server `ping` reusing the call's id (answered `{}`, never
  taken as the answer) all capture the same files.
- The replace: the results dir takes the umask's directory mode and no
  staging or earlier dir is left beside it.

A test that needs a short timeout runs the capture through `DRIVER`, which
sets the module's named constants before calling its `main` -- the same
command line, waiting a second rather than two minutes.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_a_perfboard_studio_capture_writes_each_tools_result_beside_the_document
"""

import contextlib
import hashlib
import json
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from tests.client import perfboard_studio_mcp_stub as stub
from tests.client import pid_alive

REPO_ROOT = Path(__file__).resolve().parents[4]

PACKAGE_ROOT = REPO_ROOT / "packages" / "crucible-gate" / "src"

MODULE = "crucible_gate.perfboard"

RESULT_FORMAT = "crucible-perfboard-result/2"

#: Every result file's keys; `netlist_tool` (the netlist header's tool
#: string) is null without `--netlist`.
RESULT_KEYS = {"format", "tool", "arguments", "perfboard_studio_version", "document",
               "document_sha256", "netlist", "netlist_digest", "netlist_tool", "captured_at",
               "captured_by", "result"}

#: The stub's `serverInfo.version`: distinct from any real release, so a
#: version written from anywhere but the server's answer shows.
SERVER_VERSION = "0.23.4"

HEIGHT_LIMIT_MM = 21.6

#: The document's bytes: CRLF and a non-ASCII character, so a digest of
#: anything but the raw bytes (a text-mode read, a re-encoding) differs.
DOCUMENT_BYTES = ('{"format": "perfboard-studio/3",\r\n "name": "relay driver µ",\r\n'
                  ' "parts": []}\r\n').encode()

DOCUMENT = "boards/main.perf"
RESULTS = "boards/main.perfboard-results"

CHILD_TIMEOUT_SECONDS = 60

#: How long a server may take to be gone once the capture has returned.
SERVER_GONE_TIMEOUT_SECONDS = 5

#: Runs the capture's `main` on `sys.argv[2:]` after setting the module's
#: constants named in the JSON object `sys.argv[1]`.
DRIVER = (
    "import json, sys\n"
    "from crucible_gate import perfboard\n"
    "for name, value in json.loads(sys.argv[1]).items():\n"
    "    setattr(perfboard, name, value)\n"
    "sys.exit(perfboard.main(sys.argv[2:]))\n"
)


def _key_orders(text):
    """Every JSON object's keys in `text`, in the order they were written."""
    orders = []

    def hook(pairs):
        orders.append([key for key, _ in pairs])
        return dict(pairs)

    json.loads(text, object_pairs_hook=hook)
    return orders


class APerfboardStudioCaptureWritesEachToolsResultBesideTheDocumentTest(unittest.TestCase):

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="perfboard-capture-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.project = self.tmp / "project"
        self.document = self.project / DOCUMENT
        self.document.parent.mkdir(parents=True)
        self.document.write_bytes(DOCUMENT_BYTES)
        self.results = self.project / RESULTS
        self.interpreter_dir = self.tmp / "interpreter"
        self.interpreter_dir.mkdir()
        self.interpreter = self.interpreter_dir / "python"
        self.interpreter.symlink_to(sys.executable)
        self.server_bin = self.tmp / "server-bin"
        self.server_log = self.tmp / "server-log.ndjson"
        self.config = stub.default_config(server_version=SERVER_VERSION)
        self.config_path = stub.install_stub(self.server_bin, self.server_log, self.config,
                                             config_path=self.tmp / "stub-config.json")
        self.child_tmp = self.tmp / "child-tmp"
        self.child_tmp.mkdir()

    # -- helpers ------------------------------------------------------------

    def configure(self, tool, behaviour):
        self.config["tools"][tool] = behaviour
        stub.write_config(self.config_path, self.config)

    def capture(self, *args, path=None, cwd=None, extra_env=None, constants=None, umask=-1,
                timeout=CHILD_TIMEOUT_SECONDS):
        """Run `python -m crucible_gate.perfboard <args>` in `cwd` (the project
        by default), the stub alone on `PATH` unless `path` says otherwise;
        through `DRIVER` when `constants` names module constants to set."""
        environ = {
            "PATH": str(self.server_bin) if path is None else str(path),
            "PYTHONPATH": str(PACKAGE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "TMPDIR": str(self.child_tmp),
            "HOME": str(self.tmp),
        }
        environ.update(extra_env or {})
        if constants is None:
            command = [str(self.interpreter), "-m", MODULE, *args]
        else:
            command = [str(self.interpreter), "-c", DRIVER, json.dumps(constants), *args]
        return subprocess.run(command,
                              cwd=self.project if cwd is None else cwd, env=environ,
                              capture_output=True, text=True, timeout=timeout,
                              check=False, umask=umask)

    def capture_board(self, *extra, **kwargs):
        return self.capture("capture", DOCUMENT, RESULTS, "--height-limit-mm",
                            str(HEIGHT_LIMIT_MM), *extra, **kwargs)

    def assertExit(self, completed, status):
        self.assertEqual(completed.returncode, status,
                         f"exit {completed.returncode}, expected {status}\n"
                         f"stdout:\n{completed.stdout}\nstderr:\n{completed.stderr}")

    def assertNames(self, completed, text):
        output = completed.stdout + completed.stderr
        self.assertIn(text, output, f"the output does not name {text!r}:\n{output}")

    def result_texts(self, results=None):
        results = self.results if results is None else results
        return {path.name: path.read_text(encoding="utf-8") for path in sorted(results.iterdir())}

    def result_files(self, results=None):
        return {name: json.loads(text) for name, text in self.result_texts(results).items()}

    def results_snapshot(self):
        return {path.name: path.read_bytes() for path in sorted(self.results.iterdir())}

    def project_tree(self):
        return sorted(str(path.relative_to(self.project)) for path in self.project.rglob("*"))

    def assertNoTraceback(self, completed):
        self.assertNotIn("Traceback", completed.stderr, completed.stderr)

    def assertServerShutDown(self):
        """The stub read its stdin to the end -- the capture closed it -- and
        its process is gone."""
        self.assertTrue(stub.saw_eof(self.server_log),
                        f"the server never saw its stdin closed: {stub.read_log(self.server_log)}")
        pid = stub.started_pid(self.server_log)
        if pid is None:
            self.fail("the server never started")
        deadline = time.monotonic() + SERVER_GONE_TIMEOUT_SECONDS
        while pid_alive(pid) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(pid_alive(pid), f"the server (pid {pid}) outlived the capture")

    def kill_grandchild(self):
        pid = stub.grandchild_pid(self.server_log)
        if pid is not None:
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, signal.SIGKILL)

    def stamped(self, text):
        """`text` with its `captured_at` and `captured_by` values masked."""
        written = json.loads(text)
        return (text.replace(json.dumps(written["captured_at"]), '"<at>"')
                .replace(json.dumps(written["captured_by"]), '"<by>"'))

    # -- the files ------------------------------------------------------------

    def test_a_capture_writes_exactly_one_file_per_tool_and_exits_zero(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        self.assertEqual(sorted(os.listdir(self.results)),
                         sorted(f"{tool}.json" for tool in stub.CAPTURED_TOOLS))

    def test_each_file_holds_the_tools_answer_verbatim_under_the_result_format(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        files = self.result_files()
        for tool in stub.CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                written = files[f"{tool}.json"]
                self.assertEqual(set(written), RESULT_KEYS)
                self.assertEqual(written["format"], RESULT_FORMAT)
                self.assertEqual(written["tool"], tool)
                self.assertEqual(written["result"], stub.DEFAULT_RESULTS[tool])
                self.assertEqual(written["perfboard_studio_version"], SERVER_VERSION)
                self.assertEqual(written["document"], DOCUMENT)
                self.assertEqual(written["captured_by"], "A")

    def test_each_file_carries_the_digest_of_the_documents_bytes(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        digest = hashlib.sha256(DOCUMENT_BYTES).hexdigest()
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertEqual(written["document_sha256"], digest)

    def test_each_file_states_its_capture_time_in_utc(self):
        before = datetime.now(timezone.utc).replace(microsecond=0)
        completed = self.capture_board("--agent", "A")
        after = datetime.now(timezone.utc) + timedelta(seconds=1)
        self.assertExit(completed, 0)
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                captured_at = datetime.fromisoformat(written["captured_at"])
                self.assertIsNotNone(captured_at.tzinfo, written["captured_at"])
                self.assertEqual(captured_at.utcoffset(), timedelta(0), written["captured_at"])
                self.assertLessEqual(before, captured_at)
                self.assertLessEqual(captured_at, after)

    def test_each_file_is_written_with_sorted_keys_and_one_trailing_newline(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        for name, text in self.result_texts().items():
            with self.subTest(file=name):
                self.assertTrue(text.endswith("\n"), repr(text[-20:]))
                self.assertFalse(text.endswith("\n\n"), repr(text[-20:]))
                for keys in _key_orders(text):
                    self.assertEqual(keys, sorted(keys))

    def test_each_file_records_the_arguments_its_tool_was_called_with(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        files = self.result_files()
        calls = dict(stub.tool_calls(self.server_log))
        for tool in ("open_document", "run_lvs", "run_drc", "run_erc"):
            with self.subTest(tool=tool):
                self.assertEqual(files[f"{tool}.json"]["arguments"], calls[tool] or {})
        opened = Path(calls["open_document"]["path"])
        if not opened.is_absolute():
            server_cwd = stub.started_cwd(self.server_log)
            if server_cwd is None:
                self.fail("the server never started")
            opened = Path(server_cwd) / opened
        self.assertEqual(opened.resolve(), self.document.resolve())

    def test_check_heights_records_the_height_limit_and_the_server_receives_it(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        written = self.result_files()["check_heights.json"]
        self.assertIsInstance(written["arguments"], dict)
        self.assertIn(HEIGHT_LIMIT_MM, written["arguments"].values())
        calls = stub.tool_calls(self.server_log)
        names = [name for name, _ in calls]
        heights_at = names.index("check_heights")
        given = [arguments for name, arguments in calls[:heights_at + 1]
                 if name in ("set_height_limit", "check_heights")]
        self.assertTrue(any(HEIGHT_LIMIT_MM in (arguments or {}).values() for arguments in given),
                        f"the server never received the height limit: {calls}")

    def test_the_server_is_initialized_then_asked_for_each_tool_in_order(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        messages = stub.received(self.server_log)
        methods = [message.get("method") for message in messages]
        self.assertEqual(methods[0], "initialize", methods)
        for message in messages:
            self.assertEqual(message.get("jsonrpc"), "2.0", message)
        params = messages[0]["params"]
        self.assertIsInstance(params["protocolVersion"], str)
        self.assertIsInstance(params["capabilities"], dict)
        self.assertLessEqual({"name", "version"}, set(params["clientInfo"]), params)
        self.assertIn("notifications/initialized", methods)
        self.assertLess(methods.index("notifications/initialized"), methods.index("tools/call"))
        self.assertNotIn("id", messages[methods.index("notifications/initialized")])
        captured = [name for name, _ in stub.tool_calls(self.server_log)
                    if name != "set_height_limit"]
        self.assertEqual(captured, list(stub.CAPTURED_TOOLS))

    def test_a_capture_prints_one_line_per_tool_then_the_results_dir(self):
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        lines = completed.stdout.splitlines()
        self.assertEqual(len(lines), len(stub.CAPTURED_TOOLS) + 1, completed.stdout)
        for tool in stub.CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                naming = [line for line in lines[:-1] if tool in line]
                self.assertEqual(len(naming), 1, completed.stdout)
        self.assertTrue(RESULTS in lines[-1] or str(self.results) in lines[-1], lines[-1])

    def test_a_recapture_of_an_unchanged_document_differs_only_in_who_and_when(self):
        first = self.capture_board("--agent", "agent-first")
        self.assertExit(first, 0)
        first_texts = self.result_texts()
        second = self.capture_board("--agent", "agent-second")
        self.assertExit(second, 0)
        second_texts = self.result_texts()
        self.assertEqual(sorted(first_texts), sorted(second_texts))
        for name in first_texts:
            with self.subTest(file=name):
                stamped = []
                for text in (first_texts[name], second_texts[name]):
                    written = json.loads(text)
                    stamped.append(text.replace(json.dumps(written["captured_at"]), '"<at>"')
                                   .replace(json.dumps(written["captured_by"]), '"<by>"'))
                self.assertEqual(stamped[0], stamped[1])

    # -- who captured it ------------------------------------------------------

    def test_the_agent_option_names_the_capturer_over_the_environment(self):
        completed = self.capture_board("--agent", "A", extra_env={"CRUCIBLE_AGENT_ID": "from-env"})
        self.assertExit(completed, 0)
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertEqual(written["captured_by"], "A")

    def test_without_the_agent_option_the_environments_agent_is_the_capturer(self):
        completed = self.capture_board(extra_env={"CRUCIBLE_AGENT_ID": "from-env"})
        self.assertExit(completed, 0)
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertEqual(written["captured_by"], "from-env")

    def test_with_no_agent_named_anywhere_the_capturer_is_null(self):
        completed = self.capture_board()
        self.assertExit(completed, 0)
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertIn("captured_by", written)
                self.assertIsNone(written["captured_by"])

    # -- the project dir ------------------------------------------------------

    def test_paths_are_taken_relative_to_the_project_dir_option(self):
        elsewhere = self.tmp / "elsewhere"
        elsewhere.mkdir()
        completed = self.capture_board("--project-dir", str(self.project), cwd=elsewhere)
        self.assertExit(completed, 0)
        self.assertEqual(os.listdir(elsewhere), [])
        files = self.result_files()
        self.assertEqual(len(files), len(stub.CAPTURED_TOOLS))
        for name, written in files.items():
            with self.subTest(file=name):
                self.assertEqual(written["document"], DOCUMENT)

    def test_an_absolute_document_is_still_recorded_relative_to_the_project_dir(self):
        completed = self.capture("capture", str(self.document), RESULTS)
        self.assertExit(completed, 0)
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertEqual(written["document"], DOCUMENT)

    # -- headless ---------------------------------------------------------------

    def test_the_server_starts_headless_whatever_display_the_caller_has(self):
        completed = self.capture_board(extra_env={"DISPLAY": ":99", "WAYLAND_DISPLAY": "wayland-9",
                                                  "QT_QPA_PLATFORM": "xcb"})
        self.assertExit(completed, 0)
        environment = stub.started_environment(self.server_log)
        if environment is None:
            self.fail("the server never started")
        self.assertEqual(environment.get("QT_QPA_PLATFORM"), "offscreen")
        self.assertNotIn("DISPLAY", environment)
        self.assertNotIn("WAYLAND_DISPLAY", environment)

    # -- all or nothing -------------------------------------------------------

    def test_a_tool_that_errors_exits_five_naming_it_and_leaves_the_earlier_results(self):
        self.assertExit(self.capture_board("--agent", "A"), 0)
        earlier = self.results_snapshot()
        self.configure("run_drc", {"error": "the board has no outline"})
        completed = self.capture_board("--agent", "B")
        self.assertExit(completed, 5)
        self.assertNames(completed, "run_drc")
        self.assertEqual(self.results_snapshot(), earlier)

    def test_open_document_not_ok_exits_three_naming_its_message_and_writes_nothing(self):
        before = self.project_tree()
        self.configure("open_document", {"result": {"ok": False, "code": "parse-error",
                                                    "message": "Unreadable document: line 3."}})
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 3)
        self.assertNames(completed, "Unreadable document: line 3.")
        self.assertFalse(self.results.exists())
        self.assertEqual(self.project_tree(), before)

    def test_a_missing_document_exits_two_naming_it_before_any_server_starts(self):
        completed = self.capture("capture", "boards/absent.perf", RESULTS)
        self.assertExit(completed, 2)
        self.assertNames(completed, "absent.perf")
        self.assertFalse(self.results.exists())
        self.assertEqual(stub.read_log(self.server_log), [])

    def test_no_server_on_the_path_exits_five_naming_it(self):
        empty_bin = self.tmp / "empty-bin"
        empty_bin.mkdir()
        completed = self.capture_board("--agent", "A", path=empty_bin)
        self.assertExit(completed, 5)
        self.assertNames(completed, stub.SERVER_NAME)
        self.assertFalse(self.results.exists())

    def test_an_incompatible_protocol_answer_exits_five_and_calls_no_tool(self):
        self.config["protocol_version"] = "1999-01-01"
        stub.write_config(self.config_path, self.config)
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 5)
        output = (completed.stdout + completed.stderr).lower()
        self.assertIn("protocol", output, f"the output does not say the protocol:\n{output}")
        self.assertEqual(stub.tool_calls(self.server_log), [])
        self.assertFalse(self.results.exists())

    def test_a_server_that_exits_mid_call_exits_five_naming_the_tool(self):
        self.assertExit(self.capture_board("--agent", "A"), 0)
        earlier = self.results_snapshot()
        self.configure("run_lvs", {"exit": 3})
        completed = self.capture_board("--agent", "B")
        self.assertExit(completed, 5)
        self.assertNames(completed, "run_lvs")
        self.assertEqual(self.results_snapshot(), earlier)

    def test_a_refused_height_limit_exits_five_naming_set_height_limit_and_writes_nothing(self):
        before = self.project_tree()
        self.configure("set_height_limit", {"result": {
            "ok": False, "code": "bad-limit", "message": "A height limit must be positive."}})
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 5)
        self.assertNames(completed, "set_height_limit")
        self.assertNoTraceback(completed)
        self.assertFalse(self.results.exists())
        self.assertEqual(self.project_tree(), before)
        self.assertNotIn("check_heights", [name for name, _ in stub.tool_calls(self.server_log)])

    def test_a_refused_height_limit_leaves_the_earlier_results(self):
        self.assertExit(self.capture_board("--agent", "A"), 0)
        earlier = self.results_snapshot()
        self.configure("set_height_limit", {"result": {
            "ok": False, "code": "bad-limit", "message": "A height limit must be positive."}})
        completed = self.capture_board("--agent", "B")
        self.assertExit(completed, 5)
        self.assertNames(completed, "set_height_limit")
        self.assertEqual(self.results_snapshot(), earlier)

    def test_a_call_the_server_never_answers_exits_five_naming_it_once_the_timeout_passes(self):
        self.configure("run_lvs", {"stall": True})
        started = time.monotonic()
        completed = self.capture_board("--agent", "A", constants={"CALL_TIMEOUT_S": 1.0})
        elapsed = time.monotonic() - started
        self.assertExit(completed, 5)
        self.assertNames(completed, "run_lvs")
        self.assertNames(completed, "within 1s")
        self.assertNoTraceback(completed)
        self.assertLess(elapsed, CHILD_TIMEOUT_SECONDS / 2, "the capture waited past its timeout")
        self.assertFalse(self.results.exists())
        self.assertServerShutDown()

    # -- the server is shut down on every path --------------------------------

    def test_the_server_is_shut_down_when_open_document_is_not_ok(self):
        self.configure("open_document", {"result": {"ok": False, "code": "parse-error",
                                                    "message": "Unreadable document: line 3."}})
        self.assertExit(self.capture_board("--agent", "A"), 3)
        self.assertServerShutDown()

    def test_the_server_is_shut_down_when_a_tool_errors(self):
        self.configure("run_drc", {"error": "the board has no outline"})
        self.assertExit(self.capture_board("--agent", "A"), 5)
        self.assertServerShutDown()

    def test_the_server_is_shut_down_when_the_height_limit_is_refused(self):
        self.configure("set_height_limit", {"result": {"ok": False, "message": "no"}})
        self.assertExit(self.capture_board("--agent", "A"), 5)
        self.assertServerShutDown()

    def test_the_server_is_shut_down_after_a_capture_that_succeeds(self):
        self.assertExit(self.capture_board("--agent", "A"), 0)
        self.assertServerShutDown()

    def test_a_grandchild_holding_the_servers_stdout_does_not_hang_the_capture(self):
        self.config["grandchild_holds_stdout_s"] = 120
        stub.write_config(self.config_path, self.config)
        self.addCleanup(self.kill_grandchild)
        completed = self.capture_board("--agent", "A", constants={"SHUTDOWN_TIMEOUT_S": 0.5},
                                       timeout=CHILD_TIMEOUT_SECONDS / 2)
        self.assertExit(completed, 0)
        self.assertIsNotNone(stub.grandchild_pid(self.server_log), "no grandchild was started")
        self.assertTrue(pid_alive(stub.grandchild_pid(self.server_log)),
                        "the grandchild was gone before the capture returned")
        self.assertEqual(sorted(os.listdir(self.results)),
                         sorted(f"{tool}.json" for tool in stub.CAPTURED_TOOLS))

    # -- project-relative paths ---------------------------------------------

    def test_captures_of_one_board_from_two_checkouts_differ_only_in_who_and_when(self):
        self.assertExit(self.capture_board("--agent", "agent-first"), 0)
        other = self.tmp / "another-checkout" / "project"
        (other / DOCUMENT).parent.mkdir(parents=True)
        shutil.copyfile(self.document, other / DOCUMENT)
        completed = self.capture_board("--agent", "agent-second", "--project-dir", str(other),
                                       cwd=self.tmp)
        self.assertExit(completed, 0)
        first_texts = self.result_texts()
        second_texts = self.result_texts(other / RESULTS)
        self.assertEqual(sorted(first_texts), sorted(second_texts))
        for name in first_texts:
            with self.subTest(file=name):
                self.assertEqual(self.stamped(first_texts[name]),
                                 self.stamped(second_texts[name]))

    def test_no_result_file_holds_the_capturers_absolute_path(self):
        completed = self.capture("capture", str(self.document), str(self.results),
                                 "--height-limit-mm", str(HEIGHT_LIMIT_MM), "--agent", "A")
        self.assertExit(completed, 0)
        for name, text in self.result_texts().items():
            with self.subTest(file=name):
                for absolute in {str(self.tmp), str(self.tmp.resolve())}:
                    self.assertNotIn(absolute, text)
        written = self.result_files()["open_document.json"]
        self.assertEqual(written["arguments"], {"path": DOCUMENT})

    def test_the_server_runs_in_the_project_dir_and_opens_the_document_from_there(self):
        elsewhere = self.tmp / "elsewhere"
        elsewhere.mkdir()
        completed = self.capture_board("--project-dir", str(self.project), cwd=elsewhere)
        self.assertExit(completed, 0)
        server_cwd = stub.started_cwd(self.server_log)
        if server_cwd is None:
            self.fail("the server never started")
        self.assertEqual(Path(server_cwd).resolve(), self.project.resolve())
        path = dict(stub.tool_calls(self.server_log))["open_document"]["path"]
        self.assertFalse(Path(path).is_absolute(), path)
        self.assertEqual((Path(server_cwd) / path).resolve(), self.document.resolve())

    # -- the wire -------------------------------------------------------------

    def test_answers_given_only_as_text_content_are_captured_verbatim(self):
        for tool in stub.DEFAULT_RESULTS:
            self.configure(tool, {"result": stub.DEFAULT_RESULTS[tool], "structured": False})
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        files = self.result_files()
        for tool in stub.CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                self.assertEqual(files[f"{tool}.json"]["result"], stub.DEFAULT_RESULTS[tool])

    def test_notifications_before_an_answer_are_skipped(self):
        self.config["notifications_before_answers"] = 3
        stub.write_config(self.config_path, self.config)
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        sent = stub.sent(self.server_log)
        self.assertEqual(len(sent), 3 * len(stub.tool_calls(self.server_log)), sent)
        for message in sent:
            self.assertNotIn("id", message)
        files = self.result_files()
        for tool in stub.CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                self.assertEqual(files[f"{tool}.json"]["result"], stub.DEFAULT_RESULTS[tool])

    def test_a_server_ping_under_the_calls_id_is_answered_and_never_taken_as_the_answer(self):
        self.config["ping_before_answers"] = True
        stub.write_config(self.config_path, self.config)
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 0)
        pings = [message for message in stub.sent(self.server_log)
                 if message.get("method") == "ping"]
        self.assertEqual(len(pings), len(stub.tool_calls(self.server_log)), pings)
        answers = [message for message in stub.received(self.server_log)
                   if "method" not in message]
        self.assertEqual(answers, [{"jsonrpc": "2.0", "id": ping["id"], "result": {}}
                                   for ping in pings])
        files = self.result_files()
        for tool in stub.CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                self.assertEqual(files[f"{tool}.json"]["result"], stub.DEFAULT_RESULTS[tool])

    # -- the results dir ----------------------------------------------------

    def test_the_results_dir_takes_the_umasks_directory_mode_and_nothing_is_left_beside_it(self):
        for umask, mode in ((0o022, 0o755), (0o027, 0o750)):
            with self.subTest(umask=oct(umask)):
                self.assertExit(self.capture_board("--agent", "A", umask=umask), 0)
                self.assertEqual(oct(stat.S_IMODE(self.results.stat().st_mode)), oct(mode))
                self.assertEqual(sorted(os.listdir(self.results.parent)),
                                 sorted([Path(DOCUMENT).name, Path(RESULTS).name]))

    def test_a_results_path_that_is_a_file_exits_five_naming_it_without_a_traceback(self):
        self.results.write_text("not a dir\n", encoding="utf-8")
        completed = self.capture_board("--agent", "A")
        self.assertExit(completed, 5)
        self.assertNames(completed, RESULTS)
        self.assertNoTraceback(completed)
        self.assertEqual(self.results.read_text(encoding="utf-8"), "not a dir\n")
        self.assertServerShutDown()

    def test_a_read_only_results_parent_exits_five_naming_the_results_dir_without_a_traceback(self):
        if os.geteuid() == 0:
            self.skipTest("root writes through a read-only directory")
        locked = self.project / "locked"
        locked.mkdir()
        locked.chmod(0o555)
        self.addCleanup(locked.chmod, 0o755)
        completed = self.capture("capture", DOCUMENT, "locked/results", "--agent", "A")
        self.assertExit(completed, 5)
        self.assertNames(completed, "locked/results")
        self.assertNoTraceback(completed)
        self.assertEqual(os.listdir(locked), [])

    # -- the command line -----------------------------------------------------

    def test_an_unknown_sub_command_exits_two_naming_capture(self):
        completed = self.capture("verify", DOCUMENT, RESULTS)
        self.assertExit(completed, 2)
        self.assertNames(completed, "capture")
        self.assertEqual(stub.read_log(self.server_log), [])


if __name__ == "__main__":
    unittest.main()
