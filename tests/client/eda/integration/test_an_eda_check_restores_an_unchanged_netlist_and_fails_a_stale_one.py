"""An eda `check` confirms each netlist its SKiDL scripts write is fresh: it
restores one whose circuit is unchanged and fails one whose circuit changed
or that no script rewrote.

A project names the `.net` files its scripts write in `[eda.skidl]
netlists`. `check` -- and the gate's check stage, plain and `--hermetic` --
reads each declared netlist's bytes before running the scripts, runs every
script in place as it always has, then compares each declared netlist's
canonical form (its components and nets; never its `date`, `source` or
`SKiDL Line` fields) with the one it read:

- **equal:** it writes the read bytes back, so the run passes and leaves no
  date-only change in the working tree;
- **different:** it fails, naming the netlist; the regenerated file stays in
  place, as the change to commit;
- **not rewritten by any script** (its modification time and inode
  unchanged): it fails, naming the netlist and `[eda.skidl] scripts`.

With `--agent`, a failing netlist is filed as a `skidl` compile run, as a
failing ERC script is, its errors naming the netlist; without `--agent`
nothing is filed. A `netlists` entry naming no existing file is refused at the
declaration read, before any script runs and before anything is posted.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project` that declares only its board
(and, for the hermetic gate, its board's port as `[hermetic]
default_board_port`), against a `RecordingBoard`. The copy holds the LED
board's committed netlist (`tests/fixtures/skidl-netlists/led_board.net`)
beside its script. The SKiDL script is replayed by a STUB interpreter
(`tests/client/skidl_erc_interpreter.py`) that writes a chosen committed
SKiDL 3.0.0 netlist over the declared path, in place, then replays the clean
ERC capture and exits 0; SKiDL itself never runs.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_check_restores_an_unchanged_netlist_and_fails_a_stale_one
"""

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
from tests.client.live_run_harness import RecordingBoard
from tests.client.resend_faults import is_caller_session_read
from tests.client.skidl_erc_interpreter import (
    A_MINUTE_LATER_NET,
    CHANGED_CIRCUIT_NET,
    CLEAN,
    COMMENT_EDIT_NET,
    LED_BOARD_NET,
    SkidlStubInterpreter,
)

CHECK = "check"
GATE = "pre-merge-gate"
HERMETIC = "--hermetic"
RUN_COMPILE = "/api/v2/runs/compile"
SKIDL_FORMAT = "skidl"
#: How a refusal or a failure names the scripts and the netlists fields.
SCRIPTS_FIELD = "[eda.skidl] scripts"
NETLISTS_FIELD = "[eda.skidl] netlists"

#: The project's one SKiDL script and the netlist it writes beside itself,
#: relative to the project dir.
SCRIPT = "boards/led/led_board.py"
NETLIST = "boards/led/led_board.net"

_SCRIPT_TEXT = '''"""The LED board's SKiDL netlist script; the stub interpreter replays it."""

from skidl import ERC, generate_netlist

generate_netlist(file_="led_board.net")
ERC()
'''


class _BoardThatDeletesAFileOnItsFirstRead(RecordingBoard):
    """A `RecordingBoard` that, as it answers the first read it is sent,
    deletes `doomed` (when set): a file removed while the client waits on
    the board, after it read its declaration and before it runs anything.
    The caller's session read, made before the verb reads anything, is no
    read of the verb's."""

    def __init__(self):
        super().__init__()
        self.doomed: str | None = None
        self.deleted: str | None = None

    def _scripted_answer(self, method, path):
        if method == "GET" and not is_caller_session_read(method, path):
            with self._lock:
                doomed, self.doomed = self.doomed, None
            if doomed is not None:
                os.remove(doomed)
                self.deleted = path
        return super()._scripted_answer(method, path)


class _NetlistProject(unittest.TestCase):
    """One scratch copy per test: the LED board's script and its committed
    netlist, `[eda.skidl] netlists` naming it, and a stub interpreter."""

    maxDiff = 8000
    #: Whether the copy names its board's port as its hermetic board port.
    HERMETIC_PORT = False

    def setUp(self):
        self.project = EdaProject(self, board=self.board())
        self.project.declare_only_the_board()
        if self.HERMETIC_PORT:
            port = urlparse(self.project.board.url).port
            self.project.declare(f"[hermetic]\ndefault_board_port = {port}")
        self.tools = scratch(self, "eda-netlist-python-")
        self.script = real_dir(self.project.write(SCRIPT, _SCRIPT_TEXT))
        self.netlist = Path(self.project.path(NETLIST))
        shutil.copyfile(LED_BOARD_NET, self.netlist)
        self.committed = self.netlist.read_bytes()

    def board(self) -> RecordingBoard | None:
        """The board the copy points at: None for the project's own."""
        return None

    def declare(self, *netlists):
        """Map the netlist to SKiDL, name the script, and name `netlists`."""
        listed = ", ".join(f'"{rel}"' for rel in netlists)
        self.project.declare(f"{skidl_tables(SCRIPT)}netlists = [{listed}]\n")

    def stub(self, writes, by_rename=False):
        """A stub interpreter whose script writes `writes` (a committed
        netlist, or None for no write) over the declared netlist -- in place,
        or `by_rename` through a temp file and `os.replace` -- then replays
        the clean ERC capture."""
        plan = (CLEAN, 0, () if writes is None else ((writes, str(self.netlist)),))
        return SkidlStubInterpreter(Path(self.tools, "bin", "python"), {self.script: plan},
                                    by_rename=by_rename)

    def drive(self, verb, stub, *argv, agent=AGENT):
        """Drive `verb` once: `(result, the POSTs it sent)`."""
        mark = len(self.project.posts())
        result = self.project.drive(verb, *argv, python=stub.path, agent=agent)
        return result, self.project.posts()[mark:]

    # ── readers ────────────────────────────────────────────────────────────
    def the_envelope(self, result, verb):
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        self.assertEqual(axi.get("verb"), verb, diagnostics(result))
        return axi

    @staticmethod
    def words(axi):
        return said(axi).replace("`", "")

    @staticmethod
    def compiles(posts):
        return [body for path, body in posts if path == RUN_COMPILE]

    def assert_passed(self, result, verb):
        axi = self.the_envelope(result, verb)
        self.assertIs(axi.get("ok"), True, f"the run passes; {diagnostics(result)}")
        self.assertEqual(result.returncode, 0, diagnostics(result))
        return axi

    def assert_failed(self, result, verb):
        axi = self.the_envelope(result, verb)
        self.assertIs(axi.get("ok"), False, f"the run fails; {diagnostics(result)}")
        self.assertNotEqual(result.returncode, 0, diagnostics(result))
        return axi

    def assert_ran_once(self, stub, result):
        ran = [SkidlStubInterpreter.scripts_named(c) for c in stub.script_calls()]
        self.assertEqual(ran, [[self.script]],
                         f"the script ran once, in place; {diagnostics(result)}")

    def assert_committed_bytes_back(self, result):
        self.assertEqual(self.netlist.read_bytes(), self.committed,
                         f"the committed netlist's bytes are back; {diagnostics(result)}")

    def assert_left_as(self, written, result):
        self.assertEqual(self.netlist.read_bytes(), Path(written).read_bytes(),
                         f"the regenerated netlist stays in place; {diagnostics(result)}")

    def assert_names_the_netlist(self, axi, result):
        self.assertIn(NETLIST, self.words(axi),
                      f"the failure names the netlist; {diagnostics(result)}")

    def assert_names_the_scripts_field(self, axi, result):
        self.assertIn(SCRIPTS_FIELD, self.words(axi),
                      f"the failure names {SCRIPTS_FIELD}; {diagnostics(result)}")

    def assert_one_netlist_compile(self, result, posts):
        """Exactly one compile run is filed, format `skidl`, under the agent
        and the project, its errors naming the netlist."""
        filed = self.compiles(posts)
        self.assertEqual(len(filed), 1, f"one compile run is filed; {diagnostics(result)}")
        body = filed[0] or {}
        self.assertEqual({k: body.get(k) for k in ("format", "agentId", "projectKey")},
                         {"format": SKIDL_FORMAT, "agentId": AGENT, "projectKey": PROJECT_KEY},
                         f"a skidl compile run under the agent and the project; {body!r}")
        self.assertIn(NETLIST, str(body.get("errors") or ""),
                      f"the compile run's errors name the netlist; {body!r}")


class CheckRestoresANetlistWhoseCircuitIsUnchangedTest(_NetlistProject):
    """The script rewrites its netlist with the same circuit: `check` passes,
    files nothing, and the committed bytes are back."""

    def test_a_rewrite_with_only_a_new_date_passes_and_the_committed_bytes_are_back(self):
        self.declare(NETLIST)
        stub = self.stub(A_MINUTE_LATER_NET)
        result, posts = self.drive(CHECK, stub)
        self.assert_passed(result, CHECK)
        self.assert_ran_once(stub, result)
        self.assert_committed_bytes_back(result)
        self.assertEqual(self.compiles(posts), [], f"nothing is filed; {diagnostics(result)}")

    def test_a_rewrite_after_a_comment_only_edit_passes_and_the_committed_bytes_are_back(self):
        self.declare(NETLIST)
        stub = self.stub(COMMENT_EDIT_NET)
        result, posts = self.drive(CHECK, stub)
        self.assert_passed(result, CHECK)
        self.assert_ran_once(stub, result)
        self.assert_committed_bytes_back(result)
        self.assertEqual(self.compiles(posts), [], f"nothing is filed; {diagnostics(result)}")


class CheckFailsAStaleNetlistTest(_NetlistProject):
    """The script now writes another circuit, or never rewrites its
    netlist: `check` fails naming the netlist, though its ERC is clean."""

    def test_a_changed_circuit_fails_naming_the_netlist_and_the_regenerated_file_stays(self):
        self.declare(NETLIST)
        stub = self.stub(CHANGED_CIRCUIT_NET)
        result, _posts = self.drive(CHECK, stub)
        axi = self.assert_failed(result, CHECK)
        self.assertEqual(result.returncode, 1, diagnostics(result))
        self.assert_ran_once(stub, result)
        self.assert_names_the_netlist(axi, result)
        self.assert_left_as(CHANGED_CIRCUIT_NET, result)
        erc = axi.get("erc")
        self.assertIsInstance(erc, list, diagnostics(result))
        self.assertEqual([(e.get("exit"), e.get("errors")) for e in erc], [(0, 0)],
                         f"the script's ERC itself is clean; {diagnostics(result)}")

    def test_a_changed_circuit_is_filed_as_a_skidl_compile_run_naming_the_netlist(self):
        self.declare(NETLIST)
        result, posts = self.drive(CHECK, self.stub(CHANGED_CIRCUIT_NET))
        self.assert_failed(result, CHECK)
        self.assert_one_netlist_compile(result, posts)

    def test_without_an_agent_a_changed_circuit_fails_and_files_nothing(self):
        self.declare(NETLIST)
        result, posts = self.drive(CHECK, self.stub(CHANGED_CIRCUIT_NET), agent="")
        axi = self.assert_failed(result, CHECK)
        self.assert_names_the_netlist(axi, result)
        self.assertEqual([p for p, _b in posts if p.startswith("/api/v2/runs")], [],
                         f"no run is filed without an agent; {diagnostics(result)}")

    def test_a_netlist_no_script_rewrote_fails_naming_it_and_the_scripts_field(self):
        self.declare(NETLIST)
        stub = self.stub(None)
        result, _posts = self.drive(CHECK, stub)
        axi = self.assert_failed(result, CHECK)
        self.assertEqual(result.returncode, 1, diagnostics(result))
        self.assert_ran_once(stub, result)
        self.assert_names_the_netlist(axi, result)
        self.assert_names_the_scripts_field(axi, result)
        self.assert_committed_bytes_back(result)

    def test_a_netlist_no_script_rewrote_is_filed_as_a_skidl_compile_run_naming_it(self):
        self.declare(NETLIST)
        result, posts = self.drive(CHECK, self.stub(None))
        self.assert_failed(result, CHECK)
        self.assert_one_netlist_compile(result, posts)


class CheckComparesANetlistItsScriptWritesByRenameTest(_NetlistProject):
    """The script writes its netlist into a temp file and `os.replace`s it
    over the declared one: a new inode under the modification time the
    netlist had. It counts as rewritten, and is judged by its circuit."""

    def test_a_rename_with_the_same_circuit_passes_and_the_committed_bytes_are_back(self):
        self.declare(NETLIST)
        stub = self.stub(A_MINUTE_LATER_NET, by_rename=True)
        result, posts = self.drive(CHECK, stub)
        self.assert_passed(result, CHECK)
        self.assert_ran_once(stub, result)
        self.assert_committed_bytes_back(result)
        self.assertEqual(self.compiles(posts), [], f"nothing is filed; {diagnostics(result)}")

    def test_a_rename_with_a_changed_circuit_fails_naming_the_netlist_and_the_file_stays(self):
        self.declare(NETLIST)
        stub = self.stub(CHANGED_CIRCUIT_NET, by_rename=True)
        result, posts = self.drive(CHECK, stub)
        axi = self.assert_failed(result, CHECK)
        self.assertEqual(result.returncode, 1, diagnostics(result))
        self.assert_ran_once(stub, result)
        self.assert_names_the_netlist(axi, result)
        self.assertNotIn(SCRIPTS_FIELD, self.words(axi),
                         f"judged by its circuit, not as a netlist no script rewrote; "
                         f"{diagnostics(result)}")
        self.assert_left_as(CHANGED_CIRCUIT_NET, result)
        self.assert_one_netlist_compile(result, posts)


class CheckFailsANetlistGoneBeforeItIsReadTest(_NetlistProject):
    """The declared netlist is deleted after the declaration was read and
    before `check` reads it: the check fails naming it, and files it, with
    one envelope and no traceback."""

    def board(self) -> RecordingBoard | None:
        self.deleting_board = _BoardThatDeletesAFileOnItsFirstRead()
        self.addCleanup(self.deleting_board.close)
        return self.deleting_board

    def test_a_netlist_deleted_after_the_declaration_read_fails_naming_it_and_is_filed(self):
        self.declare(NETLIST)
        self.deleting_board.doomed = str(self.netlist)
        stub = self.stub(A_MINUTE_LATER_NET)
        result, posts = self.drive(CHECK, stub)
        self.assertIsNotNone(self.deleting_board.deleted,
                             f"the board deleted the netlist on a read; {diagnostics(result)}")
        self.assertNotIn("Traceback", result.stderr, diagnostics(result))
        axi = self.assert_failed(result, CHECK)
        self.assertEqual(result.returncode, 1, diagnostics(result))
        self.assert_ran_once(stub, result)
        self.assert_names_the_netlist(axi, result)
        self.assert_left_as(A_MINUTE_LATER_NET, result)
        self.assert_one_netlist_compile(result, posts)


class CheckRefusesANetlistThatDoesNotExistTest(_NetlistProject):
    """`[eda.skidl] netlists` naming no existing file: refused at the
    declaration read, before any script runs or anything is posted."""

    def test_a_missing_netlist_is_refused_before_any_script_runs_or_post(self):
        missing = "boards/led/absent_board.net"
        self.declare(missing)
        stub = self.stub(A_MINUTE_LATER_NET)
        result, posts = self.drive(CHECK, stub)
        axi = self.assert_failed(result, CHECK)
        words = self.words(axi)
        self.assertIn(NETLISTS_FIELD, words, f"the refusal names the field; {diagnostics(result)}")
        self.assertIn(missing, words, f"the refusal names the file; {diagnostics(result)}")
        self.assertEqual(stub.calls(), [], "no interpreter is spawned")
        self.assertEqual(posts, [], f"nothing is posted; {diagnostics(result)}")
        self.assert_committed_bytes_back(result)


class _GatesCheckStage(_NetlistProject):
    """The gate of a project with no `[targets]` entry: its check stage is
    the whole gate."""

    #: The gate's own flags.
    ARGV = ()

    def gate(self, writes):
        self.declare(NETLIST)
        stub = self.stub(writes)
        result, posts = self.drive(GATE, stub, *self.ARGV)
        return result, posts, stub

    def assert_stopped_at_check(self, result):
        axi = self.assert_failed(result, GATE)
        self.assertEqual(axi.get("stage"), "check",
                         f"the gate stops at its check stage; {diagnostics(result)}")
        return axi

    def test_an_unchanged_circuit_passes_the_gate_and_the_committed_bytes_are_back(self):
        result, _posts, stub = self.gate(A_MINUTE_LATER_NET)
        self.assert_passed(result, GATE)
        self.assert_ran_once(stub, result)
        self.assert_committed_bytes_back(result)

    def test_a_changed_circuit_stops_the_gate_naming_the_netlist_and_the_file_stays(self):
        result, _posts, stub = self.gate(CHANGED_CIRCUIT_NET)
        axi = self.assert_stopped_at_check(result)
        self.assert_ran_once(stub, result)
        self.assert_names_the_netlist(axi, result)
        self.assert_left_as(CHANGED_CIRCUIT_NET, result)

    def test_a_netlist_no_script_rewrote_stops_the_gate_naming_it_and_the_scripts_field(self):
        result, _posts, stub = self.gate(None)
        axi = self.assert_stopped_at_check(result)
        self.assert_ran_once(stub, result)
        self.assert_names_the_netlist(axi, result)
        self.assert_names_the_scripts_field(axi, result)


class TheGatesCheckStageComparesEachNetlistTest(_GatesCheckStage):
    """`pre-merge-gate`, plain."""


class TheHermeticGatesCheckStageComparesEachNetlistTest(_GatesCheckStage):
    """`pre-merge-gate --hermetic`: the script runs inside the hermetic wrap,
    and the compare and the restore hold the same."""

    HERMETIC_PORT = True
    ARGV = (HERMETIC,)


# The shared bases drive nothing of their own: out of the module's namespace,
# so unittest's loader collects only the concrete classes above.
del _NetlistProject, _GatesCheckStage

if __name__ == "__main__":
    unittest.main()
