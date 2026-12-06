"""Fixtures for the test that reads each `pre-merge-gate` skip flag's help
against the stage the flag removes from the client's real gate. Holds no
`TestCase` and no test.

Nothing here says which stage a flag skips. Each client's real gate is
driven, as an OS subprocess, by the gate-help fixtures
(`a_gates_help_names_the_stages_it_runs_helpers`), over the same scratch
projects and recording tools:

  * once passing, so every stage tool it runs is traced;
  * once with each stage tool told to fail, so the envelope of the gate it
    stopped names that tool's stage;
  * once with each skip flag its `--help` offers, so the stage tool missing
    from that run's trace is the stage the flag skipped.

A flagged drive is the fixtures' own drive with the flag appended to the
gate's argv: `subprocess.run` is wrapped for the drive, and only the argv
that spawns the gate itself is changed.
"""

import re
import subprocess
from contextlib import contextmanager
from unittest import mock

from tests.client.a_gates_help_names_the_stages_it_runs_helpers import (
    GATE_VERB,
    ScratchOwner,
    _ran,
    _switches_of,
    drive_eda_gate,
    drive_gate,
    gate_help,
    transcript,
)

#: An option entry of argparse's `options:` section: two spaces, then the
#: option strings, then (on the same line or the next ones) its help.
_ENTRY = re.compile(r"^  (-\S.*?)(?:\s{2,}(\S.*))?$")
_CONTINUATION = re.compile(r"^\s{3,}(\S.*)$")
_SKIP_PREFIX = "--skip-"


def skip_flags(client):
    """`client`'s `pre-merge-gate` skip options, as `(flags, help_line)`:
    every spelling of the option (an alias included) and its help text, read
    off the real `--help`."""
    result = gate_help(client)
    if result.returncode != 0:
        raise AssertionError(f"{client}: `{GATE_VERB} --help` exited "
                             f"{result.returncode}: {result.stderr[-1500:]!r}")
    entries = []
    for line in result.stdout.splitlines():
        entry = _ENTRY.match(line)
        if entry:
            spellings = [word.split()[0] for word in entry.group(1).split(", ")]
            entries.append([spellings, [entry.group(2)] if entry.group(2) else []])
            continue
        continuation = _CONTINUATION.match(line)
        if continuation and entries:
            entries[-1][1].append(continuation.group(1))
        elif not line.strip():
            entries.append([[], []])
    return [(tuple(spellings), " ".join(help_text))
            for spellings, help_text in entries
            if spellings and all(s.startswith(_SKIP_PREFIX) for s in spellings)]


@contextmanager
def gate_argv_extended(*extra):
    """While open, the argv spawning a `pre-merge-gate` (and no other
    subprocess) carries `extra` after its own arguments."""
    real_run = subprocess.run

    def run(argv, *args, **kwargs):
        if isinstance(argv, (list, tuple)) and GATE_VERB in argv \
                and "--help" not in argv:
            argv = [*argv, *extra]
        return real_run(argv, *args, **kwargs)

    with mock.patch("subprocess.run", run):
        yield


def _drive(client, board, *, fail=None, flag=None):
    if client == "eda":
        return drive_eda_gate(ScratchOwner, suites=True, fail=fail)
    label = f"skip-{fail}" if fail else f"skip{flag}" if flag else "skip-passing"
    return drive_gate(board, client, suites=True, fail=fail, label=label)


def drive(client, board, *, fail=None, flag=None):
    """One `client` gate with suites declared, `fail` thrown and `flag`
    passed, when given."""
    if flag is None:
        return _drive(client, board, fail=fail)
    with gate_argv_extended(flag):
        return _drive(client, board, fail=fail, flag=flag)


def passed(gate):
    return gate["result"].returncode == 0 and bool((gate["envelope"] or {}).get("ok"))


class SkipObserved:
    """What one client's real gate showed of its stage tools: `stage_of`,
    each tool's stage, named by the gate it stopped; `ran`, the tools the
    passing gate ran; and `faults`, why the drives cannot be read."""

    def __init__(self, client, board):
        self.client = client
        self.board = board
        self.switches = _switches_of(client)
        self.passing = drive(client, board)
        self.stopped = {switch: drive(client, board, fail=switch)
                        for switch in self.switches}
        self.stage_of = {switch: str((gate["envelope"] or {}).get("stage") or "")
                         for switch, gate in self.stopped.items()}
        self.ran = {switch for switch in self.switches if _ran(self.passing, switch)}

    def faults(self):
        faults = []
        if not passed(self.passing):
            faults.append(f"the passing gate did not pass: {transcript(self.passing)}")
        for switch, gate in self.stopped.items():
            if switch not in self.ran:
                faults.append(f"the passing gate never ran {switch}: "
                              f"{transcript(self.passing)}")
            if not _ran(gate, switch) or (gate["envelope"] or {}).get("ok") is not False \
                    or not self.stage_of[switch]:
                faults.append(f"{switch} did not stop the gate at a named stage: "
                              f"{transcript(gate)}")
        return faults

    def skipped_by(self, flag):
        """`(gate, skipped)`: the gate run with `flag`, and the stages whose
        tools the passing gate ran and that gate did not."""
        gate = drive(self.client, self.board, flag=flag)
        skipped = sorted(self.stage_of[switch] for switch in self.ran
                         if not _ran(gate, switch))
        return gate, skipped
