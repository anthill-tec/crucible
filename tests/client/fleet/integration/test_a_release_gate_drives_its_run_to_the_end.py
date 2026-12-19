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

import contextlib
import json
import unittest
from unittest import mock

from tests.client.a_release_gate_reviews_the_release_helpers import (
    ALL_COMPLETED,
    FULL_WAIT_SECONDS,
    RELEASE,
    RELEASE_CHECKS,
    RUN_ID,
    STAGE_PASSED,
    ScriptedClock,
    ScriptedGateCase,
    answer,
    declare_release_gate_wait,
    elapsed,
    elapsed_text,
    first_release_stage,
    flag_values,
    is_recover,
    is_respond,
    is_run,
    listed_ids,
    stopping,
    wait_flag,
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


def is_status(call):
    return call["argv"][:2] == ["axi", "status"]


class EveryDriveCallWaitsTest(ScriptedGateCase):
    """With nothing declared, the gate's budget is two hours, so every `axi
    run` and `axi respond` of the probed sequence asks no-mistakes for a
    whole wait of 1800 seconds."""

    def test_the_run_and_every_answer_pass_a_wait_of_1800_seconds(self):
        script = [
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING, DOC_FINDING])),
            answer(self.parked("review", "fix_review", [CODE_FINDING])),
            answer(self.parked("test", "fix_review", [TEST_CODE_FINDING, TEST_NO_FILE_FINDING])),
            answer(self.ended(OVERRIDE, preserved=True), ended=True, preserves=True),
        ]
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, script)
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(len(self.drive_calls()), 4, where)
                self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)]] * 4, where)


class AnElapsedWaitIsWaitedOutTest(ScriptedGateCase):
    """No-mistakes answers that its wait ran out (exit 1) while the review
    step is still going. The gate reads `axi status`, finds the run active,
    reattaches with `axi run` and no intent, and drives the run on to its
    end."""

    def script(self, first=None):
        return [
            first or self.elapsed(FULL_WAIT_SECONDS),
            answer(self.parked("review", "awaiting_approval", [CODE_FINDING, DOC_FINDING])),
            answer(self.ended(OVERRIDE, preserved=True), ended=True, preserves=True),
        ]

    def assert_reattached_after_reading_the_status(self, client, code, axi, err):
        calls = self.pipeline_calls()
        where = f"[{client}] calls={calls!r} code={code} axi={axi!r} stderr={err!r}"
        runs = [i for i, c in enumerate(calls) if is_run(c)]
        self.assertEqual(len(runs), 2, where)
        first, second = calls[runs[0]]["argv"], calls[runs[1]]["argv"]
        self.assertEqual(len(flag_values(first, "--intent-file")), 1, where)
        self.assertEqual(flag_values(second, "--intent-file"), [], where)
        self.assertEqual(flag_values(second, "--intent"), [], where)
        self.assertEqual(flag_values(second, "--base-branch"), [], where)
        between = calls[runs[0] + 1:runs[1]]
        self.assertTrue([c for c in between if is_status(c)],
                        f"{where} the status is read between the wait and the reattach")
        self.assertEqual([c["argv"] for c in between if not is_status(c)], [],
                         f"{where} only the status is read between the wait and the reattach")

    def test_an_elapsed_wait_reads_the_status_and_reattaches_with_no_intent(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                self.assert_reattached_after_reading_the_status(client, code, axi, err)

    def test_the_reattach_waits_again_within_the_budget_left(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)]] * 3, where)

    def test_the_reattached_run_is_driven_to_its_end_and_never_aborted(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script())
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                responds = self.respond_calls()
                self.assertEqual([action_of(c) for c in responds], [["fix"]], where)
                self.assertEqual(listed_ids(responds[0]["argv"], "--findings"),
                                 {"readme-stale-greet"}, where)
                self.assertEqual(axi.get("run"), RUN_ID, where)
                self.assertEqual(axi.get("outcome"), OVERRIDE, where)
                self.assert_stopped(client, axi, [stopping("review", CODE_FINDING)])
                self.assert_never_aborted(client)

    def test_a_run_parked_at_a_gate_when_the_wait_ran_out_is_reattached(self):
        parked = self.parked("review", "awaiting_approval", [CODE_FINDING, DOC_FINDING])
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(
                    client, self.script(first=self.elapsed(FULL_WAIT_SECONDS, parked)))
                self.assert_reattached_after_reading_the_status(client, code, axi, err)
                self.assertEqual(axi.get("outcome"), OVERRIDE,
                                 f"[{client}] calls={self.calls()!r} axi={axi!r}")

    def test_any_refusal_while_the_status_shows_the_run_active_is_waited_out(self):
        other = elapsed(elapsed_text(FULL_WAIT_SECONDS,
                                     error="the connection to the daemon closed mid-answer"),
                        self.running_status())
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, self.script(first=other))
                self.assert_reattached_after_reading_the_status(client, code, axi, err)
                self.assertEqual(axi.get("outcome"), OVERRIDE,
                                 f"[{client}] calls={self.calls()!r} axi={axi!r}")


class TheGatesBudgetSpentWithTheRunActiveTest(ScriptedGateCase):
    """Every wait runs out with the review step still going. The gate spends
    each wait it asked for out of its budget, `release_gate_wait_ms`
    (two hours unless the project declares a value), and once that is spent
    it answers `ok: false` with outcome `running`, bringing nothing home."""

    def drive_out(self, client, waits):
        return self.drive_scripted(client, [self.elapsed(w) for w in waits])

    def assert_left_running(self, client, code, axi, err):
        where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
        self.assertIs(axi.get("ok"), False, where)
        self.assertEqual(axi.get("outcome"), "running", where)
        self.assertEqual(code, 1, where)
        self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [],
                         f"{where} nothing is brought home while the run owns the branch")
        self.assert_never_aborted(client)

    def test_with_nothing_declared_four_whole_waits_spend_the_two_hour_budget(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_out(client, [FULL_WAIT_SECONDS] * 4)
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r}"
                runs = [c["argv"] for c in self.calls() if is_run(c)]
                self.assertEqual(len(runs), 4, where)
                self.assertEqual([len(flag_values(r, "--intent-file")) for r in runs],
                                 [1, 0, 0, 0], where)
                self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)]] * 4, where)
                self.assert_left_running(client, code, axi, err)

    def test_the_last_wait_is_cut_to_the_budget_left(self):
        declare_release_gate_wait(self.tmpdir, 2_000_000)
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_out(client, [FULL_WAIT_SECONDS, 200])
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r}"
                self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)], [wait_flag(200)]],
                                 where)
                self.assert_left_running(client, code, axi, err)

    def test_the_help_is_to_run_the_gate_again_never_a_release_fix(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_out(client, [60])
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r}"
                self.assert_left_running(client, code, axi, err)
                help_lines = [str(line) for line in axi.get("help") or []]
                self.assertTrue([line for line in help_lines
                                 if f"{VERB} --release {RELEASE}" in line], where)
                self.assertEqual([line for line in help_lines if HELP_FIX_CR in line], [],
                                 f"{where} nothing stopped, so no release-fix is owed")
                self.assertEqual(self.envelope_list(client, axi, "stopped"), [], where)


class StillClock(ScriptedClock):
    """A `ScriptedClock` with no real time in it: `monotonic()` is only the
    seconds the double's scripted answers took (their `takes`), so each
    call's measured time is exactly what float arithmetic makes of them."""

    def monotonic(self):
        try:
            with open(self.state_path, encoding="utf-8") as fh:
                return json.load(fh).get("clock", 0)
        except (OSError, ValueError):
            return 0


class WholeWaitsSpendTheWholeBudgetTest(ScriptedGateCase):
    """With nothing declared, every wait runs out after a tenth of a second
    of measured time, the review step still going. Each ran-out wait spends
    the 1800 seconds it asked for, so the two-hour budget asks for four
    whole `1800s` waits, whatever fractions were measured, and then answers
    outcome `running`."""

    def verification_stand_in(self, module) -> contextlib.AbstractContextManager:
        """For each drive, the loaded client's release module reads the
        double's scripted clock, and no real time."""
        stack = contextlib.ExitStack()
        stack.enter_context(super().verification_stand_in(module))
        stack.enter_context(mock.patch.dict(module._axi().cmd_release_gate.__globals__,
                                            {"time": StillClock(self.state_path)}))
        return stack

    def test_fractional_measured_times_never_cut_a_whole_wait_short(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(
                    client, [{**self.elapsed(FULL_WAIT_SECONDS), "takes": 0.1}] * 4)
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)]] * 4, where)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(axi.get("outcome"), "running", where)
                self.assertEqual(code, 1, where)
                self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [], where)
                self.assert_never_aborted(client)


class EveryCallSpendsTheBudgetTest(ScriptedGateCase):
    """The project's `release_gate_wait_ms` is ten minutes, and no wait runs
    out: the run parks at its review gate after 400.5 seconds, and at its
    test gate after 199.5 more. Each call spends the time it took, so the
    respond asks only for the whole seconds left, and once none are left
    the gate answers outcome `running` without responding again."""

    def setUp(self):
        super().setUp()
        declare_release_gate_wait(self.tmpdir, 600_000)

    def verification_stand_in(self, module) -> contextlib.AbstractContextManager:
        """For each drive, the loaded client's release module also reads
        the double's scripted clock."""
        stack = contextlib.ExitStack()
        stack.enter_context(super().verification_stand_in(module))
        stack.enter_context(mock.patch.dict(module._axi().cmd_release_gate.__globals__,
                                            {"time": ScriptedClock(self.state_path)}))
        return stack

    def test_a_call_that_returns_at_a_gate_spends_the_time_it_took(self):
        for client in self.clients:
            with self.subTest(client=client):
                review = self.parked("review", "awaiting_approval", [CODE_FINDING])
                test = self.parked("test", "awaiting_approval", [TEST_CODE_FINDING])
                code, axi, err = self.drive_scripted(client, [
                    {**answer(review), "takes": 400.5},
                    {**answer(test), "takes": 199.5},
                    answer(self.ended("passed"), ended=True),
                ])
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(self.waits(), [[wait_flag(600)], [wait_flag(199)]], where)
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(axi.get("outcome"), "running", where)
                self.assertEqual(code, 1, where)
                self.assertEqual([c["argv"] for c in self.calls() if is_recover(c)], [], where)
                self.assert_stopped(client, axi, [stopping("review", CODE_FINDING),
                                                  stopping("test", TEST_CODE_FINDING)])
                self.assert_never_aborted(client)


class TheBudgetIsAClientLimitTest(ScriptedGateCase):
    """`release_gate_wait_ms` is a client limit: 7,200,000 recommended, a
    project's `value` obeyed between 60,000 and 86,400,000, and a value
    outside that range refused, disclosed on the envelope, and run at the
    recommendation."""

    LIMIT = "release_gate_wait_ms"

    def drive_once(self, client):
        code, axi, err = self.drive_scripted(
            client, [answer(self.ended(OVERRIDE, preserved=True), ended=True, preserves=True)])
        return code, axi, err

    def disclosures(self, axi):
        return [str(w.get("detail")) for w in axi.get("warnings") or []
                if isinstance(w, dict) and w.get("code") == "limit-configuration"
                and self.LIMIT in str(w.get("detail"))]

    def test_a_declared_value_at_the_minimum_is_the_wait_the_gate_asks_for(self):
        declare_release_gate_wait(self.tmpdir, 60_000)
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_once(client)
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(self.waits(), [[wait_flag(60)]], where)
                self.assertEqual(self.disclosures(axi), [], where)

    def test_a_declared_value_at_the_maximum_is_obeyed_and_not_disclosed(self):
        declare_release_gate_wait(self.tmpdir, 86_400_000)
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_once(client)
                where = f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)]], where)
                self.assertEqual(self.disclosures(axi), [], where)

    def test_a_value_outside_the_range_is_refused_disclosed_and_run_at_the_recommendation(self):
        for value in (59_999, 86_400_001):
            declare_release_gate_wait(self.tmpdir, value)
            for client in self.clients:
                with self.subTest(client=client, value=value):
                    code, axi, err = self.drive_once(client)
                    where = (f"[{client}] value={value} calls={self.calls()!r} code={code} "
                             f"axi={axi!r} stderr={err!r}")
                    self.assertEqual(self.waits(), [[wait_flag(FULL_WAIT_SECONDS)]], where)
                    disclosed = self.disclosures(axi)
                    self.assertEqual(len(disclosed), 1, where)
                    for part in (str(value), "60000", "86400000", "7200000"):
                        self.assertIn(part, disclosed[0], where)


if __name__ == "__main__":
    unittest.main()
