"""Every client reports a provider plan's quota through one verb, `quota`: the
plan's windows, each with its name, the share of it used and when it resets,
as a project's agent reports them.

- One window is given by flags (`--provider`, `--plan`, `--window`,
  `--used-percent`, `--resets-at`); one or several are given whole as JSON
  (`--report <file>`, `--report -` for stdin), at the session report
  schema's `version`, which describes the report under `quota`.
- It sends one `POST /api/v2/quota`: `projectKey`, `agentId` (the `--agent`
  given), `provider`, `plan` and `windows`, the windows in the order given;
  nothing else, before or after.
- What the board refuses the client refuses before anything is sent, with the
  usage exit and an error naming the flag or the field; what the board
  refuses of a report it was sent reaches the envelope with exit 1.

Every drive is a real subprocess of a client from a scratch copy of the fleet,
against a recording double of the board, which shows what was sent, and that
nothing was when a report is refused.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_every_client_reports_a_plans_quota
"""

import json
import re
import shlex
import shutil
import unittest

from tests.client.plan_quota_harness import (
    QUOTA_ROUTE,
    QUOTA_VERB,
    QuotaBoard,
    quota_argv,
)
from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.session_verbs_harness import (
    PROJECT_KEY,
    REFUSED_EXIT,
    USAGE_EXIT,
    drive,
    make_session_project,
    read_schema,
    scratch_dir,
    why,
    write_report,
)

AGENT = "Mainline – Crucible"

#: One window, by its body fields.
WEEK = {"name": "week", "usedPercent": 37.5, "resetsAt": 1798761600000}

#: A whole report by flags, as the body names its fields.
BY_FLAGS = {"provider": "anthropic", "plan": "max", **WEEK}

#: A report of several windows, as the JSON report holds it.
SEVERAL = {
    "provider": "anthropic",
    "plan": "Max 20×",
    "windows": [
        {"name": "session", "usedPercent": 81, "resetsAt": 1798700400000},
        {"name": "week", "usedPercent": 37.5, "resetsAt": 1798761600000},
        {"name": "week (Opus)", "usedPercent": 0, "resetsAt": 1798761600000},
    ],
}

#: What names each field in a refusal: its flag or its body name.
NAMES = {
    "agent": re.compile(r"--agent|agentId"),
    "provider": re.compile(r"provider"),
    "plan": re.compile(r"--plan\b|\bplan\b"),
    "name": re.compile(r"--window|name"),
    "usedPercent": re.compile(r"--used-percent|usedPercent"),
    "resetsAt": re.compile(r"--resets-at|resetsAt"),
    "windows": re.compile(r"--window|windows"),
    "version": re.compile(r"version"),
}


def body_of(report, agent=AGENT):
    """The body a report sends: `projectKey`, `agentId` and the report."""
    return {"projectKey": PROJECT_KEY, "agentId": agent, **report}


def one_window(fields):
    """The report `fields` (a `BY_FLAGS`-shaped dict) gives by flags."""
    return {"provider": fields["provider"], "plan": fields["plan"],
            "windows": [{"name": fields["name"], "usedPercent": fields["usedPercent"],
                         "resetsAt": fields["resetsAt"]}]}


class _QuotaCase(unittest.TestCase):

    board: QuotaBoard
    fleet: ScratchFleet

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.board = QuotaBoard()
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

    def report(self, client, *argv, **kwargs):
        return drive(self.fleet.script(client), QUOTA_VERB, self.root, *argv, **kwargs)

    def write(self, client, name, document):
        return write_report(self.scratch, f"{client}-{name}.json", document)

    def assert_reported(self, client, result, axi, expected_body):
        """Accepted, and exactly one request: the quota report, `expected_body`."""
        context = f"{client} {QUOTA_VERB}: {why(result, axi)}"
        self.assertEqual(result.returncode, 0, context)
        self.assertEqual(axi.get("verb"), QUOTA_VERB, context)
        self.assertIs(axi.get("ok"), True, context)
        self.assertIs(axi.get("changed"), True, context)
        self.assertEqual(self.board.requests, [("POST", QUOTA_ROUTE, expected_body)], context)

    def assert_refused_naming(self, field, result, axi, context):
        context = f"{context}: {why(result, axi)}"
        self.assertEqual(self.board.requests, [], f"nothing is sent; {context}")
        self.assertEqual(result.returncode, USAGE_EXIT, context)
        self.assertEqual(axi.get("verb"), QUOTA_VERB, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertRegex(str(axi.get("error") or ""), NAMES[field], context)


class AQuotaReportIsSentTest(_QuotaCase):

    def test_one_window_given_by_flags_is_sent_as_one_report_and_nothing_else(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                result, axi = self.report(client, *quota_argv(AGENT, **BY_FLAGS))
                self.assert_reported(client, result, axi, body_of(one_window(BY_FLAGS)))

    def test_several_windows_in_a_json_report_are_sent_in_their_order_from_a_file_and_from_stdin(self):
        document = {"version": read_schema(self)["version"], **SEVERAL}
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, source="file"):
                self.board.reset()
                path = self.write(client, "several", document)
                result, axi = self.report(client, "--agent", AGENT, "--report", str(path))
                self.assert_reported(client, result, axi, body_of(SEVERAL))
            with self.subTest(client=client, source="stdin"):
                self.board.reset()
                result, axi = self.report(client, "--agent", AGENT, "--report", "-",
                                          stdin=json.dumps(document))
                self.assert_reported(client, result, axi, body_of(SEVERAL))

    def test_the_figures_are_sent_as_numbers_whatever_share_and_the_texts_as_given(self):
        cases = (
            {"provider": "anthropic", "plan": "max", "name": "week",
             "usedPercent": 0, "resetsAt": 0},
            {"provider": "openai", "plan": "Pro – team ✓", "name": "5-hour window",
             "usedPercent": 140, "resetsAt": 1798700400000},
            {"provider": "acme", "plan": "flat", "name": "daily",
             "usedPercent": 99.25, "resetsAt": 1798761600123},
        )
        for client in CLIENT_SCRIPTS:
            for fields in cases:
                with self.subTest(client=client, fields=fields):
                    self.board.reset()
                    result, axi = self.report(client, *quota_argv(AGENT, **fields))
                    self.assert_reported(client, result, axi, body_of(one_window(fields)))
                    window = self.board.reports()[0]["windows"][0]
                    self.assertIs(type(window["resetsAt"]), int, f"{client}: {window!r}")
                    self.assertIn(type(window["usedPercent"]), (int, float),
                                  f"{client}: {window!r}")

    def test_a_report_written_at_schema_version_one_still_holds(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                path = self.write(client, "v1", {"version": 1, **SEVERAL})
                result, axi = self.report(client, "--agent", AGENT, "--report", str(path))
                self.assert_reported(client, result, axi, body_of(SEVERAL))


class TheSchemaDescribesTheQuotaReportTest(unittest.TestCase):

    def test_the_session_report_schema_describes_quota_with_its_provider_plan_and_windows_required(self):
        verbs = read_schema(self).get("verbs") or {}
        entry = verbs.get(QUOTA_VERB)
        if not isinstance(entry, dict):
            self.fail(f"the schema describes the quota report: {sorted(verbs)}")
        fields = entry.get("fields") or {}
        for name in ("provider", "plan", "windows"):
            with self.subTest(field=name):
                descriptor = fields.get(name)
                if not isinstance(descriptor, dict):
                    self.fail(f"quota describes {name}: {sorted(fields)}")
                self.assertIs(descriptor.get("required"), True, f"{name}: {descriptor!r}")
        for name in ("provider", "plan"):
            with self.subTest(field=name, kind="text"):
                descriptor = fields[name]
                self.assertEqual(descriptor.get("type"), "string", f"{name}: {descriptor!r}")
                self.assertIs(descriptor.get("words"), True,
                              f"{name} must hold more than blanks: {descriptor!r}")
        self.assertEqual(set(fields), {"provider", "plan", "windows"},
                         "the report's fields are the board's, the agent aside")


class AQuotaReportTheBoardWouldRefuseIsRefusedBeforeItIsSentTest(_QuotaCase):
    """Each test first has a whole report accepted, so that none can pass on a
    client that refuses everything."""

    def assert_whole_report_accepted(self, client):
        self.board.reset()
        result, axi = self.report(client, *quota_argv(AGENT, **BY_FLAGS))
        self.assert_reported(client, result, axi, body_of(one_window(BY_FLAGS)))

    def test_a_missing_or_blank_agent_is_refused_naming_it(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, agent=AGENT):
                self.assert_whole_report_accepted(client)
            for agent in (None, "", "   ", "\t"):
                with self.subTest(client=client, agent=agent):
                    self.board.reset()
                    result, axi = self.report(client, *quota_argv(agent, **BY_FLAGS))
                    self.assert_refused_naming("agent", result, axi,
                                               f"{client} --agent {agent!r}")

    def test_a_missing_empty_or_blank_flag_is_refused_naming_it(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="whole"):
                self.assert_whole_report_accepted(client)
            for field in ("provider", "plan", "name", "usedPercent", "resetsAt"):
                for value in (None, "", "   "):
                    with self.subTest(client=client, field=field, value=value):
                        self.board.reset()
                        fields = dict(BY_FLAGS)
                        if value is None:
                            del fields[field]
                        else:
                            fields[field] = value
                        result, axi = self.report(client, *quota_argv(AGENT, **fields))
                        self.assert_refused_naming(field, result, axi,
                                                   f"{client} {field}={value!r}")

    def test_a_share_used_below_zero_or_not_a_finite_number_is_refused_naming_it(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="whole"):
                self.assert_whole_report_accepted(client)
            for value in ("-1", "-0.5", "lots", "nan", "inf", "37%"):
                with self.subTest(client=client, usedPercent=value):
                    self.board.reset()
                    result, axi = self.report(
                        client, *quota_argv(AGENT, **{**BY_FLAGS, "usedPercent": value}))
                    self.assert_refused_naming("usedPercent", result, axi,
                                               f"{client} --used-percent {value!r}")

    def test_a_reset_that_is_not_a_whole_number_of_zero_or_more_is_refused_naming_it(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="whole"):
                self.assert_whole_report_accepted(client)
            for value in ("soon", "1.5", "-1", "2026-12-31T00:00:00Z"):
                with self.subTest(client=client, resetsAt=value):
                    self.board.reset()
                    result, axi = self.report(
                        client, *quota_argv(AGENT, **{**BY_FLAGS, "resetsAt": value}))
                    self.assert_refused_naming("resetsAt", result, axi,
                                               f"{client} --resets-at {value!r}")

    def test_a_json_report_the_board_would_refuse_is_refused_naming_the_field(self):
        version = read_schema(self)["version"]
        week = dict(WEEK)
        cases = (
            ("windows", {"provider": "anthropic", "plan": "max"}),
            ("windows", {"provider": "anthropic", "plan": "max", "windows": []}),
            ("windows", {"provider": "anthropic", "plan": "max", "windows": week}),
            ("provider", {"plan": "max", "windows": [week]}),
            ("provider", {"provider": "  ", "plan": "max", "windows": [week]}),
            ("plan", {"provider": "anthropic", "windows": [week]}),
            ("plan", {"provider": "anthropic", "plan": 5, "windows": [week]}),
            ("plan", {"provider": "anthropic", "plan": None, "windows": [week]}),
            ("name", {"provider": "anthropic", "plan": "max",
                      "windows": [{"usedPercent": 10, "resetsAt": 1}]}),
            ("name", {"provider": "anthropic", "plan": "max",
                      "windows": [{**week, "name": " "}]}),
            ("windows", {"provider": "anthropic", "plan": "max",
                         "windows": [week, {**week, "usedPercent": 50}]}),
            ("usedPercent", {"provider": "anthropic", "plan": "max",
                             "windows": [{**week, "usedPercent": "40"}]}),
            ("usedPercent", {"provider": "anthropic", "plan": "max",
                             "windows": [{**week, "usedPercent": -1}]}),
            ("resetsAt", {"provider": "anthropic", "plan": "max",
                          "windows": [{**week, "resetsAt": 1.5}]}),
            ("resetsAt", {"provider": "anthropic", "plan": "max",
                          "windows": [{**week, "resetsAt": "soon"}]}),
            ("resetsAt", {"provider": "anthropic", "plan": "max",
                          "windows": [{"name": "week", "usedPercent": 10}]}),
            ("windows", {"provider": "anthropic", "plan": "max",
                         "windows": [{**week, "label": "Weekly"}]}),
        )
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="whole"):
                self.board.reset()
                path = self.write(client, "whole", {"version": version, **SEVERAL})
                result, axi = self.report(client, "--agent", AGENT, "--report", str(path))
                self.assert_reported(client, result, axi, body_of(SEVERAL))
            for index, (field, report) in enumerate(cases):
                with self.subTest(client=client, field=field, report=report):
                    self.board.reset()
                    path = self.write(client, f"bad-{index}", {"version": version, **report})
                    result, axi = self.report(client, "--agent", AGENT, "--report", str(path))
                    self.assert_refused_naming(field, result, axi, f"{client} {report!r}")

    def test_a_field_the_report_does_not_take_and_a_wrong_version_are_refused(self):
        version = read_schema(self)["version"]
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="whole"):
                self.assert_whole_report_accepted(client)
            with self.subTest(client=client, case="unknown field"):
                self.board.reset()
                path = self.write(client, "region", {"version": version, **SEVERAL,
                                                     "region": "eu"})
                result, axi = self.report(client, "--agent", AGENT, "--report", str(path))
                context = f"{client} region: {why(result, axi)}"
                self.assertEqual(self.board.requests, [], context)
                self.assertEqual(result.returncode, USAGE_EXIT, context)
                self.assertEqual(axi.get("verb"), QUOTA_VERB, context)
                self.assertIn("region", str(axi.get("error") or ""), context)
            with self.subTest(client=client, case="version"):
                self.board.reset()
                path = self.write(client, "v99", {"version": version + 98, **SEVERAL})
                result, axi = self.report(client, "--agent", AGENT, "--report", str(path))
                self.assert_refused_naming("version", result, axi, f"{client} version")


class TheBoardsRefusalReachesTheEnvelopeTest(_QuotaCase):

    def test_a_report_the_board_refuses_answers_its_error_and_help_with_exit_one(self):
        refusal = {"ok": False, "error": "unknown project",
                   "help": ["POST /api/v2/projects {name} — create the project first"]}
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.board.reset()
                self.board.answer_quota(404, refusal)
                result, axi = self.report(client, *quota_argv(AGENT, **BY_FLAGS))
                context = f"{client}: {why(result, axi)}"
                self.assertEqual(self.board.reports(), [body_of(one_window(BY_FLAGS))], context)
                self.assertEqual(result.returncode, REFUSED_EXIT, context)
                self.assertEqual(axi.get("verb"), QUOTA_VERB, context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertEqual(axi.get("error"), refusal["error"], context)
                # The board's address said as the command that does it, and
                # nothing more: a refusal gains no next step.
                self.assertEqual(axi.get("help"),
                                 [f"project-create --project-dir <dir> --name <name> "
                                  f"--token <token> --agent {shlex.quote(AGENT)} --write-env "
                                  "— the project on the board, by its token"], context)

    def test_a_board_that_does_not_answer_is_exit_one_with_an_error(self):
        dead = make_session_project("http://127.0.0.1:9")
        self.addCleanup(shutil.rmtree, dead, True)
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                result, axi = drive(self.fleet.script(client), QUOTA_VERB, dead,
                                    *quota_argv(AGENT, **BY_FLAGS))
                context = f"{client}: {why(result, axi)}"
                self.assertEqual(result.returncode, REFUSED_EXIT, context)
                self.assertEqual(axi.get("verb"), QUOTA_VERB, context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertTrue(str(axi.get("error") or "").strip(), context)


if __name__ == "__main__":
    unittest.main()
