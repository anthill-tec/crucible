"""A rust gate asked to scope itself runs the tests of the crates its change
reaches -- by the workspace's own dependency graph, with or without a scope map.

`pre-merge-gate --scope` measures the change (the merge base of `develop`, or
the map's `base`, and `HEAD`, the working tree and untracked files git does not
ignore), places each changed path in the crate whose directory holds it, and
narrows each suite it runs to those crates and every crate that depends on them
(nextest's `rdeps`). With no `[gate.scope]` table it is not refused: every
declared own-stack suite runs, narrowed. With a table, the suites the map
selects run, narrowed, and the map's `full` and `ignore` globs still apply. A
changed path no crate owns (the workspace manifest, `Cargo.lock`, a README at
the root) forces the full gate, named `unmapped` with reason `unmapped`, unless
an `ignore` glob matches it. A workspace whose root is itself a package places
in the root crate only its own sources (`src/`, `tests/`, `benches/`,
`examples/`, `build.rs`): its `Cargo.toml`, `Cargo.lock` and README still force
the full gate. A project declaring no tier profile has no suite to narrow, and
its gate runs in full, saying so as reason `no-narrowable-suite`.

The envelope's and milestone's `scopeSelection` gains `units`: each narrowed
suite mapped to its crates, each naming the changed paths that led to it. A
full gate run without `--scope` runs exactly what it ran before. With no
`[gate.scope]` table it reads no graph (no `cargo metadata`) and states no
`wouldScope`; with one, its `wouldScope` carries the same crates.

Everything is real but the board: the real `clients/rust-crucible.py`, real
cargo, cargo-nextest (0.9.130 or later) and cargo-llvm-cov (the full gate's
coverage run), over the workspace committed at `tests/fixtures/nextest/graph`
-- `nxb` depends on `nxa`, `nxc` and `nxd` stand alone, `nxa`, `nxb` and `nxc`
each with one library test and one integration test, `nxd` with one library
test and no integration test, and `.config/nextest.toml` declaring the `unit` and
`integration` tier profiles beside the gate's `ci`. Each drive copies it to
/tmp, lets cargo write its `Cargo.lock` there, commits it on `develop` in a
throwaway git repository and commits the change on a `feature` branch. The
board is a recording one: what ran is read from the nextest streams the gate
filed on it. Nothing builds in the repository's tree. The root-package
workspace committed at `tests/fixtures/nextest/root-package` is driven the same
way: `nxuse` depends on the root crate `nxroot`, and `nxalone` stands alone.

A missing toolchain FAILS every test here, naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py integration \
        --start-dir tests/client/rust/integration \
        --pattern test_a_scoped_rust_gate_runs_the_crates_a_change_reaches.py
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
from tests.client.fleet.integration.test_a_gate_asked_to_scope_runs_the_suites_its_change_selects import (
    GateBoard,
)
from tests.client.live_run_harness import START, load_toon, scrubbed_env

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "nextest" / "graph"
ROOT_PACKAGE_FIXTURE = REPO_ROOT / "tests" / "fixtures" / "nextest" / "root-package"
RUST_CLIENT = client_script("rust-crucible.py")
TOON = load_toon()
GATE_VERB = "pre-merge-gate"
SCOPE_FLAG = "--scope"
MIN_NEXTEST = (0, 9, 130)
RUN_TIMEOUT = 900

#: The routes a filed run's ingest is posted to.
RUN_ROUTES = ("/api/v2/runs", "/api/v2/runs/parsed")

#: Every crate of the fixture workspace, and how many tests it holds in all:
#: one library test and one integration test in each of `nxa`, `nxb` and
#: `nxc`, and one library test in `nxd`.
ALL_CRATES = {"nxa", "nxb", "nxc", "nxd"}
WHOLE_WORKSPACE_TESTS = 7

#: The root-package workspace's crates, and its tests in all: one library
#: test and one integration test in each.
ROOT_PACKAGE_CRATES = frozenset({"nxroot", "nxuse", "nxalone"})
ROOT_PACKAGE_TESTS = 6

#: The changed paths the scenarios name.
NXA_SOURCE = "crates/nxa/src/lib.rs"
NXC_SOURCE = "crates/nxc/src/lib.rs"
NXD_SOURCE = "crates/nxd/src/lib.rs"
NXA_ASSET = "crates/nxa/assets/table.txt"
ROOT_MANIFEST = "Cargo.toml"
LOCKFILE = "Cargo.lock"
README = "README.md"
ROOT_SOURCE = "src/lib.rs"
NXC_MANIFEST = "crates/nxc/Cargo.toml"
NXALONE_MANIFEST = "crates/nxalone/Cargo.toml"
NEXTEST_CONFIG = ".config/nextest.toml"

#: Ambient settings that would steer the client, cargo or nextest elsewhere.
_SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
             "CRUCIBLE_BASE", "RUST_CRUCIBLE_PROJECT_DIR",
             "RUST_CRUCIBLE_COMPOSE_FILE", "NEXTEST_EXPERIMENTAL_LIBTEST_JSON",
             "NEXTEST_PROFILE", "LLVM_PROFILE_FILE", "CARGO_LLVM_COV",
             "RUSTC_WRAPPER", "CARGO_BUILD_TARGET_DIR", "GIT_DIR",
             "GIT_WORK_TREE", "GIT_INDEX_FILE")

#: Everything at the workspace's top level but its own files is ignored, so
#: the gate's configuration, its reports and the build are never a changed
#: path.
GITIGNORE = "".join(f"{line}\n" for line in (
    "/*", "!/.gitignore", f"!/{ROOT_MANIFEST}", f"!/{LOCKFILE}", f"!/{README}",
    "!/.config/", "!/crates/", "!/src/", "!/tests/"))

#: Each change the gate is run over, committed on the `feature` branch: the
#: paths it edits, and the crate it moves to a new version, when it moves one
#: (that crate's manifest and the lockfile cargo writes for it). `tiers:
#: False` drops the declared tier profiles from the copy before its base
#: commit, leaving the gate's `ci` alone.
CHANGES = {
    "nxa-source": {"edit": [NXA_SOURCE]},
    "nxc-source": {"edit": [NXC_SOURCE]},
    "nxd-source": {"edit": [NXD_SOURCE]},
    "nxa-asset": {"edit": [NXA_ASSET]},
    "root-manifest": {"edit": [ROOT_MANIFEST]},
    "readme": {"edit": [README]},
    "readme-and-nxc": {"edit": [README, NXC_SOURCE]},
    "lockfile": {"edit": [], "new_version": NXC_MANIFEST},
    "root-source": {"edit": [ROOT_SOURCE]},
    "root-package-lockfile": {"edit": [], "new_version": NXALONE_MANIFEST},
    "nxa-source-no-tiers": {"edit": [NXA_SOURCE], "tiers": False},
}

#: The `ci` profile alone: a project that declares no tier profile.
CI_ONLY_NEXTEST_CONFIG = (
    "[profile.default]\n\n[profile.default.junit]\npath = \"junit.xml\"\n\n"
    "[profile.ci]\n\n[profile.ci.junit]\npath = \"junit.xml\"\n")

#: A map ignoring the root README, both suites mapped to every crate.
IGNORING_README_MAP = (
    "\n[gate.scope]\n"
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["crates/**"]\n'
    'integration = ["crates/**"]\n')

#: A map selecting `unit` for `nxa` and `nxb` and `integration` for `nxc`,
#: with a `full` glob over a directory `nxa` owns.
SELECTING_MAP = (
    "\n[gate.scope]\n"
    'full = ["crates/nxa/assets/**"]\n'
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["crates/nxa/**", "crates/nxb/**"]\n'
    'integration = ["crates/nxc/**"]\n')

_MODULE = {}


# ── the toolchain ───────────────────────────────────────────────────────────

def _version_tuple(text):
    found = re.search(r"(\d+)\.(\d+)\.(\d+)", text or "")
    return tuple(int(x) for x in found.groups()) if found else None


def _toolchain_gap():
    """What is missing to run these tests, or None."""
    missing = []
    if shutil.which("git") is None:
        missing.append("git")
    cargo = shutil.which("cargo")
    if cargo is None:
        return "; ".join(missing + ["cargo"])
    nextest = subprocess.run([cargo, "nextest", "--version"], capture_output=True,
                             text=True, check=False)
    version = _version_tuple(nextest.stdout) if nextest.returncode == 0 else None
    if version is None or version < MIN_NEXTEST:
        missing.append(f"cargo-nextest 0.9.130 or later (found: "
                       f"{(nextest.stdout or nextest.stderr).strip()[:80] or 'none'})")
    llvm_cov = subprocess.run([cargo, "llvm-cov", "--version"], capture_output=True,
                              text=True, check=False)
    if llvm_cov.returncode != 0:
        missing.append("cargo-llvm-cov (the full gate's coverage run)")
    return "; ".join(missing) or None


def _env(project):
    env = scrubbed_env(None, CARGO_TARGET_DIR=os.path.join(project, "target"))
    for key in _SCRUBBED:
        env.pop(key, None)
    return env


def _cargo(project, *args):
    """cargo itself, for the fixture's lockfile: a fixture that cannot write
    it is a fixture bug, so a failure raises."""
    return subprocess.run(["cargo", *args], cwd=project, env=_env(project),
                          check=True, capture_output=True, text=True)


def _git(project, *args):
    """git in the throwaway repository, with no global or system
    configuration, no hooks and no signing."""
    env = {k: v for k, v in _env(project).items() if not k.startswith("GIT_")}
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


# ── the workspace and its change ────────────────────────────────────────────

def _edit(project, name):
    path = Path(project, name)
    marker = "// changed\n" if name.endswith(".rs") else "# changed\n"
    path.write_text(path.read_text(encoding="utf-8") + marker, encoding="utf-8")


def _new_version(project, manifest_path):
    manifest = Path(project, manifest_path)
    manifest.write_text(manifest.read_text(encoding="utf-8").replace(
        'version = "0.1.0"', 'version = "0.2.0"'), encoding="utf-8")
    _cargo(project, "generate-lockfile", "--offline")


def build_workspace(scenario, change, fixture=FIXTURE):
    """The `fixture` workspace copied to its own scratch directory,
    committed on `develop` with the lockfile cargo writes, then a `feature`
    branch carrying `change`."""
    project = os.path.join(_MODULE["scratch"], scenario)
    shutil.copytree(fixture, project,
                    ignore=shutil.ignore_patterns("target", LOCKFILE))
    Path(project, ".gitignore").write_text(GITIGNORE, encoding="utf-8")
    spec = CHANGES[change]
    if spec.get("tiers") is False:
        Path(project, NEXTEST_CONFIG).write_text(CI_ONLY_NEXTEST_CONFIG,
                                                 encoding="utf-8")
    _cargo(project, "generate-lockfile", "--offline")
    _git(project, "init", "-q", "-b", "develop")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    for name in spec["edit"]:
        _edit(project, name)
    if spec.get("new_version"):
        _new_version(project, spec["new_version"])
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


def _recording_cargo(project):
    """A directory holding a `cargo` that writes each invocation the gate
    makes itself (not one cargo or its plugins make beneath it) to
    `cargo-calls.log` in `project`, then runs the real cargo; and that log."""
    shim_dir = project + "-bin"
    os.makedirs(shim_dir, exist_ok=True)
    log = project + "-cargo-calls.log"
    shim = Path(shim_dir, "cargo")
    shim.write_text(
        "#!/bin/sh\n"
        'if [ -z "$SCOPE_GRAPH_CARGO_NESTED" ]; then\n'
        f'  printf "%s\\n" "$*" >> {log!r}\n'
        "fi\n"
        "SCOPE_GRAPH_CARGO_NESTED=1; export SCOPE_GRAPH_CARGO_NESTED\n"
        f'exec {shutil.which("cargo")!r} "$@"\n', encoding="utf-8")
    shim.chmod(0o755)
    return shim_dir, log


def _cargo_calls(log):
    """The cargo invocations a recording cargo wrote, each its argv."""
    try:
        return Path(log).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []


def drive(scenario, change, *, table=None, scope=True, fixture=FIXTURE):
    """One real gate over a fresh copy of `fixture` carrying `change`, with
    `table` (a `[gate.scope]` text) declared when given, against the
    module's board. The cargo invocations the gate made itself are kept as
    `cargo_calls`."""
    board = _MODULE["board"]
    project = build_workspace(scenario, change, fixture)
    board.install(project)
    shim_dir, log = _recording_cargo(project)
    env = _env(project)
    env["PATH"] = shim_dir + os.pathsep + env.get("PATH", "")
    if table is not None:
        config = Path(project, "crucible.toml")
        config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                          + table, encoding="utf-8")
    cr = f"scope-graph-rust-{scenario}"
    agent = f"{cr}-agent"
    cycle_id = board.file_plan(cr)
    before = len(board.recording.posts())
    result = subprocess.run(
        [sys.executable, str(RUST_CLIENT), GATE_VERB, "--agent", agent,
         "--project-dir", project, "--cycle", str(cycle_id), "--min-free-g", "0",
         "--skip-lint"] + ([SCOPE_FLAG] if scope else []),
        cwd=project, env=env, capture_output=True, text=True,
        timeout=RUN_TIMEOUT, check=False)
    return {"cr": cr, "result": result,
            "posts": board.recording.posts()[before:],
            "envelope": _gate_envelope(result.stdout),
            "cargo_calls": _cargo_calls(log)}


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-toolchain scoped-gate tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="scope-graph-rust-")
    _MODULE["scratch"] = scratch
    _MODULE["gitconfig"] = os.path.join(scratch, "gitconfig")
    Path(_MODULE["gitconfig"]).write_text("", encoding="utf-8")
    _MODULE["board"] = GateBoard("scope-graph-rust")


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


# ── reading a drive ─────────────────────────────────────────────────────────

def _held_tests(text):
    """The names of the tests a held nextest stream finished."""
    names = set()
    for line in (text or "").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if (isinstance(event, dict) and event.get("type") == "test"
                and event.get("event") in ("ok", "failed", "ignored")):
            names.add(str(event.get("name")))
    return names


def _crate(test_name):
    """`nxa::nxa$tests::nxa_doubles` -> `nxa`."""
    return test_name.split("::", 1)[0]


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


class _RealScopedGate(unittest.TestCase):
    """A real rust gate over the graph workspace, read back from the board."""

    maxDiff = 6000
    DRIVES = {}
    #: The workspace the class's drives copy, its crates and its tests in all.
    FIXTURE = FIXTURE
    ALL_CRATES = frozenset(ALL_CRATES)
    WHOLE_TESTS = WHOLE_WORKSPACE_TESTS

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

    def runs_filed(self, name):
        """The runs the drive filed, each `{tier, tests}`, its tier read from
        its ingest or else its start and its tests from its held stream."""
        recording = _MODULE["board"].recording
        posts = self.drives[name]["posts"]
        starts = {b.get("runId"): b for p, b in posts
                  if p == START and isinstance(b, dict) and b.get("runId")}
        runs = []
        for path, body in posts:
            if path not in RUN_ROUTES or not isinstance(body, dict):
                continue
            run_id = body.get("runId")
            runs.append({
                "tier": body.get("tier") or starts.get(run_id, {}).get("tier"),
                "tests": _held_tests(recording.held_stream(run_id)) if run_id else set()})
        return runs

    def crates_ran(self, name):
        return {_crate(test) for run in self.runs_filed(name) for test in run["tests"]}

    def crates_ran_by_tier(self, name):
        """Each filed run carrying tests, by tier: the crates it ran."""
        by_tier = {}
        for run in self.runs_filed(name):
            if run["tests"]:
                by_tier.setdefault(run["tier"], set()).update(
                    _crate(test) for test in run["tests"])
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
        """A passing full gate that ran the whole workspace once: one filed
        run holding every test of every crate, and nothing beside it."""
        self.assertGatePassed(name, "full")
        with_tests = [run for run in self.runs_filed(name) if run["tests"]]
        self.assertEqual(
            [len(run["tests"]) for run in with_tests], [self.WHOLE_TESTS],
            f"the whole suite ran once, every test of every crate; runs={with_tests!r}; "
            f"{_transcript(self.drives[name])}")
        self.assertEqual(self.crates_ran(name), self.ALL_CRATES)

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
        crates, and each crate to the changed paths it names."""
        units = self.selection(name, field).get("units")
        self.assertIsInstance(units, dict,
                              f"`{field}.units` maps each narrowed suite to its "
                              f"crates; {field}={self.selection(name, field)!r}")
        units = units if isinstance(units, dict) else {}
        for suite, crates in units.items():
            self.assertIsInstance(crates, dict,
                                  f"`{field}.units.{suite}` maps each crate to the "
                                  f"changed paths that led to it; units={units!r}")
        return {suite: {crate: _paths_named(reason) for crate, reason in crates.items()}
                for suite, crates in units.items() if isinstance(crates, dict)}


# ── with no scope map: the graph alone ──────────────────────────────────────

class AScopedRustGateWithNoMapRunsTheCratesItsChangeReachesTest(_RealScopedGate):

    DRIVES = {"nxa": ("nxa-source", None, True),
              "nxc": ("nxc-source", None, True)}

    def test_scope_with_no_scope_map_is_not_refused_and_the_gate_scopes(self):
        for name in self.DRIVES:
            with self.subTest(change=name):
                self.assertGatePassed(name, "scoped")

    def test_a_change_in_a_crate_runs_its_tests_and_its_dependents_tests_only(self):
        self.assertEqual(self.crates_ran("nxa"), {"nxa", "nxb"},
                         f"a change in `nxa` runs `nxa`'s and `nxb`'s tests, "
                         f"never `nxc`'s; runs={self.runs_filed('nxa')!r}; "
                         f"{_transcript(self.drives['nxa'])}")

    def test_a_change_in_a_crate_nothing_depends_on_runs_only_its_own_tests(self):
        self.assertEqual(self.crates_ran("nxc"), {"nxc"},
                         f"a change in `nxc` runs only `nxc`'s tests; "
                         f"runs={self.runs_filed('nxc')!r}; "
                         f"{_transcript(self.drives['nxc'])}")

    def test_every_declared_suite_runs_narrowed_and_the_whole_suite_does_not(self):
        self.assertEqual(self.crates_ran_by_tier("nxa"),
                         {"unit": {"nxa", "nxb"}, "integration": {"nxa", "nxb"}},
                         f"both declared profiles run, each narrowed to the "
                         f"crates the change reaches; runs={self.runs_filed('nxa')!r}; "
                         f"{_transcript(self.drives['nxa'])}")

    def test_the_selection_maps_each_suite_to_its_crates_naming_the_changed_path(self):
        expected = {
            "nxa": {suite: {"nxa": {NXA_SOURCE}, "nxb": {NXA_SOURCE}}
                    for suite in ("unit", "integration")},
            "nxc": {suite: {"nxc": {NXC_SOURCE}} for suite in ("unit", "integration")},
        }
        for name, units in expected.items():
            with self.subTest(change=name):
                self.assertEqual(self.units(name), units)

    def test_the_selection_states_a_scoped_answer_over_the_measured_change(self):
        selection = self.selection("nxa")
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"),
             selection.get("base"), selection.get("changedPaths"),
             selection.get("unmapped")),
            ("scoped", None, "develop", 1, []), f"scopeSelection={selection!r}")


# ── a path no crate owns ────────────────────────────────────────────────────

class AScopedRustGateOverAPathNoCrateOwnsRunsInFullTest(_RealScopedGate):

    DRIVES = {"root-manifest": ("root-manifest", None, True),
              "lockfile": ("lockfile", None, True),
              "readme": ("readme", None, True),
              "readme-ignored": ("readme", IGNORING_README_MAP, True),
              "readme-ignored-beside-nxc": ("readme-and-nxc", IGNORING_README_MAP, True)}

    def assertFellBackNaming(self, name, unmapped, reason="unmapped"):
        self.assertRanInFull(name)
        selection = self.selection(name)
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("unmapped")),
            ("full", reason, unmapped), f"scopeSelection={selection!r}")

    def test_a_change_to_the_workspace_manifest_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("root-manifest", [ROOT_MANIFEST])

    def test_a_change_to_the_lockfile_runs_the_full_gate_naming_only_it(self):
        """The change moves `nxc` to a new version: its manifest, which `nxc`
        owns, and the lockfile, which no crate owns."""
        self.assertFellBackNaming("lockfile", [LOCKFILE])

    def test_a_change_to_a_readme_at_the_root_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("readme", [README])

    def test_a_readme_the_map_ignores_alone_runs_in_full_because_all_was_ignored(self):
        """An all-ignored change runs the full gate, naming nothing, and says
        every path was ignored."""
        self.assertFellBackNaming("readme-ignored", [], reason="all-ignored")

    def test_a_readme_the_map_ignores_beside_a_crate_change_scopes_to_that_crate(self):
        name = "readme-ignored-beside-nxc"
        self.assertGatePassed(name, "scoped")
        self.assertEqual(self.crates_ran_by_tier(name),
                         {"unit": {"nxc"}, "integration": {"nxc"}},
                         f"runs={self.runs_filed(name)!r}; {_transcript(self.drives[name])}")
        self.assertEqual(self.units(name),
                         {suite: {"nxc": {NXC_SOURCE}} for suite in ("unit", "integration")})


# ── a narrowed suite that reaches no test of its kind ───────────────────────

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


class AScopedRustSuiteThatReachesNoTestOfItsKindRunsWholeTest(_RealScopedGate):
    """`nxd` holds a library test and no integration test, and no crate
    depends on it: a change in it narrows `unit` to `nxd`, and leaves
    `integration` no test to run, so `integration` runs whole."""

    DRIVES = {"nxd": ("nxd-source", None, True)}

    def test_the_suite_with_no_test_in_the_reached_crates_runs_whole_and_the_other_narrowed(self):
        self.assertGatePassed("nxd", "scoped")
        runs = sorted((run["tier"], sorted({_crate(t) for t in run["tests"]}),
                       len(run["tests"]))
                      for run in self.runs_filed("nxd") if run["tests"])
        self.assertEqual(
            runs, [("integration", ["nxa", "nxb", "nxc"], 3), ("unit", ["nxd"], 1)],
            f"`unit` runs narrowed to `nxd`'s one test; `integration` runs once, "
            f"whole: every integration test of the workspace; "
            f"runs={self.runs_filed('nxd')!r}; {_transcript(self.drives['nxd'])}")
        self.assertEqual(self.units("nxd").get("unit"), {"nxd": {NXD_SOURCE}},
                         f"scopeSelection={self.selection('nxd')!r}")

    def test_the_envelope_says_the_suite_ran_whole_because_it_reached_no_test(self):
        envelope = self.envelope("nxd")
        why = [(keys, text) for keys, text in _statements(envelope)
               if "integration" in " ".join(keys + (text,))
               and re.search(r"\bno tests?\b", text, re.IGNORECASE)]
        self.assertTrue(
            why, f"the envelope names `integration` as run whole because the "
                 f"crates the change reaches hold no test of its kind; "
                 f"envelope={envelope!r}; {_transcript(self.drives['nxd'])}")


# ── with a scope map: the map's suites, narrowed ────────────────────────────

class AScopedRustGateWithAMapNarrowsTheSuitesItSelectsTest(_RealScopedGate):

    DRIVES = {"nxa": ("nxa-source", SELECTING_MAP, True),
              "full-glob": ("nxa-asset", SELECTING_MAP, True)}

    def test_only_the_selected_suite_runs_narrowed_to_the_crates_the_change_reaches(self):
        self.assertGatePassed("nxa", "scoped")
        self.assertEqual(self.crates_ran_by_tier("nxa"), {"unit": {"nxa", "nxb"}},
                         f"the map selects `unit` alone, narrowed to `nxa` and "
                         f"its dependent; runs={self.runs_filed('nxa')!r}; "
                         f"{_transcript(self.drives['nxa'])}")

    def test_the_selection_maps_only_the_selected_suite_to_its_crates(self):
        self.assertEqual(self.units("nxa"),
                         {"unit": {"nxa": {NXA_SOURCE}, "nxb": {NXA_SOURCE}}})

    def test_a_full_glob_still_wins_over_a_path_a_crate_owns(self):
        self.assertRanInFull("full-glob")
        selection = self.selection("full-glob")
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("full")),
            ("full", "full-glob", ["crates/nxa/assets/**"]), f"scopeSelection={selection!r}")


# ── a gate not asked to scope ───────────────────────────────────────────────

class ARustGateNotAskedToScopeRunsInFullTest(_RealScopedGate):

    DRIVES = {"nxa": ("nxa-source", None, False),
              "nxa-mapped": ("nxa-source", IGNORING_README_MAP, False)}

    def test_it_runs_the_whole_workspace_and_states_no_selection(self):
        for name in self.DRIVES:
            with self.subTest(drive=name):
                self.assertRanInFull(name)
                self.assertNotIn("scopeSelection", self.envelope(name),
                                 f"envelope={self.drives[name]['envelope']!r}")

    def test_with_no_scope_map_it_reads_no_crate_graph_and_states_no_would_scope(self):
        envelope = self.envelope("nxa")
        self.assertNotIn("wouldScope", envelope, f"envelope={envelope!r}")
        self.assertNotIn("wouldScope", self.milestone("nxa"))
        calls = self.drives["nxa"]["cargo_calls"]
        self.assertTrue(calls, "the recording cargo saw the gate's own cargo runs")
        self.assertEqual([call for call in calls if call.split()[:1] == ["metadata"]], [],
                         f"the gate ran no `cargo metadata`; cargo calls={calls!r}")
        self.assertNotIn("wouldScope", self.drives["nxa"]["result"].stderr,
                         f"no notice about a scope it never read; "
                         f"{_transcript(self.drives['nxa'])}")

    def test_with_a_scope_map_it_states_the_crates_scope_would_narrow_each_suite_to(self):
        would = self.selection("nxa-mapped", "wouldScope")
        self.assertEqual((would.get("scope"), would.get("reason")), ("scoped", None),
                         f"wouldScope={would!r}")
        self.assertEqual(self.units("nxa-mapped", "wouldScope"),
                         {suite: {"nxa": {NXA_SOURCE}, "nxb": {NXA_SOURCE}}
                          for suite in ("unit", "integration")})


# ── a workspace whose root is itself a package ──────────────────────────────

class AScopedRustGateOverAWorkspaceWhoseRootIsAPackageTest(_RealScopedGate):
    """The root crate `nxroot` holds only its own sources; `nxuse` depends
    on it and `nxalone` stands alone."""

    FIXTURE = ROOT_PACKAGE_FIXTURE
    ALL_CRATES = ROOT_PACKAGE_CRATES
    WHOLE_TESTS = ROOT_PACKAGE_TESTS
    DRIVES = {"root-source": ("root-source", None, True),
              "root-manifest": ("root-manifest", None, True),
              "lockfile": ("root-package-lockfile", None, True),
              "readme": ("readme", None, True)}

    def assertFellBackNaming(self, name, unmapped):
        self.assertRanInFull(name)
        selection = self.selection(name)
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("unmapped")),
            ("full", "unmapped", unmapped), f"scopeSelection={selection!r}")

    def test_a_change_in_the_root_crates_sources_runs_it_and_its_dependents_only(self):
        self.assertGatePassed("root-source", "scoped")
        self.assertEqual(self.crates_ran_by_tier("root-source"),
                         {"unit": {"nxroot", "nxuse"}, "integration": {"nxroot", "nxuse"}},
                         f"runs={self.runs_filed('root-source')!r}; "
                         f"{_transcript(self.drives['root-source'])}")
        self.assertEqual(self.units("root-source"),
                         {suite: {"nxroot": {ROOT_SOURCE}, "nxuse": {ROOT_SOURCE}}
                          for suite in ("unit", "integration")})

    def test_a_change_to_the_root_manifest_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("root-manifest", [ROOT_MANIFEST])

    def test_a_change_to_the_lockfile_runs_the_full_gate_naming_only_it(self):
        """The change moves `nxalone` to a new version: its manifest, which
        `nxalone` holds, and the lockfile, which no crate holds."""
        self.assertFellBackNaming("lockfile", [LOCKFILE])

    def test_a_readme_beside_the_root_manifest_runs_the_full_gate_naming_it(self):
        self.assertFellBackNaming("readme", [README])


# ── a project with no suite to narrow ───────────────────────────────────────

class AScopedRustGateWithNoTierProfileRunsInFullSayingSoTest(_RealScopedGate):
    """The project declares the gate's `ci` profile and no tier profile, so
    no suite can be narrowed, though the graph places the change."""

    DRIVES = {"nxa": ("nxa-source-no-tiers", None, True)}

    def test_it_runs_in_full_stating_that_no_suite_can_be_narrowed(self):
        envelope = self.envelope("nxa")
        self.assertEqual((envelope.get("verb"), envelope.get("ok"),
                          self.drives["nxa"]["result"].returncode),
                         (GATE_VERB, True, 0), _transcript(self.drives["nxa"]))
        self.assertEqual([len(run["tests"]) for run in self.runs_filed("nxa") if run["tests"]],
                         [self.WHOLE_TESTS],
                         f"the whole suite ran once; runs={self.runs_filed('nxa')!r}")
        selection = self.selection("nxa")
        self.assertEqual(
            (selection.get("scope"), selection.get("reason"), selection.get("unmapped")),
            ("full", "no-narrowable-suite", []), f"scopeSelection={selection!r}")


if __name__ == "__main__":
    unittest.main()
