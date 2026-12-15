"""A `release-gate` runs no-mistakes against the last release, on every client.

    release-gate --release X.Y.Z --agent <id>

- The base is the project's git-flow production branch
  (`git config gitflow.branch.master`, default `master`), which holds the last
  release. The envelope states `base` and `baseTag` (the newest release tag,
  which origin's base tip carries). With no release tag at all the base is
  still the production branch, and the tag check is skipped.
- The run is `no-mistakes axi run --base-branch <base> --skip push,pr,ci
  --intent-file <file>`: push, PR and CI always skipped, whatever
  `[gate] skip` declares, and never `--yes`. Origin is unchanged after it.
- The intent file holds the release label, each CR the board's `history`
  lists as completed for the release with its title, and the CHANGELOG's
  `[X.Y.Z]` section verbatim.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`, with bare origin and `no-mistakes` remotes beside it; the
`no-mistakes` on PATH is a recording double that keeps each call's argv and
the intent file's content, and answers a passed run (the real one is never
run); the board is the scripted fake of `urllib.request.urlopen`. Each client
is driven in process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_runs_no_mistakes_against_the_last_release
"""

import unittest

from tests.client.a_release_gate_reviews_the_release_helpers import (
    CHANGELOG_PREVIOUS_WORD,
    CHANGELOG_RELEASE_BODY,
    CHANGELOG_UNRELEASED_WORD,
    PREVIOUS_CR,
    PREVIOUS_TAG,
    RELEASE,
    RELEASE_CRS,
    ReleaseGateCase,
    board_answers,
    flag_values,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    ScriptedBoard,
)


class GateRunCase(ReleaseGateCase):
    """Drives every client and yields, for each, its envelope and the argv
    of the one `axi run` the double received, after asserting there was
    exactly one."""

    def gated(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive(client, ScriptedBoard(board_answers()))
                runs = self.run_calls()
                self.assertEqual(len(runs), 1,
                                 f"[{client}] exactly one `axi run`; calls={self.calls()!r} "
                                 f"code={code} axi={axi!r} stderr={err!r}")
                yield client, axi, runs[0]


class TheBaseIsTheProductionBranchTest(GateRunCase):

    def test_the_run_is_measured_from_master_and_the_envelope_states_it_and_its_tag(self):
        for client, axi, run in self.gated():
            self.assertEqual(flag_values(run["argv"], "--base-branch"), ["master"],
                             f"[{client}] argv={run['argv']!r}")
            self.assertEqual(axi.get("base"), "master", f"[{client}] {axi!r}")
            self.assertEqual(axi.get("baseTag"), PREVIOUS_TAG, f"[{client}] {axi!r}")

    def test_the_base_is_never_develop_nor_a_tag(self):
        for client, _axi, run in self.gated():
            bases = flag_values(run["argv"], "--base-branch")
            self.assertNotIn("develop", bases, f"[{client}] argv={run['argv']!r}")
            self.assertNotIn(PREVIOUS_TAG, bases, f"[{client}] argv={run['argv']!r}")


class TheBaseIsTheGitFlowProductionBranchTest(GateRunCase):
    production = "main"

    def test_the_run_is_measured_from_the_branch_gitflow_names(self):
        # Fixture premise: the project has no `master` branch at all.
        self.assertEqual(self.git("branch", "--list", "master"), "")
        for client, axi, run in self.gated():
            self.assertEqual(flag_values(run["argv"], "--base-branch"), ["main"],
                             f"[{client}] argv={run['argv']!r}")
            self.assertEqual(axi.get("base"), "main", f"[{client}] {axi!r}")
            self.assertEqual(axi.get("baseTag"), PREVIOUS_TAG, f"[{client}] {axi!r}")


class WithNoReleaseTagTest(GateRunCase):
    tagged = False
    # Origin's production tip moves past the local one: with no tag there is
    # nothing for it to carry, so the check is skipped and nothing refuses.
    advance_origin_base = True

    def test_the_base_is_still_the_production_branch_and_the_tag_check_is_skipped(self):
        self.assertEqual(self.git("tag", "--list"), "")
        for client, axi, run in self.gated():
            self.assertEqual(flag_values(run["argv"], "--base-branch"), ["master"],
                             f"[{client}] argv={run['argv']!r}")
            self.assertEqual(axi.get("base"), "master", f"[{client}] {axi!r}")
            self.assertIn(axi.get("baseTag"), (None, ""), f"[{client}] {axi!r}")


class PushPrAndCiAreAlwaysSkippedTest(GateRunCase):
    # A declaration that would let push and pr run.
    gate_skip = ("ci",)

    def test_the_run_skips_push_pr_and_ci_whatever_the_project_declares(self):
        for client, _axi, run in self.gated():
            skips = flag_values(run["argv"], "--skip")
            self.assertEqual(len(skips), 1, f"[{client}] argv={run['argv']!r}")
            self.assertEqual(sorted(skips[0].split(",")), ["ci", "pr", "push"],
                             f"[{client}] argv={run['argv']!r}")

    def test_the_run_is_never_given_yes(self):
        for client, _axi, run in self.gated():
            self.assertNotIn("--yes", run["argv"], f"[{client}] argv={run['argv']!r}")
            self.assertFalse([a for a in run["argv"] if a.startswith("--yes=")],
                             f"[{client}] argv={run['argv']!r}")

    def test_origin_is_unchanged_after_the_gate(self):
        before = self.origin_refs()
        local_head = self.git("rev-parse", "HEAD")
        for client, _axi, _run in self.gated():
            self.assertEqual(self.origin_refs(), before, f"[{client}] origin moved")
            self.assertEqual(self.git("rev-parse", "HEAD"), local_head,
                             f"[{client}] a passed run with no fix moves no branch")


class TheIntentIsBuiltFromTheBoardAndTheChangelogTest(GateRunCase):

    def intents(self):
        for client, _axi, run in self.gated():
            files = flag_values(run["argv"], "--intent-file")
            self.assertEqual(len(files), 1, f"[{client}] argv={run['argv']!r}")
            self.assertEqual(flag_values(run["argv"], "--intent"), [],
                             f"[{client}] the intent goes by file; argv={run['argv']!r}")
            intent = run["intent"]
            self.assertIsInstance(intent, str, f"[{client}] run={run!r}")
            self.assertFalse(intent.startswith("<unreadable"), f"[{client}] {intent!r}")
            yield client, intent

    def test_the_intent_names_the_release(self):
        for client, intent in self.intents():
            self.assertIn(RELEASE, intent, f"[{client}] {intent!r}")

    def test_the_intent_lists_each_cr_the_release_completed_with_its_title(self):
        for client, intent in self.intents():
            lines = intent.splitlines()
            for cr, title in RELEASE_CRS.items():
                self.assertTrue([line for line in lines if cr in line and title in line],
                                f"[{client}] {cr} with its title {title!r}; intent={intent!r}")

    def test_the_intent_holds_no_cr_another_release_completed(self):
        for client, intent in self.intents():
            self.assertNotIn(PREVIOUS_CR[0], intent, f"[{client}] {intent!r}")
            self.assertNotIn(PREVIOUS_CR[1], intent, f"[{client}] {intent!r}")

    def test_the_intent_holds_the_changelog_section_of_the_release_verbatim(self):
        body = CHANGELOG_RELEASE_BODY.rstrip("\n")
        for client, intent in self.intents():
            self.assertIn(body, intent, f"[{client}] {intent!r}")
            self.assertNotIn(CHANGELOG_UNRELEASED_WORD, intent, f"[{client}] {intent!r}")
            self.assertNotIn(CHANGELOG_PREVIOUS_WORD, intent, f"[{client}] {intent!r}")


if __name__ == "__main__":
    unittest.main()
