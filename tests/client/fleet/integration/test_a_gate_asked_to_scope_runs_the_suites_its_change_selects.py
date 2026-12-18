"""A gate asked to scope itself runs, files and states the suites its change
selects -- and a gate not asked runs in full, stating what it would select.

`pre-merge-gate --scope` reads the project's `[gate.scope]` map, measures the
change from the map's `base` (the merge base of `base` and `HEAD`, the working
tree, and untracked files git does not ignore), and runs only the suites the
changed paths select. A selected suite of the invoking stack runs on its own
(its declared target), never as the stack's whole regression, and an
unselected suite, own-stack or dispatched, does not run. A `full` glob, a
changed path no suite and no `ignore` glob maps, or a change with no path
outside `ignore` makes it run in full instead.

The envelope's top-level `scope` stays the string `scoped` or `full`. A
`--scope` gate, scoped or fallen back to full, carries `scopeSelection`:
`{scope, reason, base, changedPaths, suites, full, unmapped}`, `reason` being
`full-glob`, `unmapped`, `all-ignored` (every changed path matched an
`ignore` glob) or null when scoped, `changedPaths` a count, `suites`
each selected suite mapped to the globs that selected it, `full` the matched
`full` globs, `unmapped` the unmapped paths. A full gate of a project with a
map, run without `--scope`, carries `wouldScope` of the same shape and no
`scopeSelection`, and runs exactly what it runs with no map. The gate's
milestone carries the same object as its envelope. A scoped gate measures no
coverage.

`--scope` is refused before anything runs or posts: with no `[gate.scope]`
table, beside `--suites`, with an invalid table, and with a map naming a suite
the project does not declare. rust is the exception to the first: its crate
graph scopes a gate with no table, so it is not refused, and a changed path no
crate owns runs it in full, named `unmapped`. Its fake `cargo` answers
`cargo metadata` with two crates, `app` and `shared`, whose directories are
`app/` and `lib/`; the real graph's narrowing is proved over real cargo and
nextest in `test_a_scoped_rust_gate_runs_the_crates_a_change_reaches`.

Driven for seven clients, each against the same recording board the
named-suites gate tests use, as an OS subprocess over a scratch project in a
throwaway git repository whose every toolchain is a fake recording each
invocation:

  * bun, whose suites are `package.json` scripts: `test:unit` its own,
    `test:client` a python suite it dispatches to the python client;
  * rust, whose suites are its tiers, declared as nextest profiles: `unit`
    and `integration` both its own, a selected one run as `cargo nextest run
    ... -P <profile>` and never the whole suite's `-P ci`;
  * maven, whose suites are `pom.xml` profiles: a selected one run as `mvn
    ... -P<profile>`, never as the whole suite's profile-less `mvn clean
    verify`;
  * arduino, whose suites are native `make` targets: a selected one run as
    `make junit-<tier>`, never as the whole suite's `make junit`;
  * go, whose suites are `untagged` (its untagged run) and each tier a build
    tag declares: a selected tier run as `go test -tags <tier>`; its fake
    `go list` answers the packages `app`, `app/sub` and `lib`, and no package
    at the module root;
  * eda, whose suites are its declared entries, each over its own probe file:
    a selected one run as pytest over that entry's paths alone;
  * python, whose suites are its declared `[targets]` entries of framework
    `unittest`, each a start dir of its own: a selected one run as a unittest
    discovery from that start dir alone, never the whole suite's `tests`.

go, eda and python have no whole-suite run beside their suites' (go's
`untagged` is one of them, eda and python run each entry): on them the gate
ran in full when every declared suite ran. python's full gate measures its
coverage with a map as without one, and a scoped one measures none.

Coverage is observed on bun (`bun test --coverage` and the lcov its ingest
carries), maven (the JaCoCo CSV its build leaves) and arduino (the native
lcov); go's and eda's gates measure none, scoped or full.

Invocation:
    python3 -m unittest tests.client.fleet.integration.test_a_gate_asked_to_scope_runs_the_suites_its_change_selects -v
"""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client.a_gate_milestone_carries_each_suite_result_helpers import (
    _FAKE_BUN,
    _FAKE_PYTHON,
    BUN_SUITE,
    EXCLUDED_SUITE,
    PYTHON_CASE,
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
from tests.client.fake_nextest import held_results
from tests.client.live_run_harness import (
    MILESTONE_POSTED_STATUS,
    PLANS_ANSWER,
    START,
    RecordingBoard,
    install_project,
    junit_sent,
    load_toon,
    milestone_posted,
    new_scratch,
    scrubbed_env,
    stream_sent,
)
from tests.client.the_gate_records_its_outcome_and_a_red_gate_stops_the_close_helpers import (
    _SILENT_MAKE_BODY,
    _write_native_fixture,
)

TOON = load_toon()
GATE_VERB = "pre-merge-gate"
SCOPE_FLAG = "--scope"
SUITES_FLAG = "--suites"
RELEASE_FLAG = "--release"
SCOPE_TABLE = "[gate.scope]"
TIMEOUT = 180

#: The run routes a filed run's ingest is posted to.
RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")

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
#: the fixture's own files (the client's config, the fakes, the reports the
#: gate writes, the invocation log) are never a changed path.
GITIGNORE = "/*\n!/.gitignore\n" + "".join(
    f"!/{directory}/\n" for directory in ("app", "lib", "build", "docs", "tools"))

#: The globs every scenario's map declares beside its two suites'.
FIRST_GLOBS = ["app/**"]
SECOND_GLOBS = ["lib/**"]
FULL_GLOBS = ["build/**"]
IGNORE_GLOBS = ["docs/**"]

#: Each change the gate is run over: paths modified and committed on the
#: branch, paths modified in the working tree only, and new untracked paths.
CHANGES = {
    # A committed app change, an ignored docs change, and an untracked app
    # file: three changed paths, all selecting the first suite.
    "selects-first": {"commit": ["app/a.ts", "docs/guide.md"],
                      "untracked": ["app/sub/new.ts"]},
    "selects-second": {"commit": ["lib/c.txt"]},
    # A full glob wins, and the unmapped tools file is still named.
    "full-glob": {"commit": ["build/gen.txt", "app/a.ts", "tools/w.txt"]},
    "unmapped": {"commit": ["tools/w.txt", "app/a.ts"]},
    "all-ignored": {"commit": ["docs/guide.md"]},
    "untracked-unmapped": {"worktree": ["app/a.ts"],
                           "untracked": ["tools/new.txt"]},
}

_GIT_IDENTITY = {
    "GIT_AUTHOR_NAME": "scope-gate-fixture",
    "GIT_AUTHOR_EMAIL": "scope-gate-fixture@example.invalid",
    "GIT_COMMITTER_NAME": "scope-gate-fixture",
    "GIT_COMMITTER_EMAIL": "scope-gate-fixture@example.invalid",
    "GIT_CONFIG_NOSYSTEM": "1",
}


def _git(project, *args):
    """git in the fixture repository, with no global or system configuration,
    no hooks and no signing; a fixture that cannot build its repository is a
    fixture bug, so a failure raises."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(_GIT_IDENTITY)
    env["GIT_CONFIG_GLOBAL"] = _EMPTY_GITCONFIG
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


def build_change(project, base, change):
    """A repository at `project`: the tracked files committed on `base`, then
    a `feature` branch carrying `change`."""
    _write(project, ".gitignore", GITIGNORE)
    for name, text in TRACKED.items():
        _write(project, name, text)
    _git(project, "init", "-q", "-b", base)
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    if change.get("commit"):
        for name in change["commit"]:
            _touch(project, name)
        _git(project, "add", "-A")
        _git(project, "commit", "-q", "-m", "change")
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

def _invocations(directory):
    log = Path(directory) / INVOCATION_LOG
    return log.read_text().splitlines() if log.exists() else []


def _invoked(lines, *shape):
    """The recorded invocations of `shape[0]` (the tool) whose arguments carry
    every word of `shape[1:]`."""
    tool, words = shape[0], shape[1:]
    found = []
    for line in lines:
        name, _, rest = line.partition(" ")
        argv = rest.split()
        if name == tool and all(word in argv for word in words):
            found.append(line)
    return found


def _profile(line):
    """The nextest profile an invocation names with `-P`/`--profile`."""
    argv = line.split()
    for flag in ("-P", "--profile"):
        if flag in argv[:-1]:
            return argv[argv.index(flag) + 1]
    return None


def _shapes(lines, probes=None):
    """Each invocation as its tool and first two arguments, sorted: what ran,
    without the per-drive paths further along its argv, and without any
    invocation `probes` matches -- a read of the stack's declaration or
    toolchain that runs nothing."""
    return sorted(" ".join(line.split()[:3]) for line in lines
                  if probes is None or not probes.match(line))


def _gate_envelope(stdout):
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


def _transcript(result):
    return (f"exit={result.returncode} stdout={(result.stdout or '')[-2000:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


# ── the two clients ─────────────────────────────────────────────────────────

#: Inserted after the fake `bun`'s log line: an invocation handed
#: `--coverage-dir=<dir>` leaves an lcov report there, as bun's does.
_LCOV_SNIPPET = (
    "for _a in _s.argv[1:]:\n"
    "    if _a.startswith('--coverage-dir='):\n"
    "        _d = _a.split('=', 1)[1]\n"
    "        _o.makedirs(_d, exist_ok=True)\n"
    "        with open(_o.path.join(_d, 'lcov.info'), 'w') as _l:\n"
    "            _l.write('SF:app/a.ts\\nDA:1,1\\nLF:1\\nLH:1\\nend_of_record\\n')\n"
)


class BunStack:
    """bun: `test:unit` is its own suite, run on its own as `bun run
    test:unit`; `test:client` is a python suite it dispatches; `test:e2e` is
    declared and excluded. The base is the default `develop`, undeclared."""

    CLIENT = "bun"
    FIRST, SECOND = BUN_SUITE, PYTHON_SUITE
    FIRST_TIER = "unit"
    UNDECLARED = "test:nowhere"
    BASE = "develop"
    DECLARED_BASE = None
    PROBES = None
    COVERAGE_CODEC = "lcov"
    COVERAGE_FLAG = "--coverage"

    @staticmethod
    def make_project(board):
        """The project, and the directory its fakes log invocations to."""
        project = Path(new_scratch("scope-gate-bun-"))
        (project / "tests").mkdir()
        _executable(str(project / "fake_bun.py"),
                    _LOG_SNIPPET + _LCOV_SNIPPET + _FAKE_BUN)
        _executable(str(project / "fake_python.py"), _LOG_SNIPPET + _FAKE_PYTHON)
        python_suite = " ".join(shlex.quote(part) for part in (
            sys.executable, str(CLIENT_FILES["python"]), "regression",
            "--project-dir", str(project), "--python",
            str(project / "fake_python.py"), "--reports", "py-reports"))
        (project / "package.json").write_text(json.dumps({
            "name": "scope-gate-bun", "private": True,
            "scripts": {BUN_SUITE: "bun test tests", PYTHON_SUITE: python_suite,
                        EXCLUDED_SUITE: "bunx bddgen && bunx playwright test"}},
            indent=2))
        board.install(str(project))
        return project, project

    @staticmethod
    def gate(board, project, _log_dir, agent, cycle_id, extra):
        env = scrubbed_env(None)
        for key in ("BUN_CRUCIBLE_PACKAGE_DIR", "BUN_CRUCIBLE_PROJECT_DIR",
                    "BUN_CRUCIBLE_BUN", "BUN_CRUCIBLE_NO_LIFECYCLE",
                    "PYTHON_CRUCIBLE_PROJECT_DIR", "CRUCIBLE_AGENT_ID",
                    "CRUCIBLE_PROJECT_KEY", "FAKE_BUN_FAIL", "FAKE_PYTHON_FAIL",
                    "FAKE_TSC_FAIL"):
            env.pop(key, None)
        del board  # the project's own config names it
        return subprocess.run(
            [sys.executable, str(CLIENT_FILES["bun"]), GATE_VERB,
             "--agent", agent, "--project-dir", str(project),
             "--package-dir", str(project), "--bun", str(project / "fake_bun.py"),
             "--reports", "reports", "--cycle", str(cycle_id)] + list(extra),
            cwd=str(project), env=env, capture_output=True, text=True,
            timeout=TIMEOUT, check=False)

    @staticmethod
    def suite_runs(ran, suite):
        """The invocations that ran `suite` on its own."""
        if suite == PYTHON_SUITE:
            return [line for line in ran
                    if line.split()[:1] == ["fake_python.py"]
                    and line.split()[1:2] != ["-c"]]
        return _invoked(ran, "fake_bun.py", "run", suite)

    @staticmethod
    def whole_suite_runs(ran):
        return _invoked(ran, "fake_bun.py", "test")


def _recording_bin_dir(client, bodies=None, snippets=None):
    """The census's passing fakes, `bodies` replacing any of them, each
    recording its invocations in its own bin directory, with `snippets`
    inserted after a fake's log line."""
    bin_dir = Path(tempfile.mkdtemp(prefix=f"scope-gate-{client}-bin-"))
    for name, body in {**_FAKE_TOOLS, **(bodies or {})}.items():
        shebang, rest = body.split("\n", 1)
        path = bin_dir / name
        path.write_text(shebang + "\n" + _LOG_SNIPPET
                        + (snippets or {}).get(name, "") + rest)
        path.chmod(0o755)
    return bin_dir


#: Inserted after the fake `cargo`'s log line: `cargo metadata` answers, in
#: cargo's own format (version 1), a workspace at `--manifest-path`'s
#: directory, else the working directory, of two crates: `app` in `app/` and
#: `shared` in `lib/`, neither depending on the other.
_CARGO_METADATA_SNIPPET = (
    "if 'metadata' in _s.argv[1:]:\n"
    "    import json as _mj\n"
    "    _mroot = _o.getcwd()\n"
    "    if '--manifest-path' in _s.argv[1:-1]:\n"
    "        _mroot = _o.path.dirname(_o.path.abspath("
    "_s.argv[_s.argv.index('--manifest-path') + 1]))\n"
    "    _mpkgs = []\n"
    "    for _mname, _mdir in (('app', 'app'), ('shared', 'lib')):\n"
    "        _mhome = _o.path.join(_mroot, _mdir)\n"
    "        _mpkgs.append({'name': _mname, 'version': '0.1.0',\n"
    "            'id': 'path+file://' + _mhome + '#' + _mname + '@0.1.0',\n"
    "            'source': None, 'dependencies': [], 'features': {},\n"
    "            'manifest_path': _o.path.join(_mhome, 'Cargo.toml'),\n"
    "            'edition': '2021', 'metadata': None, 'publish': None,\n"
    "            'targets': [{'kind': ['lib'], 'crate_types': ['lib'],\n"
    "                'name': _mname, 'src_path': _o.path.join(_mhome, 'src', 'lib.rs'),\n"
    "                'edition': '2021', 'doc': True, 'doctest': True, 'test': True}]})\n"
    "    _mids = [_p['id'] for _p in _mpkgs]\n"
    "    _s.stdout.write(_mj.dumps({'packages': _mpkgs, 'workspace_members': _mids,\n"
    "        'workspace_default_members': _mids, 'resolve': None,\n"
    "        'target_directory': _o.path.join(_mroot, 'target'), 'version': 1,\n"
    "        'workspace_root': _mroot, 'metadata': None}) + '\\n')\n"
    "    _s.exit(0)\n"
)


def _rust_bin_dir():
    return _recording_bin_dir("rust", snippets={"cargo": _CARGO_METADATA_SNIPPET})


class RustStack:
    """rust: `unit`, `integration` and an excluded `e2e`, each a nextest
    profile; a selected one runs as `cargo nextest run ... -P <it>`, the whole
    suite as `-P ci`. The base is declared: `main`."""

    CLIENT = "rust"
    #: `cargo metadata` reads the crate graph and runs nothing.
    PROBES = re.compile(r"^cargo\b.*\bmetadata\b")
    FIRST, SECOND = "unit", "integration"
    FIRST_TIER = "unit"
    UNDECLARED = "module"
    BASE = "main"
    DECLARED_BASE = "main"
    #: A full gate's whole suite runs under llvm-cov's environment, not a
    #: flag, and files the lcov `cargo llvm-cov report` writes.
    COVERAGE_CODEC = "lcov"
    COVERAGE_FLAG = None

    @staticmethod
    def make_project(board):
        project = _make_project_dir("rust")
        bin_dir = _rust_bin_dir()
        (project / ".env").write_text(f"CRUCIBLE_PROJECT_KEY={board.key}\n")
        (project / ".config").mkdir(exist_ok=True)
        (project / ".config" / "nextest.toml").write_text("".join(
            f'[profile.{t}]\n\n[profile.{t}.junit]\npath = "junit.xml"\n\n'
            for t in ("unit", "integration", "e2e")))
        return project, bin_dir

    @staticmethod
    def gate(board, project, log_dir, agent, cycle_id, extra):
        argv = ([GATE_VERB, "--agent", agent, "--project-dir", str(project),
                 "--cycle", str(cycle_id), "--min-free-g", "1"] + list(extra))
        return drive_verb(CLIENT_FILES["rust"], argv, project, log_dir,
                          timeout=TIMEOUT, board=board.url)

    @staticmethod
    def suite_runs(ran, suite):
        return [line for line in _invoked(ran, "cargo", "nextest", "run")
                if _profile(line) == suite]

    @staticmethod
    def whole_suite_runs(ran):
        return [line for line in _invoked(ran, "cargo", "nextest", "run")
                if _profile(line) == "ci"]


class _CensusStack:
    """A client driven as the named-suites gate tests drive it: the census's
    project and fakes, its own declaration of `unit`/`integration` and an
    excluded `e2e` (or their stack's names), the project key in `.env`, and
    the base declared: `main`."""

    CLIENT = ""
    FIRST, SECOND = "unit", "integration"
    FIRST_TIER = "unit"
    UNDECLARED = "module"
    BASE = "main"
    DECLARED_BASE = "main"
    #: The invocations that read a declaration or the toolchain and run
    #: nothing, None when every invocation runs something.
    PROBES: "re.Pattern[str] | None" = None
    #: The codec of the coverage a full gate files, None when it files none;
    #: the flag its whole-suite run is handed to measure it, if any.
    COVERAGE_CODEC = None
    COVERAGE_FLAG = None
    BIN_BODIES: "dict[str, str]" = {}
    BIN_SNIPPETS: "dict[str, str]" = {}

    @classmethod
    def make_project(cls, board):
        project = _make_project_dir(cls.CLIENT)
        env_lines = [f"CRUCIBLE_PROJECT_KEY={board.key}\n"]
        if cls.CLIENT == "arduino":
            env_lines.append(f"CRUCIBLE_PROJECT_NAME={board.name}\n")
        (project / ".env").write_text("".join(env_lines))
        cls.declare_suites(project)
        return project, _recording_bin_dir(cls.CLIENT, cls.BIN_BODIES,
                                           cls.BIN_SNIPPETS)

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

    @classmethod
    def suite_runs(cls, ran, suite):
        """The invocations that ran `suite` on its own: each stack's own."""
        raise NotImplementedError(
            f"{cls.CLIENT}: suite_runs({len(ran)} lines, {suite!r})")

    @classmethod
    def every_suite_ran(cls, ran):
        """For a stack with no whole-suite run beside its suites': one entry
        per time both declared suites ran, which is how it runs in full. A
        suite that ran more often than the other pairs with nothing."""
        return [f"{first} && {second}" for first, second in zip(
            cls.suite_runs(ran, cls.FIRST), cls.suite_runs(ran, cls.SECOND),
            strict=False)]


#: Inserted after the fake `mvn`'s log line: every build leaves a JaCoCo CSV
#: where the quarkus-jacoco extension writes it, so a run that measures
#: coverage finds one and a run that does not must leave it unsent.
_JACOCO_SNIPPET = (
    "_o.makedirs(_o.path.join('target', 'jacoco-report'), exist_ok=True)\n"
    "with open(_o.path.join('target', 'jacoco-report', 'jacoco.csv'), 'w') as _j:\n"
    "    _j.write('GROUP,PACKAGE,CLASS,INSTRUCTION_MISSED,INSTRUCTION_COVERED,"
    "BRANCH_MISSED,BRANCH_COVERED,LINE_MISSED,LINE_COVERED,COMPLEXITY_MISSED,"
    "COMPLEXITY_COVERED,METHOD_MISSED,METHOD_COVERED\\n"
    "probe,probe,Probe,0,1,0,0,0,1,0,1,0,1\\n')\n"
)

#: maven's declared tier profiles, the excluded `e2e` among them.
_MAVEN_TIER_PROFILES = frozenset(("unit", "integration", "e2e"))


def _maven_profiles(line):
    """The profiles a recorded `mvn` invocation activates, `-P<ids>` or
    `-P <ids>`, comma-separated."""
    argv, profiles = line.split(), set()
    for index, word in enumerate(argv):
        if word == "-P" and index + 1 < len(argv):
            profiles.update(argv[index + 1].split(","))
        elif word.startswith("-P") and len(word) > 2:
            profiles.update(word[2:].split(","))
    return profiles


#: maven's reactor: an aggregator over the `app` and `lib` modules, so a path
#: under either is one the reactor places in a module, and the root `pom.xml`
#: declares the tier profiles.
_MAVEN_MODULES = ("app", "lib")


def _maven_pom(artifact, body):
    return (f"<project><modelVersion>4.0.0</modelVersion><groupId>probe</groupId>"
            f"<artifactId>{artifact}</artifactId><version>1</version>{body}</project>")


class MavenStack(_CensusStack):
    """maven: `unit`, `integration` and an excluded `e2e`, each a `pom.xml`
    profile; a selected one runs as `mvn ... -P<it>`, the whole suite as
    `mvn clean verify` activating no tier profile. The project is a reactor of
    `app` and `lib`, so the paths the changes name are placed in a module.
    Its JaCoCo CSV is filed as the coverage of a run that measures it."""

    CLIENT = "mvn"
    FIRST, SECOND = "unit", "integration"
    FIRST_TIER = "unit"
    COVERAGE_CODEC = "jacoco"
    BIN_SNIPPETS = {"mvn": _JACOCO_SNIPPET}

    @classmethod
    def declare_suites(cls, project):
        profiles = "".join(f"<profile><id>{t}</id></profile>"
                           for t in sorted(_MAVEN_TIER_PROFILES))
        modules = "".join(f"<module>{m}</module>" for m in _MAVEN_MODULES)
        Path(project, "pom.xml").write_text(_maven_pom(
            "probe", f"<packaging>pom</packaging><modules>{modules}</modules>"
                     f"<profiles>{profiles}</profiles>"))
        parent = ("<parent><groupId>probe</groupId><artifactId>probe</artifactId>"
                  "<version>1</version></parent>")
        for module in _MAVEN_MODULES:
            Path(project, module).mkdir(exist_ok=True)
            Path(project, module, "pom.xml").write_text(
                _maven_pom(module, parent))

    @classmethod
    def suite_runs(cls, ran, suite):
        return [line for line in _invoked(ran, "mvn")
                if suite in _maven_profiles(line)]

    @staticmethod
    def whole_suite_runs(ran):
        return [line for line in _invoked(ran, "mvn", "clean")
                if not _maven_profiles(line) & _MAVEN_TIER_PROFILES]


class ArduinoStack(_CensusStack):
    """arduino: `junit-unit`, `junit-integration` and an excluded
    `junit-e2e`, each a native `make` target; a selected one runs as `make
    junit-<tier>`, the whole suite as `make junit`. The fake `make` writes
    nothing: every run reads the native reports and lcov the fixture wrote,
    as the gate-outcome tests do."""

    CLIENT = "arduino"
    FIRST, SECOND = "junit-unit", "junit-integration"
    FIRST_TIER = "unit"
    UNDECLARED = "junit-module"
    COVERAGE_CODEC = "lcov"
    BIN_BODIES = {"make": _SILENT_MAKE_BODY}

    @classmethod
    def declare_suites(cls, project):
        _declare(cls.CLIENT, project)
        _write_native_fixture(project, "pass")

    @classmethod
    def suite_runs(cls, ran, suite):
        return _invoked(ran, "make", suite)

    @staticmethod
    def whole_suite_runs(ran):
        return _invoked(ran, "make", "junit")


def _go_tag(line):
    """The build tag a recorded `go test` names with `-tags`, or None."""
    argv = line.split()
    return argv[argv.index("-tags") + 1] if "-tags" in argv[:-1] else None


#: Inserted after the fake `go`'s log line: `go list`, answered as the real
#: one answers `go list -json ./...` -- one JSON object per package, each
#: directory under the working directory holding a `.go` file kept under
#: `-tags` (hidden, `_`/`testdata` and nested-module directories skipped),
#: with its `Dir`, `ImportPath`, `Name`, `GoFiles` and `TestGoFiles`, and no
#: import between them.
_GO_LIST_SNIPPET = (
    "if _s.argv[1:2] == ['list']:\n"
    "    import json as _lj\n"
    "    _la = _s.argv[1:]\n"
    "    _ltags = []\n"
    "    if '-tags' in _la[:-1]:\n"
    "        _ltags = [_t for _t in _la[_la.index('-tags') + 1].split(',') if _t]\n"
    "    _lroot = _o.getcwd()\n"
    "    _lmod = 'example.com/probe'\n"
    "    with open(_o.path.join(_lroot, 'go.mod')) as _lh:\n"
    "        for _ll in _lh:\n"
    "            if _ll.startswith('module '):\n"
    "                _lmod = _ll.split()[1]\n"
    "                break\n"
    "    def _lkept(_lp):\n"
    "        with open(_lp) as _lh:\n"
    "            _lf = _lh.readline().strip()\n"
    "        if not _lf.startswith('//go:build '):\n"
    "            return True\n"
    "        _le = _lf[len('//go:build '):].strip()\n"
    "        return (_le.lstrip('!') in _ltags) != _le.startswith('!')\n"
    "    for _ld, _ldirs, _lfiles in _o.walk(_lroot):\n"
    "        _ldirs[:] = sorted(_x for _x in _ldirs if not _x.startswith(('.', '_'))\n"
    "                           and _x != 'testdata'\n"
    "                           and not _o.path.exists(_o.path.join(_ld, _x, 'go.mod')))\n"
    "        _lgo = [_f for _f in sorted(_lfiles) if _f.endswith('.go')\n"
    "                and _lkept(_o.path.join(_ld, _f))]\n"
    "        if not _lgo:\n"
    "            continue\n"
    "        _lrel = _o.path.relpath(_ld, _lroot)\n"
    "        _lpkg = {'Dir': _ld, 'ImportPath': _lmod if _lrel == '.' else\n"
    "                 _lmod + '/' + _lrel.replace(_o.sep, '/'),\n"
    "                 'Name': _o.path.basename(_ld), 'Imports': [], 'Deps': []}\n"
    "        _lsrc = [_f for _f in _lgo if not _f.endswith('_test.go')]\n"
    "        _ltest = [_f for _f in _lgo if _f.endswith('_test.go')]\n"
    "        if _lsrc:\n"
    "            _lpkg['GoFiles'] = _lsrc\n"
    "        if _ltest:\n"
    "            _lpkg['TestGoFiles'] = _ltest\n"
    "        _s.stdout.write(_lj.dumps(_lpkg, indent='\\t') + '\\n')\n"
    "    _s.exit(0)\n"
)

#: A source file for each package of the go module: its tier tests live in
#: `app` (the first suite's directory) and its untagged probe test in `lib`
#: (the second's), so every path a change names under `app/` or `lib/` is
#: held by a package, and the module root holds none.
_GO_PACKAGE_FILES = {"app": "app.go", "app/sub": "sub.go", "lib": "lib.go"}


class GoStack(_CensusStack):
    """go: `untagged` (its untagged `go test -json ./...`, the whole run)
    and `integration`, declared by a `//go:build integration` test file and
    run as `go test ... -tags integration`; `e2e` declared and excluded. The
    module's packages are `app` (its tier tests), `app/sub` and `lib` (its
    untagged test), its root no package, so the paths the changes name under
    `app/` and `lib/` are placed in a package and the others are not. The
    gate measures no coverage."""

    CLIENT = "go"
    FIRST, SECOND = "integration", "untagged"
    FIRST_TIER = "integration"
    #: The toolchain's version and `go list`, which read the declared tiers
    #: and the package graph.
    PROBES = re.compile(r"^go (list|version|env)\b")
    BIN_SNIPPETS = {"go": _GO_LIST_SNIPPET}

    @classmethod
    def declare_suites(cls, project):
        _declare(cls.CLIENT, project)
        for directory, name in _GO_PACKAGE_FILES.items():
            Path(project, directory).mkdir(parents=True, exist_ok=True)
            Path(project, directory, name).write_text(
                f"package {Path(directory).name}\n")
        for test_file in sorted(Path(project).glob("*_test.go")):
            home = "app" if test_file.read_text().startswith("//go:build") else "lib"
            test_file.rename(Path(project, home, test_file.name))

    @classmethod
    def suite_runs(cls, ran, suite):
        tag = None if suite == "untagged" else suite
        return [line for line in _invoked(ran, "go", "test", "-json")
                if "-list" not in line.split() and _go_tag(line) == tag]

    @classmethod
    def whole_suite_runs(cls, ran):
        return cls.every_suite_ran(ran)


class EdaStack(_CensusStack):
    """eda: a `unit`, an `integration` and an excluded `e2e` entry, each
    over a probe file of its own, run by a recorded interpreter as pytest
    over its paths. The gate measures no coverage."""

    CLIENT = "eda"
    FIRST, SECOND = "unit", "integration"
    FIRST_TIER = "unit"
    #: Each entry's one path. `unit`'s is the census probe.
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
        wrapper = bin_dir / _PYTHON_WRAPPER
        wrapper.write_text(
            "#!/usr/bin/env python3\n" + _LOG_SNIPPET
            + f"_o.execv({sys.executable!r}, [{sys.executable!r}] + _s.argv[1:])\n")
        wrapper.chmod(0o755)
        return project, bin_dir

    @classmethod
    def suite_runs(cls, ran, suite):
        path = cls.ENTRY_PATHS[suite]
        return [line for line in ran
                if line.split()[:3] == [_PYTHON_WRAPPER, "-m", "pytest"]
                and any(word.endswith(path) for word in line.split())]

    @classmethod
    def whole_suite_runs(cls, ran):
        return cls.every_suite_ran(ran)


def _start_dir(line):
    """The start dir a recorded unittest discovery names with `-s`, as the
    project names it, or None for an invocation that discovers nothing."""
    argv = line.split()
    if argv[:1] != [_PYTHON_WRAPPER] or "discover" not in argv or "-s" not in argv[:-1]:
        return None
    start = argv[argv.index("-s") + 1]
    for prefix in ("<dir>/", "./"):
        if start.startswith(prefix):
            start = start[len(prefix):]
    return start.rstrip("/") or "."


class PythonStack(_CensusStack):
    """python: `unit` and `integration/fleet`, each a `[targets]` entry of
    framework `unittest` over a start dir of its own, and an excluded `e2e`;
    a selected suite runs as a unittest discovery from its start dir alone,
    run by a recorded interpreter. A project that declares its suites has no
    whole-suite discovery beside them."""

    CLIENT = "python"
    FIRST, SECOND = "unit", "integration/fleet"
    FIRST_TIER = "unit"
    #: Each declared suite's start dir.
    START_DIRS = {"unit": "tests/unit", "integration/fleet": "tests/integration",
                  "e2e": "tests/e2e"}
    #: Everything the interpreter runs that is no suite: the compile step,
    #: coverage.py's probes and reports, and the lines of a `-c` script.
    PROBES = re.compile(rf"^(?!{re.escape(_PYTHON_WRAPPER)} .*\b(discover|pytest)\b)")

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
        wrapper = bin_dir / _PYTHON_WRAPPER
        wrapper.write_text(
            "#!/usr/bin/env python3\n" + _LOG_SNIPPET
            + f"_o.execv({sys.executable!r}, [{sys.executable!r}] + _s.argv[1:])\n")
        wrapper.chmod(0o755)
        return project, bin_dir

    @classmethod
    def suite_runs(cls, ran, suite):
        return [line for line in ran if _start_dir(line) == cls.START_DIRS[suite]]

    @classmethod
    def whole_suite_runs(cls, ran):
        return cls.every_suite_ran(ran)


# ── the board ───────────────────────────────────────────────────────────────

class GateBoard:
    """The module's one recording board, in the server's shapes: health
    stating that it records a gate's scope, suites and scope statements,
    every ingest answered with one passing test, a recorded milestone answered
    201 with a minted event id, and the plans read holding every plan
    `file_plan` filed."""

    def __init__(self, name, records_scope=True):
        self.recording = RecordingBoard()
        self.url = self.recording.url
        self.name = name
        self.key = f"{name}-key"
        self._plans = []
        self._cycle_seq = 0
        health = self.recording.default_health()
        if records_scope:
            health["milestones"] = {"gate": ["scope", "suites",
                                             "scopeSelection", "wouldScope"]}
        else:
            # An older board: its health states no gate record at all.
            health.pop("milestones", None)
        self.recording.script_health(health)
        self.recording.script_run(passed=1)
        self.recording.answer("POST", "/api/v2/milestones",
                              milestone_posted(self.recording.mint_event_id()),
                              status=MILESTONE_POSTED_STATUS)

    def install(self, project_dir):
        install_project(project_dir, self.url, self.key, self.name)

    def file_plan(self, cr):
        """One plan for `cr` with one done cycle; returns the cycle id."""
        self._cycle_seq += 1
        cycle_id = 1900 + self._cycle_seq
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


_BOARD = None
_UNRECORDING_BOARD = None
_EMPTY_GITCONFIG = ""
_SCRATCH = None
_ENV_PATCH = None
_PATH_WITHOUT_GIT = None


def unrecording_board():
    """The module's board whose health does not state that it records a
    gate's scope, started on first use."""
    global _UNRECORDING_BOARD
    if _UNRECORDING_BOARD is None:
        _UNRECORDING_BOARD = GateBoard("scope-gate-unrecording",
                                       records_scope=False)
    return _UNRECORDING_BOARD


def path_without_git():
    """A PATH holding every program the ambient PATH holds but git: one
    directory of links, built on first use."""
    global _PATH_WITHOUT_GIT
    if _PATH_WITHOUT_GIT is None:
        if _SCRATCH is None:
            raise AssertionError("the module's scratch dir was never made")
        links = Path(_SCRATCH, "path-without-git")
        links.mkdir()
        for directory in os.environ.get("PATH", "").split(os.pathsep):
            if not directory or not os.path.isdir(directory):
                continue
            for entry in os.scandir(directory):
                link = links / entry.name
                if (entry.name == "git" or link.exists() or link.is_symlink()
                        or not os.access(entry.path, os.X_OK)
                        or not entry.is_file()):
                    continue
                link.symlink_to(entry.path)
        _PATH_WITHOUT_GIT = str(links)
    if shutil.which("git", path=_PATH_WITHOUT_GIT) is not None:
        raise AssertionError("the PATH without git still finds git")
    return _PATH_WITHOUT_GIT


def setUpModule():
    global _BOARD, _EMPTY_GITCONFIG, _SCRATCH, _ENV_PATCH
    # The gate measures its change with git: no ambient repository override
    # may steer it at another repository. Restored at module teardown.
    _ENV_PATCH = mock.patch.dict(os.environ)
    _ENV_PATCH.start()
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
        os.environ.pop(name, None)
    _SCRATCH = tempfile.mkdtemp(prefix="scope-gate-git-")
    _EMPTY_GITCONFIG = os.path.join(_SCRATCH, "gitconfig")
    Path(_EMPTY_GITCONFIG).write_text("", encoding="utf-8")
    _BOARD = GateBoard("scope-gate-runs")


def tearDownModule():
    global _BOARD, _UNRECORDING_BOARD, _SCRATCH, _ENV_PATCH, _PATH_WITHOUT_GIT
    if _BOARD is not None:
        _BOARD.close()
        _BOARD = None
    if _UNRECORDING_BOARD is not None:
        _UNRECORDING_BOARD.close()
        _UNRECORDING_BOARD = None
    _PATH_WITHOUT_GIT = None
    if _SCRATCH is not None:
        shutil.rmtree(_SCRATCH, ignore_errors=True)
        _SCRATCH = None
    if _ENV_PATCH is not None:
        _ENV_PATCH.stop()
        _ENV_PATCH = None


class _OnTheBoard(unittest.TestCase):
    """Drives one client's gate over one change each, against the module's
    board, and reads back what each drive ran, posted and printed."""

    STACK = BunStack

    @classmethod
    def board(cls):
        if _BOARD is None:
            raise AssertionError("the module's board was never started")
        return _BOARD

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._dirs = []

    @classmethod
    def tearDownClass(cls):
        for directory in cls._dirs:
            shutil.rmtree(directory, ignore_errors=True)
        super().tearDownClass()

    @classmethod
    def standard_suites(cls):
        return {cls.STACK.FIRST: FIRST_GLOBS, cls.STACK.SECOND: SECOND_GLOBS}

    @classmethod
    def drive(cls, scenario, change, *, table: "str | None" = "standard",
              scope=True, extra=(), board=None, path=None, base=None):
        """One gate over a fresh project carrying `change`; `table` is the
        `[gate.scope]` text to declare (`standard` the two suites' map, None
        no table), `board` the board it runs against (the module's by
        default), `path`, when given, the PATH the gate runs with, and
        `base`, when given, the branch the project's history starts on (the
        stack's own base by default)."""
        stack, board = cls.STACK, board or cls.board()
        cr = f"scope-gate-{stack.CLIENT}-{scenario}"
        agent = f"{cr}-agent"
        project, log_dir = stack.make_project(board)
        cls._dirs += [project] if log_dir == project else [project, log_dir]
        build_change(project, base or stack.BASE, CHANGES[change])
        if table == "standard":
            table = scope_table(cls.standard_suites(), base=stack.DECLARED_BASE)
        if table is not None:
            declare_scope(project, table)
        cycle_id = board.file_plan(cr)
        before = len(board.recording.posts())
        with mock.patch.dict(os.environ, {"PATH": path} if path else {}):
            result = stack.gate(board, project, log_dir, agent, cycle_id,
                                ([SCOPE_FLAG] if scope else []) + list(extra))
        posts = board.recording.posts()[before:]
        ran = _invocations(log_dir)
        for directory in {str(project), os.path.realpath(project),
                          str(log_dir), os.path.realpath(log_dir)}:
            ran = [line.replace(directory, "<dir>") for line in ran]
        return {"cr": cr, "agent": agent, "result": result, "ran": ran,
                "posts": posts, "envelope": _gate_envelope(result.stdout)}

    # ── reading a drive ─────────────────────────────────────────────────────

    def envelope(self, drive):
        envelope = drive["envelope"]
        self.assertIsNotNone(
            envelope, f"{self.STACK.CLIENT}: the gate puts a `{GATE_VERB}` "
                      f"envelope on stdout; {_transcript(drive['result'])}")
        return envelope or {}

    def milestone(self, drive):
        """The ONE `pre-merge-gate` milestone the drive posted."""
        mine = [b for p, b in drive["posts"]
                if p == "/api/v2/milestones" and isinstance(b, dict)
                and b.get("type") == GATE_VERB and b.get("label") == drive["cr"]]
        self.assertEqual(
            len(mine), 1,
            f"{self.STACK.CLIENT}: the gate posts exactly one `{GATE_VERB}` "
            f"milestone; got {mine!r}; {_transcript(drive['result'])}")
        return mine[0] if mine else {}

    def runs_filed(self, drive):
        """The test runs the drive filed: `{id, codec, summary, tree, tier,
        coverage}`, its tier read from its ingest or else its start."""
        recording = self.board().recording
        starts = {b.get("runId"): b for p, b in drive["posts"]
                  if p == START and isinstance(b, dict) and b.get("runId")}
        runs = []
        for path, body in drive["posts"]:
            if path not in RUN_ROUTES or not isinstance(body, dict):
                continue
            codec, run_id = body.get("codec"), body.get("runId")
            if codec == "junit":
                decoded = junit_sent(body) or {}
            elif codec == "nextest":
                held = held_results(recording.held_stream(run_id) if run_id else "")
                decoded = {"summary": {"total": sum(held.values()),
                                       "passed": held["ok"],
                                       "failed": held["failed"]}}
            else:
                decoded = stream_sent(recording, run_id) if run_id else {}
            runs.append({"id": run_id, "codec": codec,
                         "summary": decoded.get("summary"),
                         "tree": decoded.get("tree"),
                         "tier": body.get("tier") or starts.get(run_id, {}).get("tier"),
                         "coverage": body.get("coverage")})
        return runs

    def entry_targets(self, record):
        suites = record.get("suites")
        self.assertIsInstance(
            suites, list,
            f"the milestone carries `suites`, one entry per suite the gate "
            f"ran; record={record!r}")
        suites = suites if isinstance(suites, list) else []
        return sorted(str(e.get("target")) for e in suites if isinstance(e, dict))

    def assertStates(self, statement, expected, where):
        """Each field of `expected` is `statement`'s, by value."""
        self.assertIsInstance(statement, dict,
                              f"{self.STACK.CLIENT}: {where} is an object")
        statement = statement if isinstance(statement, dict) else {}
        for field, value in expected.items():
            self.assertIn(field, statement,
                          f"{self.STACK.CLIENT}: {where} states `{field}`; "
                          f"{where}={statement!r}")
            self.assertEqual(statement.get(field), value,
                             f"{self.STACK.CLIENT}: {where}.{field}; "
                             f"{where}={statement!r}")


# ── what a gate runs, files and states for a change ─────────────────────────

class _AGateScopedByItsChange(_OnTheBoard):
    """One client's gate over each change: in full with no map and with one,
    scoped to each of its two suites, and scoped over each change that falls
    back to the full gate."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.full_without_map = cls.drive("full-no-map", "selects-first",
                                         table=None, scope=False)
        cls.full_with_map = cls.drive("full-map", "selects-first", scope=False)
        cls.full_with_map_unmapped = cls.drive("full-map-unmapped", "unmapped",
                                               scope=False)
        cls.scoped_first = cls.drive("scoped-first", "selects-first")
        cls.scoped_second = cls.drive("scoped-second", "selects-second")
        cls.fallbacks = {change: cls.drive(f"scoped-{change}", change)
                         for change in ("full-glob", "unmapped", "all-ignored",
                                        "untracked-unmapped")}

    # ── full by default ─────────────────────────────────────────────────────

    def test_a_full_gate_with_a_scope_map_runs_what_it_runs_without_one(self):
        stack = self.STACK
        with_map, without = self.full_with_map, self.full_without_map
        self.assertEqual(
            len(stack.whole_suite_runs(without["ran"])), 1,
            f"{stack.CLIENT}: the control -- a gate with no map runs the whole "
            f"suite once; invocations={without['ran']!r}; "
            f"{_transcript(without['result'])}")
        self.assertEqual(
            _shapes(with_map["ran"], stack.PROBES),
            _shapes(without["ran"], stack.PROBES),
            f"{stack.CLIENT}: with a map and no --scope the gate runs exactly "
            f"what it runs with no map; {_transcript(with_map['result'])}")

    def test_a_full_gate_with_a_scope_map_files_the_same_runs_and_suites(self):
        with_map, without = self.full_with_map, self.full_without_map
        record, control = self.milestone(with_map), self.milestone(without)
        self.assertEqual((record.get("outcome"), record.get("scope")),
                         ("pass", "full"), f"record={record!r}")
        self.assertEqual(self.entry_targets(record), self.entry_targets(control),
                         f"{self.STACK.CLIENT}: the same suites; "
                         f"record={record!r} control={control!r}")
        self.assertEqual(
            self.entry_targets(control),
            sorted([self.STACK.FIRST, self.STACK.SECOND]),
            f"{self.STACK.CLIENT}: a full gate covers both declared suites; "
            f"control={control!r}")
        self.assertEqual(len(self.runs_filed(with_map)),
                         len(self.runs_filed(without)),
                         f"{self.STACK.CLIENT}: the same runs are filed")
        self.assertEqual(self.envelope(with_map).get("scope"), "full")

    # ── scoped runs only the selection ──────────────────────────────────────

    def test_a_scoped_gate_runs_the_selected_suite_on_its_own_not_the_whole_suite(self):
        stack, drive = self.STACK, self.scoped_first
        self.assertEqual(
            len(stack.suite_runs(drive["ran"], stack.FIRST)), 1,
            f"{stack.CLIENT}: the selected `{stack.FIRST}` runs once, on its "
            f"own; invocations={drive['ran']!r}; {_transcript(drive['result'])}")
        self.assertEqual(
            stack.whole_suite_runs(drive["ran"]), [],
            f"{stack.CLIENT}: a selected own-stack suite never runs as the "
            f"whole suite; invocations={drive['ran']!r}")

    def test_a_scoped_gate_does_not_run_an_unselected_suite(self):
        stack, drive = self.STACK, self.scoped_first
        self.assertEqual(
            self.entry_targets(self.milestone(drive)), [stack.FIRST],
            f"{stack.CLIENT}: the gate ran and recorded its selected suite; "
            f"{_transcript(drive['result'])}")
        self.assertEqual(
            stack.suite_runs(drive["ran"], stack.SECOND), [],
            f"{stack.CLIENT}: the unselected `{stack.SECOND}` does not run; "
            f"invocations={drive['ran']!r}; {_transcript(drive['result'])}")

    def test_a_scoped_gate_files_its_one_run_as_the_selected_suite(self):
        stack, drive = self.STACK, self.scoped_first
        runs = self.runs_filed(drive)
        self.assertEqual(
            len(runs), 1,
            f"{stack.CLIENT}: one run is filed, the selected suite's; "
            f"runs={runs!r}; {_transcript(drive['result'])}")
        self.assertEqual((runs or [{}])[0].get("tier"), stack.FIRST_TIER,
                         f"{stack.CLIENT}: the run is filed under its suite's "
                         f"tier; runs={runs!r}")
        record = self.milestone(drive)
        self.assertEqual((record.get("outcome"), record.get("scope")),
                         ("pass", "scoped"), f"record={record!r}")
        self.assertEqual(self.entry_targets(record), [stack.FIRST],
                         f"{stack.CLIENT}: the milestone names the one suite "
                         f"it ran; record={record!r}")
        entry = (record.get("suites") or [{}])[0]
        self.assertEqual((entry.get("outcome"), entry.get("failed")), ("pass", 0),
                         f"entry={entry!r}")

    def test_a_change_selecting_the_other_suite_runs_only_that_suite(self):
        stack, drive = self.STACK, self.scoped_second
        self.assertEqual(
            len(stack.suite_runs(drive["ran"], stack.SECOND)), 1,
            f"{stack.CLIENT}: the selected `{stack.SECOND}` runs once; "
            f"invocations={drive['ran']!r}; {_transcript(drive['result'])}")
        self.assertEqual(stack.suite_runs(drive["ran"], stack.FIRST), [],
                         f"invocations={drive['ran']!r}")
        self.assertEqual(stack.whole_suite_runs(drive["ran"]), [],
                         f"invocations={drive['ran']!r}")
        record = self.milestone(drive)
        self.assertEqual((record.get("outcome"), record.get("scope")),
                         ("pass", "scoped"), f"record={record!r}")
        self.assertEqual(self.entry_targets(record), [stack.SECOND],
                         f"record={record!r}")
        self.assertEqual(len(self.runs_filed(drive)), 1,
                         f"{stack.CLIENT}: one run is filed")

    # ── the scope is stated ─────────────────────────────────────────────────

    def first_selection(self):
        return {"scope": "scoped", "reason": None, "base": self.STACK.BASE,
                "changedPaths": 3, "suites": {self.STACK.FIRST: FIRST_GLOBS},
                "full": [], "unmapped": []}

    def test_a_scoped_gates_envelope_states_its_selection(self):
        envelope = self.envelope(self.scoped_first)
        self.assertEqual(envelope.get("scope"), "scoped",
                         f"the top-level scope stays a string; "
                         f"envelope={envelope!r}")
        self.assertStates(envelope.get("scopeSelection"), self.first_selection(),
                          "scopeSelection")

    def test_a_scoped_gates_milestone_carries_the_same_selection(self):
        record = self.milestone(self.scoped_first)
        self.assertStates(record.get("scopeSelection"), self.first_selection(),
                          "milestone scopeSelection")

    def test_the_other_suites_selection_names_the_globs_that_selected_it(self):
        expected = {"scope": "scoped", "reason": None, "base": self.STACK.BASE,
                    "changedPaths": 1,
                    "suites": {self.STACK.SECOND: SECOND_GLOBS},
                    "full": [], "unmapped": []}
        self.assertStates(self.envelope(self.scoped_second).get("scopeSelection"),
                          expected, "scopeSelection")
        self.assertStates(self.milestone(self.scoped_second).get("scopeSelection"),
                          expected, "milestone scopeSelection")

    def test_untracked_and_ignored_paths_count_as_changed_without_forcing_full(self):
        """The change is a committed app file, a committed docs file the map
        ignores and an untracked app file: three changed paths, still scoped."""
        selection = self.envelope(self.scoped_first).get("scopeSelection")
        self.assertStates(selection, {"scope": "scoped", "changedPaths": 3},
                          "scopeSelection")

    # ── falling back to full ────────────────────────────────────────────────

    def assertRanInFull(self, drive):
        stack, control = self.STACK, self.full_without_map
        self.assertEqual(
            len(stack.whole_suite_runs(drive["ran"])), 1,
            f"{stack.CLIENT}: a --scope gate that falls back runs the whole "
            f"suite once; invocations={drive['ran']!r}; "
            f"{_transcript(drive['result'])}")
        self.assertEqual(_shapes(drive["ran"], stack.PROBES),
                         _shapes(control["ran"], stack.PROBES),
                         f"{stack.CLIENT}: it runs what the full gate runs")
        record = self.milestone(drive)
        self.assertEqual((record.get("outcome"), record.get("scope")),
                         ("pass", "full"), f"record={record!r}")
        self.assertEqual(self.entry_targets(record),
                         self.entry_targets(self.milestone(control)),
                         f"record={record!r}")
        self.assertEqual(self.envelope(drive).get("scope"), "full",
                         f"envelope={drive['envelope']!r}")

    def assertStatesFallback(self, drive, expected):
        expected = {"scope": "full", "base": self.STACK.BASE, **expected}
        self.assertStates(self.envelope(drive).get("scopeSelection"), expected,
                          "scopeSelection")
        self.assertStates(self.milestone(drive).get("scopeSelection"), expected,
                          "milestone scopeSelection")

    def test_a_change_matching_a_full_glob_runs_the_full_gate(self):
        self.assertRanInFull(self.fallbacks["full-glob"])

    def test_a_change_matching_a_full_glob_states_the_glob(self):
        self.assertStatesFallback(self.fallbacks["full-glob"], {
            "reason": "full-glob", "changedPaths": 3, "full": FULL_GLOBS,
            "unmapped": ["tools/w.txt"]})

    def test_a_change_with_an_unmapped_path_runs_the_full_gate(self):
        self.assertRanInFull(self.fallbacks["unmapped"])

    def test_a_change_with_an_unmapped_path_names_the_path(self):
        self.assertStatesFallback(self.fallbacks["unmapped"], {
            "reason": "unmapped", "changedPaths": 2, "full": [],
            "unmapped": ["tools/w.txt"]})

    def test_a_change_wholly_ignored_runs_the_full_gate(self):
        self.assertRanInFull(self.fallbacks["all-ignored"])

    def test_a_change_wholly_ignored_states_it_fell_back_because_all_was_ignored(self):
        self.assertStatesFallback(self.fallbacks["all-ignored"], {
            "reason": "all-ignored", "changedPaths": 1, "full": [],
            "unmapped": []})

    def test_an_untracked_file_matching_no_suite_runs_the_full_gate(self):
        self.assertRanInFull(self.fallbacks["untracked-unmapped"])

    def test_an_untracked_file_matching_no_suite_is_named_unmapped(self):
        """The change is an uncommitted edit of an app file and a new
        untracked tools file."""
        self.assertStatesFallback(self.fallbacks["untracked-unmapped"], {
            "reason": "unmapped", "changedPaths": 2, "full": [],
            "unmapped": ["tools/new.txt"]})

    # ── a full gate states what it would scope ──────────────────────────────

    def test_a_full_gate_with_a_map_states_what_scope_would_select(self):
        envelope = self.envelope(self.full_with_map)
        self.assertEqual(envelope.get("scope"), "full", f"envelope={envelope!r}")
        self.assertStates(envelope.get("wouldScope"), self.first_selection(),
                          "wouldScope")
        self.assertNotIn("scopeSelection", envelope,
                         f"a full gate carries no scopeSelection; "
                         f"envelope={envelope!r}")

    def test_a_full_gates_milestone_carries_what_scope_would_select(self):
        record = self.milestone(self.full_with_map)
        self.assertStates(record.get("wouldScope"), self.first_selection(),
                          "milestone wouldScope")

    def test_would_scope_equals_what_scope_selects_for_the_same_change(self):
        pairs = ((self.full_with_map, self.scoped_first),
                 (self.full_with_map_unmapped, self.fallbacks["unmapped"]))
        for full, scoped in pairs:
            with self.subTest(change=full["cr"]):
                selection = self.envelope(scoped).get("scopeSelection")
                self.assertIsInstance(selection, dict,
                                      f"envelope={scoped['envelope']!r}; "
                                      f"{_transcript(scoped['result'])}")
                expected = {field: (selection or {}).get(field) for field in (
                    "scope", "reason", "base", "changedPaths", "suites", "full",
                    "unmapped")}
                self.assertStates(self.envelope(full).get("wouldScope"), expected,
                                  "wouldScope")

    def test_a_full_gate_states_why_it_would_not_scope_an_unmapped_change(self):
        drive = self.full_with_map_unmapped
        expected = {"scope": "full", "reason": "unmapped", "base": self.STACK.BASE,
                    "changedPaths": 2, "full": [], "unmapped": ["tools/w.txt"]}
        self.assertStates(self.envelope(drive).get("wouldScope"), expected,
                          "wouldScope")
        self.assertStates(self.milestone(drive).get("wouldScope"), expected,
                          "milestone wouldScope")
        self.assertEqual(len(self.STACK.whole_suite_runs(drive["ran"])), 1,
                         f"invocations={drive['ran']!r}")


class _AGateScopedByItsChangeMeasuringCoverage(_AGateScopedByItsChange):
    """The same gates, read for the coverage each measures: a full gate the
    stack's own (`STACK.COVERAGE_CODEC`, None when its gate measures none),
    with a map as without one; a scoped gate none."""

    def coverage_posts(self, drive):
        return [run for run in self.runs_filed(drive) if run.get("coverage")]

    def assertMeasuresCoverage(self, drive):
        stack = self.STACK
        whole = stack.whole_suite_runs(drive["ran"])
        self.assertEqual(len(whole), 1, f"{stack.CLIENT}: "
                                        f"invocations={drive['ran']!r}; "
                                        f"{_transcript(drive['result'])}")
        if stack.COVERAGE_FLAG:
            self.assertIn(stack.COVERAGE_FLAG, (whole or [""])[0].split(),
                          f"the whole suite runs with coverage; whole={whole!r}")
        codecs = [(run.get("coverage") or {}).get("codec")
                  for run in self.coverage_posts(drive)]
        self.assertEqual(
            codecs, [stack.COVERAGE_CODEC] if stack.COVERAGE_CODEC else [],
            f"{stack.CLIENT}: a full gate files the coverage it files with no "
            f"map; runs={self.runs_filed(drive)!r}")

    def test_a_scoped_gate_measures_no_coverage(self):
        stack, drive = self.STACK, self.scoped_first
        runs = stack.suite_runs(drive["ran"], stack.FIRST)
        self.assertEqual(len(runs), 1, f"{stack.CLIENT}: "
                                       f"invocations={drive['ran']!r}; "
                                       f"{_transcript(drive['result'])}")
        if stack.COVERAGE_FLAG:
            self.assertNotIn(stack.COVERAGE_FLAG, (runs or [""])[0].split(),
                             f"a scoped gate's suite runs without coverage; "
                             f"runs={runs!r}")
        self.assertEqual(self.coverage_posts(drive), [],
                         f"{stack.CLIENT}: no run of a scoped gate carries "
                         f"coverage")

    def test_a_full_gate_measures_coverage_with_a_map_as_without_one(self):
        self.assertMeasuresCoverage(self.full_without_map)
        self.assertMeasuresCoverage(self.full_with_map)

    def test_a_scope_gate_that_falls_back_to_full_measures_coverage(self):
        self.assertMeasuresCoverage(self.fallbacks["full-glob"])


class ABunGateScopedByItsChangeTest(_AGateScopedByItsChangeMeasuringCoverage):
    STACK = BunStack

    def test_the_dispatched_suite_alone_is_filed_when_it_alone_is_selected(self):
        runs = self.runs_filed(self.scoped_second)
        self.assertIn(PYTHON_CASE, repr((runs or [{}])[0].get("tree")),
                      f"the one filed run is the python suite's; runs={runs!r}")


class ARustGateScopedByItsChangeTest(_AGateScopedByItsChangeMeasuringCoverage):
    STACK = RustStack

    def test_a_scoped_gate_runs_the_selected_profile_and_never_the_ci_profile(self):
        drive = self.scoped_first
        profiles = [_profile(line)
                    for line in _invoked(drive["ran"], "cargo", "nextest", "run")]
        self.assertEqual(profiles, ["unit"],
                         f"one nextest run, under the `unit` profile; "
                         f"invocations={drive['ran']!r}; "
                         f"{_transcript(drive['result'])}")


class AMavenGateScopedByItsChangeTest(_AGateScopedByItsChangeMeasuringCoverage):
    STACK = MavenStack


class AnArduinoGateScopedByItsChangeTest(_AGateScopedByItsChangeMeasuringCoverage):
    STACK = ArduinoStack


class AGoGateScopedByItsChangeTest(_AGateScopedByItsChangeMeasuringCoverage):
    STACK = GoStack


class AnEdaGateScopedByItsChangeTest(_AGateScopedByItsChangeMeasuringCoverage):
    STACK = EdaStack


class APythonGateScopedByItsChangeTest(_AGateScopedByItsChange):
    """python's gate over its declared suites: each suite its own discovery,
    never the whole suite's `tests`, and the coverage a full gate measures
    the same with a map as without one."""

    STACK = PythonStack

    def coverage_codecs(self, drive):
        return [(run.get("coverage") or {}).get("codec")
                for run in self.runs_filed(drive) if run.get("coverage")]

    def assertMeasuresCoverageAsTheFullGate(self, drive):
        control = self.coverage_codecs(self.full_without_map)
        self.assertTrue(control and set(control) == {"lcov"}
                        and len(control) <= 2,
                        f"the control -- a full gate files its lcov coverage, at "
                        f"most once per gated suite; codecs={control!r}; "
                        f"{_transcript(self.full_without_map['result'])}")
        self.assertEqual(self.coverage_codecs(drive), control,
                         f"the same coverage as the full gate with no map; "
                         f"runs={self.runs_filed(drive)!r}")

    def test_a_gate_of_declared_suites_never_discovers_the_whole_suite(self):
        for name, drive in (("full", self.full_without_map),
                            ("scoped", self.scoped_first)):
            with self.subTest(gate=name):
                starts = [_start_dir(line) for line in drive["ran"]
                          if _start_dir(line) is not None]
                self.assertNotIn("tests", starts,
                                 f"invocations={drive['ran']!r}; "
                                 f"{_transcript(drive['result'])}")
                self.assertNotIn(PythonStack.START_DIRS["e2e"], starts,
                                 f"e2e is excluded; invocations={drive['ran']!r}")

    def test_a_scoped_gate_measures_no_coverage(self):
        drive = self.scoped_first
        runs = PythonStack.suite_runs(drive["ran"], PythonStack.FIRST)
        self.assertEqual(len(runs), 1, f"invocations={drive['ran']!r}; "
                                       f"{_transcript(drive['result'])}")
        self.assertNotIn("coverage", (runs or [""])[0].split(),
                         f"the selected suite runs without coverage; runs={runs!r}")
        self.assertEqual(self.coverage_codecs(drive), [],
                         "no run of a scoped gate carries coverage")

    def test_a_full_gate_measures_coverage_with_a_map_as_without_one(self):
        self.assertMeasuresCoverageAsTheFullGate(self.full_with_map)

    def test_a_scope_gate_that_falls_back_to_full_measures_coverage(self):
        self.assertMeasuresCoverageAsTheFullGate(self.fallbacks["full-glob"])


# ── refused before anything runs or posts ───────────────────────────────────

class _AGateRefusesAScopeItCannotUse(_OnTheBoard):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        stack = cls.STACK
        # With no table the change is measured from `develop`, so the
        # project's history starts there.
        cls.no_table = cls.drive("refused-no-table", "selects-first", table=None,
                                 base="develop")
        cls.with_suites = cls.drive("refused-with-suites", "selects-first",
                                    extra=[SUITES_FLAG, stack.FIRST])
        cls.invalid = cls.drive("refused-invalid", "selects-first", table=scope_table(
            cls.standard_suites(), base=stack.DECLARED_BASE,
            extra=["bogus = true"]))
        cls.undeclared = cls.drive("refused-undeclared", "selects-first",
                                   table=scope_table(
                                       {**cls.standard_suites(),
                                        stack.UNDECLARED: ["tools/**"]},
                                       base=stack.DECLARED_BASE))
        cls.with_release = cls.drive("refused-with-release", "selects-first",
                                     extra=[RELEASE_FLAG, "0.0.1"])
        cls.unrecording = cls.drive("refused-unrecording", "selects-first",
                                    board=unrecording_board())
        cls.no_git = cls.drive("refused-no-git", "selects-first",
                               path=path_without_git())

    def assertRefusedBeforeAnything(self, drive):
        """A typed refusal -- an ok:false envelope with an error, a non-zero
        exit -- having run nothing and posted nothing. Returns its error and
        help as one text."""
        stack, result = self.STACK, drive["result"]
        envelope = drive["envelope"] or {}
        self.assertEqual((envelope.get("verb"), envelope.get("ok")),
                         (GATE_VERB, False),
                         f"{stack.CLIENT}: an ok:false `{GATE_VERB}` envelope, "
                         f"not an argparse rejection or a run; "
                         f"{_transcript(result)}")
        self.assertNotEqual(result.returncode, 0, _transcript(result))
        ran = [line for line in drive["ran"]
               if not {"--version", "-V"} & set(line.split())]
        self.assertEqual(ran, [], f"{stack.CLIENT}: nothing ran")
        self.assertEqual(drive["posts"], [],
                         f"{stack.CLIENT}: the board records no post")
        error = envelope.get("error")
        self.assertIsInstance(error, str, f"envelope={envelope!r}")
        return " ".join([str(error)] + [str(h) for h in envelope.get("help") or []])

    def test_scope_beside_suites_is_refused_naming_both(self):
        text = self.assertRefusedBeforeAnything(self.with_suites)
        self.assertIn(SCOPE_FLAG, text)
        self.assertIn(SUITES_FLAG, text)

    def test_scope_with_an_invalid_map_is_refused_naming_the_table_and_entry(self):
        text = self.assertRefusedBeforeAnything(self.invalid)
        self.assertIn(SCOPE_TABLE, text)
        self.assertIn("bogus", text)

    def test_scope_with_a_map_naming_an_undeclared_suite_is_refused_naming_it(self):
        text = self.assertRefusedBeforeAnything(self.undeclared)
        self.assertIn(SCOPE_TABLE, text)
        self.assertIn(self.STACK.UNDECLARED, text)

    def test_scope_beside_release_is_refused_naming_both(self):
        text = self.assertRefusedBeforeAnything(self.with_release)
        self.assertIn(SCOPE_FLAG, text)
        self.assertIn(RELEASE_FLAG, text)

    def test_scope_on_a_board_that_does_not_record_a_gates_scope_is_refused(self):
        text = self.assertRefusedBeforeAnything(self.unrecording)
        self.assertIn("/api/health", text)
        self.assertIn(SCOPE_FLAG, text)

    def test_scope_with_no_git_on_the_path_is_refused_naming_git(self):
        text = self.assertRefusedBeforeAnything(self.no_git)
        self.assertRegex(text, r"\bgit\b")


class _AGateWithNoGraphRefusesAScopeWithNoMap(_AGateRefusesAScopeItCannotUse):
    """A stack whose tooling knows no dependency graph scopes only by the
    map, and is refused `--scope` without one."""

    def test_scope_without_a_scope_map_is_refused_naming_the_table(self):
        text = self.assertRefusedBeforeAnything(self.no_table)
        self.assertIn(SCOPE_TABLE, text)


class ABunGateRefusesAScopeItCannotUseTest(_AGateWithNoGraphRefusesAScopeWithNoMap):
    STACK = BunStack


class ARustGateRefusesAScopeItCannotUseTest(_AGateRefusesAScopeItCannotUse):
    STACK = RustStack

    def test_scope_without_a_scope_map_is_not_refused_and_scopes_by_the_crate_graph(self):
        """With no map, nothing ignores the change's docs file and no crate
        owns it: the gate runs in full, naming it."""
        drive = self.no_table
        envelope = self.envelope(drive)
        self.assertEqual((envelope.get("ok"), drive["result"].returncode), (True, 0),
                         f"--scope with no map is not refused on rust; "
                         f"{_transcript(drive['result'])}")
        self.assertEqual(len(self.STACK.whole_suite_runs(drive["ran"])), 1,
                         f"invocations={drive['ran']!r}")
        selection = envelope.get("scopeSelection")
        self.assertIsInstance(selection, dict, f"envelope={envelope!r}")
        selection = selection if isinstance(selection, dict) else {}
        self.assertEqual((selection.get("scope"), selection.get("reason")),
                         ("full", "unmapped"), f"scopeSelection={selection!r}")
        self.assertIn("docs/guide.md", selection.get("unmapped") or [],
                      f"scopeSelection={selection!r}")


class APythonGateRefusesAScopeItCannotUseTest(_AGateWithNoGraphRefusesAScopeWithNoMap):
    STACK = PythonStack


# ── a gate where git cannot run ─────────────────────────────────────────────

class _AFullGateWhereGitCannotRun(_OnTheBoard):
    """A gate run without `--scope` on a project that declares a map, with
    no git on its PATH: it cannot measure the change, so it states no
    `wouldScope` and runs what it runs with no map."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.without_map = cls.drive("no-git-no-map", "selects-first",
                                    table=None, scope=False,
                                    path=path_without_git())
        cls.with_map = cls.drive("no-git-map", "selects-first", scope=False,
                                 path=path_without_git())

    def test_it_runs_and_files_what_it_runs_with_no_map(self):
        stack, drive, control = self.STACK, self.with_map, self.without_map
        self.assertEqual(drive["result"].returncode, 0, _transcript(drive["result"]))
        self.assertIs(self.envelope(drive).get("ok"), True,
                      f"envelope={drive['envelope']!r}")
        self.assertEqual(_shapes(drive["ran"], stack.PROBES),
                         _shapes(control["ran"], stack.PROBES),
                         f"{stack.CLIENT}: it runs what the gate with no map "
                         f"runs; {_transcript(drive['result'])}")
        self.assertEqual(self.entry_targets(self.milestone(drive)),
                         self.entry_targets(self.milestone(control)))

    def test_it_states_no_would_scope_and_says_why_on_stderr(self):
        drive = self.with_map
        self.assertNotIn("wouldScope", self.envelope(drive),
                         f"envelope={drive['envelope']!r}")
        self.assertNotIn("wouldScope", self.milestone(drive))
        reasons = [line for line in (drive["result"].stderr or "").splitlines()
                   if "wouldScope" in line]
        self.assertTrue(reasons and re.search(r"\bgit\b", reasons[0]),
                        f"stderr names git as why no wouldScope is stated; "
                        f"{_transcript(drive['result'])}")


class ABunFullGateWhereGitCannotRunTest(_AFullGateWhereGitCannotRun):
    STACK = BunStack


class ARustFullGateWhereGitCannotRunTest(_AFullGateWhereGitCannotRun):
    STACK = RustStack


class APythonFullGateWhereGitCannotRunTest(_AFullGateWhereGitCannotRun):
    STACK = PythonStack


# The abstract scenarios are no tests of their own: only their clients run.
del _AGateScopedByItsChange
del _AGateScopedByItsChangeMeasuringCoverage
del _AGateRefusesAScopeItCannotUse
del _AGateWithNoGraphRefusesAScopeWithNoMap
del _AFullGateWhereGitCannotRun


if __name__ == "__main__":
    unittest.main()
