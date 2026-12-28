"""What `docs/CONTRACT-dispatcher-and-crucible.md` §6 warns a dispatcher of
until 1.2.0 is what the board does today, through the client's commands.

The feature: a dispatcher relies on §6 to know what a start or a run sent
twice, a report made late, a role outside the list and a run that names its
session come to. No fake can prove it: each is the board's own handling of
what the commands sent, read back from a real board.

Each test reads its row of §6 first, by what the dispatcher does, and holds
what the row says the server does today. When a later release changes a row,
the test fails, naming the contract, and changes with it.

The board is `RealBoard` behind its recording proxy; the dispatcher is
`tests/client/stand_in_dispatcher.py`'s, reporting through several clients.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_what_the_dispatcher_contract_warns_of_is_true
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client.dispatcher_contract import CONTRACT_NAME, roles, warning
from tests.client.project_create_harness import ScratchFleet
from tests.client.session_verbs_harness import USAGE_EXIT
from tests.client.stand_in_dispatcher import (
    StandInDispatcher,
    active_cycle,
    boot_board,
    now_ms,
    runs,
    session,
    sessions,
    telemetry,
    write_junit,
)

OUTCOMES = [("turns", "pass"), ("stops", "fail")]
TOTALS = {"total": 2, "passed": 1, "failed": 1, "pending": 0}


def _summary(run):
    summary = run.get("summary") or {}
    return {k: summary.get(k) for k in TOTALS}


class WhatTheContractWarnsOfTest(unittest.TestCase):

    maxDiff = 8000

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.scratch = Path(tempfile.mkdtemp(prefix="dispatcher-warnings-"))
        cls.board = boot_board("dispatcher-warnings")
        try:
            cls.fleet = ScratchFleet(cls.board.url)
            cls.cycle_id, cls.cr = active_cycle(cls.board, "dispatcher-warnings")
            cls.dispatcher = StandInDispatcher(cls.board, cls.fleet, cls.scratch)
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        for name in ("dispatcher", "fleet"):
            held = getattr(cls, name, None)
            if held is not None:
                held.close()
        cls.board.close()
        shutil.rmtree(cls.scratch, ignore_errors=True)
        super().tearDownClass()

    def holds_row(self, if_text, today):
        row = warning(if_text)
        self.assertEqual(
            row["today"], today,
            f"{CONTRACT_NAME} §6 now says that when the dispatcher {if_text} the server "
            f"{row['today']!r}; this test holds {today!r} and changes with the contract")
        return row

    def accepted(self, *calls):
        for call in calls:
            self.assertTrue(call.ok, call.why())

    def test_a_start_sent_twice_opens_a_second_session_and_the_first_ends_unknown(self):
        self.holds_row("sends a start twice", "opens a second session, and the first ends *unknown*")
        agent = "red-started-twice"
        first = self.dispatcher.start(agent, "RED", client="python", cycle=self.cycle_id)
        again = self.dispatcher.start(agent, "RED", client="rust", cycle=self.cycle_id)
        self.accepted(first, again)
        self.assertNotEqual(first.axi.get("session"), again.axi.get("session"))

        earlier = session(self.board, first.axi["session"])
        later = session(self.board, again.axi["session"])
        self.assertEqual({k: earlier.get(k) for k in ("endState", "status", "endedAt")},
                         {"endState": "unknown", "status": "ended",
                          "endedAt": later["startedAt"]}, f"{earlier!r}")
        self.assertEqual(later.get("status"), "open", f"{later!r}")
        self.assertEqual(len(sessions(self.board, agent)), 2)

    def test_a_run_sent_twice_is_counted_twice(self):
        self.holds_row("sends a run twice", "counts it twice")
        agent = "green-run-twice"
        self.accepted(self.dispatcher.start(agent, "GREEN", client="bun", cycle=self.cycle_id))
        folder = write_junit(self.scratch / f"{agent}-reports", OUTCOMES)
        once = self.dispatcher.hand_on(agent, folder, client="bun", cycle=self.cycle_id)
        twice = self.dispatcher.hand_on(agent, folder, client="bun", cycle=self.cycle_id)
        self.accepted(once, twice)

        filed = runs(self.board, agent)
        self.assertEqual([(_summary(r), r.get("cycleId")) for r in filed],
                         [(TOTALS, self.cycle_id), (TOTALS, self.cycle_id)], f"{filed!r}")
        self.assertNotEqual(filed[0]["id"], filed[1]["id"])

    def test_a_state_or_a_spend_reported_late_is_placed_when_it_arrives(self):
        self.holds_row("reports a state or a spend late", "places it when it arrives")
        agent = "verify-reported-late"
        client = "go"
        self.accepted(self.dispatcher.start(agent, "VERIFY", client=client, cycle=self.cycle_id))
        happened = now_ms()
        # Something else is reported first, so the state and the spend arrive
        # after they happened.
        self.accepted(self.dispatcher.state(agent, "working", client=client))
        late_state = self.dispatcher.state(agent, "blocked", "said a while ago", client=client)
        late_spend = self.dispatcher.spend(agent, {"input": 700}, client=client)
        self.accepted(late_state, late_spend)

        row = sessions(self.board, agent)[0]
        entries = telemetry(self.board, row["id"])
        self.assertEqual([(e["kind"], e.get("state") or e.get("spend")) for e in entries],
                         [("state", "working"), ("state", "blocked"),
                          ("spend", {"tokens": {"input": 700}})], f"{entries!r}")
        for entry, call in ((entries[1], late_state), (entries[2], late_spend)):
            self.assertTrue(happened < call.started <= entry["at"] <= call.ended,
                            f"placed when it arrived, not when it happened ({happened}): "
                            f"{entry!r} {call.why()}")

        # Neither report can say when it happened: the time is the board's.
        for verb, argv, document in (
                ("session-state", ("--state", "blocked", "--at", str(happened)), None),
                ("session-state", ("--report", "-"),
                 {"version": 1, "state": "blocked", "at": happened}),
                ("session-spend", ("--input-tokens", "800", "--at", str(happened)), None),
                ("session-spend", ("--report", "-"),
                 {"version": 1, "spend": {"tokens": {"input": 800}}, "at": happened})):
            with self.subTest(verb=verb, given="flag" if document is None else "report"):
                stdin = None if document is None else json.dumps(document)
                call = self.dispatcher.run(client, verb, "--agent", agent, *argv, stdin=stdin)
                self.assertEqual(call.result.returncode, USAGE_EXIT, call.why())
                named = "--at" if document is None else "at is not a field"
                self.assertIn(named, call.error, call.why())
                self.assertEqual(call.records, [], f"nothing was sent: {call.why()}")
        self.assertEqual(len(telemetry(self.board, row["id"])), 3)

    def test_a_role_not_in_the_list_is_refused_and_report_is_taken_for_it(self):
        row = self.holds_row("starts a role not in the list", "refuses it")
        self.assertIn("*report*", row["so"], f"{CONTRACT_NAME} §6: {row!r}")
        agent = "planner-of-another-topology"
        for client in ("python", "eda", "mvn"):
            with self.subTest(client=client):
                refused = self.dispatcher.start(agent, "PLANNER", client=client)
                self.assertNotEqual(refused.result.returncode, 0, refused.why())
                self.assertIs(refused.axi.get("ok"), False, refused.why())
                self.assertIn('"PLANNER"', refused.error, refused.why())
                for role in roles():
                    self.assertIn(role, refused.error, f"the refusal names the list: {refused.why()}")
                self.assertEqual(refused.posted("/api/v2/sessions/start"), [], refused.why())
        self.assertEqual(sessions(self.board, agent), [])

        taken = self.dispatcher.start(agent, "report", client="arduino", cycle=self.cycle_id)
        self.accepted(taken)
        self.assertEqual(session(self.board, taken.axi["session"]).get("role"), "report")

    def test_a_run_cannot_name_its_session_and_joins_the_agents_open_session(self):
        row = self.holds_row("says which session a run belongs to", "can't take it")
        self.assertIn("`--agent`", row["so"], f"{CONTRACT_NAME} §6: {row!r}")
        agent = "fix-run-of-its-session"
        started = self.dispatcher.start(agent, "FIX", client="python", cycle=self.cycle_id)
        self.accepted(started)
        folder = write_junit(self.scratch / f"{agent}-reports", OUTCOMES)
        for client in ("python", "rust", "go"):
            with self.subTest(client=client):
                named = self.dispatcher.run(client, "auto-ingest", "--agent", agent,
                                            "--reports", str(folder),
                                            "--session", started.axi["session"])
                self.assertEqual(named.result.returncode, USAGE_EXIT, named.why())
                self.assertIn("--session", named.error, named.why())
                self.assertEqual(named.records, [], f"nothing was sent: {named.why()}")
        self.assertEqual(runs(self.board, agent), [])

        joined = self.dispatcher.hand_on(agent, folder, client="python")
        self.accepted(joined)
        filed = runs(self.board, agent)
        self.assertEqual([(r.get("agentId"), r.get("cycleId"), _summary(r)) for r in filed],
                         [(agent, self.cycle_id, TOTALS)], f"{filed!r}")
        held = session(self.board, started.axi["session"])
        self.assertEqual(held.get("status"), "open", f"{held!r}")
        self.assertTrue(joined.started <= held["lastSeen"] <= joined.ended,
                        f"the run is the open session's sign of life: {held!r} {joined.why()}")


if __name__ == "__main__":
    unittest.main()
