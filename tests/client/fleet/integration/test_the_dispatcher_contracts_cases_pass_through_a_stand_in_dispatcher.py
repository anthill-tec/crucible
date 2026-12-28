"""The six cases of today that `docs/CONTRACT-dispatcher-and-crucible.md`
§9 asks both sides to run, each passed through a stand-in dispatcher that
uses the client's commands alone, and each read back from a real board as
its row says the board must show it.

The feature: a dispatcher that keeps to the contract's §4 and §5 gets a
board that is true. No fake can prove it: what the board shows is its own
storage and reads of what the commands sent, which a scripted board would
only answer as the test told it to.

- One dispatcher (`tests/client/stand_in_dispatcher.py`) reports several
  agents, each through a client of its own, so more than one client speaks
  for it. It never calls the board itself, and no agent is ever registered.
- Each agent is a stand-in process told nothing of Crucible. The dispatcher
  hears what it says and reports it, as it happens.
- Each test first reads its case's row from the contract's §9: when the
  contract changes a row, the test that holds it fails, naming the contract,
  and changes with it.

The board is `RealBoard` (`bun run src/server.ts` over a temp store on a free
port), behind its recording proxy; the case of the board stopped has a board
of its own that it stops and starts again over its store.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_the_dispatcher_contracts_cases_pass_through_a_stand_in_dispatcher
"""

import json
import shutil
import tempfile
import time
import unittest
from pathlib import Path

from tests.client.dispatcher_contract import CONTRACT_NAME, case
from tests.client.project_create_harness import ScratchFleet
from tests.client.real_board import RecordingProxy
from tests.client.stand_in_dispatcher import (
    RestartableBoard,
    StandInDispatcher,
    active_cycle,
    boot_board,
    rail,
    runs,
    sessions,
    telemetry,
    tests_step,
    told_of_crucible,
)

#: The longest a command may take when the board is down, in seconds: a
#: dispatcher that never waits for the board needs the command to answer at
#: once, never to wait the minute out.
NOT_HELD_UP_S = 10

#: The board's own answer when it was too busy to take a report
#: (`busyAnswer`, src/server.ts).
BUSY_ANSWER = {"ok": False, "error": "the board was busy: another process held its store; "
                                     "nothing was stored, send it again"}


def _totals(outcomes):
    return {"total": len(outcomes),
            "passed": sum(1 for _, o in outcomes if o == "pass"),
            "failed": sum(1 for _, o in outcomes if o == "fail"),
            "pending": sum(1 for _, o in outcomes if o == "skip")}


def _summary(run):
    summary = run.get("summary") or {}
    return {k: summary.get(k) for k in ("total", "passed", "failed", "pending")}


class _CaseTest(unittest.TestCase):
    """A board, a fleet and one dispatcher for the class, and a cycle made
    active by the orchestrator before any agent starts."""

    maxDiff = 8000
    board_name = "dispatcher-cases"
    restartable = False
    proxy = True

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.scratch = Path(tempfile.mkdtemp(prefix="dispatcher-cases-"))
        cls.board = boot_board(cls.board_name, proxy=cls.proxy, restartable=cls.restartable)
        try:
            cls.fleet = ScratchFleet(cls.board.url)
            cls.cycle_id, cls.cr = active_cycle(cls.board, cls.board_name)
            cls.dispatcher = StandInDispatcher(cls.board, cls.fleet, cls.scratch)
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        dispatcher = getattr(cls, "dispatcher", None)
        if dispatcher is not None:
            dispatcher.close()
        fleet = getattr(cls, "fleet", None)
        if fleet is not None:
            fleet.close()
        cls.board.close()
        shutil.rmtree(cls.scratch, ignore_errors=True)
        super().tearDownClass()

    def holds_case(self, number, shows):
        """The contract's case `number` still says the board must show
        `shows`; when it says otherwise, this test changes with it."""
        row = case(number)
        self.assertEqual(
            row["shows"], shows,
            f"{CONTRACT_NAME} §9 case {number} ({row['case']}) now says the board must "
            f"show {row['shows']!r}; this test holds {shows!r} and changes with the contract")
        return row

    def accepted(self, calls):
        for call in calls:
            self.assertTrue(call.ok, call.why())

    def only_session(self, agent):
        held = sessions(self.board, agent)
        self.assertEqual(len(held), 1, f"{agent}'s sessions: {held!r}")
        return held[0]


class TheContractsCasesOfTodayTest(_CaseTest):
    """Cases 1, 2, 3, 4 and 6, on one board, one dispatcher, six clients."""

    def test_two_agents_of_one_role_on_different_tools_and_one_of_another_role_at_once_each_show_in_their_roles_lane_with_their_own_spend_and_runs(self):
        self.holds_case(1, "each in its role's lane, with its own spend and runs")
        dispatcher = self.dispatcher
        mark = len(dispatcher.calls)
        agents = {
            "red-on-pi": {"role": "RED", "client": "python", "harness": "pi",
                          "provider": "anthropic", "model": "claude-opus-4-5",
                          "spend": {"input": 1200, "output": 340, "costUsd": 0.42},
                          "outcomes": [("opens", "pass"), ("closes", "fail")]},
            "red-on-claude-code": {"role": "RED", "client": "bun", "harness": "claude-code",
                                   "provider": "anthropic", "model": "claude-sonnet-4-5",
                                   "spend": {"input": 800, "output": 90, "costUsd": 0.11},
                                   "outcomes": [("locks", "pass"), ("unlocks", "pass"),
                                                ("jams", "pass")]},
            "verify-on-codex": {"role": "VERIFY", "client": "go", "harness": "codex",
                                "provider": "openai", "model": "gpt-5",
                                "spend": {"input": 5000, "output": 700, "costUsd": 0.9},
                                "outcomes": [("reads", "pass"), ("waits", "skip")]},
        }
        for agent, given in agents.items():
            steps = [{"say": {"state": "working"}},
                     {"say": {"spend": given["spend"]}},
                     tests_step(self.scratch / f"{agent}-reports", given["outcomes"])]
            dispatcher.launch(agent, given["role"], steps, client=given["client"],
                              harness=given["harness"], provider=given["provider"],
                              model=given["model"], cycle=self.cycle_id)
        # All three are working at once before any is heard to its end.
        for agent in agents:
            self.accepted(dispatcher.hear(agent))

        held = {agent: self.only_session(agent) for agent in agents}
        lanes = {}
        for agent, row in held.items():
            lanes.setdefault(row["role"], set()).add(agent)
        self.assertEqual(lanes, {"RED": {"red-on-pi", "red-on-claude-code"},
                                 "VERIFY": {"verify-on-codex"}})
        for agent, given in agents.items():
            with self.subTest(agent=agent, client=given["client"]):
                row = held[agent]
                self.assertEqual(
                    {k: row.get(k) for k in ("role", "harness", "provider", "model",
                                              "dispatchedBy", "endState", "status")},
                    {"role": given["role"], "harness": given["harness"],
                     "provider": given["provider"], "model": given["model"],
                     "dispatchedBy": dispatcher.name, "endState": "done", "status": "ended"},
                    f"{agent}: {row!r}")
                expected_spend = {"tokens": {"input": given["spend"]["input"],
                                             "output": given["spend"]["output"]},
                                  "costUsd": given["spend"]["costUsd"]}
                self.assertEqual(row.get("spend"), expected_spend, f"{agent}: {row!r}")
                filed = runs(self.board, agent)
                self.assertEqual(len(filed), 1, f"{agent}'s runs: {filed!r}")
                self.assertEqual(_summary(filed[0]), _totals(given["outcomes"]))
                self.assertEqual(filed[0].get("cycleId"), self.cycle_id)
        starts = [row["startedAt"] for row in held.values()]
        ends = [row["endedAt"] for row in held.values()]
        self.assertLess(max(starts), min(ends),
                        f"the three sessions overlap: starts={starts} ends={ends}")
        sent = [record for call in dispatcher.calls[mark:] for record in call.records]
        self.assertEqual([r for r in sent if r["path"].startswith("/api/v2/agents/register")],
                         [], "no agent the dispatcher reports is ever registered")
        on_rail = rail(self.board)
        for agent, given in agents.items():
            self.assertEqual(on_rail.get(agent, {}).get("role"), given["role"],
                             f"{agent} is known to the board from its start alone: {on_rail!r}")

    def test_an_agent_blocked_then_working_again_shows_both_at_their_times(self):
        self.holds_case(2, "both, at their times")
        agent = "green-blocked"
        steps = [{"say": {"state": "working", "message": "starts"}},
                 {"say": {"state": "blocked", "message": "waits on a ruling"}},
                 {"say": {"state": "working", "message": "the ruling came"}}]
        self.dispatcher.launch(agent, "GREEN", steps, client="rust", cycle=self.cycle_id)
        calls = self.dispatcher.hear(agent, lines=3)
        self.accepted(calls)

        row = self.only_session(agent)
        states = [entry for entry in telemetry(self.board, row["id"])
                  if entry.get("kind") == "state"]
        self.assertEqual([(e["state"], e.get("message")) for e in states],
                         [("working", "starts"), ("blocked", "waits on a ruling"),
                          ("working", "the ruling came")], f"{states!r}")
        for entry, call in zip(states, calls, strict=True):
            self.assertTrue(call.started <= entry["at"] <= call.ended,
                            f"{entry!r} is placed at its time, within {call.why()}")
        self.assertEqual((row["latestState"]["state"], row["latestState"].get("message")),
                         ("working", "the ruling came"), f"{row!r}")
        self.assertEqual(row.get("status"), "open", f"{row!r}")
        self.accepted([self.dispatcher.end(agent, "done", client="rust")])

    def test_an_agent_killed_half_way_shows_abandoned_never_still_running(self):
        self.holds_case(3, "*abandoned*, never still running")
        agent = "fix-killed"
        steps = [{"say": {"state": "working"}},
                 {"say": {"spend": {"input": 300, "output": 40}}},
                 {"wait": "stdin"}]
        self.dispatcher.launch(agent, "FIX", steps, client="arduino", cycle=self.cycle_id)
        self.accepted(self.dispatcher.hear(agent, lines=2))
        self.assertEqual(self.only_session(agent).get("status"), "open")
        killed = self.dispatcher.kill(agent)
        self.accepted([killed])

        row = self.only_session(agent)
        self.assertEqual({k: row.get(k) for k in ("endState", "status")},
                         {"endState": "abandoned", "status": "ended"}, f"{row!r}")
        self.assertTrue(killed.started <= row["endedAt"] <= killed.ended,
                        f"ended when the kill was reported: {row!r} {killed.why()}")
        self.assertEqual(row.get("spend"), {"tokens": {"input": 300, "output": 40}})
        self.assertEqual([s for s in sessions(self.board, agent) if s.get("status") == "open"],
                         [], "no session of the killed agent is still running")

    def test_a_test_run_handed_on_for_an_agent_is_filed_under_that_agent_and_its_cycle(self):
        self.holds_case(4, "under that agent and its cycle")
        outcomes = [("turns", "pass"), ("stops", "fail"), ("waits", "skip")]
        # One run is handed on naming the cycle; the other leaves it to the
        # cycle the agent's start named.
        for agent, client, cycle in (("green-hands-on", "mvn", self.cycle_id),
                                     ("verify-hands-on", "eda", None)):
            with self.subTest(agent=agent, client=client, cycle_given=cycle is not None):
                steps = [tests_step(self.scratch / f"{agent}-reports", outcomes)]
                self.dispatcher.launch(agent, "GREEN" if "green" in agent else "VERIFY",
                                       steps, client=client, cycle=self.cycle_id)
                calls = self.dispatcher.hear(agent, cycle=cycle)
                self.accepted(calls)
                filed = runs(self.board, agent)
                self.assertEqual(len(filed), 1, f"{agent}'s runs: {filed!r}")
                self.assertEqual((filed[0].get("agentId"), filed[0].get("cycleId")),
                                 (agent, self.cycle_id), f"{filed[0]!r}")
                self.assertEqual(_summary(filed[0]), _totals(outcomes))
                row = self.only_session(agent)
                self.assertEqual(row.get("attribution"),
                                 {"scope": "cycle", "cycleId": self.cycle_id, "cr": self.cr})
                self.assertTrue(row["startedAt"] <= filed[0]["timestamp"] <= row["endedAt"],
                                f"the run falls in its agent's session: {row!r} {filed[0]!r}")

    def test_an_agent_told_nothing_of_crucible_has_its_session_shown_in_full(self):
        self.holds_case(6, "its session shown in full")
        agent = "red-told-nothing"
        outcomes = [("adds", "pass"), ("subtracts", "pass"), ("divides", "fail")]
        first = {"input": 100, "output": 10}
        last = {"input": 2400, "output": 900, "cacheRead": 112000, "cacheCreation": 9100,
                "thinking": 1500, "contextTokens": 193485, "costUsd": 1.37}
        steps = [{"say": {"state": "working", "message": "reads the spec"}},
                 {"say": {"spend": first}},
                 tests_step(self.scratch / f"{agent}-reports", outcomes),
                 {"say": {"state": "blocked", "message": "asks a question"}},
                 {"say": {"state": "working", "message": "answered"}},
                 {"say": {"spend": last}}]
        handle = self.dispatcher.launch(
            agent, "RED", steps, client="python", actor="agent", harness="pi",
            provider="anthropic", model="claude-opus-4-5", effort="high", billing="plan",
            plan="max", cap_cost_usd=4.5, cap_tokens=2000000, cycle=self.cycle_id)
        self.accepted(self.dispatcher.hear(agent, verdict="PASS with one note", acs_met=4))

        environment = handle.environment()
        self.assertEqual([name for name in environment if told_of_crucible(name)], [],
                         "the agent was told nothing of Crucible")
        row = self.only_session(agent)
        expected = {
            "id": handle.session, "agentId": agent, "role": "RED", "actor": "agent",
            "harness": "pi", "provider": "anthropic", "model": "claude-opus-4-5",
            "effort": "high", "billing": "plan", "plan": "max",
            "cap": {"costUsd": 4.5, "tokens": 2000000},
            "attribution": {"scope": "cycle", "cycleId": self.cycle_id, "cr": self.cr},
            "dispatchedBy": self.dispatcher.name, "endState": "done",
            "verdict": "PASS with one note", "acsMet": 4, "status": "ended",
            "spend": {"tokens": {"input": 2400, "output": 900, "cacheRead": 112000,
                                 "cacheCreation": 9100, "thinking": 1500},
                      "contextTokens": 193485, "costUsd": 1.37},
        }
        self.assertEqual({k: row.get(k) for k in expected}, expected, f"{row!r}")
        reports = [(e["kind"], e.get("state") or e.get("spend"))
                   for e in telemetry(self.board, row["id"])]
        self.assertEqual(reports, [
            ("state", "working"),
            ("spend", {"tokens": first}),
            ("state", "blocked"),
            ("state", "working"),
            ("spend", expected["spend"]),
        ], f"every report of the agent is in its session: {reports!r}")
        filed = runs(self.board, agent)
        self.assertEqual([(_summary(r), r.get("cycleId")) for r in filed],
                         [(_totals(outcomes), self.cycle_id)], f"{filed!r}")


class TheBoardStoppedForAMinuteTest(_CaseTest):
    """Case 5, on a board of its own that is stopped and started again over
    its store, and a board too busy to take a report."""

    board_name = "dispatcher-board-stopped"
    restartable = True
    proxy = False

    def test_the_board_stopped_holds_no_agents_work_up_and_keeps_what_was_reported_before(self):
        self.holds_case(5, "no agent's work is held up, and what was reported before is still there")
        dispatcher = self.dispatcher
        agent = "green-while-stopped"
        outcomes = [("starts", "pass"), ("stops", "pass")]
        steps = [{"say": {"state": "working", "message": "before the stop"}},
                 {"say": {"spend": {"input": 500}}},
                 {"say": {"state": "blocked", "message": "while stopped"}},
                 {"say": {"spend": {"input": 900, "output": 80}}},
                 tests_step(self.scratch / f"{agent}-reports", outcomes)]
        handle = dispatcher.launch(agent, "GREEN", steps, client="bun", cycle=self.cycle_id)
        self.accepted(dispatcher.hear(agent, lines=2))

        board = self.board
        assert isinstance(board, RestartableBoard)
        board.stop()
        try:
            began = time.monotonic()
            while_stopped = dispatcher.hear(agent)
            took = time.monotonic() - began
        finally:
            board.start()
        self.assertEqual(handle.process.returncode, 0, "the agent finished its work")
        self.assertEqual([c.verb for c in while_stopped],
                         ["session-state", "session-spend", "auto-ingest", "session-end"])
        for call in while_stopped:
            self.assertTrue(call.not_taken and call.result.returncode != 0,
                            f"a report the stopped board could not take says so: {call.why()}")
            self.assertLess(call.ended - call.started, NOT_HELD_UP_S * 1000, call.why())
        self.assertLess(took, NOT_HELD_UP_S * len(while_stopped))

        row = self.only_session(agent)
        self.assertEqual(row.get("spend"), {"tokens": {"input": 500}}, f"{row!r}")
        self.assertEqual((row["latestState"]["state"], row["latestState"].get("message")),
                         ("working", "before the stop"), f"{row!r}")

        self.accepted(dispatcher.flush())
        self.assertEqual(dispatcher.outbox, [])
        row = self.only_session(agent)
        self.assertEqual({k: row.get(k) for k in ("endState", "spend")},
                         {"endState": "done", "spend": {"tokens": {"input": 900, "output": 80}}},
                         f"{row!r}")
        self.assertEqual([(e["kind"], e.get("state") or e.get("spend"))
                          for e in telemetry(self.board, row["id"])],
                         [("state", "working"), ("spend", {"tokens": {"input": 500}}),
                          ("state", "blocked"),
                          ("spend", {"tokens": {"input": 900, "output": 80}})])
        self.assertEqual([_summary(r) for r in runs(self.board, agent)], [_totals(outcomes)])

    def test_a_report_the_busy_board_did_not_take_is_sent_again_and_taken(self):
        proxy = RecordingProxy(self.board.base)
        self.addCleanup(proxy.close)
        busy = StandInDispatcher(self.board, self.fleet, self.scratch,
                                 name="dispatcher-two", url=proxy.url)
        self.addCleanup(busy.close)
        agent = "verify-while-busy"
        self.accepted([busy.start(agent, "VERIFY", client="eda", cycle=self.cycle_id)])
        proxy.intercept = lambda method, path, body: (503, json.dumps(BUSY_ANSWER).encode())
        try:
            refused = busy.state(agent, "blocked", "the board is busy", client="eda")
        finally:
            proxy.intercept = None
        self.assertTrue(refused.not_taken and refused.result.returncode != 0, refused.why())
        self.assertIn("send it again", refused.error, refused.why())
        self.assertNotIn("latestState", self.only_session(agent))

        self.accepted(busy.flush())
        row = self.only_session(agent)
        self.assertEqual((row["latestState"]["state"], row["latestState"].get("message")),
                         ("blocked", "the board is busy"), f"{row!r}")


if __name__ == "__main__":
    unittest.main()
