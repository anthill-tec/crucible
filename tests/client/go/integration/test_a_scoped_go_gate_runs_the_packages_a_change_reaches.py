"""A go gate asked to scope itself runs the tests of the packages its change
reaches -- by go's own package graph, with or without a scope map.

`pre-merge-gate --scope` measures the change (the merge base of `develop`, or
the map's `base`, and `HEAD`, the working tree and untracked files git does not
ignore), places each changed path in the package whose directory holds it, and
narrows each suite it runs to those packages and every package that imports
them, directly or not. go needs no upstream build step, so a package a changed
one imports is not run for it. With no `[gate.scope]` table it is not refused:
every declared own-stack suite runs, narrowed. With a table, the suites the
map selects run, narrowed, and the map's `full` and `ignore` globs still apply.
A go package is the files of exactly one directory, and those under its
`testdata/`. A changed path no package holds (`go.mod` and `go.sum` always,
even when the module root is a package; a README at a module root that is no
package) forces the full gate, named `unmapped` with reason `unmapped`, unless
an `ignore` glob matches it. A narrowed suite whose packages hold no test of its
kind runs whole instead, and the envelope says why.

The envelope's and milestone's `scopeSelection` gains `units`: each narrowed
suite mapped to its packages, each naming the changed paths that led to it. A
full gate run without `--scope` runs what it ran before. With no
`[gate.scope]` table it reads no package graph (no `go list` of imports) and
states no `wouldScope`; with one, its `wouldScope` carries the same packages.

Everything is real but the board: the real `clients/go-crucible.py` and the
real `go`, over the module committed at
`tests/fixtures/go-client/package-graph` -- `b` imports `a`, `c` stands alone,
each with one untagged test (`Test<P>Unit`) and one test the `integration`
build tag adds (`Test<P>Integration`), so the gate's suites are `untagged` and
`integration`. go runs on the suite's own caches, with no workspace file and
the local toolchain only. Each drive copies the module to /tmp, commits it on
`develop` in a throwaway git repository and commits the change on a `feature`
branch. The board is a recording one: what ran is read from the `go test
-json` stream each run filed on it, each test's package from its `Package`.
Nothing builds in the repository's tree. The module committed at
`tests/fixtures/go-client/root-package` is driven the same way: its root is the
package `rootgraph`, which `user` imports, and `alone` stands alone. Every
`go` the gate runs goes through a recording shim that runs the real one.

A missing toolchain FAILS every test here, naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/go/integration \
        --pattern test_a_scoped_go_gate_runs_the_packages_a_change_reaches.py
"""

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
from tests.client.go_client_harness import (
    go_events,
    go_toolchain_gap,
    toolchain_env,
    write_go_shim,
)
from tests.client.fleet.integration.test_a_gate_asked_to_scope_runs_the_suites_its_change_selects import (
    GateBoard,
)
from tests.client.live_run_harness import START, load_toon

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "go-client" / "package-graph"
ROOT_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "go-client" / "root-package"
GO_CLIENT = client_script("go-crucible.py")
TOON = load_toon()
GATE_VERB = "pre-merge-gate"
SCOPE_FLAG = "--scope"
RUN_TIMEOUT = 600

#: The fixture module's path: each package's import path is it, `/`, its name.
MODULE_PATH = "example.com/pkggraph"
PACKAGES = ("a", "b", "c")
#: The declared suites: the untagged run and the one build-tag tier.
SUITES = ("untagged", "integration")

#: The root-package module's path; its root package is `rootgraph`, and
#: each package's tests by package.
ROOT_MODULE_PATH = "example.com/rootgraph"
ROOT_PACKAGE = "rootgraph"
ROOT_MODULE_TESTS = {
    "rootgraph": [("rootgraph", "TestRootUnit"), ("rootgraph", "TestRootIntegration")],
    "user": [("user", "TestUserUnit"), ("user", "TestUserIntegration")],
    "alone": [("alone", "TestAloneUnit"), ("alone", "TestAloneIntegration")],
}
#: Every test of the root-package module, each once.
WHOLE_ROOT_MODULE = sorted(test for tests in ROOT_MODULE_TESTS.values() for test in tests)


def unit_test(package):
    return (package, f"Test{package.upper()}Unit")


def integration_test(package):
    return (package, f"Test{package.upper()}Integration")


#: Every test of the module, each once: what the full gate runs.
WHOLE_MODULE = sorted([unit_test(p) for p in PACKAGES]
                      + [integration_test(p) for p in PACKAGES])

#: The changed paths the scenarios name.
A_SOURCE = "a/a.go"
B_SOURCE = "b/b.go"
C_SOURCE = "c/c.go"
C_INTEGRATION = "c/integration_test.go"
A_TESTDATA = "a/testdata/table.txt"
GO_MOD = "go.mod"
GO_SUM = "go.sum"
README = "README.md"

#: Ambient settings that would steer the client, go or git elsewhere.
_SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
             "CRUCIBLE_BASE", "GO_CRUCIBLE_MODULE_DIR", "GO_CRUCIBLE_PROJECT_DIR",
             "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")

#: Everything at the module's top level but its own files is ignored, so the
#: gate's configuration and reports are never a changed path.
GITIGNORE = "".join(f"{line}\n" for line in (
    "/*", "!/.gitignore", f"!/{GO_MOD}", f"!/{GO_SUM}", f"!/{README}",
    "!/a/", "!/b/", "!/c/", "!/*.go", "!/user/", "!/alone/"))

#: Each change the gate is run over: the paths it edits and the paths it adds
#: (with their text), committed on the `feature` branch, and the paths the
#: module's copy drops before its base commit.
CHANGES = {
    "a-source": {"edit": [A_SOURCE]},
    "b-source": {"edit": [B_SOURCE]},
    "c-source": {"edit": [C_SOURCE]},
    "a-testdata": {"edit": [A_TESTDATA]},
    "go-mod": {"edit": [GO_MOD]},
    # A module with no requirement has no go.sum; an empty one is valid.
    "go-sum": {"add": {GO_SUM: ""}},
    "readme": {"edit": [README]},
    "readme-and-c": {"edit": [README, C_SOURCE]},
    # `c` keeps its untagged test and holds no `integration` test.
    "c-source-without-its-integration-test": {"edit": [C_SOURCE],
                                              "drop": [C_INTEGRATION]},
}

#: A map ignoring the root README, both suites mapped to every package.
IGNORING_README_MAP = (
    "\n[gate.scope]\n"
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'untagged = ["a/**", "b/**", "c/**"]\n'
    'integration = ["a/**", "b/**", "c/**"]\n')

#: A map selecting `untagged` for `a` and `b` and `integration` for `c`, with
#: a `full` glob over a directory under `a`.
SELECTING_MAP = (
    "\n[gate.scope]\n"
    'full = ["a/testdata/**"]\n'
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'untagged = ["a/**", "b/**"]\n'
    'integration = ["c/**"]\n')

_MODULE = {}


# ── the toolchain ───────────────────────────────────────────────────────────

def _toolchain_gap():
    """What is missing to run these tests, or None."""
    missing = []
    if shutil.which("git") is None:
        missing.append("git (the gate measures its change with git)")
    gap = go_toolchain_gap()
    if gap:
        missing.append(f"{gap} (the client runs the real go)")
    return "; ".join(missing) or None


def _env():
    env = toolchain_env()
    for key in _SCRUBBED:
        env.pop(key, None)
    return env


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


# ── the module and its change ───────────────────────────────────────────────

def _edit(project, name):
    path = Path(project, name)
    marker = "// changed\n" if path.suffix == ".go" or path.name == GO_MOD else "changed\n"
    path.write_text(path.read_text(encoding="utf-8") + marker, encoding="utf-8")


def build_module(scenario, change, fixture=FIXTURE):
    """The `fixture` module copied to its own scratch directory, committed
    on `develop`, then a `feature` branch carrying `change`."""
    project = os.path.join(_MODULE["scratch"], scenario)
    shutil.copytree(fixture, project)
    Path(project, ".gitignore").write_text(GITIGNORE, encoding="utf-8")
    spec = CHANGES[change]
    for name in spec.get("drop", ()):
        Path(project, name).unlink()
    _git(project, "init", "-q", "-b", "develop")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    for name in spec.get("edit", ()):
        _edit(project, name)
    for name, text in spec.get("add", {}).items():
        Path(project, name).write_text(text, encoding="utf-8")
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


def _package(import_path):
    """`example.com/pkggraph/a` -> `a`, `example.com/rootgraph` ->
    `rootgraph`; anything outside the fixture modules as is."""
    if import_path == ROOT_MODULE_PATH:
        return ROOT_PACKAGE
    for module in (MODULE_PATH, ROOT_MODULE_PATH):
        if import_path.startswith(module + "/"):
            return import_path[len(module) + 1:]
    return import_path


def _runs(board, opened_before, posts):
    """Each run the drive opened, in order, as `{tier, tests}`: its start
    tier, and `(package, test)` of each top-level test its held `go test
    -json` stream ended."""
    runs = []
    starts = [body for path, body in posts if path == START]
    for index, body in enumerate(starts, start=opened_before + 1):
        stream = board.recording.held_stream(f"run-live-{index}")
        runs.append({
            "tier": body.get("tier") if isinstance(body, dict) else None,
            "tests": [(_package(event.get("Package") or ""), event["Test"])
                      for event in go_events(stream)
                      if event.get("Action") in ("pass", "fail", "skip")
                      and event.get("Test") and "/" not in event["Test"]]})
    return runs


def _go_calls(log):
    """Each `go` invocation the recording shim wrote, as its argv."""
    try:
        lines = Path(log).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    return [json.loads(line)["argv"] for line in lines if line.strip()]


def drive(scenario, change, *, table=None, scope=True, fixture=FIXTURE):
    """One real gate over a fresh copy of `fixture` carrying `change`, with
    `table` (a `[gate.scope]` text) declared when given, against the
    module's board. Every `go` it runs is recorded as `go_calls`."""
    board = _MODULE["board"]
    project = build_module(scenario, change, fixture)
    board.install(project)
    shim_dir = project + "-bin"
    os.makedirs(shim_dir)
    write_go_shim(shim_dir)
    log = project + "-go-calls.jsonl"
    env = _env()
    env.update({"PATH": shim_dir + os.pathsep + env.get("PATH", ""),
                "GO_SHIM_REAL": _MODULE["go"], "GO_SHIM_CALLS": log})
    if table is not None:
        config = Path(project, "crucible.toml")
        config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                          + table, encoding="utf-8")
    cr = f"scope-graph-go-{scenario}"
    agent = f"{cr}-agent"
    cycle_id = board.file_plan(cr)
    before = len(board.recording.posts())
    opened_before = len(board.recording.run_ids_opened())
    result = subprocess.run(
        [sys.executable, str(GO_CLIENT), GATE_VERB, "--agent", agent,
         "--project-dir", project, "--cycle", str(cycle_id), "--skip-lint"]
        + ([SCOPE_FLAG] if scope else []),
        cwd=project, env=env, capture_output=True, text=True,
        timeout=RUN_TIMEOUT, check=False)
    posts = board.recording.posts()[before:]
    return {"cr": cr, "result": result, "posts": posts,
            "runs": _runs(board, opened_before, posts),
            "envelope": _gate_envelope(result.stdout),
            "go_calls": _go_calls(log)}


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-go scoped-gate tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="scope-graph-go-")
    _MODULE["scratch"] = scratch
    _MODULE["gitconfig"] = os.path.join(scratch, "gitconfig")
    Path(_MODULE["gitconfig"]).write_text("", encoding="utf-8")
    _MODULE["board"] = GateBoard("scope-graph-go")
    _MODULE["go"] = shutil.which("go")


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


# ── reading a drive ─────────────────────────────────────────────────────────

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


def _unit_package(name):
    """A package as `units` names it -- its import path or its directory --
    as the fixture's package name: `example.com/pkggraph/a`, `a` and `./a`
    are all `a`."""
    return str(name).rstrip("/").rsplit("/", 1)[-1]


class _RealScopedGate(unittest.TestCase):
    """A real go gate over the module, read back from the board."""

    maxDiff = 6000
    DRIVES = {}
    #: The module the class's drives copy, and every test it holds, once.
    FIXTURE = FIXTURE
    WHOLE = tuple(WHOLE_MODULE)

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.drives = {}
        if "gap" in _MODULE or "board" not in _MODULE:
            return
        for name, (change, table, scope) in cls.DRIVES.items():
            cls.drives[name] = drive(f"{cls.__name__}-{name}", change,
                                     table=table, scope=scope, fixture=cls.FIXTURE)

    def setUp(self):
        gap = _MODULE.get("gap")
        if gap:
            self.fail(gap)
        if set(self.drives) != set(self.DRIVES):
            self.fail("the module's real gates were never driven")

    def ran_tests(self, name):
        """Every `(package, test)` the drive's runs ended, sorted, one entry
        per time it ran."""
        return sorted(test for run in self.drives[name]["runs"] for test in run["tests"])

    def ran_tests_under(self, name, tier):
        return sorted(test for run in self.drives[name]["runs"]
                      if run["tier"] == tier for test in run["tests"])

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
        """A passing full gate that ran every test of every package once."""
        self.assertGatePassed(name, "full")
        self.assertEqual(self.ran_tests(name), list(self.WHOLE),
                         f"the full gate runs every test of the module once; "
                         f"runs={self.drives[name]['runs']!r}; "
                         f"{_transcript(self.drives[name])}")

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
        packages, and each package to the changed paths it names."""
        units = self.selection(name, field).get("units")
        self.assertIsInstance(units, dict,
                              f"`{field}.units` maps each narrowed suite to its "
                              f"packages; {field}={self.selection(name, field)!r}")
        units = units if isinstance(units, dict) else {}
        for suite, packages in units.items():
            self.assertIsInstance(packages, dict,
                                  f"`{field}.units.{suite}` maps each package to the "
                                  f"changed paths that led to it; units={units!r}")
        return {suite: {_unit_package(package): _paths_named(reason)
                        for package, reason in packages.items()}
                for suite, packages in units.items() if isinstance(packages, dict)}


# ── with no scope map: the package graph alone ──────────────────────────────

class AScopedGoGateWithNoMapRunsThePackagesItsChangeReachesTest(_RealScopedGate):

    DRIVES = {"a": ("a-source", None, True),
              "b": ("b-source", None, True),
              "c": ("c-source", None, True)}

    def test_scope_with_no_scope_map_is_not_refused_and_the_gate_scopes(self):
        for name in self.DRIVES:
            with self.subTest(change=name):
                self.assertGatePassed(name, "scoped")

    def test_a_change_in_a_package_runs_its_tests_and_its_importers_tests_only(self):
        self.assertEqual(
            self.ran_tests("a"),
            sorted([unit_test("a"), integration_test("a"),
                    unit_test("b"), integration_test("b")]),
            f"a change in `a` runs `a`'s and `b`'s tests once each, never "
            f"`c`'s; runs={self.drives['a']['runs']!r}; {_transcript(self.drives['a'])}")

    def test_a_change_in_a_package_nothing_imports_runs_only_its_own_tests(self):
        self.assertEqual(
            self.ran_tests("c"), sorted([unit_test("c"), integration_test("c")]),
            f"a change in `c` runs only `c`'s tests; "
            f"runs={self.drives['c']['runs']!r}; {_transcript(self.drives['c'])}")

    def test_a_change_in_an_importing_package_runs_its_own_tests_not_those_it_imports(self):
        self.assertEqual(
            self.ran_tests("b"), sorted([unit_test("b"), integration_test("b")]),
            f"a change in `b` runs `b`'s tests; `a`, which `b` imports, needs no "
            f"build step and is not run; runs={self.drives['b']['runs']!r}; "
            f"{_transcript(self.drives['b'])}")

    def test_the_integration_tier_runs_under_its_own_tier_narrowed_to_the_reached_packages(self):
        self.assertEqual(
            self.ran_tests_under("a", "integration"),
            sorted([integration_test("a"), integration_test("b")]),
            f"the `integration` suite runs under its tier, holding the "
            f"`integration` tests of `a` and `b` alone; "
            f"runs={self.drives['a']['runs']!r}; {_transcript(self.drives['a'])}")

    def test_the_selection_maps_each_suite_to_its_packages_naming_the_changed_path(self):
        expected = {
            "a": {suite: {"a": {A_SOURCE}, "b": {A_SOURCE}} for suite in SUITES},
            "b": {suite: {"b": {B_SOURCE}} for suite in SUITES},
            "c": {suite: {"c": {C_SOURCE}} for suite in SUITES},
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


class AScopedGoGateOverAFileUnderAPackagesTestdataScopesToThatPackageTest(_RealScopedGate):
    """`a/testdata/` is `a`'s own data: with no map, a change under it
    places in `a`, and runs `a` and its importer `b`."""

    DRIVES = {"a": ("a-testdata", None, True)}

    def test_it_runs_the_package_and_its_importers_only(self):
        self.assertGatePassed("a", "scoped")
        self.assertEqual(
            self.ran_tests("a"),
            sorted([unit_test("a"), integration_test("a"),
                    unit_test("b"), integration_test("b")]),
            f"runs={self.drives['a']['runs']!r}; {_transcript(self.drives['a'])}")
        self.assertEqual(self.units("a"),
                         {suite: {"a": {A_TESTDATA}, "b": {A_TESTDATA}} for suite in SUITES})


# ── a module whose root is itself a package ─────────────────────────────────

class AScopedGoGateOverAModuleWhoseRootIsAPackageTest(_RealScopedGate):
    """The module root is the package `rootgraph`, which `user` imports:
    `go.mod` and `go.sum` lie in no package even there, and the root README
    is `rootgraph`'s."""

    FIXTURE = ROOT_FIXTURE
    WHOLE = tuple(WHOLE_ROOT_MODULE)
    DRIVES = {"go-mod": ("go-mod", None, True),
              "go-sum": ("go-sum", None, True),
              "readme": ("readme", None, True)}

    def assertFellBackNaming(self, name, path):
        self.assertRanInFull(name)
        selection = self.selection(name)
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("unmapped")),
            ("full", "unmapped", [path]), f"scopeSelection={selection!r}")

    def test_a_change_to_go_mod_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("go-mod", GO_MOD)

    def test_a_change_to_go_sum_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("go-sum", GO_SUM)

    def test_the_root_readme_maps_to_the_root_package_and_runs_it_and_its_importers(self):
        self.assertGatePassed("readme", "scoped")
        self.assertEqual(self.ran_tests("readme"),
                         sorted(ROOT_MODULE_TESTS["rootgraph"] + ROOT_MODULE_TESTS["user"]),
                         f"runs={self.drives['readme']['runs']!r}; "
                         f"{_transcript(self.drives['readme'])}")
        self.assertEqual(self.units("readme"),
                         {suite: {"rootgraph": {README}, "user": {README}} for suite in SUITES})


# ── a path no package holds ─────────────────────────────────────────────────

class AScopedGoGateOverAPathNoPackageHoldsRunsInFullTest(_RealScopedGate):

    DRIVES = {"go-mod": ("go-mod", None, True),
              "go-sum": ("go-sum", None, True),
              "readme": ("readme", None, True),
              "readme-ignored": ("readme", IGNORING_README_MAP, True),
              "readme-ignored-beside-c": ("readme-and-c", IGNORING_README_MAP, True)}

    def assertFellBackNaming(self, name, path):
        self.assertRanInFull(name)
        selection = self.selection(name)
        self.assertEqual((selection.get("scope"), selection.get("reason")),
                         ("full", "unmapped"), f"scopeSelection={selection!r}")
        self.assertIn(path, selection.get("unmapped") or [],
                      f"`unmapped` names the path no package holds; "
                      f"scopeSelection={selection!r}")

    def test_a_change_to_go_mod_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("go-mod", GO_MOD)

    def test_a_change_to_go_sum_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("go-sum", GO_SUM)

    def test_a_change_to_a_readme_at_the_module_root_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("readme", README)

    def test_a_readme_the_map_ignores_alone_runs_in_full_because_all_was_ignored(self):
        self.assertRanInFull("readme-ignored")
        selection = self.selection("readme-ignored")
        self.assertEqual((selection.get("scope"), selection.get("reason")),
                         ("full", "all-ignored"), f"scopeSelection={selection!r}")
        self.assertNotIn(README, selection.get("unmapped") or [],
                         f"an ignored path is never unmapped; scopeSelection={selection!r}")

    def test_a_readme_the_map_ignores_beside_a_package_change_scopes_to_that_package(self):
        name = "readme-ignored-beside-c"
        self.assertGatePassed(name, "scoped")
        self.assertEqual(self.ran_tests(name),
                         sorted([unit_test("c"), integration_test("c")]),
                         f"runs={self.drives[name]['runs']!r}; {_transcript(self.drives[name])}")
        self.assertEqual(self.units(name), {suite: {"c": {C_SOURCE}} for suite in SUITES})


# ── a narrowed suite that reaches no test of its kind ───────────────────────

class AScopedGoSuiteThatReachesNoTestOfItsKindRunsWholeTest(_RealScopedGate):
    """`c` holds an untagged test and, in this drive's module, no
    `integration` test, and nothing imports it: a change in it narrows
    `untagged` to `c`, and leaves `integration` no test to run, so
    `integration` runs whole."""

    DRIVES = {"c": ("c-source-without-its-integration-test", None, True)}

    def test_the_suite_with_no_test_in_the_reached_packages_runs_whole_and_the_other_narrowed(self):
        self.assertGatePassed("c", "scoped")
        self.assertEqual(
            self.ran_tests("c"),
            sorted([unit_test("c"), integration_test("a"), integration_test("b")]),
            f"`untagged` runs narrowed to `c`'s one test; `integration` runs "
            f"once, whole: every `integration` test of the module; "
            f"runs={self.drives['c']['runs']!r}; {_transcript(self.drives['c'])}")
        self.assertEqual(self.ran_tests_under("c", "integration"),
                         sorted([integration_test("a"), integration_test("b")]),
                         f"runs={self.drives['c']['runs']!r}")
        self.assertEqual(self.units("c").get("untagged"), {"c": {C_SOURCE}},
                         f"scopeSelection={self.selection('c')!r}")

    def test_the_envelope_says_the_suite_ran_whole_because_it_reached_no_test(self):
        envelope = self.envelope("c")
        why = [(keys, text) for keys, text in _statements(envelope)
               if "integration" in " ".join(keys + (text,))
               and re.search(r"\bno tests?\b", text, re.IGNORECASE)]
        self.assertTrue(
            why, f"the envelope names `integration` as run whole because the "
                 f"packages the change reaches hold no test of its kind; "
                 f"envelope={envelope!r}; {_transcript(self.drives['c'])}")


# ── with a scope map: the map's suites, narrowed ────────────────────────────

class AScopedGoGateWithAMapNarrowsTheSuitesItSelectsTest(_RealScopedGate):

    DRIVES = {"a": ("a-source", SELECTING_MAP, True),
              "full-glob": ("a-testdata", SELECTING_MAP, True)}

    def test_only_the_selected_suite_runs_narrowed_to_the_packages_the_change_reaches(self):
        self.assertGatePassed("a", "scoped")
        self.assertEqual(self.ran_tests("a"), sorted([unit_test("a"), unit_test("b")]),
                         f"the map selects `untagged` alone, narrowed to `a` and "
                         f"its importer; runs={self.drives['a']['runs']!r}; "
                         f"{_transcript(self.drives['a'])}")

    def test_the_selection_maps_only_the_selected_suite_to_its_packages(self):
        self.assertEqual(self.units("a"),
                         {"untagged": {"a": {A_SOURCE}, "b": {A_SOURCE}}})

    def test_a_full_glob_still_wins_over_a_path_under_a_package(self):
        self.assertRanInFull("full-glob")
        selection = self.selection("full-glob")
        self.assertEqual((selection.get("scope"), selection.get("reason")),
                         ("full", "full-glob"), f"scopeSelection={selection!r}")
        self.assertIn("a/testdata/**", selection.get("full") or [],
                      f"scopeSelection={selection!r}")


# ── a gate not asked to scope ───────────────────────────────────────────────

class AGoGateNotAskedToScopeRunsInFullTest(_RealScopedGate):

    DRIVES = {"a": ("a-source", None, False),
              "a-mapped": ("a-source", IGNORING_README_MAP, False)}

    def test_it_runs_every_test_of_the_module_and_states_no_selection(self):
        for name in self.DRIVES:
            with self.subTest(drive=name):
                self.assertRanInFull(name)
                self.assertNotIn("scopeSelection", self.envelope(name),
                                 f"envelope={self.drives[name]['envelope']!r}")

    def test_with_no_scope_map_it_lists_no_imports_and_states_no_would_scope(self):
        envelope = self.envelope("a")
        self.assertNotIn("wouldScope", envelope, f"envelope={envelope!r}")
        self.assertNotIn("wouldScope", self.milestone("a"))
        calls = self.drives["a"]["go_calls"]
        self.assertTrue(calls, "the recording go saw the gate's own go runs")
        graph_reads = [argv for argv in calls if argv[:1] == ["list"]
                       and any("Imports" in arg.split("=", 1)[-1].split(",")
                               for arg in argv if arg.startswith("-json="))]
        self.assertEqual(graph_reads, [],
                         f"no `go list` asked for a package's imports; go calls={calls!r}")
        self.assertNotIn("wouldScope", self.drives["a"]["result"].stderr,
                         f"no notice about a scope it never read; "
                         f"{_transcript(self.drives['a'])}")

    def test_with_a_scope_map_it_states_the_packages_scope_would_narrow_each_suite_to(self):
        would = self.selection("a-mapped", "wouldScope")
        self.assertEqual((would.get("scope"), would.get("reason")), ("scoped", None),
                         f"wouldScope={would!r}")
        self.assertEqual(self.units("a-mapped", "wouldScope"),
                         {suite: {"a": {A_SOURCE}, "b": {A_SOURCE}} for suite in SUITES})


if __name__ == "__main__":
    unittest.main()
