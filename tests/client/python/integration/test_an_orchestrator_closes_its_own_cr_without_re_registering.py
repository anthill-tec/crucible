"""An orchestrator closes its own CR without ever re-registering.

The orchestrator registers once, at the start of its session, and stays
registered until it shuts down. In every CR it drives the same sequence
through its client:

  1. `register --role ORCHESTRATOR`;
  2. `plan-file` with one cycle;
  3. `cycle-activate`;
  4. `pre-merge-gate --cycle <id>`: the gate opens its identity with a
     heartbeat that carries the cycle, so the board binds the orchestrator to
     that cycle; the orchestrator registered first, so the gate's closing
     bracket leaves its registration (and the binding) in place;
  5. `cycle-done`;
  6. `cr-close --cr <cr> --commit <sha>`: the plan is closed, then the
     `cr-merged` milestone is posted under the orchestrator's own id.

Finishing the cycle frees the orchestrator's binding to it, so the
`cr-merged` post is not refused as a stale binding: `cr-close` reads
`ok: true`, exits 0 and carries no `cr-merged-not-recorded` warning; the plan
is closed with the merge commit (read back through the client's `landings`);
exactly one `cr-merged` milestone carrying that commit is stored (read back
from the board's milestones read); the orchestrator is still registered; and
at no point did anything unregister it or register it a second time.

Every step is the REAL `python-crucible.py` as an OS subprocess, against a
REAL scratch board (`tests/client/real_board.py`: `bun run src/server.ts` from
this checkout over a throwaway store), behind its `RecordingProxy`, so every
request the client sent, and the board's answer to it, is read back off the
proxy's log. The gate runs the scratch project's own one-test unittest suite
with the repo's interpreter.

The fixture CR label is synthetic and lowercase.

Invocation:
    python3 -m unittest tests.client.python.integration.test_an_orchestrator_closes_its_own_cr_without_re_registering -v
"""

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client import client_script
from tests.client.live_run_harness import load_toon, scrubbed_env
from tests.client.real_board import RealBoard
from tests.client.the_gate_records_its_outcome_and_a_red_gate_stops_the_close_helpers import (
    _git_commit_fixture,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
PYTHON_CLIENT = client_script("python-crucible.py")
REAL_VENV_PYTHON = REPO_ROOT / ".venv" / "bin" / "python"
TOON = load_toon()
TIMEOUT = 180

ORCHESTRATOR = "own-close-orchestrator"
CR = "own-close-e2e"
NOT_RECORDED_CODE = "cr-merged-not-recorded"

REGISTER_PATH = "/api/v2/agents/register"
UNREGISTER_PATH = "/api/v2/agents/unregister"
HEARTBEAT_PATH = "/api/v2/agents/heartbeat"
MILESTONES_PATH = "/api/v2/milestones"

# Keys that would let the shell running this suite decide who the client is,
# which project it files to, or how it measures coverage.
_SCRUBBED = ("PY_CRUCIBLE_PYTHON", "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY",
             "PYTHON_CRUCIBLE_PROJECT_DIR", "CRUCIBLE_STREAM",
             "COVERAGE_RCFILE", "COVERAGE_FILE", "COVERAGE_PROCESS_START",
             "COVERAGE_PROCESS_CONFIG", "COVERAGE_CORE")

_PACKAGE_SOURCE = "def double(amount):\n    return amount * 2\n"

_SUITE_SOURCE = """\
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from tiny import double  # noqa: E402


class DoubleTest(unittest.TestCase):
    def test_double_of_two_is_four(self):
        self.assertEqual(double(2), 4)
"""


def _envelope(stdout):
    try:
        decoded = TOON.decode(stdout or "")
    except ValueError:
        return None
    return decoded.get("axi") if isinstance(decoded, dict) else None


def _diagnostics(result):
    return (f"exit={result.returncode} stdout={result.stdout!r} "
            f"stderr={(result.stderr or '')[-2500:]!r}")


class AnOrchestratorClosesItsOwnCrWithoutReRegisteringTest(unittest.TestCase):
    """One board, one project and one orchestrator sequence for the class;
    each test reads one outcome of that sequence."""

    maxDiff = None

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise AssertionError("this test boots the real board with `bun`")
        if not REAL_VENV_PYTHON.exists():
            raise AssertionError(f"the gate runs the suite with {REAL_VENV_PYTHON}")
        cls.board = RealBoard(bun, "orchestrator-own-close-e2e", proxy=True)
        cls.addClassCleanup(cls.board.close)
        proxy = cls.board.proxy
        if proxy is None:
            raise AssertionError("the board was booted with its recording proxy")
        cls.proxy = proxy
        cls.project = tempfile.mkdtemp(prefix="orchestrator-own-close-")
        cls.addClassCleanup(shutil.rmtree, cls.project, ignore_errors=True)
        root = Path(cls.project)
        (root / "tiny").mkdir()
        (root / "tiny" / "__init__.py").write_text(_PACKAGE_SOURCE, encoding="utf-8")
        (root / "tests").mkdir()
        (root / "tests" / "__init__.py").write_text("", encoding="utf-8")
        (root / "tests" / "test_tiny.py").write_text(_SUITE_SOURCE, encoding="utf-8")
        cls.board.install(cls.project)
        cls.sha = _git_commit_fixture(cls.project)
        cls.steps = {}
        cls._run_the_sequence()

    # ── the orchestrator's sequence, through the real client ─────────────────

    @classmethod
    def _drive(cls, *argv):
        env = scrubbed_env(None)
        for key in _SCRUBBED:
            env.pop(key, None)
        cmd = [sys.executable, str(PYTHON_CLIENT), *argv,
               "--project-dir", cls.project]
        return subprocess.run(cmd, cwd=cls.project, env=env, capture_output=True,
                              text=True, timeout=TIMEOUT, check=False)

    @classmethod
    def _cycle_id(cls):
        read = cls.board.http(f"/api/v2/projects/{cls.board.key}/plans")
        plans = [p for p in read.get("plans") or [] if p.get("cr") == CR]
        if len(plans) != 1 or len(plans[0].get("cycles") or []) != 1:
            return None, None
        return plans[0].get("planId"), plans[0]["cycles"][0].get("id")

    @classmethod
    def _run_the_sequence(cls):
        steps = cls.steps
        steps["register"] = cls._drive("register", "--agent", ORCHESTRATOR,
                                       "--role", "ORCHESTRATOR")
        steps["plan-file"] = cls._drive("plan-file", "--agent", ORCHESTRATOR,
                                        "--cr", CR, "--cycle", "gate",
                                        "--cycle-kind", "verify")
        cls.plan_id, cls.cycle_id = cls._cycle_id()
        if cls.cycle_id is None:
            return
        steps["cycle-activate"] = cls._drive("cycle-activate", str(cls.cycle_id),
                                             "--agent", ORCHESTRATOR)
        cls.gate_from = cls.proxy.count()
        steps["pre-merge-gate"] = cls._drive(
            "pre-merge-gate", "--agent", ORCHESTRATOR, "--cycle", str(cls.cycle_id),
            "--python", str(REAL_VENV_PYTHON), "--cov-source", "tiny",
            "--reports", "reports")
        cls.gate_to = cls.proxy.count()
        steps["cycle-done"] = cls._drive("cycle-done", str(cls.cycle_id),
                                         "--agent", ORCHESTRATOR)
        cls.close_from = cls.proxy.count()
        steps["cr-close"] = cls._drive("cr-close", "--agent", ORCHESTRATOR,
                                       "--cr", CR, "--commit", cls.sha)
        cls.close_to = cls.proxy.count()
        steps["landings"] = cls._drive("landings")

    # ── readers ─────────────────────────────────────────────────────────────

    def _step(self, name):
        result = self.steps.get(name)
        self.assertIsNotNone(
            result, f"the sequence never reached {name!r}; "
                    f"steps run: {sorted(self.steps)!r}; "
                    f"{ {k: _diagnostics(v) for k, v in self.steps.items()}!r}")
        assert result is not None
        return result

    def _assert_step_succeeded(self, name):
        result = self._step(name)
        envelope = _envelope(result.stdout) or {}
        self.assertEqual(result.returncode, 0,
                         f"{name} must exit 0; {_diagnostics(result)}")
        self.assertIs(envelope.get("ok"), True,
                      f"{name} must read ok: true; {_diagnostics(result)}")
        return envelope

    def _assert_the_sequence_ran_up_to_the_close(self):
        for name in ("register", "plan-file", "cycle-activate",
                     "pre-merge-gate", "cycle-done"):
            self._assert_step_succeeded(name)

    def _close_records(self):
        return self.proxy.since(self.close_from)[: self.close_to - self.close_from]

    def _cr_merged_milestones(self):
        read = self.board.http(
            f"/api/v2/projects/{self.board.key}/milestones?type=cr-merged")
        self.assertIs(read.get("ok"), True, f"the milestones read failed: {read!r}")
        return [m for m in read.get("milestones") or [] if m.get("label") == CR]

    # ── the fixture really bound the orchestrator to the cycle ──────────────

    def test_the_gate_bound_the_orchestrator_to_the_active_cycle(self):
        self._assert_the_sequence_ran_up_to_the_close()
        gate = self.proxy.since(self.gate_from)[: self.gate_to - self.gate_from]
        bound = [r for r in gate
                 if r["method"] == "POST" and r["path"] == HEARTBEAT_PATH
                 and isinstance(r.get("body"), dict)
                 and r["body"].get("agentId") == ORCHESTRATOR
                 and str(r["body"].get("cycleId")) == str(self.cycle_id)]
        self.assertEqual(
            len(bound), 1,
            f"the gate opens its identity with exactly one heartbeat carrying the "
            f"cycle; gate requests: {[(r['method'], r['path']) for r in gate]!r}")
        self.assertEqual(bound[0].get("status"), 200,
                         f"the board accepted the binding heartbeat; got {bound[0]!r}")
        gate_unregisters = [r for r in gate if r["path"] == UNREGISTER_PATH]
        self.assertEqual(
            gate_unregisters, [],
            "the orchestrator registered before the gate, so the gate's bracket "
            f"leaves its registration in place; got {gate_unregisters!r}")

    # ── the close ───────────────────────────────────────────────────────────

    def test_cr_close_reads_ok_and_exits_zero_with_no_unrecorded_warning(self):
        self._assert_the_sequence_ran_up_to_the_close()
        result = self._step("cr-close")
        envelope = self._assert_step_succeeded("cr-close")
        codes = [w.get("code") for w in envelope.get("warnings") or []
                 if isinstance(w, dict)]
        self.assertNotIn(NOT_RECORDED_CODE, codes,
                         f"the cr-merged milestone was recorded; {_diagnostics(result)}")
        self.assertEqual(str(envelope.get("cr")), CR,
                         f"the close names the CR it closed; {_diagnostics(result)}")
        self.assertEqual(envelope.get("commit"), self.sha,
                         f"the close names the merge commit; {_diagnostics(result)}")

    def test_the_cr_merged_post_was_answered_as_stored_by_the_board(self):
        self._assert_the_sequence_ran_up_to_the_close()
        posts = [r for r in self._close_records()
                 if r["method"] == "POST" and r["path"] == MILESTONES_PATH
                 and isinstance(r.get("body"), dict)
                 and r["body"].get("type") == "cr-merged"]
        self.assertEqual(len(posts), 1,
                         f"cr-close posts the cr-merged milestone exactly once; "
                         f"got {posts!r}")
        self.assertIn(posts[0].get("status"), (200, 201),
                      f"the board stores the post rather than refusing it; "
                      f"got status={posts[0].get('status')!r} "
                      f"answer={posts[0].get('answer')!r}")
        self.assertEqual(posts[0]["body"].get("agentId"), ORCHESTRATOR,
                         f"the orchestrator posts its own marker; got {posts[0]!r}")

    def test_exactly_one_cr_merged_milestone_carrying_the_commit_is_stored(self):
        self._assert_the_sequence_ran_up_to_the_close()
        stored = self._cr_merged_milestones()
        self.assertEqual(len(stored), 1,
                         f"exactly one cr-merged milestone for the CR; got {stored!r}; "
                         f"{_diagnostics(self._step('cr-close'))}")
        self.assertEqual(stored[0].get("commit"), self.sha,
                         f"the milestone carries the merge commit; got {stored[0]!r}")

    def test_the_plan_is_closed_with_the_merge_commit_as_landings_reads_it(self):
        self._assert_the_sequence_ran_up_to_the_close()
        envelope = self._assert_step_succeeded("landings")
        rows = [r for r in envelope.get("landings") or []
                if isinstance(r, dict) and r.get("cr") == CR]
        self.assertEqual(rows, [{"cr": CR, "mergeCommit": self.sha}],
                         f"the closed plan records the merge commit; "
                         f"{_diagnostics(self._step('landings'))}")

    # ── no unregister, ever ─────────────────────────────────────────────────

    def test_no_unregister_and_no_second_register_was_ever_sent(self):
        self._assert_the_sequence_ran_up_to_the_close()
        requests = self.proxy.requests
        self.assertNotIn(("POST", UNREGISTER_PATH), requests,
                         f"the sequence never unregisters the orchestrator; "
                         f"requests: {requests!r}")
        registers = [p for m, p in requests if m == "POST" and p == REGISTER_PATH]
        self.assertEqual(len(registers), 1,
                         f"the orchestrator registers exactly once, at the start; "
                         f"requests: {requests!r}")

    def test_the_orchestrator_is_still_registered_after_the_close(self):
        self._assert_the_sequence_ran_up_to_the_close()
        read = self.board.http(f"/api/v2/agents?project={self.board.key}")
        listed = [a for a in read.get("agents") or []
                  if a.get("agentId") == ORCHESTRATOR]
        self.assertEqual(len(listed), 1,
                         f"the orchestrator is still registered once; got {read!r}")
        self.assertEqual(listed[0].get("role"), "ORCHESTRATOR",
                         f"its role is unchanged; got {listed[0]!r}")


if __name__ == "__main__":
    unittest.main()
