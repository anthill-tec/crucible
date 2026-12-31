"""`cr-plan` declares on a CR already filed by its name alone, through every
client.

- `cr-plan --cr X` with any of `--goal`, `--corrects`, `--acs`, `--withdraw`
  and `--points`, and none of `--release`, `--wave` and `--title`, sends the
  CR and exactly those, asking nothing first; the envelope's entry carries
  what the board answered.
- What the board refuses (a CR it does not hold, which needs its release,
  wave and title) reaches the envelope with the board's error and help.
- With one or two of `--release`, `--wave` and `--title` given, or with
  nothing to declare, the call asks or is refused as before: it exits with
  the usage code and sends nothing.

Every case drives a client's real `main()` in process over a scripted board
(tests/client/cr_declarations_drive_helpers.py), once per client.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_cr_plan_declares_on_a_filed_cr_by_its_name_alone
"""

import unittest

from tests.client.cr_declarations_drive_helpers import (
    PLAN_PATH,
    PROPOSALS_PATH,
    USAGE_EXIT,
    ClientDriveCase,
    ScriptedBoard,
    board_refusal,
)

CR = "NAMED-FILED"
AGENT = "orc"


def held(**entry):
    """The board's answer to a declaration on the held CR: its entry, with
    the release, wave and title it holds."""
    return {"ok": True, "converged": False,
            "entry": {"cr": CR, "release": "9.1.0", "wave": "3",
                      "title": "the held brief", **entry},
            "warnings": [], "unknownDependencies": []}


def proposals():
    return {"ok": True, "totalCount": 1,
            "proposals": [{"label": "9.1.0", "timestamp": 1787149125000,
                           "waves": ["3"]}]}


class _CrPlanByNameAlone(ClientDriveCase):

    def by_name(self, extra, answer=None):
        """Drive `cr-plan --cr CR <extra> --agent orc`; answer `(code, axi, board)`."""
        board = ScriptedBoard(posts={PLAN_PATH: answer or held()},
                              gets={PROPOSALS_PATH: proposals()})
        code, axi = self.drive(["cr-plan", "--cr", CR, *extra, "--agent", AGENT], board)
        return code, axi, board

    def test_each_declaration_by_name_alone_sends_exactly_it_and_asks_nothing(self):
        cases = (
            (["--goal", "G-named"], {"goal": "G-named"}),
            (["--corrects", "NAMED-OLD,NAMED-OLDER"], {"corrects": ["NAMED-OLD", "NAMED-OLDER"]}),
            (["--acs", "6"], {"acs": 6}),
            (["--acs", "0"], {"acs": 0}),
            (["--withdraw", "goal,acs"], {"goal": None, "acs": None}),
            (["--withdraw", "corrects"], {"corrects": None}),
            (["--points", "5"], {"points": 5}),
            (["--goal", "G-all", "--corrects", "NAMED-OLD", "--acs", "4", "--points", "8"],
             {"goal": "G-all", "corrects": ["NAMED-OLD"], "acs": 4, "points": 8}),
        )
        for extra, declared in cases:
            with self.subTest(flags=extra):
                code, axi, board = self.by_name(extra, held(**{
                    k: v for k, v in declared.items() if v is not None}))
                context = self.why(code, axi)
                self.assertEqual(board.sent("POST", PLAN_PATH),
                                 [{"cr": CR, "agentId": AGENT, **declared}],
                                 f"exactly one plan post, with only the CR and what was given; {context}")
                self.assertEqual(board.sent("GET", PROPOSALS_PATH), [],
                                 f"no question is asked; {context}")
                self.assertEqual(code, 0, context)
                self.assertIs(axi.get("ok"), True, context)
                entry = axi.get("entry") or {}
                self.assertEqual(
                    (entry.get("cr"), entry.get("release"), entry.get("wave"), entry.get("title")),
                    (CR, "9.1.0", "3", "the held brief"), context)

    def test_the_boards_refusal_of_a_cr_it_does_not_hold_reaches_the_envelope(self):
        error = (f"{CR} is not on the board: a CR not filed needs its release, "
                 f"wave and title")
        help_steps = [f"cr-plan --cr {CR} --release <v> --wave <n> --title <brief>"]
        code, axi, board = self.by_name(["--goal", "G-named"],
                                        board_refusal(400, error, help_steps))
        context = self.why(code, axi)
        self.assertEqual(board.sent("POST", PLAN_PATH),
                         [{"cr": CR, "agentId": AGENT, "goal": "G-named"}], context)
        self.assertEqual(code, 1, context)
        self.assertIs(axi.get("ok"), False, context)
        self.assertIn(error, str(axi.get("error")), context)
        self.assertEqual(axi.get("help"), [f"{step} --agent {AGENT}" for step in help_steps],
                         context)

    def test_one_or_two_of_release_wave_and_title_ask_or_refuse_as_before(self):
        for extra in (
                ["--title", "a new brief", "--goal", "G-named"],
                ["--release", "9.1.0", "--goal", "G-named"],
                ["--wave", "3", "--acs", "2"],
                ["--release", "9.1.0", "--wave", "3", "--acs", "2"],
                ["--wave", "3", "--title", "a new brief", "--points", "5"],
                ["--release", "9.1.0", "--title", "a new brief", "--withdraw", "goal"]):
            with self.subTest(flags=extra):
                code, axi, board = self.by_name(extra)
                context = self.why(code, axi)
                self.assertEqual(code, USAGE_EXIT, context)
                self.assertEqual(board.sent("POST"), [], f"nothing is sent; {context}")

    def test_nothing_to_declare_asks_or_refuses_as_before(self):
        code, axi, board = self.by_name([])
        context = self.why(code, axi)
        self.assertEqual(code, USAGE_EXIT, context)
        self.assertEqual(board.sent("POST"), [], f"nothing is sent; {context}")


class PythonCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "python"


class BunCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "bun"


class RustCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "rust"


class MvnCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "mvn"


class ArduinoCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "arduino"


class GoCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "go"


class EdaCrPlanByNameAloneTest(_CrPlanByNameAlone, unittest.TestCase):
    CLIENT = "eda"


if __name__ == "__main__":
    unittest.main()
