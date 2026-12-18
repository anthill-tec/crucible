"""A `release-gate` that cannot run is refused before anything runs, on every
client.

    release-gate --release X.Y.Z --agent <id>

Each refusal answers the verb's envelope with `ok: false`, exits 1, and makes
no `no-mistakes` call other than `--version`:

- off the release branch, `<gitflow.prefix.release, default release/>X.Y.Z`:
  the refusal names the branch it expects;
- no `no-mistakes` on PATH, or one older than 1.106.1 (compared numerically):
  the refusal names 1.106.1 and `no-mistakes update`;
- no `no-mistakes` remote in the repository: the refusal names
  `no-mistakes init`;
- origin's production-branch tip not carrying the project's newest release
  tag: the refusal names both;
- origin unreachable when the gate fetches its production branch and tags
  (`git fetch origin <base> --tags`, before the base check): the refusal
  names git's error and `git fetch origin`, and nothing else runs.

The base check reads origin's tip as just fetched, so a stale
remote-tracking ref neither refuses nor passes the gate on old data.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`, with bare origin and `no-mistakes` remotes beside it; the
`no-mistakes` on PATH is a recording double (the real one is never run); the
board is the scripted fake of `urllib.request.urlopen`, answering the
release's reads so only the refusal under test can stop the gate. Each client
is driven in process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_refuses_before_anything_runs
"""

import unittest

from tests.client.a_release_gate_reviews_the_release_helpers import (
    NEEDED_VERSION,
    NO_MISTAKES,
    OLDER_TAG,
    PREVIOUS_TAG,
    RELEASE,
    RELEASE_CHECKS,
    STAGE_PASSED,
    VERB,
    ReleaseGateCase,
    board_answers,
    first_release_stage,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    ScriptedBoard,
)


class RefusalCase(ReleaseGateCase):
    """Drives every client and asserts the refusal's common shape: the verb's
    envelope, `ok: false`, exit 1, no call to the double but `--version`, and
    origin unchanged. Answers each client's envelope for the test to name its
    reason in."""

    def refused(self):
        before = self.origin_refs()
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive(client, ScriptedBoard(board_answers()))
                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertEqual(axi.get("verb"), VERB, f"[{client}] {axi!r}")
                self.assertEqual(self.pipeline_calls(), [],
                                 f"[{client}] a refused gate calls no-mistakes for "
                                 f"nothing but its version; calls={self.calls()!r}")
                self.assertEqual(self.origin_refs(), before, f"[{client}] origin moved")
                yield client, axi


class OffTheReleaseBranchTest(RefusalCase):
    checkout = "develop"

    def test_the_gate_on_develop_is_refused_naming_the_release_branch(self):
        for client, axi in self.refused():
            self.assertIn(f"release/{RELEASE}", self.said(axi), f"[{client}] {axi!r}")


class OffACustomReleasePrefixTest(RefusalCase):
    release_prefix = "rel-"
    checkout = "develop"

    def test_the_expected_branch_takes_the_projects_git_flow_release_prefix(self):
        for client, axi in self.refused():
            said = self.said(axi)
            self.assertIn(f"rel-{RELEASE}", said, f"[{client}] {axi!r}")
            self.assertNotIn(f"release/{RELEASE}", said, f"[{client}] {axi!r}")


class NoNoMistakesOnPathTest(RefusalCase):
    double_on_path = False

    def test_a_missing_no_mistakes_is_refused_naming_the_version_and_the_update(self):
        for client, axi in self.refused():
            said = self.said(axi)
            self.assertIn(NEEDED_VERSION, said, f"[{client}] {axi!r}")
            self.assertIn("no-mistakes update", said, f"[{client}] {axi!r}")


class AnOlderNoMistakesTest(RefusalCase):
    double_version = "1.106.0"

    def test_a_patch_below_the_needed_version_is_refused_naming_it_and_the_update(self):
        for client, axi in self.refused():
            said = self.said(axi)
            self.assertIn(NEEDED_VERSION, said, f"[{client}] {axi!r}")
            self.assertIn("no-mistakes update", said, f"[{client}] {axi!r}")


class AnOlderNoMistakesThatSortsLaterAsTextTest(RefusalCase):
    # "1.99.9" sorts after "1.106.1" as text and before it as a version.
    double_version = "1.99.9"

    def test_the_version_is_compared_by_its_numbers_not_its_text(self):
        for client, axi in self.refused():
            said = self.said(axi)
            self.assertIn(NEEDED_VERSION, said, f"[{client}] {axi!r}")
            self.assertIn("no-mistakes update", said, f"[{client}] {axi!r}")


class NoNoMistakesRemoteTest(RefusalCase):
    nm_remote = False

    def test_a_repository_never_initialised_for_no_mistakes_is_refused_naming_the_init(self):
        for client, axi in self.refused():
            self.assertIn(f"{NO_MISTAKES} init", self.said(axi), f"[{client}] {axi!r}")


class OriginsBasePastTheNewestTagTest(RefusalCase):
    advance_origin_base = True

    def test_an_origin_production_tip_without_the_newest_tag_is_refused_naming_both(self):
        # Fixture premise: the local production branch still sits on the tag,
        # so only origin's tip can be what the check reads.
        self.assertEqual(self.git("rev-parse", "master"),
                         self.git("rev-parse", f"{PREVIOUS_TAG}^{{commit}}"))
        self.assertNotEqual(self.git("rev-parse", "origin/master"),
                            self.git("rev-parse", f"{PREVIOUS_TAG}^{{commit}}"))
        for client, axi in self.refused():
            said = self.said(axi)
            self.assertIn("master", said, f"[{client}] {axi!r}")
            self.assertIn(PREVIOUS_TAG, said, f"[{client}] {axi!r}")


class AStaleOriginTrackingRefTest(ReleaseGateCase):
    """Origin's production tip carries the newest tag, but the local
    remote-tracking ref was last fetched at an older commit."""

    def test_the_gate_fetches_origin_first_and_then_passes_the_base_check(self):
        tagged_tip = self.git("rev-parse", f"{PREVIOUS_TAG}^{{commit}}")
        older = self.git("rev-parse", f"{OLDER_TAG}^{{commit}}")
        for client in self.clients:
            with self.subTest(client=client):
                self.git("update-ref", "refs/remotes/origin/master", older)
                _code, axi, err = self.drive(client, ScriptedBoard(board_answers()))
                self.assertEqual(self.git("rev-parse", "refs/remotes/origin/master"),
                                 tagged_tip, f"[{client}] the fetch corrects the stale ref; "
                                             f"axi={axi!r}")
                self.assertTrue(self.run_calls(),
                                f"[{client}] past the base check the run starts; "
                                f"calls={self.calls()!r} axi={axi!r} stderr={err!r}")
                self.assertEqual(axi.get("outcome"), "passed", f"[{client}] {axi!r}")
                self.assertEqual(axi.get("stopped"), [], f"[{client}] {axi!r}")
                self.assertEqual(first_release_stage(axi), (RELEASE_CHECKS, STAGE_PASSED),
                                 f"[{client}] the gate goes on to the release checks; "
                                 f"{axi!r} stderr={err!r}")

class AnUnreachableOriginTest(RefusalCase):
    def setUp(self):
        super().setUp()
        self.nowhere = f"{self.scratch}/nowhere.git"
        self.git("remote", "set-url", "origin", self.nowhere)

    def test_a_failing_fetch_is_refused_naming_the_git_error_and_makes_no_call(self):
        for client, axi in self.refused():
            said = self.said(axi)
            self.assertIn(self.nowhere, said, f"[{client}] git's own error; {axi!r}")
            self.assertIn("git fetch origin", said, f"[{client}] {axi!r}")
            self.assertEqual(self.calls(), [],
                             f"[{client}] a failed fetch runs nothing else; "
                             f"calls={self.calls()!r}")

if __name__ == "__main__":
    unittest.main()
