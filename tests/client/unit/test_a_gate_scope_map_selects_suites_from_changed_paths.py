"""A gate's scope map selects the suites a change affects, as a pure
function of the declaration and the changed paths:

    select_gate_scope(declaration, changed_paths) -> dict

`declaration` is what `resolve_gate_scope_declaration()` answers
(`{"suites": {<name>: [<glob>, ...]}, "full": [<glob>, ...],
"ignore": [<glob>, ...], "base": <ref>}`) and `changed_paths` a list of
paths relative to the repository root, `/` separated. A path matching an
`ignore` glob neither selects a suite nor forces the full gate. The answer
carries:

- `scope`: `"scoped"` when every changed path outside `ignore` matches a
  mapped suite's globs, at least one does, and no path matches a `full`
  glob; `"full"` otherwise;
- `suites`: on a scoped answer, each selected suite mapped to the globs that
  selected it (a suite no path matched is absent);
- `full`: the `full` globs a changed path matched (empty when none did);
- `reason`: on a full answer, `"full-glob"` when a `full` glob matched;
  `"all-ignored"` when the change has paths and every one of them matches
  an `ignore` glob; and `"unmapped"` otherwise: a changed path matches no
  suite and no `ignore` glob, or the change is empty;
- `unmapped`: on a full answer, the changed paths that match no `full`
  glob, no suite and no `ignore` glob (empty when there are none).

Glob semantics are git-style, anchored at the repository root: `*` matches
within one path segment and never crosses `/`, `**` matches any number of
whole segments (none included), and a glob with no wildcard names exactly
one path.

Driven in-process through the shared core every client loads; no board, no
filesystem, no subprocess.
"""

import unittest

from tests.client import load_client

SCOPED, FULL = "scoped", "full"
FULL_GLOB, UNMAPPED = "full-glob", "unmapped"
ALL_IGNORED = "all-ignored"


def _declaration(suites=None, full=None, ignore=None, base="develop"):
    return {"suites": dict(suites or {}), "full": list(full or []),
            "ignore": list(ignore or []), "base": base}


DECLARATION = _declaration(
    suites={
        "unit": ["clients/*.py", "tests/client/unit/**"],
        "integration/fleet": ["tests/client/integration/**", "clients/_crucible_axi.py"],
        "bun": ["src/**"],
    },
    full=["crucible.toml", "package.json"],
)

IGNORING = _declaration(
    suites=DECLARATION["suites"],
    full=DECLARATION["full"],
    ignore=["docs/**", "*.md"],
)


class _SelectCase(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.axi = load_client("_crucible_axi.py")

    def select(self, declaration, changed_paths):
        return self.axi.select_gate_scope(declaration, list(changed_paths))

    def assert_scoped(self, answer, expected_suites):
        """A scoped answer selecting exactly `expected_suites`
        (`{name: [globs that selected it]}`), and no full glob."""
        self.assertEqual(answer["scope"], SCOPED, f"expected a scoped answer: {answer!r}")
        self.assertEqual(sorted(answer["suites"]), sorted(expected_suites),
                         f"exactly these suites are selected: {answer!r}")
        for name, globs in expected_suites.items():
            self.assertCountEqual(answer["suites"][name], globs,
                                  f"suite {name!r} names the globs that selected it")
        self.assertEqual(answer["full"], [], f"no full glob matched: {answer!r}")

    def assert_full(self, answer, reason, full_globs=()):
        self.assertEqual(answer["scope"], FULL, f"expected a full answer: {answer!r}")
        self.assertEqual(answer["reason"], reason, f"the full answer's reason: {answer!r}")
        self.assertCountEqual(answer["full"], list(full_globs),
                              f"the full globs that matched: {answer!r}")


class AChangeSelectsTheSuitesItsPathsMatchTest(_SelectCase):

    def test_a_path_matching_one_suites_glob_selects_that_suite_alone(self):
        answer = self.select(DECLARATION, ["src/store.ts"])
        self.assert_scoped(answer, {"bun": ["src/**"]})

    def test_the_answer_names_only_the_globs_that_matched(self):
        answer = self.select(DECLARATION, ["tests/client/unit/test_x.py"])
        self.assert_scoped(answer, {"unit": ["tests/client/unit/**"]})
        self.assertNotIn("clients/*.py", answer["suites"]["unit"])

    def test_every_glob_a_suite_matched_is_named_once(self):
        answer = self.select(DECLARATION, [
            "clients/python-crucible.py", "tests/client/unit/test_x.py",
            "tests/client/unit/test_y.py"])
        self.assert_scoped(answer, {"unit": ["clients/*.py", "tests/client/unit/**"]})

    def test_several_suites_can_be_selected(self):
        answer = self.select(DECLARATION, ["src/v2.ts", "tests/client/integration/test_z.py"])
        self.assert_scoped(answer, {"bun": ["src/**"],
                                    "integration/fleet": ["tests/client/integration/**"]})

    def test_one_path_can_select_two_suites(self):
        answer = self.select(DECLARATION, ["clients/_crucible_axi.py"])
        self.assert_scoped(answer, {"unit": ["clients/*.py"],
                                    "integration/fleet": ["clients/_crucible_axi.py"]})


class AChangeAnswersFullTest(_SelectCase):

    def test_a_path_matching_a_full_glob_answers_full_naming_the_glob(self):
        answer = self.select(DECLARATION, ["crucible.toml"])
        self.assert_full(answer, FULL_GLOB, ["crucible.toml"])

    def test_a_full_glob_wins_over_a_selected_suite(self):
        answer = self.select(DECLARATION, ["src/store.ts", "package.json"])
        self.assert_full(answer, FULL_GLOB, ["package.json"])

    def test_every_full_glob_that_matched_is_named(self):
        answer = self.select(DECLARATION, ["package.json", "crucible.toml"])
        self.assert_full(answer, FULL_GLOB, ["package.json", "crucible.toml"])

    def test_paths_that_match_nothing_mapped_answer_full_as_unmapped(self):
        answer = self.select(DECLARATION, ["docs/changes/a-note.md", "README.md"])
        self.assert_full(answer, UNMAPPED)

    def test_an_empty_change_answers_full_as_unmapped(self):
        answer = self.select(DECLARATION, [])
        self.assert_full(answer, UNMAPPED)

    def test_a_table_declaring_no_suites_answers_full_as_unmapped(self):
        answer = self.select(_declaration(), ["src/store.ts"])
        self.assert_full(answer, UNMAPPED)


class AnUnmappedPathForcesTheFullGateTest(_SelectCase):
    """A changed path that matches no suite and no `ignore` glob forces the
    full gate, so nothing changed goes untested; the answer names it."""

    def assert_unmapped(self, answer, unmapped_paths):
        self.assert_full(answer, UNMAPPED)
        self.assertIn("unmapped", answer, f"the answer names the unmapped paths: {answer!r}")
        self.assertCountEqual(answer["unmapped"], list(unmapped_paths),
                              f"exactly the unmapped paths are named: {answer!r}")

    def test_a_mapped_path_beside_an_unmapped_one_answers_full_naming_it(self):
        answer = self.select(IGNORING, ["src/store.ts", "scripts/release.sh"])
        self.assert_unmapped(answer, ["scripts/release.sh"])
        self.assertNotIn("src/store.ts", answer["unmapped"],
                         "a mapped path is not named unmapped")

    def test_every_unmapped_path_is_named(self):
        answer = self.select(IGNORING, [
            "src/store.ts", "scripts/release.sh", "Makefile"])
        self.assert_unmapped(answer, ["scripts/release.sh", "Makefile"])

    def test_an_ignored_path_is_not_named_unmapped(self):
        answer = self.select(IGNORING, [
            "src/store.ts", "docs/changes/a-note.md", "scripts/release.sh"])
        self.assert_unmapped(answer, ["scripts/release.sh"])

    def test_only_unmapped_paths_answer_full_naming_them_all(self):
        answer = self.select(DECLARATION, ["docs/changes/a-note.md", "README.md"])
        self.assert_unmapped(answer, ["docs/changes/a-note.md", "README.md"])

    def test_a_full_glob_wins_over_an_unmapped_path(self):
        answer = self.select(IGNORING, ["scripts/release.sh", "crucible.toml"])
        self.assert_full(answer, FULL_GLOB, ["crucible.toml"])
        self.assertEqual(answer["unmapped"], ["scripts/release.sh"],
                         f"a full-glob answer still names the unmapped path, "
                         f"and not the path its full glob matched: {answer!r}")

class AnIgnoredPathSelectsNothingTest(_SelectCase):
    """A path matching an `ignore` glob neither selects a suite nor forces
    the full gate."""

    def test_a_mapped_path_beside_an_ignored_one_is_scoped_to_its_suites(self):
        answer = self.select(IGNORING, ["src/store.ts", "docs/changes/a-note.md"])
        self.assert_scoped(answer, {"bun": ["src/**"]})
        self.assertIsNone(answer.get("reason"),
                          f"a scoped answer gives no full reason: {answer!r}")
        self.assertEqual(answer.get("unmapped", []), [],
                         f"an ignored path is not unmapped: {answer!r}")

    def test_ignored_paths_beside_several_suites_change_no_selection(self):
        answer = self.select(IGNORING, [
            "src/v2.ts", "README.md", "tests/client/integration/test_z.py",
            "docs/research/a-design-note.md"])
        self.assert_scoped(answer, {"bun": ["src/**"],
                                    "integration/fleet": ["tests/client/integration/**"]})

    def test_a_change_whose_every_path_is_ignored_answers_full_as_all_ignored(self):
        answer = self.select(IGNORING, ["docs/changes/a-note.md", "README.md"])
        self.assert_full(answer, ALL_IGNORED)
        self.assertEqual(answer.get("suites", {}), {},
                         f"an ignored path selects no suite: {answer!r}")
        self.assertEqual(answer["unmapped"], [],
                         f"an ignored path is not named unmapped: {answer!r}")

    def test_an_empty_change_still_answers_full_as_unmapped_naming_no_path(self):
        answer = self.select(IGNORING, [])
        self.assert_full(answer, UNMAPPED)
        self.assertEqual(answer["unmapped"], [])

    def test_a_full_glob_wins_over_an_ignore_glob_matching_the_same_path(self):
        answer = self.select(_declaration(suites={"bun": ["src/**"]},
                                          full=["crucible.toml"],
                                          ignore=["*.toml"]),
                             ["src/store.ts", "crucible.toml"])
        self.assert_full(answer, FULL_GLOB, ["crucible.toml"])

class AGraphWithNoSuiteToNarrowStillNamesAnAllIgnoredChangeTest(_SelectCase):
    """A stack's graph places each changed path in a unit (`placed`), and
    the project declares no gated suite of that stack to narrow
    (`every_suite=()`): `_select`, as the graph path calls it. A change
    whose every path is ignored answers `all-ignored`, the same as with no
    graph; a path the graph places still answers `no-narrowable-suite`."""

    def select_placed(self, declaration, placed):
        return self.axi._select(declaration, list(placed), placed, every_suite=())

    def test_a_change_whose_every_path_is_ignored_answers_full_as_all_ignored(self):
        answer = self.select_placed(IGNORING, {"docs/changes/a-note.md": None,
                                               "README.md": None})
        self.assert_full(answer, ALL_IGNORED)
        self.assertEqual(answer["unmapped"], [],
                         f"an ignored path is not named unmapped: {answer!r}")

    def test_a_placed_path_beside_an_ignored_one_has_no_suite_to_narrow(self):
        answer = self.select_placed(IGNORING, {"src/store.ts": "store",
                                               "README.md": None})
        self.assert_full(answer, "no-narrowable-suite")
        self.assertEqual(answer["unmapped"], [], f"{answer!r}")

class GlobSemanticsAreGitStyleTest(_SelectCase):
    """Each case maps one suite, `probe`, to one glob, and asks whether one
    path selects it."""

    def assert_selects(self, glob, path):
        answer = self.select(_declaration(suites={"probe": [glob]}), [path])
        self.assertEqual(answer["scope"], SCOPED,
                         f"{glob!r} must match {path!r}: {answer!r}")
        self.assertEqual(answer["suites"], {"probe": [glob]})

    def assert_does_not_select(self, glob, path):
        answer = self.select(_declaration(suites={"probe": [glob]}), [path])
        self.assertEqual(answer["scope"], FULL,
                         f"{glob!r} must not match {path!r}: {answer!r}")
        self.assertEqual(answer["reason"], UNMAPPED)

    def test_a_star_matches_within_one_segment(self):
        self.assert_selects("clients/*.py", "clients/python-crucible.py")

    def test_a_star_does_not_cross_a_directory(self):
        self.assert_does_not_select("clients/*.py", "clients/sub/python-crucible.py")

    def test_a_top_level_star_does_not_match_a_nested_path(self):
        self.assert_selects("*.md", "README.md")
        self.assert_does_not_select("*.md", "docs/README.md")

    def test_a_trailing_double_star_crosses_directories(self):
        self.assert_selects("clients/**", "clients/a/b/c/deep.py")

    def test_a_trailing_double_star_matches_a_direct_child(self):
        self.assert_selects("clients/**", "clients/python-crucible.py")

    def test_an_inner_double_star_crosses_directories(self):
        self.assert_selects("tests/**/test_*.py", "tests/client/unit/test_x.py")

    def test_an_inner_double_star_matches_no_directory_at_all(self):
        self.assert_selects("tests/**/test_*.py", "tests/test_x.py")

    def test_an_inner_double_star_still_applies_the_last_segments_glob(self):
        self.assert_does_not_select("tests/**/test_*.py", "tests/client/helpers.py")

    def test_a_glob_with_no_wildcard_names_exactly_one_path(self):
        self.assert_selects("crucible.toml", "crucible.toml")
        self.assert_does_not_select("crucible.toml", "docs/crucible.toml")

    def test_a_glob_is_anchored_at_the_repository_root(self):
        self.assert_does_not_select("src/**", "vendor/src/store.ts")


if __name__ == "__main__":
    unittest.main()
