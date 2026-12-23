"""An orchestrator declares a wave's budget, changes it to 0 and withdraws it;
a dispatcher reports a provider plan's quota and starts a session on that plan;
each step goes through a different client, and a real board reads all of it back.

The feature: wave budgets, plan quota and a session's plan are recorded
through the clients. No fake can prove it: that the body each client sends is
the one the board's routes take (a budget as a number and its withdrawal as
null, the windows in their order, the plan as text), and that the reads answer
each value back unchanged, is the board's own parsing and storage, which a
scripted board would only answer as the test told it to.

- A budget declared alone, then with an order, then withdrawn, reads back on
  its wave with its author, and its journal holds all three; a budget of 0 is
  a budget.
- A quota reported by flags and by a JSON report reads back board-wide, with
  its windows and the project that sent it.
- A session started on a plan reads its plan back.
- What the client accepts of a budget, a quota report or a session's plan the
  board accepts, and what the board refuses the client refuses before sending.

The board is `tests/client/real_board.py`'s (`bun run src/server.ts` over a
temp store on a free port), booted once for the module; each client runs as a
subprocess from a scratch copy of the fleet that declares that board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_a_wave_budget_a_plans_quota_and_a_sessions_plan_read_back_from_a_real_board
"""

import json
import shutil
import time
import unittest
import urllib.error
import urllib.request

from tests.client.plan_quota_harness import QUOTA_ROUTE, QUOTA_VERB, quota_argv
from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RealBoard
from tests.client.session_verbs_harness import (
    USAGE_EXIT,
    drive,
    make_session_project,
    scratch_dir,
    why,
)

ORCHESTRATOR = "budget-e2e-orchestrator"
DISPATCHER = "Mainline – Crucible"
RELEASE = "1.1.0"
CR_A, CR_B = "BUDGET-A", "BUDGET-B"


def _request(base, method, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = urllib.request.Request(  # noqa: S310 -- a loopback scratch board
        base + path, data=data, method=method,
        headers={"content-type": "application/json", "accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:  # noqa: S310
            return response.status, json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode())


class AWaveBudgetAPlansQuotaAndASessionsPlanReadBackTest(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        bun = shutil.which("bun")
        if bun is None:
            raise RuntimeError("bun is required to boot the real board")
        cls.board = RealBoard(bun, "budget-quota-e2e")
        try:
            cls.fleet = ScratchFleet(cls.board.base)
            cls._plan_the_release()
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
    def _plan_the_release(cls):
        """A registered orchestrator, the release proposed, and two CRs planned
        into its wave 13."""
        key, base = cls.board.key, cls.board.base
        steps = [
            ("POST", "/api/v2/agents/register",
             {"projectKey": key, "agentId": ORCHESTRATOR, "role": "ORCHESTRATOR"}),
            ("POST", f"/api/v2/projects/{key}/release-proposals",
             {"agentId": ORCHESTRATOR, "label": RELEASE, "targetAt": 1_798_761_600}),
        ]
        for cr in (CR_A, CR_B):
            steps.append(("POST", f"/api/v2/projects/{key}/queue/plan",
                          {"agentId": ORCHESTRATOR, "cr": cr, "release": RELEASE,
                           "wave": "13", "title": f"{cr} title", "points": 3}))
        for method, path, payload in steps:
            status, answer = _request(base, method, path, payload)
            if status >= 300 or not answer.get("ok"):
                raise RuntimeError(f"fixture: {method} {path} refused {status} {answer!r}")

    def setUp(self):
        self.root = make_session_project(self.board.base, self.board.key)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.scratch = scratch_dir(self)

    def run_client(self, client, verb, *argv, **kwargs):
        return drive(self.fleet.script(client), verb, self.root, *argv, **kwargs)

    def accepted(self, client, verb, result, axi):
        context = f"{client} {verb}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertEqual(axi.get("verb"), verb, context)
        self.assertIs(axi.get("ok"), True, context)
        return context

    def wave(self, release, wave):
        status, read = _request(self.board.base, "GET",
                                f"/api/v2/projects/{self.board.key}/queue")
        self.assertEqual(status, 200, f"the queue read: {read!r}")
        found = [w for w in read.get("waves") or []
                 if w.get("release") == release and w.get("wave") == wave]
        self.assertEqual(len(found), 1, f"one wave {release}/{wave} in {read.get('waves')!r}")
        return found[0], read

    def quota_plan(self, provider, plan):
        status, read = _request(self.board.base, "GET", QUOTA_ROUTE)
        self.assertEqual(status, 200, f"the quota read: {read!r}")
        found = [p for p in read.get("plans") or []
                 if p.get("provider") == provider and p.get("plan") == plan]
        self.assertEqual(len(found), 1, f"one plan {provider}/{plan} in {read!r}")
        return found[0]

    def read_session(self, session_id):
        status, read = _request(self.board.base, "GET",
                                f"/api/v2/projects/{self.board.key}/sessions/{session_id}")
        self.assertEqual(status, 200, f"the session read: {read!r}")
        return read["session"]

    def test_a_wave_budget_declared_set_to_zero_and_withdrawn_through_several_clients_reads_back(self):
        sequence = ["--release", RELEASE, "--wave", "13", "--agent", ORCHESTRATOR]

        result, axi = self.run_client("python", "wave-sequence", *sequence, "--budget", "12.50")
        context = self.accepted("python", "wave-sequence", result, axi)
        wave, _ = self.wave(RELEASE, "13")
        self.assertEqual((wave.get("budget") or {}).get("usd"), 12.5, context)
        self.assertEqual((wave.get("budget") or {}).get("author"), ORCHESTRATOR, context)

        result, axi = self.run_client("bun", "wave-sequence", *sequence,
                                      "--crs", f"{CR_B},{CR_A}", "--budget", "0")
        context = self.accepted("bun", "wave-sequence", result, axi)
        wave, read = self.wave(RELEASE, "13")
        self.assertEqual((wave.get("budget") or {}).get("usd"), 0,
                         f"a budget of 0 is a budget: {context} {wave!r}")
        order = [e["cr"] for e in sorted(
            (e for e in read.get("entries") or [] if e.get("cr") in (CR_A, CR_B)),
            key=lambda e: e["seq"])]
        self.assertEqual(order, [CR_B, CR_A], f"the order rode with it: {context}")

        result, axi = self.run_client("rust", "wave-sequence", *sequence, "--withdraw", "budget")
        context = self.accepted("rust", "wave-sequence", result, axi)
        wave, _ = self.wave(RELEASE, "13")
        self.assertNotIn("budget", wave, f"withdrawn: {context} {wave!r}")
        journal = [{k: row.get(k) for k in ("usd", "withdrawn", "author")}
                   for row in wave.get("budgetJournal") or []]
        self.assertEqual(journal, [
            {"usd": 12.5, "withdrawn": None, "author": ORCHESTRATOR},
            {"usd": 0, "withdrawn": None, "author": ORCHESTRATOR},
            {"usd": None, "withdrawn": True, "author": ORCHESTRATOR},
        ], f"the journal: {wave!r}")

    def test_a_plans_quota_reported_by_flags_and_by_a_json_report_reads_back_board_wide(self):
        later = int(time.time() * 1000) + 3 * 86_400_000

        result, axi = self.run_client("go", QUOTA_VERB, *quota_argv(
            DISPATCHER, provider="acme", plan="pro", name="week",
            usedPercent=37.5, resetsAt=later))
        context = self.accepted("go", QUOTA_VERB, result, axi)
        plan = self.quota_plan("acme", "pro")
        self.assertEqual(plan.get("projectKey"), self.board.key, context)
        self.assertEqual([(w.get("name"), w.get("usedPercent"), w.get("resetsAt"))
                          for w in plan.get("windows") or []],
                         [("week", 37.5, later)], context)

        windows = [{"name": "session", "usedPercent": 81, "resetsAt": later - 3_600_000},
                   {"name": "week", "usedPercent": 40, "resetsAt": later}]
        result, axi = self.run_client(
            "mvn", QUOTA_VERB, "--agent", DISPATCHER, "--report", "-",
            stdin=json.dumps({"version": 1, "provider": "acme", "plan": "Max 20×",
                              "windows": windows}))
        context = self.accepted("mvn", QUOTA_VERB, result, axi)
        plan = self.quota_plan("acme", "Max 20×")
        self.assertEqual([(w.get("name"), w.get("usedPercent"), w.get("resetsAt"))
                          for w in plan.get("windows") or []],
                         [(w["name"], w["usedPercent"], w["resetsAt"]) for w in windows],
                         context)

    def test_a_session_started_on_a_plan_reads_its_plan_back(self):
        result, axi = self.run_client("eda", "session-start", "--agent", "planned-e2e",
                                      "--role", "GREEN", "--provider", "acme",
                                      "--billing", "plan", "--plan", "Max 20×")
        context = self.accepted("eda", "session-start", result, axi)
        self.assertEqual(self.read_session(axi.get("session")).get("plan"), "Max 20×", context)

    def test_what_the_client_accepts_of_a_budget_the_board_accepts_and_no_more(self):
        sequence = ["--release", RELEASE, "--wave", "14", "--agent", ORCHESTRATOR]
        for raw, sent in (("7.25", 7.25), ("0", 0), ("-1", -1), ("lots", "lots")):
            with self.subTest(budget=raw):
                status, answer = _request(
                    self.board.base, "POST", f"/api/v2/projects/{self.board.key}/queue/sequence",
                    {"agentId": ORCHESTRATOR, "release": RELEASE, "wave": "14", "budget": sent})
                self.assertIn(status, (200, 400), f"fixture: the board's own answer {answer!r}")
                result, axi = self.run_client("arduino", "wave-sequence", *sequence,
                                              "--budget", raw)
                expected = 0 if status == 200 else USAGE_EXIT
                self.assertEqual(result.returncode, expected,
                                 f"the board answered {status} {answer!r}; "
                                 f"the client: {why(result, axi)}")

    def test_what_the_client_accepts_of_a_quota_report_the_board_accepts_and_no_more(self):
        later = int(time.time() * 1000) + 86_400_000
        whole = {"provider": "edge", "plan": "edge-plan", "name": "week",
                 "usedPercent": 10, "resetsAt": later}
        cases = [(field, value, value) for field in ("provider", "plan", "name")
                 for value in ("x", "", "   ")]
        cases += [("usedPercent", raw, sent) for raw, sent in
                  (("37.5", 37.5), ("0", 0), ("140", 140), ("-1", -1), ("lots", "lots"))]
        cases += [("resetsAt", raw, sent) for raw, sent in
                  ((str(later), later), ("0", 0), ("-1", -1), ("1.5", 1.5), ("soon", "soon"))]
        for field, raw, sent in cases:
            with self.subTest(field=field, value=raw):
                window = {k: whole[k] for k in ("name", "usedPercent", "resetsAt")}
                report = {"provider": whole["provider"], "plan": whole["plan"]}
                if field in window:
                    window[field] = sent
                else:
                    report[field] = sent
                status, answer = _request(self.board.base, "POST", QUOTA_ROUTE, {
                    "projectKey": self.board.key, "agentId": DISPATCHER, **report,
                    "windows": [window]})
                self.assertIn(status, (201, 400), f"fixture: the board's own answer {answer!r}")
                result, axi = self.run_client("python", QUOTA_VERB,
                                              *quota_argv(DISPATCHER, **{**whole, field: raw}))
                expected = 0 if status == 201 else USAGE_EXIT
                self.assertEqual(result.returncode, expected,
                                 f"{field} {raw!r}: the board answered {status} {answer!r}; "
                                 f"the client: {why(result, axi)}")

    def test_what_the_client_accepts_of_a_quota_json_report_the_board_accepts_and_no_more(self):
        later = int(time.time() * 1000) + 86_400_000
        week = {"name": "week", "usedPercent": 10, "resetsAt": later}
        cases = (
            [week, {**week, "name": "session"}],
            [],
            [week, {**week, "usedPercent": 20}],
            [{**week, "label": "Weekly"}],
            [{"name": "week", "usedPercent": 10}],
        )
        for index, windows in enumerate(cases):
            with self.subTest(windows=windows):
                status, answer = _request(self.board.base, "POST", QUOTA_ROUTE, {
                    "projectKey": self.board.key, "agentId": DISPATCHER,
                    "provider": "edge", "plan": f"json-{index}", "windows": windows})
                self.assertIn(status, (201, 400), f"fixture: the board's own answer {answer!r}")
                result, axi = self.run_client(
                    "bun", QUOTA_VERB, "--agent", DISPATCHER, "--report", "-",
                    stdin=json.dumps({"version": 1, "provider": "edge",
                                      "plan": f"json-{index}", "windows": windows}))
                expected = 0 if status == 201 else USAGE_EXIT
                self.assertEqual(result.returncode, expected,
                                 f"the board answered {status} {answer!r}; "
                                 f"the client: {why(result, axi)}")

    def test_what_the_client_accepts_of_a_sessions_plan_the_board_accepts_and_no_more(self):
        for index, plan in enumerate(("x", "Max 20×", "", "   ", "\t")):
            with self.subTest(plan=plan):
                status, answer = _request(self.board.base, "POST", "/api/v2/sessions/start", {
                    "projectKey": self.board.key, "agentId": f"plan-board-{index}",
                    "role": "GREEN", "plan": plan})
                self.assertIn(status, (201, 400), f"fixture: the board's own answer {answer!r}")
                result, axi = self.run_client("python", "session-start",
                                              "--agent", f"plan-client-{index}",
                                              "--role", "GREEN", "--plan", plan)
                expected = 0 if status == 201 else USAGE_EXIT
                self.assertEqual(result.returncode, expected,
                                 f"the board answered {status} {answer!r}; "
                                 f"the client: {why(result, axi)}")
                if status == 201:
                    self.assertEqual(self.read_session(axi.get("session")).get("plan"), plan,
                                     why(result, axi))


if __name__ == "__main__":
    unittest.main()
