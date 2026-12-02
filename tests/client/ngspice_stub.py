"""A stub `ngspice` that replays the committed ngspice-47 captures.

The eda client runs `ngspice -b <deck file name>` in each declared deck's
directory. The real ngspice is never run by a test: the client is handed
this STUB instead, an executable named `ngspice` (`#!<suite python>`) in a
directory of its own, put first on the `PATH` the client gives its children.
For each invocation it appends one JSON line to its own log -- the arguments
it was given (after the binary), its working directory, its pid and process
group, and the variables it watches from its own environment (each value, or
null when unset) -- and then:

* for a call whose LAST argument's file name is planned, writes the planned
  capture's recorded stdout (`tests/fixtures/ngspice/out/<capture>.stdout`)
  to its stdout and its recorded stderr to its stderr, byte for byte, and
  exits with the recorded code (`<capture>.exit`). A HELD plan first writes
  its pid to `<log dir>/<file name>.held` and waits there until it is
  signalled (or, at the latest, released by a `<file name>.release` file
  beside it, after `HOLD_SECONDS`) before it replays;
* for any other call, writes a line naming the unplanned call to stderr and
  exits 97, a code no capture uses.

Not a test module: it holds no `TestCase`.
"""

import collections
import json
import os
import sys
from pathlib import Path

from tests.client.live_run_harness import REPO_ROOT

FIXTURES = REPO_ROOT / "tests" / "fixtures" / "ngspice"
DECKS = FIXTURES / "decks"
CAPTURES = FIXTURES / "out"

BINARY = "ngspice"
#: The variables the stub records from its own environment unless a test
#: watches others.
RECORDED_ENV = ("HOME", "DOCKER_HOST", "PATH")
UNPLANNED_EXIT = 97
#: How long a held call waits for its release when it is never signalled.
HOLD_SECONDS = 60

#: The captures, by the deck they were recorded from.
RC = "rc"                    # C1: `vmax` = 4.96629e+00, exit 0, empty stderr
BROKEN = "broken"            # C2: no simulation, exit 1, three stderr lines
FAILED_MEAS = "failed-meas"  # C3: `tcross` failed!, `vmax` printed, exit 0
TRIG_TARG = "trig-targ"      # C4: `trise` with `targ=`/`trig=` tails
MIXED_CASE = "mixed-case"    # C5: `VMax` printed as `vmax`
FIND_AVG = "find-avg"        # C6: `vat2m` (no tail) and `vavg` (`from=`/`to=`)
CONTROL = "control"          # C7: the `.control` measurement line, then `print`

#: One planned call: the capture it replays, and whether it is held first.
Replay = collections.namedtuple("Replay", ("capture", "held"), defaults=(False,))


def recorded(capture, stream):
    """The committed capture's `stream` (`stdout`, `stderr` or `exit`), as text."""
    return (CAPTURES / f"{capture}.{stream}").read_text(encoding="utf-8")


def recorded_exit(capture):
    return int(recorded(capture, "exit").strip())


def deck_text(capture):
    """The committed deck the capture was recorded from."""
    return (DECKS / f"{capture}.cir").read_text(encoding="utf-8")


_STUB = '''#!{real}
import json
import os
import sys
import time

PLANS = {plans!r}
CAPTURES = {captures!r}
LOG_DIR = {log_dir!r}
argv = sys.argv[1:]
with open({log!r}, "a", encoding="utf-8") as handle:
    handle.write(json.dumps({{
        "argv": argv,
        "cwd": os.getcwd(),
        "pid": os.getpid(),
        "pgid": os.getpgid(0),
        "env": {{name: os.environ.get(name) for name in {recorded!r}}},
    }}) + "\\n")
name = os.path.basename(argv[-1]) if argv else None
plan = PLANS.get(name)
if plan is None:
    sys.stderr.write("stub ngspice: no capture is planned for %r\\n" % (argv,))
    sys.exit({unplanned})
capture, held = plan
if held:
    marker = os.path.join(LOG_DIR, name + ".held")
    staged = marker + ".tmp"
    with open(staged, "w", encoding="utf-8") as handle:
        handle.write(json.dumps({{"pid": os.getpid(), "pgid": os.getpgid(0)}}))
    os.replace(staged, marker)
    release = os.path.join(LOG_DIR, name + ".release")
    deadline = time.monotonic() + {hold}
    while not os.path.exists(release) and time.monotonic() < deadline:
        time.sleep(0.05)
def replay(stream, sink):
    with open(os.path.join(CAPTURES, capture + "." + stream), "rb") as source:
        sink.buffer.write(source.read())
    sink.flush()
replay("stdout", sys.stdout)
replay("stderr", sys.stderr)
with open(os.path.join(CAPTURES, capture + ".exit"), encoding="utf-8") as handle:
    sys.exit(int(handle.read().strip()))
'''


class NgspiceStub:
    """A stub `ngspice` in `directory` (created), its log beside it.

    `plans` maps each deck's FILE NAME (`rc-in.cir`) to its `Replay`;
    `recorded` names the variables each call records from its own
    environment (`RECORDED_ENV` unless a test watches others)."""

    def __init__(self, directory, plans, recorded=RECORDED_ENV):
        self.dir = str(directory)
        self.path = os.path.join(self.dir, BINARY)
        self.log = os.path.join(self.dir, f"{BINARY}.calls.jsonl")
        resolved = {name: [replay.capture, bool(replay.held)] for name, replay in plans.items()}
        Path(self.dir).mkdir(parents=True, exist_ok=True)
        Path(self.path).write_text(_STUB.format(
            real=sys.executable, plans=resolved, captures=str(CAPTURES), log_dir=self.dir,
            log=self.log, recorded=tuple(recorded), unplanned=UNPLANNED_EXIT,
            hold=HOLD_SECONDS), encoding="utf-8")
        os.chmod(self.path, 0o700)

    def calls(self):
        """Every recorded invocation, in order: `{argv, cwd, pid, pgid, env}`."""
        if not os.path.exists(self.log):
            return []
        with open(self.log, encoding="utf-8") as handle:
            return [json.loads(line) for line in handle if line.strip()]

    def calls_for(self, file_name):
        """The recorded invocations whose last argument names `file_name`."""
        return [call for call in self.calls()
                if call["argv"] and os.path.basename(call["argv"][-1]) == file_name]

    def held_marker(self, file_name):
        """The file a held call writes its pid and process group to."""
        return Path(self.dir, f"{file_name}.held")

    def release(self, file_name):
        """Let a held call that was never signalled replay and exit."""
        Path(self.dir, f"{file_name}.release").write_text("go", encoding="utf-8")
