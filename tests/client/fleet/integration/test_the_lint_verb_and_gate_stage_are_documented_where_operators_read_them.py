"""The `lint` verb is named in the next steps an envelope gives an operator.

- **Next steps.** `HELP_STEPS["check"]` names `lint` as a step, since a gate
  runs lint after check; a clean `lint` names the tests as its next step and
  a failing one names `lint` again, each as a runnable verb, as every other
  `help[]` step is.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.fleet.integration.test_the_lint_verb_and_gate_stage_are_documented_where_operators_read_them
"""

import re
import unittest

from tests.client.lint_verb_harness import LintDriveMixin, lint_table
from tests.client.client_fleet_envelope_census_helpers import (
    _load_module,
)
from tests.client import client_script

AXI_MODULE_PATH = client_script("_crucible_axi.py")


class TheNextStepsNameLintTest(LintDriveMixin, unittest.TestCase):
    """`check`'s next step is lint where a gate runs lint next; a clean lint's
    next step is the tests, and a failing lint's is lint again, each a
    runnable verb as every other `help[]` step is."""

    RUFF = "lint-words-ruff"

    def setUp(self):
        super().setUp()
        self.fake(self.RUFF)
        self.root = self.project(lint_table([self.RUFF, "check", "."], format="ruff"))

    def help_steps(self, exit_code):
        self.say((("out", "app/a.py:1:1: F401 `os` imported but unused\n"),)
                 if exit_code else (), exit_code=exit_code)
        result, axi = self.run_client("python", self.root)
        self.assertEqual((axi.get("verb"), axi.get("exit")), ("lint", exit_code),
                         f"stdout={result.stdout!r} stderr={result.stderr[-2000:]}")
        return axi.get("help") or []

    def test_the_check_step_names_lint(self):
        steps = _load_module(AXI_MODULE_PATH, "lint_words_axi").HELP_STEPS["check"]
        self.assertTrue([s for s in steps if re.match(r"lint\b", s)],
                        f"HELP_STEPS['check'] names the lint verb as a step; got {steps!r}")

    def test_a_clean_lint_names_the_test_verb_as_its_next_step(self):
        steps = self.help_steps(0)
        self.assertTrue([s for s in steps if re.match(r"test\b", s)],
                        f"a clean lint's help names `test` as a step; got {steps!r}")

    def test_a_failing_lint_names_lint_again_as_its_next_step(self):
        steps = self.help_steps(1)
        self.assertTrue([s for s in steps if re.match(r"lint\b", s)],
                        f"a failing lint's help names `lint` as a step; got {steps!r}")


if __name__ == "__main__":
    unittest.main()
