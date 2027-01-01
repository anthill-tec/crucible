"""An agent whose session has gone quiet is warned by its next answer, with
the command that puts it right; one that reports in time is never warned.

The feature: the board takes an agent's session for lost once it has been
silent for the project's `tombstoneAfterMs` (300 s unless the project set its
own). From half that time, the next answer the agent gets carries one more
warning: how long the session has been silent, when the board takes it for
lost, and the `session-state --session <id> --state working` command that
says it is at work. Past the whole time the warning says the board has taken
it for lost, and the same command brings it back.

- Never for an orchestrator's session (by its role or its actor: the board
  never takes one for lost), an agent with no session, or an ended one.
- Never on the answers of `session-state`, `session-spend` and `session-end`:
  they have just reported.
- The silence is the session's before the call: the read comes before the
  verb's own first request.
- The project's thresholds are read from the projects' answer only when the
  session is open and has been silent for a second or more; both reads are
  bounded by a few seconds in all.

The python client's real `main()` runs in process against the scripted
board of `tests/client/session_report_board.py`; one case runs on all seven
clients. No socket is opened and no clock is slept on: the board answers a
`lastSeen` that far behind the real clock.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_a_silent_session_is_warned_by_the_next_answer
"""

import shutil
import tempfile
import time
import unittest
from unittest import mock

from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.session_report_board import (
    AGENT,
    DEFAULT_LOST_AFTER_S,
    SESSION,
    ScriptedSessionBoard,
    a_session,
    drive,
    numbers_in,
    silence_warnings,
    warning_texts,
    write_project,
)

REGISTER = ["register", "--agent", AGENT, "--role", "RED", "--cycle", "5"]

#: The real clock, the board's own, kept before a test moves the client's.
_REAL_TIME = time.time
HALF = DEFAULT_LOST_AFTER_S / 2

#: How far the silence a client measures may stand from the one scripted:
#: the call itself takes a moment.
SLACK_S = 3


class ASilentSessionIsWarnedByTheNextAnswerTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="session-silence-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def run_on(self, argv, board, stack="python"):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, board,
                     project_dir_variable=project_dir_variable(stack))

    def register(self, session, liveness=None, stack="python"):
        return self.run_on(REGISTER, ScriptedSessionBoard(session=session, liveness=liveness),
                           stack)

    def assert_not_warned(self, run):
        self.assertEqual(run.code, 0, run.where())
        self.assertEqual(silence_warnings(run.axi), [], run.where())
        self.assertEqual(run.axi.get("warnings"), [], run.where())

    def assert_warned_once(self, run, silent_s):
        """One warning more than a session that reported a moment ago gets,
        naming the command that puts it right, and how long it was silent."""
        self.assertEqual(run.code, 0, run.where())
        warned = silence_warnings(run.axi)
        self.assertEqual(len(warned), 1, f"one warning naming `session-state --session "
                                         f"{SESSION} --state working`: {run.where()}")
        self.assertEqual(len(warning_texts(run.axi)), 1, run.where())
        said = numbers_in(warned[0])
        self.assertTrue(any(silent_s - 1 <= n <= silent_s + SLACK_S for n in said),
                        f"says it was silent for about {silent_s} s: {warned[0]!r}")
        return warned[0]

    # -- the threshold, from both sides ------------------------------------

    def test_a_session_silent_just_under_half_the_time_is_not_warned(self):
        self.assert_not_warned(self.register(a_session(silent_s=HALF - 2)))

    def test_a_session_that_reported_a_moment_ago_is_not_warned(self):
        self.assert_not_warned(self.register(a_session(silent_s=0)))

    def test_a_session_silent_just_over_half_the_time_is_warned_with_the_command_that_puts_it_right(self):
        silent = int(HALF + 2)
        text = self.assert_warned_once(self.register(a_session(silent_s=silent)), silent)
        lost_in = DEFAULT_LOST_AFTER_S - silent
        self.assertTrue(any(n == DEFAULT_LOST_AFTER_S or lost_in - SLACK_S <= n <= lost_in
                            for n in numbers_in(text)),
                        f"says when the board takes it for lost ({DEFAULT_LOST_AFTER_S} s, "
                        f"or in about {lost_in} s): {text!r}")

    def test_a_session_silent_past_the_whole_time_is_told_the_board_took_it_for_lost(self):
        silent = DEFAULT_LOST_AFTER_S + 10
        run = self.register(a_session(silent_s=silent, status="abandoned"))
        text = self.assert_warned_once(run, silent)
        self.assertIn("lost", text.lower(), text)

    def test_a_project_with_its_own_threshold_warns_from_half_of_it(self):
        own = {"staleAfterMs": 30_000, "tombstoneAfterMs": 60_000, "pruneAfterMs": 120_000}
        with self.subTest(silent="just over half of 60 s"):
            self.assert_warned_once(self.register(a_session(silent_s=32), own), 32)
        with self.subTest(silent="just under half of 60 s"):
            self.assert_not_warned(self.register(a_session(silent_s=28), own))
        longer = {"tombstoneAfterMs": 1_000_000}
        with self.subTest(silent="over half the default, under half the project's own"):
            self.assert_not_warned(self.register(a_session(silent_s=HALF + 20), longer))

    # -- who is never warned -----------------------------------------------

    def test_an_orchestrators_session_is_never_warned(self):
        cases = {"by its role": a_session(silent_s=400, role="ORCHESTRATOR"),
                 "by its actor": a_session(silent_s=400, actor="orchestrator")}
        for name, session in cases.items():
            with self.subTest(orchestrator=name):
                self.assert_not_warned(self.register(session))

    def test_an_agent_with_no_session_or_an_ended_one_is_never_warned(self):
        for name, session in (("none", None), ("ended", a_session(silent_s=400, ended=True))):
            with self.subTest(session=name):
                self.assert_not_warned(self.register(session))

    def test_the_session_commands_answers_are_never_warned(self):
        silent = a_session(silent_s=HALF + 50)
        for argv in (["session-state", "--agent", AGENT, "--state", "working"],
                     ["session-spend", "--agent", AGENT, "--cost-usd", "0.25"],
                     ["session-end", "--agent", AGENT, "--end-state", "done"]):
            with self.subTest(verb=argv[0]):
                self.assert_not_warned(self.run_on(argv, ScriptedSessionBoard(session=silent)))

    # -- the answers that do warn ------------------------------------------

    def test_the_other_answers_to_a_silent_agent_are_warned(self):
        silent = int(HALF + 30)
        for argv in (REGISTER, ["unregister", "--agent", AGENT], ["--agent", AGENT]):
            with self.subTest(call=argv[0]):
                run = self.run_on(argv, ScriptedSessionBoard(session=a_session(silent_s=silent)))
                self.assert_warned_once(run, silent)

    def test_every_client_warns_a_silent_agent(self):
        silent = int(HALF + 30)
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                self.assert_warned_once(self.register(a_session(silent_s=silent), stack=stack),
                                        silent)

    # -- the board's clock, never the client's -----------------------------
    #
    # Silence is counted on the board's clock: the time in its answer to the
    # session read (the `Date` header, whole seconds) against `lastSeen`. A
    # client clock an hour ahead or behind changes nothing; a board that
    # gives no time gives no warning and no `silentFor`.

    def run_skewed(self, argv, board, skew_s, stack="python"):
        """`argv` driven with the client's clock `skew_s` off the board's."""
        with mock.patch("time.time", side_effect=lambda: _REAL_TIME() + skew_s):
            return self.run_on(argv, board, stack)

    def silent_for(self, run):
        caller = run.axi.get("caller")
        self.assertIsInstance(caller, dict, run.where())
        return caller.get("silentFor")

    def test_a_client_clock_an_hour_ahead_never_warns_a_session_that_just_reported(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                board = ScriptedSessionBoard(session=a_session(silent_s=1), clock=_REAL_TIME)
                self.assert_not_warned(self.run_skewed(REGISTER, board, 3600, stack))
        home = self.run_skewed(["--agent", AGENT],
                               ScriptedSessionBoard(session=a_session(silent_s=1),
                                                    clock=_REAL_TIME), 3600)
        self.assertIn(self.silent_for(home), (0, 1, 2), home.where())

    def test_a_client_clock_an_hour_behind_still_warns_a_session_the_board_saw_go_quiet(self):
        silent = int(HALF + 50)
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                board = ScriptedSessionBoard(session=a_session(silent_s=silent),
                                             clock=_REAL_TIME)
                self.assert_warned_once(self.run_skewed(REGISTER, board, -3600, stack), silent)
        home = self.run_skewed(["--agent", AGENT],
                               ScriptedSessionBoard(session=a_session(silent_s=silent),
                                                    clock=_REAL_TIME), -3600)
        self.assertTrue(silent - 1 <= (self.silent_for(home) or -1) <= silent + SLACK_S,
                        home.where())

    def test_a_board_that_gives_no_time_gives_no_warning_and_no_silent_for(self):
        for stack in CLIENT_SCRIPTS:
            with self.subTest(client=stack):
                board = ScriptedSessionBoard(session=a_session(silent_s=HALF + 100),
                                             dated=False)
                self.assert_not_warned(self.run_on(REGISTER, board, stack))
        home = self.run_on(["--agent", AGENT],
                           ScriptedSessionBoard(session=a_session(silent_s=HALF + 100),
                                                dated=False))
        self.assertEqual(home.code, 0, home.where())
        self.assertIsNone(self.silent_for(home), home.where())
        self.assertEqual(silence_warnings(home.axi), [], home.where())

    def test_a_report_made_within_the_second_the_board_dates_its_answer_is_silent_for_naught(self):
        # The header has whole seconds: `lastSeen` 900 ms after the second the
        # board writes in `Date` is no silence at all, never one below 0.
        second = float(int(_REAL_TIME()))
        for skew in (0, 3600, -3600):
            with self.subTest(client_clock_off_by_s=skew):
                board = ScriptedSessionBoard(session=a_session(silent_s=-0.9),
                                             clock=lambda: second)
                home = self.run_skewed(["--agent", AGENT], board, skew)
                self.assertEqual(home.code, 0, home.where())
                self.assertEqual(self.silent_for(home), 0, home.where())
                self.assertEqual(silence_warnings(home.axi), [], home.where())

    # -- the reads ---------------------------------------------------------

    def test_the_silence_is_read_before_the_verbs_own_first_request(self):
        run = self.register(a_session(silent_s=HALF + 30))
        requests = run.board.requests
        reads = [i for i, r in enumerate(requests) if r["route"].endswith("/sessions")]
        self.assertEqual(len(reads), 1, run.where())
        self.assertLess(reads[0], run.board.first_other_request(), run.where())

    def test_the_projects_thresholds_are_read_only_for_an_open_session_silent_a_second_or_more(self):
        for name, session, reads in (("none", None, 0),
                                     ("a moment ago", a_session(silent_s=0), 0),
                                     ("ended", a_session(silent_s=400, ended=True), 0),
                                     ("silent", a_session(silent_s=HALF + 30), 1)):
            with self.subTest(session=name):
                run = self.register(session)
                self.assertEqual(len(run.board.session_reads()), 1, run.where())
                self.assertEqual(len(run.board.project_reads()), reads, run.where())

    def test_both_reads_are_bounded_by_a_few_seconds_in_all(self):
        run = self.register(a_session(silent_s=HALF + 30))
        bounds = ([timeout for _query, timeout in run.board.session_reads()]
                  + [r["timeout"] for r in run.board.project_reads()])
        self.assertEqual(len(bounds), 2, f"the session read and the projects': {run.where()}")
        self.assertTrue(all(isinstance(b, (int, float)) and b > 0 for b in bounds),
                        f"each read is bounded: {bounds!r}")
        self.assertLessEqual(sum(bounds), 6, f"a few seconds in all: {bounds!r}")


if __name__ == "__main__":
    unittest.main()
