"""A rust client says what a change would select, without running it.

`rust-crucible.py scope [--project-dir DIR]` answers the `scopeSelection` a
`pre-merge-gate --scope` over the current change states: the same `scope`,
`reason`, `base`, `changedPaths`, `suites`, `full`, `unmapped` and `units`,
and the same `ranWhole`, decided by the same `cargo nextest list` the gate
uses. Reading the workspace (`cargo metadata`) and listing its tests (`cargo
nextest list`, which may compile) is reading: no `cargo nextest run`, `cargo
test` or `cargo llvm-cov` runs, no `cargo clippy` or `cargo check`, and the
board receives no request at all. With no `[gate.scope]` table the crate
graph scopes alone, as it does for the gate; with one, the map's suites are
narrowed.

Where an asked `--scope` gate is refused before it runs -- a workspace whose
manifest cargo cannot read, so its crates cannot be read -- `scope` is
refused too, with the same `error` and `help`, `ok: false`, exit 1.

Everything is real but the board: the real `clients/rust-crucible.py`, real
cargo and cargo-nextest (0.9.130 or later), over the workspace committed at
`tests/fixtures/nextest/graph` -- `nxb` depends on `nxa`, `nxc` and `nxd`
stand alone, `nxd` with a library test and no integration test, and
`.config/nextest.toml` declaring the `unit` and `integration` tier profiles.
Each drive copies it to /tmp, lets cargo write its `Cargo.lock` there,
commits it on `develop` in a throwaway git repository and commits the change
on a `feature` branch; then it asks `scope`, and runs the real
`pre-merge-gate --scope` over the same project and change. The answer is
compared with the gate's own statement, and neither is pinned. Every cargo
invocation the client makes itself is recorded by a shim that runs the real
cargo. The board is a recording one. Integration: the real client, cargo,
git and a loopback board; no fake can prove that the answer reads the crate
graph and the test listing the gate reads.

A missing toolchain FAILS every test here, naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.rust.integration.test_a_rust_client_says_what_a_change_would_select_without_running_it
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
from tests.client.a_client_says_what_a_change_would_select_helpers import (
    GATE_VERB,
    SCOPE_FLAG,
    SCOPE_VERB,
    GateBoard,
    any_envelope,
    envelope_of,
    transcript,
)
from tests.client.live_run_harness import scrubbed_env

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "nextest" / "graph"
RUST_CLIENT = client_script("rust-crucible.py")
MIN_NEXTEST = (0, 9, 130)
RUN_TIMEOUT = 900

NXA_SOURCE = "crates/nxa/src/lib.rs"
NXD_SOURCE = "crates/nxd/src/lib.rs"
ROOT_MANIFEST = "Cargo.toml"
LOCKFILE = "Cargo.lock"
README = "README.md"

#: Ambient settings that would steer the client, cargo or nextest elsewhere.
_SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
             "CRUCIBLE_BASE", "RUST_CRUCIBLE_PROJECT_DIR",
             "RUST_CRUCIBLE_COMPOSE_FILE", "NEXTEST_EXPERIMENTAL_LIBTEST_JSON",
             "NEXTEST_PROFILE", "LLVM_PROFILE_FILE", "CARGO_LLVM_COV",
             "RUSTC_WRAPPER", "CARGO_BUILD_TARGET_DIR", "WORKFLOW_CYCLE_ID",
             "WORKFLOW_CYCLE", "WORKFLOW_ROLE", "GIT_DIR", "GIT_WORK_TREE",
             "GIT_INDEX_FILE")

#: Everything at the workspace's top level but its own files is ignored, so
#: the client's configuration, its reports and the build are never a changed
#: path.
GITIGNORE = "".join(f"{line}\n" for line in (
    "/*", "!/.gitignore", f"!/{ROOT_MANIFEST}", f"!/{LOCKFILE}", f"!/{README}",
    "!/.config/", "!/crates/"))

#: Each change a drive carries: the paths it edits, committed on `feature`.
CHANGES = {
    "nxa-source": [NXA_SOURCE],
    # `nxd` holds a library test and no integration test.
    "nxd-source": [NXD_SOURCE],
}

#: A map ignoring the root README, both suites mapped to every crate.
IGNORING_README_MAP = (
    "\n[gate.scope]\n"
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["crates/**"]\n'
    'integration = ["crates/**"]\n')

#: A map selecting `unit` for `nxa` and `nxb` and `integration` for `nxc`.
SELECTING_MAP = (
    "\n[gate.scope]\n"
    'full = ["crates/nxa/assets/**"]\n'
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["crates/nxa/**", "crates/nxb/**"]\n'
    'integration = ["crates/nxc/**"]\n')

#: What a workspace manifest cargo cannot parse ends with.
UNREADABLE_MANIFEST_TAIL = "\n[[[ this is no toml\n"

_MODULE = {}


# ── the toolchain and the workspace ─────────────────────────────────────────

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
    return "; ".join(missing) or None


def _env(project):
    env = scrubbed_env(None, CARGO_TARGET_DIR=os.path.join(project, "target"))
    for key in _SCRUBBED:
        env.pop(key, None)
    return env


def _git(project, *args):
    """git in the throwaway repository, with no global or system
    configuration, no hooks and no signing."""
    env = {k: v for k, v in _env(project).items() if not k.startswith("GIT_")}
    env.update({
        "GIT_AUTHOR_NAME": "scope-verb-rust-fixture",
        "GIT_AUTHOR_EMAIL": "scope-verb-rust-fixture@example.invalid",
        "GIT_COMMITTER_NAME": "scope-verb-rust-fixture",
        "GIT_COMMITTER_EMAIL": "scope-verb-rust-fixture@example.invalid",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": _MODULE["gitconfig"],
    })
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
         *args], cwd=project, env=env, check=True, capture_output=True, text=True)


def build_workspace(scenario, change):
    """The fixture workspace copied to its own scratch directory, committed
    on `develop` with the lockfile cargo writes, then a `feature` branch
    carrying `change`."""
    project = os.path.join(_MODULE["scratch"], scenario)
    shutil.copytree(FIXTURE, project,
                    ignore=shutil.ignore_patterns("target", LOCKFILE))
    Path(project, ".gitignore").write_text(GITIGNORE, encoding="utf-8")
    subprocess.run(["cargo", "generate-lockfile", "--offline"], cwd=project,
                   env=_env(project), check=True, capture_output=True, text=True)
    _git(project, "init", "-q", "-b", "develop")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    for name in CHANGES[change]:
        path = Path(project, name)
        path.write_text(path.read_text(encoding="utf-8") + "// changed\n",
                        encoding="utf-8")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "change")
    return project


def _recording_cargo(shim_dir):
    """A `cargo` in `shim_dir` that writes each invocation the client makes
    itself (not one cargo or its plugins make beneath it) to the file
    `SCOPE_VERB_CARGO_CALLS` names, then runs the real cargo."""
    os.makedirs(shim_dir, exist_ok=True)
    shim = Path(shim_dir, "cargo")
    shim.write_text(
        "#!/bin/sh\n"
        'if [ -z "$SCOPE_VERB_CARGO_NESTED" ]; then\n'
        '  printf "%s\\n" "$*" >> "$SCOPE_VERB_CARGO_CALLS"\n'
        "fi\n"
        "SCOPE_VERB_CARGO_NESTED=1; export SCOPE_VERB_CARGO_NESTED\n"
        f'exec {_MODULE["cargo"]!r} "$@"\n', encoding="utf-8")
    shim.chmod(0o755)


def _cargo_calls(log):
    """The cargo invocations the recording cargo wrote, each its argv."""
    try:
        return [line.split() for line in
                Path(log).read_text(encoding="utf-8").splitlines()]
    except FileNotFoundError:
        return []


def _client(argv, project, shim_dir, log):
    """The real rust client, every cargo it runs itself recorded to `log`."""
    env = _env(project)
    env.update({"PATH": shim_dir + os.pathsep + env.get("PATH", ""),
                "SCOPE_VERB_CARGO_CALLS": log})
    return subprocess.run([sys.executable, str(RUST_CLIENT), *argv], cwd=project,
                          env=env, capture_output=True, text=True,
                          timeout=RUN_TIMEOUT, check=False)


def drive(scenario, change, table=None, *, unreadable=False):
    """`scope` over a fresh copy of the workspace carrying `change`, with
    `table` declared when given and the workspace manifest made unparseable
    in the working tree when asked; then the real `pre-merge-gate --scope`
    over the same project."""
    board = _MODULE["board"]
    project = build_workspace(scenario, change)
    board.install(project)
    if table is not None:
        config = Path(project, "crucible.toml")
        config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                          + table, encoding="utf-8")
    if unreadable:
        manifest = Path(project, ROOT_MANIFEST)
        manifest.write_text(manifest.read_text(encoding="utf-8")
                            + UNREADABLE_MANIFEST_TAIL, encoding="utf-8")
    shim_dir = project + "-bin"
    _recording_cargo(shim_dir)
    before = len(board.requests())
    scope = _client([SCOPE_VERB, "--project-dir", project], project, shim_dir,
                    project + "-scope-cargo-calls.log")
    scope_requests = board.requests()[before:]
    cr = f"scope-verb-rust-{scenario}"
    cycle_id = board.file_plan(cr)
    gate = _client([GATE_VERB, "--agent", f"{cr}-agent", "--project-dir", project,
                    "--cycle", str(cycle_id), "--min-free-g", "0", "--skip-lint",
                    SCOPE_FLAG], project, shim_dir, project + "-gate-cargo-calls.log")
    return {"scope": scope, "scope_requests": scope_requests, "gate": gate,
            "scope_cargo_calls": _cargo_calls(project + "-scope-cargo-calls.log")}


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-toolchain scope tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="scope-verb-rust-")
    _MODULE["scratch"] = scratch
    _MODULE["gitconfig"] = os.path.join(scratch, "gitconfig")
    Path(_MODULE["gitconfig"]).write_text("", encoding="utf-8")
    _MODULE["board"] = GateBoard("scope-verb-rust")
    _MODULE["cargo"] = shutil.which("cargo")


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


# ── reading a drive ─────────────────────────────────────────────────────────

def _runs_or_checks(argv):
    """Whether a cargo invocation runs a test, a coverage run, a linter or a
    check: `cargo test`, `cargo nextest run`, `cargo llvm-cov`, `cargo
    clippy`, `cargo check`. `cargo metadata` and `cargo nextest list` read."""
    return (argv[:1] in (["test"], ["llvm-cov"], ["clippy"], ["check"])
            or argv[:2] == ["nextest", "run"])


def _both(drive_result):
    return (f"scope: {transcript(drive_result['scope'])}; "
            f"gate: {transcript(drive_result['gate'])}")


class _ScopeBesideTheGate(unittest.TestCase):
    """Each drive asks `scope`, then runs the real scoped gate."""

    maxDiff = 8000
    DRIVES = {}

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.drives = {}
        if "gap" in _MODULE or "board" not in _MODULE:
            return
        for name, (change, table, unreadable) in cls.DRIVES.items():
            cls.drives[name] = drive(f"{cls.__name__}-{name}", change, table,
                                     unreadable=unreadable)

    def setUp(self):
        gap = _MODULE.get("gap")
        if gap:
            self.fail(gap)
        if set(self.drives) != set(self.DRIVES):
            self.fail("the module's drives were never made")

    def assertScopeAnswered(self, name):
        """`scope` gave its answer or its refusal: what it ran and sent is
        only read once it did."""
        raise NotImplementedError

    def test_answering_runs_no_test_coverage_lint_or_check(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertScopeAnswered(name)
                calls = drive_result["scope_cargo_calls"]
                self.assertEqual([argv for argv in calls if _runs_or_checks(argv)], [],
                                 f"`scope` reads the crate graph and the test "
                                 f"listing and runs nothing; cargo calls={calls!r}; "
                                 f"{transcript(drive_result['scope'])}")

    def test_answering_sends_the_board_no_request(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertScopeAnswered(name)
                self.assertEqual(drive_result["scope_requests"], [],
                                 f"`scope` files nothing and asks the board "
                                 f"nothing; {transcript(drive_result['scope'])}")


class _AnswerBesideTheGate(_ScopeBesideTheGate):
    """Drives the gate answers with a selection; `RAN_WHOLE` names those
    whose reached crates hold no test of a narrowed suite's kind."""

    RAN_WHOLE = ()

    def answer(self, name):
        result = self.drives[name]["scope"]
        envelope = envelope_of(result.stdout, SCOPE_VERB)
        self.assertIsNotNone(envelope, f"`scope` puts a `{SCOPE_VERB}` envelope "
                                       f"on stdout; {_both(self.drives[name])}")
        envelope = envelope or {}
        self.assertEqual((envelope.get("ok"), result.returncode), (True, 0),
                         f"`scope` answers ok, exit 0; {_both(self.drives[name])}")
        return envelope

    def assertScopeAnswered(self, name):
        self.answer(name)

    def gate_selection(self, name):
        envelope = envelope_of(self.drives[name]["gate"].stdout, GATE_VERB) or {}
        selection = envelope.get("scopeSelection")
        self.assertIsInstance(selection, dict,
                              f"the scoped gate states `scopeSelection`; "
                              f"{_both(self.drives[name])}")
        return selection if isinstance(selection, dict) else {}

    def test_the_answer_is_the_scoped_gates_own_selection(self):
        for name in self.DRIVES:
            with self.subTest(drive=name):
                gate = self.gate_selection(name)
                answer = self.answer(name).get("scopeSelection")
                self.assertEqual(answer, gate,
                                 f"`scope` states exactly the `scopeSelection` the "
                                 f"scoped gate over the same change states, `units` "
                                 f"and `ranWhole` included; {_both(self.drives[name])}")

    def test_a_suite_reaching_no_test_of_its_kind_is_stated_run_whole_as_the_gate_states_it(self):
        self.assertTrue(self.RAN_WHOLE, "the class drives a change whose reached "
                                        "crates hold no test of a suite's kind")
        for name in self.RAN_WHOLE:
            with self.subTest(drive=name):
                gate = self.gate_selection(name).get("ranWhole")
                self.assertIsInstance(gate, dict, f"the gate states `ranWhole`; "
                                                  f"{_both(self.drives[name])}")
                self.assertTrue(gate, f"the gate states a suite run whole; "
                                      f"{_both(self.drives[name])}")
                answer = (self.answer(name).get("scopeSelection") or {}).get("ranWhole")
                self.assertEqual(answer, gate,
                                 f"`scope` states the same `ranWhole`, decided by the "
                                 f"gate's own `cargo nextest list`; "
                                 f"{_both(self.drives[name])}")

    def test_the_answer_reads_the_crate_graph(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertScopeAnswered(name)
                calls = drive_result["scope_cargo_calls"]
                self.assertTrue([argv for argv in calls if argv[:1] == ["metadata"]],
                                f"`scope` reads the crates with `cargo metadata`, as "
                                f"the gate does; cargo calls={calls!r}; "
                                f"{transcript(drive_result['scope'])}")


# ── with no scope map: the crate graph alone ────────────────────────────────

class ARustClientWithNoMapAnswersWhatItsScopedGateSelectsTest(_AnswerBesideTheGate):

    DRIVES = {"nxa": ("nxa-source", None, False),
              "nxd": ("nxd-source", None, False)}
    RAN_WHOLE = ("nxd",)


# ── with a scope map: the map's suites, narrowed ────────────────────────────

class ARustClientWithAMapAnswersWhatItsScopedGateSelectsTest(_AnswerBesideTheGate):

    DRIVES = {"nxa": ("nxa-source", SELECTING_MAP, False),
              "nxd": ("nxd-source", IGNORING_README_MAP, False)}
    RAN_WHOLE = ("nxd",)


# ── a workspace cargo cannot read ───────────────────────────────────────────

class ARustClientRefusesAnUnreadableCrateGraphAsItsScopedGateDoesTest(_ScopeBesideTheGate):

    DRIVES = {"no-map": ("nxa-source", None, True),
              "map": ("nxa-source", IGNORING_README_MAP, True)}

    def assertScopeAnswered(self, name):
        self.assertRefusedAsTheGateIs(self.drives[name])

    def test_scope_is_refused_with_the_scoped_gates_own_error_and_help(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertRefusedAsTheGateIs(drive_result)

    def assertRefusedAsTheGateIs(self, drive_result):
        gate = any_envelope(drive_result["gate"].stdout) or {}
        self.assertEqual((gate.get("ok"), drive_result["gate"].returncode),
                         (False, 1),
                         f"the scoped gate is refused before it runs; "
                         f"{_both(drive_result)}")
        answer = envelope_of(drive_result["scope"].stdout, SCOPE_VERB)
        self.assertIsNotNone(answer, f"`scope` puts a `{SCOPE_VERB}` "
                                     f"envelope on stdout; {_both(drive_result)}")
        answer = answer or {}
        self.assertEqual(
            (answer.get("ok"), drive_result["scope"].returncode,
             answer.get("error"), _unagented(answer.get("help"))),
            (False, 1, gate.get("error"), _unagented(gate.get("help"))),
            f"`scope` is refused with the gate's own error and help; "
            f"{_both(drive_result)}")
        self.assertNotIn("scopeSelection", answer, f"answer={answer!r}")


# The abstract scenarios are no tests of their own: only their drives run.
del _ScopeBesideTheGate, _AnswerBesideTheGate

def _unagented(lines):
    """`lines` with each `--agent <value>` read as `--agent <agentId>`: the
    gate's call gives `--agent` and `scope`'s none, and a line names each
    call's own; the rest word for word."""
    return [re.sub(r"--agent [^\s`,]+", "--agent <agentId>", str(line)) for line in lines or []]


if __name__ == "__main__":
    unittest.main()
