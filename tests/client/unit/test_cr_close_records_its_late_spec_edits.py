"""`cr-close --late-spec-edits <n>` records the CR's late spec edits on the
plan it closes, through every client.

- The count is sent as `lateSpecEdits` in the close's plan PATCH, beside
  `status` and `merge`, and the envelope states it; 0 is sent as 0. Not
  given, nothing is sent and the envelope states nothing.
- A count that is not a whole number of 0 or more is a usage refusal, made
  before anything is read or closed.
- A refusal that offers a re-run of `cr-close` carries the count in the
  command it offers.
- `cr-close --help` describes the flag.

Every case drives a client's real `main()` in process over a scripted board
(tests/client/cr_declarations_drive_helpers.py), once per client.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_cr_close_records_its_late_spec_edits
"""

import argparse
import unittest
from unittest import mock

from tests.client.cr_declarations_drive_helpers import (
    GATE_MILESTONES_PATH,
    MILESTONE_POST_PATH,
    PLANS_PATH,
    PROJECT_KEY,
    USAGE_EXIT,
    ClientDriveCase,
    ScriptedBoard,
    command_flags,
    verb_parser,
)

CR = "DCL-CLOSE"
PLAN_ID = 41
PLAN_PATCH_PATH = f"{PLANS_PATH}/{PLAN_ID}"
COMMIT = "feedc0de0325"


def open_plan():
    """One open plan for the CR, its one cycle done."""
    return {"planId": PLAN_ID, "projectKey": PROJECT_KEY, "cr": CR,
            "status": "open", "orchestrator": "orc",
            "cycles": [{"id": 701, "label": "solo", "status": "done"}]}


GREEN_GATE = {"id": "evt-1-1", "type": "pre-merge-gate", "label": CR,
              "outcome": "pass", "passed": 4, "failed": 0, "timestamp": 1,
              "scope": "full", "context": {"cr": CR, "cycleId": 701}}


def close_board(gates=(GREEN_GATE,)):
    return ScriptedBoard(
        gets={PLANS_PATH: {"ok": True, "plans": [open_plan()]},
              GATE_MILESTONES_PATH: {"ok": True, "milestones": list(gates)}},
        posts={MILESTONE_POST_PATH: {"ok": True, "id": "evt-2-1"}},
        patch={"ok": True, "plan": {**open_plan(), "status": "closed"}})


class _CrCloseLateSpecEdits(ClientDriveCase):

    def close(self, extra, board=None, commit=COMMIT):
        board = board or close_board()
        code, axi = self.drive(["cr-close", "--commit", commit, "--cr", CR,
                                "--agent", "orc", *extra], board)
        return code, axi, board

    def patch_body(self, board, code, axi):
        patches = board.sent("PATCH", PLAN_PATCH_PATH)
        self.assertEqual(len(patches), 1, f"one close; {self.why(code, axi)}")
        return patches[0]

    def test_late_spec_edits_are_sent_beside_status_and_merge_and_the_envelope_states_them(self):
        for count in (3, 0):
            with self.subTest(late_spec_edits=count):
                code, axi, board = self.close(["--late-spec-edits", str(count)])
                context = self.why(code, axi)
                self.assertEqual(
                    self.patch_body(board, code, axi),
                    {"status": "closed", "merge": {"commit": COMMIT},
                     "agentId": "orc", "lateSpecEdits": count}, context)
                self.assertEqual(code, 0, context)
                self.assertIs(axi.get("ok"), True, context)
                self.assertEqual(axi.get("lateSpecEdits"), count, context)

    def test_late_spec_edits_not_given_sends_nothing_and_states_nothing(self):
        code, axi, board = self.close(["--late-spec-edits", "1"])
        self.assertEqual(self.patch_body(board, code, axi).get("lateSpecEdits"), 1,
                         self.why(code, axi))
        code, axi, board = self.close([])
        context = self.why(code, axi)
        self.assertEqual(self.patch_body(board, code, axi),
                         {"status": "closed", "merge": {"commit": COMMIT},
                          "agentId": "orc"}, context)
        self.assertEqual(code, 0, context)
        self.assertNotIn("lateSpecEdits", axi, context)

    def test_a_count_that_is_not_a_whole_number_of_zero_or_more_is_refused_before_anything_is_read(self):
        code, axi, board = self.close(["--late-spec-edits", "2"])
        self.assertEqual(self.patch_body(board, code, axi).get("lateSpecEdits"), 2,
                         self.why(code, axi))
        for value in ("-1", "1.5", "two", ""):
            with self.subTest(late_spec_edits=value):
                code, axi, board = self.close([f"--late-spec-edits={value}"])
                context = self.why(code, axi)
                self.assertEqual(code, USAGE_EXIT, context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertIn("late-spec-edits", str(axi.get("error")), context)
                self.assertEqual(board.requests, [],
                                 f"nothing is read, closed or posted; {context}")

    def assertReRunsCarry(self, axi, context, count, **also):
        offered = [flags for flags in
                   (command_flags(line, "cr-close") for line in axi.get("help") or [])
                   if flags is not None]
        self.assertTrue(offered, f"the refusal offers a cr-close re-run; {context}")
        for flags in offered:
            self.assertEqual(flags.get("--late-spec-edits"), str(count),
                             f"the re-run carries the count; {context}")
            for flag, value in also.items():
                self.assertIn(flag, flags, context)
                if value is not None:
                    self.assertEqual(flags[flag], value, context)

    def test_a_gate_refusals_close_with_a_reason_carries_the_count(self):
        board = close_board(gates=())
        code, axi, board = self.close(["--late-spec-edits", "2"], board)
        context = self.why(code, axi)
        self.assertEqual(code, 1, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertEqual(board.sent("PATCH"), [], f"nothing closed; {context}")
        self.assertReRunsCarry(axi, context, 2,
                               **{"--accept-failing-gate": "<reason>", "--cr": CR})

    def test_an_unresolvable_commits_re_run_carries_the_count(self):
        resolve = mock.patch.object(self.module._axi(), "resolve_merge_commit",
                                    return_value=None)
        with resolve:
            code, axi, board = self.close(["--late-spec-edits", "4"],
                                          commit="no-such-branch")
        context = self.why(code, axi)
        self.assertEqual(code, 1, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertEqual(board.sent("PATCH"), [], f"nothing closed; {context}")
        self.assertReRunsCarry(axi, context, 4, **{"--cr": CR})

    def test_cr_close_help_describes_late_spec_edits(self):
        parser = verb_parser(self.CLIENT, "cr-close")
        self.assertIsNotNone(parser, f"{self.CLIENT} has a cr-close verb")
        assert parser is not None
        by_flag = {flag: action for action in parser._actions
                   for flag in action.option_strings}
        action = by_flag.get("--late-spec-edits")
        self.assertIsNotNone(action, f"{self.CLIENT}: cr-close takes --late-spec-edits")
        assert action is not None
        self.assertIsInstance(action.help, str)
        self.assertNotEqual(action.help, argparse.SUPPRESS)
        self.assertTrue((action.help or "").strip(),
                        f"{self.CLIENT}: --late-spec-edits is described")
        self.assertIn("--late-spec-edits", parser.format_help())


class PythonCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "python"


class BunCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "bun"


class RustCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "rust"


class MvnCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "mvn"


class ArduinoCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "arduino"


class GoCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "go"


class EdaCrCloseLateSpecEditsTest(_CrCloseLateSpecEdits, unittest.TestCase):
    CLIENT = "eda"


if __name__ == "__main__":
    unittest.main()
