"""Fixtures for the tests that read each client's `pre-merge-gate --help`
against the stages its real gate runs. Holds no `TestCase` and no test.

Nothing here lists a gate's stages. Each client's real gate is driven, as an
OS subprocess, over scratch projects against a recording board, and the
stages are read off what it did:

  * every tool a stage runs is a recording fake in the drive's own bin
    directory: the declared `[lint]` linter (`lint-probe`), the declared
    `[unit-check]` command (`unit-check-probe`), and the stack's own tools
    (bun's `bun x tsc`, python's `-m py_compile` through a recording
    interpreter, arduino's `arduino-cli compile`, Maven's `docker compose
    up`; for eda, its ERC script and kicad-cli). Each is a SWITCH: a
    `fail-<switch>` file in the bin directory makes it fail;
  * a drive with one switch thrown stops the gate at that stage, and its
    envelope's `stage` is the gate's OWN name for it. The switches that ran
    in that drive ran before it; whether a test run was opened says whether
    the suites come after it;
  * a passing drive over a project that declares suites, and one over a
    project that declares none, show the gate's test runs: the runs it
    opened, each under its tier, and the envelope's `suites` rows. A row the
    gate ran on its own, or one a whole-suite run covered, is the gate's
    `suites` stage; a run that is no row's own is the stack's whole-suite
    run, named by the tier it was filed under.

The help is read the same way for every client: the description section of
`pre-merge-gate --help` (between its usage and its option list), printed
unwrapped, with every flag taken out, split into words. A stage is named by
a word that is its name, or that ends `-<name>` without being another
stage's name (`workspace-regression` names `regression`; `unit-check` does
not name `check`)."""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    _FAKE_TOOLS,
    CLIENT_FILES,
    _make_project_dir,
    declare_and_require_board,
)
from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    real_dir,
    scratch,
)
from tests.client.every_verb_that_files_a_run_is_refused_while_a_cycle_is_active_helpers import (
    _CARGO_VERSION_SNIPPET,
)
from tests.client.kicad_cli_stub import (
    ARDUINO_PCB_DRC,
    EUROCARD_PCB_DRC,
    KicadCliStub,
    reported,
)
from tests.client.live_run_harness import (
    MILESTONE_POSTED_STATUS,
    PLANS_ANSWER,
    START,
    RecordingBoard,
    load_toon,
    milestone_posted,
    scrubbed_env,
)
from tests.client.skidl_erc_interpreter import CLEAN, ONE_ERROR
from tests.client.the_gate_records_its_outcome_and_a_red_gate_stops_the_close_helpers import (
    _SILENT_MAKE_BODY,
    _write_native_fixture,
)

TOON = load_toon()
GATE_VERB = "pre-merge-gate"
TIMEOUT = 180
TRACE = "stage-trace.log"
TEST_RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")
#: The envelope field holding the gate's suite rows.
SUITES_FIELD = "suites"

#: The fleet's clients, by the stack name `CLIENT_FILES` keys them by.
CLIENTS = ("bun", "python", "rust", "mvn", "arduino", "go", "eda")

#: The declared linter and unit-check command, each a recording fake on the
#: drive's PATH.
LINT_PROBE = "lint-probe"
UNIT_CHECK_PROBE = "unit-check-probe"

#: Each switch: the tool that records it and the words its argv carries when
#: it is the stage's run (so `bun test` is never mistaken for `bun x tsc`).
SWITCHES = {
    LINT_PROBE: (LINT_PROBE, ()),
    UNIT_CHECK_PROBE: (UNIT_CHECK_PROBE, ()),
    "bun-tsc": ("bun", ("x", "tsc")),
    "py-compile": ("python-recorded", ("-m", "py_compile")),
    "arduino-compile": ("arduino-cli", ("compile",)),
    "docker-compose-up": ("docker", ("compose", "up")),
}

#: The switches a client's fixture project carries, beside lint and
#: unit-check, which every client but eda is given.
_OWN_SWITCHES = {
    "bun": ("bun-tsc",),
    "python": ("py-compile",),
    "rust": (),
    "mvn": ("docker-compose-up",),
    "arduino": ("arduino-compile",),
    "go": (),
}

# ── the recording fakes ─────────────────────────────────────────────────────

def _switch_snippet(tool, trace_dir):
    """Inserted after a fake's shebang: one trace line per invocation, then
    a failure when one of `tool`'s switches is thrown and its argv is that
    switch's."""
    mine = {name: list(words) for name, (owner, words) in SWITCHES.items()
            if owner == tool}
    return (
        "import os as _o, sys as _s\n"
        f"_d = {str(trace_dir)!r}\n"
        f"with open(_o.path.join(_d, {TRACE!r}), 'a') as _f:\n"
        f"    _f.write({tool!r} + ' ' + ' '.join(_s.argv[1:]) + '\\n')\n"
        f"for _k, _w in {mine!r}.items():\n"
        "    if all(w in _s.argv[1:] for w in _w) and _o.path.exists("
        "_o.path.join(_d, 'fail-' + _k)):\n"
        "        _s.stderr.write('stage probe ' + _k + ': failed as told\\n')\n"
        "        _s.exit(1)\n")


def _write_fake(bin_dir, name, body):
    shebang, rest = body.split("\n", 1)
    path = Path(bin_dir) / name
    prelude = _CARGO_VERSION_SNIPPET if name == "cargo" else ""
    path.write_text(shebang + "\n" + prelude + _switch_snippet(name, bin_dir) + rest,
                    encoding="utf-8")
    path.chmod(0o755)
    return path


def recording_bin_dir(client, fail=None):
    """A fresh bin directory holding every stock fake tool, the lint and
    unit-check probes and a recording python, each tracing its runs to
    `TRACE`; `fail` names the one switch thrown, if any."""
    bin_dir = Path(tempfile.mkdtemp(prefix=f"gate-help-stages-{client}-bin-"))
    bodies = dict(_FAKE_TOOLS)
    if client == "arduino":
        bodies["make"] = _SILENT_MAKE_BODY
    for name, body in bodies.items():
        _write_fake(bin_dir, name, body)
    probe = f"#!{sys.executable}\nprint('stage probe: nothing found')\n"
    _write_fake(bin_dir, LINT_PROBE, probe)
    _write_fake(bin_dir, UNIT_CHECK_PROBE, probe)
    _write_fake(bin_dir, "python-recorded",
                f"#!{sys.executable}\nimport os as _x, sys as _y\n"
                f"_x.execv({sys.executable!r}, [{sys.executable!r}] + _y.argv[1:])\n")
    if fail is not None:
        (bin_dir / f"fail-{fail}").write_text("", encoding="utf-8")
    return bin_dir


def traced(bin_dir):
    path = Path(bin_dir) / TRACE
    return path.read_text(encoding="utf-8").splitlines() if path.exists() else []


def switch_ran(lines, switch):
    """Whether the trace shows `switch`'s stage run."""
    tool, words = SWITCHES[switch]
    for line in lines:
        name, _, rest = line.partition(" ")
        if name == tool and all(word in rest.split() for word in words):
            return True
    return False

# ── the board ───────────────────────────────────────────────────────────────

class GateBoard:
    """A recording board answering in the server's shapes: health stating a
    gate milestone's scope and suites, every ingest answered with one passing
    test, a milestone answered 201, and a plans read holding every plan
    `file_plan` filed."""

    def __init__(self, name):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.name = name
        self.key = f"{name}-key"
        self._plans = []
        self._cycle_seq = 0
        health = self.recording.default_health()
        health["milestones"] = {"gate": ["scope", "suites"]}
        self.recording.script_health(health)
        self.recording.script_run(passed=1)
        self.recording.answer("POST", "/api/v2/milestones",
                              milestone_posted(self.recording.mint_event_id()),
                              status=MILESTONE_POSTED_STATUS)

    def file_plan(self, cr):
        """One plan for `cr` whose one cycle is done; returns its id."""
        self._cycle_seq += 1
        cycle_id = 700 + self._cycle_seq
        self._plans.append({
            "planId": len(self._plans) + 1, "projectKey": self.key, "cr": cr,
            "status": "open", "orchestrator": f"{cr}-orchestrator",
            "cycles": [{"id": cycle_id, "label": "solo", "kind": "red-green",
                        "status": "done"}]})
        self.recording.answer("GET", f"/api/v2/projects/{self.key}/plans",
                              {**PLANS_ANSWER, "plans": self._plans,
                               "filed": len(self._plans)}, prefix=True)
        return cycle_id

    def close(self):
        self.recording.close()

# ── one client's scratch project ────────────────────────────────────────────

def _declare_probes(project_dir):
    """Replace the census `[lint]` with the recording `lint-probe`, and
    declare the recording `unit-check-probe` as `[unit-check]`."""
    config = Path(project_dir) / "crucible.toml"
    head = config.read_text(encoding="utf-8").split("\n\n[lint]\n")[0]
    config.write_text(
        head.rstrip("\n")
        + f"\n\n[lint]\ncommand = {json.dumps([LINT_PROBE])}\n"
        + f"\n[unit-check]\ncommand = {json.dumps([UNIT_CHECK_PROBE])}\n",
        encoding="utf-8")


def _unittest_file(test_name):
    return ("import unittest\n\n\n"
            "class ProbeCase(unittest.TestCase):\n"
            f"    def {test_name}(self):\n"
            "        self.assertEqual(1, 1)\n")


def _declare_suites(client, project_dir, bin_dir, suites):
    """What `client`'s project needs to gate, declaring two suites in its
    stack's own declaration surface when `suites`, none otherwise. Returns
    the extra argv its gate takes."""
    d = Path(project_dir)
    if client == "bun":
        (d / "tests").mkdir(exist_ok=True)
        scripts = {"test:unit": "bun test tests",
                   "test:integration": "bun test tests"} if suites else {}
        (d / "package.json").write_text(json.dumps(
            {"name": "gate-help-stages", "private": True, "scripts": scripts}),
            encoding="utf-8")
        return ["--package-dir", str(d), "--reports", "reports"]
    if client == "python":
        for key in ("unit", "integration"):
            (d / "tests" / key).mkdir(parents=True, exist_ok=True)
            (d / "tests" / key / f"test_{key}_probe.py").write_text(
                _unittest_file(f"test_the_{key}_probe_passes"), encoding="utf-8")
        if suites:
            with open(d / "crucible.toml", "a", encoding="utf-8") as handle:
                handle.write("".join(
                    f'\n[targets."{key}"]\nframework = "unittest"\n'
                    f'start_dir = "tests/{key}"\n' for key in ("unit", "integration")))
        return ["--python", str(Path(bin_dir) / "python-recorded")]
    if client == "mvn":
        profiles = "".join(f"<profile><id>{t}</id></profile>"
                           for t in ("unit", "integration")) if suites else ""
        (d / "pom.xml").write_text(
            f"<project><profiles>{profiles}</profiles></project>", encoding="utf-8")
        return []
    if client == "rust":
        if suites:
            (d / ".config").mkdir(exist_ok=True)
            (d / ".config" / "nextest.toml").write_text("".join(
                f'[profile.{t}]\n\n[profile.{t}.junit]\npath = "junit.xml"\n\n'
                for t in ("unit", "integration")), encoding="utf-8")
        return ["--min-free-g", "1"]
    if client == "arduino":
        targets = ("unit", "integration") if suites else ()
        (d / "tests" / "native" / "Makefile").write_text(
            "".join(f"junit-{t}:\n\t@true\n" for t in targets) or "all:\n\t@true\n",
            encoding="utf-8")
        _write_native_fixture(d, "pass")
        return []
    if client == "go":
        if suites:
            (d / "integration_probe_test.go").write_text(
                '//go:build integration\n\npackage probe\n\nimport "testing"\n\n'
                'func Test_integration_tier_probe(t *testing.T) {}\n',
                encoding="utf-8")
        return []
    raise ValueError(f"no fixture for {client!r}")


def drive_gate(board, client, *, suites, fail=None, label=""):
    """One `client` `pre-merge-gate` over a fresh scratch project declaring
    the lint and unit-check probes (and two suites when `suites`), with
    `fail` thrown: what it traced, posted and printed."""
    project_dir = _make_project_dir(client)
    bin_dir = recording_bin_dir(client, fail)
    try:
        env_lines = [f"CRUCIBLE_PROJECT_KEY={board.key}\n"]
        if client == "arduino":
            env_lines.append(f"CRUCIBLE_PROJECT_NAME={board.name}\n")
        (project_dir / ".env").write_text("".join(env_lines), encoding="utf-8")
        _declare_probes(project_dir)
        extra = _declare_suites(client, project_dir, bin_dir, suites)
        cr = f"gate-help-stages-{client}-{label or ('suites' if suites else 'none')}"
        agent = f"{cr}-agent"
        cycle_id = board.file_plan(cr)
        declare_and_require_board(project_dir, board.url, CLIENT_FILES[client].name)
        env = scrubbed_env(str(bin_dir))
        env["ARDUINO_CLI"] = str(bin_dir / "arduino-cli")
        for name in ("CRUCIBLE_URL", "CRUCIBLE_BASE", "CRUCIBLE_AGENT_ID",
                     "CRUCIBLE_PROJECT_KEY"):
            env.pop(name, None)
        before = len(board.recording.posts())
        result = subprocess.run(
            [sys.executable, str(CLIENT_FILES[client]), GATE_VERB,
             "--agent", agent, "--project-dir", str(project_dir),
             "--cycle", str(cycle_id), *extra],
            cwd=str(project_dir), env=env, capture_output=True, text=True,
            timeout=TIMEOUT, check=False)
        posts = board.recording.posts()[before:]
        return {"client": client, "result": result, "trace": traced(bin_dir),
                "envelope": gate_envelope(result.stdout),
                "run_tiers": run_tiers(posts)}
    finally:
        shutil.rmtree(project_dir, ignore_errors=True)
        shutil.rmtree(bin_dir, ignore_errors=True)

# ── the eda project ─────────────────────────────────────────────────────────

ERC_SCRIPT = "erc/board.py"
PCB = "pcb/controller.kicad_pcb"
_KICAD_TEXT = '(kicad_pcb (version 20241229) (generator "pcbnew"))\n'
_PCB_SUMMARY = "Found 0 violations\nFound 8 unconnected items\n"
_EMPTY_SUMMARY = "Found 0 violations\nFound 0 unconnected items\n"
#: eda's switches: its ERC script replays a capture with an error, and
#: kicad-cli replays a board with unconnected items.
ERC_SWITCH = "eda-erc"
DRC_SWITCH = "eda-drc"
EDA_SWITCHES = (ERC_SWITCH, DRC_SWITCH)
_UNIT_ENTRY = (
    '[targets."unit"]\nframework = "eda-pytest"\npaths = ['
    '"tests/unit/check_board.py::test_the_netlist_names_every_part", '
    '"tests/unit/check_board.py::test_the_supply_rail_is_five_volts"]')
_REPLAYING_SCRIPT = (
    "import sys\n\nwith open({capture!r}, encoding='utf-8') as capture:\n"
    "    sys.stderr.write(capture.read())\n")


def drive_eda_gate(case, *, suites, fail=None):
    """One eda `pre-merge-gate` over a fresh copy of the eda fixture project
    mapping `netlist = "skidl"` and `drc = "kicad"`, with one eda entry when
    `suites`, `fail` thrown: what it ran, posted and printed."""
    board = RecordingBoard()
    case.addClassCleanup(board.close)
    project = EdaProject(case, board=board)
    project.declare_only_the_board()
    capture = ONE_ERROR if fail == ERC_SWITCH else CLEAN
    script = real_dir(project.write(ERC_SCRIPT, _REPLAYING_SCRIPT.format(
        capture=str(capture))))
    project.write(PCB, _KICAD_TEXT)
    project.declare(
        '[eda.traits]\nnetlist = "skidl"\ndrc = "kicad"\n\n'
        f"[eda.skidl]\nscripts = [{json.dumps(ERC_SCRIPT)}]\n\n"
        f"[eda.kicad]\npcb = [{json.dumps(PCB)}]\n")
    if suites:
        project.declare(_UNIT_ENTRY)
    replay = (reported(ARDUINO_PCB_DRC, 5, _PCB_SUMMARY) if fail == DRC_SWITCH
              else reported(EUROCARD_PCB_DRC, 0, _EMPTY_SUMMARY))
    tools = scratch(case, "gate-help-stages-eda-tools-")
    kicad = KicadCliStub(os.path.join(tools, "kicad-bin"),
                         {project.path(PCB): replay})
    python = RecordingInterpreter(os.path.join(tools, "python", "bin", "python"))
    env = project.env()
    env["PATH"] = os.pathsep.join([kicad.dir, env.get("PATH", "")])
    before = len(project.posts())
    result = project.drive(GATE_VERB, env=env, python=python.path)
    posts = project.posts()[before:]
    ran = set()
    if any(len(call["argv"]) == 2
           and real_dir(os.path.join(call["cwd"], call["argv"][1])) == script
           for call in python.calls()):
        ran.add(ERC_SWITCH)
    if kicad.calls():
        ran.add(DRC_SWITCH)
    return {"client": "eda", "result": result, "ran": ran,
            "envelope": gate_envelope(result.stdout),
            "run_tiers": run_tiers(posts)}

# ── reading a drive ─────────────────────────────────────────────────────────

def run_tiers(posts):
    """The tier of each test run the drive opened or filed, in wire order:
    a run opened on `START` is named once, by its opening (its later filing
    names the run it was opened as), and a run filed whole by its filing."""
    tiers = []
    for path, body in posts:
        if not isinstance(body, dict):
            continue
        if path == START or (path in TEST_RUN_ROUTES and not body.get("runId")):
            tiers.append(body.get("tier"))
    return tiers


def gate_envelope(stdout):
    """The LAST `pre-merge-gate` envelope on stdout, or None."""
    out = stdout or ""
    for match in reversed(list(re.finditer(r"(?m)^axi:", out))):
        try:
            decoded = TOON.decode(out[match.start():])
        except ValueError:
            continue
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        if isinstance(axi, dict) and axi.get("verb") == GATE_VERB:
            return axi
    return None


def transcript(drive):
    result = drive["result"]
    return (f"{drive['client']}: exit={result.returncode} "
            f"stdout={(result.stdout or '')[-2500:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")

# ── what a client's gate ran, and in what order ─────────────────────────────

def _switches_of(client):
    if client == "eda":
        return EDA_SWITCHES
    return (LINT_PROBE, UNIT_CHECK_PROBE, *_OWN_SWITCHES[client])


def _ran(drive, switch):
    if "ran" in drive:
        return switch in drive["ran"]
    return switch_ran(drive["trace"], switch)


def _test_stages(drive):
    """The gate's test stages in `drive`: `(in_run_order, unordered)`. Each
    run it opened is its `suites` stage when a row ran under that tier on
    its own, else the whole-suite run, named by its tier; rows a
    whole-suite run covered show the `suites` stage too, at no position of
    its own."""
    rows = [row for row in (drive["envelope"] or {}).get(SUITES_FIELD) or []
            if isinstance(row, dict)]
    own = {row.get("tier") for row in rows if not row.get("coveredBy")}
    ordered = []
    for tier in drive["run_tiers"]:
        name = SUITES_FIELD if tier in own else tier
        if name and name not in ordered:
            ordered.append(name)
    unordered = [SUITES_FIELD] if rows and SUITES_FIELD not in ordered else []
    return ordered, unordered


class Observed:
    """What one client's real gate showed of its stages: `stages`, every
    stage name it ran, and `before`, each `(earlier, later)` pair its drives
    proved. `drives` keeps every drive, by what it was, for diagnostics."""

    def __init__(self, client, passing, bare, stopped):
        self.client = client
        self.drives = {"suites declared": passing, "no suite declared": bare,
                       **{f"{switch} failing": drive
                          for switch, drive in stopped.items()}}
        self.passing, self.bare, self.stopped = passing, bare, stopped
        self.stage_of = {switch: (drive["envelope"] or {}).get("stage")
                         for switch, drive in stopped.items()}
        tests = []
        before = set()
        for drive in (passing, bare):
            ordered, unordered = _test_stages(drive)
            tests += [name for name in ordered + unordered if name not in tests]
            before |= {(a, b) for i, a in enumerate(ordered) for b in ordered[i + 1:]}
        for switch, drive in stopped.items():
            for other in stopped:
                if other != switch and _ran(drive, other):
                    before.add((self.stage_of[other], self.stage_of[switch]))
            if not drive["run_tiers"]:
                before |= {(self.stage_of[switch], name) for name in tests}
        self.tests = tests
        self.stages = [*self.stage_of.values(), *tests]
        self.before = sorted(before)

    def faults(self):
        """Why the drives cannot be read, empty when they can: the passing
        drives must pass, and each switch must have stopped its gate at a
        named stage after running."""
        faults = []
        for label, drive in (("suites declared", self.passing),
                             ("no suite declared", self.bare)):
            if drive["result"].returncode != 0 or not (drive["envelope"] or {}).get("ok"):
                faults.append(f"the gate with {label} did not pass: {transcript(drive)}")
        if not self.passing["run_tiers"]:
            faults.append(f"the gate with suites declared opened no test run: "
                          f"{transcript(self.passing)}")
        for switch, drive in self.stopped.items():
            envelope = drive["envelope"] or {}
            if not _ran(drive, switch) or envelope.get("ok") is not False \
                    or not envelope.get("stage"):
                faults.append(f"{switch} did not stop the gate at a named stage: "
                              f"{transcript(drive)}")
        return faults


class ScratchOwner:
    """Owns the eda drives' scratch directories and boards until `close`."""

    _cleanups = []

    @classmethod
    def addClassCleanup(cls, function, *args, **kwargs):
        cls._cleanups.append((function, args, kwargs))

    @classmethod
    def close(cls):
        while cls._cleanups:
            function, args, kwargs = cls._cleanups.pop()
            function(*args, **kwargs)


def observe(client, board):
    """Drive `client`'s real gate: with suites declared, with none, and once
    with each of its switches thrown."""
    if client == "eda":
        def drive(suites, fail=None):
            return drive_eda_gate(ScratchOwner, suites=suites, fail=fail)
    else:
        def drive(suites, fail=None):
            return drive_gate(board, client, suites=suites, fail=fail,
                              label=fail or ("suites" if suites else "none"))
    return Observed(client, drive(True), drive(False),
                    {switch: drive(True, switch) for switch in _switches_of(client)})

# ── reading a client's help ─────────────────────────────────────────────────

#: An argparse section heading: `options:`, `positional arguments:`.
_HEADING = re.compile(r"^[A-Za-z][A-Za-z ]*:$")
_WORD = re.compile(r"[^\s→,;()\[\]{}`'\"<>|]+")
#: What a word may carry around it that is not part of it.
_EDGE = ".:!?*"


def gate_help(client):
    """`client`'s `pre-merge-gate --help`, printed unwrapped and uncoloured."""
    env = scrubbed_env()
    env.update({"COLUMNS": "100000", "NO_COLOR": "1", "PYTHON_COLORS": "0"})
    result = subprocess.run(
        [sys.executable, str(CLIENT_FILES[client]), GATE_VERB, "--help"],
        env=env, capture_output=True, text=True, timeout=60, check=False)
    return result


def description(help_text):
    """The description section of a verb's `--help`: the paragraphs after
    its usage, up to its first section heading."""
    paragraphs = re.split(r"\n\s*\n", help_text.strip())
    kept = []
    for paragraph in paragraphs[1:]:
        if _HEADING.match(paragraph.splitlines()[0].strip()):
            break
        kept.append(paragraph)
    return "\n\n".join(kept)


def words(text):
    """`text`'s words, in order, every flag (`--skip-lint`, `-P`) left out."""
    found = []
    for raw in _WORD.findall(text):
        if raw.startswith("-"):
            continue
        word = raw.strip(_EDGE)
        if word:
            found.append(word)
    return found


def first_named(text_words, stage, stage_names):
    """The index of the first word naming `stage`, or None."""
    for index, word in enumerate(text_words):
        if word == stage or (word.endswith(f"-{stage}") and word not in stage_names):
            return index
    return None
