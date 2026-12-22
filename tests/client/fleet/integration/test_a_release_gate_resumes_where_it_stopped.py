"""A `release-gate` run again resumes where the last one stopped, on every
client; it never starts a fresh pipeline that drops earlier fix commits.

    release-gate --release X.Y.Z --agent <id>

- An active run on the branch is reattached and driven: `axi run` without an
  intent, then the drive. No new run is started.
- A terminal run whose commits are still in the gate is recovered first
  (`axi sync --recover`). A new run then starts from the branch with every
  earlier fix commit on it.

INTEGRATION: the project is a scratch git-flow repository built by a real
local `git`. The `no-mistakes` on PATH is a recording double (the real one is
never run) whose `axi status` answers the run the branch already has, in the
shapes no-mistakes v1.106.1 gave: an active run parked at a gate, or a
completed one with a fix commit preserved in the gate. It logs the project's
HEAD at every call; its recover fast-forwards the branch for real. The board
is the scripted fake of `urllib.request.urlopen`. Each client is driven in
process through its real `main()`.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_resumes_where_it_stopped
"""

import unittest

from tests.client.a_release_gate_files_its_record_helpers import (
    holding_records,
    record_stopping_on,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    FIX_SUBJECT,
    FULL_WAIT_SECONDS,
    NEW_RUN_ID,
    RELEASE_CHECKS,
    RUN_ID,
    STAGE_PASSED,
    ScriptedGateCase,
    answer,
    board_answers,
    declare_release_gate_wait,
    first_release_stage,
    flag_values,
    is_recover,
    is_run,
    listed_ids,
    stopping,
    wait_flag,
)
from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    ScriptedBoard,
)

CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")
USAGE_FINDING = ("doc-usage", "warning", "docs/usage.txt", "auto-fix",
                 "docs/usage.txt names `greet`.")


class AnActiveRunIsReattachedTest(ScriptedGateCase):
    """The branch has a run parked at its review gate on a documentation
    finding, and an earlier gate filed a code finding for it that nobody has
    answered. Run again, the gate reattaches to it and drives it to its
    end."""

    def drive_active(self, client):
        gate = self.parked("review", "awaiting_approval", [DOC_FINDING])
        self.reset_project()
        self.script_run([
            answer(gate),
            answer(self.parked("document", "awaiting_approval", [USAGE_FINDING])),
            answer(self.ended("passed-with-override", preserved=True), ended=True,
                   preserves=True),
        ], status=gate, active=True)
        return self.drive(client, holding_records(
            ScriptedBoard(board_answers()),
            [record_stopping_on(stopping("review", CODE_FINDING))]))

    def test_the_gate_reattaches_with_axi_run_and_no_intent(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_active(client)
                runs = [c["argv"] for c in self.calls() if is_run(c)]
                self.assertEqual(len(runs), 1, f"[{client}] calls={self.calls()!r} "
                                               f"code={code} axi={axi!r} stderr={err!r}")
                self.assertEqual(flag_values(runs[0], "--intent-file"), [], f"[{client}] {runs!r}")
                self.assertEqual(flag_values(runs[0], "--intent"), [], f"[{client}] {runs!r}")
                self.assertNotIn("--yes", runs[0], f"[{client}] {runs!r}")

    def test_the_reattached_run_is_driven_to_its_end(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_active(client)
                responds = self.respond_calls()
                self.assertEqual([flag_values(c["argv"], "--action") for c in responds],
                                 [["fix"], ["fix"]],
                                 f"[{client}] calls={self.calls()!r} code={code} axi={axi!r} "
                                 f"stderr={err!r}")
                self.assertEqual(listed_ids(responds[0]["argv"], "--findings"),
                                 {"readme-stale-greet"}, f"[{client}] {responds!r}")
                self.assertEqual(listed_ids(responds[1]["argv"], "--findings"),
                                 {"doc-usage"}, f"[{client}] {responds!r}")
                self.assert_never_aborted(client)

    def test_the_envelope_reports_the_reattached_run_and_what_it_left(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_active(client)
                self.assertEqual(axi.get("run"), RUN_ID, f"[{client}] {axi!r}")
                self.assertEqual(axi.get("outcome"), "passed-with-override", f"[{client}] {axi!r}")
                self.assert_stopped(client, axi, [stopping("review", CODE_FINDING)])
                fixes = [f for f in axi.get("fixes") or [] if isinstance(f, dict)]
                self.assertEqual([f.get("subject") for f in fixes], [FIX_SUBJECT],
                                 f"[{client}] {axi!r}")
                self.assertEqual(self.git("rev-parse", "HEAD"), self.fix_sha, f"[{client}]")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertEqual(code, 1, f"[{client}] {axi!r} stderr={err!r}")


class ATerminalRunWithPreservedCommitsTest(ScriptedGateCase):
    """The branch's last run has ended, with a fix commit still preserved in
    the gate. Run again, the gate recovers it first, then starts a new run
    from the branch with the fix on it."""

    def drive_terminal(self, client):
        return self.drive_scripted(
            client,
            [answer(self.ended("passed", run_id=NEW_RUN_ID), ended=True)],
            status=self.ended("passed-with-override", preserved=True),
            active=False, preserved=True)

    def test_the_gate_recovers_before_it_starts_the_new_run(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_terminal(client)
                calls = self.calls()
                runs = [i for i, c in enumerate(calls) if is_run(c)]
                recovers = [i for i, c in enumerate(calls) if is_recover(c)]
                self.assertEqual(len(runs), 1, f"[{client}] calls={calls!r} code={code} "
                                               f"axi={axi!r} stderr={err!r}")
                self.assertTrue([i for i in recovers if i < runs[0]],
                                f"[{client}] recover comes before the new run; calls={calls!r}")

    def test_the_new_run_starts_from_the_branch_with_the_earlier_fix_on_it(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_terminal(client)
                runs = [c for c in self.calls() if is_run(c)]
                self.assertEqual(len(runs), 1, f"[{client}] calls={self.calls()!r} "
                                               f"code={code} axi={axi!r} stderr={err!r}")
                self.assertEqual(runs[0]["head"], self.fix_sha,
                                 f"[{client}] the run starts on the recovered fix; {runs!r}")
                self.assertEqual(len(flag_values(runs[0]["argv"], "--intent-file")), 1,
                                 f"[{client}] a new run carries its intent; {runs!r}")
                self.assertEqual(self.git("rev-parse", "HEAD"), self.fix_sha,
                                 f"[{client}] the fix commit is still on the branch")

    def test_the_envelope_reports_the_new_run(self):
        for client in self.clients:
            with self.subTest(client=client):
                _code, axi, err = self.drive_terminal(client)
                self.assertEqual(axi.get("run"), NEW_RUN_ID, f"[{client}] {axi!r}")
                self.assertEqual(axi.get("outcome"), "passed", f"[{client}] {axi!r}")
                self.assertEqual(self.envelope_list(client, axi, "stopped"), [],
                                 f"[{client}] {axi!r}")
                self.assertEqual(first_release_stage(axi), (RELEASE_CHECKS, STAGE_PASSED),
                                 f"[{client}] the gate goes on to the release checks; "
                                 f"{axi!r} stderr={err!r}")
                self.assert_never_aborted(client)


class AReattachAndANewRunBothWaitTest(ScriptedGateCase):
    """Whether the gate reattaches the branch's active run or starts a new
    one, its `axi run` asks no-mistakes for a whole wait of 1800 seconds."""

    def test_the_reattach_passes_the_gates_wait(self):
        for client in self.clients:
            with self.subTest(client=client):
                gate = self.parked("review", "awaiting_approval", [DOC_FINDING])
                code, axi, err = self.drive_scripted(
                    client, [answer(gate), answer(self.ended("passed"), ended=True)],
                    status=gate, active=True)
                runs = [c["argv"] for c in self.calls() if is_run(c)]
                where = f"[{client}] runs={runs!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(len(runs), 1, where)
                self.assertEqual(flag_values(runs[0], "--intent-file"), [], where)
                self.assertEqual(flag_values(runs[0], "--wait"), [wait_flag(FULL_WAIT_SECONDS)],
                                 where)

    def test_a_new_run_passes_the_gates_wait(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(
                    client, [answer(self.ended("passed", run_id=NEW_RUN_ID), ended=True)])
                runs = [c["argv"] for c in self.calls() if is_run(c)]
                where = f"[{client}] runs={runs!r} code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(len(runs), 1, where)
                self.assertEqual(len(flag_values(runs[0], "--intent-file")), 1, where)
                self.assertEqual(flag_values(runs[0], "--wait"), [wait_flag(FULL_WAIT_SECONDS)],
                                 where)


class AGateLeftRunningIsReattachedByTheNextTest(ScriptedGateCase):
    """A first gate spends its one-minute budget with the review step still
    going and answers outcome `running`. Run again, the gate reattaches the
    same run, with no intent, and drives it to its end."""

    def setUp(self):
        super().setUp()
        declare_release_gate_wait(self.tmpdir, 60_000)

    def test_the_second_gate_reattaches_the_run_the_first_left_running(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive_scripted(client, [self.elapsed(60)])
                where = f"[{client}] first: code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(axi.get("outcome"), "running", where)
                self.assertEqual(code, 1, where)

                code, axi, err = self.drive_scripted(
                    client, [answer(self.ended("passed"), ended=True)],
                    status=self.running_status(), active=True)
                runs = [c["argv"] for c in self.calls() if is_run(c)]
                where = (f"[{client}] second: runs={runs!r} code={code} axi={axi!r} "
                         f"stderr={err!r}")
                self.assertEqual(len(runs), 1, where)
                self.assertEqual(flag_values(runs[0], "--intent-file"), [], where)
                self.assertEqual(flag_values(runs[0], "--wait"), [wait_flag(60)], where)
                self.assertEqual(axi.get("run"), RUN_ID, where)
                self.assertEqual(axi.get("outcome"), "passed", where)
                self.assert_never_aborted(client)


if __name__ == "__main__":
    unittest.main()
