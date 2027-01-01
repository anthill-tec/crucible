"""A refused `goal` says whether to send the same call again, on every
client: `resend` beside `error`, by the table of
`tests/client/resend_faults.py` (`expected_resend`), for each of its three
calls — the listing, one goal's read, and a write.

The feature: a caller that got `ok: false` from `goal` knows whether sending
the same call again helps (`yes`: the board was never reached, was busy, or
only a read failed), is useless (`no`: refused), or may store it twice
(`check`: a write was sent and its answer was lost). A lost write's first help
line is `goal --id <goal>`, the read that shows whether it was stored.

Each client's real `main()` runs in process; its transport is
`FaultyTransport`, which fails every request the same way, including the
faults a socket cannot make on demand (a connect that timed out, a write's
read that timed out). No socket is opened. The same words on real sockets and
a real board are in
`tests/client/fleet/integration/test_every_client_keeps_a_projects_goals_on_a_real_board.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_a_refused_goal_says_whether_to_send_it_again
"""

import shutil
import tempfile
import unittest

from tests.client.fleet_client_table import project_dir_variable
from tests.client.goal_verb_harness import GOAL_VERB, goal_argv, offered_words
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.resend_faults import UNIT_FAULTS, FaultyTransport, expected_resend
from tests.client.session_report_board import drive, write_project

ORCHESTRATOR = "resend-orchestrator"

#: The three calls of `goal`: `{kind: argv}`.
CALLS = {
    "the listing": [GOAL_VERB],
    "one goal's read": [GOAL_VERB, "--id", "speed"],
    "a write": [GOAL_VERB, *goal_argv("speed", promise="Fast enough.", agent=ORCHESTRATOR)],
}

#: The faults after which a write may have been stored.
LOST = ("a read that timed out", "a connection cut with no answer", "a connection reset",
        "an answer cut short", "an answer that is no JSON", "a 500", "a 502")


class ARefusedGoalSaysWhetherToSendItAgainTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="resend-goal-unit-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def run_on(self, stack, argv, transport):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, transport,
                     project_dir_variable=project_dir_variable(stack))

    def assert_refused(self, run, word):
        self.assertEqual(run.code, 1, run.where())
        self.assertEqual(run.axi.get("verb"), GOAL_VERB, run.where())
        self.assertIs(run.axi.get("ok"), False, run.where())
        self.assertTrue(str(run.axi.get("error") or "").strip(), run.where())
        self.assertEqual(run.axi.get("resend"), word, run.where())

    def test_every_fault_of_the_table_says_the_word_it_rules_for_each_call(self):
        for stack in CLIENT_SCRIPTS:
            for kind, argv in CALLS.items():
                for fault in UNIT_FAULTS:
                    with self.subTest(client=stack, call=kind, fault=fault):
                        transport = FaultyTransport(fault)
                        run = self.run_on(stack, argv, transport)
                        self.assertNotEqual(transport.requests, [], run.where())
                        self.assert_refused(run, expected_resend(transport.attempts()))

    def test_a_read_never_answered_says_yes(self):
        for stack in CLIENT_SCRIPTS:
            for kind in ("the listing", "one goal's read"):
                for fault in ("a connect that timed out", "a read that timed out",
                              "a busy board (503)", "an answer that is no JSON"):
                    with self.subTest(client=stack, call=kind, fault=fault):
                        transport = FaultyTransport(fault)
                        run = self.run_on(stack, CALLS[kind], transport)
                        self.assertEqual({r["method"] for r in transport.requests}, {"GET"},
                                         run.where())
                        self.assert_refused(run, "yes")

    def test_a_write_whose_answer_was_lost_says_check_and_first_names_the_read_that_shows_it(self):
        for stack in CLIENT_SCRIPTS:
            for fault in LOST:
                with self.subTest(client=stack, fault=fault):
                    transport = FaultyTransport(fault)
                    run = self.run_on(stack, CALLS["a write"], transport)
                    self.assertIn("POST", [r["method"] for r in transport.requests], run.where())
                    self.assert_refused(run, "check")
                    lines = run.axi.get("help") or []
                    self.assertTrue(lines, run.where())
                    self.assertEqual(offered_words(lines[0]), [GOAL_VERB, "--id", "speed"],
                                     run.where())

    def test_a_write_never_sent_or_refused_says_yes_or_no(self):
        for stack in CLIENT_SCRIPTS:
            for fault, word in (("a connect that timed out", "yes"), ("a refused connection", "yes"),
                                ("a busy board (503)", "yes"), ("a 400", "no"), ("a 409", "no")):
                with self.subTest(client=stack, fault=fault):
                    transport = FaultyTransport(fault)
                    run = self.run_on(stack, CALLS["a write"], transport)
                    self.assertNotEqual(transport.requests, [], run.where())
                    self.assert_refused(run, word)


if __name__ == "__main__":
    unittest.main()
