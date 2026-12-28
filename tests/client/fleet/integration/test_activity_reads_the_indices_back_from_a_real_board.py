"""The indices and a scope's spend, read through each client's `activity`
from a real board, carry the board's own figures.

The feature: an orchestrator reads a CR's, a wave's or a release's indices
through its client at the SCRUM. No fake can prove it: that the query each
client sends is the one the board's activity route takes, and that the names
the client carries are the ones the board answers, is the board's own parsing
and its own read, which a scripted board would only answer as the test told
it to.

- Two CRs are planned into a wave, one with points, approved ACs and a goal,
  the other with points alone; an agent's session on the first reports its
  tokens and the harness's cost, outside any cycle.
- A wave read through one client, a CR read in JSON through another, and a
  grouping by model through a third, each carry the same figures as the
  board's own answer to the same query, and those figures are the records':
  the CRs, none merged, the points and ACs, the goal, the session's tokens and
  the harness's cost, said to be the harness's, in the part outside any cycle.
  Every figure over no merged CR reads unknown.
- A CR the board does not hold is refused with the board's error, exit 1; a
  wave without its release, which the board refuses, the client refuses
  before sending anything.

The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module; each client runs as a
subprocess from a scratch copy of the fleet that declares that board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_activity_reads_the_indices_back_from_a_real_board
"""

import json
import shutil
import unittest
import urllib.parse

from tests.client.activity_read_harness import (
    ACTIVITY_VERB,
    INDICES,
    READ_KEYS,
    USAGE_EXIT,
    activity_path,
    assert_unknown,
    same_figures,
    without_ok,
)
from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import drive, make_session_project, why

ORCHESTRATOR = "activity-e2e-orchestrator"
WORKER = "activity-e2e-green"
RELEASE = "7.3.0"
WAVE = "13"
CR_A, CR_B = "INDEX-A", "INDEX-B"
GOAL = "faster scrums"
MODEL = "m-activity-e2e"


class TheIndicesReadBackThroughActivityFromARealBoardTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "activity-e2e")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
            cls._record_the_work()
        except BaseException:
            if hasattr(cls, "fleet"):
                cls.fleet.close()
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()

    @classmethod
    def _record_the_work(cls):
        """The release proposed, two CRs planned into its wave, and one
        session on the first CR, outside any cycle, with its spend."""
        key = cls.board.key
        steps = [
            ("/api/v2/agents/register",
             {"projectKey": key, "agentId": ORCHESTRATOR, "role": "ORCHESTRATOR"}),
            (f"/api/v2/projects/{key}/release-proposals",
             {"agentId": ORCHESTRATOR, "label": RELEASE, "targetAt": 1_798_761_600}),
            (f"/api/v2/projects/{key}/queue/plan",
             {"agentId": ORCHESTRATOR, "cr": CR_A, "release": RELEASE, "wave": WAVE,
              "title": "the first CR", "points": 3, "acs": 4, "goal": GOAL}),
            (f"/api/v2/projects/{key}/queue/plan",
             {"agentId": ORCHESTRATOR, "cr": CR_B, "release": RELEASE, "wave": WAVE,
              "title": "the second CR", "points": 5}),
            ("/api/v2/sessions/start",
             {"projectKey": key, "agentId": WORKER, "role": "GREEN", "harness": "pi",
              "provider": "acme-e2e", "model": MODEL, "cr": CR_A,
              "spend": {"tokens": {"input": 1000, "output": 200}, "costUsd": 0.42}}),
        ]
        for path, payload in steps:
            answer = cls.board.http(path, payload)
            if not answer.get("ok"):
                raise RuntimeError(f"fixture: POST {path} refused: {answer!r}")

    def setUp(self):
        self.root = make_session_project(self.board.base, self.board.key)
        self.addCleanup(shutil.rmtree, self.root, True)

    def boards_own(self, **query):
        """The board's own answer to the activity route for `query`."""
        answer = self.board.http(
            f"{activity_path(self.board.key)}?{urllib.parse.urlencode(query)}")
        self.assertIs(answer.get("ok"), True, f"the board's own read: {answer!r}")
        return answer

    def run_activity(self, client, *argv):
        result, axi = drive(self.fleet.script(client), ACTIVITY_VERB, self.root, *argv)
        if "json" in argv:
            try:
                axi = json.loads(result.stdout)
            except ValueError:
                axi = {}
        return result, axi

    def accepted(self, client, *argv):
        result, axi = self.run_activity(client, *argv)
        context = f"{client} activity {' '.join(argv)}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertEqual(axi.get("verb"), ACTIVITY_VERB, context)
        self.assertIs(axi.get("ok"), True, context)
        return axi, context

    def assert_the_boards_figures(self, axi, board, context):
        for key in READ_KEYS:
            self.assertIn(key, axi, f"{context}: `{key}` carried")
        for key, value in without_ok(board).items():
            same_figures(self, value, axi.get(key), f"{context}: {key}")

    def assert_the_records(self, read, context):
        """The wave's figures, as its records make them."""
        self.assertEqual(read["scope"], {"release": RELEASE, "wave": WAVE}, context)
        self.assertEqual(read["crs"], [CR_A, CR_B], context)
        self.assertEqual(read["merged"], [], context)
        indices = read["indices"]
        for index in INDICES:
            self.assertIn(index, indices, f"{context}: the index {index}")
        rows = indices["pointsAgainstAcs"]["rows"]
        self.assertEqual([(row.get("cr"), row.get("points"), row.get("acs")) for row in rows],
                         [(CR_A, 3, 4), (CR_B, 5, None)], context)
        self.assertEqual((indices["pointsAgainstAcs"]["restsOn"],
                          indices["pointsAgainstAcs"]["of"]), (1, 2), context)
        self.assertEqual(indices["workByGoal"]["byGoal"], {GOAL: 1}, context)
        self.assertEqual(indices["workByGoal"]["noGoal"], 1, context)
        self.assertEqual((indices["acsDelivered"]["restsOn"], indices["acsDelivered"]["of"]),
                         (0, 0), context)
        assert_unknown(self, indices["acsDelivered"], "met", context)
        assert_unknown(self, indices["firstPassYield"], "firstPass", context)
        assert_unknown(self, indices["spendPerAcceptedAc"], "acceptedAcs", context)
        spend = read["spend"]
        self.assertEqual((spend["sessions"], spend.get("tokens"), spend["unpriced"]),
                         (1, 1200, 0), context)
        self.assertEqual([(c.get("source"), c.get("notional"), c.get("usd"))
                          for c in spend["costs"]], [("harness", False, 0.42)], context)
        self.assertEqual(spend["parts"]["outside"]["sessions"], 1, context)
        self.assertEqual([spend["parts"][part]["sessions"]
                          for part in ("build", "check", "rework")], [0, 0, 0], context)

    def test_a_wave_read_carries_the_boards_figures_and_the_records(self):
        board = self.boards_own(release=RELEASE, wave=WAVE)
        self.assert_the_records(board, "the board's own wave read")
        axi, context = self.accepted("python", "--release", RELEASE, "--wave", WAVE)
        self.assert_the_boards_figures(axi, board, context)
        self.assert_the_records(axi, context)
        self.assertEqual(axi.get("totalCount"), 2, context)

    def test_a_cr_read_in_json_carries_the_boards_figures(self):
        board = self.boards_own(cr=CR_A)
        self.assertEqual((board["crs"], board["spend"]["sessions"]), ([CR_A], 1),
                         f"the board's own CR read: {board!r}")
        axi, context = self.accepted("bun", "--cr", CR_A, "--format", "json")
        self.assertNotIn("axi", axi, context)
        self.assert_the_boards_figures(axi, board, context)
        self.assertEqual(axi["scope"], {"cr": CR_A}, context)
        self.assertEqual(axi["crs"], [CR_A], context)
        self.assertEqual(axi["indices"]["workByGoal"]["byGoal"], {GOAL: 1}, context)
        self.assertEqual(axi["spend"]["sessions"], 1, context)

    def test_a_release_read_grouped_by_model_carries_the_sessions_model(self):
        board = self.boards_own(release=RELEASE, by="model")
        self.assertEqual([(g.get("key"), g.get("sessions"), g.get("tokens"))
                          for g in board.get("groups") or []], [(MODEL, 1, 1200)],
                         f"the board's own grouped read: {board!r}")
        axi, context = self.accepted("rust", "--release", RELEASE, "--by", "model")
        self.assert_the_boards_figures(axi, board, context)
        self.assertEqual(axi.get("by"), "model", context)
        groups = axi.get("groups") or []
        self.assertEqual([(g.get("key"), g.get("sessions"), g.get("tokens")) for g in groups],
                         [(MODEL, 1, 1200)], context)
        self.assertEqual(groups[0].get("costsPerAc"), [],
                         f"{context}: no AC accepted, so no cost per AC")

    def test_a_cr_the_board_does_not_hold_is_refused_with_the_boards_error(self):
        refused = self.board.http(f"{activity_path(self.board.key)}?cr=INDEX-NOT-HELD")
        self.assertIn("the queue holds no CR INDEX-NOT-HELD", str(refused.get("error")),
                      f"the board refuses it: {refused!r}")
        result, axi = self.run_activity("go", "--cr", "INDEX-NOT-HELD")
        context = why(result, axi)
        self.assertEqual(result.returncode, 1, context)
        self.assertEqual(axi.get("verb"), ACTIVITY_VERB, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertIn("the queue holds no CR INDEX-NOT-HELD", str(axi.get("error")), context)

    def test_a_wave_the_board_refuses_without_its_release_the_client_refuses_first(self):
        refused = self.board.http(f"{activity_path(self.board.key)}?wave={WAVE}")
        self.assertIs(refused.get("ok"), False, f"the board refuses it: {refused!r}")
        accepted, context = self.accepted("eda", "--release", RELEASE, "--wave", WAVE)
        self.assertEqual(accepted["crs"], [CR_A, CR_B], context)
        result, axi = self.run_activity("eda", "--wave", WAVE)
        context = why(result, axi)
        self.assertEqual(result.returncode, USAGE_EXIT, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertIn("--release", str(axi.get("error")), context)


if __name__ == "__main__":
    unittest.main()
