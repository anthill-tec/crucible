"""A gate given `--log <path>` keeps there every line its console showed, in
the order it showed them, the gate's closing lines after its last stage
included (its outcome milestone, and a missing head commit's note); and the
same gate without `--log` writes no log, and its stdout, the envelope, is
the logged gate's.

Each client's real `pre-merge-gate` is driven, as an OS subprocess, with the
recording fakes and the recording board of
`a_gates_log_holds_its_whole_run_helpers`, passing, once with `--log` and,
for the bun, python, go and eda gates, once without it (the rust, maven and
arduino gates' unlogged drives live in
`test_the_rust_maven_and_arduino_gates_keep_their_log`). The only console
line a log cannot hold is the one naming the log itself, written once the
log is closed. Two drives' stdout is compared with every scratch path in it
masked, since each drive runs in a scratch directory of its own, and every
recording board's address, since each eda drive starts a board of its own.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_gates_log_holds_all_its_console_showed
"""

import os
import re
import tempfile
import unittest

from tests.client.a_gates_log_holds_its_whole_run_helpers import (
    GateBoard,
    close_scratch,
    drive_eda_gate_logged,
    drive_gate,
    transcript,
)

_BOARD = None
_DRIVES = {}
#: A path under the temp root, where every drive's scratch directory lies.
_SCRATCH_PATH = re.compile(re.escape(tempfile.gettempdir()) + r"/[^\s'\"]+")
#: A recording board's address: eda's drives each start a board of their own.
_BOARD_URL = re.compile(r"http://127\.0\.0\.1:\d+")


def setUpModule():
    global _BOARD
    _BOARD = GateBoard("gate-log-console")


def tearDownModule():
    global _BOARD
    close_scratch()
    if _BOARD is not None:
        _BOARD.close()
        _BOARD = None


def drive_of(client, *, log):
    """`client`'s passing gate, with `--log` when `log`, driven once per
    module run."""
    key = (client, log)
    if key not in _DRIVES:
        if _BOARD is None:
            raise AssertionError("the module's board was never started")
        _DRIVES[key] = (drive_eda_gate_logged(log=log) if client == "eda"
                        else drive_gate(_BOARD, client, log=log))
    return _DRIVES[key]


def masked(text):
    return _BOARD_URL.sub("<board>", _SCRATCH_PATH.sub("<scratch>", text or ""))


def console_lines_missing_from_log(drive):
    """The lines the logged gate's console showed that its log lacks, in the
    order shown, empty when the log holds them all in that order. The line
    naming the log's own path is no line the log can hold."""
    log_lines = drive["log"].splitlines()
    missing, at = [], 0
    for line in (drive["result"].stderr or "").splitlines():
        if drive["log_path"] in line:
            continue
        try:
            at = log_lines.index(line, at) + 1
        except ValueError:
            missing.append(line)
    return missing


class _AGatesLogHoldsAllItsConsoleShowed(unittest.TestCase):
    """One client's passing gate, driven with `--log`."""

    maxDiff = None
    CLIENT = ""

    def test_every_line_the_gates_console_showed_is_in_its_log_in_order(self):
        drive = drive_of(self.CLIENT, log=True)
        self.assertIsNotNone(drive["envelope"],
                             f"{self.CLIENT}: the gate answers in its envelope; "
                             f"{transcript(drive)}")
        self.assertIsNotNone(drive["log"],
                             f"{self.CLIENT}: the gate leaves its log; "
                             f"{transcript(drive)}")
        self.assertEqual(
            console_lines_missing_from_log(drive), [],
            f"{self.CLIENT}: the gate's log holds every line its console showed, "
            f"in the order shown, its closing lines included; {transcript(drive)}")


class _AGateWithoutALogAnswersAsTheLoggedOne(_AGatesLogHoldsAllItsConsoleShowed):
    """A client whose gate is also driven without `--log`: every case above,
    and the unlogged gate writing no log and answering as the logged one."""

    def test_the_gate_without_a_log_writes_none(self):
        drive = drive_of(self.CLIENT, log=False)
        self.assertIsNotNone(drive["envelope"],
                             f"{self.CLIENT}: the unlogged gate answers in its "
                             f"envelope; {transcript(drive)}")
        self.assertFalse(os.path.exists(drive["log_path"]),
                         f"{self.CLIENT}: a gate given no --log writes no log; "
                         f"{transcript(drive)}")

    def test_the_gate_without_a_log_answers_as_the_logged_one(self):
        unlogged = drive_of(self.CLIENT, log=False)
        logged = drive_of(self.CLIENT, log=True)
        self.assertEqual(
            unlogged["result"].returncode, logged["result"].returncode,
            f"{self.CLIENT}: the unlogged gate exits as the logged one does; "
            f"unlogged: {transcript(unlogged)}; logged: {transcript(logged)}")
        self.assertEqual(
            masked(unlogged["result"].stdout), masked(logged["result"].stdout),
            f"{self.CLIENT}: the unlogged gate's stdout, its envelope, is the "
            f"logged gate's")


class TheBunGatesLogHoldsAllItsConsoleShowedTest(_AGateWithoutALogAnswersAsTheLoggedOne):
    CLIENT = "bun"


class ThePythonGatesLogHoldsAllItsConsoleShowedTest(_AGateWithoutALogAnswersAsTheLoggedOne):
    CLIENT = "python"


class TheGoGatesLogHoldsAllItsConsoleShowedTest(_AGateWithoutALogAnswersAsTheLoggedOne):
    CLIENT = "go"


class TheEdaGatesLogHoldsAllItsConsoleShowedTest(_AGateWithoutALogAnswersAsTheLoggedOne):
    CLIENT = "eda"


class TheRustGatesLogHoldsAllItsConsoleShowedTest(_AGatesLogHoldsAllItsConsoleShowed):
    CLIENT = "rust"


class TheMavenGatesLogHoldsAllItsConsoleShowedTest(_AGatesLogHoldsAllItsConsoleShowed):
    CLIENT = "mvn"


class TheArduinoGatesLogHoldsAllItsConsoleShowedTest(_AGatesLogHoldsAllItsConsoleShowed):
    CLIENT = "arduino"


# The abstract scenarios are no tests of their own: only the clients run.
del _AGatesLogHoldsAllItsConsoleShowed, _AGateWithoutALogAnswersAsTheLoggedOne

if __name__ == "__main__":
    unittest.main()
