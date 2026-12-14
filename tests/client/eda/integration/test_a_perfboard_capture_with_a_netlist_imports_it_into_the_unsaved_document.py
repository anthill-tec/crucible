"""`python -m crucible_gate.perfboard capture <document> <results dir>
--netlist <net>` proves the layout's nets are the netlist's: after the five
results are captured it asks the open document for its nets, imports the
netlist into it, asks again, and writes the comparison as a sixth file,
`netlist_import.json` -- never saving the document.

Tier: integration. Every test runs the capture as a real child process -- the
package source (`packages/crucible-gate/src`) on its `PYTHONPATH`, no bytecode
written -- against the stub `perfboard-studio-mcp`
(`tests/client/perfboard_studio_mcp_stub.py`), which records every call in
order and, like the real server, writes the document over when
`save_document` is called. The document is a temp file of fixed bytes; the
netlists are the committed SKiDL fixtures (`tests/fixtures/skidl-netlists/`),
copied into the test's own project dir.

- The conversation: `open_document`, `run_lvs`, `run_drc`, `run_erc`,
  `check_heights`, then `get_nets`, `import_netlist(<net>)`, `get_nets`; no
  `save_document`, and the document's bytes are unchanged.
- The sixth file: `netlist_import.json`, in the result format, its `result`
  exactly `{"matches", "missing", "extra", "changed"}`; the two `get_nets`
  answers are compared as net name -> set of `REF.PIN`, so order, ids and
  net classes do not count, and a net whose pins differ, or that only one
  answer holds, is named.
- The provenance: every file states format `crucible-perfboard-result/2`,
  `netlist` (the project-relative path) and `netlist_digest` (the digest of
  the netlist's canonical form, `netlist_digest(canonical_netlist(...))`).
- Without `--netlist`: `netlist` and `netlist_digest` are null, there is no
  sixth file, and neither netlist tool is called.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_a_perfboard_capture_with_a_netlist_imports_it_into_the_unsaved_document
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client import perfboard_studio_mcp_stub as stub

REPO_ROOT = Path(__file__).resolve().parents[4]

PACKAGE_ROOT = REPO_ROOT / "packages" / "crucible-gate" / "src"

NETLIST_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists"

MODULE = "crucible_gate.perfboard"

RESULT_FORMAT = "crucible-perfboard-result/2"

#: Every result file's keys, the sixth file's among them; `netlist_tool` is
#: the netlist header's tool string.
RESULT_KEYS = {"format", "tool", "arguments", "perfboard_studio_version", "document",
               "document_sha256", "netlist", "netlist_digest", "netlist_tool", "captured_at",
               "captured_by", "result"}

#: The comparison's keys, exactly.
COMPARISON_KEYS = {"matches", "missing", "extra", "changed"}

IMPORT_FILE = "netlist_import.json"

#: The tools a capture with a netlist calls, in order (`set_height_limit` aside).
CALLS_WITH_A_NETLIST = (*stub.CAPTURED_TOOLS, "get_nets", "import_netlist", "get_nets")

SERVER_VERSION = "0.23.4"

HEIGHT_LIMIT_MM = 21.6

DOCUMENT_BYTES = ('{"format": "perfboard-studio/3",\r\n "name": "led board µ",\r\n'
                  ' "parts": []}\r\n').encode()

DOCUMENT = "boards/main.perf"
RESULTS = "boards/main.perfboard-results"
NETLIST = "netlists/led_board.net"
OTHER_NETLIST = "netlists/led_board-rewired.net"

AGENT = "netlist-capturer"

CHILD_TIMEOUT_SECONDS = 60

#: Prints `netlist_digest(canonical_netlist(<text of argv[1]>, argv[1]))`.
DIGEST_SCRIPT = (
    "import sys\n"
    "from pathlib import Path\n"
    "from crucible_gate.perfboard import canonical_netlist, netlist_digest\n"
    "text = Path(sys.argv[1]).read_text(encoding='utf-8')\n"
    "print(netlist_digest(canonical_netlist(text, sys.argv[1])))\n"
)


def _net(net_id, name, net_class, pins):
    return {"id": net_id, "name": name, "net_class": net_class, "pins": list(pins),
            "current_a": None, "voltage_v": None}


def _get_nets_answer(*nets):
    """`get_nets`' answer as the SDK wraps a list return."""
    return {"result": list(nets)}


#: The document's nets before the import.
NETS_BEFORE = _get_nets_answer(
    _net("net-1", "GND", "ground", ["D1.2"]),
    _net("net-2", "MID", "signal", ["D1.1", "R1.2"]),
    _net("net-3", "VCC", "power", ["R1.1"]),
    _net("net-4", "SPARE", "signal", ["J1.1", "J1.2"]),
)

#: The same nets, listed in another order, their pins in another order, with
#: other ids and net classes: the same circuit.
NETS_BEFORE_REORDERED = _get_nets_answer(
    _net("net-7", "VCC", "signal", ["R1.1"]),
    _net("net-8", "SPARE", "default", ["J1.2", "J1.1"]),
    _net("net-9", "MID", "default", ["R1.2", "D1.1"]),
    _net("net-6", "GND", "signal", ["D1.2"]),
)

#: The nets after importing a rewired netlist: `MID`'s pins differ, `LED_A`
#: is only here, `SPARE` only before; `GND` and `VCC` are unchanged.
NETS_AFTER_REWIRING = _get_nets_answer(
    _net("net-1", "GND", "ground", ["D1.2"]),
    _net("net-2", "LED_A", "signal", ["D1.1", "R2.2"]),
    _net("net-3", "MID", "signal", ["R1.2", "R2.1"]),
    _net("net-4", "VCC", "power", ["R1.1"]),
)


def _names(entries):
    """The net names a comparison list holds: each entry is a net's name, or
    an object naming it under `name`."""
    names = []
    for entry in entries:
        if isinstance(entry, dict):
            names.append(entry.get("name"))
        else:
            names.append(entry)
    return names


class _NetlistCaptureCase(unittest.TestCase):
    """A project dir holding the document and the netlists, the stub alone on
    `PATH`, and the capture run as a child process."""

    maxDiff = 8000

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="perfboard-netlist-capture-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.project = self.tmp / "project"
        self.document = self.project / DOCUMENT
        self.document.parent.mkdir(parents=True)
        self.document.write_bytes(DOCUMENT_BYTES)
        self.results = self.project / RESULTS
        (self.project / "netlists").mkdir()
        shutil.copyfile(NETLIST_FIXTURES / "led_board.net", self.project / NETLIST)
        shutil.copyfile(NETLIST_FIXTURES / "led_board-rewired.net", self.project / OTHER_NETLIST)
        self.netlist_bytes = (self.project / NETLIST).read_bytes()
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

    def environment(self):
        return {
            "PATH": str(self.server_bin),
            "PYTHONPATH": str(PACKAGE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "TMPDIR": str(self.child_tmp),
            "HOME": str(self.tmp),
        }

    def configure(self, tool, behaviour):
        self.config["tools"][tool] = behaviour
        stub.write_config(self.config_path, self.config)

    def answer_get_nets(self, *answers):
        """The stub answers its first `get_nets` with the first, and so on."""
        self.configure("get_nets", {"results": list(answers)})

    def capture(self, *extra):
        return subprocess.run(
            [str(self.interpreter), "-m", MODULE, "capture", DOCUMENT, RESULTS,
             "--height-limit-mm", str(HEIGHT_LIMIT_MM), "--agent", AGENT, *extra],
            cwd=self.project, env=self.environment(), capture_output=True, text=True,
            timeout=CHILD_TIMEOUT_SECONDS, check=False)

    def capture_with_netlist(self, netlist=NETLIST):
        return self.capture("--netlist", netlist)

    def assertExit(self, completed, status):
        self.assertEqual(completed.returncode, status,
                         f"exit {completed.returncode}, expected {status}\n"
                         f"stdout:\n{completed.stdout}\nstderr:\n{completed.stderr}")

    def result_files(self):
        return {path.name: json.loads(path.read_text(encoding="utf-8"))
                for path in sorted(self.results.iterdir())}

    def comparison(self):
        files = self.result_files()
        self.assertIn(IMPORT_FILE, files, f"no {IMPORT_FILE} among {sorted(files)}")
        written = files[IMPORT_FILE]
        result = written.get("result")
        self.assertIsInstance(result, dict, f"{IMPORT_FILE}'s result is not an object: {written}")
        self.assertEqual(set(result), COMPARISON_KEYS, result)
        return result

    def called(self):
        """The names of the tools the stub was asked for, `set_height_limit` aside."""
        return [name for name, _ in stub.tool_calls(self.server_log) if name != "set_height_limit"]

    def expected_digest(self, netlist):
        """`netlist_digest(canonical_netlist(...))` of `netlist`, from the
        package source, in a child of its own."""
        completed = subprocess.run(
            [str(self.interpreter), "-c", DIGEST_SCRIPT, str(netlist)],
            env=self.environment(), capture_output=True, text=True,
            timeout=CHILD_TIMEOUT_SECONDS, check=False)
        self.assertEqual(completed.returncode, 0,
                         f"the digest of {netlist} could not be taken:\n{completed.stderr}")
        return completed.stdout.strip().splitlines()[-1]


class APerfboardCaptureWithANetlistImportsItIntoTheUnsavedDocumentTest(_NetlistCaptureCase):

    # -- the conversation ----------------------------------------------------

    def test_the_five_tools_come_first_then_get_nets_import_netlist_get_nets(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        self.assertEqual(self.called(), list(CALLS_WITH_A_NETLIST))

    def test_import_netlist_is_handed_the_netlist_the_capture_was_given(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        imports = [arguments for name, arguments in stub.tool_calls(self.server_log)
                   if name == "import_netlist"]
        self.assertEqual(len(imports), 1, imports)
        given = Path(imports[0]["path"])
        if not given.is_absolute():
            server_cwd = stub.started_cwd(self.server_log)
            if server_cwd is None:
                self.fail("the server never started")
            given = Path(server_cwd) / given
        self.assertEqual(given.resolve(), (self.project / NETLIST).resolve())

    def test_the_document_is_never_saved_and_its_bytes_are_unchanged(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        self.assertNotIn("save_document", self.called())
        self.assertEqual(stub.saved_paths(self.server_log), [])
        self.assertEqual(self.document.read_bytes(), DOCUMENT_BYTES)
        self.assertEqual((self.project / NETLIST).read_bytes(), self.netlist_bytes)

    # -- the sixth file ------------------------------------------------------

    def test_a_capture_with_a_netlist_writes_netlist_import_json_beside_the_five(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        self.assertEqual(sorted(os.listdir(self.results)),
                         sorted([*(f"{tool}.json" for tool in stub.CAPTURED_TOOLS), IMPORT_FILE]))

    def test_netlist_import_json_is_in_the_result_format(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        written = self.result_files()[IMPORT_FILE]
        self.assertEqual(set(written), RESULT_KEYS)
        self.assertEqual(written["format"], RESULT_FORMAT)
        self.assertEqual(written["perfboard_studio_version"], SERVER_VERSION)
        self.assertEqual(written["document"], DOCUMENT)
        self.assertEqual(written["captured_by"], AGENT)

    def test_unchanged_nets_are_recorded_as_a_match_naming_no_net(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        self.assertEqual(self.comparison(),
                         {"matches": True, "missing": [], "extra": [], "changed": []})

    def test_nets_compared_as_sets_match_whatever_their_order_ids_and_classes(self):
        self.answer_get_nets(NETS_BEFORE, NETS_BEFORE_REORDERED)
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        self.assertEqual(self.comparison(),
                         {"matches": True, "missing": [], "extra": [], "changed": []})

    def test_a_second_get_nets_that_differs_is_no_match_naming_each_differing_net(self):
        self.answer_get_nets(NETS_BEFORE, NETS_AFTER_REWIRING)
        completed = self.capture_with_netlist(OTHER_NETLIST)
        self.assertExit(completed, 0)
        result = self.comparison()
        self.assertIs(result["matches"], False, result)
        missing, extra, changed = (_names(result[key]) for key in ("missing", "extra", "changed"))
        # MID is in both answers with other pins; LED_A is in one answer only,
        # SPARE in the other only; GND and VCC are the same in both.
        self.assertEqual(changed, ["MID"], result)
        self.assertEqual(sorted(missing + extra), ["LED_A", "SPARE"], result)
        self.assertEqual(len(missing), 1, result)
        self.assertEqual(len(extra), 1, result)
        for unchanged in ("GND", "VCC"):
            self.assertNotIn(unchanged, missing + extra + changed, result)

    # -- the provenance -------------------------------------------------------

    def test_every_file_records_the_netlist_and_the_digest_of_its_canonical_form(self):
        completed = self.capture_with_netlist()
        self.assertExit(completed, 0)
        digest = self.expected_digest(self.project / NETLIST)
        files = self.result_files()
        self.assertEqual(len(files), len(stub.CAPTURED_TOOLS) + 1, sorted(files))
        for name, written in files.items():
            with self.subTest(file=name):
                self.assertEqual(written["format"], RESULT_FORMAT)
                self.assertEqual(written["netlist"], NETLIST)
                self.assertEqual(written["netlist_digest"], digest)

    def test_another_netlist_records_its_own_path_and_digest(self):
        completed = self.capture_with_netlist(OTHER_NETLIST)
        self.assertExit(completed, 0)
        digest = self.expected_digest(self.project / OTHER_NETLIST)
        self.assertNotEqual(digest, self.expected_digest(self.project / NETLIST))
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertEqual(written["netlist"], OTHER_NETLIST)
                self.assertEqual(written["netlist_digest"], digest)

    def test_an_absolute_netlist_is_still_recorded_relative_to_the_project_dir(self):
        completed = self.capture_with_netlist(str(self.project / NETLIST))
        self.assertExit(completed, 0)
        for name, written in self.result_files().items():
            with self.subTest(file=name):
                self.assertEqual(written["netlist"], NETLIST)

    def test_no_file_holds_the_capturers_absolute_path(self):
        completed = self.capture_with_netlist(str(self.project / NETLIST))
        self.assertExit(completed, 0)
        for path in sorted(self.results.iterdir()):
            with self.subTest(file=path.name):
                text = path.read_text(encoding="utf-8")
                for absolute in {str(self.tmp), str(self.tmp.resolve())}:
                    self.assertNotIn(absolute, text)

    # -- without a netlist ----------------------------------------------------

    def test_without_a_netlist_every_file_states_a_null_netlist_and_digest(self):
        completed = self.capture()
        self.assertExit(completed, 0)
        files = self.result_files()
        self.assertEqual(len(files), len(stub.CAPTURED_TOOLS), sorted(files))
        for name, written in files.items():
            with self.subTest(file=name):
                self.assertEqual(written["format"], RESULT_FORMAT)
                self.assertIn("netlist", written)
                self.assertIsNone(written["netlist"])
                self.assertIn("netlist_digest", written)
                self.assertIsNone(written["netlist_digest"])

    def test_without_a_netlist_no_sixth_file_is_written_and_no_netlist_tool_called(self):
        completed = self.capture()
        self.assertExit(completed, 0)
        self.assertNotIn(IMPORT_FILE, os.listdir(self.results))
        self.assertEqual(self.called(), list(stub.CAPTURED_TOOLS))
        self.assertEqual(stub.saved_paths(self.server_log), [])

    # -- a failing import -----------------------------------------------------

    def test_an_import_netlist_that_errors_exits_five_naming_it_and_writes_nothing(self):
        self.configure("import_netlist", {"error": "cannot read the netlist"})
        completed = self.capture_with_netlist()
        self.assertExit(completed, 5)
        output = completed.stdout + completed.stderr
        self.assertIn("import_netlist", output)
        self.assertNotIn("Traceback", completed.stderr, completed.stderr)
        self.assertFalse(self.results.exists(), sorted(os.listdir(self.results.parent)))
        self.assertEqual(stub.saved_paths(self.server_log), [])
        self.assertEqual(self.document.read_bytes(), DOCUMENT_BYTES)

    def test_an_import_netlist_that_refuses_exits_five_naming_it_and_writes_nothing(self):
        # Refused in its answer, not raised: no `isError`, and the nets are left
        # as they were, so both `get_nets` answers agree.
        self.configure("import_netlist", {"result": {
            "ok": False, "description": "the netlist names no footprint for R1"}})
        completed = self.capture_with_netlist()
        self.assertExit(completed, 5)
        output = completed.stdout + completed.stderr
        self.assertIn("import_netlist", output)
        self.assertIn("the netlist names no footprint for R1", output)
        self.assertNotIn("Traceback", completed.stderr, completed.stderr)
        self.assertFalse(self.results.exists(), sorted(os.listdir(self.results.parent)))
        self.assertEqual(stub.saved_paths(self.server_log), [])
        self.assertEqual(self.document.read_bytes(), DOCUMENT_BYTES)


if __name__ == "__main__":
    unittest.main()
