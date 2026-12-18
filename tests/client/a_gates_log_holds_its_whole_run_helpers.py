"""Fixtures for the tests that read a gate's `--log` file back against the
stages the gate ran. Holds no `TestCase` and no test.

Nothing here lists a gate's stages or what a stage prints. Each client's real
`pre-merge-gate` is driven, as an OS subprocess, over a scratch project
declaring a `[lint]` linter, a `[unit-check]` command and suites, against a
recording board, with the stage fakes of
`a_gates_help_names_the_stages_it_runs_helpers`. Every fake tool the drive
puts on PATH (the stack's toolchain, the lint and unit-check probes, the
recording python) also SAYS one line per call on its stderr, unique to that
call, and keeps a record of it: the line, the tool, its argv and, for each
process above it, the names of its words. A fake told to fail prints its
failure line after its saying line, as the help fixtures write it.

What the gate ran is then read off what really happened:

  * a call that is one of the stage SWITCHES (the probes, bun's `x tsc`,
    python's `-m py_compile`, `arduino-cli compile`, `docker compose up`)
    is that stage's run; the stage's name is the gate's OWN name for it,
    read from the envelope `stage` of the drive in which that switch alone
    was thrown;
  * a call made beneath the sibling client a `suites` row names as its
    `client`, below the gate itself, is that DISPATCHED suite's run, named
    by the row's `suite`;
  * any other call after the last stage switch is one of the gate's own
    suite runs; what of it reached the gate's console is its output as the
    user saw it. The names of the own suite stages are the rows' own, or
    the whole-suite run a row says covered it (`coveredBy`).

A python interpreter probe (`-c <script>`) never says anything: it is no
stage's run.
"""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from tests.client.a_gates_help_names_the_stages_it_runs_helpers import (
    _EMPTY_SUMMARY,
    _KICAD_TEXT,
    _OWN_SWITCHES,
    _PCB_SUMMARY,
    _REPLAYING_SCRIPT,
    _UNIT_ENTRY,
    DRC_SWITCH,
    EDA_SWITCHES,
    ERC_SCRIPT,
    ERC_SWITCH,
    GATE_VERB,
    LINT_PROBE,
    PCB,
    SUITES_FIELD,
    SWITCHES,
    TIMEOUT,
    UNIT_CHECK_PROBE,
    GateBoard,
    ScratchOwner,
    _declare_probes,
    _declare_suites,
    gate_envelope,
    recording_bin_dir,
)
from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _make_project_dir,
    declare_and_require_board,
)
from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
)
from tests.client.kicad_cli_stub import (
    ARDUINO_PCB_DRC,
    EUROCARD_PCB_DRC,
    KicadCliStub,
    reported,
)
from tests.client.kicad_cli_stub import (
    BINARY as _KICAD_CLI,
)
from tests.client.live_run_harness import RecordingBoard, scrubbed_env
from tests.client.skidl_erc_interpreter import CLEAN, ONE_ERROR

__all__ = [
    "CLIENTS", "DRC_SWITCH", "ERC_SWITCH", "EdaGateLogDrives", "GateBoard",
    "GateLogDrives", "close_scratch", "gate_log_drives", "is_fake_output",
    "later_stage_names", "log_problems", "names_stage", "segments",
    "stopped_log_problems", "suite_rows", "transcript",
]

#: The clients whose gate composes a lint and a unit-check stage with its
#: suites: every client but eda.
CLIENTS = tuple(_OWN_SWITCHES)

#: The name eda's recording interpreter is spawned by.
_EDA_INTERPRETER = "python"

#: Where every saying fake keeps its record of each call.
SAID = "said.jsonl"
#: How a saying line opens; the rest makes it unique to its call.
SAYING = "gate-log probe"

_SAY_SNIPPET = r'''
import json as _gj, os as _go, sys as _gs, time as _gt
if _gs.argv[1:2] != ["-c"]:
    def _g_above():
        names, pid = [], _go.getppid()
        for _ in range(12):
            try:
                with open("/proc/%d/cmdline" % pid, "rb") as handle:
                    words = [w.decode("utf-8", "replace") for w in handle.read().split(b"\0") if w]
                with open("/proc/%d/stat" % pid, encoding="utf-8") as handle:
                    stat = handle.read()
            except OSError:
                break
            names.append([_go.path.basename(w) for w in words])
            pid = int(stat.rsplit(")", 1)[1].split()[1])
            if pid <= 1:
                break
        return names
    _g_tool = _go.path.basename(_gs.argv[0])
    _g_line = (@SAYING@ + " %d.%d said: " % (_gt.time_ns(), _go.getpid())
               + " ".join([_g_tool] + _gs.argv[1:])).replace("\n", " ").replace("\r", " ")
    with open(@SAID@, "a", encoding="utf-8") as _g_handle:
        _g_handle.write(_gj.dumps({"line": _g_line, "tool": _g_tool,
                                   "argv": _gs.argv[1:], "above": _g_above()}) + "\n")
    _gs.stderr.write(_g_line + "\n")
    _gs.stderr.flush()
'''

# ── the scratch the drives leave behind ─────────────────────────────────────

_SCRATCH = []


def _scratch(prefix):
    path = Path(tempfile.mkdtemp(prefix=prefix))
    _SCRATCH.append(path)
    return path


def close_scratch():
    """Remove every scratch directory a drive made, and close every board
    and scratch copy the eda drives made."""
    while _SCRATCH:
        shutil.rmtree(_SCRATCH.pop(), ignore_errors=True)
    ScratchOwner.close()

# ── the saying fakes ────────────────────────────────────────────────────────

def _make_fakes_say(bin_dir, said_in=None):
    """Insert the saying snippet right after the shebang of every fake in
    `bin_dir`, before what the fake does (a thrown switch included). Each
    call is recorded in `said_in`'s record (`bin_dir`'s when None), so fakes
    kept in several directories share one record, in call order."""
    snippet = (_SAY_SNIPPET.replace("@SAYING@", repr(SAYING))
               .replace("@SAID@", repr(str(Path(said_in or bin_dir) / SAID))))
    for path in sorted(Path(bin_dir).iterdir()):
        if not path.is_file() or not os.access(path, os.X_OK):
            continue
        text = path.read_text(encoding="utf-8")
        if not text.startswith("#!"):
            continue
        shebang, rest = text.split("\n", 1)
        path.write_text(shebang + "\n" + snippet + rest, encoding="utf-8")


def said(bin_dir):
    """Every call a saying fake recorded, in the order the calls began."""
    path = Path(bin_dir) / SAID
    if not path.exists():
        return []
    return [json.loads(raw) for raw in path.read_text(encoding="utf-8").splitlines()
            if raw.strip()]


def failure_line(switch):
    """The line a fake told to fail prints after its saying line."""
    return f"stage probe {switch}: failed as told"


def switch_of(record):
    """The stage switch a recorded call is, or None."""
    for switch, (tool, words) in SWITCHES.items():
        if record["tool"] == tool and all(word in record["argv"] for word in words):
            return switch
    return _eda_switch_of(record)


def _eda_switch_of(record):
    """The eda stage switch a recorded call is, or None: the interpreter
    running the project's ERC script, or kicad-cli checking a board."""
    argv = record["argv"]
    if record["tool"] == _EDA_INTERPRETER and len(argv) == 1 \
            and argv[0].endswith(ERC_SCRIPT):
        return ERC_SWITCH
    if record["tool"] == _KICAD_CLI and "drc" in argv:
        return DRC_SWITCH
    return None

# ── one client's drive ──────────────────────────────────────────────────────

_PYTHON_PROBE = ("import unittest\n\n\n"
                 "class DispatchedProbeCase(unittest.TestCase):\n"
                 "    def test_the_dispatched_probe_passes(self):\n"
                 "        self.assertEqual(1, 1)\n")


def _declare_bun_suites(project_dir, bin_dir):
    """bun's suites: `test:unit` its own, and `test:client` a python suite its
    gate dispatches to the python client, run over the recording python."""
    d = Path(project_dir)
    (d / "tests" / "unit").mkdir(parents=True, exist_ok=True)
    (d / "tests" / "client").mkdir(parents=True, exist_ok=True)
    (d / "tests" / "client" / "test_dispatched_probe.py").write_text(
        _PYTHON_PROBE, encoding="utf-8")
    python_suite = shlex.join([
        sys.executable, str(CLIENT_FILES["python"]), "regression",
        "--project-dir", str(d), "--python", str(Path(bin_dir) / "python-recorded"),
        "--start-dir", "tests/client", "--pattern", "test_*.py",
        "--reports", "py-reports"])
    (d / "package.json").write_text(json.dumps(
        {"name": "gate-log-whole-run", "private": True,
         "scripts": {"test:unit": "bun test tests/unit", "test:client": python_suite}}),
        encoding="utf-8")
    return ["--package-dir", str(d), "--reports", "reports"]


def drive_gate(board, client, *, fail=None, log=True):
    """One `client` `pre-merge-gate`, with `--log` when `log`, over a fresh
    scratch project declaring the lint and unit-check probes and suites, with
    the switch `fail` thrown: what it printed, said and logged."""
    project_dir = _make_project_dir(client)
    _SCRATCH.append(project_dir)
    bin_dir = recording_bin_dir(client, fail)
    _SCRATCH.append(bin_dir)
    _make_fakes_say(bin_dir)
    log_path = _scratch(f"gate-log-whole-run-{client}-log-") / "gate.log"
    env_lines = [f"CRUCIBLE_PROJECT_KEY={board.key}\n"]
    if client == "arduino":
        env_lines.append(f"CRUCIBLE_PROJECT_NAME={board.name}\n")
    (project_dir / ".env").write_text("".join(env_lines), encoding="utf-8")
    _declare_probes(project_dir)
    if client == "bun":
        extra = _declare_bun_suites(project_dir, bin_dir)
    else:
        extra = _declare_suites(client, project_dir, bin_dir, True)
    cr = f"gate-log-whole-run-{client}-{fail or 'passing'}"
    cycle_id = board.file_plan(cr)
    declare_and_require_board(project_dir, board.url, CLIENT_FILES[client].name)
    env = scrubbed_env(str(bin_dir))
    env["ARDUINO_CLI"] = str(bin_dir / "arduino-cli")
    for name in ("CRUCIBLE_URL", "CRUCIBLE_BASE", "CRUCIBLE_AGENT_ID",
                 "CRUCIBLE_PROJECT_KEY", "PYTHON_CRUCIBLE_PROJECT_DIR",
                 "BUN_CRUCIBLE_PROJECT_DIR", "BUN_CRUCIBLE_PACKAGE_DIR",
                 "BUN_CRUCIBLE_BUN"):
        env.pop(name, None)
    argv = [sys.executable, str(CLIENT_FILES[client]), GATE_VERB,
            "--agent", f"{cr}-agent", "--project-dir", str(project_dir),
            "--cycle", str(cycle_id), *extra]
    if log:
        argv += ["--log", str(log_path)]
    result = subprocess.run(argv, cwd=str(project_dir), env=env,
                            capture_output=True, text=True, timeout=TIMEOUT,
                            check=False)
    log_text = log_path.read_text(encoding="utf-8", errors="replace") \
        if log_path.exists() else None
    return {"client": client, "fail": fail, "result": result,
            "envelope": gate_envelope(result.stdout), "said": said(bin_dir),
            "log": log_text, "log_path": str(log_path)}


def transcript(drive):
    result = drive["result"]
    log = drive["log"]
    return (f"{drive['client']} (thrown: {drive['fail']}): exit={result.returncode}\n"
            f"envelope={drive['envelope']!r}\n"
            f"said={[r['line'] for r in drive['said']]!r}\n"
            f"log={'<no file>' if log is None else log[-3000:]!r}\n"
            f"stderr={(result.stderr or '')[-2500:]!r}")

# ── what one client's gate ran ──────────────────────────────────────────────

def switches_of(client):
    return (LINT_PROBE, UNIT_CHECK_PROBE, *_OWN_SWITCHES[client])


class GateLogDrives:
    """One client's gate, driven passing with `--log`, and once with each of
    its stage switches thrown. `stage_of` is the gate's own name for each
    switch's stage, read from the envelope of the drive that switch
    stopped."""

    def __init__(self, client, board):
        self.client = client
        self.passing = drive_gate(board, client)
        self.stopped = {switch: drive_gate(board, client, fail=switch)
                        for switch in switches_of(client)}
        self.stage_of = {switch: (drive["envelope"] or {}).get("stage")
                         for switch, drive in self.stopped.items()}

    def faults(self):
        """Why the drives cannot be read, empty when they can: the passing
        gate passed, and each switch ran and stopped its gate at a named
        stage."""
        faults = []
        envelope = self.passing["envelope"] or {}
        if self.passing["result"].returncode != 0 or envelope.get("ok") is not True:
            faults.append(f"the passing gate did not pass: {transcript(self.passing)}")
        if not suite_rows(self.passing):
            faults.append(f"the passing gate named no suite: {transcript(self.passing)}")
        for switch, drive in self.stopped.items():
            stopped = drive["envelope"] or {}
            ran = any(switch_of(record) == switch for record in drive["said"])
            if not ran or stopped.get("ok") is not False or not stopped.get("stage"):
                faults.append(f"{switch} did not stop the gate at a named stage: "
                              f"{transcript(drive)}")
        return faults

# ── eda's gate ──────────────────────────────────────────────────────────────

#: A thrown ERC script replays a capture with an ERC error, then says its
#: failure line; a passing one replays a clean capture.
_FAILING_ERC_SCRIPT = (
    "import sys\n\nwith open({capture!r}, encoding='utf-8') as capture:\n"
    "    sys.stderr.write(capture.read())\n"
    "sys.stderr.write({failure!r} + '\\n')\n")


def drive_eda_gate_logged(*, fail=None, log=True):
    """One eda `pre-merge-gate`, with `--log` when `log`, over a fresh copy
    of the eda fixture project mapping `netlist = "skidl"` (its ERC script)
    and `drc = "kicad"` (one board) and declaring one eda entry, with the
    switch `fail` thrown: what it printed, said and logged. The recording
    interpreter and the kicad-cli stub each say one line per call, kept in
    one record; a thrown one says its failure line after what it replays."""
    board = RecordingBoard()
    ScratchOwner.addClassCleanup(board.close)
    project = EdaProject(ScratchOwner, board=board)
    project.declare_only_the_board()
    if fail == ERC_SWITCH:
        script = _FAILING_ERC_SCRIPT.format(capture=str(ONE_ERROR),
                                            failure=failure_line(ERC_SWITCH))
    else:
        script = _REPLAYING_SCRIPT.format(capture=str(CLEAN))
    project.write(ERC_SCRIPT, script)
    project.write(PCB, _KICAD_TEXT)
    project.declare(
        '[eda.traits]\nnetlist = "skidl"\ndrc = "kicad"\n\n'
        f"[eda.skidl]\nscripts = [{json.dumps(ERC_SCRIPT)}]\n\n"
        f"[eda.kicad]\npcb = [{json.dumps(PCB)}]\n")
    project.declare(_UNIT_ENTRY)
    if fail == DRC_SWITCH:
        replay = reported(ARDUINO_PCB_DRC, 5,
                          _PCB_SUMMARY + failure_line(DRC_SWITCH) + "\n")
    else:
        replay = reported(EUROCARD_PCB_DRC, 0, _EMPTY_SUMMARY)
    tools = _scratch("gate-log-whole-run-eda-tools-")
    kicad = KicadCliStub(tools / "kicad-bin", {project.path(PCB): replay})
    python = RecordingInterpreter(tools / "python" / "bin" / _EDA_INTERPRETER)
    _make_fakes_say(kicad.dir, said_in=tools)
    _make_fakes_say(Path(python.path).parent, said_in=tools)
    log_path = _scratch("gate-log-whole-run-eda-log-") / "gate.log"
    env = project.env()
    env["PATH"] = os.pathsep.join([kicad.dir, env.get("PATH", "")])
    argv = ["--log", str(log_path)] if log else []
    result = project.drive(GATE_VERB, *argv, env=env, python=python.path)
    log_text = log_path.read_text(encoding="utf-8", errors="replace") \
        if log_path.exists() else None
    return {"client": "eda", "fail": fail, "result": result,
            "envelope": gate_envelope(result.stdout), "said": said(tools),
            "log": log_text, "log_path": str(log_path)}


class EdaGateLogDrives(GateLogDrives):
    """eda's gate, driven passing with `--log`, and once with each of its
    stage switches thrown (its ERC script, its kicad-cli drc)."""

    def __init__(self):  # pylint: disable=super-init-not-called
        self.client = "eda"
        self.passing = drive_eda_gate_logged()
        self.stopped = {switch: drive_eda_gate_logged(fail=switch)
                        for switch in EDA_SWITCHES}
        self.stage_of = {switch: (drive["envelope"] or {}).get("stage")
                         for switch, drive in self.stopped.items()}


def gate_log_drives(client, board):
    """`client`'s gate drives: eda's over its own fixture project, any
    other client's over a scratch project on `board`."""
    if client == "eda":
        return EdaGateLogDrives()
    return GateLogDrives(client, board)

# ── reading a drive's log ───────────────────────────────────────────────────

def suite_rows(drive):
    """The gate's `suites` rows it ran (an excluded row ran nothing)."""
    return [row for row in (drive["envelope"] or {}).get(SUITES_FIELD) or []
            if isinstance(row, dict) and not row.get("excluded")]


def _own_client(drive):
    return CLIENT_FILES[drive["client"]].name


def dispatched_rows(drive):
    """The rows a sibling client ran: those naming a `client` not the gate's."""
    return [row for row in suite_rows(drive)
            if row.get("client") and row.get("client") != _own_client(drive)]


def own_suite_names(drive):
    """The names of the gate's own suite stages: each row's own and, for a
    row a whole-suite run covered, that run's name as the row states it."""
    names = []
    dispatched = {id(row) for row in dispatched_rows(drive)}
    for row in suite_rows(drive):
        if id(row) in dispatched:
            continue
        for name in (row.get("coveredBy"), row.get("suite")):
            if name and name not in names:
                names.append(name)
    return names


def _below_the_gate(record, gate_file):
    """The processes between a recorded call and the gate that made it, each
    by the names of its words: the processes above the gate (the test's own
    runner among them) are no part of the gate's run."""
    chain = []
    for words in record["above"]:
        if gate_file in words and GATE_VERB in words:
            break
        chain.append(words)
    return chain


def segments(drive, stage_of):
    """What the log must hold of `drive`, in run order: `(names, lines)` per
    stage, `names` the names any one of which heads it, `lines` its output.

    A stage switch's call is its stage; a call beneath a dispatched row's
    client is that suite; any other call after the last switch is an own
    suite's, kept when its line reached the gate's console. A call before
    the last switch that is no switch is no stage's (a pre-flight probe)."""
    records = drive["said"]
    console = set((drive["result"].stderr or "").splitlines())
    last_switch = max((i for i, r in enumerate(records) if switch_of(r)), default=-1)
    dispatched = dispatched_rows(drive)
    own = tuple(own_suite_names(drive))
    out = []
    for index, record in enumerate(records):
        switch = switch_of(record)
        if switch is not None:
            names = (stage_of.get(switch),)
            lines = [record["line"]]
            if switch == drive["fail"]:
                lines.append(failure_line(switch))
        else:
            below = _below_the_gate(record, _own_client(drive))
            row = next((row for row in dispatched
                        if any(row["client"] in words for words in below)), None)
            if row is not None:
                names = (row.get("suite"),)
            elif index > last_switch and record["line"] in console:
                names = own
            else:
                continue
            lines = [record["line"]]
        if out and out[-1][0] == names:
            out[-1][1].extend(lines)
        else:
            out.append((names, lines))
    return out


def names_stage(line, name):
    """Whether `line` names the stage `name` as a word of its own."""
    return bool(name) and re.search(
        r"(?<![\w:./-])" + re.escape(name) + r"(?![\w:/-])", line) is not None


def is_fake_output(line):
    """Whether `line` is a fake's own output: a saying or a failure line."""
    return line.startswith((SAYING, "stage probe "))


def log_problems(drive, stage_of):
    """What the log of `drive` lacks, empty when it holds every stage the gate
    ran, in run order, each stage's output under a line naming the stage."""
    if drive["log"] is None:
        return [f"no log file at {drive['log_path']}"]
    log_lines = drive["log"].splitlines()
    problems, at = [], 0
    for names, lines in segments(drive, stage_of):
        start = at
        for line in lines:
            try:
                found = log_lines.index(line, at)
            except ValueError:
                problems.append(f"stage {'/'.join(map(str, names))}: missing "
                                f"(or out of order) {line!r}")
                continue
            if line == lines[0] and not any(
                    names_stage(header, name) for header in log_lines[start:found]
                    if not is_fake_output(header) for name in names):
                problems.append(f"stage {'/'.join(map(str, names))}: no line "
                                f"naming it heads its output {line!r}")
            at = found + 1
    return problems


def stopped_log_problems(drive, stage_of, later_names):
    """What the log of a gate stopped at a stage lacks or holds too much of:
    every stage up to and including the stopped one, as `log_problems`
    reads it, and after the stopped stage's output nothing: no stage's
    output and no line naming a stage of `later_names`."""
    problems = log_problems(drive, stage_of)
    if drive["log"] is None:
        return problems
    expected = segments(drive, stage_of)
    if not expected:
        return problems + ["the stopped gate ran no stage"]
    last_line = expected[-1][1][-1]
    log_lines = drive["log"].splitlines()
    if last_line not in log_lines:
        return problems
    after = log_lines[len(log_lines) - log_lines[::-1].index(last_line):]
    for line in after:
        if is_fake_output(line):
            problems.append(f"output after the stopped stage: {line!r}")
        for name in later_names:
            if names_stage(line, name):
                problems.append(f"a later stage {name!r} named after the "
                                f"stopped stage: {line!r}")
    return problems


def later_stage_names(drives, switch):
    """The names of the stages the passing gate ran after `switch`'s."""
    passing = drives.passing
    order = segments(passing, drives.stage_of)
    mine = drives.stage_of.get(switch)
    names = [name for names, _lines in order for name in names]
    if mine not in names:
        return []
    later = names[names.index(mine) + 1:]
    return [name for name in dict.fromkeys(later) if name and name != mine]
