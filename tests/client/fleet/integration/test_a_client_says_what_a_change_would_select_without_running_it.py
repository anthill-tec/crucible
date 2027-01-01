"""A client says what a change would select, without running it.

`<stack>-crucible.py scope [--project-dir DIR]` answers the selection a
`pre-merge-gate --scope` over the current change would make: an envelope of
verb `scope`, `ok: true`, exit 0, carrying `scopeSelection` with exactly the
fields the gate's own `scopeSelection` carries for that change, and a `help`
naming `pre-merge-gate --scope`, to run the selection. It reads the same
`[gate.scope]` table the gate reads and measures the change the same way.

Answering runs nothing and files nothing: no test runner, linter, checker or
interpreter is started, and the board receives no request at all. It takes no
`--agent` and needs no cycle, so it is refused for neither, even while a
cycle is active on the board.

A change whose every path the map ignores answers `full` with reason
`all-ignored`; a change with a path nothing maps answers `full` with reason
`unmapped`, naming the path. On a map-based stack the answer states no
`units` and no `ranWhole`.

Every refusal an asked `--scope` gate makes before it runs -- no
`[gate.scope]` table, an invalid one, a map naming a suite the project cannot
run -- is made by `scope` too, with the same `error` and `help`, `ok: false`,
exit 1, and nothing run.

Driven through each map-based client (bun, python, arduino, eda) as an OS
subprocess, over a scratch git project carrying one change, against a
recording board: `scope` first, with every runner, interpreter and linter it
could reach recorded instead of run, then the real `pre-merge-gate --scope`
over the same project and change, whose `scopeSelection` the answer is
compared with. Neither is pinned: the comparison is the test. Integration:
each drive starts the real client, git and a loopback board, and no fake can
prove that the answer and the gate measure the same change the same way.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_client_says_what_a_change_would_select_without_running_it
"""

import os
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client.a_client_says_what_a_change_would_select_helpers import (
    CHANGES,
    GATE_VERB,
    SCOPE_FLAG,
    SCOPE_TABLE,
    SCOPE_VERB,
    STEERING_ENV,
    UNMAPPED_PATH,
    ArduinoStack,
    BunStack,
    EdaStack,
    GateBoard,
    PythonStack,
    any_envelope,
    build_change,
    declare_scope,
    drive_scope,
    envelope_of,
    record_the_census_linter,
    recorded_calls,
    scope_bin_dir,
    scope_table,
    transcript,
)

#: What the help of an answer names, to run the selection it states.
RUN_THE_SELECTION = f"{GATE_VERB} {SCOPE_FLAG}"

#: The fields only a graph-based stack states beside the selection.
GRAPH_ONLY_FIELDS = ("units", "ranWhole")

_SCRATCH = None
_GITCONFIG = None
_ENV_PATCH = None


def setUpModule():
    global _SCRATCH, _GITCONFIG, _ENV_PATCH
    # No ambient identity, cycle, runner or repository override may steer a
    # drive. Restored at module teardown.
    _ENV_PATCH = mock.patch.dict(os.environ)
    _ENV_PATCH.start()
    for name in STEERING_ENV:
        os.environ.pop(name, None)
    _SCRATCH = tempfile.mkdtemp(prefix="scope-verb-git-")
    _GITCONFIG = Path(_SCRATCH, "gitconfig")
    _GITCONFIG.write_text("", encoding="utf-8")


def tearDownModule():
    global _SCRATCH, _GITCONFIG, _ENV_PATCH
    if _SCRATCH is not None:
        shutil.rmtree(_SCRATCH, ignore_errors=True)
        _SCRATCH = _GITCONFIG = None
    if _ENV_PATCH is not None:
        _ENV_PATCH.stop()
        _ENV_PATCH = None


class _AClientSaysWhatAChangeWouldSelect(unittest.TestCase):
    """One map-based client, asked `scope` and then gated with `--scope`
    over each change, on a board of its own."""

    STACK = BunStack

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._dirs = []
        cls.board = GateBoard(f"scope-verb-{cls.STACK.CLIENT}")
        cls.active_board = GateBoard(f"scope-verb-{cls.STACK.CLIENT}-active")
        try:
            cls.answered = {change: cls.drive(change, change)
                            for change in ("selects-first", "full-glob",
                                           "unmapped", "all-ignored")}
            stack = cls.STACK
            # With no table the change is measured from `develop`, so the
            # project's history starts there.
            cls.refused = {
                "no-table": cls.drive("no-table", "selects-first", table=None,
                                      base="develop"),
                "invalid": cls.drive("invalid", "selects-first", table=scope_table(
                    cls.standard_suites(), base=stack.DECLARED_BASE,
                    extra=["bogus = true"])),
                "undeclared": cls.drive("undeclared", "selects-first",
                                        table=scope_table(
                                            {**cls.standard_suites(),
                                             stack.UNDECLARED: ["tools/**"]},
                                            base=stack.DECLARED_BASE)),
            }
            # A board with a cycle active: an unattributed run would be
            # refused on it.
            cls.active_board.recording.refuse_cycle_binding(2701, 2702)
            cls.unattributed = cls.drive("unattributed", "selects-first",
                                         board=cls.active_board, gate=False)
        except BaseException:
            cls._close()
            raise

    @classmethod
    def _close(cls):
        cls.board.close()
        cls.active_board.close()
        for directory in cls._dirs:
            shutil.rmtree(directory, ignore_errors=True)

    @classmethod
    def tearDownClass(cls):
        cls._close()
        super().tearDownClass()

    @classmethod
    def standard_suites(cls):
        return {cls.STACK.FIRST: ["app/**"], cls.STACK.SECOND: ["lib/**"]}

    @classmethod
    def drive(cls, scenario, change, *, table: "str | None" = "standard", base=None,
              board=None, gate=True):
        """`scope`, then (when `gate`) the real `--scope` gate, over one fresh
        project carrying `change`; `table` the `[gate.scope]` text it
        declares (`standard` the two suites' map, None no table)."""
        stack, board = cls.STACK, board or cls.board
        label = f"scope-verb-{stack.CLIENT}-{scenario}"
        project, log_dir = stack.make_project(board)
        bin_dir = scope_bin_dir()
        cls._dirs += sorted({str(project), str(log_dir), str(bin_dir)})
        build_change(project, base or stack.BASE, CHANGES[change], _GITCONFIG)
        if table == "standard":
            table = scope_table(cls.standard_suites(), base=stack.DECLARED_BASE)
        if table is not None:
            declare_scope(project, table)
        if stack.CENSUS_PROJECT:
            record_the_census_linter(project, bin_dir)
        before = len(board.requests())
        scope = drive_scope(stack, board, project, bin_dir)
        drive = {"label": label, "scope": scope,
                 "requests": board.requests()[before:],
                 "calls": recorded_calls(bin_dir) + recorded_calls(log_dir),
                 "answer": envelope_of(scope.stdout, SCOPE_VERB),
                 "gate": None, "gated": None}
        if gate:
            cycle_id = board.file_plan(label)
            result = stack.gate(board, project, log_dir, f"{label}-agent",
                                cycle_id, [SCOPE_FLAG])
            drive.update(gate=result, gated=envelope_of(result.stdout, GATE_VERB))
        return drive

    # ── reading a drive ─────────────────────────────────────────────────────

    def why(self, drive):
        text = f"{self.STACK.CLIENT} {drive['label']}: scope {transcript(drive['scope'])}"
        if drive["gate"] is not None:
            text += f"; gate {transcript(drive['gate'])}"
        return text

    def answer(self, drive, ok=True):
        """The `scope` envelope, having checked its verb, `ok` and exit."""
        answer = drive["answer"]
        self.assertIsInstance(
            answer, dict,
            f"`{SCOPE_VERB}` prints a `{SCOPE_VERB}` envelope; got "
            f"{any_envelope(drive['scope'].stdout)!r}; {self.why(drive)}")
        answer = answer or {}
        self.assertEqual((answer.get("ok"), drive["scope"].returncode),
                         (ok, 0 if ok else 1), self.why(drive))
        return answer

    def gate_selection(self, drive):
        gated = drive["gated"]
        self.assertIsInstance(gated, dict, f"the gate prints its envelope; "
                                           f"{self.why(drive)}")
        selection = (gated or {}).get("scopeSelection")
        self.assertIsInstance(selection, dict,
                              f"the gate states its scopeSelection; "
                              f"gate envelope={gated!r}")
        self.assertIn("scope", selection or {}, f"gate envelope={gated!r}")
        return selection or {}

    def every_drive(self):
        return [*self.answered.values(), *self.refused.values(), self.unattributed]

    # ── the same statement as the gate ──────────────────────────────────────

    def test_the_answer_equals_the_selection_a_scoped_gate_states(self):
        for change, drive in self.answered.items():
            with self.subTest(change=change):
                expected = self.gate_selection(drive)
                answer = self.answer(drive)
                self.assertEqual(answer.get("scopeSelection"), expected,
                                 f"`{SCOPE_VERB}` states exactly the gate's "
                                 f"selection; {self.why(drive)}")

    def test_the_answers_help_names_the_scoped_gate_to_run_the_selection(self):
        answer = self.answer(self.answered["selects-first"])
        helps = [str(line) for line in answer.get("help") or []]
        self.assertTrue(any(RUN_THE_SELECTION in line for line in helps),
                        f"a help line names `{RUN_THE_SELECTION}`; help={helps!r}")

    def test_a_map_based_answer_states_no_units_and_no_ran_whole(self):
        for change, drive in self.answered.items():
            with self.subTest(change=change):
                selection = self.answer(drive).get("scopeSelection")
                self.assertIsInstance(selection, dict, self.why(drive))
                for field in GRAPH_ONLY_FIELDS:
                    self.assertNotIn(field, selection or {},
                                     f"scopeSelection={selection!r}")

    # ── nothing run, nothing sent ───────────────────────────────────────────

    def answered_as_it_should(self, drive):
        """The drive's `scope` envelope: a refusal for a refused drive, an
        answer for every other -- never a usage rejection."""
        refused = any(drive is other for other in self.refused.values())
        return self.answer(drive, ok=not refused)

    def test_answering_starts_no_runner_checker_linter_or_interpreter(self):
        for drive in self.every_drive():
            with self.subTest(drive=drive["label"]):
                self.answered_as_it_should(drive)
                self.assertEqual(drive["calls"], [],
                                 f"`{SCOPE_VERB}` ran nothing; {self.why(drive)}")

    def test_answering_sends_the_board_no_request(self):
        for drive in self.every_drive():
            with self.subTest(drive=drive["label"]):
                self.answered_as_it_should(drive)
                self.assertEqual(drive["requests"], [],
                                 f"the board took no request; {self.why(drive)}")

    # ── why it would run in full ────────────────────────────────────────────

    def assertFull(self, drive, expected):
        selection = self.answer(drive).get("scopeSelection")
        self.assertIsInstance(selection, dict, self.why(drive))
        selection = selection or {}
        self.assertEqual({field: selection.get(field) for field in expected},
                         expected, f"scopeSelection={selection!r}")

    def test_a_wholly_ignored_change_answers_full_because_all_was_ignored(self):
        self.assertFull(self.answered["all-ignored"], {
            "scope": "full", "reason": "all-ignored", "base": self.STACK.BASE,
            "changedPaths": 1, "full": [], "unmapped": []})

    def test_an_unmapped_path_answers_full_naming_the_path(self):
        self.assertFull(self.answered["unmapped"], {
            "scope": "full", "reason": "unmapped", "base": self.STACK.BASE,
            "changedPaths": 2, "full": [], "unmapped": [UNMAPPED_PATH]})

    # ── the same refusals as the gate ───────────────────────────────────────

    def test_each_refusal_of_a_scoped_gate_is_made_with_the_same_error_and_help(self):
        for case, drive in self.refused.items():
            with self.subTest(refusal=case):
                gated = drive["gated"] or {}
                self.assertEqual(gated.get("ok"), False,
                                 f"the gate refuses; {self.why(drive)}")
                self.assertIsInstance(gated.get("error"), str, self.why(drive))
                answer = self.answer(drive, ok=False)

                def unagented(lines):
                    # The gate's call gives `--agent`, `--cycle` and its stack's
                    # options, and `scope`'s none: a line names each call's own,
                    # and the full gate the call's options but `--scope`; the
                    # rest word for word.
                    return [re.sub(r"(pre-merge-gate --agent <agentId>)(?: --[\w-]+(?: [^\s-][^\s]*)?)*$",
                                   r"\1", re.sub(r"--agent [^\s`,]+", "--agent <agentId>",
                                                  str(line)))
                            for line in lines or []]

                self.assertEqual(
                    (answer.get("error"), unagented(answer.get("help"))),
                    (gated.get("error"), unagented(gated.get("help"))),
                    f"`{SCOPE_VERB}` refuses with the gate's error and help; "
                    f"{self.why(drive)}")
                self.assertNotIn("scopeSelection", answer,
                                 f"a refusal states no selection; answer={answer!r}")

    def test_a_refusal_names_the_scope_table(self):
        for case, drive in self.refused.items():
            with self.subTest(refusal=case):
                answer = self.answer(drive, ok=False)
                text = " ".join([str(answer.get("error"))]
                                + [str(h) for h in answer.get("help") or []])
                self.assertIn(SCOPE_TABLE, text, f"answer={answer!r}")

    # ── no identity ─────────────────────────────────────────────────────────

    def test_answering_needs_no_agent_and_no_cycle_while_a_cycle_is_active(self):
        drive = self.unattributed
        answer = self.answer(drive)
        self.assertNotIn("error", answer, f"answer={answer!r}")
        selection = answer.get("scopeSelection")
        self.assertIsInstance(selection, dict, self.why(drive))
        self.assertEqual(((selection or {}).get("scope"),
                          (selection or {}).get("suites")),
                         ("scoped", {self.STACK.FIRST: ["app/**"]}),
                         f"scopeSelection={selection!r}")


class ABunClientSaysWhatAChangeWouldSelectTest(_AClientSaysWhatAChangeWouldSelect):
    STACK = BunStack

    def test_scope_reads_the_declared_suites_from_the_package_dir_the_gate_is_given(self):
        """A project whose `package.json` sits in a subdirectory: `scope
        --package-dir <it>` states exactly the selection the gate run with the
        same `--package-dir` states."""
        stack, board = self.STACK, self.board
        label = f"scope-verb-{stack.CLIENT}-package-dir"
        project, log_dir = stack.make_project(board)
        bin_dir = scope_bin_dir()
        self._dirs += sorted({str(project), str(log_dir), str(bin_dir)})
        package_dir = project / "pkg"
        package_dir.mkdir()
        (project / "package.json").rename(package_dir / "package.json")
        build_change(project, stack.BASE, CHANGES["selects-first"], _GITCONFIG)
        declare_scope(project, scope_table(self.standard_suites(),
                                           base=stack.DECLARED_BASE))
        package_flag = ["--package-dir", str(package_dir)]
        scope = drive_scope(stack, board, project, bin_dir, extra=package_flag)
        # The gate's own `--package-dir` is the project root; the later flag
        # names the subdirectory, and argparse keeps the last.
        gate = stack.gate(board, project, log_dir, f"{label}-agent",
                          board.file_plan(label), [SCOPE_FLAG, *package_flag])
        drive = {"label": label, "scope": scope, "gate": gate,
                 "answer": envelope_of(scope.stdout, SCOPE_VERB),
                 "gated": envelope_of(gate.stdout, GATE_VERB)}
        expected = self.gate_selection(drive)
        self.assertEqual((expected.get("scope"), expected.get("suites")),
                         ("scoped", {stack.FIRST: ["app/**"]}),
                         f"the gate reads the package dir's suites; {self.why(drive)}")
        self.assertEqual(self.answer(drive).get("scopeSelection"), expected,
                         f"`{SCOPE_VERB}` states exactly the gate's selection; "
                         f"{self.why(drive)}")


class APythonClientSaysWhatAChangeWouldSelectTest(_AClientSaysWhatAChangeWouldSelect):
    STACK = PythonStack


class AnArduinoClientSaysWhatAChangeWouldSelectTest(_AClientSaysWhatAChangeWouldSelect):
    STACK = ArduinoStack


class AnEdaClientSaysWhatAChangeWouldSelectTest(_AClientSaysWhatAChangeWouldSelect):
    STACK = EdaStack


# The abstract scenario is no test of its own: only its clients run.
del _AClientSaysWhatAChangeWouldSelect


if __name__ == "__main__":
    unittest.main()
