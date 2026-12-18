"""The plain helpers of
`tests/client/fleet/integration/test_a_client_says_what_a_change_would_select_without_running_it.py`.
Holds no `TestCase` and no test.

A scratch git project per drive, carrying one change from its base: the
project's own declaration of two gated suites and an excluded one (each
map-based stack's own: bun's `package.json` scripts, python's and eda's
`[targets]` entries, arduino's native `make` targets), a `[gate.scope]` map
over them, and its board, a recording board in the server's own shapes.

Each project is asked two things about its change:

- `scope`, the client verb that answers what a `--scope` gate would select,
  driven with no identity and with every runner, checker and interpreter it
  could reach recorded instead of run (`scope_bin_dir`);
- `pre-merge-gate --scope`, the real gate, driven as the scoped-gate suites
  drive it, after `scope`, on the same project and change.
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
    BUN_SUITE,
    EXCLUDED_SUITE,
    PYTHON_SUITE,
    _executable,
)
from tests.client.a_scoped_gate_refuses_what_it_cannot_run_helpers import (
    _declare,
)
from tests.client.client_fleet_envelope_census_helpers import (
    _FAKE_TOOLS,
    CLIENT_FILES,
    EDA_FRAMEWORK,
    EDA_PROBE_DIR,
    _append_to_config,
    _make_project_dir,
    drive_verb,
)
from tests.client.every_verb_that_files_a_run_is_refused_while_a_cycle_is_active_helpers import (
    _LOG_SNIPPET,
    _PYTHON_WRAPPER,
    INVOCATION_LOG,
)
from tests.client.live_run_harness import (
    MILESTONE_POSTED_STATUS,
    PLANS_ANSWER,
    RecordingBoard,
    install_project,
    load_toon,
    milestone_posted,
    new_scratch,
    scrubbed_env,
)
from tests.client.the_gate_records_its_outcome_and_a_red_gate_stops_the_close_helpers import (
    _SILENT_MAKE_BODY,
    _write_native_fixture,
)

TOON = load_toon()
SCOPE_VERB = "scope"
GATE_VERB = "pre-merge-gate"
SCOPE_FLAG = "--scope"
SCOPE_TABLE = "[gate.scope]"
TIMEOUT = 180

#: The environment a drive never inherits: an identity, a cycle, or a
#: runner, interpreter or project an ambient session names.
STEERING_ENV = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "WORKFLOW_CYCLE_ID",
                "WORKFLOW_CYCLE", "WORKFLOW_ROLE", "WORKFLOW_WAVE",
                "PY_CRUCIBLE_PYTHON", "EDA_CRUCIBLE_PYTHON",
                "BUN_CRUCIBLE_BUN", "BUN_CRUCIBLE_PACKAGE_DIR",
                "BUN_CRUCIBLE_PROJECT_DIR", "BUN_CRUCIBLE_NO_LIFECYCLE",
                "PYTHON_CRUCIBLE_PROJECT_DIR", "ARDUINO_CLI", "GIT_DIR",
                "GIT_WORK_TREE", "GIT_INDEX_FILE", "FAKE_BUN_FAIL",
                "FAKE_PYTHON_FAIL", "FAKE_TSC_FAIL")

# ── the throwaway repository and the change it carries ──────────────────────

#: What the base commit tracks: one file under each mapped, forcing, ignored
#: and unmapped directory.
TRACKED = {
    "app/a.ts": "export const a = 1;\n",
    "lib/c.txt": "c\n",
    "build/gen.txt": "generated\n",
    "docs/guide.md": "# guide\n",
    "tools/w.txt": "w\n",
}

#: Everything at the project's top level but these directories is ignored, so
#: the fixture's own files (the client's config, the fakes, the reports a
#: gate writes) are never a changed path.
GITIGNORE = "/*\n!/.gitignore\n" + "".join(
    f"!/{directory}/\n" for directory in ("app", "lib", "build", "docs", "tools"))

FIRST_GLOBS = ["app/**"]
SECOND_GLOBS = ["lib/**"]
FULL_GLOBS = ["build/**"]
IGNORE_GLOBS = ["docs/**"]

#: The path no suite and no `ignore` glob maps.
UNMAPPED_PATH = "tools/w.txt"

#: Each change a project carries: paths modified and committed on the
#: branch, paths modified in the working tree only, and new untracked paths.
CHANGES = {
    # A committed app change, an ignored docs change, and an untracked app
    # file: three changed paths, all selecting the first suite.
    "selects-first": {"commit": ["app/a.ts", "docs/guide.md"],
                      "untracked": ["app/sub/new.ts"]},
    "full-glob": {"commit": ["build/gen.txt", "app/a.ts", UNMAPPED_PATH]},
    "unmapped": {"commit": [UNMAPPED_PATH, "app/a.ts"]},
    "all-ignored": {"commit": ["docs/guide.md"]},
}

_GIT_IDENTITY = {
    "GIT_AUTHOR_NAME": "scope-verb-fixture",
    "GIT_AUTHOR_EMAIL": "scope-verb-fixture@example.invalid",
    "GIT_COMMITTER_NAME": "scope-verb-fixture",
    "GIT_COMMITTER_EMAIL": "scope-verb-fixture@example.invalid",
    "GIT_CONFIG_NOSYSTEM": "1",
}


def _git(project, gitconfig, *args):
    """git in the fixture repository, with an empty global configuration, no
    system one, no hooks and no signing; a fixture that cannot build its
    repository is a fixture bug, so a failure raises."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(_GIT_IDENTITY)
    env["GIT_CONFIG_GLOBAL"] = str(gitconfig)
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
         *args], cwd=str(project), env=env, check=True, capture_output=True,
        text=True)


def _write(project, name, text):
    path = Path(project, name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _touch(project, name):
    path = Path(project, name)
    path.write_text(path.read_text(encoding="utf-8") + "changed\n",
                    encoding="utf-8")


def build_change(project, base, change, gitconfig):
    """A repository at `project`: the tracked files committed on `base`, then
    a `feature` branch carrying `change`."""
    _write(project, ".gitignore", GITIGNORE)
    for name, text in TRACKED.items():
        _write(project, name, text)
    _git(project, gitconfig, "init", "-q", "-b", base)
    _git(project, gitconfig, "add", "-A")
    _git(project, gitconfig, "commit", "-q", "-m", "base")
    _git(project, gitconfig, "checkout", "-q", "-b", "feature")
    if change.get("commit"):
        for name in change["commit"]:
            _touch(project, name)
        _git(project, gitconfig, "add", "-A")
        _git(project, gitconfig, "commit", "-q", "-m", "change")
    for name in change.get("worktree", ()):
        _touch(project, name)
    for name in change.get("untracked", ()):
        _write(project, name, "new\n")


def scope_table(suites, base=None, extra=()):
    """A `[gate.scope]` table: `suites` mapping each suite to its globs, the
    shared `full` and `ignore` globs, `base` when given, and `extra` lines."""
    lines = ["", SCOPE_TABLE]
    if base is not None:
        lines.append(f"base = {json.dumps(base)}")
    lines += [f"full = {json.dumps(FULL_GLOBS)}",
              f"ignore = {json.dumps(IGNORE_GLOBS)}", *extra,
              "", "[gate.scope.suites]"]
    lines += [f"{json.dumps(name)} = {json.dumps(globs)}"
              for name, globs in suites.items()]
    return "\n".join(lines) + "\n"


def declare_scope(project, table):
    config = Path(project, "crucible.toml")
    config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                      + table, encoding="utf-8")


# ── reading what a drive did ────────────────────────────────────────────────

def recorded_calls(directory):
    """Every invocation a recording fake in `directory` logged."""
    log = Path(directory) / INVOCATION_LOG
    return log.read_text().splitlines() if log.exists() else []


def envelope_of(stdout, verb):
    """The LAST envelope on stdout whose verb is `verb`, or None."""
    out = stdout or ""
    for match in reversed(list(re.finditer(r"(?m)^axi:", out))):
        try:
            decoded = TOON.decode(out[match.start():])
        except ValueError:
            continue
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        if isinstance(axi, dict) and axi.get("verb") == verb:
            return axi
    return None


def any_envelope(stdout):
    """The last envelope on stdout, whatever its verb, or None."""
    out = stdout or ""
    for match in reversed(list(re.finditer(r"(?m)^axi:", out))):
        try:
            decoded = TOON.decode(out[match.start():])
        except ValueError:
            continue
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        if isinstance(axi, dict):
            return axi
    return None


def transcript(result):
    return (f"exit={result.returncode} stdout={(result.stdout or '')[-2000:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


# ── what `scope` could reach, recorded ──────────────────────────────────────

#: Every runner, checker, linter and interpreter a map-based client could
#: start by name, beside the census's own toolchain names.
_RECORDED_NAMES = tuple(_FAKE_TOOLS) + (
    "python", "python3", "pytest", "bunx", "npx", "tsc", "uv", "ruff",
    "eslint", "biome", "arduino", "platformio", "pio")

#: What each recording fake does once it has logged its call: answer as a
#: clean, empty run would.
_RECORDED_BODY = "raise SystemExit(0)\n"

#: The linter a census project declares, and the recorded one it is swapped
#: for: the census names its linter by an absolute path, which no PATH reaches.
_CENSUS_LINT = json.dumps(
    [sys.executable, "-c", "print('census lint: nothing found')"])
RECORDED_LINTER = "lint-recorded"


def scope_bin_dir():
    """A directory of recording fakes, one per name a map-based client could
    run, plus `python-recorded` (the interpreter `scope` is handed through
    each client's interpreter variable) and `lint-recorded` (the project's
    declared linter). Each logs its call to the directory's invocation log
    and exits 0. Each is run by this interpreter by its absolute path, so a
    recorded `python3` on PATH never runs another fake."""
    bin_dir = Path(tempfile.mkdtemp(prefix="scope-verb-bin-"))
    for name in _RECORDED_NAMES + (_PYTHON_WRAPPER,):
        _executable(str(bin_dir / name), _LOG_SNIPPET + _RECORDED_BODY)
    _executable(str(bin_dir / RECORDED_LINTER),
                _LOG_SNIPPET + "print('census lint: nothing found')\n")
    return bin_dir


def record_the_census_linter(project, bin_dir):
    """Swap the census project's declared linter for the recorded one in
    `bin_dir`, which prints the same clean line."""
    config = Path(project, "crucible.toml")
    text = config.read_text(encoding="utf-8")
    declared = f"command = {_CENSUS_LINT}"
    if declared not in text:
        raise AssertionError(f"the census project declares no linter to "
                             f"record: {config}")
    config.write_text(text.replace(declared, "command = " + json.dumps(
        [str(Path(bin_dir) / RECORDED_LINTER)])), encoding="utf-8")


def drive_scope(stack, board, project, bin_dir, *, extra=()):
    """`scope` over `project`, with no `--agent` and no cycle, every name in
    `bin_dir` first on PATH and each client's interpreter and runner
    variables naming its recorded fakes."""
    recorded = {"PY_CRUCIBLE_PYTHON": str(Path(bin_dir) / _PYTHON_WRAPPER),
                "EDA_CRUCIBLE_PYTHON": str(Path(bin_dir) / _PYTHON_WRAPPER),
                "BUN_CRUCIBLE_BUN": str(Path(bin_dir) / "bun")}
    argv = [SCOPE_VERB, "--project-dir", str(project)] + list(extra)
    return drive_verb(CLIENT_FILES[stack.CLIENT], argv, project, Path(bin_dir),
                      timeout=TIMEOUT, extra_env=recorded, board=board.url)


# ── the board ───────────────────────────────────────────────────────────────

class GateBoard:
    """A recording board in the server's shapes: health stating that it
    records a gate's scope, suites and scope statements, every ingest
    answered with one passing test, a recorded milestone answered 201 with a
    minted event id, and the plans read holding every plan `file_plan`
    filed."""

    def __init__(self, name):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.name = name
        self.key = f"{name}-key"
        self._plans = []
        self._cycle_seq = 0
        health = self.recording.default_health()
        health["milestones"] = {"gate": ["scope", "suites", "scopeSelection",
                                         "wouldScope"]}
        self.recording.script_health(health)
        self.recording.script_run(passed=1)
        self.recording.answer("POST", "/api/v2/milestones",
                              milestone_posted(self.recording.mint_event_id()),
                              status=MILESTONE_POSTED_STATUS)

    def install(self, project_dir):
        install_project(project_dir, self.url, self.key, self.name)

    def file_plan(self, label):
        """One plan for `label` with one done cycle; returns the cycle id."""
        self._cycle_seq += 1
        cycle_id = 2600 + self._cycle_seq
        self._plans.append({
            "planId": len(self._plans) + 1, "projectKey": self.key, "cr": label,
            "status": "open", "orchestrator": f"{label}-orchestrator",
            "cycles": [{"id": cycle_id, "label": "solo", "kind": "red-green",
                        "status": "done"}]})
        self.recording.answer("GET", f"/api/v2/projects/{self.key}/plans",
                              {**PLANS_ANSWER, "plans": self._plans,
                               "filed": len(self._plans)}, prefix=True)
        return cycle_id

    def requests(self):
        """Every request the board took, of any method, in wire order."""
        return [(method, path) for _, method, path, _body in self.recording.events]

    def close(self):
        self.recording.close()


# ── the four map-based clients ──────────────────────────────────────────────

class BunStack:
    """bun: `test:unit` run on its own as `bun run test:unit`, `test:client`
    a python suite it dispatches, `test:e2e` declared and excluded. The base
    is the default `develop`, undeclared."""

    CLIENT = "bun"
    FIRST, SECOND = BUN_SUITE, PYTHON_SUITE
    UNDECLARED = "test:nowhere"
    BASE = "develop"
    DECLARED_BASE = None
    CENSUS_PROJECT = False

    @staticmethod
    def make_project(board):
        """The project, and the directory its gate's fakes log to."""
        project = Path(new_scratch("scope-verb-bun-"))
        (project / "tests").mkdir()
        _executable(str(project / "fake_bun.py"), _LOG_SNIPPET + _FAKE_BUN)
        _executable(str(project / "fake_python.py"), _LOG_SNIPPET + _FAKE_PYTHON)
        python_suite = " ".join(shlex.quote(part) for part in (
            sys.executable, str(CLIENT_FILES["python"]), "regression",
            "--project-dir", str(project), "--python",
            str(project / "fake_python.py"), "--reports", "py-reports"))
        (project / "package.json").write_text(json.dumps({
            "name": "scope-verb-bun", "private": True,
            "scripts": {BUN_SUITE: "bun test tests", PYTHON_SUITE: python_suite,
                        EXCLUDED_SUITE: "bunx bddgen && bunx playwright test"}},
            indent=2))
        board.install(str(project))
        return project, project

    @staticmethod
    def gate(board, project, _log_dir, agent, cycle_id, extra):
        env = scrubbed_env(None)
        for key in STEERING_ENV:
            env.pop(key, None)
        del board  # the project's own config names it
        return subprocess.run(
            [sys.executable, str(CLIENT_FILES["bun"]), GATE_VERB,
             "--agent", agent, "--project-dir", str(project),
             "--package-dir", str(project), "--bun", str(project / "fake_bun.py"),
             "--reports", "reports", "--cycle", str(cycle_id)] + list(extra),
            cwd=str(project), env=env, capture_output=True, text=True,
            timeout=TIMEOUT, check=False)


def _recording_bin_dir(client, bodies=None):
    """The census's passing fakes, `bodies` replacing any of them, each
    recording its invocations in its own bin directory."""
    bin_dir = Path(tempfile.mkdtemp(prefix=f"scope-verb-{client}-bin-"))
    for name, body in {**_FAKE_TOOLS, **(bodies or {})}.items():
        shebang, rest = body.split("\n", 1)
        path = bin_dir / name
        path.write_text(shebang + "\n" + _LOG_SNIPPET + rest)
        path.chmod(0o755)
    return bin_dir


class _CensusStack:
    """A client driven as the scoped-gate suites drive it: the census's
    project and fakes, its own declaration of two gated suites and an
    excluded one, the project key in `.env`, and the base declared: `main`."""

    CLIENT = ""
    FIRST, SECOND = "unit", "integration"
    UNDECLARED = "module"
    BASE = "main"
    DECLARED_BASE = "main"
    CENSUS_PROJECT = True
    BIN_BODIES: "dict[str, str]" = {}

    @classmethod
    def make_project(cls, board):
        project = _make_project_dir(cls.CLIENT)
        env_lines = [f"CRUCIBLE_PROJECT_KEY={board.key}\n"]
        if cls.CLIENT == "arduino":
            env_lines.append(f"CRUCIBLE_PROJECT_NAME={board.name}\n")
        (project / ".env").write_text("".join(env_lines))
        cls.declare_suites(project)
        return project, _recording_bin_dir(cls.CLIENT, cls.BIN_BODIES)

    @classmethod
    def declare_suites(cls, project):
        _declare(cls.CLIENT, project)

    @staticmethod
    def gate_flags(_log_dir):
        return []

    @classmethod
    def gate(cls, board, project, log_dir, agent, cycle_id, extra):
        argv = ([GATE_VERB, "--agent", agent, "--project-dir", str(project),
                 "--cycle", str(cycle_id)] + cls.gate_flags(log_dir)
                + list(extra))
        return drive_verb(CLIENT_FILES[cls.CLIENT], argv, project, log_dir,
                          timeout=TIMEOUT, board=board.url)


def _python_wrapper(bin_dir):
    """The recorded interpreter a gate is handed: it logs, then runs this
    interpreter."""
    wrapper = Path(bin_dir) / _PYTHON_WRAPPER
    wrapper.write_text(
        "#!/usr/bin/env python3\n" + _LOG_SNIPPET
        + f"_o.execv({sys.executable!r}, [{sys.executable!r}] + _s.argv[1:])\n")
    wrapper.chmod(0o755)


class ArduinoStack(_CensusStack):
    """arduino: `junit-unit`, `junit-integration` and an excluded
    `junit-e2e`, each a native `make` target. The fake `make` writes nothing:
    every run reads the native reports the fixture wrote."""

    CLIENT = "arduino"
    FIRST, SECOND = "junit-unit", "junit-integration"
    UNDECLARED = "junit-module"
    BIN_BODIES = {"make": _SILENT_MAKE_BODY}

    @classmethod
    def declare_suites(cls, project):
        _declare(cls.CLIENT, project)
        _write_native_fixture(project, "pass")


class EdaStack(_CensusStack):
    """eda: a `unit`, an `integration` and an excluded `e2e` entry, each over
    a probe file of its own, run by a recorded interpreter as pytest."""

    CLIENT = "eda"
    FIRST, SECOND = "unit", "integration"
    ENTRY_PATHS = {"unit": f"{EDA_PROBE_DIR}/test_probe.py",
                   "integration": f"{EDA_PROBE_DIR}/test_integration_probe.py",
                   "e2e": f"{EDA_PROBE_DIR}/test_e2e_probe.py"}

    @classmethod
    def declare_suites(cls, project):
        for tier in ("integration", "e2e"):
            Path(project, cls.ENTRY_PATHS[tier]).write_text(
                f"def test_{tier}_probe_passes():\n    assert 1 == 1\n")
        _append_to_config(project, "".join(
            f'[targets."{tier}"]\nframework = "{EDA_FRAMEWORK}"\n'
            f'paths = ["{path}"]\n\n' for tier, path in cls.ENTRY_PATHS.items()))

    @staticmethod
    def gate_flags(log_dir):
        return ["--python", str(Path(log_dir) / _PYTHON_WRAPPER)]

    @classmethod
    def make_project(cls, board):
        project, bin_dir = super().make_project(board)
        _python_wrapper(bin_dir)
        return project, bin_dir


class PythonStack(_CensusStack):
    """python: `unit` and `integration/fleet`, each a `[targets]` entry of
    framework `unittest` over a start dir of its own, and an excluded `e2e`;
    run by a recorded interpreter."""

    CLIENT = "python"
    FIRST, SECOND = "unit", "integration/fleet"
    START_DIRS = {"unit": "tests/unit", "integration/fleet": "tests/integration",
                  "e2e": "tests/e2e"}

    @classmethod
    def declare_suites(cls, project):
        for suite, start in cls.START_DIRS.items():
            name = suite.replace("/", "_")
            path = Path(project, start, f"test_{name}_probe.py")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(
                "import unittest\n\n\nclass ProbeCase(unittest.TestCase):\n"
                f"    def test_the_{name}_probe_passes(self):\n"
                "        self.assertEqual(1, 1)\n", encoding="utf-8")
        _append_to_config(project, "".join(
            f'[targets."{suite}"]\nframework = "unittest"\nstart_dir = "{start}"\n\n'
            for suite, start in cls.START_DIRS.items()))

    @staticmethod
    def gate_flags(log_dir):
        return ["--python", str(Path(log_dir) / _PYTHON_WRAPPER)]

    @classmethod
    def make_project(cls, board):
        project, bin_dir = super().make_project(board)
        _python_wrapper(bin_dir)
        return project, bin_dir
