"""A maven client says what a change would select, without running it.

`mvn-crucible.py scope [--project-dir DIR]` answers the `scopeSelection` a
`pre-merge-gate --scope` over the current change states: the same `scope`,
`reason`, `base`, `changedPaths`, `suites`, `full`, `unmapped`, `units` and
`upstream`. Maven decides whether a narrowed suite runs whole only by running
it, so the answer states no `ranWhole`: the comparison leaves the gate's
`ranWhole` out, and the answer carries instead one warning per narrowed
suite, `{code: "ran-whole-undecided", detail}`, its detail naming the suite.
Reading the reactor is reading: no maven lifecycle phase and no surefire or
failsafe goal runs, and the board receives no request at all. With no
`[gate.scope]` table the reactor's graph scopes alone, as it does for the
gate; with one, the map's suites are narrowed.

Where an asked `--scope` gate is refused before it runs -- a module whose
`pom.xml` does not parse, so the reactor's modules cannot be placed --
`scope` is refused too, with the same `error` and `help`, `ok: false`,
exit 1.

Everything is real but the board and docker: the real
`clients/mvn-crucible.py`, real maven and a real JVM, over the reactor
committed at `tests/fixtures/reactor-live-project` -- `b` depends on `a`, `c`
stands alone, each with one surefire test and one failsafe test, the root
`pom.xml` declaring the `unit` and `integration` profiles. Maven runs offline
from the suite's own repository (`.cache/test-suite/m2`, filled by
`scripts/provision-test-caches.sh`), under a HOME of its own. Each drive
copies the reactor to /tmp, commits it on `develop` in a throwaway git
repository and commits the change on a `feature` branch; then it asks
`scope`, and runs the real `pre-merge-gate --scope` over the same project and
change. The answer is compared with the gate's own statement, and neither is
pinned. Every `mvn` either runs goes through a recording shim that runs the
real one. The board is a recording one. Integration: the real client, maven,
git and a loopback board; no fake can prove that the answer reads the
reactor the gate reads.

A missing toolchain or an unprovisioned repository FAILS every test here,
naming what is missing.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.maven.integration.test_a_maven_client_says_what_a_change_would_select_without_running_it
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
FIXTURES = REPO_ROOT / "tests" / "fixtures"
FIXTURE = FIXTURES / "reactor-live-project"
MVN_CLIENT = client_script("mvn-crucible.py")
SUITE_MAVEN_REPO = REPO_ROOT / ".cache" / "test-suite" / "m2"
PROVISION_SCRIPT = "scripts/provision-test-caches.sh"
#: The live fixtures whose provisioning fills the suite's repository with
#: every artifact the reactor pins, each with the stamp its fill writes.
PROVISIONED_BY = (("surefire-live-project", "provision.stamp"),
                  ("failsafe-live-project", "failsafe-provision.stamp"))
RUN_TIMEOUT = 900

A_SOURCE = "a/src/main/java/live/a/A.java"
B_SOURCE = "b/src/main/java/live/b/B.java"
C_SOURCE = "c/src/main/java/live/c/C.java"
C_IT = "c/src/test/java/live/c/CIT.java"
C_POM = "c/pom.xml"
ROOT_POM = "pom.xml"
README = "README.md"

#: The warning an answer carries for each suite it narrows.
RAN_WHOLE_UNDECIDED = "ran-whole-undecided"

#: Every phase of maven's three lifecycles: a call naming one runs the build.
LIFECYCLE_PHASES = frozenset((
    "pre-clean", "clean", "post-clean",
    "validate", "initialize", "generate-sources", "process-sources",
    "generate-resources", "process-resources", "compile", "process-classes",
    "generate-test-sources", "process-test-sources", "generate-test-resources",
    "process-test-resources", "test-compile", "process-test-classes", "test",
    "prepare-package", "package", "pre-integration-test", "integration-test",
    "post-integration-test", "verify", "install", "deploy",
    "pre-site", "site", "post-site", "site-deploy"))

#: Ambient settings that would steer the client, maven or git elsewhere.
_SCRUBBED = ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_URL",
             "CRUCIBLE_BASE", "CRUCIBLE_COVERAGE_PROFILE",
             "MVN_CRUCIBLE_PROJECT_DIR", "MVN_CRUCIBLE_COMPOSE_FILE",
             "MVN_CRUCIBLE_MAVEN_DIR", "MAVEN_OPTS", "MAVEN_ARGS", "MAVEN_CONFIG",
             "JAVA_TOOL_OPTIONS", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE",
             "WORKFLOW_ROLE", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE")

#: Everything at the reactor's top level but its own files is ignored, and so
#: is every build directory, so the client's configuration, its reports and
#: the build are never a changed path.
GITIGNORE = "".join(f"{line}\n" for line in (
    "/*", "!/.gitignore", f"!/{ROOT_POM}", f"!/{README}", "!/a/", "!/b/", "!/c/",
    "target/"))

#: Each change a drive carries: the paths it edits, committed on `feature`,
#: and the paths the reactor's copy drops before its base commit.
CHANGES = {
    "a-source": {"edit": [A_SOURCE]},
    # `b` depends on `a`: a narrowed run builds and tests `a` too.
    "b-source": {"edit": [B_SOURCE]},
    # `c` keeps its surefire test and holds no failsafe test.
    "c-source-without-its-it": {"edit": [C_SOURCE], "drop": [C_IT]},
}

#: A map selecting `unit` for `a` and `b` and `integration` for `c`.
SELECTING_MAP = (
    "\n[gate.scope]\n"
    'full = ["a/assets/**"]\n'
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["a/**", "b/**"]\n'
    'integration = ["c/**"]\n')

#: A map ignoring the root README, both suites mapped to every module.
IGNORING_README_MAP = (
    "\n[gate.scope]\n"
    f"ignore = {json.dumps([README])}\n"
    "\n[gate.scope.suites]\n"
    'unit = ["a/**", "b/**", "c/**"]\n'
    'integration = ["a/**", "b/**", "c/**"]\n')

#: What a module's `pom.xml` reads as once it no longer parses.
UNPARSEABLE_POM = "<project>\n  <artifactId>c\n"

_MVN_SHIM = r'''
import json, os, sys
calls = os.environ.get("SCOPE_VERB_MVN_CALLS")
if calls:
    with open(calls, "a", encoding="utf-8") as handle:
        handle.write(json.dumps({"argv": sys.argv[1:]}) + "\n")
real = os.environ["SCOPE_VERB_MVN_REAL"]
os.execv(real, [real] + sys.argv[1:])
'''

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
        ("git", "the change is measured with git"),
        ("mvn", "the client runs real maven"),
        ("java", "surefire and failsafe fork a JVM"))
        if shutil.which(tool) is None]
    if missing:
        return "; ".join(missing)
    with tempfile.TemporaryDirectory(prefix="scope-verb-mvn-version-") as home:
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
    env["SCOPE_VERB_MVN_REAL"] = _MODULE["mvn"]
    return _maven_env(_MODULE["home"], env)


def _git(project, *args):
    """git in the throwaway repository, with no global or system
    configuration, no hooks and no signing."""
    env = {k: v for k, v in _env().items() if not k.startswith("GIT_")}
    env.update({
        "GIT_AUTHOR_NAME": "scope-verb-mvn-fixture",
        "GIT_AUTHOR_EMAIL": "scope-verb-mvn-fixture@example.invalid",
        "GIT_COMMITTER_NAME": "scope-verb-mvn-fixture",
        "GIT_COMMITTER_EMAIL": "scope-verb-mvn-fixture@example.invalid",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": _MODULE["gitconfig"],
    })
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
         *args], cwd=project, env=env, check=True, capture_output=True, text=True)


# ── the reactor and its change ──────────────────────────────────────────────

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
    _git(project, "init", "-q", "-b", "develop")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "base")
    _git(project, "checkout", "-q", "-b", "feature")
    for name in spec["edit"]:
        path = Path(project, name)
        path.write_text(path.read_text(encoding="utf-8") + "// changed\n",
                        encoding="utf-8")
    _git(project, "add", "-A")
    _git(project, "commit", "-q", "-m", "change")
    return project


def _mvn_calls(log):
    """Each `mvn` invocation the recording shim wrote, as its argv."""
    try:
        lines = Path(log).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    return [json.loads(line)["argv"] for line in lines if line.strip()]


def _client(argv, project, log):
    """The real maven client, every `mvn` it runs recorded to `log`."""
    env = _env()
    env["SCOPE_VERB_MVN_CALLS"] = log
    return subprocess.run([sys.executable, str(MVN_CLIENT), *argv], cwd=project,
                          env=env, capture_output=True, text=True,
                          timeout=RUN_TIMEOUT, check=False)


def drive(scenario, change, table=None, *, unreadable=False):
    """`scope` over a fresh reactor carrying `change`, with `table`
    declared when given and `c`'s `pom.xml` made unparseable in the working
    tree when asked; then the real `pre-merge-gate --scope` over the same
    project."""
    board = _MODULE["board"]
    project = build_reactor(scenario, change)
    board.install(project)
    if table is not None:
        config = Path(project, "crucible.toml")
        config.write_text(config.read_text(encoding="utf-8").rstrip("\n") + "\n"
                          + table, encoding="utf-8")
    if unreadable:
        Path(project, C_POM).write_text(UNPARSEABLE_POM, encoding="utf-8")
    before = len(board.requests())
    scope = _client([SCOPE_VERB, "--project-dir", project], project,
                    project + "-scope-mvn-calls.jsonl")
    scope_requests = board.requests()[before:]
    cr = f"scope-verb-mvn-{scenario}"
    cycle_id = board.file_plan(cr)
    gate = _client([GATE_VERB, "--agent", f"{cr}-agent", "--project-dir", project,
                    "--cycle", str(cycle_id), "--skip-lint", SCOPE_FLAG],
                   project, project + "-gate-mvn-calls.jsonl")
    return {"scope": scope, "scope_requests": scope_requests, "gate": gate,
            "scope_mvn_calls": _mvn_calls(project + "-scope-mvn-calls.jsonl"),
            "gate_mvn_calls": _mvn_calls(project + "-gate-mvn-calls.jsonl")}


def setUpModule():
    gap = _toolchain_gap()
    if gap:
        _MODULE["gap"] = f"the real-maven scope tests need: {gap}"
        return
    scratch = tempfile.mkdtemp(prefix="scope-verb-mvn-")
    _MODULE["scratch"] = scratch
    _MODULE["gitconfig"] = os.path.join(scratch, "gitconfig")
    Path(_MODULE["gitconfig"]).write_text("", encoding="utf-8")
    _MODULE["home"] = os.path.join(scratch, "home")
    os.makedirs(_MODULE["home"])
    _MODULE["mvn"] = shutil.which("mvn")
    # The project declares no compose file: the gate's compose steps meet a
    # docker that answers success and starts nothing. Every `mvn` is the
    # recording shim.
    _MODULE["bin"] = os.path.join(scratch, "bin")
    os.makedirs(_MODULE["bin"])
    docker = Path(_MODULE["bin"], "docker")
    docker.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    docker.chmod(0o755)
    shim = Path(_MODULE["bin"], "mvn")
    shim.write_text("#!" + sys.executable + "\n" + _MVN_SHIM, encoding="utf-8")
    shim.chmod(0o755)
    _MODULE["board"] = GateBoard("scope-verb-mvn")


def tearDownModule():
    board = _MODULE.pop("board", None)
    if board is not None:
        board.close()
    scratch = _MODULE.pop("scratch", None)
    if scratch:
        shutil.rmtree(scratch, ignore_errors=True)


# ── reading a drive ─────────────────────────────────────────────────────────

def _builds(argv):
    """Whether an `mvn` invocation runs a lifecycle phase or a surefire or
    failsafe goal."""
    return any(arg in LIFECYCLE_PHASES or "surefire" in arg or "failsafe" in arg
               for arg in argv)


def _names(detail, suite):
    """Whether `detail` names `suite` as a word of its own."""
    return re.search(rf"(?<![\w-]){re.escape(suite)}(?![\w-])", detail or "") is not None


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

    def assertTheRecordShowsABuild(self, name):
        """The recording mvn records a build where one ran, so an empty
        record for `scope` means none ran."""
        raise NotImplementedError

    def test_answering_runs_no_maven_phase_or_test_goal(self):
        for name, drive_result in self.drives.items():
            with self.subTest(drive=name):
                self.assertScopeAnswered(name)
                self.assertTheRecordShowsABuild(name)
                calls = drive_result["scope_mvn_calls"]
                self.assertEqual([argv for argv in calls if _builds(argv)], [],
                                 f"`scope` reads the reactor and runs no build; "
                                 f"mvn calls={calls!r}; "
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
    where the gate ran a narrowed suite whole."""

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

    def assertTheRecordShowsABuild(self, name):
        calls = self.drives[name]["gate_mvn_calls"]
        self.assertTrue([argv for argv in calls if _builds(argv)],
                        f"the recording mvn records the build the gate ran; "
                        f"mvn calls={calls!r}; {transcript(self.drives[name]['gate'])}")

    def gate_selection(self, name):
        envelope = envelope_of(self.drives[name]["gate"].stdout, GATE_VERB) or {}
        selection = envelope.get("scopeSelection")
        self.assertIsInstance(selection, dict,
                              f"the scoped gate states `scopeSelection`; "
                              f"{_both(self.drives[name])}")
        return selection if isinstance(selection, dict) else {}

    def narrowed(self, name):
        """The suites the gate narrowed: the keys of its `units`."""
        units = self.gate_selection(name).get("units")
        self.assertIsInstance(units, dict, f"the gate states `units`; "
                                           f"{_both(self.drives[name])}")
        return sorted(units) if isinstance(units, dict) else []

    def test_the_answer_is_the_scoped_gates_own_selection_but_ran_whole(self):
        for name in self.DRIVES:
            with self.subTest(drive=name):
                gate = {field: value for field, value in self.gate_selection(name).items()
                        if field != "ranWhole"}
                answer = self.answer(name).get("scopeSelection")
                self.assertEqual(answer, gate,
                                 f"`scope` states the `scopeSelection` the scoped "
                                 f"gate over the same change states, `units` and "
                                 f"`upstream` included, `ranWhole` left out; "
                                 f"{_both(self.drives[name])}")

    def test_the_answer_states_no_ran_whole_where_the_gate_ran_a_suite_whole(self):
        self.assertTrue(self.RAN_WHOLE, "the class drives a change whose narrowed "
                                        "suite the gate ran whole")
        for name in self.RAN_WHOLE:
            with self.subTest(drive=name):
                self.assertTrue(self.gate_selection(name).get("ranWhole"),
                                f"the gate states a suite run whole; "
                                f"{_both(self.drives[name])}")
                answer = self.answer(name).get("scopeSelection") or {}
                self.assertNotIn("ranWhole", answer,
                                 f"maven decides `ranWhole` only by running the "
                                 f"suite; answer={answer!r}")

    def test_each_narrowed_suite_has_one_ran_whole_undecided_warning_naming_it(self):
        for name in self.DRIVES:
            with self.subTest(drive=name):
                narrowed = self.narrowed(name)
                self.assertTrue(narrowed, f"the gate narrowed a suite; "
                                          f"{_both(self.drives[name])}")
                warnings = [w for w in self.answer(name).get("warnings") or []
                            if isinstance(w, dict) and w.get("code") == RAN_WHOLE_UNDECIDED]
                self.assertEqual(len(warnings), len(narrowed),
                                 f"one `{RAN_WHOLE_UNDECIDED}` warning per narrowed "
                                 f"suite {narrowed!r}; warnings={warnings!r}")
                for suite in narrowed:
                    self.assertTrue(
                        [w for w in warnings if _names(w.get("detail"), suite)],
                        f"a `{RAN_WHOLE_UNDECIDED}` warning's detail names "
                        f"`{suite}`; warnings={warnings!r}")

# ── with no scope map: the reactor's graph alone ────────────────────────────

class AMavenClientWithNoMapAnswersWhatItsScopedGateSelectsTest(_AnswerBesideTheGate):

    DRIVES = {"b": ("b-source", None, False),
              "c-without-it": ("c-source-without-its-it", None, False)}
    RAN_WHOLE = ("c-without-it",)

    def test_the_answer_names_the_modules_a_narrowed_run_builds_upstream(self):
        self.assertTrue(self.gate_selection("b").get("upstream"),
                        f"the gate names `b`'s upstream; {_both(self.drives['b'])}")
        answer = self.answer("b").get("scopeSelection") or {}
        self.assertEqual(answer.get("upstream"),
                         self.gate_selection("b").get("upstream"),
                         f"`scope` names the gate's `upstream`; "
                         f"{_both(self.drives['b'])}")


# ── with a scope map: the map's suites, narrowed ────────────────────────────

class AMavenClientWithAMapAnswersWhatItsScopedGateSelectsTest(_AnswerBesideTheGate):

    DRIVES = {"a": ("a-source", SELECTING_MAP, False),
              "c-without-it": ("c-source-without-its-it", IGNORING_README_MAP, False)}
    RAN_WHOLE = ("c-without-it",)


# ── a reactor whose modules cannot be placed ────────────────────────────────

class AMavenClientRefusesAnUnreadableReactorAsItsScopedGateDoesTest(_ScopeBesideTheGate):

    DRIVES = {"no-map": ("a-source", None, True),
              "map": ("a-source", IGNORING_README_MAP, True)}

    def assertScopeAnswered(self, name):
        self.assertRefusedAsTheGateIs(self.drives[name])

    def assertTheRecordShowsABuild(self, name):
        """A refused gate builds nothing: the answering drives prove the
        record."""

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
