"""The shared module declares every client's `regression --coverage` switch
through one path, `add_regression_coverage_arg(parser, tool)`.

  * Each coverage tool's declaration is an opt-in `--coverage` switch.
  * An unknown tool is refused with a `ValueError` naming every known tool,
    and the parser is left without a `--coverage` flag.

Each case calls the real shared function on a fresh `argparse` parser and
reads the declared action, or parses real argv through it.

Invocation:
    python3 clients/python-crucible.py test \
        --tests tests.client.unit.test_regression_coverage_switch_declarations
"""

import argparse
import unittest

from tests.client import load_client

KNOWN_TOOLS = ("lcov", "coverage.py", "JaCoCo", "llvm-cov", "coverprofile")

def _coverage_action(parser):
    """The parser's `--coverage` action, or None when it declares none."""
    for action in parser._actions:
        if "--coverage" in action.option_strings:
            return action
    return None

class RegressionCoverageSwitchDeclarationTest(unittest.TestCase):
    """`add_regression_coverage_arg` declares one opt-in `--coverage` per
    coverage tool."""

    @classmethod
    def setUpClass(cls):
        cls.axi = load_client("_crucible_axi.py")

    def _declare(self, tool):
        parser = argparse.ArgumentParser(prog=f"declares-{tool}")
        try:
            self.axi.add_regression_coverage_arg(parser, tool)
        except ValueError as refused:
            self.fail(f"the shared module declares no --coverage for {tool!r}: "
                      f"{refused}")
        return parser

    def test_coverprofile_coverage_switch_is_off_unless_given(self):
        parser = self._declare("coverprofile")
        self.assertIs(parser.parse_args([]).coverage, False)
        self.assertIs(parser.parse_args(["--coverage"]).coverage, True)

    def test_an_unknown_tool_is_refused_naming_all_five_known_tools(self):
        parser = argparse.ArgumentParser(prog="declares-unknown")
        with self.assertRaises(ValueError) as refused:
            self.axi.add_regression_coverage_arg(parser, "gcov")
        message = str(refused.exception)
        self.assertIn("'gcov'", message)
        for tool in KNOWN_TOOLS:
            with self.subTest(tool=tool):
                self.assertIn(tool, message,
                              f"the refusal names known tool {tool!r}: {message!r}")
        self.assertIsNone(_coverage_action(parser),
                          "a refused tool leaves the parser without --coverage")

if __name__ == "__main__":
    unittest.main()
