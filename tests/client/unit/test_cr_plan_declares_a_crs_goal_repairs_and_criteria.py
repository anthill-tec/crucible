"""`cr-plan` declares a CR's goal, the CRs it corrects and its acceptance
criteria, and withdraws any of them, through every client.

- `--goal <text>`, `--corrects <cr>[,<cr>…]` and `--acs <n>` send `goal`,
  `corrects` (a list, blank names dropped) and `acs` in the plan body; the
  envelope's entry carries what the board answered.
- A declaration not given is not sent; `--acs 0` is sent as 0.
- `--withdraw goal,corrects,acs` (any of the three) sends those as null. An
  unknown name, or a field both given and withdrawn, is refused before
  anything is sent, naming it.
- A `--corrects` naming no CR (empty, or only blanks and commas) is refused
  before anything is sent, naming it: `--withdraw corrects` is the way to
  withdraw it.
- `--acs` that is not a whole number of 0 or more is a usage refusal; what
  the board refuses (a CR correcting itself) reaches the envelope with the
  board's error and help.
- A warning the board answers (a corrected CR it does not hold) rides the
  envelope's `warnings`, and the verb still succeeds.
- A `cr-plan` missing `--release` or `--wave` still asks, and each command
  it offers carries the declarations given.
- `cr-plan --help` describes each of the four flags.

Every case drives a client's real `main()` in process over a scripted board
(tests/client/cr_declarations_drive_helpers.py), once per client.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_cr_plan_declares_a_crs_goal_repairs_and_criteria
"""

import argparse
import unittest

from tests.client.cr_declarations_drive_helpers import (
    PLAN_PATH,
    PROPOSALS_PATH,
    USAGE_EXIT,
    ClientDriveCase,
    ScriptedBoard,
    board_refusal,
    command_flags,
    verb_parser,
)

CR = "DCL-NEW"
BASE_ARGV = ["cr-plan", "--cr", CR, "--release", "9.1.0", "--wave", "1",
             "--title", "a declared cr", "--agent", "orc"]
BASE_BODY = {"cr": CR, "release": "9.1.0", "wave": "1",
             "title": "a declared cr", "agentId": "orc"}


def planned(**entry):
    """The board's answer to a plan call: its entry, no warnings."""
    return {"ok": True, "converged": False,
            "entry": {"cr": CR, "release": "9.1.0", "wave": "1",
                      "title": "a declared cr", **entry},
            "warnings": [], "unknownDependencies": []}


def proposals(*labels_and_waves):
    return {"ok": True, "totalCount": len(labels_and_waves),
            "proposals": [{"label": label, "timestamp": 1787149125000,
                           "waves": list(waves)}
                          for label, waves in labels_and_waves]}


class _CrPlanDeclarations(ClientDriveCase):

    def plan(self, extra, answer=None):
        """Drive `cr-plan` with `extra` flags; answer `(code, axi, board)`."""
        board = ScriptedBoard(posts={PLAN_PATH: answer or planned()},
                              gets={PROPOSALS_PATH: proposals(("9.1.0", ["1"]))})
        code, axi = self.drive(BASE_ARGV + list(extra), board)
        return code, axi, board

    def sent_body(self, board, code, axi):
        bodies = board.sent("POST", PLAN_PATH)
        self.assertEqual(len(bodies), 1,
                         f"exactly one plan post; {self.why(code, axi)}")
        return bodies[0]

    def assertRefusedBeforeSending(self, code, axi, board, named):
        context = self.why(code, axi)
        self.assertEqual(code, USAGE_EXIT, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertEqual(board.sent("POST"), [], f"nothing is sent; {context}")
        self.assertIn(named, str(axi.get("error")),
                      f"the refusal names {named!r}; {context}")

    # ── declare ───────────────────────────────────────────────────────────

    def test_goal_corrects_and_acs_are_sent_and_the_answers_entry_carries_them(self):
        answer = planned(goal="G-faster-feedback",
                         corrects=["DCL-OLD", "DCL-OLDER"], acs=7)
        code, axi, board = self.plan(
            ["--goal", "G-faster-feedback", "--corrects", "DCL-OLD,DCL-OLDER",
             "--acs", "7"], answer)
        context = self.why(code, axi)
        self.assertEqual(
            self.sent_body(board, code, axi),
            {**BASE_BODY, "goal": "G-faster-feedback",
             "corrects": ["DCL-OLD", "DCL-OLDER"], "acs": 7}, context)
        self.assertEqual(code, 0, context)
        self.assertIs(axi.get("ok"), True, context)
        entry = axi.get("entry") or {}
        self.assertEqual(
            (entry.get("goal"), entry.get("corrects"), entry.get("acs")),
            ("G-faster-feedback", ["DCL-OLD", "DCL-OLDER"], 7), context)

    def test_corrects_drops_blank_names_and_a_goal_is_sent_exactly_as_given(self):
        code, axi, board = self.plan(
            ["--goal", "G 7: faster feedback", "--corrects", ",DCL-OLD,, ,DCL-OLDER,"])
        body = self.sent_body(board, code, axi)
        self.assertEqual(body.get("corrects"), ["DCL-OLD", "DCL-OLDER"],
                         self.why(code, axi))
        self.assertEqual(body.get("goal"), "G 7: faster feedback", self.why(code, axi))

    # ── not given, not sent ───────────────────────────────────────────────

    def test_a_declaration_not_given_is_not_sent(self):
        code, axi, board = self.plan(["--goal", "G-only"])
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "goal": "G-only"}, self.why(code, axi))

    def test_acs_zero_is_sent_as_zero(self):
        code, axi, board = self.plan(["--acs", "0"])
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "acs": 0}, self.why(code, axi))
        self.assertEqual(code, 0, self.why(code, axi))

    # ── withdraw ──────────────────────────────────────────────────────────

    def test_withdrawing_all_three_sends_each_as_null(self):
        code, axi, board = self.plan(["--withdraw", "goal,corrects,acs"])
        self.assertEqual(
            self.sent_body(board, code, axi),
            {**BASE_BODY, "goal": None, "corrects": None, "acs": None},
            self.why(code, axi))
        self.assertEqual(code, 0, self.why(code, axi))

    def test_withdrawing_one_sends_only_it_as_null_beside_the_others_given(self):
        code, axi, board = self.plan(["--goal", "G-new", "--withdraw", "acs"])
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "goal": "G-new", "acs": None},
                         self.why(code, axi))

    def test_withdrawing_an_unknown_name_is_refused_before_anything_is_sent(self):
        code, axi, board = self.plan(["--withdraw", "corrects"])
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "corrects": None}, self.why(code, axi))
        for value, named in (("points", "points"), ("goal,bogus", "bogus")):
            with self.subTest(withdraw=value):
                code, axi, board = self.plan(["--withdraw", value])
                self.assertRefusedBeforeSending(code, axi, board, named)

    def test_a_corrects_naming_no_cr_is_refused_before_anything_is_sent(self):
        for value in ("", " ", ",", " , ,"):
            with self.subTest(corrects=value):
                code, axi, board = self.plan([f"--corrects={value}"])
                self.assertRefusedBeforeSending(code, axi, board, "corrects")

    def test_a_field_both_given_and_withdrawn_is_refused_before_anything_is_sent(self):
        code, axi, board = self.plan(["--withdraw", "goal"])
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "goal": None}, self.why(code, axi))
        for flags, named in ((["--goal", "G-x", "--withdraw", "goal"], "goal"),
                             (["--corrects", "DCL-OLD", "--withdraw", "corrects"],
                              "corrects"),
                             (["--acs", "3", "--withdraw", "goal,acs"], "acs")):
            with self.subTest(flags=flags):
                code, axi, board = self.plan(flags)
                self.assertRefusedBeforeSending(code, axi, board, named)

    # ── refusals ──────────────────────────────────────────────────────────

    def test_acs_that_is_not_a_whole_number_of_zero_or_more_is_a_usage_refusal(self):
        code, axi, board = self.plan(["--acs", "3"])
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "acs": 3}, self.why(code, axi))
        for value in ("-1", "2.5", "three", ""):
            with self.subTest(acs=value):
                code, axi, board = self.plan([f"--acs={value}"])
                self.assertRefusedBeforeSending(code, axi, board, "acs")

    def test_the_boards_refusal_of_a_cr_correcting_itself_reaches_the_envelope(self):
        error = f"corrects: {CR} cannot correct itself"
        help_steps = [f"cr-plan --cr {CR} --corrects <another cr>"]
        code, axi, board = self.plan(["--corrects", CR],
                                     board_refusal(400, error, help_steps))
        context = self.why(code, axi)
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "corrects": [CR]}, context)
        self.assertEqual(code, 1, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertIn(error, str(axi.get("error")), context)
        self.assertEqual(axi.get("help"), [f"{step} --agent orc" for step in help_steps],
                         context)

    # ── a warning is shown ────────────────────────────────────────────────

    def test_a_corrected_cr_the_board_does_not_hold_is_a_warning_and_the_plan_succeeds(self):
        warning = {"code": "unknown-corrected",
                   "detail": "DCL-GHOST is not a CR this board holds"}
        answer = {**planned(corrects=["DCL-GHOST"]), "warnings": [warning]}
        code, axi, board = self.plan(["--corrects", "DCL-GHOST"], answer)
        context = self.why(code, axi)
        self.assertEqual(self.sent_body(board, code, axi),
                         {**BASE_BODY, "corrects": ["DCL-GHOST"]}, context)
        self.assertEqual(code, 0, context)
        self.assertIs(axi.get("ok"), True, context)
        self.assertEqual(axi.get("warnings"), [warning], context)

    # ── the ask keeps them ────────────────────────────────────────────────

    def test_the_ask_offers_commands_that_carry_the_declarations_given(self):
        for extra, expected in (
                (["--goal", "G-faster-feedback", "--corrects", "DCL-OLD,DCL-OLDER",
                  "--acs", "3"],
                 {"--goal": "G-faster-feedback", "--corrects": "DCL-OLD,DCL-OLDER",
                  "--acs": "3"}),
                (["--acs", "0"], {"--acs": "0"})):
            with self.subTest(declared=extra):
                board = ScriptedBoard(
                    gets={PROPOSALS_PATH: proposals(("0.2.0", ["4", "5"]))})
                code, axi = self.drive(
                    ["cr-plan", "--cr", CR, "--title", "the next verb",
                     "--agent", "orc", *extra], board)
                context = self.why(code, axi)
                self.assertEqual(code, USAGE_EXIT, context)
                self.assertEqual(board.sent("POST"), [], context)
                self.assertEqual(axi.get("needs"), ["release", "wave"], context)
                offered = [flags for flags in
                           (command_flags(line, "cr-plan") for line in axi.get("help") or [])
                           if flags is not None]
                self.assertEqual(len(offered), 2, f"one command per wave; {context}")
                for flags in offered:
                    self.assertEqual({flag: flags.get(flag) for flag in expected},
                                     expected, context)
                    self.assertEqual(flags.get("--cr"), CR, context)
                    self.assertEqual(flags.get("--release"), "0.2.0", context)

    # ── the help ──────────────────────────────────────────────────────────

    def test_cr_plan_help_describes_goal_corrects_acs_and_withdraw(self):
        parser = verb_parser(self.CLIENT, "cr-plan")
        self.assertIsNotNone(parser, f"{self.CLIENT} has a cr-plan verb")
        assert parser is not None
        by_flag = {flag: action for action in parser._actions
                   for flag in action.option_strings}
        shown = parser.format_help()
        for flag in ("--goal", "--corrects", "--acs", "--withdraw"):
            with self.subTest(flag=flag):
                action = by_flag.get(flag)
                self.assertIsNotNone(action, f"{self.CLIENT}: cr-plan takes {flag}")
                assert action is not None
                self.assertIsInstance(action.help, str)
                self.assertNotEqual(action.help, argparse.SUPPRESS)
                self.assertTrue((action.help or "").strip(),
                                f"{self.CLIENT}: {flag} is described")
                self.assertIn(flag, shown, f"{self.CLIENT}: cr-plan --help shows {flag}")


class PythonCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "python"


class BunCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "bun"


class RustCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "rust"


class MvnCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "mvn"


class ArduinoCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "arduino"


class GoCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "go"


class EdaCrPlanDeclarationsTest(_CrPlanDeclarations, unittest.TestCase):
    CLIENT = "eda"


if __name__ == "__main__":
    unittest.main()
