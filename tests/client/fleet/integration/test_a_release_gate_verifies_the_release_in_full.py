"""A `release-gate` whose release checks passed verifies the release with one
full `pre-merge-gate --release X.Y.Z`, and makes no commit and no push.

    release-gate --release X.Y.Z --agent <id>

After the release checks pass, the gate runs the client's full
`pre-merge-gate --release X.Y.Z` (never scoped, never with `--suites`),
which files every suite it runs under the release; no separate
`regression --release` run starts. The verification is listed in the
envelope's `steps` after the release checks as `{step: verification,
status, detail}`; a red suite stops the gate there, and `detail` names the
red suites. The gate is `ok: true`, exit 0, only when every stage passed.

The release checks and the verification commit nothing and push nothing:
after the run's fixes are brought home, HEAD stays on them and origin is
unchanged.

The verification is driven on the clients in `VERIFYING_CLIENTS`: the
python client runs its declared unittest suites with this suite's
interpreter. Every other client needs a toolchain this fixture does not
provide; it is covered for the release checks, and for no commit and no
push, on every client.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`, declaring python unittest suites, a release check run by this
suite's interpreter, and a `RecordingBoard` on loopback; the `no-mistakes`
on PATH is a recording double (the real one is never run). Each client is
driven in process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_verifies_the_release_in_full
"""

import unittest

from tests.client.a_release_gate_reviews_the_release_helpers import (
    CHECK_PROBE_PATH,
    FIX_FILE,
    PASSING_SUITE,
    RED_SUITE,
    RELEASE,
    RELEASE_CHECKS,
    RUN_START_PATH,
    STAGE_FAILED,
    STAGE_PASSED,
    VERIFICATION,
    VERIFYING_CLIENTS,
    ReleaseStagesCase,
    answer,
    first_release_stage,
)

DOC_FINDING = ("readme-stale-greet", "error", FIX_FILE, "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")

#: What a stage's `detail` says when the project declares no release check.
NO_CHECK_DECLARED = r"(?i)\bno\b.*\brelease\b.*\bcheck\b.*\bdeclared\b"


class VerifyingCase(ReleaseStagesCase):
    """Drives each client in `VERIFYING_CLIENTS` through a passed
    no-mistakes run."""

    def verifying_clients(self):
        missing = [c for c in VERIFYING_CLIENTS if c not in self.clients]
        self.assertEqual(missing, [], f"clients={sorted(self.clients)!r}")
        return VERIFYING_CLIENTS

    def drive_passed(self, client):
        code, axi, err = self.drive_scripted(client, self.passing_run())
        return code, axi, err, f"[{client}] code={code} axi={axi!r} stderr={err[-3000:]!r}"


class APassingReleaseTest(VerifyingCase):
    """A dated CHANGELOG section with notes, a passing declared check and a
    passing declared suite: the gate runs the check, then one full gate
    under the release, and passes."""

    def test_the_gate_passes_with_both_stages_passed_after_no_mistakes_steps(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                code, axi, _err, where = self.drive_passed(client)
                self.assertEqual(axi.get("outcome"), "passed", where)
                self.assertEqual(self.stages(client, axi),
                                 [(RELEASE_CHECKS, STAGE_PASSED, None),
                                  (VERIFICATION, STAGE_PASSED, None)], where)
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(code, 0, where)

    def test_one_full_gate_is_filed_under_the_release(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                _code, _axi, _err, where = self.drive_passed(client)
                where = f"{where} events={self.events()!r}"
                milestones = self.gate_milestones()
                self.assertEqual(len(milestones), 1, where)
                self.assertEqual(milestones[0].get("scope"), "full", where)
                self.assertEqual(milestones[0].get("outcome"), "pass", where)
                self.assertEqual([s.get("target") for s in milestones[0].get("suites") or []],
                                 [PASSING_SUITE], where)
                starts = self.run_starts()
                self.assertEqual([(s.get("release"), s.get("tier")) for s in starts],
                                 [(RELEASE, "unit")], where)
                ingests = self.ingests()
                self.assertGreaterEqual(len(ingests), 1, where)
                self.assertEqual({b.get("release") for b in ingests}, {RELEASE}, where)

    def test_no_regression_run_is_started(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                _code, _axi, _err, where = self.drive_passed(client)
                tiers = [b.get("tier") for b in self.run_starts() + self.ingests()]
                self.assertTrue(tiers, f"{where} events={self.events()!r}")
                self.assertNotIn("regression", tiers, f"{where} events={self.events()!r}")

    def test_the_check_runs_once_before_the_verification_opens_its_run(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                _code, _axi, _err, where = self.drive_passed(client)
                self.assertEqual(self.check_calls(), [{"cwd": self.tmpdir, "argv": [RELEASE]}],
                                 where)
                paths = [(m, p) for m, p, _b in self.events()]
                where = f"{where} wire={paths!r}"
                self.assertEqual(paths.count(("GET", CHECK_PROBE_PATH)), 1, where)
                self.assertIn(("POST", RUN_START_PATH), paths, where)
                self.assertLess(paths.index(("GET", CHECK_PROBE_PATH)),
                                paths.index(("POST", RUN_START_PATH)), where)


class APassingReleaseWithNoDeclaredCheckTest(VerifyingCase):
    """With no `[release] check` declared, the release checks pass on the
    CHANGELOG alone and the verification still runs: the gate passes."""

    release_check = None

    def test_the_gate_passes_on_the_changelog_and_a_full_gate(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                code, axi, _err, where = self.drive_passed(client)
                stages = self.stages(client, axi)
                self.assertEqual([(step, status) for step, status, _d in stages],
                                 [(RELEASE_CHECKS, STAGE_PASSED),
                                  (VERIFICATION, STAGE_PASSED)], where)
                self.assertRegex(str(stages[0][2] or ""), NO_CHECK_DECLARED, where)
                self.assertEqual(len(self.gate_milestones()), 1,
                                 f"{where} events={self.events()!r}")
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(code, 0, where)


class ARedSuiteStopsTheVerificationTest(VerifyingCase):
    """One declared suite fails: the gate stops at the verification, naming
    the red suite and not the green one."""

    suites = ((PASSING_SUITE, True), (RED_SUITE, False))

    def test_the_gate_stops_at_the_verification_naming_the_red_suite(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                code, axi, _err, where = self.drive_passed(client)
                stages = self.stages(client, axi)
                self.assertEqual([(step, status) for step, status, _d in stages],
                                 [(RELEASE_CHECKS, STAGE_PASSED),
                                  (VERIFICATION, STAGE_FAILED)], where)
                detail = str(stages[1][2] or "")
                self.assertIn(RED_SUITE, detail, where)
                self.assertNotIn(PASSING_SUITE, detail, where)
                self.assertIn(RED_SUITE, self.said(axi), where)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)

    def test_the_stopped_gate_is_still_filed_whole_under_the_release(self):
        for client in self.verifying_clients():
            with self.subTest(client=client):
                _code, _axi, _err, where = self.drive_passed(client)
                where = f"{where} events={self.events()!r}"
                milestones = self.gate_milestones()
                self.assertEqual(len(milestones), 1, where)
                self.assertEqual(milestones[0].get("outcome"), "fail", where)
                starts = self.run_starts()
                self.assertGreaterEqual(len(starts), 1, where)
                self.assertLessEqual(len(starts), 2, where)
                self.assertEqual({s.get("release") for s in starts}, {RELEASE}, where)


class TheStagesCommitAndPushNothingTest(ReleaseStagesCase):
    """The run preserves a fix, which the gate brings home; the release
    checks and the verification then leave HEAD on it, the tracked tree
    clean, and origin unchanged, on every client."""

    def script(self):
        return [
            answer(self.parked("review", "awaiting_approval", [DOC_FINDING])),
            answer(self.ended("passed", preserved=True), ended=True, preserves=True),
        ]

    def test_head_stays_on_the_fixes_brought_home_and_origin_is_unchanged(self):
        for client in self.clients:
            with self.subTest(client=client):
                before = self.origin_refs()
                code, axi, err = self.drive_scripted(client, self.script())
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-3000:]!r}"
                self.assertEqual(first_release_stage(axi), (RELEASE_CHECKS, STAGE_PASSED),
                                 where)
                self.assertEqual(self.git("rev-parse", "HEAD"), self.fix_sha, where)
                self.assertEqual(self.git("status", "--porcelain", "--untracked-files=no"),
                                 "", where)
                self.assertEqual(self.origin_refs(), before, where)

    def test_a_verifying_client_passes_with_the_fixes_brought_home(self):
        for client in VERIFYING_CLIENTS:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-3000:]!r}"
                self.assertEqual(len(self.envelope_list(client, axi, "fixes")), 1, where)
                self.assertEqual([(step, status) for step, status, _d
                                  in self.stages(client, axi)],
                                 [(RELEASE_CHECKS, STAGE_PASSED),
                                  (VERIFICATION, STAGE_PASSED)], where)
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(code, 0, where)


if __name__ == "__main__":
    unittest.main()
