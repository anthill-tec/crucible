"""Every client records an orchestrator's event through one verb,
`orchestrator-event`: a type the reporter names, its reporter, a short text,
and a cycle, a CR or neither.

- It sends one `POST /api/v2/orchestrator-events`: `projectKey`, `reporter`
  (the `--agent` given), `type`, `text`, and `cycleId`, `cr` and `at` only
  when given, `cycleId` and `at` as numbers; nothing else, before or after.
- The type and text go as given, in any words; no type is refused for its name.
- It answers `verb`, `ok`, `changed`, the event's `id` and the board's `help`,
  as TOON and with `--format json`.
- `--agent`, `--type` or `--text` missing, empty or blank, and a `--cycle` or
  `--at` that is not a whole number, are refused before anything is sent:
  the usage exit, naming the flag. No environment variable or file name
  stands in for `--agent`.
- What the board refuses passes through with its error and help (exit 1); an
  unreachable board answers as it does for `session-start`.
- It needs the project's key and a declared board, and no more: no
  registration first, no test tool.
- Every client's help lists the verb and its flags, and an installed fleet
  records an event too.

Every drive is a real subprocess of a client, from a scratch copy of the fleet
(or a sandboxed install), against a recording double of the board.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_client_records_an_orchestrator_event
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client import client_script
from tests.client.client_fleet_envelope_census_helpers import would_resolve
from tests.client.orchestrator_event_harness import (
    EVENT_HELP,
    EVENT_ROUTE,
    EVENT_VERB,
    RECORDED_EVENT,
    EventBoard,
    event_argv,
)
from tests.client.project_create_harness import (
    CLIENT_SCRIPTS,
    ScratchFleet,
    closed_port_url,
)
from tests.client.session_verbs_harness import (
    PROJECT_KEY,
    REFUSED_EXIT,
    USAGE_EXIT,
    SandboxedInstallMixin,
    drive,
    make_session_project,
    scratch_dir,
    why,
)

REPORTER = "mainline-orchestrator"

#: An event with its required fields only.
BARE = {"type": "ruling asked", "text": "may GREEN widen the schema?"}

#: The body BARE sends.
BARE_BODY = {"projectKey": PROJECT_KEY, "reporter": REPORTER, **BARE}

#: Empty and blank text.
NO_WORDS = ("", "   ", "\t")

#: The help an event's answer carries: the board's address lines are left
#: out, and the client names the verb that reads beside it.
RECORDED_HELP = ["quota --provider <provider> --plan <plan> --window <window> --used-percent "
                 f"<percent> --resets-at <ms> --agent {REPORTER} — a provider plan's windows, "
                 "as reported"]


class _EventDriveCase(unittest.TestCase):
    """One board double and one scratch fleet per class, the double cleared
    before each test, and one project declaring the double."""

    board: EventBoard
    fleet: ScratchFleet

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = EventBoard()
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

    def record(self, client, *argv, **kwargs):
        return drive(self.fleet.script(client), EVENT_VERB, self.root, *argv, **kwargs)

    def assert_recorded_sending(self, client, result, axi, expected_body):
        """Accepted with the board's answer, and exactly one write: the event,
        with `expected_body`."""
        context = f"{client} {EVENT_VERB}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertEqual(axi.get("verb"), EVENT_VERB, context)
        self.assertIs(axi.get("ok"), True, context)
        self.assertEqual(axi.get("id"), RECORDED_EVENT, context)
        self.assertEqual(self.board.writes(), [("POST", EVENT_ROUTE, expected_body)],
                         f"one post, and no other write; {context}")

    def assert_refused_naming(self, client, result, axi, flag, context):
        context = f"{client} {context}: {why(result, axi)}"
        self.assertEqual(self.board.requests, [], f"nothing is sent; {context}")
        self.assertEqual(result.returncode, USAGE_EXIT, context)
        self.assertEqual(axi.get("verb"), EVENT_VERB, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertIn(flag, str(axi.get("error") or ""), f"names {flag}; {context}")

    def assert_the_verb_records(self, client):
        """The precondition of a refusal: a whole event is recorded."""
        self.board.reset()
        result, axi = self.record(client, *event_argv(REPORTER, **BARE))
        self.assert_recorded_sending(client, result, axi, BARE_BODY)
        self.board.reset()


class AnEventSendsExactlyItsFieldsTest(_EventDriveCase):

    def test_an_event_with_its_required_fields_sends_them_and_nothing_else(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.record(client, *event_argv(REPORTER, **BARE))
                self.assert_recorded_sending(client, result, axi, BARE_BODY)

    def test_a_cycle_a_cr_and_a_time_are_sent_when_given_the_numbers_as_numbers(self):
        cases = (
            {"cycleId": 12},
            {"cr": "ALPHA-7"},
            {"at": 1797930000000},
            {"cycleId": 12, "cr": "ALPHA-7", "at": 1797930000000},
        )
        for client in CLIENT_SCRIPTS:
            for extra in cases:
                with self.subTest(client=client, extra=extra):
                    self.board.reset()
                    result, axi = self.record(client,
                                              *event_argv(REPORTER, **BARE, **extra))
                    self.assert_recorded_sending(client, result, axi,
                                                 {**BARE_BODY, **extra})
                    body = self.board.events()[0]
                    for key in ("cycleId", "at"):
                        if key in extra:
                            self.assertIs(type(body[key]), int, f"{key}: {body!r}")

    def test_the_type_and_text_go_exactly_as_given_whatever_their_words(self):
        events = (
            {"type": "override consented", "text": "the user agreed"},
            {"type": "Routing Change", "text": "Track 2 takes the next CR"},
            {"type": "gap-analysis.started", "text": "ten dimensions"},
            {"type": "réponse – reçue ✓", "text": "Ŝandesh: “done” — 3 notes"},
            {"type": "  padded  ", "text": "kept as given"},
            {"type": "session-start", "text": "a verb's name is a type like any"},
        )
        for client in CLIENT_SCRIPTS:
            for event in events:
                with self.subTest(client=client, type=event["type"]):
                    self.board.reset()
                    result, axi = self.record(client, *event_argv(REPORTER, **event))
                    self.assert_recorded_sending(
                        client, result, axi,
                        {"projectKey": PROJECT_KEY, "reporter": REPORTER, **event})

    def test_the_reporter_is_the_agent_given_in_any_words(self):
        for client in CLIENT_SCRIPTS:
            for reporter in ("Mainline – Crucible", "track-2", "Sandesh ✓"):
                with self.subTest(client=client, reporter=reporter):
                    self.board.reset()
                    result, axi = self.record(client, *event_argv(reporter, **BARE))
                    self.assert_recorded_sending(
                        client, result, axi,
                        {"projectKey": PROJECT_KEY, "reporter": reporter, **BARE})


class TheEnvelopeAnswersTheBoardsEventTest(_EventDriveCase):

    def test_the_envelope_answers_the_event_its_change_and_the_boards_help_as_toon(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.record(client, *event_argv(REPORTER, **BARE))
                self.assert_recorded_sending(client, result, axi, BARE_BODY)
                context = why(result, axi)
                self.assertIs(axi.get("changed"), True, context)
                self.assertEqual(axi.get("help"), RECORDED_HELP, context)
                for line in EVENT_HELP:
                    self.assertNotIn(line, axi.get("help") or [], context)

    def test_the_envelope_answers_the_same_as_one_json_object_with_format_json(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, _ = self.record(client, *event_argv(REPORTER, **BARE),
                                        "--format", "json")
                context = (f"{client}: exit={result.returncode} "
                           f"stdout={result.stdout[-600:]!r} stderr={result.stderr[-800:]!r}")
                self.assertEqual(result.returncode, 0, context)
                try:
                    envelope = json.loads(result.stdout)
                except json.JSONDecodeError as exc:
                    raise self.failureException(f"stdout is one JSON object: {context}") from exc
                self.assertEqual(
                    {k: envelope.get(k) for k in ("verb", "ok", "changed", "id", "help")},
                    {"verb": EVENT_VERB, "ok": True, "changed": True,
                     "id": RECORDED_EVENT, "help": RECORDED_HELP}, context)
                self.assertEqual(self.board.events(), [BARE_BODY], context)


class AnEventIsRefusedBeforeItIsSentTest(_EventDriveCase):

    def test_a_missing_empty_or_blank_agent_type_or_text_is_refused_naming_the_flag(self):
        for client in CLIENT_SCRIPTS:
            self.assert_the_verb_records(client)
            for flag, key in (("--agent", None), ("--type", "type"), ("--text", "text")):
                fields = dict(BARE)
                reporter = REPORTER
                if key is None:
                    reporter = None
                else:
                    del fields[key]
                with self.subTest(client=client, flag=flag, value="missing"):
                    self.board.reset()
                    result, axi = self.record(client, *event_argv(reporter, **fields))
                    self.assert_refused_naming(client, result, axi, flag, f"no {flag}")
                for value in NO_WORDS:
                    with self.subTest(client=client, flag=flag, value=value):
                        self.board.reset()
                        given = ({"reporter": value} if key is None else {key: value})
                        argv = event_argv(given.pop("reporter", reporter),
                                          **{**fields, **given})
                        result, axi = self.record(client, *argv)
                        self.assert_refused_naming(client, result, axi, flag,
                                                   f"{flag} {value!r}")

    def test_a_cycle_or_a_time_that_is_not_a_whole_number_is_refused_naming_the_flag(self):
        for client in CLIENT_SCRIPTS:
            self.assert_the_verb_records(client)
            for flag, key in (("--cycle", "cycleId"), ("--at", "at")):
                for value in ("three", "1.5", "12abc"):
                    with self.subTest(client=client, flag=flag, value=value):
                        self.board.reset()
                        result, axi = self.record(
                            client, *event_argv(REPORTER, **BARE, **{key: value}))
                        self.assert_refused_naming(client, result, axi, flag,
                                                   f"{flag} {value!r}")

    def test_no_environment_variable_or_file_name_stands_in_for_the_agent(self):
        env = {k: v for k, v in os.environ.items()
               if not k.endswith("_CRUCIBLE_PROJECT_DIR")}
        env.update({"CRUCIBLE_AGENT_ID": "env-agent", "AGENT_ID": "env-agent-2",
                    "WORKFLOW_ROLE": "mainline"})
        for client in CLIENT_SCRIPTS:
            self.assert_the_verb_records(client)
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.record(client, *event_argv(None, **BARE), env=env)
                self.assert_refused_naming(client, result, axi, "--agent",
                                           "no --agent, identity in the environment")


class TheBoardsAnswerIsPassedThroughTest(_EventDriveCase):

    def test_the_boards_refusal_passes_through_with_its_error_and_help(self):
        refusals = (
            (400, {"ok": False,
                   "error": "unknown cycleId: 99 — no such cycle in this project's plans",
                   "help": ["POST /api/v2/orchestrator-events {projectKey, type, reporter, "
                            "text, cycleId?, cr?, at?}"]},
             {"cycleId": 99}),
            (409, {"ok": False,
                   "error": "cr ALPHA-9 is not cycle 12's CR (ALPHA-7)",
                   "help": ["GET /api/v2/projects/<key>/plans — the cycle's CR"]},
             {"cycleId": 12, "cr": "ALPHA-9"}),
        )
        for client in CLIENT_SCRIPTS:
            for status, refusal, extra in refusals:
                with self.subTest(client=client, status=status):
                    self.board.reset()
                    self.board.answer_event(status, refusal)
                    result, axi = self.record(client,
                                              *event_argv(REPORTER, **BARE, **extra))
                    context = why(result, axi)
                    self.assertEqual(self.board.events(), [{**BARE_BODY, **extra}], context)
                    self.assertEqual(result.returncode, REFUSED_EXIT, context)
                    self.assertEqual(axi.get("verb"), EVENT_VERB, context)
                    self.assertIs(axi.get("ok"), False, context)
                    self.assertEqual(axi.get("error"), refusal["error"], context)
                    for line in refusal["help"]:
                        self.assertNotIn(line, axi.get("help") or [], context)
                    # A refusal gains no next step: left with no line, it
                    # names the read that shows its cycle and its CR.
                    self.assertEqual(axi.get("help"), ["plans — the open plans"], context)

    def test_an_unreachable_board_answers_as_it_does_for_session_start(self):
        dead = make_session_project(closed_port_url())
        self.addCleanup(shutil.rmtree, dead, True)
        for client in CLIENT_SCRIPTS:
            script = self.fleet.script(client)
            with self.subTest(client=client):
                started, start_axi = drive(script, "session-start", dead,
                                           "--agent", REPORTER, "--role", "RED")
                result, axi = drive(script, EVENT_VERB, dead, *event_argv(REPORTER, **BARE))
                context = f"{why(result, axi)} session-start={why(started, start_axi)}"
                self.assertIs(start_axi.get("ok"), False, f"fixture: {context}")
                self.assertEqual(axi.get("verb"), EVENT_VERB, context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertEqual(result.returncode, started.returncode, context)
                self.assertEqual(axi.get("error"), start_axi.get("error"), context)
                self.assertTrue(axi.get("help"), context)


class AnEventNeedsOnlyTheBoardAndTheKeyTest(_EventDriveCase):

    def test_an_event_registers_nothing_first_and_needs_no_tooling(self):
        """No test tool on PATH, no site-packages, a project holding only its
        key and its board: the event is still recorded, and only it is sent."""
        empty_bin = self.scratch / "bin"
        empty_bin.mkdir()
        env = {k: v for k, v in os.environ.items()
               if not k.endswith("_CRUCIBLE_PROJECT_DIR")
               and k not in ("CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY", "AGENT_ID",
                             "WORKFLOW_CYCLE_ID", "WORKFLOW_ROLE", "WORKFLOW_CYCLE")}
        env["PATH"] = str(empty_bin)
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.record(client, *event_argv(REPORTER, **BARE),
                                          env=env, python_flags=("-S",))
                self.assert_recorded_sending(client, result, axi, BARE_BODY)
                self.assertEqual(self.board.requests,
                                 [("POST", EVENT_ROUTE, BARE_BODY)],
                                 f"no read or registration either; {why(result, axi)}")


def _help(script_name, *argv):
    return subprocess.run(
        [sys.executable, str(client_script(script_name)), *argv, "--help"],
        cwd=tempfile.gettempdir(), capture_output=True, text=True, timeout=60,
        check=False)


class EveryClientsHelpDescribesTheEventVerbTest(unittest.TestCase):

    def test_every_clients_help_lists_the_verb_and_its_help_names_every_flag(self):
        for client, script_name in CLIENT_SCRIPTS.items():
            with self.subTest(client=client):
                listed = _help(script_name)
                self.assertEqual(listed.returncode, 0, listed.stderr[-800:])
                self.assertIn(EVENT_VERB, listed.stdout, f"{client} --help lists it")
                result = _help(script_name, EVENT_VERB)
                context = (f"{client} {EVENT_VERB} --help: exit={result.returncode} "
                           f"stdout={result.stdout[-1500:]!r} stderr={result.stderr[-800:]!r}")
                self.assertEqual(result.returncode, 0, context)
                for flag in ("--agent", "--type", "--text", "--cycle", "--cr", "--at"):
                    self.assertIn(flag, result.stdout, f"{flag} missing; {context}")


class AnInstalledFleetRecordsAnEventTest(SandboxedInstallMixin, unittest.TestCase):

    def setUp(self):
        super().setUp()
        self.board = EventBoard()
        self.addCleanup(self.board.close)
        self.project = make_session_project(self.board.base_url)
        self.addCleanup(shutil.rmtree, self.project, True)

    def test_every_installed_client_records_an_event(self):
        self.install_once()
        installed_axi = Path(self.installed_clients) / "_crucible_axi.py"
        safe, reason = would_resolve(installed_axi, self.project, self.board.base_url)
        self.assertTrue(safe, f"fixture interlock: {reason}")
        for client, script_name in CLIENT_SCRIPTS.items():
            script = Path(self.installed_clients) / script_name
            self.assertTrue(os.path.isfile(script), f"fixture: {script} was installed")
            with self.subTest(client=client):
                self.board.reset()
                result, axi = drive(script, EVENT_VERB, self.project,
                                    *event_argv(REPORTER, **BARE, cycleId=12))
                context = f"installed {client}: {why(result, axi)}"
                self.assertEqual(result.returncode, 0, context)
                self.assertIs(axi.get("ok"), True, context)
                self.assertEqual(axi.get("id"), RECORDED_EVENT, context)
                self.assertEqual(self.board.events(), [{**BARE_BODY, "cycleId": 12}], context)


if __name__ == "__main__":
    unittest.main()
