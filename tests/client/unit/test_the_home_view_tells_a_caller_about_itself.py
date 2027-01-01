"""The home view, given the caller's id, tells it about itself.

The feature: `<client> --agent <id>` with no command answers the home view
with one object more, `caller`: its `agentId`, its `session` (the newest
session's id, status and role; `null` when the board holds none; `unknown`
when the board can't say), the `state` and `message` last reported, its
`spend` (tokens, cost) and how long it has been silent, `silentFor`, in
seconds. Its `help[]` begins with the report that is due. The home view
without an id is as it was: no `caller`, and no session read.

Each client's real `main()` runs in process against the scripted board of
`tests/client/session_report_board.py`; no socket is opened.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_the_home_view_tells_a_caller_about_itself
"""

import shutil
import tempfile
import unittest

from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.session_report_board import (
    AGENT,
    READ_FAILURES,
    SESSION,
    ScriptedSessionBoard,
    a_session,
    command_of,
    drive,
    help_lines,
    option,
    session_lines,
    write_project,
)

HOME = ["--agent", AGENT]
SPEND = {"tokens": {"input": 1200, "output": 340}, "costUsd": 0.42}
SILENT_S = 40


class TheHomeViewTellsACallerAboutItselfTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="home-view-caller-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def home(self, stack, board, argv=HOME):
        run = drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, board,
                    project_dir_variable=project_dir_variable(stack))
        self.assertEqual(run.code, 0, run.where())
        self.assertEqual(run.axi.get("verb"), "status", run.where())
        return run

    def caller(self, run):
        caller = run.axi.get("caller")
        if not isinstance(caller, dict):
            self.fail(f"the home view carries `caller`: {run.where()}")
        self.assertEqual(caller.get("agentId"), AGENT, run.where())
        return caller

    def first_help(self, run):
        lines = help_lines(run.axi)
        self.assertTrue(lines, run.where())
        return command_of(lines[0])

    def test_an_open_session_is_told_with_its_state_spend_and_silence(self):
        session = a_session(silent_s=SILENT_S, state="working", message="writing the tests",
                            spend=SPEND)
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.home(stack, ScriptedSessionBoard(session=session))
                caller = self.caller(run)
                self.assertEqual(set(caller), {"agentId", "session", "state", "message",
                                               "spend", "silentFor"}, run.where())
                self.assertEqual(caller["session"],
                                 {"id": SESSION, "status": "open", "role": "RED"}, run.where())
                self.assertEqual(caller["state"], "working", run.where())
                self.assertEqual(caller["message"], "writing the tests", run.where())
                spend = caller["spend"]
                self.assertIsInstance(spend, dict, run.where())
                self.assertEqual(spend.get("cost", spend.get("costUsd")), 0.42, run.where())
                self.assertIn(spend.get("tokens"), (SPEND["tokens"], 1540), run.where())
                self.assertTrue(SILENT_S - 1 <= float(caller["silentFor"]) <= SILENT_S + 3,
                                run.where())
                first = self.first_help(run)
                self.assertEqual((first[:1], option(first, "--session"), option(first, "--state")),
                                 (["session-state"], SESSION, "working"), run.where())

    def test_an_agent_the_board_holds_no_session_of_is_told_null_and_offered_the_start(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.home(stack, ScriptedSessionBoard(session=None))
                self.assertIsNone(self.caller(run)["session"], run.where())
                first = self.first_help(run)
                self.assertEqual((first[:1], option(first, "--agent")),
                                 (["session-start"], AGENT), run.where())

    def test_an_agent_whose_session_ended_is_told_so_and_offered_the_start(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.home(stack, ScriptedSessionBoard(session=a_session(ended=True,
                                                                              silent_s=600)))
                self.assertEqual(self.caller(run)["session"],
                                 {"id": SESSION, "status": "ended", "role": "RED"}, run.where())
                first = self.first_help(run)
                self.assertEqual((first[:1], option(first, "--agent")),
                                 (["session-start"], AGENT), run.where())

    def test_an_agent_the_board_cannot_say_of_is_told_unknown_and_offered_no_report(self):
        for stack in CLIENT_SCRIPTS:
            for failure in READ_FAILURES:
                with self.subTest(client=stack, read=failure):
                    run = self.home(stack, ScriptedSessionBoard(read=failure))
                    self.assertEqual(self.caller(run)["session"], "unknown", run.where())
                    self.assertEqual(session_lines(run.axi), [], run.where())

    def test_the_home_view_without_an_id_is_as_it_was(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.home(stack, ScriptedSessionBoard(session=a_session(silent_s=SILENT_S)),
                                argv=[])
                self.assertNotIn("caller", run.axi, run.where())
                self.assertEqual(run.board.session_reads(), [], run.where())
                self.assertEqual(session_lines(run.axi), [], run.where())

    def test_the_home_view_with_an_id_adds_caller_and_no_other_field(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                without = self.home(stack, ScriptedSessionBoard(session=a_session()), argv=[])
                run = self.home(stack, ScriptedSessionBoard(session=a_session()))
                self.assertEqual(set(run.axi), set(without.axi) | {"caller"}, run.where())
                same = [k for k in without.axi if k not in ("help", "context")]
                self.assertEqual({k: run.axi[k] for k in same if k in run.axi},
                                 {k: without.axi[k] for k in same}, run.where())


if __name__ == "__main__":
    unittest.main()
