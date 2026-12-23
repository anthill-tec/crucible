"""Every client's `session-start` names who dispatched the session:
`--dispatched-by <actor>`, or `dispatchedBy` in a JSON report, is sent as
`dispatchedBy` on the start, as given; not given, nothing is sent.

- The session report schema describes `dispatchedBy` on `session-start`
  alone, as optional text that may not be empty, and a report written at the
  schema's version 1 still holds: one without the field, and one with it.
- Empty or blank, it is refused before anything is sent, naming it, with the
  usage exit.
- `session-state`, `session-spend` and `session-end` take no such flag and
  refuse the field in a JSON report.

Every drive is a real subprocess of a client from a scratch copy of the fleet,
against a recording double of the board's session routes, which shows what
was sent, and that nothing was when a report is refused.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_client_names_who_dispatched_a_session
"""

import json
import re
import shutil
import unittest

from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.session_verbs_harness import (
    STARTED_SESSION,
    USAGE_EXIT,
    SessionBoard,
    body_for,
    drive,
    make_session_project,
    read_schema,
    scratch_dir,
    why,
    write_report,
)

AGENT = "dispatched-red"
DISPATCHER = "Mainline – Crucible"

#: The later verbs, each with the report it needs beside a dispatcher.
LATER_VERBS = {
    "session-state": (["--state", "working"], {"state": "working"}),
    "session-spend": (["--output-tokens", "5"], {"spend": {"tokens": {"output": 5}}}),
    "session-end": (["--end-state", "done"], {"endState": "done"}),
}

#: Empty and blank dispatchers, refused before anything is sent.
NO_WORDS = ("", "   ", "\t")

#: What names the field in a refusal.
NAMES_THE_FIELD = re.compile(r"dispatchedBy|--dispatched-by")


class _DispatcherCase(unittest.TestCase):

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

    def start(self, client, *argv, **kwargs):
        return drive(self.fleet.script(client), "session-start", self.root,
                     "--agent", AGENT, *argv, **kwargs)

    def assert_started_sending(self, client, result, axi, expected_body):
        """Accepted, and exactly one write: the start, with `expected_body`."""
        context = f"{client} session-start: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertIs(axi.get("ok"), True, context)
        self.assertEqual(axi.get("session"), STARTED_SESSION, context)
        self.assertEqual(self.board.writes(),
                         [("POST", "/api/v2/sessions/start", expected_body)], context)

    def assert_refused_naming_the_dispatcher(self, verb, result, axi, context):
        context = f"{context}: {why(result, axi)}"
        self.assertEqual(self.board.requests, [], f"nothing is sent; {context}")
        self.assertEqual(result.returncode, USAGE_EXIT, context)
        self.assertEqual(axi.get("verb"), verb, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertRegex(str(axi.get("error") or ""), NAMES_THE_FIELD, context)


class ASessionStartSendsItsDispatcherTest(_DispatcherCase):

    def test_a_dispatcher_given_by_flag_is_sent_and_a_start_without_one_sends_none(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.start(client, "--role", "RED",
                                         "--dispatched-by", DISPATCHER)
                self.assert_started_sending(
                    client, result, axi,
                    body_for({"role": "RED", "dispatchedBy": DISPATCHER},
                             {"agentId": AGENT}))
                self.board.reset()
                result, axi = self.start(client, "--role", "RED")
                self.assert_started_sending(
                    client, result, axi, body_for({"role": "RED"}, {"agentId": AGENT}))

    def test_a_dispatcher_in_a_json_report_is_sent_from_a_file_and_from_stdin(self):
        version = read_schema(self)["version"]
        report = {"role": "GREEN", "dispatchedBy": DISPATCHER}
        document = {"version": version, **report}
        expected = body_for(report, {"agentId": AGENT})
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, source="file"):
                self.board.reset()
                path = write_report(self.scratch, f"{client}-start.json", document)
                result, axi = self.start(client, "--report", str(path))
                self.assert_started_sending(client, result, axi, expected)
            with self.subTest(client=client, source="stdin"):
                self.board.reset()
                result, axi = self.start(client, "--report", "-",
                                         stdin=json.dumps(document))
                self.assert_started_sending(client, result, axi, expected)

    def test_the_dispatcher_is_sent_exactly_as_given_whatever_its_words(self):
        actors = ("mainline", "Track 2 – Crucible", "ORCHESTRATOR@host:7",
                  "Sandesh ✓ Ŝ", "a.b/c d")
        for client in CLIENT_SCRIPTS:
            for actor in actors:
                with self.subTest(client=client, actor=actor):
                    self.board.reset()
                    result, axi = self.start(client, "--role", "VERIFY",
                                             "--dispatched-by", actor)
                    self.assert_started_sending(
                        client, result, axi,
                        body_for({"role": "VERIFY", "dispatchedBy": actor},
                                 {"agentId": AGENT}))

    def test_a_report_written_at_schema_version_one_still_holds_with_or_without_a_dispatcher(self):
        reports = ({"role": "FIX"}, {"role": "FIX", "dispatchedBy": DISPATCHER})
        for client in CLIENT_SCRIPTS:
            for report in reports:
                with self.subTest(client=client, report=report):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-v1-{len(report)}.json",
                                        {"version": 1, **report})
                    result, axi = self.start(client, "--report", str(path))
                    self.assert_started_sending(client, result, axi,
                                                body_for(report, {"agentId": AGENT}))


class TheSchemaDescribesTheDispatcherOnTheStartAloneTest(unittest.TestCase):

    def test_session_start_describes_an_optional_dispatcher_that_may_not_be_empty(self):
        verbs = read_schema(self).get("verbs") or {}
        fields = (verbs.get("session-start") or {}).get("fields") or {}
        descriptor = fields.get("dispatchedBy")
        if not isinstance(descriptor, dict):
            self.fail(f"session-start describes dispatchedBy: {sorted(fields)}")
        self.assertEqual(descriptor.get("type"), "string", f"{descriptor!r}")
        self.assertIsNot(descriptor.get("required"), True, f"it is optional: {descriptor!r}")
        self.assertGreaterEqual(descriptor.get("minLength", 0), 1,
                                f"it may not be empty: {descriptor!r}")
        for verb in LATER_VERBS:
            with self.subTest(verb=verb):
                later = (verbs.get(verb) or {}).get("fields") or {}
                self.assertNotIn("dispatchedBy", later, f"{verb}: {sorted(later)}")


class AnEmptyOrBlankDispatcherIsRefusedBeforeItIsSentTest(_DispatcherCase):

    def test_an_empty_or_blank_dispatcher_by_flag_is_refused_with_the_usage_exit(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, actor=DISPATCHER):
                self.board.reset()
                result, axi = self.start(client, "--role", "RED",
                                         "--dispatched-by", DISPATCHER)
                self.assert_started_sending(
                    client, result, axi,
                    body_for({"role": "RED", "dispatchedBy": DISPATCHER},
                             {"agentId": AGENT}))
            for actor in NO_WORDS:
                with self.subTest(client=client, actor=actor):
                    self.board.reset()
                    result, axi = self.start(client, "--role", "RED",
                                             "--dispatched-by", actor)
                    self.assert_refused_naming_the_dispatcher(
                        "session-start", result, axi,
                        f"{client} --dispatched-by {actor!r}")

    def test_an_empty_or_blank_dispatcher_in_a_json_report_is_refused_with_the_usage_exit(self):
        version = read_schema(self)["version"]
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, actor=DISPATCHER):
                self.board.reset()
                report = {"role": "RED", "dispatchedBy": DISPATCHER}
                path = write_report(self.scratch, f"{client}-words.json",
                                    {"version": version, **report})
                result, axi = self.start(client, "--report", str(path))
                self.assert_started_sending(client, result, axi,
                                            body_for(report, {"agentId": AGENT}))
            for index, actor in enumerate(NO_WORDS):
                with self.subTest(client=client, actor=actor):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-blank-{index}.json",
                                        {"version": version, "role": "RED",
                                         "dispatchedBy": actor})
                    result, axi = self.start(client, "--report", str(path))
                    self.assert_refused_naming_the_dispatcher(
                        "session-start", result, axi,
                        f"{client} report dispatchedBy={actor!r}")


class TheLaterVerbsTakeNoDispatcherTest(_DispatcherCase):
    """A pin: today's code already refuses these, and an implementation that
    gave every verb the field would fail it."""

    def test_the_later_verbs_refuse_a_dispatcher_by_flag_and_in_a_json_report(self):
        version = read_schema(self)["version"]
        for client in CLIENT_SCRIPTS:
            for verb, (flags, report) in LATER_VERBS.items():
                script = self.fleet.script(client)
                with self.subTest(client=client, verb=verb, form="flag"):
                    self.board.reset()
                    result, axi = drive(script, verb, self.root, "--agent", AGENT,
                                        *flags, "--dispatched-by", DISPATCHER)
                    self.assert_refused_naming_the_dispatcher(verb, result, axi,
                                                              f"{client} {verb}")
                with self.subTest(client=client, verb=verb, form="report"):
                    self.board.reset()
                    path = write_report(self.scratch, f"{client}-{verb}.json",
                                        {"version": version, **report,
                                         "dispatchedBy": DISPATCHER})
                    result, axi = drive(script, verb, self.root, "--agent", AGENT,
                                        "--report", str(path))
                    self.assert_refused_naming_the_dispatcher(verb, result, axi,
                                                              f"{client} {verb} report")


if __name__ == "__main__":
    unittest.main()
