"""The go client counts a `go test -list` output's names, and lists a run's
top-level element.

`_count_listed(text)` counts the listed `Test*`, `Fuzz*` and `Example*` names
of a `go test -list <re> -json` output, never a `Benchmark*` name or a package
summary line, and answers None when nothing in it can be read.
`_list_pattern(run)` answers `<re>`: `.` with no `--run`, else the top-level
element of `--run` (before its first unbracketed `/`).

Pure: the client module is loaded and its two readers are called on text.
The runs that use them, with the real `go`, are
`tests/client/go/integration/test_a_go_run_counts_its_total_from_go_test_list.py`.
"""

import json
import unittest

from tests.client.go_client_harness import (
    FIXTURES,
    MODULE_LISTED,
)
from tests.client.live_run_harness import load_client

CAPTURED = FIXTURES / "captured"


def _output(text, package="example.com/p"):
    return json.dumps({"Action": "output", "Package": package, "Output": text})


class TheListIsCountedTest(unittest.TestCase):
    """`_count_listed`: the names of a `go test -list <re> -json` output."""

    @classmethod
    def setUpClass(cls):
        cls.client = load_client("go-crucible.py")

    def test_tests_fuzz_tests_and_examples_are_counted_and_benchmarks_and_summaries_are_not(self):
        text = "\n".join([
            '{"Action":"start","Package":"example.com/p"}',
            _output("TestA\n"), _output("TestB\n"), _output("BenchmarkX\n"),
            _output("FuzzF\n"), _output("ExampleHello\n"),
            _output("ok  \texample.com/p\t0.002s\n"),
            _output("?   \texample.com/q\t[no test files]\n", "example.com/q"),
            '{"Action":"pass","Package":"example.com/p","Elapsed":0.002}',
        ]) + "\n"
        self.assertEqual(self.client._count_listed(text), 4)

    def test_the_captured_list_of_the_fixture_module_counts_its_eleven_names(self):
        text = (CAPTURED / "module-list.jsonl").read_text(encoding="utf-8")
        self.assertEqual(self.client._count_listed(text), MODULE_LISTED)

    def test_a_list_with_a_package_that_did_not_build_counts_the_names_it_printed(self):
        text = (CAPTURED / "broken-list.jsonl").read_text(encoding="utf-8")
        self.assertEqual(self.client._count_listed(text), 2,
                         "TestG1 and TestG2; the build failure's lines are no names")

    def test_a_list_naming_no_test_counts_zero(self):
        text = "\n".join([
            '{"Action":"start","Package":"example.com/p"}',
            _output("ok  \texample.com/p\t0.002s\n"),
            '{"Action":"pass","Package":"example.com/p","Elapsed":0.002}',
        ]) + "\n"
        self.assertEqual(self.client._count_listed(text), 0)

    def test_a_list_that_cannot_be_read_counts_nothing(self):
        self.assertIsNone(self.client._count_listed("the list could not be read\n"))


class TheListPatternIsTheTopLevelElementTest(unittest.TestCase):
    """`_list_pattern`: the regex a run's list takes."""

    @classmethod
    def setUpClass(cls):
        cls.client = load_client("go-crucible.py")

    def test_no_run_regex_lists_every_test(self):
        self.assertEqual(self.client._list_pattern(None), ".")

    def test_a_top_level_regex_is_listed_as_given(self):
        self.assertEqual(self.client._list_pattern("TestSubs"), "TestSubs")
        self.assertEqual(self.client._list_pattern("^Test(A|B)$"), "^Test(A|B)$")

    def test_a_subtest_regex_lists_its_element_before_the_first_slash(self):
        self.assertEqual(self.client._list_pattern("TestSubs/ok"), "TestSubs")
        self.assertEqual(self.client._list_pattern("TestSubs/nest/deep"), "TestSubs")

    def test_a_slash_inside_brackets_does_not_split_the_regex(self):
        self.assertEqual(self.client._list_pattern("Test[/]X/sub"), "Test[/]X")
        self.assertEqual(self.client._list_pattern("Test[a/b]"), "Test[a/b]")


if __name__ == "__main__":
    unittest.main()
