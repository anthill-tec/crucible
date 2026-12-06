"""A stub `kicad-cli` that replays the committed kicad-cli 10.0.8 captures.

The eda client's `drc` runs `kicad-cli pcb drc` and `kicad-cli sch erc` on
each KiCad file a project declares. The real kicad-cli is never run by a
test: the client is handed this STUB instead, an executable named
`kicad-cli` (`#!<suite python>`) in a directory of its own, found on the
`PATH` the client gives its children. For each invocation it appends one
JSON line to its own log -- the arguments it was given (after the binary),
its working directory, and its `HOME`, `DOCKER_HOST` and `PATH` -- and then:

* for a call whose LAST argument names a planned file (matched by its real
  path, resolved against the call's working directory, so a client may name
  the file absolutely or relative to where it runs it), writes the plan's
  console text to stderr, writes the plan's report (a committed capture of
  `tests/fixtures/kicad/`, byte for byte) to the path after `-o` (resolved
  against the working directory) when the plan has one, and exits with the
  plan's code. Like kicad-cli it writes no report directory: a report whose
  directory does not exist is not written, and the call exits 3 naming it;
* for any other call, writes a line naming the unplanned call to stderr and
  exits 97, a code no planned case uses.

Not a test module: it holds no `TestCase`.
"""

import collections
import json
import os
import sys
from pathlib import Path

from tests.client.live_run_harness import REPO_ROOT

CAPTURES = REPO_ROOT / "tests" / "fixtures" / "kicad"
#: `Arduino_Mega`'s `pcb drc` under `--severity-error --exit-code-violations`:
#: 0 `violations` and 8 error `unconnected_items`, exit 5.
ARDUINO_PCB_DRC = CAPTURES / "arduino-mega-pcb-drc.json"
#: `Arduino_Mega`'s `sch erc`: 4 error `power_pin_not_driven` items on `/`, exit 5.
ARDUINO_SCH_ERC = CAPTURES / "arduino-mega-sch-erc.json"
#: `EuroCard160mmX100mm`'s `pcb drc` and `sch erc`: empty arrays, exit 0.
EUROCARD_PCB_DRC = CAPTURES / "eurocard-pcb-drc.json"
EUROCARD_SCH_ERC = CAPTURES / "eurocard-sch-erc.json"
#: Everything kicad-cli printed for a missing file (exit 3): 12 wx `Debug:`
#: lines and nothing else; no report is written.
EXIT_3_OUTPUT = CAPTURES / "missing-pcb-exit-3.txt"

BINARY = "kicad-cli"
#: The variables the stub records from its own environment.
RECORDED_ENV = ("HOME", "DOCKER_HOST", "PATH")
UNPLANNED_EXIT = 97
#: The exit kicad-cli gives a run it could not complete.
FAILED_EXIT = 3

#: One planned call: the capture written as its report (None: no report is
#: written), the exit code, and the console text written to stderr.
Replay = collections.namedtuple("Replay", ("report", "exit", "console"))


def capture_text(capture):
    """The committed capture's text."""
    return Path(capture).read_text(encoding="utf-8")


def debug_lines():
    """The wx `Debug:` lines every kicad-cli run prints first (the exit-3
    capture is nothing else)."""
    return capture_text(EXIT_3_OUTPUT)


def reported(report, code, summary):
    """A run that writes `report` and exits `code`, printing the Debug lines
    then `summary` (kicad-cli's own `Found …` lines)."""
    return Replay(str(report), int(code), debug_lines() + summary)


def unreported(code, summary=""):
    """A run that writes no report and exits `code`, printing the Debug
    lines then `summary`."""
    return Replay(None, int(code), debug_lines() + summary)


_STUB = '''#!{real}
import json
import os
import sys

PLANS = {plans!r}
argv = sys.argv[1:]
with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{
        "argv": argv,
        "cwd": os.getcwd(),
        "env": {{name: os.environ.get(name) for name in {recorded!r}}},
    }}) + "\\n")
target = os.path.realpath(os.path.join(os.getcwd(), argv[-1])) if argv else None
plan = PLANS.get(target)
if plan is None:
    sys.stderr.write("stub kicad-cli: no capture is planned for %r\\n" % (argv,))
    sys.exit({unplanned})
report, code, console = plan
sys.stderr.write(console)
sys.stderr.flush()
if report is not None:
    if "-o" not in argv[:-1]:
        sys.stderr.write("stub kicad-cli: no -o names the report in %r\\n" % (argv,))
        sys.exit({unplanned})
    out = os.path.join(os.getcwd(), argv[argv.index("-o") + 1])
    if not os.path.isdir(os.path.dirname(out)):
        sys.stderr.write("stub kicad-cli: the report's directory does not exist: %s\\n" % out)
        sys.exit({failed})
    with open(report, encoding="utf-8") as source, open(out, "w", encoding="utf-8") as sink:
        sink.write(source.read())
sys.exit(code)
'''


class KicadCliStub:
    """A stub `kicad-cli` in `directory` (created), its log beside it.

    `plans` maps each KiCad file's path (absolute) to its `Replay`;
    `recorded` names the variables each call records from its own
    environment (`RECORDED_ENV` unless a test watches others)."""

    def __init__(self, directory, plans, recorded=RECORDED_ENV):
        self.dir = str(directory)
        self.path = os.path.join(self.dir, BINARY)
        self.log = os.path.join(self.dir, f"{BINARY}.calls.jsonl")
        resolved = {os.path.realpath(path): [replay.report, replay.exit, replay.console]
                    for path, replay in plans.items()}
        Path(self.dir).mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_STUB.format(
            real=sys.executable, plans=resolved, log=self.log, recorded=tuple(recorded),
            unplanned=UNPLANNED_EXIT, failed=FAILED_EXIT), encoding="utf-8")
        os.chmod(self.path, 0o700)

    def calls(self):
        """Every recorded invocation, in order: `{argv, cwd, env}`."""
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]

    @staticmethod
    def checked(call):
        """The real path of the file `call` checked (its last argument,
        resolved against its working directory)."""
        return os.path.realpath(os.path.join(call["cwd"], call["argv"][-1]))

    @staticmethod
    def report_path(call):
        """The real path `call`'s `-o` names, resolved against its working
        directory, or None when it names none."""
        argv = call["argv"]
        if "-o" not in argv[:-1]:
            return None
        return os.path.realpath(os.path.join(call["cwd"], argv[argv.index("-o") + 1]))
