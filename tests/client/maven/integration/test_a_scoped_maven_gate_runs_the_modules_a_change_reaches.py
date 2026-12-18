"""A maven gate asked to scope itself runs the tests of the modules its change
reaches -- by the reactor's own dependency graph, with or without a scope map.

`pre-merge-gate --scope` measures the change (the merge base of `develop`, or
the map's `base`, and `HEAD`, the working tree and untracked files git does not
ignore), places each changed path in the module whose directory holds it, and
narrows each suite it runs to those modules and every module depending on
them, directly or not, with every module any of those depends on built and
tested too, so the reactor builds offline (maven's `-pl <those modules> -am`).
With no `[gate.scope]` table it is not
refused: every declared own-stack suite runs, narrowed. With a table, the
suites the map selects run, narrowed, and the map's `full` and `ignore` globs
still apply. A changed path no module owns (the root `pom.xml`, a README at the
root) forces the full gate, named `unmapped` with reason `unmapped`, unless an
`ignore` glob matches it. A narrowed suite whose modules hold no test of its
kind runs whole instead, and the envelope says why.

The envelope's and milestone's `scopeSelection` gains `units`: each narrowed
suite mapped to its modules, each naming the changed paths that led to it.
Beside it, `upstream` names the same way the modules those depend on, which
the run builds and tests too. A full gate run without `--scope` runs exactly
what it ran before; with no `[gate.scope]` table it states no `wouldScope`,
and with one its `wouldScope` carries the same modules.

A drive that needs a deeper reactor adds the modules committed at
`tests/fixtures/reactor-live-extra-modules` to its copy: `x` depends on no
module, and `d` depends on `b` and `x`.

Everything is real but the board and docker: the real
`clients/mvn-crucible.py`, real maven and a real JVM, over the reactor committed
at `tests/fixtures/reactor-live-project` -- `b` depends on `a`, `c` stands
alone, each with one surefire test (`*Test`) and one failsafe test (`*IT`), and
the root `pom.xml` declaring the `unit` (surefire) and `integration` (failsafe)
profiles. Maven runs offline from the suite's own repository
(`.cache/test-suite/m2`, filled by `scripts/provision-test-caches.sh`), under a
HOME of its own, so no operator setting is read. The project declares no
compose file, so the gate's compose steps meet a `docker` that only answers
success. Each drive copies the reactor to /tmp, commits it on `develop` in a
throwaway git repository and commits the change on a `feature` branch. The
board is a recording one: what ran is read from the JUnit reports the gate
filed on it, each test's module from its package (`live.<module>`). Nothing
builds in the repository's tree.

A missing toolchain or an unprovisioned repository FAILS every test here,
naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/maven/integration \
        --pattern test_a_scoped_maven_gate_runs_the_modules_a_change_reaches.py
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client import client_script
from tests.client.fleet.integration.test_a_gate_asked_to_scope_runs_the_suites_its_change_selects import (
    GateBoard,
)
from tests.client.live_run_harness import junit_sent, load_toon, scrubbed_env

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "tests" / "fixtures"
FIXTURE = FIXTURES / "reactor-live-project"
EXTRA_MODULES = FIXTURES / "reactor-live-extra-modules"
MVN_CLIENT = client_script("mvn-crucible.py")
SUITE_MAVEN_REPO = REPO_ROOT / ".cache" / "test-suite" / "m2"
PROVISION_SCRIPT = "scripts/provision-test-caches.sh"
#: The live fixtures whose provisioning fills the suite's repository with
#: every artifact the reactor pins, each with the stamp its fill writes.
PROVISIONED_BY = (("surefire-live-project", "provision.stamp"),
                  ("failsafe-live-project", "failsafe-provision.stamp"))
TOON = load_toon()
GATE_VERB = "pre-merge-gate"
SCOPE_FLAG = "--scope"
RUN_TIMEOUT = 900

#: The routes a filed run's ingest is posted to.
RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")

#: Every module of the reactor, and how many tests it holds in all: one
#: surefire test and one failsafe test in each.
ALL_MODULES = {"a", "b", "c"}
WHOLE_REACTOR_TESTS = 6

#: The changed paths the scenarios name.
A_SOURCE = "a/src/main/java/live/a/A.java"
B_SOURCE = "b/src/main/java/live/b/B.java"
C_SOURCE = "c/src/main/java/live/c/C.java"
C_IT = "c/src/test/java/live/c/CIT.java"
A_ASSET = "a/assets/table.txt"
ROOT_POM = "pom.xml"
README = "README.md"

#: Ambient settings that would steer the client, maven or git elsewhere.
_SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
             "CRUCIBLE_BASE", "CRUCIBLE_COVERAGE_PROFILE",
             "MVN_CRUCIBLE_PROJECT_DIR", "MVN_CRUCIBLE_COMPOSE_FILE",
             "MAVEN_OPTS", "MAVEN_ARGS", "MAVEN_CONFIG", "JAVA_TOOL_OPTIONS",
             "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")

#: Everything at the reactor's top level but its own files is ignored, and so
#: is every build directory, so the gate's configuration, its reports and the
#: build are never a changed path.
GITIGNORE = "".join(f"{line}\n" for line in (
    "/*", "!/.gitignore", f"!/{ROOT_POM}", f"!/{README}", "!/a/", "!/b/", "!/c/",
    "!/d/", "!/x/", "target/"))

#: Each change the gate is run over: the paths it edits, committed on the
#: `feature` branch, the paths the reactor's copy drops before its base
#: commit, and the extra modules it adds to the reactor before it.
CHANGES = {
    "a-source": {"edit": [A_SOURCE]},
    "b-source": {"edit": [B_SOURCE]},
    "c-source": {"edit": [C_SOURCE]},
    "a-asset": {"edit": [A_ASSET]},
    "root-pom": {"edit": [ROOT_POM]},
    "readme": {"edit": [README]},
    "readme-and-c": {"edit": [README, C_SOURCE]},
    # `c` keeps its surefire test and holds no failsafe test.
    "c-source-without-its-it": {"edit": [C_SOURCE], "drop": [C_IT]},
    # `d` depends on `b` and on `x`, which nothing else needs.
    "b-source-under-d": {"edit": [B_SOURCE], "modules": ["x", "d"]},
}

#: A map ignoring the root README, both suites mapped to every module.
IGNORING_README_MAP = (
    "\n[gate.scope]\n"
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["a/**", "b/**", "c/**"]\n'
    'integration = ["a/**", "b/**", "c/**"]\n')

#: A map selecting `unit` for `a` and `b` and `integration` for `c`, with a
#: `full` glob over a directory `a` owns.
SELECTING_MAP = (
    "\n[gate.scope]\n"
    'full = ["a/assets/**"]\n'
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["a/**", "b/**"]\n'
    'integration = ["c/**"]\n')

_MODULE = {}


# ── the toolchain ───────────────────────────────────────────────────────────

def _maven_env(home, base):
    env = dict(base)
    env["HOME"] = str(home)
    env["MAVEN_OPTS"] = f"-Duser.home={home}"
    return env


def _toolchain_gap():
    """What is missing to run these tests, or None."""
    missing = [f"{tool} ({why})" for tool, why in (
        ("git", "the gate measures its change with git"),
        ("mvn", "the client runs real maven"),
        ("java", "surefire and failsafe fork a JVM"))
        if shutil.which(tool) is None]
    if missing:
        return "; ".join(missing)
    with tempfile.TemporaryDirectory(prefix="scope-graph-mvn-version-") as home:
        ran = subprocess.run(["mvn", "--version"], env=_maven_env(home, os.environ),
                             capture_output=True, text=True, check=False, timeout=120)
    found = re.search(r"Apache Maven ([0-9][0-9A-Za-z.-]*)", ran.stdout or "")
    remedy = f"run `{PROVISION_SCRIPT}` to provision it (network needed once)"
    for fixture, stamp_name in PROVISIONED_BY:
        pom = hashlib.sha256((FIXTURES / fixture / "pom.xml").read_bytes()).hexdigest()
        expected = f"pom-sha256={pom}\nmaven={found.group(1) if found else None}\n"
        stamp = SUITE_MAVEN_REPO / stamp_name
        if not stamp.is_file():
            return (f"the suite's maven repository {SUITE_MAVEN_REPO} is not "
                    f"provisioned for {fixture}; {remedy}")
        if stamp.read_text(encoding="utf-8").split() != expected.split():
            return (f"the suite's maven repository {SUITE_MAVEN_REPO} was "
                    f"provisioned for another {fixture} pom.xml or maven; {remedy}")
    return None


def _env():
    env = scrubbed_env(_MODULE["bin"])
    for key in _SCRUBBED:
        env.pop(key, None)
    return _maven_env(_MODULE["home"], env)


def _git(project, *args):
    """git in the throwaway repository, with no global or system
    configuration, no hooks and no signing."""
    env = {k: v for k, v in _env().items() if not k.startswith("GIT_")}
    env.update({
        "GIT_AUTHOR_NAME": "scope-graph-fixture",
        "GIT_AUTHOR_EMAIL": "scope-graph-fixture@example.invalid",
        "GIT_COMMITTER_NAME": "scope-graph-fixture",
        "GIT_COMMITTER_EMAIL": "scope-graph-fixture@example.invalid",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": _MODULE["gitconfig"],
    })
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
         *args], cwd=project, env=env, check=True, capture_output=True, text=True)


# ── the reactor and its change ──────────────────────────────────────────────

def _edit(project, name):
    path = Path(project, name)
    marker = {".java": "// changed\n", ".xml": "<!-- changed -->\n"}.get(
        path.suffix, "changed\n")
    path.write_text(path.read_text(encoding="utf-8") + marker, encoding="utf-8")


def _add_modules(project, names):
    """The extra modules `names` copied into the reactor at `project` and
    listed in its root `<modules>`, after `c`."""
    if not names:
        return
    for name in names:
        shutil.copytree(EXTRA_MODULES / name, Path(project, name))
    pom = Path(project, ROOT_POM)
    text = pom.read_text(encoding="utf-8")
    listed = "".join(f"\n    <module>{name}</module>" for name in names)
    pom.write_text(text.replace("<module>c</module>", "<module>c</module>" + listed, 1),
                   encoding="utf-8")


def build_reactor(scenario, change):
    """The fixture reactor copied to its own scratch directory, set to run
    offline from the suite's repository, committed on `develop`, then a
    `feature` branch carrying `change`."""
    project = os.path.join(_MODULE["scratch"], scenario)
    shutil.copytree(FIXTURE, project, ignore=shutil.ignore_patterns("target"))
    Path(project, ".mvn", "maven.config").write_text(
        f"-o\n-Dmaven.repo.local={SUITE_MAVEN_REPO}\n", encoding="utf-8")
    Path(project, ".gitignore").write_text(GITIGNORE, encoding="utf-8")
    spec = CHANGES[change]
    for name in spec.get("drop", ()):
        Path(project, name).unlink()
    _add_modules(project, spec.get("modules", ()))
    _git(project, "init", "-q", "-b", "develop")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    for name in spec["edit"]:
        _edit(project, name)
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "change")
    return project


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


def drive(scenario, change, *, table=None, scope=True):
    """One real gate over a fresh reactor carrying `change`, with `table` (a
    `[gate.scope]` text) declared when given, against the module's board."""
    board = _MODULE["board"]
    project = build_reactor(scenario, change)
    board.install(project)
    if table is not None:
        config = Path(project, "crucible.toml")
        config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                          + table, encoding="utf-8")
    cr = f"scope-graph-mvn-{scenario}"
    agent = f"{cr}-agent"
    cycle_id = board.file_plan(cr)
    before = len(board.recording.posts())
    result = subprocess.run(
        [sys.executable, str(MVN_CLIENT), GATE_VERB, "--agent", agent,
         "--project-dir", project, "--cycle", str(cycle_id), "--skip-lint"]
        + ([SCOPE_FLAG] if scope else []),
        cwd=project, env=_env(), capture_output=True, text=True,
        timeout=RUN_TIMEOUT, check=False)
    return {"cr": cr, "result": result,
            "posts": board.recording.posts()[before:],
            "envelope": _gate_envelope(result.stdout)}


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-maven scoped-gate tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="scope-graph-mvn-")
    _MODULE["scratch"] = scratch
    _MODULE["gitconfig"] = os.path.join(scratch, "gitconfig")
    Path(_MODULE["gitconfig"]).write_text("", encoding="utf-8")
    _MODULE["home"] = os.path.join(scratch, "home")
    os.makedirs(_MODULE["home"])
    # The project declares no compose file: the gate's compose steps meet a
    # docker that answers success and starts nothing.
    _MODULE["bin"] = os.path.join(scratch, "bin")
    os.makedirs(_MODULE["bin"])
    docker = Path(_MODULE["bin"], "docker")
    docker.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    docker.chmod(0o755)
    _MODULE["board"] = GateBoard("scope-graph-mvn")


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


# ── reading a drive ─────────────────────────────────────────────────────────

def _module(test_name):
    """`live.a.ATest#doubles` -> `a`."""
    parts = test_name.split(".")
    return parts[1] if len(parts) > 2 else test_name


def _transcript(drive_result):
    result = drive_result["result"]
    return (f"exit={result.returncode} stdout={(result.stdout or '')[-2000:]!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


def _paths_named(value):
    """Every string `value` holds, however nested."""
    if isinstance(value, str):
        return {value}
    if isinstance(value, dict):
        return set().union(*(_paths_named(v) for v in value.values())) if value else set()
    if isinstance(value, (list, tuple)):
        return set().union(*(_paths_named(v) for v in value)) if value else set()
    return set()


def _statements(value, path=()):
    """Every string `value` holds, however nested, each with the keys that
    lead to it: `(keys, text)`."""
    if isinstance(value, str):
        return [(path, value)]
    if isinstance(value, dict):
        return [found for key, inner in value.items()
                for found in _statements(inner, path + (str(key),))]
    if isinstance(value, (list, tuple)):
        return [found for inner in value for found in _statements(inner, path)]
    return []


class _RealScopedGate(unittest.TestCase):
    """A real maven gate over the reactor, read back from the board."""

    maxDiff = 6000
    DRIVES = {}

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.drives = {}
        if "gap" in _MODULE or "board" not in _MODULE:
            return
        for name, (change, table, scope) in cls.DRIVES.items():
            cls.drives[name] = drive(f"{cls.__name__}-{name}", change,
                                     table=table, scope=scope)

    def setUp(self):
        gap = _MODULE.get("gap")
        if gap:
            self.fail(gap)
        if set(self.drives) != set(self.DRIVES):
            self.fail("the module's real gates were never driven")

    def runs_filed(self, name):
        """The runs the drive filed, each `{tier, tests}`: its tier, and each
        test its JUnit reports carry as `<class>#<method>`."""
        runs = []
        for path, body in self.drives[name]["posts"]:
            if path not in RUN_ROUTES or not isinstance(body, dict):
                continue
            tree = (junit_sent(body) or {}).get("tree") or []
            runs.append({
                "tier": body.get("tier"),
                "tests": {f"{node['name']}#{case['name']}"
                          for node in tree for case in node["children"]}})
        return runs

    def modules_ran(self, name):
        return {_module(test) for run in self.runs_filed(name) for test in run["tests"]}

    def modules_ran_by_tier(self, name):
        """Each filed run carrying tests, by tier: the modules it ran."""
        by_tier = {}
        for run in self.runs_filed(name):
            if run["tests"]:
                by_tier.setdefault(run["tier"], set()).update(
                    _module(test) for test in run["tests"])
        return by_tier

    def envelope(self, name):
        envelope = self.drives[name]["envelope"]
        self.assertIsNotNone(envelope, f"the gate puts a `{GATE_VERB}` envelope "
                                       f"on stdout; {_transcript(self.drives[name])}")
        return envelope or {}

    def milestone(self, name):
        """The ONE `pre-merge-gate` milestone the drive posted."""
        drive_result = self.drives[name]
        mine = [b for p, b in drive_result["posts"]
                if p == "/api/v2/milestones" and isinstance(b, dict)
                and b.get("type") == GATE_VERB and b.get("label") == drive_result["cr"]]
        self.assertEqual(len(mine), 1, f"the gate posts exactly one `{GATE_VERB}` "
                                       f"milestone; got {mine!r}; {_transcript(drive_result)}")
        return mine[0] if mine else {}

    def assertGatePassed(self, name, scope):
        envelope = self.envelope(name)
        self.assertEqual((envelope.get("verb"), envelope.get("ok"), envelope.get("scope")),
                         (GATE_VERB, True, scope),
                         f"an ok `{GATE_VERB}` envelope, scope `{scope}`; "
                         f"{_transcript(self.drives[name])}")
        self.assertEqual(self.drives[name]["result"].returncode, 0,
                         _transcript(self.drives[name]))

    def assertRanInFull(self, name):
        """A passing full gate that ran the whole reactor once: one filed run
        holding every test of every module, and nothing beside it."""
        self.assertGatePassed(name, "full")
        with_tests = [run for run in self.runs_filed(name) if run["tests"]]
        self.assertEqual(
            [len(run["tests"]) for run in with_tests], [WHOLE_REACTOR_TESTS],
            f"the whole suite ran once, every test of every module; runs={with_tests!r}; "
            f"{_transcript(self.drives[name])}")
        self.assertEqual(self.modules_ran(name), ALL_MODULES)

    def selection(self, name, field="scopeSelection"):
        """The envelope's statement, checked equal to the milestone's."""
        statement = self.envelope(name).get(field)
        self.assertIsInstance(statement, dict,
                              f"the envelope carries `{field}`; envelope="
                              f"{self.drives[name]['envelope']!r}; "
                              f"{_transcript(self.drives[name])}")
        self.assertEqual(self.milestone(name).get(field), statement,
                         f"the milestone carries the envelope's `{field}`")
        return statement if isinstance(statement, dict) else {}

    def units(self, name, field="scopeSelection"):
        """`units` of the drive's statement: each suite mapped to each of its
        modules, and each module to the changed paths it names."""
        units = self.selection(name, field).get("units")
        self.assertIsInstance(units, dict,
                              f"`{field}.units` maps each narrowed suite to its "
                              f"modules; {field}={self.selection(name, field)!r}")
        units = units if isinstance(units, dict) else {}
        for suite, modules in units.items():
            self.assertIsInstance(modules, dict,
                                  f"`{field}.units.{suite}` maps each module to the "
                                  f"changed paths that led to it; units={units!r}")
        return {suite: {module: _paths_named(reason) for module, reason in modules.items()}
                for suite, modules in units.items() if isinstance(modules, dict)}

    def upstream(self, name, field="scopeSelection"):
        """`upstream` of the drive's statement, beside `units`: each narrowed
        suite mapped to the modules its units depend on that the run builds
        and tests too, and each module to the changed paths it names."""
        upstream = self.selection(name, field).get("upstream")
        self.assertIsInstance(upstream, dict,
                              f"`{field}.upstream` maps each narrowed suite to its "
                              f"upstream modules; {field}={self.selection(name, field)!r}")
        upstream = upstream if isinstance(upstream, dict) else {}
        return {suite: {module: _paths_named(reason) for module, reason in modules.items()}
                for suite, modules in upstream.items() if isinstance(modules, dict)}


# ── with no scope map: the reactor alone ────────────────────────────────────

class AScopedMavenGateWithNoMapRunsTheModulesItsChangeReachesTest(_RealScopedGate):

    DRIVES = {"a": ("a-source", None, True),
              "c": ("c-source", None, True)}

    def test_scope_with_no_scope_map_is_not_refused_and_the_gate_scopes(self):
        for name in self.DRIVES:
            with self.subTest(change=name):
                self.assertGatePassed(name, "scoped")

    def test_a_change_in_a_module_runs_its_tests_and_its_dependents_tests_only(self):
        self.assertEqual(self.modules_ran("a"), {"a", "b"},
                         f"a change in `a` runs `a`'s and `b`'s tests, never "
                         f"`c`'s; runs={self.runs_filed('a')!r}; "
                         f"{_transcript(self.drives['a'])}")

    def test_a_change_in_a_module_nothing_depends_on_runs_only_its_own_tests(self):
        self.assertEqual(self.modules_ran("c"), {"c"},
                         f"a change in `c` runs only `c`'s tests; "
                         f"runs={self.runs_filed('c')!r}; "
                         f"{_transcript(self.drives['c'])}")

    def test_every_declared_suite_runs_narrowed_and_the_whole_suite_does_not(self):
        self.assertEqual(self.modules_ran_by_tier("a"),
                         {"unit": {"a", "b"}, "integration": {"a", "b"}},
                         f"both declared profiles run, each narrowed to the "
                         f"modules the change reaches; runs={self.runs_filed('a')!r}; "
                         f"{_transcript(self.drives['a'])}")

    def test_each_narrowed_suite_runs_every_test_class_of_its_kind_in_the_reached_modules(self):
        expected = {
            "a": {"unit": {"live.a.ATest", "live.b.BTest"},
                  "integration": {"live.a.AIT", "live.b.BIT"}},
            "c": {"unit": {"live.c.CTest"}, "integration": {"live.c.CIT"}},
        }
        for name, classes in expected.items():
            with self.subTest(change=name):
                ran = {}
                for run in self.runs_filed(name):
                    if run["tests"]:
                        ran.setdefault(run["tier"], set()).update(
                            test.split("#", 1)[0] for test in run["tests"])
                self.assertEqual(ran, classes, f"runs={self.runs_filed(name)!r}; "
                                               f"{_transcript(self.drives[name])}")

    def test_the_selection_maps_each_suite_to_its_modules_naming_the_changed_path(self):
        expected = {
            "a": {suite: {"a": {A_SOURCE}, "b": {A_SOURCE}}
                  for suite in ("unit", "integration")},
            "c": {suite: {"c": {C_SOURCE}} for suite in ("unit", "integration")},
        }
        for name, units in expected.items():
            with self.subTest(change=name):
                self.assertEqual(self.units(name), units)

    def test_the_selection_states_a_scoped_answer_over_the_measured_change(self):
        selection = self.selection("a")
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"),
             selection.get("base"), selection.get("changedPaths"),
             selection.get("unmapped")),
            ("scoped", None, "develop", 1, []), f"scopeSelection={selection!r}")


# ── a change only in a module that depends on another ───────────────────────

class AScopedMavenGateOverAChangeOnlyInADependentModuleBuildsWithItsUpstreamTest(
        _RealScopedGate):
    """`b` depends on `a`, which the suite's repository does not hold: a
    change only in `b` builds `a` beside it in the reactor, offline, and runs
    the tests of both, never `c`'s."""

    DRIVES = {"b": ("b-source", None, True)}

    def test_it_builds_offline_and_passes_scoped(self):
        self.assertGatePassed("b", "scoped")

    def test_it_runs_the_tests_of_the_changed_module_and_its_upstream_never_another(self):
        self.assertEqual(self.modules_ran_by_tier("b"),
                         {"unit": {"a", "b"}, "integration": {"a", "b"}},
                         f"a change only in `b` runs `b`'s tests and those of `a`, "
                         f"the module it depends on, never `c`'s; "
                         f"runs={self.runs_filed('b')!r}; {_transcript(self.drives['b'])}")

    def test_each_narrowed_suite_runs_every_test_class_of_its_kind_in_both_modules(self):
        ran = {}
        for run in self.runs_filed("b"):
            if run["tests"]:
                ran.setdefault(run["tier"], set()).update(
                    test.split("#", 1)[0] for test in run["tests"])
        self.assertEqual(ran, {"unit": {"live.a.ATest", "live.b.BTest"},
                               "integration": {"live.a.AIT", "live.b.BIT"}},
                         f"runs={self.runs_filed('b')!r}; {_transcript(self.drives['b'])}")

    def test_the_selection_names_the_upstream_module_it_also_ran_beside_the_units(self):
        self.assertEqual(self.units("b"),
                         {suite: {"b": {B_SOURCE}} for suite in ("unit", "integration")})
        self.assertEqual(self.upstream("b"),
                         {suite: {"a": {B_SOURCE}} for suite in ("unit", "integration")})

    def test_the_selection_names_the_changed_module_with_its_changed_path(self):
        units = self.units("b")
        for suite in ("unit", "integration"):
            with self.subTest(suite=suite):
                modules = units.get(suite, {})
                self.assertIn(B_SOURCE, modules.get("b", set()),
                              f"`units.{suite}` names `b` with the path changed in "
                              f"it; units={units!r}")
                self.assertNotIn("c", modules,
                                 f"`c` is reached by nothing; units={units!r}")


# ── a change whose dependents need another upstream module ────────────────

class AScopedMavenGateBuildsEveryUpstreamModuleOfTheDependentsTest(_RealScopedGate):
    """`d` depends on `b` and on `x`; neither `d` nor `x` is in the suite's
    repository. A change in `b` runs `b` and its dependent `d`, and builds
    and tests every module those depend on (`a`, `x`), offline, never `c`."""

    DRIVES = {"b": ("b-source-under-d", None, True)}

    def test_it_builds_offline_and_passes_scoped(self):
        self.assertGatePassed("b", "scoped")

    def test_it_runs_the_dependents_and_every_module_they_depend_on_never_another(self):
        self.assertEqual(self.modules_ran_by_tier("b"),
                         {"unit": {"a", "b", "d", "x"},
                          "integration": {"a", "b", "d", "x"}},
                         f"runs={self.runs_filed('b')!r}; {_transcript(self.drives['b'])}")

    def test_the_selection_names_the_reached_modules_and_beside_them_their_upstream(self):
        self.assertEqual(self.units("b"),
                         {suite: {"b": {B_SOURCE}, "d": {B_SOURCE}}
                          for suite in ("unit", "integration")})
        self.assertEqual(self.upstream("b"),
                         {suite: {"a": {B_SOURCE}, "x": {B_SOURCE}}
                          for suite in ("unit", "integration")})


# ── a path no module owns ───────────────────────────────────────────────────

class AScopedMavenGateOverAPathNoModuleOwnsRunsInFullTest(_RealScopedGate):

    DRIVES = {"root-pom": ("root-pom", None, True),
              "readme": ("readme", None, True),
              "readme-ignored": ("readme", IGNORING_README_MAP, True),
              "readme-ignored-beside-c": ("readme-and-c", IGNORING_README_MAP, True)}

    def assertFellBackNaming(self, name, unmapped, reason="unmapped"):
        self.assertRanInFull(name)
        selection = self.selection(name)
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("unmapped")),
            ("full", reason, unmapped), f"scopeSelection={selection!r}")

    def test_a_change_to_the_root_pom_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("root-pom", [ROOT_POM])

    def test_a_change_to_a_readme_at_the_root_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("readme", [README])

    def test_a_readme_the_map_ignores_alone_runs_in_full_because_all_was_ignored(self):
        """An all-ignored change runs the full gate, naming nothing, and says
        every path was ignored."""
        self.assertFellBackNaming("readme-ignored", [], reason="all-ignored")

    def test_a_readme_the_map_ignores_beside_a_module_change_scopes_to_that_module(self):
        name = "readme-ignored-beside-c"
        self.assertGatePassed(name, "scoped")
        self.assertEqual(self.modules_ran_by_tier(name),
                         {"unit": {"c"}, "integration": {"c"}},
                         f"runs={self.runs_filed(name)!r}; {_transcript(self.drives[name])}")
        self.assertEqual(self.units(name),
                         {suite: {"c": {C_SOURCE}} for suite in ("unit", "integration")})


# ── a narrowed suite that reaches no test of its kind ───────────────────────

class AScopedMavenSuiteThatReachesNoTestOfItsKindRunsWholeTest(_RealScopedGate):
    """`c` holds a surefire test and, in this drive's reactor, no failsafe
    test, and no module depends on it: a change in it narrows `unit` to `c`,
    and leaves `integration` no test to run, so `integration` runs whole."""

    DRIVES = {"c": ("c-source-without-its-it", None, True)}

    def test_the_suite_with_no_test_in_the_reached_modules_runs_whole_and_the_other_narrowed(self):
        self.assertGatePassed("c", "scoped")
        runs = sorted((run["tier"], sorted({_module(t) for t in run["tests"]}),
                       len(run["tests"]))
                      for run in self.runs_filed("c") if run["tests"])
        self.assertEqual(
            runs, [("integration", ["a", "b"], 2), ("unit", ["c"], 1)],
            f"`unit` runs narrowed to `c`'s one test; `integration` runs once, "
            f"whole: every failsafe test of the reactor; "
            f"runs={self.runs_filed('c')!r}; {_transcript(self.drives['c'])}")
        self.assertEqual(self.units("c").get("unit"), {"c": {C_SOURCE}},
                         f"scopeSelection={self.selection('c')!r}")

    def test_the_envelope_says_the_suite_ran_whole_because_it_reached_no_test(self):
        envelope = self.envelope("c")
        why = [(keys, text) for keys, text in _statements(envelope)
               if "integration" in " ".join(keys + (text,))
               and re.search(r"\bno tests?\b", text, re.IGNORECASE)]
        self.assertTrue(
            why, f"the envelope names `integration` as run whole because the "
                 f"modules the change reaches hold no test of its kind; "
                 f"envelope={envelope!r}; {_transcript(self.drives['c'])}")


# ── with a scope map: the map's suites, narrowed ────────────────────────────

class AScopedMavenGateWithAMapNarrowsTheSuitesItSelectsTest(_RealScopedGate):

    DRIVES = {"a": ("a-source", SELECTING_MAP, True),
              "full-glob": ("a-asset", SELECTING_MAP, True)}

    def test_only_the_selected_suite_runs_narrowed_to_the_modules_the_change_reaches(self):
        self.assertGatePassed("a", "scoped")
        self.assertEqual(self.modules_ran_by_tier("a"), {"unit": {"a", "b"}},
                         f"the map selects `unit` alone, narrowed to `a` and "
                         f"its dependent; runs={self.runs_filed('a')!r}; "
                         f"{_transcript(self.drives['a'])}")

    def test_the_selection_maps_only_the_selected_suite_to_its_modules(self):
        self.assertEqual(self.units("a"),
                         {"unit": {"a": {A_SOURCE}, "b": {A_SOURCE}}})

    def test_a_full_glob_still_wins_over_a_path_a_module_owns(self):
        self.assertRanInFull("full-glob")
        selection = self.selection("full-glob")
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("full")),
            ("full", "full-glob", ["a/assets/**"]), f"scopeSelection={selection!r}")


# ── a gate not asked to scope ───────────────────────────────────────────────

class AMavenGateNotAskedToScopeRunsInFullTest(_RealScopedGate):

    DRIVES = {"a": ("a-source", None, False),
              "a-mapped": ("a-source", IGNORING_README_MAP, False)}

    def test_it_runs_the_whole_reactor_and_states_no_selection(self):
        for name in self.DRIVES:
            with self.subTest(drive=name):
                self.assertRanInFull(name)
                self.assertNotIn("scopeSelection", self.envelope(name),
                                 f"envelope={self.drives[name]['envelope']!r}")

    def test_with_no_scope_map_it_states_no_would_scope(self):
        envelope = self.envelope("a")
        self.assertNotIn("wouldScope", envelope, f"envelope={envelope!r}")
        self.assertNotIn("wouldScope", self.milestone("a"))
        self.assertNotIn("wouldScope", self.drives["a"]["result"].stderr,
                         f"no notice about a scope it never read; "
                         f"{_transcript(self.drives['a'])}")

    def test_with_a_scope_map_it_states_the_modules_scope_would_narrow_each_suite_to(self):
        would = self.selection("a-mapped", "wouldScope")
        self.assertEqual((would.get("scope"), would.get("reason")), ("scoped", None),
                         f"wouldScope={would!r}")
        self.assertEqual(self.units("a-mapped", "wouldScope"),
                         {suite: {"a": {A_SOURCE}, "b": {A_SOURCE}}
                          for suite in ("unit", "integration")})


if __name__ == "__main__":
    unittest.main()
