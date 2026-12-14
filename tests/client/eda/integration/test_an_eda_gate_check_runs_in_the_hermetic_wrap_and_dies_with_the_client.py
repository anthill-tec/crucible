"""An eda `pre-merge-gate`'s check stage runs its ERC scripts the way the
gate's suites run: inside the shared hermetic wrap under `--hermetic`, and
taken down with the client when the client is signalled.

- Under `pre-merge-gate --hermetic`, the ERC script runs inside the wrap: it
  sees the wrap's environment (an isolated, empty `HOME` that is not the
  caller's, and the neutralised `DOCKER_HOST`), as every hermetic suite run
  does. Without `--hermetic` it sees the caller's `HOME`.
- A SIGTERM to the client while an ERC script runs leaves no ERC child
  running: the script's process is gone once the client has exited, with
  the plain gate and the hermetic one alike. The client exits 128+SIGTERM
  with one envelope naming the signal.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on
a scratch copy of `tests/fixtures/eda-project` that maps `netlist = "skidl"`,
names its script in `[eda.skidl] scripts` and declares no `[targets]` entry, against a `RecordingBoard`, with a recording
interpreter (this suite's own). The project declares `[hermetic]
default_board_port` as its board's own port.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.eda.integration.test_an_eda_gate_check_runs_in_the_hermetic_wrap_and_dies_with_the_client
"""

import contextlib
import json
import os
import signal
import time
import unittest
from pathlib import Path
from urllib.parse import urlparse

from tests.client import pid_alive
from tests.client.eda_project_harness import (
    TIMEOUT,
    EdaProject,
    RecordingInterpreter,
    diagnostics,
    envelope,
    scratch,
    skidl_tables,
)

GATE = "pre-merge-gate"
HERMETIC = "--hermetic"
#: The `DOCKER_HOST` every hermetic run's child is handed.
HERMETIC_DOCKER_HOST = "unix:///nonexistent"
#: The one ERC script the project declares, relative to the project dir.
ERC_SCRIPT = "erc/board.py"
#: How long the held script waits for its release before it gives up.
HOLD_SECONDS = 60
#: How long a test waits for the held script to start, and for it to be gone.
START_WAIT = 60
GONE_WAIT = 10

_WITNESS_SCRIPT = '''"""An ERC script that records the environment it ran in beside itself,
then prints a clean SKiDL ERC summary."""

import json
import os
import sys
from pathlib import Path

Path(__file__).with_name("erc-witness.json").write_text(
    json.dumps({"home": os.environ.get("HOME"),
                "docker_host": os.environ.get("DOCKER_HOST")}),
    encoding="utf-8")
sys.stderr.write("ERC INFO: No errors or warnings found while running ERC.\\n")
'''

_HELD_SCRIPT = '''"""An ERC script that writes its pid beside itself, then holds until it is
released (at most {hold} s) before printing a clean SKiDL ERC summary."""

import os
import sys
import time
from pathlib import Path

here = Path(__file__).resolve().parent
staged = here / "erc-pid.tmp"
staged.write_text(str(os.getpid()), encoding="utf-8")
os.replace(staged, here / "erc-pid")
deadline = time.monotonic() + {hold}
while not (here / "erc-release").exists() and time.monotonic() < deadline:
    time.sleep(0.05)
sys.stderr.write("ERC INFO: No errors or warnings found while running ERC.\\n")
'''


class _ErcOnlyGate(unittest.TestCase):
    """One scratch copy declaring its SKiDL scripts, its board's port as the
    hermetic board port, and a recording interpreter, per test."""

    maxDiff = 8000
    SCRIPT = _WITNESS_SCRIPT

    def setUp(self):
        self.project = EdaProject(self)
        self.project.declare_only_the_board()
        self.script = Path(self.project.write(ERC_SCRIPT, self.SCRIPT))
        self.project.declare(skidl_tables(ERC_SCRIPT))
        port = urlparse(self.project.board.url).port
        self.project.declare(f"[hermetic]\ndefault_board_port = {port}")
        root = scratch(self, "eda-gate-check-wrap-")
        self.outer_home = Path(root, "outer-home")
        self.outer_home.mkdir()
        self.python = RecordingInterpreter(Path(root, "bin", "python"))

    def client_env(self):
        """The caller's environment: its own `HOME`, and no `DOCKER_HOST`."""
        env = self.project.env(HOME=str(self.outer_home))
        env.pop("DOCKER_HOST", None)
        return env

    def the_envelope(self, result):
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        self.assertEqual(axi.get("verb"), GATE, diagnostics(result))
        return axi


class AHermeticGateRunsItsErcInsideTheWrapTest(_ErcOnlyGate):
    """The erc-only gate, with and without `--hermetic`, its script recording
    the `HOME` and `DOCKER_HOST` it ran with."""

    def drive(self, *argv):
        witness = self.script.with_name("erc-witness.json")
        witness.unlink(missing_ok=True)
        result = self.project.drive(GATE, *argv, python=self.python.path,
                                    env=self.client_env(), timeout=TIMEOUT)
        self.assertEqual(result.returncode, 0, f"the clean check passes the gate; {diagnostics(result)}")
        self.assertIs(self.the_envelope(result).get("ok"), True, diagnostics(result))
        self.assertTrue(witness.is_file(), f"the ERC script ran; {diagnostics(result)}")
        return json.loads(witness.read_text(encoding="utf-8")), result

    def test_under_hermetic_the_erc_script_sees_the_wraps_home_and_docker_host(self):
        seen, result = self.drive(HERMETIC)
        where = f"seen={seen!r}; {diagnostics(result)}"
        self.assertTrue(seen.get("home"), where)
        self.assertNotEqual(os.path.realpath(seen["home"]), os.path.realpath(self.outer_home),
                            f"the script's HOME is the wrap's, not the caller's; {where}")
        self.assertEqual(seen.get("docker_host"), HERMETIC_DOCKER_HOST,
                         f"the script runs in the wrap's environment; {where}")

    def test_without_hermetic_the_erc_script_sees_the_callers_home(self):
        seen, result = self.drive()
        where = f"seen={seen!r}; {diagnostics(result)}"
        self.assertEqual(os.path.realpath(seen.get("home") or ""), os.path.realpath(self.outer_home),
                         where)
        self.assertIsNone(seen.get("docker_host"), where)


class ASigtermDuringTheGatesCheckLeavesNoErcChildTest(_ErcOnlyGate):
    """The erc-only gate over a script that holds, sent SIGTERM once the
    script has started: plain, and under `--hermetic`."""

    SCRIPT = _HELD_SCRIPT.format(hold=HOLD_SECONDS)

    def signalled(self, *argv):
        """Drive the gate with `argv`, SIGTERM the client once the held script
        has written its pid, and answer `(pid, whether that pid was gone
        before the script was released, returncode, stdout, stderr)`."""
        pid_file = self.script.with_name("erc-pid")
        release = self.script.with_name("erc-release")
        proc = self.project.spawn(GATE, *argv, python=self.python.path, env=self.client_env())
        pid, gone = None, False
        try:
            deadline = time.monotonic() + START_WAIT
            while time.monotonic() < deadline and proc.poll() is None and not pid_file.exists():
                time.sleep(0.05)
            if pid_file.exists():
                pid = int(pid_file.read_text(encoding="utf-8"))
                self.addCleanup(_kill_if_alive, pid)
                proc.send_signal(signal.SIGTERM)
            stdout, stderr = proc.communicate(timeout=TIMEOUT)
            if pid is not None:
                # Read while the script is still held: a script left running
                # stays alive until its release, which comes only after this.
                deadline = time.monotonic() + GONE_WAIT
                while pid_alive(pid) and time.monotonic() < deadline:
                    time.sleep(0.05)
                gone = not pid_alive(pid)
        finally:
            release.write_text("go", encoding="utf-8")
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
        return pid, gone, proc.returncode, stdout, stderr

    def assert_no_erc_child_left(self, *argv):
        pid, gone, returncode, stdout, stderr = self.signalled(*argv)
        where = f"exit={returncode} stdout={stdout[-2000:]!r} stderr={stderr[-2000:]!r}"
        self.assertIsNotNone(pid, f"the held ERC script started; {where}")
        self.assertTrue(gone,
                        f"the ERC script (pid {pid}) is taken down with the client; {where}")
        self.assertEqual(returncode, 128 + signal.SIGTERM, where)
        lines = [line for line in stdout.splitlines() if line.startswith("axi:")]
        self.assertEqual(len(lines), 1, f"one envelope; {where}")
        axi = envelope(stdout) or {}
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(axi.get("signal"), "SIGTERM", where)

    def test_a_sigterm_during_the_check_leaves_no_erc_child_running(self):
        self.assert_no_erc_child_left()

    def test_a_sigterm_during_the_hermetic_check_leaves_no_erc_child_running(self):
        self.assert_no_erc_child_left(HERMETIC)


def _kill_if_alive(pid):
    """Leave no held script behind, whatever the test found."""
    if pid_alive(pid):
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGKILL)


# The shared base drives no gate of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _ErcOnlyGate

if __name__ == "__main__":
    unittest.main()
