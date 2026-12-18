"""`python -m crucible_gate.perfboard capture` against the real Perfboard
Studio 0.23.0 MCP server writes five result files carrying each check's own
answer, and the server it starts is headless.

Tier: integration, opt-in by presence. The server is the one Perfboard Studio
installs as a uv tool (`<uv tools dir>/perfboard-studio/bin/perfboard-studio-mcp`,
the tools dir being `$UV_TOOL_DIR`, else `$XDG_DATA_HOME/uv/tools`, else
`~/.local/share/uv/tools`); where it is absent the class is skipped, naming the
paths it looked at.

The board is `tests/fixtures/perfboard/led_board.perf` (made once with the real
server; see that directory's README): an LED, a 330 ohm resistor and a 2-pin
power header on a 12x8 board, routed, matching its schematic. Its tallest
parts are the LED (8.6 mm) and the header (8.5 mm), so an 8 mm height limit
puts exactly those two over it.

One capture runs for the class, as a real child process -- the package source
(`packages/crucible-gate/src`) on its `PYTHONPATH`, no bytecode written -- on a
scratch copy of the fixture in a project dir the class owns; the committed
fixture is never opened by the server. The capture's interpreter is a symlink
to this one in a directory the class owns, so "beside the interpreter" holds
nothing; its `PATH` holds only a launcher the class writes, which records the
environment and process id the server starts with and then `exec`s the real
server. The child's environment is built here, with a `DISPLAY`, a
`WAYLAND_DISPLAY` and `QT_QPA_PLATFORM=xcb` set, so a headless server is the
capture's doing; its `HOME`, caches and temp dir sit in the class's scratch dir.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_a_perfboard_capture_runs_against_the_real_perfboard_studio_server
"""

import hashlib
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from tests.client import pid_alive

REPO_ROOT = Path(__file__).resolve().parents[4]

PACKAGE_ROOT = REPO_ROOT / "packages" / "crucible-gate" / "src"

MODULE = "crucible_gate.perfboard"

SERVER_NAME = "perfboard-studio-mcp"

#: The Perfboard Studio release the fixture was made with.
PERFBOARD_STUDIO_VERSION = "0.23.0"

FIXTURE = REPO_ROOT / "tests" / "fixtures" / "perfboard" / "led_board.perf"

RESULT_FORMAT = "crucible-perfboard-result/2"

CAPTURED_TOOLS = ("open_document", "run_lvs", "run_drc", "run_erc", "check_heights")

DOCUMENT = "boards/led_board.perf"
RESULTS = "boards/led_board.perfboard-results"

AGENT = "real-server-capturer"

#: Under the LED's 8.6 mm and the header's 8.5 mm, over the resistor's 2.5 mm.
HEIGHT_LIMIT_MM = 8.0

#: A display no machine has, so a server that was handed it could open nothing.
ABSENT_DISPLAY = ":4093"
ABSENT_WAYLAND_DISPLAY = "wayland-absent-4093"

CHILD_TIMEOUT_SECONDS = 180
SERVER_GONE_TIMEOUT_SECONDS = 10.0


def _uv_tool_dirs():
    """Where uv keeps its tools, in the order uv itself looks."""
    dirs = []
    if os.environ.get("UV_TOOL_DIR"):
        dirs.append(Path(os.environ["UV_TOOL_DIR"]))
    if os.environ.get("XDG_DATA_HOME"):
        dirs.append(Path(os.environ["XDG_DATA_HOME"]) / "uv" / "tools")
    dirs.append(Path.home() / ".local" / "share" / "uv" / "tools")
    return dirs


def _server_candidates():
    return [directory / "perfboard-studio" / "bin" / SERVER_NAME for directory in _uv_tool_dirs()]


def _find_real_server():
    for candidate in _server_candidates():
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def _sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class APerfboardCaptureRunsAgainstTheRealPerfboardStudioServerTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        server = _find_real_server()
        if server is None:
            raise unittest.SkipTest(
                f"no real {SERVER_NAME} installed: looked for an executable at "
                f"{[str(path) for path in _server_candidates()]}; the real-server capture "
                f"needs Perfboard Studio {PERFBOARD_STUDIO_VERSION} installed as a uv tool")
        cls.real_server = server
        cls.fixture_digest_before = _sha256(FIXTURE)
        cls.tmp = Path(tempfile.mkdtemp(prefix="perfboard-real-capture-"))
        try:
            cls._capture_once()
        except BaseException:
            shutil.rmtree(cls.tmp, ignore_errors=True)
            raise

    @classmethod
    def _capture_once(cls):
        cls.project = cls.tmp / "project"
        cls.document = cls.project / DOCUMENT
        cls.document.parent.mkdir(parents=True)
        shutil.copyfile(FIXTURE, cls.document)
        cls.document_bytes = cls.document.read_bytes()
        cls.results = cls.project / RESULTS

        interpreter_dir = cls.tmp / "interpreter"
        interpreter_dir.mkdir()
        interpreter = interpreter_dir / "python"
        interpreter.symlink_to(sys.executable)

        cls.environment_log = cls.tmp / "server-environment.json"
        cls.pid_log = cls.tmp / "server-pid"
        launcher_dir = cls.tmp / "launcher-bin"
        launcher_dir.mkdir()
        launcher = launcher_dir / SERVER_NAME
        record = ("import json, os, sys; "
                  "open(sys.argv[1], 'w').write(json.dumps(dict(os.environ)))")
        launcher.write_text(
            "#!/bin/sh\n"
            f"echo $$ > {shlex.quote(str(cls.pid_log))}\n"
            f"{shlex.quote(sys.executable)} -I -c {shlex.quote(record)} "
            f"{shlex.quote(str(cls.environment_log))}\n"
            f"exec {shlex.quote(str(cls.real_server))} \"$@\"\n",
            encoding="utf-8")
        launcher.chmod(0o755)

        home = cls.tmp / "home"
        child_tmp = cls.tmp / "child-tmp"
        for directory in (home, child_tmp):
            directory.mkdir()
        environ = {
            "PATH": str(launcher_dir),
            "PYTHONPATH": str(PACKAGE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "HOME": str(home),
            "XDG_CONFIG_HOME": str(home / ".config"),
            "XDG_CACHE_HOME": str(home / ".cache"),
            "XDG_DATA_HOME": str(home / ".local" / "share"),
            "MPLCONFIGDIR": str(home / ".config" / "matplotlib"),
            "TMPDIR": str(child_tmp),
            "DISPLAY": ABSENT_DISPLAY,
            "WAYLAND_DISPLAY": ABSENT_WAYLAND_DISPLAY,
            "QT_QPA_PLATFORM": "xcb",
        }
        cls.completed = subprocess.run(
            [str(interpreter), "-m", MODULE, "capture", DOCUMENT, RESULTS,
             "--height-limit-mm", str(HEIGHT_LIMIT_MM), "--agent", AGENT],
            cwd=cls.project, env=environ, capture_output=True, text=True,
            timeout=CHILD_TIMEOUT_SECONDS, check=False)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # -- helpers ------------------------------------------------------------

    def require_capture(self):
        self.assertEqual(
            self.completed.returncode, 0,
            f"the capture against the real server exited {self.completed.returncode}\n"
            f"stdout:\n{self.completed.stdout}\nstderr:\n{self.completed.stderr}")

    def written(self, tool):
        self.require_capture()
        path = self.results / f"{tool}.json"
        self.assertTrue(path.is_file(), f"no {path.name} in {self.results}")
        return json.loads(path.read_text(encoding="utf-8"))

    def result(self, tool):
        answer = self.written(tool)["result"]
        self.assertIsInstance(answer, dict, f"{tool}'s result is not an object: {answer!r}")
        return answer

    def server_environment(self):
        self.assertTrue(self.environment_log.is_file(),
                        f"the real server was never started; stderr:\n{self.completed.stderr}")
        return json.loads(self.environment_log.read_text(encoding="utf-8"))

    # -- the files ------------------------------------------------------------

    def test_a_capture_against_the_real_server_writes_one_file_per_tool_and_exits_zero(self):
        self.require_capture()
        self.assertEqual(sorted(os.listdir(self.results)),
                         sorted(f"{tool}.json" for tool in CAPTURED_TOOLS))

    def test_each_file_names_the_real_servers_version_and_the_board_it_captured(self):
        digest = hashlib.sha256(self.document_bytes).hexdigest()
        for tool in CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                written = self.written(tool)
                self.assertEqual(written["format"], RESULT_FORMAT)
                self.assertEqual(written["tool"], tool)
                self.assertEqual(written["perfboard_studio_version"], PERFBOARD_STUDIO_VERSION)
                self.assertEqual(written["document"], DOCUMENT)
                self.assertEqual(written["document_sha256"], digest)
                self.assertEqual(written["captured_by"], AGENT)
                self.assertIn("netlist", written)
                self.assertIsNone(written["netlist"])
                self.assertIn("netlist_digest", written)
                self.assertIsNone(written["netlist_digest"])

    def test_open_document_opened_the_scratch_copy_and_answered_ok(self):
        written = self.written("open_document")
        self.assertIs(written["result"].get("ok"), True, written["result"])
        self.assertEqual(written["arguments"], {"path": DOCUMENT})
        self.assertEqual((self.project / written["arguments"]["path"]).resolve(),
                         self.document.resolve())

    def test_no_result_file_holds_the_capturers_absolute_path(self):
        self.require_capture()
        for tool in CAPTURED_TOOLS:
            with self.subTest(tool=tool):
                text = (self.results / f"{tool}.json").read_text(encoding="utf-8")
                for absolute in {str(self.tmp), str(self.tmp.resolve())}:
                    self.assertNotIn(absolute, text)

    # -- each check's own answer ------------------------------------------------

    def test_run_lvs_carries_its_verdict_for_a_board_that_matches_its_schematic(self):
        answer = self.result("run_lvs")
        self.assertLessEqual({"matches_schematic", "opens", "shorts", "issues"}, set(answer))
        self.assertEqual((answer["matches_schematic"], answer["opens"], answer["shorts"],
                          answer["issues"]), (True, 0, 0, []), answer)

    def test_run_drc_carries_its_counts_and_violations(self):
        answer = self.result("run_drc")
        self.assertLessEqual({"errors", "warnings", "violations"}, set(answer))
        self.assertEqual(answer["errors"], 0, answer)
        self.assertIsInstance(answer["warnings"], int)
        self.assertIsInstance(answer["violations"], list)

    def test_run_erc_carries_its_counts_and_findings_for_a_sound_circuit(self):
        answer = self.result("run_erc")
        self.assertLessEqual({"errors", "warnings", "findings"}, set(answer))
        self.assertEqual((answer["errors"], answer["warnings"], answer["findings"]),
                         (0, 0, []), answer)

    def test_check_heights_judges_the_board_against_the_height_limit_given(self):
        written = self.written("check_heights")
        self.assertEqual(written["arguments"], {"height_limit_mm": HEIGHT_LIMIT_MM})
        answer = written["result"]
        self.assertLessEqual({"height_limit_mm", "tallest_mm", "over_limit"}, set(answer))
        self.assertEqual(answer["height_limit_mm"], HEIGHT_LIMIT_MM, answer)
        self.assertEqual((answer["tallest_mm"], answer["tallest_ref"]), (8.6, "D1"), answer)
        self.assertEqual(sorted(answer["over_limit"]), ["D1", "J1"], answer)

    # -- headless, shut down, and nobody else's files -------------------------

    def test_the_real_server_starts_headless_whatever_display_the_caller_has(self):
        environment = self.server_environment()
        self.assertEqual(environment.get("QT_QPA_PLATFORM"), "offscreen")
        self.assertNotIn("DISPLAY", environment)
        self.assertNotIn("WAYLAND_DISPLAY", environment)

    def test_the_real_server_is_gone_once_the_capture_returns(self):
        self.require_capture()
        self.assertTrue(self.pid_log.is_file(), "the real server was never started")
        pid = int(self.pid_log.read_text(encoding="utf-8").strip())
        deadline = time.monotonic() + SERVER_GONE_TIMEOUT_SECONDS
        while pid_alive(pid) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(pid_alive(pid), f"the real server (pid {pid}) outlived the capture")

    def test_the_capture_leaves_the_board_and_the_committed_fixture_as_they_were(self):
        self.require_capture()
        self.assertEqual(self.document.read_bytes(), self.document_bytes)
        self.assertEqual(_sha256(FIXTURE), self.fixture_digest_before)
        tree = sorted(str(path.relative_to(self.project)) for path in self.project.rglob("*"))
        self.assertEqual(tree, sorted(["boards", DOCUMENT, RESULTS]
                                      + [f"{RESULTS}/{tool}.json" for tool in CAPTURED_TOOLS]))


#: The board whose nets came from the real `import_netlist` of `led_board.net`
#: (see `tests/fixtures/perfboard/README.md`).
NETLIST_BOARD_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "perfboard" / "led_board_from_netlist.perf"

NETLIST_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists"

NETLIST_DOCUMENT = "layout/led_board_from_netlist.perf"

#: Each capture's netlist, by what it is to the board: the one it was made
#: from; one with the same nets but another component set (R1's value and a
#: second resistor on no net); and one rewired (R2 in series, so `MID` has
#: other pins and `LED_A` is new).
NETLIST_CAPTURES = {
    "matching": "netlists/led_board.net",
    "changed components": "netlists/led_board-changed-circuit.net",
    "rewired": "netlists/led_board-rewired.net",
}

IMPORT_FILE = "netlist_import.json"


class ACaptureWithANetlistComparesTheRealServersNetsBeforeAndAfterTheImportTest(
        unittest.TestCase):
    """Three captures of the board made from `led_board.net`, each with
    `--netlist`, against the real server: each writes `netlist_import.json`
    from Perfboard Studio's own nets before and after the import, and none
    saves the document."""

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        server = _find_real_server()
        if server is None:
            raise unittest.SkipTest(
                f"no real {SERVER_NAME} installed: looked for an executable at "
                f"{[str(path) for path in _server_candidates()]}; the real-server capture "
                f"needs Perfboard Studio {PERFBOARD_STUDIO_VERSION} installed as a uv tool")
        cls.real_server = server
        cls.fixture_digest_before = _sha256(NETLIST_BOARD_FIXTURE)
        cls.tmp = Path(tempfile.mkdtemp(prefix="perfboard-real-netlist-capture-"))
        try:
            cls._capture_each()
        except BaseException:
            shutil.rmtree(cls.tmp, ignore_errors=True)
            raise

    @classmethod
    def _capture_each(cls):
        cls.project = cls.tmp / "project"
        cls.document = cls.project / NETLIST_DOCUMENT
        cls.document.parent.mkdir(parents=True)
        shutil.copyfile(NETLIST_BOARD_FIXTURE, cls.document)
        cls.document_bytes = cls.document.read_bytes()
        (cls.project / "netlists").mkdir()
        for netlist in NETLIST_CAPTURES.values():
            shutil.copyfile(NETLIST_FIXTURES / Path(netlist).name, cls.project / netlist)

        interpreter_dir = cls.tmp / "interpreter"
        interpreter_dir.mkdir()
        interpreter = interpreter_dir / "python"
        interpreter.symlink_to(sys.executable)
        launcher_dir = cls.tmp / "launcher-bin"
        launcher_dir.mkdir()
        launcher = launcher_dir / SERVER_NAME
        launcher.write_text(f"#!/bin/sh\nexec {shlex.quote(str(cls.real_server))} \"$@\"\n",
                            encoding="utf-8")
        launcher.chmod(0o755)
        home = cls.tmp / "home"
        child_tmp = cls.tmp / "child-tmp"
        for directory in (home, child_tmp):
            directory.mkdir()
        environ = {
            "PATH": str(launcher_dir),
            "PYTHONPATH": str(PACKAGE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "HOME": str(home),
            "XDG_CONFIG_HOME": str(home / ".config"),
            "XDG_CACHE_HOME": str(home / ".cache"),
            "XDG_DATA_HOME": str(home / ".local" / "share"),
            "MPLCONFIGDIR": str(home / ".config" / "matplotlib"),
            "TMPDIR": str(child_tmp),
        }
        cls.completed = {}
        cls.results = {}
        for case, netlist in NETLIST_CAPTURES.items():
            results = f"layout/{Path(netlist).stem}-results"
            cls.results[case] = cls.project / results
            cls.completed[case] = subprocess.run(
                [str(interpreter), "-m", MODULE, "capture", NETLIST_DOCUMENT, results,
                 "--netlist", netlist, "--agent", AGENT],
                cwd=cls.project, env=environ, capture_output=True, text=True,
                timeout=CHILD_TIMEOUT_SECONDS, check=False)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # -- helpers ------------------------------------------------------------

    def require_capture(self, case):
        completed = self.completed[case]
        self.assertEqual(
            completed.returncode, 0,
            f"the {case} capture against the real server exited {completed.returncode}\n"
            f"stdout:\n{completed.stdout}\nstderr:\n{completed.stderr}")

    def written(self, case, name):
        self.require_capture(case)
        path = self.results[case] / name
        self.assertTrue(path.is_file(), f"no {name} in {self.results[case]}")
        return json.loads(path.read_text(encoding="utf-8"))

    def comparison(self, case):
        written = self.written(case, IMPORT_FILE)
        result = written["result"]
        self.assertEqual(set(result), {"matches", "missing", "extra", "changed"}, result)
        return result

    @staticmethod
    def names(entries):
        return sorted(str(entry.get("name")) if isinstance(entry, dict) else str(entry)
                      for entry in entries)

    # -- the comparison --------------------------------------------------------

    def test_the_netlist_the_board_was_made_from_records_a_match(self):
        self.assertEqual(self.comparison("matching"),
                         {"matches": True, "missing": [], "extra": [], "changed": []})

    def test_a_rewired_netlist_records_no_match_naming_the_nets_it_rewires(self):
        result = self.comparison("rewired")
        self.assertIs(result["matches"], False, result)
        # The board's MID is D1.1 and R1.2; the rewired netlist's MID is R1.2
        # and R2.1, and its LED_A (D1.1, R2.2) the board does not have.
        self.assertEqual(self.names(result["changed"]), ["MID"], result)
        self.assertEqual(self.names(result["missing"] + result["extra"]), ["LED_A"], result)

    def test_a_netlist_with_other_components_but_the_same_nets_matches_under_another_digest(self):
        self.assertEqual(self.comparison("changed components"),
                         {"matches": True, "missing": [], "extra": [], "changed": []})
        matching = self.written("matching", IMPORT_FILE)
        changed = self.written("changed components", IMPORT_FILE)
        self.assertRegex(matching["netlist_digest"], r"^[0-9a-f]{64}$")
        self.assertRegex(changed["netlist_digest"], r"^[0-9a-f]{64}$")
        self.assertNotEqual(changed["netlist_digest"], matching["netlist_digest"])

    # -- the provenance -------------------------------------------------------

    def test_every_file_of_each_capture_names_its_netlist_under_format_two(self):
        for case, netlist in NETLIST_CAPTURES.items():
            self.require_capture(case)
            names = sorted(os.listdir(self.results[case]))
            self.assertEqual(names, sorted([*(f"{tool}.json" for tool in CAPTURED_TOOLS),
                                            IMPORT_FILE]))
            digests = set()
            for name in names:
                with self.subTest(case=case, file=name):
                    written = self.written(case, name)
                    self.assertEqual(written["format"], RESULT_FORMAT)
                    self.assertEqual(written["document"], NETLIST_DOCUMENT)
                    self.assertEqual(written["netlist"], netlist)
                    digests.add(written["netlist_digest"])
            self.assertEqual(len(digests), 1, f"the {case} capture's files disagree: {digests}")

    # -- never saved -----------------------------------------------------------

    def test_the_board_and_the_committed_fixture_are_unchanged_after_every_capture(self):
        for case in NETLIST_CAPTURES:
            self.require_capture(case)
        self.assertEqual(self.document.read_bytes(), self.document_bytes)
        self.assertEqual(_sha256(NETLIST_BOARD_FIXTURE), self.fixture_digest_before)


if __name__ == "__main__":
    unittest.main()
