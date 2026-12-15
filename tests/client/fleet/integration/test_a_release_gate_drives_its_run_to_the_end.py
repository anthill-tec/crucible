"""A `release-gate` drives its no-mistakes run to the end, on every client.

    release-gate --release X.Y.Z --agent <id>

At every parked gate:

- when any finding is on a documentation file (`*.md`, `docs/**` or
  `CHANGELOG*`), the gate answers `respond --action fix --findings <doc ids>
  --ignore <other ids>`;
- when only non-doc findings remain, it answers `respond --action approve`;
- a finding on any other file, or on none, is non-doc, and is recorded once
  as a stopping finding `{id, step, severity, file, description}`;
- it drives until the run ends, and never aborts.

The envelope fills `run`, `outcome` and `steps` from the run, and holds
`fixes` and `stopped`. When `stopped` is empty and the outcome is `passed`,
the gate goes on to its release checks (listed after no-mistakes' steps);
otherwise it stops, `ok: false`, exit 1, with a
`help` saying that a stopping finding the user rules on becomes a release-fix
CR on the release branch, and that `release-gate` is re-run once it lands.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`; the `no-mistakes` on PATH is a recording double that plays the
sequence the drive probe measured on no-mistakes v1.106.1 (the real one is
never run); the board is the scripted fake of `urllib.request.urlopen`. Each
client is driven in process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_drives_its_run_to_the_end
"""

import unittest

from tests.client.a_release_gate_reviews_the_release_helpers import (
    ALL_COMPLETED,
    RELEASE_CHECKS,
    RUN_ID,
    STAGE_PASSED,
    ScriptedGateCase,
    answer,
    first_release_stage,
    flag_values,
    is_respond,
    is_run,
    listed_ids,
    stopping,
)

#: The drive probe's review gate: a code finding and a doc finding.
CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`, "
                "so every call raises NameError.")
DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md line 3 still says \"Call `greet(name)` to get a greeting.\" "
               "The function is now `hello`, so the docs are out of step.")
#: The drive probe's test gate: findings on code, and one on no file.
TEST_CODE_FINDING = ("hello-nameerror", "error", "greet.py", "ask-user",
                     "test_hello fails: hello(\"x\") raises NameError, name 'greet' is not defined.")
TEST_NO_FILE_FINDING = ("test-2", "error", "", "auto-fix",
                        "The test suite exits 1; no single file is to blame.")

OVERRIDE = "passed-with-override"
HELP_FIX_CR = "release-fix CR"
VERB = "release-gate"


def action_of(call):
    return flag_values(call["argv"], "--action")


class TheProbedSequenceTest(ScriptedGateCase):
    """The measured sequence: a review gate with one doc and one code finding;
    a fix round that re-reports the code finding; a test gate with code
    findings and one on no file; the run ends `passed-with-override`."""

    def script(self):
        return [
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING, DOC_FINDING])),
            answer(self.parked("review", "fix_review", [CODE_FINDING])),
            answer(self.parked("test", "fix_review", [TEST_CODE_FINDING, TEST_NO_FILE_FINDING])),
            answer(self.ended(OVERRIDE, preserved=True), ended=True, preserves=True),
        ]

    def test_a_gate_with_a_doc_finding_fixes_the_doc_finding_and_ignores_the_others(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                responds = self.respond_calls()
                self.assertTrue(responds, f"[{client}] no respond; calls={self.calls()!r} "
                                          f"code={code} axi={axi!r} stderr={err!r}")
                first = responds[0]["argv"]
                self.assertEqual(action_of(responds[0]), ["fix"], f"[{client}] argv={first!r}")
                self.assertEqual(listed_ids(first, "--findings"), {"readme-stale-greet"},
                                 f"[{client}] argv={first!r}")
                self.assertEqual(listed_ids(first, "--ignore"), {"nameerror-nam"},
                                 f"[{client}] argv={first!r}")

    def test_a_gate_with_only_non_doc_findings_left_is_approved(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                responds = self.respond_calls()
                self.assertEqual(len(responds), 3,
                                 f"[{client}] one answer per gate; calls={self.calls()!r} "
                                 f"code={code} axi={axi!r} stderr={err!r}")
                for later in responds[1:]:
                    self.assertEqual(action_of(later), ["approve"],
                                     f"[{client}] {later['argv']!r}")
                    self.assertEqual(flag_values(later["argv"], "--findings"), [],
                                     f"[{client}] {later['argv']!r}")

    def test_the_gate_drives_until_the_run_ends_and_never_aborts(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                calls = self.calls()
                drives = [i for i, c in enumerate(calls) if is_run(c) or is_respond(c)]
                self.assertEqual(len(drives), 4,
                                 f"[{client}] one run and three answers; calls={calls!r} "
                                 f"code={code} axi={axi!r} stderr={err!r}")
                self.assertFalse([c for c in calls[drives[-1] + 1:] if is_respond(c)],
                                 f"[{client}] nothing answered after the run ended; "
                                 f"calls={calls!r}")
                self.assert_never_aborted(client)

    def test_each_non_doc_finding_is_recorded_once_with_its_step(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, _err = self.drive_scripted(client, self.script())
                self.assert_stopped(client, axi, [
                    stopping("review", CODE_FINDING),
                    stopping("test", TEST_CODE_FINDING),
                    stopping("test", TEST_NO_FILE_FINDING),
                ])

    def test_a_doc_finding_never_stops_the_gate(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, _err = self.drive_scripted(client, self.script())
                ids = [entry.get("id") for entry in self.envelope_list(client, axi, "stopped")
                       if isinstance(entry, dict)]
                self.assertNotIn("readme-stale-greet", ids, f"[{client}] {axi!r}")

    def test_the_envelope_carries_the_runs_id_outcome_and_steps(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, _err = self.drive_scripted(client, self.script())
                self.assertEqual(axi.get("run"), RUN_ID, f"[{client}] {axi!r}")
                self.assertEqual(axi.get("outcome"), OVERRIDE, f"[{client}] {axi!r}")
                steps = [{"step": s.get("step"), "status": s.get("status")}
                         for s in axi.get("steps") or [] if isinstance(s, dict)]
                self.assertEqual(steps,
                                 [{"step": s, "status": st} for s, st in ALL_COMPLETED],
                                 f"[{client}] {axi!r}")

    def test_a_stopped_gate_is_refused_naming_its_findings_with_the_release_fix_help(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                self.assertEqual(axi.get("verb"), VERB, f"[{client}] {axi!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertEqual(len(self.envelope_list(client, axi, "stopped")), 3,
                                 f"[{client}] {axi!r}")
                help_text = " ".join(str(line) for line in axi.get("help") or [])
                self.assertIn(HELP_FIX_CR, help_text, f"[{client}] {axi!r}")
                self.assertIn(VERB, help_text, f"[{client}] {axi!r}")


class WhatCountsAsDocumentationTest(ScriptedGateCase):
    """Doc findings: a `docs/**` file that is not markdown, markdown in any
    directory, and the CHANGELOG. Non-doc: code, a README that is not
    markdown, a file whose name only starts with `docs`, and no file."""

    DOCS = (
        ("doc-usage", "warning", "docs/usage.txt", "auto-fix", "docs/usage.txt names `greet`."),
        ("doc-notes", "warning", "guide/notes.md", "auto-fix", "guide/notes.md names `greet`."),
        ("doc-changelog", "error", "CHANGELOG.md", "auto-fix",
         "CHANGELOG.md's [0.3.0] section misses the rename, which users rely on."),
    )
    NON_DOCS = (
        ("code-greet", "error", "greet.py", "auto-fix", "greet.py calls a name it removed."),
        ("code-readme-txt", "warning", "README.txt", "ask-user", "README.txt names `greet`."),
        ("code-docs-module", "warning", "docs.py", "ask-user", "docs.py prints `greet` in its help."),
        ("code-no-file", "error", "", "auto-fix", "The build fails, with no file named."),
    )

    def script(self):
        return [
            answer(self.parked("review", "awaiting_approval", [*self.DOCS, *self.NON_DOCS])),
            answer(self.parked("review", "fix_review", list(self.NON_DOCS))),
            answer(self.ended(OVERRIDE, preserved=True), ended=True, preserves=True),
        ]

    def test_documentation_is_fixed_and_everything_else_is_ignored(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                responds = self.respond_calls()
                self.assertTrue(responds, f"[{client}] calls={self.calls()!r} "
                                          f"code={code} axi={axi!r} stderr={err!r}")
                first = responds[0]["argv"]
                self.assertEqual(action_of(responds[0]), ["fix"], f"[{client}] {first!r}")
                self.assertEqual(listed_ids(first, "--findings"),
                                 {f[0] for f in self.DOCS}, f"[{client}] {first!r}")
                self.assertEqual(listed_ids(first, "--ignore"),
                                 {f[0] for f in self.NON_DOCS}, f"[{client}] {first!r}")

    def test_every_non_doc_finding_and_only_those_stop_the_gate(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, _err = self.drive_scripted(client, self.script())
                self.assert_stopped(client, axi,
                                    [stopping("review", f) for f in self.NON_DOCS])
                self.assertEqual([action_of(c) for c in self.respond_calls()],
                                 [["fix"], ["approve"]], f"[{client}] calls={self.calls()!r}")


class OnlyDocFindingsTest(ScriptedGateCase):
    """A gate with only doc findings: all are fixed, none ignored; the run
    ends `passed` with nothing stopped, so the gate passes."""

    FINDINGS = (
        ("readme-stale-greet", "error", "README.md", "auto-fix", DOC_FINDING[4]),
        ("doc-usage", "warning", "docs/usage.txt", "auto-fix", "docs/usage.txt names `greet`."),
    )

    def script(self):
        return [
            answer(self.parked("review", "awaiting_approval", list(self.FINDINGS))),
            answer(self.ended("passed", preserved=True), ended=True, preserves=True),
        ]

    def test_every_finding_is_fixed_and_none_is_ignored(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                responds = self.respond_calls()
                self.assertEqual(len(responds), 1, f"[{client}] calls={self.calls()!r} "
                                                   f"code={code} axi={axi!r} stderr={err!r}")
                argv = responds[0]["argv"]
                self.assertEqual(action_of(responds[0]), ["fix"], f"[{client}] {argv!r}")
                self.assertEqual(listed_ids(argv, "--findings"),
                                 {"readme-stale-greet", "doc-usage"}, f"[{client}] {argv!r}")
                self.assertEqual(listed_ids(argv, "--ignore"), set(), f"[{client}] {argv!r}")

    def test_a_passed_run_with_nothing_stopped_goes_on_to_the_release_checks(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, err = self.drive_scripted(client, self.script())
                self.assertEqual(axi.get("verb"), VERB, f"[{client}] {axi!r}")
                self.assertEqual(first_release_stage(axi), (RELEASE_CHECKS, STAGE_PASSED),
                                 f"[{client}] the gate goes on to the release checks; "
                                 f"{axi!r} stderr={err!r}")
                self.assertEqual(self.envelope_list(client, axi, "stopped"), [],
                                 f"[{client}] {axi!r}")
                self.assertEqual(axi.get("outcome"), "passed", f"[{client}] {axi!r}")
                self.assert_never_aborted(client)


class APassedOutcomeWithAStoppingFindingTest(ScriptedGateCase):
    """The run ends `passed` but the gate approved past a code finding: the
    gate is still refused, because `stopped` is not empty."""

    def script(self):
        return [
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING])),
            answer(self.ended("passed"), ended=True),
        ]

    def test_the_gate_approves_records_the_finding_and_is_refused(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                responds = self.respond_calls()
                self.assertEqual([action_of(c) for c in responds], [["approve"]],
                                 f"[{client}] calls={self.calls()!r} axi={axi!r} stderr={err!r}")
                self.assert_stopped(client, axi, [stopping("review", CODE_FINDING)])
                self.assertEqual(axi.get("outcome"), "passed", f"[{client}] {axi!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertEqual(code, 1, f"[{client}] {axi!r} stderr={err!r}")
                help_text = " ".join(str(line) for line in axi.get("help") or [])
                self.assertIn(HELP_FIX_CR, help_text, f"[{client}] {axi!r}")
                self.assertIn(VERB, help_text, f"[{client}] {axi!r}")


class AnOverriddenOutcomeWithNothingStoppedTest(ScriptedGateCase):
    """The run ends `passed-with-override` with no gate the gate answered:
    `stopped` is empty, but the outcome is not `passed`, so it is refused."""

    def test_an_outcome_other_than_passed_is_refused(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(
                    client, [answer(self.ended(OVERRIDE), ended=True)])
                self.assertEqual(self.respond_calls(), [], f"[{client}] {self.calls()!r}")
                self.assertEqual(self.envelope_list(client, axi, "stopped"), [],
                                 f"[{client}] {axi!r}")
                self.assertEqual(axi.get("outcome"), OVERRIDE, f"[{client}] {axi!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertEqual(code, 1, f"[{client}] {axi!r} stderr={err!r}")
                help_text = " ".join(str(line) for line in axi.get("help") or [])
                self.assertIn(HELP_FIX_CR, help_text, f"[{client}] {axi!r}")


if __name__ == "__main__":
    unittest.main()
