"""Every value a client puts into a line it offers is quoted for a shell, so
the line runs as it stands: pasted into a shell and parsed by the client,
it gives back the very id the answer held.

The feature: an agent copies a line of `help[]`, or the command a warning
names, and runs it. An id the board holds may be anything its caller chose:
a space, a quote, `$(x)`, a leading dash. Unquoted, a space splits the id in
two, a quote leaves the line unbalanced, `$(x)` runs a command in the
caller's shell, and a leading dash is read as an option. So every value
filled into a line is quoted in the one way `fix_line` does it, wherever the
line comes from: the report that is due (after `register`, on the home view,
after `unregister`), the warning of silence, and the chain.

How each line is checked: its command (up to ` — `) is split as a POSIX
shell splits it (`shlex.split`), and its words are parsed by the client's
own parser for that verb, which must answer the id the answer was given.
Each client's real `main()` runs in process against the scripted board of
`tests/client/session_report_board.py`; no socket is opened.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_an_offered_value_is_quoted_for_a_shell
"""

import contextlib
import io
import shlex
import shutil
import tempfile
import unittest

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.command_walk import client_verbs
from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.session_report_board import (
    AGENT,
    DEFAULT_LOST_AFTER_S,
    ScriptedSessionBoard,
    a_session,
    drive,
    help_lines,
    warning_texts,
    write_project,
)

#: Agent ids a shell would mangle unquoted: a space, a quote and `$(x)`, a
#: lone quote, a leading dash.
ODD_AGENTS = ('q"$(x) y', "it's", "-lead", "a b")

#: Session ids likewise: the board's are plain, but a line quotes whatever
#: it fills in.
ODD_SESSIONS = ("ses $(x) 1", "-ses-lead", "ses'q")

#: What a parse that the client's parser refused answers.
REFUSED = object()

_VERBS = {}


def verbs_of(stack):
    if stack not in _VERBS:
        _VERBS[stack] = client_verbs(stack, TEST_INSTALL_CLIENTS / CLIENT_SCRIPTS[stack])
    return _VERBS[stack]


def a_session_of(agent=AGENT, session_id=None, **kwargs):
    session = a_session(**kwargs)
    session["agentId"] = agent
    if session_id is not None:
        session["id"] = session_id
    return session


class AnOfferedValueIsQuotedForAShellTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="quoted-line-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)

    def run_on(self, stack, argv, board):
        return drive(CLIENT_SCRIPTS[stack], self.tmpdir, argv, board,
                     project_dir_variable=project_dir_variable(stack))

    # -- reading a line back as a shell and the client would -----------------

    def parsed(self, stack, text, dest):
        """`(words, value)`: `text`, a command, split as a shell splits it
        and parsed by its verb's own parser; `value` is what the parser gives
        `dest`, or `REFUSED`. `words` is None when a shell cannot split it."""
        try:
            words = shlex.split(text)
        except ValueError:
            return None, REFUSED
        subparser = verbs_of(stack).get(words[0]) if words else None
        if subparser is None:
            return words, REFUSED
        with contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            try:
                namespace, _rest = subparser.parse_known_args(words[1:])
            except SystemExit:
                return words, REFUSED
        return words, getattr(namespace, dest, REFUSED)

    def assert_lines_give_back(self, stack, run, flag, value, at_least=1):
        """Every help line of `run` whose command names `flag` gives back
        `value` for it; at least `at_least` of them do."""
        dest = flag.lstrip("-").replace("-", "_")
        checked = []
        for line in help_lines(run.axi):
            head = line.partition(" — ")[0].strip()
            if flag not in head or f"{flag} <orchestrator>" in head:
                # An orchestrator's command offered to an agent names the
                # orchestrator, never the id the answer was given.
                continue
            words, got = self.parsed(stack, head, dest)
            checked.append(head)
            self.assertEqual(got, value, f"`{head}` read back by a shell and the {stack} "
                                         f"parser gives {flag} {got!r} (words {words!r}): "
                                         f"{run.where()}")
        self.assertGreaterEqual(len(checked), at_least,
                                f"a line naming {flag} {value!r}: {run.where()}")

    # -- the report that is due, and the chain ---------------------------------

    def test_the_lines_after_register_give_back_an_agent_id_a_shell_would_mangle(self):
        for stack in CLIENT_SCRIPTS:
            for agent in ODD_AGENTS:
                with self.subTest(client=stack, agent=agent, session="none"):
                    run = self.run_on(stack, ["register", f"--agent={agent}", "--role", "RED",
                                              "--cycle", "5"], ScriptedSessionBoard())
                    self.assertEqual(run.code, 0, run.where())
                    # The session's start that is due, and the chain's check.
                    self.assert_lines_give_back(stack, run, "--agent", agent, at_least=2)
                with self.subTest(client=stack, agent=agent, session="open"):
                    run = self.run_on(stack, ["register", f"--agent={agent}", "--role", "RED",
                                              "--cycle", "5"],
                                      ScriptedSessionBoard(session=a_session_of(agent)))
                    self.assertEqual(run.code, 0, run.where())
                    self.assert_lines_give_back(stack, run, "--agent", agent, at_least=2)

    def test_the_home_views_lines_give_back_an_agent_id_a_shell_would_mangle(self):
        for stack in CLIENT_SCRIPTS:
            for agent in ODD_AGENTS:
                with self.subTest(client=stack, agent=agent):
                    run = self.run_on(stack, [f"--agent={agent}"],
                                      ScriptedSessionBoard(session=a_session_of(agent)))
                    self.assertEqual(run.code, 0, run.where())
                    self.assert_lines_give_back(stack, run, "--agent", agent)

    def test_the_end_that_is_due_after_unregister_gives_back_an_agent_id_a_shell_would_mangle(self):
        for stack in CLIENT_SCRIPTS:
            for agent in ODD_AGENTS:
                with self.subTest(client=stack, agent=agent):
                    run = self.run_on(stack, ["unregister", f"--agent={agent}"],
                                      ScriptedSessionBoard(session=a_session_of(agent)))
                    self.assertEqual(run.code, 0, run.where())
                    self.assert_lines_give_back(stack, run, "--agent", agent)

    def test_the_report_that_is_due_gives_back_a_session_id_a_shell_would_mangle(self):
        for stack in CLIENT_SCRIPTS:
            for session in ODD_SESSIONS:
                with self.subTest(client=stack, session=session):
                    run = self.run_on(stack, ["register", "--agent", AGENT, "--role", "RED",
                                              "--cycle", "5"],
                                      ScriptedSessionBoard(session=a_session_of(
                                          session_id=session)))
                    self.assertEqual(run.code, 0, run.where())
                    self.assert_lines_give_back(stack, run, "--session", session)

    # -- the warning of silence -------------------------------------------------

    def test_the_command_the_warning_of_silence_names_gives_back_its_session_id(self):
        silent = DEFAULT_LOST_AFTER_S // 2 + 30
        for stack in CLIENT_SCRIPTS:
            for session in ODD_SESSIONS:
                with self.subTest(client=stack, session=session):
                    run = self.run_on(stack, ["register", "--agent", AGENT, "--role", "RED",
                                              "--cycle", "5"],
                                      ScriptedSessionBoard(session=a_session_of(
                                          session_id=session, silent_s=silent)))
                    self.assertEqual(run.code, 0, run.where())
                    warned = [t for t in warning_texts(run.axi) if "session-state" in t]
                    self.assertEqual(len(warned), 1, run.where())
                    command = warned[0][warned[0].index("session-state"):]
                    words, got = self.parsed(stack, command, "session")
                    self.assertEqual(got, session,
                                     f"the warning's command {command!r}, read back by a "
                                     f"shell and the {stack} parser, gives --session {got!r} "
                                     f"(words {words!r})")


if __name__ == "__main__":
    unittest.main()
