"""A go client says what a change would select, without running it.

`go-crucible.py scope [--project-dir DIR]` answers the `scopeSelection` a
`pre-merge-gate --scope` over the current change states: the same `scope`,
`reason`, `base`, `changedPaths`, `suites`, `full`, `unmapped` and `units`,
and the same `ranWhole`, decided by the same listing the gate uses (the
tagged `go list`, and `go test -list` for the untagged suite). Reading the
package graph and listing the tests is reading: no `go test` runs a test, no
`go vet` or compile check runs, and the board receives no request at all.
With no `[gate.scope]` table the package graph scopes alone, as it does for
the gate; with one, the map's suites are narrowed.

Where an asked `--scope` gate is refused before it runs -- a module whose
`go.mod` go cannot read, so the package graph cannot be read -- `scope` is
refused too, with the same `error` and `help`, `ok: false`, exit 1.

Everything is real but the board: the real `clients/go-crucible.py` and the
real `go`, over the module committed at `tests/fixtures/go-client/package-graph`
-- `b` imports `a`, `c` stands alone, each with one untagged test and one
test the `integration` build tag adds. Each drive copies the module to /tmp,
commits it on `develop` in a throwaway git repository and commits the change
on a `feature` branch; then it asks `scope`, and runs the real
`pre-merge-gate --scope` over the same project and change. The answer is
compared with the gate's own statement, and neither is pinned. Every `go`
either runs goes through a recording shim that runs the real one. The board
is a recording one. Integration: the real client, go, git and a loopback
board; no fake can prove that the answer reads the graph and the listing the
gate reads.

A missing toolchain FAILS every test here, naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.go.integration.test_a_go_client_says_what_a_change_would_select_without_running_it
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
from tests.client.go_client_harness import (
    go_toolchain_gap,
    make_go_mod_unreadable,
    toolchain_env,
    write_go_shim,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE = REPO_ROOT / "tests" / "fixtures" / "go-client" / "package-graph"
GO_CLIENT = client_script("go-crucible.py")
RUN_TIMEOUT = 600

A_SOURCE = "a/a.go"
C_SOURCE = "c/c.go"
C_INTEGRATION = "c/integration_test.go"
GO_MOD = "go.mod"
README = "README.md"

#: Ambient settings that would steer the client, go or git elsewhere.
_SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
             "CRUCIBLE_BASE", "GO_CRUCIBLE_MODULE_DIR", "GO_CRUCIBLE_PROJECT_DIR",
             "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE", "WORKFLOW_ROLE",
             "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")

#: Everything at the module's top level but its own files is ignored, so the
#: client's configuration and reports are never a changed path.
GITIGNORE = "".join(f"{line}\n" for line in (
    "/*", "!/.gitignore", f"!/{GO_MOD}", "!/go.sum", f"!/{README}",
    "!/a/", "!/b/", "!/c/"))

#: Each change a drive carries: the paths it edits, committed on `feature`,
#: and the paths the module's copy drops before its base commit.
CHANGES = {
    "a-source": {"edit": [A_SOURCE]},
    "go-mod": {"edit": [GO_MOD]},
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

#: A map selecting `untagged` for `a` and `b` and `integration` for `c`.
SELECTING_MAP = (
    "\n[gate.scope]\n"
    'full = ["a/testdata/**"]\n'
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'untagged = ["a/**", "b/**"]\n'
    'integration = ["c/**"]\n')

_MODULE = {}


# ── the toolchain and the module ────────────────────────────────────────────

def _toolchain_gap():
    """What is missing to run these tests, or None."""
    missing = []
    if shutil.which("git") is None:
        missing.append("git (the change is measured with git)")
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
        "GIT_AUTHOR_NAME": "scope-verb-go-fixture",
        "GIT_AUTHOR_EMAIL": "scope-verb-go-fixture@example.invalid",
        "GIT_COMMITTER_NAME": "scope-verb-go-fixture",
        "GIT_COMMITTER_EMAIL": "scope-verb-go-fixture@example.invalid",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": _MODULE["gitconfig"],
    })
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
         *args], cwd=project, env=env, check=True, capture_output=True, text=True)


def _edit(project, name):
    path = Path(project, name)
    path.write_text(path.read_text(encoding="utf-8") + "// changed\n",
                    encoding="utf-8")


def build_module(scenario, change):
    """The fixture module copied to its own scratch directory, committed on
    `develop`, then a `feature` branch carrying `change`."""
    project = os.path.join(_MODULE["scratch"], scenario)
    shutil.copytree(FIXTURE, project)
    Path(project, ".gitignore").write_text(GITIGNORE, encoding="utf-8")
    spec = CHANGES[change]
    for name in spec.get("drop", ()):
        Path(project, name).unlink()
    _git(project, "init", "-q", "-b", "develop")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    for name in spec["edit"]:
        _edit(project, name)
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "change")
    return project


def _go_calls(log):
    """Each `go` invocation the recording shim wrote, as its argv."""
    try:
        lines = Path(log).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    return [json.loads(line)["argv"] for line in lines if line.strip()]


def _client(argv, project, shim_dir, log):
    """The real go client, every `go` it runs recorded to `log`."""
    env = _env()
    env.update({"PATH": shim_dir + os.pathsep + env.get("PATH", ""),
                "GO_SHIM_REAL": _MODULE["go"], "GO_SHIM_CALLS": log})
    return subprocess.run([sys.executable, str(GO_CLIENT), *argv], cwd=project,
                          env=env, capture_output=True, text=True,
                          timeout=RUN_TIMEOUT, check=False)


def drive(scenario, change, table=None, *, unreadable=False):
    """`scope` over a fresh copy of the module carrying `change`, with
    `table` declared when given and `go.mod` made unreadable when asked;
    then the real `pre-merge-gate --scope` over the same project."""
    board = _MODULE["board"]
    project = build_module(scenario, change)
    board.install(project)
    if table is not None:
        config = Path(project, "crucible.toml")
        config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                          + table, encoding="utf-8")
    if unreadable:
        make_go_mod_unreadable(project)
    shim_dir = project + "-bin"
    os.makedirs(shim_dir)
    write_go_shim(shim_dir)
    before = len(board.requests())
    scope = _client([SCOPE_VERB, "--project-dir", project], project, shim_dir,
                    project + "-scope-go-calls.jsonl")
    scope_requests = board.requests()[before:]
    cr = f"scope-verb-go-{scenario}"
    cycle_id = board.file_plan(cr)
    gate = _client([GATE_VERB, "--agent", f"{cr}-agent", "--project-dir", project,
                    "--cycle", str(cycle_id), "--skip-lint", SCOPE_FLAG],
                   project, shim_dir, project + "-gate-go-calls.jsonl")
    return {"scope": scope, "scope_requests": scope_requests, "gate": gate,
            "scope_go_calls": _go_calls(project + "-scope-go-calls.jsonl")}


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-go scope tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="scope-verb-go-")
    _MODULE["scratch"] = scratch
    _MODULE["gitconfig"] = os.path.join(scratch, "gitconfig")
    Path(_MODULE["gitconfig"]).write_text("", encoding="utf-8")
    _MODULE["board"] = GateBoard("scope-verb-go")
    _MODULE["go"] = shutil.which("go")


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


# ── reading a drive ─────────────────────────────────────────────────────────

def _runs_or_checks(argv):
    """Whether a `go` invocation runs a test, a linter or a compile check:
    a `go test` that lists nothing, `go vet`, or `go build`. `go list` and
    `go test -list` read."""
    if argv[:1] == ["test"]:
        return not any(arg == "-list" or arg.startswith("-list=") for arg in argv)
    return argv[:1] in (["vet"], ["build"])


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

    def test_answering_runs_no_go_test_vet_or_build(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertScopeAnswered(name)
                calls = drive_result["scope_go_calls"]
                self.assertEqual([argv for argv in calls if _runs_or_checks(argv)], [],
                                 f"`scope` reads go's graph and test listing and "
                                 f"runs nothing; go calls={calls!r}; "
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
    whose reached packages hold no test of a narrowed suite's kind."""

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
                                        "packages hold no test of a suite's kind")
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
                                 f"gate's own listing; {_both(self.drives[name])}")

    def test_the_answer_reads_the_package_graph(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertScopeAnswered(name)
                calls = drive_result["scope_go_calls"]
                self.assertTrue([argv for argv in calls if argv[:1] == ["list"]],
                                f"`scope` reads the graph with `go list`, as the "
                                f"gate does; go calls={calls!r}; "
                                f"{transcript(drive_result['scope'])}")


# ── with no scope map: the package graph alone ──────────────────────────────

class AGoClientWithNoMapAnswersWhatItsScopedGateSelectsTest(_AnswerBesideTheGate):

    DRIVES = {"a": ("a-source", None, False),
              "c-without-integration": ("c-source-without-its-integration-test",
                                        None, False),
              "go-mod": ("go-mod", None, False)}
    RAN_WHOLE = ("c-without-integration",)


# ── with a scope map: the map's suites, narrowed ────────────────────────────

class AGoClientWithAMapAnswersWhatItsScopedGateSelectsTest(_AnswerBesideTheGate):

    DRIVES = {"a": ("a-source", SELECTING_MAP, False),
              "c-without-integration": ("c-source-without-its-integration-test",
                                        IGNORING_README_MAP, False)}
    RAN_WHOLE = ("c-without-integration",)


# ── a package graph go cannot read ──────────────────────────────────────────

class AGoClientRefusesAnUnreadablePackageGraphAsItsScopedGateDoesTest(_ScopeBesideTheGate):

    DRIVES = {"no-map": ("a-source", None, True),
              "map": ("a-source", IGNORING_README_MAP, True)}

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
