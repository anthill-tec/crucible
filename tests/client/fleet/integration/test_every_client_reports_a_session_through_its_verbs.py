"""Every client reports an agent's session through four verbs: `session-start`,
`session-state`, `session-spend` and `session-end`, built once in a shared
module, so the same report sends the same body from all seven.

- A report is given by flags, one per field, or whole as JSON in the session
  report schema's shape, from a file or from stdin (`--report <file|->`). The
  board receives the same body either way; a field given both ways is refused.
- A field not given is never sent, and a given 0 is sent as 0.
- `session-start` answers the session id the board gives. The later verbs name
  the session by `--session <id>`, or by `--agent <id>`, meaning its open one.
- A report that breaks the schema, JSON that does not parse, and a schema
  version the client does not know are refused before anything is sent,
  naming the field: `ok: false`, the usage exit.
- The board's own refusal is passed through with its error; its help names a
  command of the client, never the board's address; a board that cannot be
  reached answers as `register` does.
- The dispatcher calls the verbs: nothing is registered first, and reporting
  needs no test tool, no coverage package and no configuration beyond the
  board and the project's key.

Every drive is a real subprocess of a client from a scratch copy of the fleet,
against a recording double of the board's session routes
(`tests/client/session_verbs_harness.py`).

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_client_reports_a_session_through_its_verbs
"""

import json
import os
import shutil
import unittest

from tests.client.command_walk import (
    assert_help_names_a_command_and_no_address,
    client_verbs,
)
from tests.client.project_create_harness import (
    CLIENT_SCRIPTS,
    ScratchFleet,
    closed_port_url,
)
from tests.client.session_verbs_harness import (
    BOARD_HELP,
    FULL_REPORTS,
    REFUSED_EXIT,
    SESSION_VERBS,
    STARTED_SESSION,
    USAGE_EXIT,
    SessionBoard,
    body_for,
    drive,
    flags_for,
    json_report,
    make_session_project,
    read_schema,
    scratch_dir,
    why,
    write_report,
)

AGENT = "dispatch-alpha-red"
OTHER_SESSION = "ses-named-by-id-0042"


class _SessionDriveCase(unittest.TestCase):
    """One board double and one scratch fleet per class, the double cleared
    before each test, and one project declaring the double."""

    board: SessionBoard
    fleet: ScratchFleet

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = SessionBoard()
        try:
            cls.fleet = ScratchFleet(cls.board.base_url)
        except BaseException:
            cls.board.close()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.fleet.close()
        cls.board.close()
        super().tearDownClass()

    def setUp(self):
        super().setUp()
        self.board.reset()
        self.root = make_session_project(self.board.base_url)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.scratch = scratch_dir(self)

    def verbs(self, client):
        """`client`'s commands, from its own argparse."""
        return client_verbs(client, self.fleet.script(client))

    def run_verb(self, client, verb, *argv, **kwargs):
        return drive(self.fleet.script(client), verb, self.root, *argv, **kwargs)

    def assert_sent_once(self, client, verb, result, axi, expected_body):
        posts = self.board.posts(verb)
        self.assertEqual(len(posts), 1,
                         f"{client} {verb}: one post to its route; "
                         f"requests={self.board.paths()} {why(result, axi)}")
        self.assertEqual(posts[0], expected_body, f"{client} {verb}: {why(result, axi)}")
        self.assertEqual(len(self.board.writes()), 1,
                         f"{client} {verb}: no other write reaches the board; "
                         f"writes={self.board.writes()!r}")

    def assert_accepted(self, client, verb, result, axi, session):
        self.assertEqual(result.returncode, 0, f"{client} {verb}: {why(result, axi)}")
        self.assertEqual(axi.get("verb"), verb, f"{client}: {why(result, axi)}")
        self.assertIs(axi.get("ok"), True, f"{client} {verb}: {why(result, axi)}")
        self.assertEqual(axi.get("session"), session, f"{client} {verb}: {why(result, axi)}")

    def assert_refused_before_sending(self, client, verb, result, axi, names):
        """`ok: false`, the usage exit, nothing sent, and an error naming one
        of `names`."""
        context = f"{client} {verb}: {why(result, axi)}"
        self.assertEqual(self.board.requests, [],
                         f"{client} {verb}: nothing reaches the board; {context}")
        self.assertEqual(result.returncode, USAGE_EXIT, context)
        self.assertEqual(axi.get("verb"), verb, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertIn(f"{verb} --help", axi.get("help") or [],
                      f"the refusal points at the verb's own help; {context}")
        error = str(axi.get("error") or "")
        self.assertTrue(any(name in error for name in names),
                        f"the error names one of {names}; {context}")


class EachVerbSendsItsReportGivenByFlagsTest(_SessionDriveCase):

    def test_every_clients_verbs_send_every_field_given_by_flags(self):
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    report = FULL_REPORTS[verb]
                    result, axi = self.run_verb(
                        client, verb, "--agent", AGENT, *flags_for(verb, report))
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(report, {"agentId": AGENT}))
                    self.assert_accepted(client, verb, result, axi, STARTED_SESSION)

    def test_session_start_answers_the_id_the_board_gives_and_whether_it_changed(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                session = f"ses-given-to-{client}"
                self.board.answer("session-start", 201, {
                    "ok": True, "changed": True, "session": session, "help": BOARD_HELP})
                result, axi = self.run_verb(client, "session-start",
                                            "--agent", AGENT, "--role", "RED")
                self.assert_accepted(client, "session-start", result, axi, session)
                self.assertIs(axi.get("changed"), True, why(result, axi))

    def test_a_repeated_report_answers_unchanged_as_the_board_says(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                self.board.answer("session-spend", 200, {
                    "ok": True, "changed": False, "session": STARTED_SESSION,
                    "help": BOARD_HELP})
                result, axi = self.run_verb(client, "session-spend", "--agent", AGENT,
                                            "--output-tokens", "800")
                self.assert_accepted(client, "session-spend", result, axi, STARTED_SESSION)
                self.assertIs(axi.get("changed"), False, why(result, axi))


class EachVerbSendsTheSameReportGivenAsJsonTest(_SessionDriveCase):

    def test_a_json_report_from_a_file_sends_the_same_body_as_its_flags(self):
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-{verb}.json",
                                        json_report(self, verb))
                    result, axi = self.run_verb(client, verb, "--agent", AGENT,
                                                "--report", str(path))
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(FULL_REPORTS[verb], {"agentId": AGENT}))
                    self.assert_accepted(client, verb, result, axi, STARTED_SESSION)

    def test_a_json_report_on_stdin_sends_the_same_body_as_its_flags(self):
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    result, axi = self.run_verb(
                        client, verb, "--agent", AGENT, "--report", "-",
                        stdin=json.dumps(json_report(self, verb)))
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(FULL_REPORTS[verb], {"agentId": AGENT}))
                    self.assert_accepted(client, verb, result, axi, STARTED_SESSION)

    def test_a_field_given_both_by_flag_and_in_the_report_is_refused(self):
        cases = (
            ("session-start", {"role": "RED"}, ["--role", "GREEN"], ("role", "--role")),
            ("session-start", {"role": "RED"}, ["--role", "RED"], ("role", "--role")),
            ("session-state", {"state": "working"}, ["--state", "working"],
             ("state", "--state")),
            ("session-spend", {"spend": {"tokens": {"output": 5}}},
             ["--output-tokens", "5"], ("spend.tokens.output", "--output-tokens")),
            ("session-end", {"endState": "done"}, ["--end-state", "unknown"],
             ("endState", "--end-state")),
        )
        for client in CLIENT_SCRIPTS:
            for verb, report, flags, names in cases:
                with self.subTest(client=client, verb=verb, flags=flags):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-{verb}-both.json",
                                        json_report(self, verb, report))
                    result, axi = self.run_verb(client, verb, "--agent", AGENT,
                                                "--report", str(path), *flags)
                    self.assert_refused_before_sending(client, verb, result, axi, names)


class ALaterVerbNamesItsSessionByIdOrByAgentTest(_SessionDriveCase):

    def test_a_later_verb_given_a_session_id_sends_that_id_and_no_agent(self):
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS[1:]:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    report = FULL_REPORTS[verb]
                    result, axi = self.run_verb(client, verb, "--session", OTHER_SESSION,
                                                *flags_for(verb, report))
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(report, {"session": OTHER_SESSION}))
                    self.assert_accepted(client, verb, result, axi, OTHER_SESSION)

    def test_a_later_verb_naming_neither_session_nor_agent_is_refused(self):
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS[1:]:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    result, axi = self.run_verb(client, verb,
                                                *flags_for(verb, FULL_REPORTS[verb]))
                    self.assert_refused_before_sending(client, verb, result, axi,
                                                       ("--session", "--agent"))

    def test_session_start_without_an_agent_is_refused(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.run_verb(client, "session-start", "--role", "RED")
                self.assert_refused_before_sending(client, "session-start", result, axi,
                                                   ("--agent", "agentId"))


class AFieldNotGivenIsNeverSentTest(_SessionDriveCase):

    def test_a_start_given_only_its_role_sends_no_other_field(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.run_verb(client, "session-start",
                                            "--agent", AGENT, "--role", "RED")
                self.assert_sent_once(client, "session-start", result, axi,
                                      body_for({"role": "RED"}, {"agentId": AGENT}))

    def test_a_given_zero_is_sent_as_zero_by_flags(self):
        cases = (
            ("session-start", ["--role", "RED", "--cap-tokens", "0", "--cost-usd", "0"],
             {"role": "RED", "cap": {"tokens": 0}, "spend": {"costUsd": 0}}),
            ("session-spend", ["--output-tokens", "0"],
             {"spend": {"tokens": {"output": 0}}}),
            ("session-end", ["--end-state", "done", "--acs-met", "0", "--context-tokens", "0"],
             {"endState": "done", "acsMet": 0, "spend": {"contextTokens": 0}}),
        )
        for client in CLIENT_SCRIPTS:
            for verb, flags, report in cases:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    result, axi = self.run_verb(client, verb, "--agent", AGENT, *flags)
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(report, {"agentId": AGENT}))

    def test_a_given_zero_is_sent_as_zero_from_json(self):
        cases = (
            ("session-spend", {"spend": {"tokens": {"input": 0, "thinking": 0}}}),
            ("session-end", {"endState": "unknown", "acsMet": 0,
                             "spend": {"costUsd": 0}}),
        )
        for client in CLIENT_SCRIPTS:
            for verb, report in cases:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-{verb}-zero.json",
                                        json_report(self, verb, report))
                    result, axi = self.run_verb(client, verb, "--agent", AGENT,
                                                "--report", str(path))
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(report, {"agentId": AGENT}))


class AReportThatBreaksTheSchemaIsRefusedBeforeAnythingIsSentTest(_SessionDriveCase):

    def json_cases(self, version):
        """`(verb, document, names)`: a JSON report that breaks the schema,
        and the names one of which its refusal must carry."""
        return (
            ("session-start", {"version": version, "role": "RED", "colour": "blue"},
             ("colour",)),
            ("session-start", {"version": version, "role": "RED", "harness": 7},
             ("harness",)),
            ("session-start", {"version": version, "role": "WIZARD"}, ("role",)),
            ("session-start", {"version": version, "role": "RED", "actor": "robot"},
             ("actor",)),
            ("session-start", {"version": version, "harness": "pi"}, ("role",)),
            ("session-spend", {"version": version, "spend": {"tokens": {"output": -1}}},
             ("spend.tokens.output",)),
            ("session-spend", {"version": version, "spend": {"contextTokens": 1.5}},
             ("spend.contextTokens",)),
            ("session-state", {"version": version, "state": "sleeping"}, ("state",)),
            ("session-end", {"version": version, "endState": "finished"}, ("endState",)),
            ("session-end", {"version": version, "endState": "done", "acsMet": -2},
             ("acsMet",)),
            ("session-start", {"version": version + 1, "role": "RED"}, ("version",)),
        )

    def test_a_json_report_that_breaks_the_schema_is_refused_naming_the_field(self):
        version = read_schema(self)["version"]
        for client in CLIENT_SCRIPTS:
            for index, (verb, document, names) in enumerate(self.json_cases(version)):
                with self.subTest(client=client, verb=verb, report=document):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-{index}.json", document)
                    result, axi = self.run_verb(client, verb, "--agent", AGENT,
                                                "--report", str(path))
                    self.assert_refused_before_sending(client, verb, result, axi, names)

    def test_flags_that_break_the_schema_are_refused_naming_the_field(self):
        cases = (
            ("session-start", ["--role", "WIZARD"], ("role", "--role")),
            ("session-start", ["--role", "RED", "--actor", "robot"], ("actor", "--actor")),
            ("session-start", ["--harness", "pi"], ("role", "--role")),
            ("session-state", ["--state", "sleeping"], ("state", "--state")),
            ("session-end", ["--end-state", "finished"], ("endState", "--end-state")),
            ("session-spend", ["--output-tokens", "-1"],
             ("spend.tokens.output", "--output-tokens")),
            ("session-end", ["--end-state", "done", "--acs-met", "-2"],
             ("acsMet", "--acs-met")),
        )
        for client in CLIENT_SCRIPTS:
            for verb, flags, names in cases:
                with self.subTest(client=client, verb=verb, flags=flags):
                    self.board.reset()
                    result, axi = self.run_verb(client, verb, "--agent", AGENT, *flags)
                    self.assert_refused_before_sending(client, verb, result, axi, names)

    def test_a_report_that_is_not_json_is_refused_naming_where_it_came_from(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, source="file"):
                self.board.reset()
                path = write_report(self.scratch, f"{client}-broken.json",
                                    '{"version": 1, "state": ')
                result, axi = self.run_verb(client, "session-state", "--agent", AGENT,
                                            "--report", str(path))
                self.assert_refused_before_sending(client, "session-state", result, axi,
                                                   (str(path),))
            with self.subTest(client=client, source="stdin"):
                self.board.reset()
                result, axi = self.run_verb(client, "session-state", "--agent", AGENT,
                                            "--report", "-", stdin="not json at all")
                self.assert_refused_before_sending(client, "session-state", result, axi,
                                                   ("--report", "stdin"))

    def test_a_report_file_that_does_not_exist_is_refused_naming_it(self):
        missing = self.scratch / "no-such-report.json"
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.run_verb(client, "session-end", "--agent", AGENT,
                                            "--report", str(missing))
                self.assert_refused_before_sending(client, "session-end", result, axi,
                                                   (str(missing),))


class TheBoardsAnswerIsPassedThroughTest(_SessionDriveCase):

    def test_the_boards_refusal_keeps_its_error_and_names_a_command_not_its_address(self):
        refusal = {
            "ok": False,
            "error": f"agent {AGENT} has no open session in this project",
            "help": ["POST /api/v2/sessions/start {projectKey, agentId, role} — start one first"],
        }
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                self.board.answer("session-end", 409, refusal)
                result, axi = self.run_verb(client, "session-end", "--agent", AGENT,
                                            "--end-state", "done")
                context = why(result, axi)
                self.assertEqual(len(self.board.posts("session-end")), 1, context)
                self.assertEqual(result.returncode, REFUSED_EXIT, context)
                self.assertEqual(axi.get("verb"), "session-end", context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertEqual(axi.get("error"), refusal["error"], context)
                assert_help_names_a_command_and_no_address(
                    self, axi, self.verbs(client), context)

    def test_an_unreachable_board_answers_as_register_does(self):
        dead = make_session_project(closed_port_url())
        self.addCleanup(shutil.rmtree, dead, True)
        for client in CLIENT_SCRIPTS:
            script = self.fleet.script(client)
            registered, register_axi = drive(script, "register", dead,
                                             "--agent", AGENT, "--role", "RED")
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    flags = flags_for(verb, FULL_REPORTS[verb])
                    result, axi = drive(script, verb, dead, "--agent", AGENT, *flags)
                    context = f"{why(result, axi)} register={why(registered, register_axi)}"
                    self.assertEqual(axi.get("verb"), verb, context)
                    self.assertIs(axi.get("ok"), False, context)
                    self.assertEqual(result.returncode, registered.returncode, context)
                    self.assertEqual(axi.get("error"), register_axi.get("error"), context)
                    self.assertTrue(axi.get("help"), context)


class TheDispatcherReportsWithNothingButTheBoardAndItsKeyTest(_SessionDriveCase):

    def test_a_start_registers_nothing_first_and_needs_no_tooling(self):
        """No test tool on PATH, no site-packages (so no coverage package), a
        project holding only its key and its board: every verb still reports."""
        empty_bin = self.scratch / "bin"
        empty_bin.mkdir()
        env = {k: v for k, v in os.environ.items()
               if not k.endswith("_CRUCIBLE_PROJECT_DIR")
               and k not in ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "AGENT_ID",
                             "WORKFLOW_CYCLE_ID", "WORKFLOW_ROLE", "WORKFLOW_CYCLE")}
        env["PATH"] = str(empty_bin)
        for client in CLIENT_SCRIPTS:
            for verb in SESSION_VERBS:
                with self.subTest(client=client, verb=verb):
                    self.board.reset()
                    report = FULL_REPORTS[verb]
                    result, axi = self.run_verb(client, verb, "--agent", AGENT,
                                                *flags_for(verb, report),
                                                env=env, python_flags=("-S",))
                    self.assert_accepted(client, verb, result, axi, STARTED_SESSION)
                    self.assertNotIn(("POST", "/api/v2/agents/register"),
                                     self.board.paths(), why(result, axi))
                    self.assert_sent_once(client, verb, result, axi,
                                          body_for(report, {"agentId": AGENT}))


if __name__ == "__main__":
    unittest.main()
