"""The shared module declares every client's `regression --coverage` switch
through one path, `add_regression_coverage_arg(parser, tool)`.

  * Each coverage tool's declaration is a `store_true` `--coverage` whose help
    opens with the fleet's one sentence, `REGRESSION_COVERAGE_HELP`, and then
    names the stack's own tool in a sentence of its own ("With it, ...").
  * go's tool is `coverprofile`: its help keeps go's own wording after the
    shared sentence — each invocation's coverprofile (`go test -coverprofile`),
    merged into one, sent with the run's close as `go-coverprofile`, and a
    profile that was not written leaves the run with no coverage.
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


def _plain(text):
    """Lower-cased, backticks dropped, whitespace runs collapsed."""
    return " ".join((text or "").replace("`", "").lower().split())


def _coverage_action(parser):
    """The parser's `--coverage` action, or None when it declares none."""
    for action in parser._actions:
        if "--coverage" in action.option_strings:
            return action
    return None


class RegressionCoverageSwitchDeclarationTest(unittest.TestCase):
    """`add_regression_coverage_arg` declares one opt-in `--coverage` per
    coverage tool, each help opening with the shared sentence."""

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

    def _help(self, tool):
        """The help of the `--coverage` flag `tool` declares; the test fails
        when it declares none."""
        action = _coverage_action(self._declare(tool))
        if action is None:
            self.fail(f"{tool} declared no --coverage flag")
        return action.help or ""

    def test_coverprofile_declares_coverage_whose_help_opens_with_the_shared_sentence(self):
        text = self._help("coverprofile")
        self.assertTrue(
            text.startswith(self.axi.REGRESSION_COVERAGE_HELP + " With it, "),
            f"coverprofile's --coverage help opens with the shared sentence, "
            f"then 'With it, ': {text!r}")

    def test_coverprofile_help_keeps_gos_own_wording_after_the_shared_sentence(self):
        text = self._help("coverprofile")
        after = _plain(text[len(self.axi.REGRESSION_COVERAGE_HELP):])
        self.assertIn("go test -coverprofile", after, f"help: {text!r}")
        self.assertRegex(after, r"\bmerged?\b[^.;]{0,20}\binto one\b",
                         f"help: {text!r}")
        self.assertIn("a block covered when any covered it", after,
                      f"help: {text!r}")
        self.assertIn("go-coverprofile", after, f"help: {text!r}")
        self.assertIn(
            "a profile that was not written leaves the run with no coverage",
            after, f"help: {text!r}")

    def test_coverprofile_coverage_switch_is_off_unless_given(self):
        parser = self._declare("coverprofile")
        self.assertIs(parser.parse_args([]).coverage, False)
        self.assertIs(parser.parse_args(["--coverage"]).coverage, True)

    def test_coverprofile_declares_exactly_one_coverage_flag(self):
        parser = self._declare("coverprofile")
        declared = [action for action in parser._actions
                    if "--coverage" in action.option_strings]
        self.assertEqual(len(declared), 1, f"declared: {declared!r}")
        self.assertEqual(declared[0].option_strings, ["--coverage"])

    def test_guard_every_existing_tool_declares_coverage_with_the_shared_sentence(self):
        """GUARD — holds today for the four tools already declared."""
        for tool in ("lcov", "coverage.py", "JaCoCo", "llvm-cov"):
            with self.subTest(tool=tool):
                text = self._help(tool)
                self.assertTrue(
                    text.startswith(
                        self.axi.REGRESSION_COVERAGE_HELP + " With it, "),
                    f"{tool}'s --coverage help: {text!r}")

    def test_each_tool_declares_its_own_help_distinct_from_the_others(self):
        helps = {tool: self._help(tool) for tool in KNOWN_TOOLS}
        self.assertEqual(
            len(set(helps.values())), len(KNOWN_TOOLS) - 1,
            f"bun's and arduino's lcov share one help; every other tool's is "
            f"its own: {helps!r}")
        self.assertNotIn(helps["coverprofile"],
                         [helps[tool] for tool in KNOWN_TOOLS if tool != "coverprofile"])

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
