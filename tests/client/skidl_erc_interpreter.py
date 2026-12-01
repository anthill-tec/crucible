"""Stub interpreters that replay committed SKiDL stderr captures.

A SKiDL netlist script cannot be run here (SKiDL and KiCad's symbol libraries
are not installed), so the eda client's `check` is handed a STUB interpreter
instead of the project's: an executable script (`#!<suite python>`) that, for
each invocation, appends one JSON line to its own log -- the argv it was
spawned with (its first element is the path the client spawned), its working
directory, and whether and how `QT_QPA_PLATFORM`, `DISPLAY`,
`WAYLAND_DISPLAY` and `KICAD8_SYMBOL_DIR` are set -- and then:

* answers the shared pytest probe (`-c "import pytest"`) with exit 1, so a
  client that probed it would take it for an interpreter without pytest;
* for a call that names one of its planned scripts, first writes each
  netlist the plan names -- a committed SKiDL netlist (a file of
  `tests/fixtures/skidl-netlists/`) copied byte for byte over the path the
  script writes, in place, as SKiDL's `generate_netlist` does (or, for a
  plan made `by_rename`, into a temp file beside it that is given the
  target's modification time and then `os.replace`d over it: a new inode
  under an unchanged modification time, as a writer that renames into place
  leaves on a filesystem whose clock is coarser than the rewrite) -- then
  writes that script's capture (a file of `tests/fixtures/skidl/`) to stderr, byte
  for byte, and exits with the script's planned code;
* for any other call, writes a line naming the unplanned call to stderr and
  exits 97, a code no planned case uses.

The planned scripts are matched by their real path, resolved against the
call's working directory, so a client may name a script absolutely or
relative to the directory it runs it in.

Not a test module: it holds no `TestCase`.
"""

import json
import os
import sys
from pathlib import Path

from tests.client.live_run_harness import REPO_ROOT

CAPTURES = REPO_ROOT / "tests" / "fixtures" / "skidl"
#: 1 `ERC ERROR`, 17 `ERC WARNING`, ERC's two summary lines (exit 0).
ONE_ERROR = CAPTURES / "erc-1-error-17-warnings.txt"
#: 3 `ERC WARNING` and `0 errors found while running ERC.` (exit 0).
WARNINGS_ONLY = CAPTURES / "erc-0-errors-3-warnings.txt"
#: `ERC INFO: No errors or warnings found while running ERC.` (exit 0).
CLEAN = CAPTURES / "erc-clean.txt"
#: A runtime `ERROR: No pins found …` and a traceback (exit 1, no ERC ran).
BAD_PIN = CAPTURES / "crash-bad-pin-name.txt"
#: The netlist summary only: a script that never called `ERC()` (exit 0).
NO_SUMMARY = CAPTURES / "no-erc-summary.txt"

NETLISTS = REPO_ROOT / "tests" / "fixtures" / "skidl-netlists"
#: The LED board's netlist, as committed.
LED_BOARD_NET = NETLISTS / "led_board.net"
#: The same circuit, written a minute later: only its `date` differs.
A_MINUTE_LATER_NET = NETLISTS / "led_board-a-minute-later.net"
#: The same circuit after a comment-only edit: its `date` and each part's
#: `SKiDL Line` differ.
COMMENT_EDIT_NET = NETLISTS / "led_board-comment-edit.net"
#: Another circuit: R1's value changed and a second resistor added.
CHANGED_CIRCUIT_NET = NETLISTS / "led_board-changed-circuit.net"

#: The variables a stub records from its own environment.
RECORDED_ENV = ("QT_QPA_PLATFORM", "DISPLAY", "WAYLAND_DISPLAY", "KICAD8_SYMBOL_DIR")
PROBE_ARGV = ["-c", "import pytest"]
UNPLANNED_EXIT = 97

_STUB = '''#!{real}
import json
import os
import sys

PLANS = {plans!r}
with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{
        "argv": sys.argv,
        "cwd": os.getcwd(),
        "env": {{name: os.environ.get(name) for name in {recorded!r}}},
        "set": {{name: name in os.environ for name in {recorded!r}}},
    }}) + "\\n")
if sys.argv[1:] == {probe!r}:
    sys.exit(1)
for arg in sys.argv[1:]:
    plan = PLANS.get(os.path.realpath(arg))
    if plan is not None:
        for source, target in plan[2]:
            with open(source, "rb") as netlist:
                data = netlist.read()
            if plan[3]:
                temp = target + ".stub-tmp"
                with open(temp, "wb") as written:
                    written.write(data)
                if os.path.exists(target):
                    held = os.stat(target)
                    os.utime(temp, ns=(held.st_atime_ns, held.st_mtime_ns))
                os.replace(temp, target)
                continue
            with open(target, "r+b" if os.path.exists(target) else "wb") as written:
                written.write(data)
                written.truncate()
        with open(plan[0], encoding="utf-8") as capture:
            sys.stderr.write(capture.read())
        sys.stderr.flush()
        sys.exit(plan[1])
sys.stderr.write("stub interpreter: no capture is planned for %r\\n" % (sys.argv,))
sys.exit({unplanned})
'''


def capture_text(capture):
    """The committed capture's text."""
    return Path(capture).read_text(encoding="utf-8")


class SkidlStubInterpreter:
    """A stub interpreter at `path`, writing its own log beside itself.

    `plans` maps each script path (absolute) to `(capture, exit code)`, or
    to `(capture, exit code, writes)`: `writes` a sequence of `(committed
    netlist, target path)` pairs, each netlist copied over its target (in
    place, absolute) before the capture is replayed. With `by_rename`, each
    netlist is written to a temp file instead, given its target's
    modification time, and `os.replace`d over the target."""

    def __init__(self, path, plans, by_rename=False):
        self.path = str(path)
        self.log = f"{self.path}.calls.jsonl"
        resolved = {}
        for script, plan in plans.items():
            capture, code, *rest = plan
            writes = tuple((str(source), str(target))
                           for source, target in (rest[0] if rest else ()))
            resolved[os.path.realpath(script)] = (str(capture), int(code), writes,
                                                  bool(by_rename))
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_STUB.format(
            real=sys.executable, plans=resolved, log=self.log,
            recorded=RECORDED_ENV, probe=PROBE_ARGV, unplanned=UNPLANNED_EXIT),
            encoding="utf-8")
        os.chmod(self.path, 0o700)

    def calls(self):
        """Every recorded invocation, in order."""
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]

    def probe_calls(self):
        """Every call that probed whether this interpreter imports pytest."""
        return [c for c in self.calls() if c["argv"][1:] == PROBE_ARGV]

    def script_calls(self):
        """Every call that was not the pytest probe."""
        return [c for c in self.calls() if c["argv"][1:] != PROBE_ARGV]

    @staticmethod
    def scripts_named(call):
        """The real paths of the arguments of `call` (resolved against its
        working directory)."""
        return [os.path.realpath(os.path.join(call["cwd"], arg)) for arg in call["argv"][1:]]
