"""A session report giving empty text for a field the board refuses empty is
refused by the client before anything is sent: the usage exit, `ok: false`,
and an error naming the field, given by flag or in a JSON report alike.

The free-text fields the board refuses empty are `session-start`'s harness,
provider, model, effort and cr, and `session-state`'s message. (A verdict is
kept as reported, in any words, so it is not one of them.)

Every drive is a real subprocess of a client from a scratch copy of the fleet,
against a recording double of the board's session routes, which shows that
nothing was sent.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.fleet.integration.test_empty_text_is_refused_before_a_session_report_is_sent
"""

import re
import shutil
import unittest

from tests.client.project_create_harness import CLIENT_SCRIPTS, ScratchFleet
from tests.client.session_verbs_harness import (
    USAGE_EXIT,
    SessionBoard,
    drive,
    flags_for,
    json_report,
    make_session_project,
    scratch_dir,
    why,
    write_report,
)

AGENT = "empty-text-agent"

#: Each verb's free-text fields the board refuses empty, and the report's
#: required fields they are given beside.
FREE_TEXT = {
    "session-start": (("harness", "provider", "model", "effort", "cr"), {"role": "RED"}),
    "session-state": (("message",), {"state": "working"}),
}


class EmptyTextIsRefusedBeforeItIsSentTest(unittest.TestCase):

    board: SessionBoard
    fleet: ScratchFleet

    @classmethod
    def setUpClass(cls):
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

    def setUp(self):
        self.board.reset()
        self.root = make_session_project(self.board.base_url)
        self.addCleanup(shutil.rmtree, self.root, True)
        self.scratch = scratch_dir(self)

    def assert_refused_naming(self, result, axi, field, context):
        context = f"{context}: {why(result, axi)}"
        self.assertEqual(result.returncode, USAGE_EXIT, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertRegex(str(axi.get("error") or ""), rf"\b{re.escape(field)}\b", context)
        self.assertEqual(self.board.writes(), [], f"nothing is sent: {context}")

    def test_empty_text_given_by_flag_is_refused_with_the_usage_exit_naming_the_field(self):
        for client in CLIENT_SCRIPTS:
            for verb, (fields, required) in FREE_TEXT.items():
                for field in fields:
                    with self.subTest(client=client, verb=verb, field=field):
                        self.board.reset()
                        result, axi = drive(self.fleet.script(client), verb, self.root,
                                            "--agent", AGENT,
                                            *flags_for(verb, {**required, field: ""}))
                        self.assert_refused_naming(result, axi, field,
                                                   f"{client} {verb} --{field} ''")

    def test_empty_text_in_a_json_report_is_refused_with_the_usage_exit_naming_the_field(self):
        for client in CLIENT_SCRIPTS:
            for verb, (fields, required) in FREE_TEXT.items():
                for field in fields:
                    with self.subTest(client=client, verb=verb, field=field):
                        self.board.reset()
                        path = write_report(self.scratch, f"{client}-{verb}-{field}.json",
                                            json_report(self, verb, {**required, field: ""}))
                        result, axi = drive(self.fleet.script(client), verb, self.root,
                                            "--agent", AGENT, "--report", str(path))
                        self.assert_refused_naming(result, axi, field,
                                                   f"{client} {verb} report {field}=''")


if __name__ == "__main__":
    unittest.main()
