"""With `CRUCIBLE_SESSION_WRITER=dispatcher` a dispatcher reports the agent's
session, so no answer offers a session report or warns of silence; and
`session-start` is never offered to an agent whose session is open, or when
the board can't say.

The feature (one writer for a session):

- Under the variable, no answer of any verb, the home view and refusals
  included, names `session-start`, `-state`, `-spend` or `-end`, and none
  warns of silence. No read is made for hints that are not printed. Any other
  value of the variable, or none, is as without it.
- `session-start` is offered only on the board's word that the agent has no
  open session: never with one open (silent, taken for lost, or not), and
  never when the session read fails.
- A session read that fails (refused, a body that is not JSON or not the
  shape of the answer, a timeout, a connection reset) changes nothing else:
  not the verb's outcome, its exit code, its `error`, its other lines or its
  warnings.
- The envelope gains no field: a silent session adds one warning and
  nothing else.

Each client's real `main()` runs in process against the scripted board of
`tests/client/session_report_board.py`; no socket is opened.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_a_dispatcher_reports_the_session_so_no_answer_offers_it
"""

import shutil
import tempfile
import unittest

from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.session_report_board import (
    AGENT,
    DEFAULT_LOST_AFTER_S,
    DISPATCHER,
    READ_FAILURES,
    WRITER_VARIABLE,
    ScriptedSessionBoard,
    a_session,
    drive,
    human_lines,
    session_lines,
    silence_warnings,
    warning_texts,
    write_project,
)

REGISTER = ["register", "--agent", AGENT, "--role", "RED", "--cycle", "5"]
SILENT_S = DEFAULT_LOST_AFTER_S / 2 + 30

#: One call of each kind an agent makes, the verb its answer names, and the
#: exit it owes; the register refused is scripted on the board.
CALLS = (
    ("register", REGISTER, "register", 0, "ok"),
    ("register refused", REGISTER, "register", 1, "refused"),
    ("unregister", ["unregister", "--agent", AGENT], "unregister", 0, "ok"),
    ("session-start", ["session-start", "--agent", AGENT, "--role", "RED"],
     "session-start", 0, "ok"),
    ("session-state", ["session-state", "--agent", AGENT, "--state", "working"],
     "session-state", 0, "ok"),
    ("session-spend", ["session-spend", "--agent", AGENT, "--cost-usd", "0.25"],
     "session-spend", 0, "ok"),
    ("session-end", ["session-end", "--agent", AGENT, "--end-state", "done"],
     "session-end", 0, "ok"),
    ("the home view", [], "status", 0, "ok"),
    ("the home view with an id", ["--agent", AGENT], "status", 0, "ok"),
)


class ADispatcherReportsTheSessionSoNoAnswerOffersItTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="session-writer-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def run_on(self, stack, argv, board, env=None):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, board, env=env,
                     project_dir_variable=project_dir_variable(stack))

    def assert_answered(self, run, verb, code):
        self.assertEqual(run.code, code, run.where())
        self.assertEqual(run.axi.get("verb"), verb, run.where())

    # -- the variable -------------------------------------------------------

    def test_with_the_variable_no_answer_offers_a_session_report_or_warns_of_silence(self):
        for stack in CLIENT_SCRIPTS:
            for name, argv, verb, code, register in CALLS:
                with self.subTest(client=stack, call=name):
                    board = ScriptedSessionBoard(session=a_session(silent_s=SILENT_S),
                                                 register=register)
                    run = self.run_on(stack, argv, board, env={WRITER_VARIABLE: DISPATCHER})
                    self.assert_answered(run, verb, code)
                    self.assertEqual(session_lines(run.axi), [], run.where())
                    self.assertEqual(silence_warnings(run.axi), [], run.where())

    def test_with_the_variable_no_session_answer_offers_the_next_report_after_a_start(self):
        # Even on a board that holds no session, where `register` would offer
        # the start without the variable.
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                run = self.run_on(stack, REGISTER, ScriptedSessionBoard(session=None),
                                  env={WRITER_VARIABLE: DISPATCHER})
                self.assert_answered(run, "register", 0)
                self.assertEqual(session_lines(run.axi), [], run.where())

    def test_with_the_variable_no_read_is_made_for_hints_it_does_not_print(self):
        for name, argv, verb, code, register in CALLS:
            if name == "the home view with an id":
                continue  # it reads the session for its `caller`, not for a hint
            with self.subTest(call=name):
                board = ScriptedSessionBoard(session=a_session(silent_s=SILENT_S),
                                             register=register)
                run = self.run_on("python", argv, board, env={WRITER_VARIABLE: DISPATCHER})
                self.assert_answered(run, verb, code)
                self.assertEqual(run.board.session_reads(), [], run.where())
                self.assertEqual(run.board.project_reads(), [], run.where())

    def test_any_other_value_of_the_variable_is_as_without_it(self):
        for value in ("agent", ""):
            with self.subTest(value=value):
                without = self.run_on("python", REGISTER, ScriptedSessionBoard(session=a_session()))
                run = self.run_on("python", REGISTER, ScriptedSessionBoard(session=a_session()),
                                  env={WRITER_VARIABLE: value})
                self.assert_answered(run, "register", 0)
                self.assertEqual([w[0] for _l, w in session_lines(run.axi)], ["session-state"],
                                 run.where())
                self.assertEqual((run.code, run.axi, human_lines(run.err)),
                                 (without.code, without.axi, human_lines(without.err)),
                                 run.where())

    # -- session-start, never with a session open --------------------------

    def test_session_start_is_never_offered_to_an_agent_whose_session_is_open(self):
        sessions = {"a moment ago": a_session(),
                    "silent": a_session(silent_s=SILENT_S),
                    "taken for lost": a_session(silent_s=DEFAULT_LOST_AFTER_S + 60,
                                                status="abandoned")}
        for stack in CLIENT_SCRIPTS:
            for session_name, session in sessions.items():
                for name, argv, verb, code, register in CALLS:
                    if name == "session-start":
                        continue  # the caller asked for a start: its answer is the start's
                    with self.subTest(client=stack, session=session_name, call=name):
                        board = ScriptedSessionBoard(session=session, register=register)
                        run = self.run_on(stack, argv, board)
                        self.assert_answered(run, verb, code)
                        named = [w[0] for _l, w in session_lines(run.axi)]
                        self.assertNotIn("session-start", named, run.where())

    def test_session_start_is_never_offered_when_the_board_cannot_say(self):
        for stack in CLIENT_SCRIPTS:
            for failure in READ_FAILURES:
                for name, argv, verb, code, register in CALLS:
                    if name in ("session-start", "the home view"):
                        continue
                    with self.subTest(client=stack, read=failure, call=name):
                        board = ScriptedSessionBoard(read=failure, register=register)
                        run = self.run_on(stack, argv, board)
                        self.assert_answered(run, verb, code)
                        named = [w[0] for _l, w in session_lines(run.axi)]
                        self.assertNotIn("session-start", named, run.where())

    # -- a failing read changes nothing ------------------------------------

    def test_a_session_read_that_fails_changes_nothing_else_in_the_answer(self):
        # What the answer is when the board is not asked: the dispatcher's
        # variable for the agent's own commands, a session read that answers
        # a session reported a moment ago for a session command.
        kinds = (
            ("register", REGISTER, "ok",
             lambda: ({WRITER_VARIABLE: DISPATCHER}, ScriptedSessionBoard(session=None))),
            ("register refused", REGISTER, "refused",
             lambda: ({WRITER_VARIABLE: DISPATCHER},
                      ScriptedSessionBoard(session=None, register="refused"))),
            ("unregister", ["unregister", "--agent", AGENT], "ok",
             lambda: ({WRITER_VARIABLE: DISPATCHER}, ScriptedSessionBoard(session=None))),
            ("session-state", ["session-state", "--agent", AGENT, "--state", "working"], "ok",
             lambda: ({}, ScriptedSessionBoard(session=a_session()))),
        )
        for stack in CLIENT_SCRIPTS:
            for name, argv, register, reference in kinds:
                env, board = reference()
                expected = self.run_on(stack, argv, board, env=env)
                for failure in READ_FAILURES:
                    with self.subTest(client=stack, call=name, read=failure):
                        run = self.run_on(stack, argv,
                                          ScriptedSessionBoard(read=failure, register=register))
                        self.assertEqual(run.code, expected.code, run.where())
                        self.assertEqual(run.axi, expected.axi,
                                         f"{run.where()}\nexpected {expected.axi!r}")
                        self.assertEqual(human_lines(run.err), human_lines(expected.err),
                                         run.where())

    # -- no field is new ---------------------------------------------------

    def test_a_silent_session_adds_one_warning_and_no_field(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                fresh = self.run_on(stack, REGISTER, ScriptedSessionBoard(session=a_session()))
                silent = self.run_on(stack, REGISTER,
                                     ScriptedSessionBoard(session=a_session(silent_s=SILENT_S)))
                self.assertEqual(list(silent.axi), list(fresh.axi), silent.where())
                self.assertEqual({k: v for k, v in silent.axi.items() if k != "warnings"},
                                 {k: v for k, v in fresh.axi.items() if k != "warnings"},
                                 silent.where())
                self.assertEqual(len(warning_texts(silent.axi)),
                                 len(warning_texts(fresh.axi)) + 1, silent.where())
                self.assertEqual(len(silence_warnings(silent.axi)), 1, silent.where())


if __name__ == "__main__":
    unittest.main()
