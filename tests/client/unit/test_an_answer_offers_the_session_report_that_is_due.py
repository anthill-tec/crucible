"""An answer offers the session report that is due, and only when the board
has said what is due.

The feature: an agent that reports its own session learns from `help[]` alone
which report comes next. A call that names an agent (`--agent`) reads that
agent's newest session from the board (`GET …/sessions?newestOf=<id>`)
before the verb's own first request, and:

- `register` offers `session-start` (the caller's id and role filled in) only
  when the board confirms the agent has no open session; with an open one
  (or one the board took for lost, which a report brings back) it offers
  `session-state … --state working`; when the board can't say, neither. The
  reporting line counts among the two lines an answer may grow by, and
  stands first of them.
- the session commands name the next report: `session-start` the state and
  the spend; `session-state working` the spend and *blocked*; *blocked*
  *working*; `session-spend` the state and the end; `session-end`
  `unregister` and no session command.
- `unregister` with an open session names `session-end`; with none, or when
  the board can't say, no session command.
- a refusal offers no session report.

Each client's real `main()` runs in process, its transport the scripted board
of `tests/client/session_report_board.py`; no socket is opened.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_an_answer_offers_the_session_report_that_is_due
"""

import shutil
import tempfile
import unittest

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

REGISTER = ["register", "--agent", AGENT, "--role", "RED", "--cycle", "5"]


class AnAnswerOffersTheSessionReportThatIsDueTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="session-offer-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def run_on(self, stack, argv, board, env=None):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, board, env=env)

    def assert_offers_only(self, run, verb, **flags):
        """The answer names exactly one session command, `verb`, with `flags`'
        values, and no placeholder left in it."""
        lines = session_lines(run.axi)
        self.assertEqual([words[0] for _line, words in lines], [verb], run.where())
        words = lines[0][1]
        for flag, value in flags.items():
            self.assertEqual(option(words, flag), value, f"{flag}: {run.where()}")
        self.assertFalse([w for w in words if "<" in w], f"filled in: {run.where()}")

    # -- the read -----------------------------------------------------------

    def test_a_register_reads_the_agents_newest_session_before_its_own_first_request(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, REGISTER, ScriptedSessionBoard())
                self.assertEqual(run.code, 0, run.where())
                reads = run.board.session_reads()
                self.assertEqual(len(reads), 1, f"one session read: {run.where()}")
                self.assertEqual(reads[0][0].get("newestOf"), [AGENT], run.where())
                read_at = next(i for i, r in enumerate(run.board.requests)
                               if r["route"].endswith("/sessions"))
                self.assertLess(read_at, run.board.first_other_request(),
                                f"the read comes before the registration: {run.where()}")

    # -- register -----------------------------------------------------------

    def test_a_register_with_no_session_on_the_board_offers_the_sessions_start_with_the_callers_ids(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, REGISTER, ScriptedSessionBoard(session=None))
                self.assertEqual(len(run.board.session_reads()), 1,
                                 f"offered on the board's word: {run.where()}")
                self.assert_offers_only(run, "session-start", **{"--agent": AGENT,
                                                                 "--role": "RED"})

    def test_a_register_whose_newest_session_ended_offers_the_sessions_start(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                board = ScriptedSessionBoard(session=a_session(ended=True, silent_s=900))
                run = self.run_on(stack, REGISTER, board)
                self.assertEqual(len(run.board.session_reads()), 1, run.where())
                self.assert_offers_only(run, "session-start", **{"--agent": AGENT,
                                                                 "--role": "RED"})

    def test_a_register_with_an_open_session_offers_working_and_never_the_start(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, REGISTER, ScriptedSessionBoard(session=a_session()))
                self.assert_offers_only(run, "session-state", **{"--session": SESSION,
                                                                 "--state": "working"})

    def test_a_register_whose_session_the_board_took_for_lost_offers_working_and_never_the_start(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                board = ScriptedSessionBoard(session=a_session(status="abandoned",
                                                               silent_s=400))
                run = self.run_on(stack, REGISTER, board)
                self.assert_offers_only(run, "session-state", **{"--session": SESSION,
                                                                 "--state": "working"})

    def test_a_register_when_the_board_cannot_say_offers_no_session_report(self):
        for stack in CLIENT_SCRIPTS:
            for failure in READ_FAILURES:
                with self.subTest(client=stack, read=failure):
                    run = self.run_on(stack, REGISTER, ScriptedSessionBoard(read=failure))
                    self.assertEqual(run.code, 0, run.where())
                    self.assertIs(run.axi.get("ok"), True, run.where())
                    self.assertEqual(session_lines(run.axi), [], run.where())

    def test_the_reporting_line_stands_first_of_the_two_lines_an_answer_grows_by(self):
        # register's own help names `test`; the chain adds two lines at most,
        # the reporting line first, then `check`.
        cases = {"no session": (None, "session-start"),
                 "an open session": (a_session(), "session-state")}
        for name, (session, verb) in cases.items():
            with self.subTest(board=name):
                run = self.run_on("python", REGISTER, ScriptedSessionBoard(session=session))
                verbs = [command_of(line)[0] for line in help_lines(run.axi)]
                self.assertEqual(verbs, ["test", verb, "check"], run.where())

    # -- the session commands -----------------------------------------------

    def session_verbs_named(self, run):
        return [(words[0], option(words, "--session"), option(words, "--state"))
                for _line, words in session_lines(run.axi)]

    def test_a_session_start_names_the_state_and_the_spend_and_never_the_start(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, ["session-start", "--agent", AGENT, "--role", "RED"],
                                  ScriptedSessionBoard(session=None))
                named = self.session_verbs_named(run)
                self.assertIn(("session-state", SESSION, "working"), named, run.where())
                self.assertIn(("session-spend", SESSION, None), named, run.where())
                self.assertNotIn("session-start", [n[0] for n in named], run.where())

    def test_a_working_state_names_the_spend_and_blocked(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, ["session-state", "--session", SESSION,
                                          "--state", "working"],
                                  ScriptedSessionBoard(session=a_session()))
                named = self.session_verbs_named(run)
                self.assertIn(("session-spend", SESSION, None), named, run.where())
                self.assertIn(("session-state", SESSION, "blocked"), named, run.where())
                self.assertNotIn("session-start", [n[0] for n in named], run.where())

    def test_a_blocked_state_names_working(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, ["session-state", "--session", SESSION,
                                          "--state", "blocked"],
                                  ScriptedSessionBoard(session=a_session()))
                named = self.session_verbs_named(run)
                self.assertIn(("session-state", SESSION, "working"), named, run.where())
                self.assertNotIn("session-start", [n[0] for n in named], run.where())

    def test_a_spend_names_the_state_and_the_end(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, ["session-spend", "--session", SESSION,
                                          "--cost-usd", "0.25"],
                                  ScriptedSessionBoard(session=a_session()))
                named = self.session_verbs_named(run)
                self.assertIn("session-state", [n[0] for n in named if n[1] == SESSION],
                              run.where())
                self.assertIn(("session-end", SESSION, None), named, run.where())

    def test_a_session_end_names_unregister_and_no_session_command(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, ["session-end", "--agent", AGENT, "--end-state", "done"],
                                  ScriptedSessionBoard(session=a_session()))
                self.assertEqual(session_lines(run.axi), [], run.where())
                unregisters = [command_of(line) for line in help_lines(run.axi)
                               if command_of(line)[:1] == ["unregister"]]
                self.assertEqual(len(unregisters), 1, run.where())
                self.assertEqual(option(unregisters[0], "--agent"), AGENT, run.where())

    # -- unregister ---------------------------------------------------------

    def test_an_unregister_with_an_open_session_names_its_end(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, ["unregister", "--agent", AGENT],
                                  ScriptedSessionBoard(session=a_session()))
                self.assertEqual(len(run.board.session_reads()), 1, run.where())
                lines = session_lines(run.axi)
                self.assertEqual([words[0] for _l, words in lines], ["session-end"],
                                 run.where())
                words = lines[0][1]
                self.assertTrue(option(words, "--session") == SESSION
                                or option(words, "--agent") == AGENT,
                                f"the end names this session or agent: {run.where()}")
                self.assertFalse([w for w in words if "<" in w], run.where())

    def test_an_unregister_with_no_open_session_names_no_session_command(self):
        boards = {"none": lambda: ScriptedSessionBoard(session=None),
                  "ended": lambda: ScriptedSessionBoard(session=a_session(ended=True)),
                  **{f"read {f}": (lambda f=f: ScriptedSessionBoard(read=f))
                     for f in READ_FAILURES}}
        for stack in CLIENT_SCRIPTS:
            for name, board in boards.items():
                with self.subTest(client=stack, board=name):
                    run = self.run_on(stack, ["unregister", "--agent", AGENT], board())
                    self.assertEqual(run.code, 0, run.where())
                    self.assertEqual(session_lines(run.axi), [], run.where())

    # -- a refusal ----------------------------------------------------------

    def test_a_refused_register_offers_no_session_report(self):
        for stack in CLIENT_SCRIPTS:
            for name, session in (("none", None), ("open", a_session())):
                with self.subTest(client=stack, session=name):
                    board = ScriptedSessionBoard(session=session, register="refused")
                    run = self.run_on(stack, REGISTER, board)
                    self.assertEqual(run.code, 1, run.where())
                    self.assertIs(run.axi.get("ok"), False, run.where())
                    self.assertEqual(session_lines(run.axi), [], run.where())


if __name__ == "__main__":
    unittest.main()
