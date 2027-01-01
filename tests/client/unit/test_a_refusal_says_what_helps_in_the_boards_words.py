"""A refused answer says what helps, in the board's words and the client's
commands: never a server address on any channel, and never "check the
Crucible server is running" unless the board was never reached.

The feature, on every client:

- Whatever a client prints of a refusal, on stdout or stderr, holds the
  board's words and none of its addresses or its `help`: the plain line's
  `error=` on stderr is the envelope's `error`, its form as it was.
- What helps after a failure:
  - the board was never reached (`resend: yes`, nothing answered): check
    the Crucible server is running / reachable;
  - the board was busy (503): it was busy and kept nothing, and the same
    call again; never a check of whether it runs;
  - the board refused (4xx) with no help of its own: the read that shows
    the state in question, or the verb's `--help`; never a check of whether
    it runs;
  - the call was sent and its answer lost (`resend: check`): first, the
    read that shows whether it was stored, its ids filled in: the home view
    with `--agent <id>` for a session verb. `orchestrator-event`'s note no
    command shows (`activity` was tried on a real board): its first line says
    so in words, offers no command as the proof, and names the project's
    page.

Each client's real `main()` runs in process; its transport is
`tests/client/resend_faults.py`'s `FaultyTransport`, which fails every
request the same way. No socket is opened. The same on a real board is in
the fleet integration module `test_a_refused_answer_says_whether_to_send_it_again`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_a_refusal_says_what_helps_in_the_boards_words
"""

import re
import shlex
import shutil
import tempfile
import unittest

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.command_walk import client_verbs, named_commands, server_addresses
from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.resend_faults import FaultyTransport, answered_with
from tests.client.session_report_board import (
    AGENT,
    drive,
    help_lines,
    human_lines,
    write_project,
)

ORCHESTRATOR = "helps-orchestrator"
COMMIT = "deadbeef0000"

#: One call of each verb that talks to the board and starts no process,
#: `{verb: argv}`: the session verbs, the orchestrator's records, the
#: project's facts, the releases, the plan and cycle verbs, and the reads.
CALLS = {
    "session-start": ["session-start", "--agent", AGENT, "--role", "RED"],
    "session-state": ["session-state", "--agent", AGENT, "--state", "working"],
    "session-spend": ["session-spend", "--agent", AGENT, "--cost-usd", "0.25"],
    "session-end": ["session-end", "--agent", AGENT, "--end-state", "done"],
    "orchestrator-event": ["orchestrator-event", "--agent", ORCHESTRATOR, "--type", "note",
                           "--text", "helps"],
    "quota": ["quota", "--agent", ORCHESTRATOR, "--provider", "anthropic", "--plan", "max",
              "--window", "week", "--used-percent", "37.5", "--resets-at", "1798761600000"],
    "project-meta": ["project-meta", "--set", "OWNER=helps", "--agent", ORCHESTRATOR],
    "release-propose": ["release-propose", "--label", "9.1.0", "--target", "2027-03-01",
                        "--agent", ORCHESTRATOR],
    "release-start": ["release-start", "--label", "9.1.0", "--commit", COMMIT,
                      "--agent", ORCHESTRATOR],
    "milestone": ["milestone", "--type", "release", "--label", "9.1.0", "--commit", COMMIT,
                  "--agent", ORCHESTRATOR],
    "cycle-add": ["cycle-add", "x", "--plan", "999", "--kind", "fix", "--agent", ORCHESTRATOR],
    "cycle-done": ["cycle-done", "999", "--agent", ORCHESTRATOR],
    "cycle-activate": ["cycle-activate", "999", "--agent", ORCHESTRATOR],
    "plan-file": ["plan-file", "--cr", "HELPS-1", "--cycle", "a", "--cycle-kind", "red-green",
                  "--release", "9.1.0", "--wave", "1", "--title", "helps",
                  "--agent", ORCHESTRATOR],
    "cr-plan": ["cr-plan", "--cr", "HELPS-1", "--release", "9.1.0", "--wave", "1",
                "--title", "helps", "--agent", ORCHESTRATOR],
    "register": ["register", "--agent", ORCHESTRATOR, "--role", "ORCHESTRATOR"],
    "history": ["history"],
    "runs": ["runs", "--cycle", "7"],
    "run": ["run", "evt-helps"],
}

#: A refusal of the board's whose `help` names its addresses.
ADDRESSED_REFUSAL = {
    "ok": False,
    "error": "no plan 999 in this project",
    "help": ["GET /api/v2/projects/<key>/plans?cr=<cr> — the plans of a CR",
             "check the planId and cycleId in the PATCH path "
             "/api/v2/plans/<planId>/cycles/<cycleId>"],
}

#: Words of the board's help that no channel of the client may print.
BOARD_HELP_WORDS = ("PATCH path", "/plans?cr=", "the plans of a CR")

#: The words that tell a caller to check whether the board runs.
SAYS_CHECK_IT_RUNS = re.compile(r"is running|running / reachable|is reachable")

#: The same, said of the board in an `error`: "is Crucible running at ...?".
SAYS_IT_MAY_NOT_RUN = re.compile(r"is running|running / reachable|is reachable|"
                                 r"is Crucible running")

#: A 503 whose words do not say busy: the status decides, never the words.
UNWORDED_503 = {"ok": False, "error": "Service Unavailable"}

_PLAIN_ERROR = re.compile(r" error=(.*)$")

#: The read whose answer shows whether a lost write was stored, by verb:
#: `(what the first help line's command is, as words)`; `{agent}` is the
#: call's agent.
READ_AFTER_A_LOST_WRITE = {
    "session-start": ("--agent", "{agent}"),
    "session-state": ("--agent", "{agent}"),
    "session-spend": ("--agent", "{agent}"),
    "session-end": ("--agent", "{agent}"),
}


class ARefusalSaysWhatHelpsInTheBoardsWordsTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="refusal-helps-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def calls(self, stack):
        verbs = client_verbs(stack, TEST_INSTALL_CLIENTS / CLIENT_SCRIPTS[stack])
        return {verb: argv for verb, argv in CALLS.items() if verb in verbs}, verbs

    def run_on(self, stack, argv, transport):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, transport,
                     project_dir_variable=project_dir_variable(stack))

    # -- S5: the board's words on every channel, none of its addresses ------------

    def test_a_refusals_stderr_holds_the_boards_words_and_none_of_its_addresses_or_help(self):
        for stack in CLIENT_SCRIPTS:
            calls, _verbs = self.calls(stack)
            for verb, argv in calls.items():
                with self.subTest(client=stack, verb=verb):
                    run = self.run_on(stack, argv,
                                      FaultyTransport(answered_with(404, ADDRESSED_REFUSAL)))
                    self.assertIs(run.axi.get("ok"), False, run.where())
                    err = "\n".join(human_lines(run.err))
                    self.assertEqual(server_addresses(err), [], f"stderr: {run.where()}")
                    self.assertEqual([w for w in BOARD_HELP_WORDS if w in err], [],
                                     f"the board's help on stderr: {run.where()}")
                    self.assertEqual(server_addresses(str(run.axi.get("error") or "")), [],
                                     run.where())

    def test_the_plain_lines_error_is_the_envelopes_error(self):
        for stack in CLIENT_SCRIPTS:
            calls, _verbs = self.calls(stack)
            for verb, argv in calls.items():
                with self.subTest(client=stack, verb=verb):
                    run = self.run_on(stack, argv,
                                      FaultyTransport(answered_with(404, ADDRESSED_REFUSAL)))
                    plain = [m.group(1) for line in human_lines(run.err)
                             if "ok=False" in line
                             for m in [_PLAIN_ERROR.search(line)] if m]
                    for said in plain:
                        self.assertEqual(said, str(run.axi.get("error")),
                                         f"the plain line's error= is the envelope's: "
                                         f"{run.where()}")

    # -- S7: what helps after a failure ---------------------------------------------

    def assert_never_says_check_it_runs(self, run):
        said = [line for line in help_lines(run.axi) if SAYS_CHECK_IT_RUNS.search(line)]
        self.assertEqual(said, [], f"the board answered: {run.where()}")

    def test_a_busy_board_says_it_was_busy_and_to_send_the_same_call_again(self):
        for stack in CLIENT_SCRIPTS:
            calls, _verbs = self.calls(stack)
            for verb, argv in calls.items():
                for name, fault in (("the board's busy answer", "a busy board (503)"),
                                    ("a 503 in other words", answered_with(503, UNWORDED_503))):
                    with self.subTest(client=stack, verb=verb, answer=name):
                        run = self.run_on(stack, argv, FaultyTransport(fault))
                        self.assertIs(run.axi.get("ok"), False, run.where())
                        self.assert_never_says_check_it_runs(run)
                        busy = [line for line in help_lines(run.axi)
                                if "busy" in line and "again" in line]
                        self.assertEqual(len(busy), 1, f"one line: busy, kept nothing, the "
                                                       f"same call again: {run.where()}")

    def test_a_refusal_with_no_help_of_the_boards_names_a_command_and_never_says_check_it_runs(self):
        bare = {"ok": False, "error": "the board refused the call"}
        for stack in CLIENT_SCRIPTS:
            calls, verbs = self.calls(stack)
            for verb, argv in calls.items():
                for status in (400, 404, 409):
                    with self.subTest(client=stack, verb=verb, status=status):
                        run = self.run_on(stack, argv, FaultyTransport(answered_with(status,
                                                                                     bare)))
                        self.assertIs(run.axi.get("ok"), False, run.where())
                        self.assert_never_says_check_it_runs(run)
                        self.assertTrue(named_commands(help_lines(run.axi), verbs),
                                        f"a read or the verb's --help: {run.where()}")

    def test_a_board_never_reached_is_said_to_be_checked_for_whether_it_runs(self):
        for stack in CLIENT_SCRIPTS:
            calls, _verbs = self.calls(stack)
            for verb, argv in calls.items():
                with self.subTest(client=stack, verb=verb):
                    run = self.run_on(stack, argv, FaultyTransport("a refused connection"))
                    self.assertEqual(run.axi.get("resend"), "yes", run.where())
                    told = help_lines(run.axi) + [str(run.axi.get("error") or "")]
                    said = [text for text in told if SAYS_IT_MAY_NOT_RUN.search(text)]
                    self.assertGreaterEqual(len(said), 1, run.where())

    def test_a_line_of_words_is_never_completed_as_a_command(self):
        # rust has a `check` verb that needs `--crate`: the words "check the
        # Crucible server is running" begin with it, and stay words.
        calls, _verbs = self.calls("rust")
        checked = 0
        for verb, argv in calls.items():
            with self.subTest(client="rust", verb=verb):
                run = self.run_on("rust", argv, FaultyTransport("a refused connection"))
                said = [line for line in help_lines(run.axi)
                        if line.startswith("check ") and "Crucible server" in line]
                for line in said:
                    self.assertTrue(line.startswith("check the Crucible server is running"),
                                    f"the words as written: {run.where()}")
                    self.assertNotIn("--crate", line, f"words, not a command: {run.where()}")
                checked += len(said)
        self.assertGreater(checked, 0, "a board never reached says to check it runs")

    def test_a_write_whose_answer_was_lost_names_first_the_read_that_shows_whether_it_was_stored(self):
        for stack in CLIENT_SCRIPTS:
            calls, verbs = self.calls(stack)
            for verb, read in READ_AFTER_A_LOST_WRITE.items():
                if verb not in calls:
                    continue
                argv = calls[verb]
                agent = argv[argv.index("--agent") + 1]
                expected = [word.format(agent=agent) for word in read]
                with self.subTest(client=stack, verb=verb):
                    run = self.run_on(stack, argv,
                                      FaultyTransport("a connection cut with no answer"))
                    self.assertEqual(run.axi.get("resend"), "check", run.where())
                    lines = help_lines(run.axi)
                    self.assertTrue(lines, run.where())
                    head = lines[0].partition(" — ")[0].strip()
                    words = shlex.split(head)
                    self.assertEqual(words[-len(expected):], expected,
                                     f"the first line is the read `{' '.join(expected)}`: "
                                     f"{run.where()}")
                    self.assertEqual([w for w in words if w in verbs and w != expected[0]], [],
                                     f"the read alone, no write: {run.where()}")

    def test_a_lost_orchestrator_event_says_no_command_shows_it_and_names_the_projects_page(self):
        # No command of a client shows an orchestrator's note stored: the
        # first line says so in words, offers no command as the proof, and
        # names the project's page, with no address in it.
        for stack in CLIENT_SCRIPTS:
            calls, verbs = self.calls(stack)
            with self.subTest(client=stack):
                run = self.run_on(stack, calls["orchestrator-event"],
                                  FaultyTransport("a connection cut with no answer"))
                self.assertEqual(run.axi.get("resend"), "check", run.where())
                lines = help_lines(run.axi)
                self.assertTrue(lines, run.where())
                self.assertEqual(named_commands(lines[:1], verbs), [],
                                 f"no command offered as the proof: {run.where()}")
                self.assertIn("page", lines[0].lower(), f"the project's page: {run.where()}")
                self.assertEqual(server_addresses(lines[0]), [], run.where())
                self.assert_never_says_check_it_runs(run)


if __name__ == "__main__":
    unittest.main()
