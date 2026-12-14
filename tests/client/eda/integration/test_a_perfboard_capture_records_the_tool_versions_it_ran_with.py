"""A Perfboard capture records the tool versions it ran with: the Perfboard
Studio server's version (falling back to `open_document`'s status), a flag
when that server is not the capture interpreter's own install, and the
netlist header's tool string.

- **The fallback.** Every result file records `perfboard_studio_version`, the
  server's `initialize().serverInfo.version`. When `serverInfo` states no
  version, the capture records `open_document`'s `result.status.version` --
  where Perfboard Studio 0.23.0 states it; a server stating neither records
  `null`.
- **The server/venv split.** When the running server's `serverInfo.version`
  differs from the capture interpreter's own `perfboard-studio` metadata
  (`importlib.metadata`), the capture says so, naming both versions; the
  record still holds the server's version, and the capture still writes its
  files and exits 0. Equal versions, and no `perfboard-studio` distribution
  in the interpreter, are silent.
- **`netlist_tool`.** With `--netlist`, every result file records the `.net`
  header's `(design (tool "..."))` string VERBATIM as `netlist_tool`
  (`"SKiDL (3.0.0)"`); a KiCad/Eeschema netlist's tool string is recorded the
  same way. Without `--netlist` the key is present and `null`.
- **SKiDL is recorded, never warned on.** A header naming an older SKiDL than
  the one the capture interpreter holds is recorded as the header states it,
  and the capture says nothing about SKiDL.

Tier: integration. Every test runs the capture as a real child process -- the
package source (`packages/crucible-gate/src`) on its `PYTHONPATH`, no bytecode
written -- against the stub `perfboard-studio-mcp`
(`tests/client/perfboard_studio_mcp_stub.py`) alone on `PATH`. The capture
interpreter's installed distributions are played by fake `*.dist-info`
directories (a `METADATA` naming the distribution and its version) in a
scratch dir on that same `PYTHONPATH`, which `importlib.metadata` reads as
installed. The netlists are the committed SKiDL fixtures
(`tests/fixtures/skidl-netlists/`), copied -- and for the KiCad and the
older-SKiDL cases, their header's tool string rewritten -- into the test's own
project dir.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_a_perfboard_capture_records_the_tool_versions_it_ran_with
"""

import json
import os
import re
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

#: The version the stub's `initialize` states, unless a test omits it.
SERVER_VERSION = "0.23.4"
#: A version the capture interpreter's own `perfboard-studio` holds when it
#: is not the running server's.
VENV_VERSION = "0.24.1"
#: What `open_document`'s status states as the version (the fallback).
STATUS_VERSION = "0.23.9"

#: The tool string every committed SKiDL fixture's header states.
SKIDL_TOOL = "SKiDL (3.0.0)"
#: A KiCad netlist's tool string, as Eeschema writes it.
EESCHEMA_TOOL = "Eeschema 8.0.4"
#: A SKiDL newer than the header's, held by the capture interpreter.
INSTALLED_SKIDL = "3.1.0"

HEIGHT_LIMIT_MM = 21.6

DOCUMENT_BYTES = b'{"format": "perfboard-studio/3", "name": "led board", "parts": []}\n'

DOCUMENT = "boards/main.perf"
RESULTS = "boards/main.perfboard-results"
NETLIST = "netlists/led_board.net"
EESCHEMA_NETLIST = "netlists/led_board-eeschema.net"

AGENT = "version-capturer"

CHILD_TIMEOUT_SECONDS = 60

#: The header line every committed SKiDL fixture holds.
SKIDL_TOOL_LINE = f'(tool "{SKIDL_TOOL}")'


def _open_document_answer(status_version):
    """`open_document`'s answer in Perfboard Studio 0.23.0's shape, its
    `status.version` `status_version` (None: the status states none)."""
    answer = json.loads(json.dumps(stub.DEFAULT_RESULTS["open_document"]))
    if status_version is not None:
        answer["status"]["version"] = status_version
    else:
        answer["status"].pop("version", None)
    return answer


class _VersionCaptureCase(unittest.TestCase):
    """A project dir holding the document and a netlist, the stub alone on
    `PATH`, the capture run as a child process, and a scratch `site` dir on
    its `PYTHONPATH` playing the interpreter's installed distributions."""

    maxDiff = 8000

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="perfboard-version-capture-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.project = self.tmp / "project"
        self.document = self.project / DOCUMENT
        self.document.parent.mkdir(parents=True)
        self.document.write_bytes(DOCUMENT_BYTES)
        self.results = self.project / RESULTS
        (self.project / "netlists").mkdir()
        shutil.copyfile(NETLIST_FIXTURES / "led_board.net", self.project / NETLIST)
        self.site = self.tmp / "site"
        self.site.mkdir()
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

    # -- the setting ----------------------------------------------------------

    def environment(self):
        return {
            "PATH": str(self.server_bin),
            "PYTHONPATH": os.pathsep.join([str(PACKAGE_ROOT), str(self.site)]),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONNOUSERSITE": "1",
            "TMPDIR": str(self.child_tmp),
            "HOME": str(self.tmp),
        }

    def install_distribution(self, name, version):
        """`name` at `version` among the capture interpreter's installed
        distributions: a `<name>-<version>.dist-info` whose `METADATA` states
        them."""
        dist_info = self.site / f"{name.replace('-', '_')}-{version}.dist-info"
        dist_info.mkdir()
        (dist_info / "METADATA").write_text(
            f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n", encoding="utf-8")

    def configure(self, **settings):
        self.config.update(settings)
        stub.write_config(self.config_path, self.config)

    def answer_open_document(self, status_version):
        self.config["tools"]["open_document"] = {"result": _open_document_answer(status_version)}
        stub.write_config(self.config_path, self.config)

    def netlist_with_tool(self, relative, tool):
        """A copy of the LED board's netlist at `relative`, its header's tool
        string `tool`; nothing else in it differs."""
        text = (NETLIST_FIXTURES / "led_board.net").read_text(encoding="utf-8")
        self.assertEqual(text.count(SKIDL_TOOL_LINE), 1, f"fixture broken: no single {SKIDL_TOOL_LINE}")
        (self.project / relative).write_text(
            text.replace(SKIDL_TOOL_LINE, f'(tool "{tool}")'), encoding="utf-8")
        return relative

    # -- the drive ------------------------------------------------------------

    def capture(self, *extra):
        return subprocess.run(
            [str(self.interpreter), "-m", MODULE, "capture", DOCUMENT, RESULTS,
             "--height-limit-mm", str(HEIGHT_LIMIT_MM), "--agent", AGENT, *extra],
            cwd=self.project, env=self.environment(), capture_output=True, text=True,
            timeout=CHILD_TIMEOUT_SECONDS, check=False)

    def captured(self, *extra):
        """Run the capture, assert it exits 0, and return it."""
        completed = self.capture(*extra)
        self.assertEqual(completed.returncode, 0,
                         f"exit {completed.returncode}, expected 0\n"
                         f"stdout:\n{completed.stdout}\nstderr:\n{completed.stderr}")
        return completed

    def result_files(self):
        files = {path.name: json.loads(path.read_text(encoding="utf-8"))
                 for path in sorted(self.results.iterdir())}
        self.assertGreaterEqual(len(files), len(stub.CAPTURED_TOOLS),
                                f"the capture wrote every tool's file: {sorted(files)}")
        return files

    def recorded(self, key):
        """`{file: value}` of `key` across every result file, after asserting
        each file holds the key."""
        files = self.result_files()
        lacking = sorted(name for name, written in files.items() if key not in written)
        self.assertEqual(lacking, [], f"these result files record no {key!r} key")
        return {name: written[key] for name, written in files.items()}

    def assert_every_file_records(self, key, value):
        values = self.recorded(key)
        self.assertEqual(values, dict.fromkeys(values, value),
                         f"every result file records {key} = {value!r}")

    @staticmethod
    def said(completed):
        """Every line the capture printed, stdout and stderr."""
        return completed.stdout.splitlines() + completed.stderr.splitlines()


class AServerStatingNoVersionFallsBackToOpenDocumentsStatusTest(_VersionCaptureCase):
    """AC7: N1 -- the fallback reads `open_document`'s `result.status.version`."""

    def test_a_server_info_without_a_version_records_open_documents_status_version(self):
        self.configure(server_version_omitted=True)
        self.answer_open_document(STATUS_VERSION)
        self.captured()
        self.assert_every_file_records("perfboard_studio_version", STATUS_VERSION)

    def test_a_server_info_whose_version_is_null_records_open_documents_status_version(self):
        self.configure(server_version=None)
        self.answer_open_document(STATUS_VERSION)
        self.captured()
        self.assert_every_file_records("perfboard_studio_version", STATUS_VERSION)

    def test_the_fallback_reaches_netlist_import_json_too(self):
        self.configure(server_version_omitted=True)
        self.answer_open_document(STATUS_VERSION)
        self.captured("--netlist", NETLIST)
        values = self.recorded("perfboard_studio_version")
        self.assertIn("netlist_import.json", values, f"the sixth file is written: {sorted(values)}")
        self.assertEqual(values["netlist_import.json"], STATUS_VERSION)

    def test_a_server_stating_neither_records_null(self):
        """Regression pin: with neither stated the record is `null` (AC6's case)."""
        self.configure(server_version_omitted=True)
        self.answer_open_document(None)
        self.captured()
        self.assert_every_file_records("perfboard_studio_version", None)

    def test_a_stated_server_info_version_is_recorded_over_the_status_version(self):
        """Regression pin: the fallback is only a fallback."""
        self.answer_open_document(STATUS_VERSION)
        self.captured()
        self.assert_every_file_records("perfboard_studio_version", SERVER_VERSION)


class TheCaptureFlagsAServerThatIsNotItsInterpretersOwnTest(_VersionCaptureCase):
    """AC8: the running server's version against the capture interpreter's
    `perfboard-studio` metadata."""

    def test_a_server_version_other_than_the_interpreters_is_flagged_naming_both(self):
        self.install_distribution("perfboard-studio", VENV_VERSION)
        completed = self.captured()
        naming_both = [line for line in self.said(completed)
                       if SERVER_VERSION in line and VENV_VERSION in line]
        self.assertEqual(len(naming_both), 1,
                         f"the capture says once that the server ({SERVER_VERSION}) is not the "
                         f"interpreter's perfboard-studio ({VENV_VERSION}), naming both; it said:\n"
                         f"{self.said(completed)}")

    def test_a_flagged_split_still_records_the_servers_version_and_writes_every_file(self):
        self.install_distribution("perfboard-studio", VENV_VERSION)
        completed = self.captured()
        self.assertTrue(any(VENV_VERSION in line for line in self.said(completed)),
                        f"the split is flagged, naming {VENV_VERSION}: {self.said(completed)}")
        self.assertEqual(sorted(os.listdir(self.results)),
                         sorted(f"{tool}.json" for tool in stub.CAPTURED_TOOLS))
        self.assert_every_file_records("perfboard_studio_version", SERVER_VERSION)

    def test_an_interpreter_holding_the_servers_own_version_says_nothing_of_versions(self):
        """Regression pin: equal versions are silent."""
        self.install_distribution("perfboard-studio", SERVER_VERSION)
        completed = self.captured()
        self.assertEqual(completed.stderr, "", "the capture says nothing on stderr")
        self.assertEqual([line for line in self.said(completed) if SERVER_VERSION in line], [],
                         "no line names the Perfboard Studio version")

    def test_an_interpreter_without_perfboard_studio_says_nothing_of_versions(self):
        """Regression pin: an absent distribution is silent."""
        completed = self.captured()
        self.assertEqual(completed.stderr, "", "the capture says nothing on stderr")
        self.assertEqual([line for line in self.said(completed) if SERVER_VERSION in line], [],
                         "no line names the Perfboard Studio version")


class TheNetlistsToolStringIsRecordedVerbatimTest(_VersionCaptureCase):
    """AC9: `netlist_tool`, only with `--netlist`."""

    def test_a_skidl_netlist_records_its_header_tool_string_in_every_file(self):
        self.captured("--netlist", NETLIST)
        values = self.recorded("netlist_tool")
        self.assertIn("netlist_import.json", values, f"the sixth file is written: {sorted(values)}")
        self.assertEqual(values, dict.fromkeys(values, SKIDL_TOOL),
                         f"every file records netlist_tool = {SKIDL_TOOL!r}")

    def test_an_eeschema_netlist_records_its_header_tool_string_the_same_way(self):
        netlist = self.netlist_with_tool(EESCHEMA_NETLIST, EESCHEMA_TOOL)
        self.captured("--netlist", netlist)
        self.assert_every_file_records("netlist_tool", EESCHEMA_TOOL)

    def test_without_a_netlist_every_file_records_netlist_tool_as_null(self):
        self.captured()
        self.assert_every_file_records("netlist_tool", None)

    def test_netlist_tool_leaves_the_recorded_netlist_digest_as_the_circuits(self):
        """The Eeschema copy holds the LED board's circuit: its digest is the
        SKiDL original's, whatever tool string the header names."""
        netlist = self.netlist_with_tool(EESCHEMA_NETLIST, EESCHEMA_TOOL)
        self.captured("--netlist", netlist)
        self.assert_every_file_records(
            "netlist_digest", "b6ab7be8b9fe7ef33796159a9c5b3f2318c206426815edf1e0ee6e9c0510d31e")
        self.assert_every_file_records("netlist_tool", EESCHEMA_TOOL)


class ASkidlDifferenceIsRecordedAndNeverWarnedOnTest(_VersionCaptureCase):
    """AC12, the capture's side: the header names an older SKiDL than the
    interpreter holds (the write-back case)."""

    def test_the_header_s_skidl_is_recorded_not_the_installed_one(self):
        self.install_distribution("skidl", INSTALLED_SKIDL)
        self.captured("--netlist", NETLIST)
        self.assert_every_file_records("netlist_tool", SKIDL_TOOL)

    def test_an_older_skidl_in_the_header_is_never_warned_on(self):
        """Regression pin: the capture says nothing about SKiDL."""
        self.install_distribution("skidl", INSTALLED_SKIDL)
        self.install_distribution("perfboard-studio", SERVER_VERSION)
        completed = self.captured("--netlist", NETLIST)
        self.assertEqual(completed.stderr, "", "the capture says nothing on stderr")
        skidl_lines = [line for line in self.said(completed)
                       if re.search(r"skidl", line, re.IGNORECASE) or INSTALLED_SKIDL in line]
        self.assertEqual(skidl_lines, [], "no line speaks of SKiDL or its version")


if __name__ == "__main__":
    unittest.main()
