"""`plan-file` names the CR that holds the lane, against a real board.

One lane holds one open CR. With CR A's plan open in a Solo project, the
python client's `plan-file` for CR B is refused by the board itself (409
`in-flight`), and the client's envelope names A, A's plan id and the lane
(JSON null: the Solo lane), with the board's `help[]` naming how to free it;
`cr` stays B. The board still holds exactly one open plan, A's.

No fake can prove it: the guard, the plan id it names and the lane it
normalises are the server's, and only a real store can show that nothing was
filed. The board is `RealBoard` (`tests/client/real_board.py`): this repo's
own server on a free port over a `mkdtemp` store.

Invocation:
    python3 -m unittest tests.client.python.integration.test_plan_file_names_the_cr_holding_the_lane
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    declare_and_require_board,
)
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    CLIENT_FILES,
    CLIENTS_DIR,
    ENV_KEYS,
    REPO_ROOT,
    VERB,
    _http,
    _load_module_by_path,
)
from tests.client.real_board import RealBoard


class PlanFileForASecondCrOnARealBoardTest(unittest.TestCase):
    """A Solo project with CR A's plan open; the python client files CR B."""

    ORCHESTRATOR = "lane-holder-e2e-orchestrator"
    HOLDER = "CR-LANE-E2E-HOLDER"
    SECOND = "CR-LANE-E2E-SECOND"
    WAVE = "3"

    @classmethod
    def setUpClass(cls):
        cls._tmpdir = tempfile.mkdtemp(prefix="plan-file-lane-e2e-")
        cls._board = None
        bun = shutil.which("bun")
        if bun is None:
            raise unittest.SkipTest(
                "the lane guard is the real server's: without `bun` there is "
                "no board to refuse the plan. A missing toolchain, not a "
                "passing assertion.")
        cls._board = RealBoard(bun, "plan-file-lane-e2e")
        cls.base = cls._board.base
        cls.key = cls._board.key
        try:
            registered = _http(cls.base, "/api/v2/agents/register",
                               {"projectKey": cls.key, "agentId": cls.ORCHESTRATOR,
                                "role": "ORCHESTRATOR"})
            assert registered.get("ok"), f"orchestrator registration failed: {registered!r}"
            cls.project_dir = os.path.join(cls._tmpdir, "project")
            os.makedirs(cls.project_dir)
            Path(cls.project_dir, ".env").write_text(f"CRUCIBLE_PROJECT_KEY={cls.key}\n")
            cls.toon = _load_module_by_path(CLIENTS_DIR / "toon.py",
                                            "plan_file_lane_e2e_toon")
        except BaseException:
            # `tearDownClass` does not run when `setUpClass` raises: stop the
            # booted board here so it never outlives the suite.
            cls._stop_server()
            raise

    @classmethod
    def tearDownClass(cls):
        cls._stop_server()
        shutil.rmtree(cls._tmpdir, ignore_errors=True)

    @classmethod
    def _stop_server(cls):
        board = getattr(cls, "_board", None)
        if board is None:
            return
        cls._board = None
        board.close()

    def _file_plan(self, cr):
        """The python client's `plan-file` for `cr` -> (exit code, envelope)."""
        declare_and_require_board(self.project_dir, self.base, "python-crucible.py")
        env = {k: v for k, v in os.environ.items() if k not in ENV_KEYS}
        run = subprocess.run(
            [sys.executable, str(CLIENT_FILES["python"]), VERB,
             "--cr", cr, "--title", f"{cr} under test", "--wave", self.WAVE,
             "--cycle", "red-green", "--cycle-kind", "red-green",
             "--agent", self.ORCHESTRATOR, "--project-dir", self.project_dir],
            cwd=str(REPO_ROOT), env=env, capture_output=True, text=True,
            timeout=120)
        decoded = self.toon.decode(run.stdout)
        self.assertIn("axi", decoded,
                      f"plan-file answers with a TOON-AXI envelope; got "
                      f"stdout={run.stdout!r} stderr={run.stderr!r}")
        return run.returncode, decoded["axi"]

    def _plans(self):
        listed = _http(self.base, f"/api/v2/projects/{self.key}/plans")
        self.assertTrue(listed.get("ok"), f"plans read failed: {listed!r}")
        return listed.get("plans") or []

    def test_a_second_crs_plan_file_names_the_holder_and_files_nothing(self):
        held_code, held = self._file_plan(self.HOLDER)
        self.assertEqual((held_code, held.get("ok")), (0, True),
                         f"the holder's plan must file before the lane can be "
                         f"held; got {held!r}")
        holder_plan_id = held.get("planId")

        code, axi = self._file_plan(self.SECOND)

        self.assertNotEqual(code, 0, f"a refused plan-file exits non-zero; got {axi!r}")
        self.assertIs(axi.get("ok"), False, f"got {axi!r}")
        self.assertEqual(axi.get("openCr"), self.HOLDER,
                         f"the envelope names the CR holding the lane; got {axi!r}")
        self.assertEqual(axi.get("openPlanId"), holder_plan_id,
                         f"the envelope names the holder's own plan id; got {axi!r}")
        self.assertIn("lane", axi,
                      f"the Solo lane rides the envelope as null; got {axi!r}")
        self.assertIsNone(axi["lane"], f"got {axi!r}")
        self.assertEqual(axi.get("code"), "in-flight", f"got {axi!r}")
        self.assertEqual(axi.get("cr"), self.SECOND,
                         f"`cr` stays the CR the caller asked to file; got {axi!r}")
        help_lines = [str(line) for line in axi.get("help") or []]
        for move in (f"cr-close --cr {self.HOLDER} --commit",
                     f"abort --cr {self.HOLDER} --user-approved"):
            self.assertTrue(any(move in line for line in help_lines),
                            f"the help names `{move} …`; got {help_lines!r}")
        self.assertTrue(any("next" in line for line in help_lines),
                        f"the help names `next`; got {help_lines!r}")

        plans = self._plans()
        self.assertEqual(
            [(p.get("cr"), p.get("planId")) for p in plans if p.get("status") == "open"],
            [(self.HOLDER, holder_plan_id)],
            f"the board still holds exactly one open plan, the holder's; got {plans!r}")
        self.assertEqual([p for p in plans if p.get("cr") == self.SECOND], [],
                         f"nothing was filed for the refused CR; got {plans!r}")


if __name__ == "__main__":
    unittest.main()
