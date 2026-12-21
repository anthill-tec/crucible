"""A `release-gate` whose no-mistakes run passed runs the release checks, on
every client, before it verifies the release.

    release-gate --release X.Y.Z --agent <id>

The release checks are listed in the envelope's `steps` after no-mistakes'
steps as `{step: release-checks, status, detail}`:

- `CHANGELOG.md` at HEAD must hold a dated `## [X.Y.Z] - YYYY-MM-DD` section
  with notes under it. A section that is missing, undated or empty, or one
  found only in the working tree, stops the gate here, naming the CHANGELOG.
- The project's declared `[release] check` then runs once, in the project
  directory, with `{release}` replaced by the label. A non-zero exit stops
  the gate here, and the envelope shows the command's own output.
- A project that declares no check passes on the CHANGELOG alone, and the
  stage's `detail` says no release check is declared.

A stop here is `ok: false`, exit 1; the verification never runs, so no run
and no gate milestone reach the board, and no `verification` entry is
listed. When no-mistakes' own stages stop, neither the check nor any gate
run starts, and nothing is listed after no-mistakes' steps.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`; the `no-mistakes` on PATH is a recording double (the real one is
never run); the board is a `RecordingBoard` on loopback declared in the
project; the declared check is a script run by this suite's interpreter that
logs its directory and arguments. Each client is driven in process through
its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_runs_the_release_checks
"""

import json
import os
import unittest

from tests.client.a_release_gate_reviews_the_release_helpers import (
    CHANGELOG,
    CHANGELOG_EMPTY_SECTION,
    CHANGELOG_UNDATED,
    CHANGELOG_WITHOUT_RELEASE,
    CHECK_STDERR_WORD,
    CHECK_STDOUT_WORD,
    RELEASE,
    RELEASE_CHECKS,
    STAGE_FAILED,
    STAGE_PASSED,
    VERIFICATION,
    ReleaseStagesCase,
    answer,
    check_script_command,
    install_declaring,
    redeclare_release_check,
)

CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")

#: What a stage's `detail` says when the project declares no release check.
NO_CHECK_DECLARED = r"(?i)\bno\b.*\brelease\b.*\bcheck\b.*\bdeclared\b"


class StoppedAtTheReleaseChecksCase(ReleaseStagesCase):
    """Asserts a gate stopped by its release checks, never verified."""

    def assert_stopped_at_the_release_checks(self, client, code, axi, err):
        where = f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}"
        self.assertEqual(axi.get("outcome"), "passed", where)
        self.assertEqual(self.envelope_list(client, axi, "stopped"), [], where)
        stages = self.stages(client, axi)
        self.assertEqual([(step, status) for step, status, _detail in stages],
                         [(RELEASE_CHECKS, STAGE_FAILED)], where)
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(code, 1, where)
        self.assertEqual(self.run_starts(), [], f"{where} events={self.events()!r}")
        self.assertEqual(self.ingests(), [], f"{where} events={self.events()!r}")
        self.assertEqual(self.gate_milestones(), [], f"{where} events={self.events()!r}")
        return stages[0][2]


class AChangelogNotReadyStopsTheReleaseChecksTest(StoppedAtTheReleaseChecksCase):
    """CHANGELOG.md at HEAD does not hold the release's dated section with
    notes under it: the gate stops at the release checks, naming the
    CHANGELOG, before the declared check runs."""

    def assert_changelog_stops_the_gate(self, head_text, tree_text=None):
        self.commit_release_changelog(head_text)
        self.tree_changelog = tree_text
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                detail = self.assert_stopped_at_the_release_checks(client, code, axi, err)
                self.assertIn("CHANGELOG", str(detail or ""), f"[{client}] {axi!r}")
                self.assertIn("CHANGELOG", self.said(axi), f"[{client}] {axi!r}")
                self.assertEqual(self.check_calls(), [], f"[{client}] {axi!r}")

    def test_a_changelog_with_no_section_for_the_release_stops_the_gate(self):
        self.assert_changelog_stops_the_gate(CHANGELOG_WITHOUT_RELEASE)

    def test_an_undated_release_heading_stops_the_gate(self):
        self.assert_changelog_stops_the_gate(CHANGELOG_UNDATED)

    def test_a_release_heading_with_no_notes_stops_the_gate(self):
        self.assert_changelog_stops_the_gate(CHANGELOG_EMPTY_SECTION)

    def test_release_notes_only_in_the_working_tree_stop_the_gate(self):
        self.assert_changelog_stops_the_gate(CHANGELOG_WITHOUT_RELEASE, tree_text=CHANGELOG)


class AFailingDeclaredCheckStopsTheReleaseChecksTest(StoppedAtTheReleaseChecksCase):
    """The declared check exits non-zero: the gate stops at the release
    checks and shows the command's own output."""

    release_check = "fail"

    def test_a_failing_check_stops_the_gate_showing_its_own_output(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                self.assert_stopped_at_the_release_checks(client, code, axi, err)
                self.assertEqual(len(self.check_calls()), 1, f"[{client}] {axi!r}")
                shown = str(axi)
                self.assertIn(CHECK_STDOUT_WORD, shown, f"[{client}] {axi!r}")
                self.assertIn(CHECK_STDERR_WORD, shown, f"[{client}] {axi!r}")


class ADeclaredCheckRunsOnceForTheReleaseTest(ReleaseStagesCase):
    """A passing declared check runs once, in the project directory, with
    `{release}` replaced by the label; the stage passes with no detail, and
    the gate goes on to verify the release."""

    def test_the_check_runs_once_in_the_project_with_the_release_label(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                self.assertEqual(self.check_calls(), [{"cwd": self.tmpdir, "argv": [RELEASE]}],
                                 f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}")

    def test_a_passing_check_passes_the_stage_and_the_gate_goes_on_to_verify(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}"
                stages = self.stages(client, axi)
                self.assertEqual(len(stages), 2, where)
                self.assertEqual(stages[0], (RELEASE_CHECKS, STAGE_PASSED, None), where)
                self.assertEqual(stages[1][0], VERIFICATION, where)


class NoDeclaredCheckTest(ReleaseStagesCase):
    """With no `[release] check` declared, the release checks pass on the
    CHANGELOG alone, the stage says no release check is declared, and the
    gate goes on to verify the release."""

    release_check = None

    def test_the_stage_passes_on_the_changelog_and_says_no_check_is_declared(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}"
                stages = self.stages(client, axi)
                self.assertEqual(len(stages), 2, where)
                step, status, detail = stages[0]
                self.assertEqual((step, status), (RELEASE_CHECKS, STAGE_PASSED), where)
                self.assertRegex(str(detail or ""), NO_CHECK_DECLARED, where)
                self.assertEqual(stages[1][0], VERIFICATION, where)


class NoMistakesStoppingRunsNeitherStageTest(ReleaseStagesCase):
    """No-mistakes' own stages stop, on a finding or on an outcome other
    than `passed`: neither the declared check nor any gate run starts, and
    nothing is listed after no-mistakes' steps."""

    def assert_neither_stage_ran(self, script):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, script)
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}"
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(code, 1, where)
                self.assertEqual(self.stages(client, axi), [], where)
                self.assertEqual(self.check_calls(), [], where)
                self.assertEqual(self.run_starts(), [], f"{where} events={self.events()!r}")
                self.assertEqual(self.gate_milestones(), [], f"{where} events={self.events()!r}")

    def test_a_finding_handed_to_the_user_runs_neither_the_check_nor_the_verification(self):
        self.assert_neither_stage_ran([
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING])),
            answer(self.ended("passed"), ended=True),
        ])

    def test_an_outcome_other_than_passed_runs_neither_the_check_nor_the_verification(self):
        self.assert_neither_stage_ran([answer(self.ended("failed"), ended=True)])


class ADeclaredCheckRunsWithoutAShellTest(ReleaseStagesCase):
    """The declared check is split into an argv and run without a shell: a
    shell's separator and a variable reach the check as literal arguments,
    and the command after the separator never runs."""

    verifies_for_real = False

    def test_a_separator_and_a_variable_reach_the_check_literally(self):
        marker = os.path.join(self.scratch, "a-shell-ran-this")
        redeclare_release_check(self.tmpdir, json.dumps(
            check_script_command(self, f"; touch {marker} $HOME")))
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}"
                self.assertEqual(
                    self.check_calls(),
                    [{"cwd": self.tmpdir, "argv": [RELEASE, ";", "touch", marker, "$HOME"]}],
                    where)
                self.assertFalse(os.path.exists(marker), where)
                self.assertEqual(self.stages(client, axi)[0],
                                 (RELEASE_CHECKS, STAGE_PASSED, None), where)


class ADeclaredCheckThatCannotRunStopsTheReleaseChecksTest(StoppedAtTheReleaseChecksCase):
    """A declared check that is not a command line, cannot be split, or
    names a program that does not exist stops the gate at the release
    checks, saying why, and the release is never verified."""

    def assert_refused(self, value, *reasons):
        redeclare_release_check(self.tmpdir, value)
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                detail = str(self.assert_stopped_at_the_release_checks(client, code, axi, err))
                for reason in reasons:
                    self.assertIn(reason, detail, f"[{client}] {axi!r}")
                self.assertEqual(self.check_calls(), [], f"[{client}] {axi!r}")

    def test_a_check_that_is_not_a_string_stops_the_gate(self):
        self.assert_refused("3", "`[release] check` in ", "crucible.toml",
                            "must be a command line, not 3")

    def test_an_empty_check_stops_the_gate(self):
        self.assert_refused('"  "', "`[release] check` in ", "crucible.toml",
                            "must be a command line, not '  '")

    def test_a_check_with_an_unbalanced_quote_stops_the_gate(self):
        self.assert_refused(json.dumps(check_script_command(self, "'unclosed")),
                            "is not a command line", "No closing quotation")

    def test_a_check_naming_no_such_program_stops_the_gate(self):
        program = os.path.join(self.scratch, "no-such-release-check")
        self.assert_refused(json.dumps(f"{program} {{release}}"),
                            "could not be run", program)


class AnInstallsDeclaredCheckIsNeverRunTest(ReleaseStagesCase):
    """A project with no `crucible.toml` of its own reads its install's; a
    `[release] check` that file declares is not the project's, so it never
    runs: the stage passes on the CHANGELOG alone, saying no release check is
    declared, and the gate goes on to verify the release."""

    verifies_for_real = False

    def setUp(self):
        super().setUp()
        os.remove(os.path.join(self.tmpdir, "crucible.toml"))
        self.clients = install_declaring(self.scratch, (
            f'[client]\nurl = "{self.board.url}"\n\n'
            f"[release]\ncheck = {json.dumps(check_script_command(self))}\n"))

    def test_the_installs_check_never_runs_and_the_stage_says_none_is_declared(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.passing_run())
                where = f"[{client}] code={code} axi={axi!r} stderr={err[-2000:]!r}"
                self.assertEqual(self.check_calls(), [], where)
                stages = self.stages(client, axi)
                self.assertEqual(len(stages), 2, where)
                step, status, detail = stages[0]
                self.assertEqual((step, status), (RELEASE_CHECKS, STAGE_PASSED), where)
                self.assertRegex(str(detail or ""), NO_CHECK_DECLARED, where)
                self.assertEqual(stages[1][0], VERIFICATION, where)


if __name__ == "__main__":
    unittest.main()
