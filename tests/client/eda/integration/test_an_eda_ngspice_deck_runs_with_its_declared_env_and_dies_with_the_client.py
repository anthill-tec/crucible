"""An ngspice deck's run gets `[eda.ngspice] env`, which no other child gets,
and dies with the client.

- `[eda.ngspice] env = { SPICE_LIB_DIR = "<dir>" }`: ngspice, run by
  `integration` over the deck, is given that value, and it wins over the
  caller's own value. A pytest entry of the same project, run by `unit`, is
  not given it, nor is any other call of the project's interpreter.
- A SIGTERM to the client while ngspice is still running (a held stub that
  waits to be signalled) aborts the deck's run: its stream holds the
  `run-start` total, 1 + the declared measurements, and no case; the run is
  aborted once and never closed; ngspice's process group is gone once the
  client has exited, and the client exits 128+SIGTERM with one envelope
  naming the signal.

Every drive spawns the REAL `clients/eda-crucible.py` as an OS subprocess on
a scratch copy of `tests/fixtures/eda-project` declaring an `[eda] python`
(an interpreter in the copy that records each call's argv and watched
variables, then hands the call to this suite's interpreter), against a
`RecordingBoard`. ngspice is the STUB of `tests/client/ngspice_stub.py`, first
on the client's `PATH`, replaying the committed ngspice-47 captures; it
records its own environment and process group.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \\
        tests.client.eda.integration.test_an_eda_ngspice_deck_runs_with_its_declared_env_and_dies_with_the_client
"""

import contextlib
import json
import os
import signal
import sys
import time
import unittest
from pathlib import Path

from tests.client import pid_alive
from tests.client.eda_project_harness import (
    TIMEOUT,
    EdaProject,
    diagnostics,
    envelope,
    scratch,
)
from tests.client.ngspice_stub import RC, NgspiceStub, Replay, deck_text

PYTHON = "tools/eda-python"
DECK = "sim/rc.cir"
DECK_FILE = "rc.cir"
HELD_DECK = "sim/held.cir"
HELD_FILE = "held.cir"
HELD_KEY = "integration/sim/held"
#: The name `[eda.ngspice] env` declares, its value, and the caller's own.
NAME = "SPICE_LIB_DIR"
DECLARED = "/opt/declared/spice/lib"
CALLERS = "/opt/caller/spice/lib"
WATCHED = (NAME, "HOME", "DOCKER_HOST")
PYTEST_ARGV = ["-m", "pytest"]
RUN_START = "/api/v2/runs/start"
RUN_CLOSE = "/api/v2/runs"
#: How long a test waits for the held stub to start, for the run-start to
#: reach the board, and for the stub's process group to be gone.
START_WAIT = 60
RELAY_WAIT = 30
GONE_WAIT = 10

_ENV_RECORDING_INTERPRETER = '''#!{real}
import json
import os
import sys

with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{
        "argv": sys.argv[1:],
        "env": {{name: os.environ.get(name) for name in {watched!r}}},
    }}) + "\\n")
os.execv({real!r}, [{real!r}, *sys.argv[1:]])
'''


class EnvRecordingInterpreter:
    """An interpreter at `path` that logs each call's argv (after the
    interpreter) and the `WATCHED` variables of its own environment, then
    `exec`s this suite's interpreter."""

    def __init__(self, path):
        self.path = str(path)
        self.log = f"{self.path}.calls.jsonl"
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_ENV_RECORDING_INTERPRETER.format(
            real=sys.executable, log=self.log, watched=WATCHED), encoding="utf-8")
        os.chmod(self.path, 0o700)

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]


def deck_table(deck, meas="{ vmax = { min = 4.9, max = 5.0 } }"):
    return f'[[eda.ngspice.decks]]\ndeck = "{deck}"\nmeas = {meas}\n'


class _NgspiceProject(unittest.TestCase):
    """One scratch copy per test on its own `RecordingBoard`, declaring an
    `[eda] python` that records its calls; the caller's environment holds
    no `SPICE_LIB_DIR` unless a test sets one."""

    maxDiff = 8000

    def setUp(self):
        self.project = EdaProject(self)
        self.project.declare_only_the_board()
        self.python = EnvRecordingInterpreter(self.project.path(PYTHON))
        self.bin = os.path.join(scratch(self, "eda-ngspice-env-"), "bin")

    def client_env(self, ngspice, **extra):
        env = self.project.env()
        env.pop(NAME, None)
        env.update(extra)
        env["PATH"] = os.pathsep.join([ngspice.dir, env.get("PATH", "")])
        return env


class OnlyNgspiceIsGivenItsDeclaredEnvTest(_NgspiceProject):
    """A pytest entry under `unit` and the deck under `integration`, the
    deck's table declaring `env`."""

    def setUp(self):
        super().setUp()
        self.project.write(DECK, deck_text(RC))
        self.project.declare(
            f'[eda]\npython = "{PYTHON}"\n\n[eda.traits]\nsim = "ngspice"\n\n'
            f'[eda.ngspice]\nenv = {{ {NAME} = "{DECLARED}" }}\n\n{deck_table(DECK)}\n'
            '[targets."unit"]\nframework = "eda-pytest"\npaths = ["tests/unit"]\n')
        self.ngspice = NgspiceStub(self.bin, {DECK_FILE: Replay(RC)}, recorded=WATCHED)

    def the_deck_call(self, result):
        calls = self.ngspice.calls_for(DECK_FILE)
        self.assertEqual(len(calls), 1, f"ngspice ran the deck once; calls={self.ngspice.calls()!r}; "
                                        f"{diagnostics(result)}")
        return calls[0]

    def test_ngspice_is_given_the_declared_value(self):
        result = self.project.drive("integration", env=self.client_env(self.ngspice))
        call = self.the_deck_call(result)
        self.assertEqual(call["env"].get(NAME), DECLARED, repr(call))

    def test_the_declared_value_wins_over_the_callers_own(self):
        result = self.project.drive("integration",
                                    env=self.client_env(self.ngspice, **{NAME: CALLERS}))
        call = self.the_deck_call(result)
        self.assertEqual(call["env"].get(NAME), DECLARED, repr(call))

    def test_the_pytest_entry_and_every_interpreter_call_are_not_given_it(self):
        env = self.client_env(self.ngspice)
        deck_run = self.project.drive("integration", env=env)
        self.assertEqual(self.the_deck_call(deck_run)["env"].get(NAME), DECLARED,
                         "ngspice is given the declared value")
        pytest_run = self.project.drive("unit", env=env)
        calls = self.python.calls()
        where = f"interpreter={calls!r}; {diagnostics(pytest_run)}"
        pytest_calls = [c for c in calls if c["argv"][:2] == PYTEST_ARGV]
        self.assertEqual(len(pytest_calls), 1, f"the unit entry ran pytest once; {where}")
        self.assertEqual({c["env"].get(NAME) for c in calls}, {None},
                         f"no interpreter call is given {NAME}; {where}")
        self.assertEqual(len(self.ngspice.calls()), 1,
                         f"unit runs no deck: ngspice is called by integration only; {where}")


class ASigtermWhileNgspiceRunsAbortsTheRunTest(_NgspiceProject):
    """The deck's stub ngspice holds until it is signalled; the client is
    sent SIGTERM once it has started and the run's `run-start` reached the
    board."""

    def setUp(self):
        super().setUp()
        self.project.write(HELD_DECK, deck_text(RC))
        self.project.declare(
            f'[eda]\npython = "{PYTHON}"\n\n[eda.traits]\nsim = "ngspice"\n\n'
            f'{deck_table(HELD_DECK)}')
        self.ngspice = NgspiceStub(self.bin, {HELD_FILE: Replay(RC, held=True)}, recorded=WATCHED)
        self.board = self.project.board

    def streamed_run_start(self):
        return any('"run-start"' in self.board.held_stream(run_id)
                   for run_id in self.board.run_ids_opened())

    def signalled(self):
        """Drive `integration`, SIGTERM the client once the held stub has
        started, and answer `(held, relayed, process group gone, returncode,
        stdout, stderr)`; `held` is the stub's `{pid, pgid}`, or None."""
        marker = self.ngspice.held_marker(HELD_FILE)
        proc = self.project.spawn("integration", env=self.client_env(self.ngspice))
        held, relayed, gone = None, False, False
        try:
            deadline = time.monotonic() + START_WAIT
            while time.monotonic() < deadline and proc.poll() is None and not marker.exists():
                time.sleep(0.05)
            if marker.exists():
                held = json.loads(marker.read_text(encoding="utf-8"))
                self.addCleanup(_kill_if_alive, held["pid"])
                deadline = time.monotonic() + RELAY_WAIT
                while time.monotonic() < deadline and not self.streamed_run_start():
                    time.sleep(0.05)
                relayed = self.streamed_run_start()
                proc.send_signal(signal.SIGTERM)
            stdout, stderr = proc.communicate(timeout=TIMEOUT)
            if held is not None:
                # Read while the stub is still held: a stub left running stays
                # alive until its release, which comes only after this.
                deadline = time.monotonic() + GONE_WAIT
                while _group_alive(held["pgid"]) and time.monotonic() < deadline:
                    time.sleep(0.05)
                gone = not _group_alive(held["pgid"]) and not pid_alive(held["pid"])
        finally:
            self.ngspice.release(HELD_FILE)
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
        return held, relayed, gone, proc.returncode, stdout, stderr

    def test_a_sigterm_while_ngspice_runs_aborts_the_run_holding_its_total_and_no_case(self):
        held, relayed, gone, returncode, stdout, stderr = self.signalled()
        where = (f"exit={returncode} stdout={stdout[-2000:]!r} stderr={stderr[-2000:]!r} "
                 f"calls={self.ngspice.calls()!r} posts={self.board.posts()!r}")
        self.assertIsNotNone(held, f"the held ngspice started; {where}")
        self.assertTrue(relayed, f"the run-start reached the open run while ngspice ran; {where}")
        run_ids = self.board.run_ids_opened()
        self.assertEqual(len(run_ids), 1, f"one run is opened; {where}")
        events = [json.loads(line) for line in self.board.held_stream(run_ids[0]).splitlines()
                  if line.strip()]
        self.assertEqual([e.get("total") for e in events if e.get("event") == "run-start"], [2],
                         f"the stream holds its run-start total, 1 + vmax; {events!r}")
        self.assertEqual([e for e in events if e.get("event") == "test-end"], [],
                         f"no case is filed; {events!r}")
        posts = [path for path, _body in self.board.posts()]
        self.assertEqual(posts.count(f"/api/v2/runs/{run_ids[0]}/abort"), 1,
                         f"the run is aborted once; {where}")
        self.assertNotIn(RUN_CLOSE, posts, f"the aborted run is never closed; {where}")

    def test_a_sigterm_while_ngspice_runs_takes_its_process_group_down_with_the_client(self):
        held, _relayed, gone, returncode, stdout, stderr = self.signalled()
        where = f"exit={returncode} stdout={stdout[-2000:]!r} stderr={stderr[-2000:]!r}"
        if held is None:
            self.fail(f"the held ngspice started; {where}")
        self.assertNotEqual(held["pgid"], os.getpgid(0),
                            f"ngspice runs in a process group of its own; {held!r}")
        self.assertTrue(gone, f"ngspice's process group {held['pgid']} is gone; {where}")
        self.assertEqual(returncode, 128 + signal.SIGTERM, where)
        lines = [line for line in stdout.splitlines() if line.startswith("axi:")]
        self.assertEqual(len(lines), 1, f"one envelope; {where}")
        axi = envelope(stdout) or {}
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(axi.get("signal"), "SIGTERM", where)
        self.assertEqual([e.get("key") for e in axi.get("entries") or []], [HELD_KEY], where)


def _group_alive(pgid):
    """True while any process of group `pgid` exists (signal 0 probes)."""
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _kill_if_alive(pid):
    """Leave no held stub behind, whatever the test found."""
    if pid_alive(pid):
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGKILL)


# The shared base drives nothing of its own: out of the module's namespace, so
# unittest's loader collects only the concrete classes above.
del _NgspiceProject

if __name__ == "__main__":
    unittest.main()
