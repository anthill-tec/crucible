"""Fixtures for the tests of what a `pre-merge-gate` envelope states about
how it ran: why a `--scope` gate ran in full, and the tier of the gate and of
each of its suites. Holds no `TestCase` and no test.

Two scratch projects, each driven through its real client as an OS
subprocess against a recording board:

  * a bun project whose gate composes a bun suite (`test:unit`, run by a fake
    `bun`) and a python suite (`test:client-integration`, a declaration that
    invokes the python client's `integration` verb, run by a fake
    interpreter), beside an excluded `test:e2e`. It is a git repository on
    `develop` with a `feature` branch carrying the change under test, and a
    `[gate.scope]` map sending `app/**` to the bun suite and `lib/**` to the
    python one, `build/**` to the full gate and ignoring `docs/**`;
  * a python project declaring a `unit`, an `integration` and an `e2e`
    suite in `[targets]`, each a real unittest discovery.

A bun gate can also be driven with its python suite's interpreter, or its
own `bun`, pointing at a path that is not there, so the run never starts,
and with extra environment (a fake told to fail).

Two more gates are driven in full, each on its own `RecordingBoard`:

  * the go client's, through the real `go`, over a copy of the
    `package-graph` module, whose suites are its untagged tests and its
    `integration` build tag, each its own run;
  * the eda client's, over a copy of the eda fixture project declaring one
    eda entry, `unit`, run by a recording interpreter.
"""

import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

from tests.client.a_gate_milestone_carries_each_suite_result_helpers import (
    _FAKE_BUN,
    _FAKE_PYTHON,
    _executable,
)
from tests.client.client_fleet_envelope_census_helpers import (
    CLIENT_FILES,
    _append_to_config,
    _make_project_dir,
    drive_verb,
)
from tests.client.eda_project_harness import (
    EdaProject,
    RecordingInterpreter,
    scratch,
)
from tests.client.every_verb_that_files_a_run_is_refused_while_a_cycle_is_active_helpers import (
    _LOG_SNIPPET,
    INVOCATION_LOG,
)
from tests.client.go_client_harness import GoProject
from tests.client.live_run_harness import (
    MILESTONE_POSTED_STATUS,
    PLANS_ANSWER,
    START,
    RecordingBoard,
    install_project,
    load_toon,
    milestone_posted,
    new_scratch,
    scrubbed_env,
)

TOON = load_toon()
GATE_VERB = "pre-merge-gate"
SCOPE_FLAG = "--scope"
MILESTONES = "/api/v2/milestones"
TIMEOUT = 180

#: The bun project's suites: its own, the python one it dispatches, and the
#: excluded one.
BUN_UNIT_SUITE = "test:unit"
PYTHON_SUITE = "test:client-integration"
E2E_SUITE = "test:e2e"

#: The python project's suites, by their `[targets]` key.
PY_UNIT, PY_INTEGRATION, PY_E2E = "unit", "integration", "e2e"

#: A runner that is not there: a run handed it never starts.
MISSING_RUNNER = "/nonexistent/gate-statement-no-such-bin/runner"

#: The ignored path, the unmapped path, and one path each suite's glob maps.
IGNORED_PATH = "docs/guide.md"
UNMAPPED_PATH = "tools/w.txt"
BUN_PATH = "app/a.ts"
PYTHON_PATH = "lib/c.txt"

#: What the base commit tracks: one file under each mapped, forcing, ignored
#: and unmapped directory.
TRACKED = {
    BUN_PATH: "export const a = 1;\n",
    PYTHON_PATH: "c\n",
    "build/gen.txt": "generated\n",
    IGNORED_PATH: "# guide\n",
    UNMAPPED_PATH: "w\n",
}

#: Everything at the top level but these directories is ignored by git, so
#: the fixture's own files (the client's config, the fakes, the reports the
#: gate writes, the invocation log) are never a changed path.
GITIGNORE = "/*\n!/.gitignore\n" + "".join(
    f"!/{directory}/\n" for directory in ("app", "lib", "build", "docs", "tools"))

SCOPE_TABLE = "\n".join([
    "",
    "[gate.scope]",
    'full = ["build/**"]',
    'ignore = ["docs/**"]',
    "",
    "[gate.scope.suites]",
    f'"{BUN_UNIT_SUITE}" = ["app/**"]',
    f'"{PYTHON_SUITE}" = ["lib/**"]',
]) + "\n"

#: Each change a bun gate is driven over: the paths the `feature` branch
#: modifies and commits.
CHANGES = {
    "bun-only": [BUN_PATH],
    "python-only": [PYTHON_PATH],
    "both": [BUN_PATH, PYTHON_PATH],
    "all-ignored": [IGNORED_PATH],
    "unmapped": [UNMAPPED_PATH, BUN_PATH],
}

_GIT_IDENTITY = {
    "GIT_AUTHOR_NAME": "gate-statement-fixture",
    "GIT_AUTHOR_EMAIL": "gate-statement-fixture@example.invalid",
    "GIT_COMMITTER_NAME": "gate-statement-fixture",
    "GIT_COMMITTER_EMAIL": "gate-statement-fixture@example.invalid",
    "GIT_CONFIG_NOSYSTEM": "1",
}

#: Environment that would steer a client or git away from the scratch
#: project, dropped from every drive.
_STEERING_ENV = ("BUN_CRUCIBLE_PACKAGE_DIR", "BUN_CRUCIBLE_PROJECT_DIR",
                 "BUN_CRUCIBLE_BUN", "BUN_CRUCIBLE_NO_LIFECYCLE",
                 "PYTHON_CRUCIBLE_PROJECT_DIR", "PY_CRUCIBLE_PROJECT_DIR",
                 "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "FAKE_BUN_FAIL",
                 "FAKE_PYTHON_FAIL", "FAKE_TSC_FAIL", "GIT_DIR",
                 "GIT_WORK_TREE", "GIT_INDEX_FILE")


# ── the board ───────────────────────────────────────────────────────────────

class GateBoard:
    """A recording board in the server's shapes: health stating that it
    records a gate's scope, suites and scope statements, every ingest
    answered with one passing test, a milestone answered 201, and the plans
    read holding every plan `file_plan` filed."""

    def __init__(self, name):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.name = name
        self.key = f"{name}-key"
        self._plans = []
        health = self.recording.default_health()
        health["milestones"] = {"gate": ["scope", "suites", "scopeSelection",
                                         "wouldScope"]}
        self.recording.script_health(health)
        self.recording.script_run(passed=1)
        self.recording.answer("POST", MILESTONES,
                              milestone_posted(self.recording.mint_event_id()),
                              status=MILESTONE_POSTED_STATUS)

    def file_plan(self, cr):
        """One open plan for `cr` with one done cycle; returns the cycle id."""
        cycle_id = 2600 + len(self._plans)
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


# ── the bun project ─────────────────────────────────────────────────────────

def _git(project, gitconfig, *args):
    """git in the fixture repository, with an empty global configuration, no
    system configuration, no hooks and no signing; a fixture that cannot
    build its repository is a fixture bug, so a failure raises."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(_GIT_IDENTITY)
    env["GIT_CONFIG_GLOBAL"] = gitconfig
    subprocess.run(["git", "-c", "core.hooksPath=/dev/null",
                    "-c", "commit.gpgsign=false", *args],
                   cwd=str(project), env=env, check=True, capture_output=True,
                   text=True)


def _write(project, name, text):
    path = Path(project, name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _build_change(project, changed):
    """The tracked files committed on `develop`, then a `feature` branch
    committing a modification of each path of `changed`."""
    gitconfig = Path(project).parent / f"{Path(project).name}.gitconfig"
    gitconfig.write_text("", encoding="utf-8")
    _write(project, ".gitignore", GITIGNORE)
    for name, text in TRACKED.items():
        _write(project, name, text)
    _git(project, gitconfig, "init", "-q", "-b", "develop")
    _git(project, gitconfig, "add", "-A")
    _git(project, gitconfig, "commit", "-q", "-m", "base")
    _git(project, gitconfig, "checkout", "-q", "-b", "feature")
    for name in changed:
        path = Path(project, name)
        path.write_text(path.read_text(encoding="utf-8") + "changed\n",
                        encoding="utf-8")
    _git(project, gitconfig, "add", "-A")
    _git(project, gitconfig, "commit", "-q", "-m", "change")


def make_bun_project(board, change, *, interpreter=None):
    """A bun project keyed to `board`, carrying `change` (a key of
    `CHANGES`) on its `feature` branch, with the scope map declared. Its
    python suite runs the python client under `interpreter`, this suite's
    own when None."""
    project = Path(new_scratch("gate-statement-bun-"))
    (project / "tests").mkdir()
    _executable(str(project / "fake_bun.py"), _LOG_SNIPPET + _FAKE_BUN)
    _executable(str(project / "fake_python.py"), _LOG_SNIPPET + _FAKE_PYTHON)
    (project / "tests" / "client" / "integration").mkdir(parents=True)
    python_suite = " ".join(shlex.quote(part) for part in (
        interpreter or sys.executable, str(CLIENT_FILES["python"]), "integration",
        "--project-dir", str(project), "--start-dir", "tests/client/integration",
        "--python", str(project / "fake_python.py"), "--reports", "py-reports"))
    (project / "package.json").write_text(json.dumps({
        "name": "gate-statement-bun", "private": True,
        "scripts": {BUN_UNIT_SUITE: "bun test tests", PYTHON_SUITE: python_suite,
                    E2E_SUITE: "bunx bddgen && bunx playwright test"}},
        indent=2), encoding="utf-8")
    install_project(str(project), board.url, board.key, board.name)
    config = project / "crucible.toml"
    config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                      + SCOPE_TABLE, encoding="utf-8")
    _build_change(project, CHANGES[change])
    return project


def drive_bun_gate(board, change, *, scope, args=(), extra_env=None,
                   interpreter=None, label=""):
    """One bun `pre-merge-gate` over a fresh project carrying `change`,
    `--scope` when `scope`: what it ran, posted and printed. `args` ride
    last, so a flag among them wins over the drive's own; `extra_env` is
    added to the gate's environment; `interpreter` is the python suite's
    (`make_bun_project`); `label` tells apart the plans of two drives of
    one change on one board."""
    project = make_bun_project(board, change, interpreter=interpreter)
    cr = (f"gate-statement-bun-{change}-{'scoped' if scope else 'full'}"
          + (f"-{label}" if label else ""))
    agent = f"{cr}-agent"
    cycle_id = board.file_plan(cr)
    env = scrubbed_env(None)
    for key in _STEERING_ENV:
        env.pop(key, None)
    env.update(extra_env or {})
    before = len(board.recording.posts())
    result = subprocess.run(
        [sys.executable, str(CLIENT_FILES["bun"]), GATE_VERB,
         "--agent", agent, "--project-dir", str(project),
         "--package-dir", str(project), "--bun", str(project / "fake_bun.py"),
         "--reports", "reports", "--cycle", str(cycle_id)]
        + ([SCOPE_FLAG] if scope else []) + list(args),
        cwd=str(project), env=env, capture_output=True, text=True,
        timeout=TIMEOUT, check=False)
    return {"cr": cr, "result": result, "ran": _invocations(project),
            "posts": board.recording.posts()[before:],
            "envelope": gate_envelope(result.stdout)}


def _invocations(directory):
    log = Path(directory) / INVOCATION_LOG
    return log.read_text(encoding="utf-8").splitlines() if log.exists() else []


def whole_bun_suite_runs(drive):
    """The fake `bun`'s whole-suite runs: `bun test`, never `bun run`."""
    return [line for line in drive["ran"] if line.split()[:2] == ["fake_bun.py", "test"]]


def bun_unit_suite_runs(drive):
    """The fake `bun`'s runs of the bun suite on its own."""
    return [line for line in drive["ran"]
            if line.split()[:3] == ["fake_bun.py", "run", BUN_UNIT_SUITE]]


def python_suite_runs(drive):
    """The fake interpreter's suite runs (its coverage probes excluded)."""
    return [line for line in drive["ran"]
            if line.split()[:1] == ["fake_python.py"] and line.split()[1:2] != ["-c"]]


# ── the python project ──────────────────────────────────────────────────────

def _unittest_file(test_name):
    return ("import unittest\n\n\n"
            "class ProbeCase(unittest.TestCase):\n"
            f"    def {test_name}(self):\n"
            "        self.assertEqual(1, 1)\n")


PYTHON_TARGETS = "".join(
    f'[targets."{key}"]\nframework = "unittest"\nstart_dir = "tests/{key}"\n\n'
    for key in (PY_UNIT, PY_INTEGRATION, PY_E2E))


def drive_python_gate(board):
    """One python `pre-merge-gate`, in full, over a fresh project declaring
    a `unit`, an `integration` and an `e2e` suite: what it posted and
    printed."""
    project = _make_project_dir("python")
    (project / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={board.key}\n",
                                  encoding="utf-8")
    for key in (PY_UNIT, PY_INTEGRATION, PY_E2E):
        _write(project, f"tests/{key}/test_{key}_probe.py",
               _unittest_file(f"test_the_{key}_probe_passes"))
    _append_to_config(project, PYTHON_TARGETS)
    bin_dir = Path(tempfile.mkdtemp(prefix="gate-statement-python-bin-"))
    cr = "gate-statement-python-full"
    cycle_id = board.file_plan(cr)
    before = len(board.recording.posts())
    argv = [GATE_VERB, "--agent", f"{cr}-agent", "--project-dir", str(project),
            "--cycle", str(cycle_id), "--python", sys.executable]
    result = drive_verb(CLIENT_FILES["python"], argv, project, bin_dir,
                        timeout=TIMEOUT, board=board.url)
    return {"cr": cr, "result": result, "ran": [],
            "posts": board.recording.posts()[before:],
            "envelope": gate_envelope(result.stdout),
            "dirs": [project, bin_dir]}


# ── the go and eda projects ─────────────────────────────────────────────────

#: The go module whose gate runs two suites, and the flag that skips the
#: lint stage it declares no linter for.
GO_FIXTURE = "package-graph"
SKIP_LINT = "--skip-lint"

#: The eda project's one entry: two passing tests of the fixture's
#: `tests/unit`.
EDA_UNIT_ENTRY = (
    '[targets."unit"]\nframework = "eda-pytest"\npaths = ['
    '"tests/unit/check_board.py::test_the_netlist_names_every_part", '
    '"tests/unit/check_board.py::test_the_supply_rail_is_five_volts"]')


def drive_go_gate(case):
    """One go `pre-merge-gate`, in full, over a fresh copy of the
    `package-graph` module: its result, its envelope and the tier of each
    run it opened."""
    project = GoProject(case, fixture=GO_FIXTURE)
    result = project.drive(SKIP_LINT, verb=GATE_VERB)
    return {"result": result, "envelope": gate_envelope(result.stdout),
            "run_tiers": [(start or {}).get("tier") for start in project.starts()]}


def drive_eda_gate(case):
    """One eda `pre-merge-gate`, in full, over a fresh copy of the eda
    fixture project declaring only `EDA_UNIT_ENTRY`: its result, its
    envelope and the tier of each run it opened."""
    board = RecordingBoard()
    case.addCleanup(board.close)
    project = EdaProject(case, board=board)
    project.declare_only_the_board()
    project.declare(EDA_UNIT_ENTRY)
    python = RecordingInterpreter(
        os.path.join(scratch(case, "gate-statement-eda-python-"), "bin", "python"))
    result = project.drive(GATE_VERB, python=python.path)
    return {"result": result, "envelope": gate_envelope(result.stdout),
            "run_tiers": [(body or {}).get("tier") for path, body in project.posts()
                          if path == START]}


# ── reading a drive ─────────────────────────────────────────────────────────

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


def gate_milestones(drive):
    """Every `pre-merge-gate` milestone the drive posted."""
    return [body for path, body in drive["posts"]
            if path == MILESTONES and isinstance(body, dict)
            and body.get("type") == GATE_VERB]


def suite_rows(envelope):
    """The envelope's `suites` rows, keyed by `suite`."""
    rows = (envelope or {}).get("suites")
    return {str(row.get("suite")): row for row in rows or [] if isinstance(row, dict)}


def transcript(drive):
    result = drive["result"]
    return (f"exit={result.returncode} stdout={(result.stdout or '')[-2500:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")
