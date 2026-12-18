"""A `release-gate` brings the run's fix commits onto the local release
branch, and pushes nothing to origin, on every client.

    release-gate --release X.Y.Z --agent <id>

After the run ends, the gate runs `no-mistakes axi sync --recover`. The
commits it brings onto the local branch are the envelope's `fixes`, sha and
subject each. Nothing is pushed to origin: origin is unchanged.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`. The `no-mistakes` on PATH is a recording double (the real one is
never run): it submits the branch to the gate's remote on `axi run`, as the
real one does, plays a run that preserves one doc fix commit in the gate's own
clone of the project, refuses `--recover` while the run is active as the real
one does, and once the run has ended fast-forwards the local release branch
onto the fix for real. The board is the scripted fake of
`urllib.request.urlopen`. Each client is driven in process through its real
`main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_brings_its_fixes_home
"""

import unittest

from tests.client.a_release_gate_reviews_the_release_helpers import (
    FIX_FILE,
    FIX_SUBJECT,
    RELEASE_CHECKS,
    STAGE_PASSED,
    ScriptedGateCase,
    answer,
    first_release_stage,
    is_recover,
    is_respond,
    is_run,
)

DOC_FINDING = ("readme-stale-greet", "error", FIX_FILE, "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")


class AFixTheRunMadeComesHomeTest(ScriptedGateCase):
    """A review gate with one doc finding, fixed; the run ends `passed`
    with that fix preserved in the gate."""

    def script(self):
        return [
            answer(self.parked("review", "awaiting_approval", [DOC_FINDING])),
            answer(self.ended("passed", preserved=True), ended=True, preserves=True),
        ]

    def test_recover_runs_once_the_run_has_ended(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                calls = self.calls()
                drives = [i for i, c in enumerate(calls) if is_run(c) or is_respond(c)]
                recovers = [i for i, c in enumerate(calls) if is_recover(c)]
                self.assertTrue(drives, f"[{client}] calls={calls!r} code={code} axi={axi!r} "
                                        f"stderr={err!r}")
                self.assertTrue([i for i in recovers if i > drives[-1]],
                                f"[{client}] `axi sync --recover` after the run ended; "
                                f"calls={calls!r}")

    def test_the_fix_commit_is_on_the_local_release_branch_and_nothing_is_pushed(self):
        origin_before = self.origin_refs()
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                self.assertEqual(self.git("rev-parse", "--abbrev-ref", "HEAD"),
                                 self.release_branch, f"[{client}] axi={axi!r}")
                self.assertEqual(self.git("rev-parse", "HEAD"), self.fix_sha,
                                 f"[{client}] the fix commit is the branch's head; code={code} "
                                 f"axi={axi!r} stderr={err!r}")
                self.assertEqual(self.git("rev-parse", "HEAD~1"), self.release_head,
                                 f"[{client}] the release's own commits stay under it")
                self.assertEqual(self.origin_refs(), origin_before, f"[{client}] origin moved")

    def test_fixes_lists_the_commit_by_sha_and_subject(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, _err = self.drive_scripted(client, self.script())
                fixes = [f for f in self.envelope_list(client, axi, "fixes")
                         if isinstance(f, dict)]
                self.assertEqual(len(fixes), 1, f"[{client}] {axi!r}")
                sha = str(fixes[0].get("sha") or "")
                self.assertGreaterEqual(len(sha), 7, f"[{client}] {fixes!r}")
                self.assertTrue(self.fix_sha.startswith(sha),
                                f"[{client}] {fixes!r} vs {self.fix_sha}")
                self.assertEqual(fixes[0].get("subject"), FIX_SUBJECT, f"[{client}] {fixes!r}")


class ARunWithNoFixTest(ScriptedGateCase):
    """A run that ends `passed` with no finding and nothing preserved: the
    branch stays where it was and `fixes` is empty."""

    def test_fixes_is_empty_and_the_branch_does_not_move(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, err = self.drive_scripted(
                    client, [answer(self.ended("passed"), ended=True)])
                self.assertEqual(self.git("rev-parse", "HEAD"), self.release_head,
                                 f"[{client}] axi={axi!r}")
                self.assertEqual(self.envelope_list(client, axi, "fixes"), [],
                                 f"[{client}] {axi!r}")
                self.assertEqual(axi.get("outcome"), "passed", f"[{client}] {axi!r}")
                self.assertEqual(self.envelope_list(client, axi, "stopped"), [],
                                 f"[{client}] {axi!r}")
                self.assertEqual(first_release_stage(axi), (RELEASE_CHECKS, STAGE_PASSED),
                                 f"[{client}] the gate goes on to the release checks; "
                                 f"{axi!r} stderr={err!r}")


if __name__ == "__main__":
    unittest.main()
