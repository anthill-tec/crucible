"""An eda project's `check` runs each SKiDL script it declares and decides each
script's verdict from its ERC summary, not only from its exit.

A project whose `[eda.traits]` maps `netlist = "skidl"` names its SKiDL
scripts in `[eda.skidl] scripts`. `check` runs every one of them as
`<interpreter> <script>`, in
the script's own directory, headless (`QT_QPA_PLATFORM=offscreen`, no
`DISPLAY`, no `WAYLAND_DISPLAY`) and otherwise in the caller's environment,
with the project's interpreter and no pytest probe. Every script runs, even
after an earlier one failed. A script fails when it exits non-zero, when its
`ERC INFO: <N> errors found while running ERC.` line states N > 0, or when it
prints neither that line nor `ERC INFO: No errors or warnings found while
running ERC.`; warnings never fail it. A script that runs ERC more than once
prints one summary per run: it fails when any count line states N > 0, its
counts are the sums of its count lines, and the `No errors or warnings` line
counts as 0 and 0 only when no count line is present.

The envelope carries `erc: [{script, exit, errors, warnings}]`, `null` where
no summary line was found, and is `ok: false`, exit 1, when any script failed.
With `--agent`, each failing script files one compile run in the `skidl`
format carrying its stderr; a passing script files nothing; without `--agent`
nothing is filed. A project that declares no `netlist` trait has nothing for
`check` to run, so an explicit `check` is refused -- `ok: false`, a non-zero
exit, naming `[eda.traits] netlist` -- before anything is posted or run, and
with no `check-compiled-nothing`. `check` takes
`--agent`, `--cycle`, `--project-dir` and `--python`, and its help is eda's
own (no `lint` step, no "must import pytest").

Every run drives the REAL `clients/eda-crucible.py` as an OS subprocess on a
scratch copy of `tests/fixtures/eda-project` that declares only its board,
against a `RecordingBoard`. The SKiDL scripts are replayed by STUB
interpreters (`tests/client/skidl_erc_interpreter.py`): each writes a
committed SKiDL 3.0.0 capture (`tests/fixtures/skidl/`) to stderr and exits
with the code the capture was made with, and records how it was spawned.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.integration.test_an_eda_check_runs_each_skidl_script_and_reads_its_erc_summary
"""

import json
import os
import unittest
from pathlib import Path

from tests.client.eda_project_harness import (
    AGENT,
    PROJECT_KEY,
    EdaProject,
    diagnostics,
    envelope,
    real_dir,
    said,
    scratch,
    skidl_tables,
)
from tests.client.skidl_erc_interpreter import (
    BAD_PIN,
    CLEAN,
    NO_SUMMARY,
    ONE_ERROR,
    WARNINGS_ONLY,
    SkidlStubInterpreter,
    capture_text,
)

VERB = "check"
RUN_COMPILE = "/api/v2/runs/compile"
SKIDL_FORMAT = "skidl"
COMPILED_NOTHING = "check-compiled-nothing"
#: The two scripts a project declares, relative to the project dir. The first
#: lives in a directory of its own, as a board's netlist script does.
BOARD_SCRIPT = "boards/controller/board.py"
SECOND_SCRIPT = "boards/sensor/board.py"
#: The `[eda] python` a test declares, relative to the project dir.
DECLARED_PYTHON = "tools/erc-python"
#: What the client is handed as its own display, which no script may see, and
#: the symbol directory the caller sets, which the script must see.
CLIENT_DISPLAY = ":77"
CLIENT_WAYLAND_DISPLAY = "wayland-77"
CLIENT_QT_PLATFORM = "xcb"
CALLER_SYMBOL_DIR = "/opt/kicad-8/share/symbols-from-the-caller"
#: The line only the clean capture holds.
CLEAN_SUMMARY = "ERC INFO: No errors or warnings found while running ERC."

_SCRIPT_TEXT = '''"""A SKiDL netlist script; the stub interpreter replays its ERC."""

from skidl import ERC, generate_netlist

generate_netlist()
ERC()
'''


class _CheckOnAProject(unittest.TestCase):
    """One scratch copy declaring only its board, per test, and the readers
    every case shares."""

    maxDiff = 8000

    def setUp(self):
        self.project = EdaProject(self)
        self.project.declare_only_the_board()
        self.tools = scratch(self, "eda-erc-python-")

    # ── the project ────────────────────────────────────────────────────────
    def script(self, rel):
        """Write the SKiDL script at `rel` and answer its real path."""
        return real_dir(self.project.write(rel, _SCRIPT_TEXT))

    def declare_skidl(self, *rels):
        """Map the netlist to SKiDL and name `rels` as its scripts."""
        self.project.declare(skidl_tables(*rels))

    def stub(self, plans, path=None):
        """A stub interpreter outside the copy (or at `path`) replaying
        `plans`: `{script real path: (capture, exit code)}`."""
        return SkidlStubInterpreter(path or Path(self.tools, "bin", "python"), plans)

    def one_script(self, capture, code):
        """The copy declaring `BOARD_SCRIPT` and a stub replaying `capture`
        with `code` for it: `(stub, script real path)`."""
        script = self.script(BOARD_SCRIPT)
        self.declare_skidl(BOARD_SCRIPT)
        return self.stub({script: (capture, code)}), script

    # ── the drive ──────────────────────────────────────────────────────────
    def check(self, stub=None, agent: str = AGENT, env=None):
        """Drive `check` once, its interpreter `stub` (as `--python`, unless
        None), under `agent` (no `--agent` at all when empty); answers
        `(result, the POSTs it sent)`."""
        mark = len(self.project.posts())
        result = self.project.drive(VERB, python=stub.path if stub is not None else None,
                                    agent=agent, env=env)
        return result, self.project.posts()[mark:]

    # ── the readers ────────────────────────────────────────────────────────
    def the_envelope(self, result):
        axi = envelope(result.stdout)
        if axi is None:
            self.fail(f"stdout must be one AXI envelope; {diagnostics(result)}")
        return axi

    def the_erc(self, result):
        axi = self.the_envelope(result)
        erc = axi.get("erc")
        self.assertIsInstance(erc, list,
                              f"the envelope carries erc[] as a list; {diagnostics(result)}")
        return erc

    def assert_erc_entry(self, result, entry, rel, exit_code, errors, warnings):
        """`entry` names the script at `rel` (as declared, or resolved against
        the project dir) and states its exit and ERC counts; `None` counts are
        present as `null`."""
        where = f"{entry!r}; {diagnostics(result)}"
        self.assertIn(entry.get("script"), {rel, os.path.join(self.project.dir, rel)},
                      f"the entry names the script; {where}")
        for field in ("exit", "errors", "warnings"):
            self.assertIn(field, entry, f"the entry carries {field} (null when unknown); {where}")
        self.assertEqual({"exit": entry.get("exit"), "errors": entry.get("errors"),
                          "warnings": entry.get("warnings")},
                         {"exit": exit_code, "errors": errors, "warnings": warnings},
                         f"the entry states the script's exit and ERC counts; {where}")

    def assert_failed(self, result):
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), False, f"a failing ERC is ok: false; {diagnostics(result)}")
        self.assertEqual(result.returncode, 1, f"a failing ERC exits 1; {diagnostics(result)}")

    def assert_passed(self, result):
        axi = self.the_envelope(result)
        self.assertIs(axi.get("ok"), True, f"a passing ERC is ok: true; {diagnostics(result)}")
        self.assertEqual(result.returncode, 0, f"a passing ERC exits 0; {diagnostics(result)}")

    @staticmethod
    def compiles(posts):
        """The bodies of every compile filing among `posts`."""
        return [body for path, body in posts if path == RUN_COMPILE]

    @staticmethod
    def run_routes(posts):
        """Every POST that opens, streams or files a run, among `posts`."""
        return [(path, body) for path, body in posts if path.startswith("/api/v2/runs")]

    def assert_filed_nothing(self, result, posts):
        self.assertEqual(self.run_routes(posts), [],
                         f"no run is opened or filed; {diagnostics(result)}")

    def assert_one_skidl_compile(self, result, posts, capture):
        """Exactly one compile run is filed, format `skidl`, under the agent
        and the project, carrying the script's stderr; no other run is filed.
        Answers its body."""
        filed = self.compiles(posts)
        self.assertEqual(len(filed), 1, f"one compile run is filed; {diagnostics(result)}")
        body = filed[0] or {}
        self.assertEqual({k: body.get(k) for k in ("format", "agentId", "projectKey")},
                         {"format": SKIDL_FORMAT, "agentId": AGENT, "projectKey": PROJECT_KEY},
                         f"a skidl compile run under the agent and the project; {body!r}")
        self.assertIn(capture_text(capture).strip(), str(body.get("errors") or ""),
                      f"the compile run carries the script's stderr whole; {body!r}")
        others = [path for path, _b in self.run_routes(posts)
                  if path not in (RUN_COMPILE, "/api/v2/runs/start")]
        self.assertEqual(others, [], f"nothing but the compile run is filed; {diagnostics(result)}")
        return body


class AnErcOutcomeIsReadFromItsSummaryTest(_CheckOnAProject):
    """One declared script per case, each replaying one capture with the exit
    SKiDL gave it; a passing case also files nothing, though `--agent` names
    who would file it."""

    def test_one_error_and_seventeen_warnings_exiting_zero_fails_the_check(self):
        stub, _script = self.one_script(ONE_ERROR, 0)
        result, _posts = self.check(stub)
        self.assert_failed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 1, 17)

    def test_zero_errors_and_three_warnings_passes_the_check_and_files_nothing(self):
        stub, _script = self.one_script(WARNINGS_ONLY, 0)
        result, posts = self.check(stub)
        self.assert_passed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 0, 3)
        self.assert_filed_nothing(result, posts)

    def test_no_errors_or_warnings_found_passes_with_zero_of_each_and_files_nothing(self):
        stub, _script = self.one_script(CLEAN, 0)
        result, posts = self.check(stub)
        self.assert_passed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 0, 0)
        self.assert_filed_nothing(result, posts)

    def test_a_bad_pin_name_exiting_one_fails_with_no_summary_counts(self):
        stub, _script = self.one_script(BAD_PIN, 1)
        result, _posts = self.check(stub)
        self.assert_failed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 1, None, None)

    def test_exiting_zero_with_no_erc_summary_fails_naming_the_missing_summary(self):
        stub, _script = self.one_script(NO_SUMMARY, 0)
        result, _posts = self.check(stub)
        self.assert_failed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, None, None)
        words = json.dumps(self.the_envelope(result)).replace("`", "").lower()
        self.assertIn("summary", words,
                      f"the envelope names the missing ERC summary; {diagnostics(result)}")


class AScriptThatRunsErcMoreThanOnceTest(_CheckOnAProject):
    """One declared script that runs ERC more than once, so its stderr holds
    one ERC summary per run, in turn (each capture written after the one
    before, exit 0): the script fails when any count line states errors, its
    counts are the sums of its count lines, and the `No errors or warnings`
    line counts as 0 and 0 only when no count line is present."""

    def erc_in_turn(self, *captures):
        """The copy declaring `BOARD_SCRIPT` and a stub replaying `captures`
        one after the other, exit 0: `(stub, the replayed capture)`."""
        texts = [capture_text(capture) for capture in captures]
        joined = Path(self.tools, "erc-in-turn.txt")
        joined.write_text("".join(t if t.endswith("\n") else t + "\n" for t in texts),
                          encoding="utf-8")
        stub, _script = self.one_script(joined, 0)
        return stub, joined

    def test_an_error_summary_followed_by_a_clean_summary_fails_the_check(self):
        stub, joined = self.erc_in_turn(ONE_ERROR, CLEAN)
        result, posts = self.check(stub)
        self.assert_failed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 1, 17)
        self.assert_one_skidl_compile(result, posts, joined)

    def test_an_error_summary_followed_by_a_zero_error_summary_fails_summing_both(self):
        stub, joined = self.erc_in_turn(ONE_ERROR, WARNINGS_ONLY)
        result, posts = self.check(stub)
        self.assert_failed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 1, 20)
        self.assert_one_skidl_compile(result, posts, joined)

    def test_two_zero_error_summaries_pass_summing_their_warnings_and_file_nothing(self):
        stub, _joined = self.erc_in_turn(WARNINGS_ONLY, WARNINGS_ONLY)
        result, posts = self.check(stub)
        self.assert_passed(result)
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 0, 6)
        self.assert_filed_nothing(result, posts)


class AFailingErcIsFiledAsASkidlCompileRunTest(_CheckOnAProject):
    """With `--agent`, each failing case files one `skidl` compile run
    carrying its stderr; without it, nothing is filed and the envelope states
    the same outcome."""

    def test_one_error_files_one_skidl_compile_run_carrying_its_stderr(self):
        stub, _script = self.one_script(ONE_ERROR, 0)
        result, posts = self.check(stub)
        self.assert_failed(result)
        self.assert_one_skidl_compile(result, posts, ONE_ERROR)

    def test_a_bad_pin_name_files_one_skidl_compile_run_carrying_its_traceback(self):
        stub, _script = self.one_script(BAD_PIN, 1)
        result, posts = self.check(stub)
        self.assert_failed(result)
        body = self.assert_one_skidl_compile(result, posts, BAD_PIN)
        self.assertIn("TypeError: unsupported operand type(s) for +=: 'NoneType' and 'Net'",
                      str(body.get("errors") or ""), f"the traceback is carried; {body!r}")

    def test_a_missing_summary_files_one_skidl_compile_run_carrying_its_stderr(self):
        stub, _script = self.one_script(NO_SUMMARY, 0)
        result, posts = self.check(stub)
        self.assert_failed(result)
        self.assert_one_skidl_compile(result, posts, NO_SUMMARY)

    def test_without_agent_nothing_is_filed_and_the_envelope_states_the_same(self):
        stub, script = self.one_script(ONE_ERROR, 0)
        with_agent, _posts = self.check(stub)
        without_agent, posts = self.check(stub, agent="")
        self.assert_failed(without_agent)
        self.assert_filed_nothing(without_agent, posts)
        ran = [SkidlStubInterpreter.scripts_named(c) for c in stub.script_calls()]
        self.assertEqual(ran, [[script], [script]],
                         f"the script ran on both drives; {diagnostics(without_agent)}")
        mine, theirs = self.the_envelope(with_agent), self.the_envelope(without_agent)
        self.assertEqual(
            (without_agent.returncode, theirs.get("ok"), theirs.get("erc")),
            (with_agent.returncode, mine.get("ok"), mine.get("erc")),
            f"the envelope states the same outcome without --agent; "
            f"with: {diagnostics(with_agent)} without: {diagnostics(without_agent)}")


class EveryDeclaredScriptRunsTest(_CheckOnAProject):
    """Two declared scripts: the first ends with an ERC error, the second
    clean. Both run, in declared order; only the first is filed."""

    def setUp(self):
        super().setUp()
        self.first = self.script(BOARD_SCRIPT)
        self.second = self.script(SECOND_SCRIPT)
        self.declare_skidl(BOARD_SCRIPT, SECOND_SCRIPT)
        self.interpreter = self.stub({self.first: (ONE_ERROR, 0), self.second: (CLEAN, 0)})
        self.result, self.posts = self.check(self.interpreter)

    def test_both_scripts_run_in_declared_order_after_the_first_fails(self):
        ran = [SkidlStubInterpreter.scripts_named(c) for c in self.interpreter.script_calls()]
        self.assertEqual(ran, [[self.first], [self.second]],
                         f"each script runs once, in declared order; {diagnostics(self.result)}")

    def test_only_the_failing_first_script_is_filed(self):
        body = self.assert_one_skidl_compile(self.result, self.posts, ONE_ERROR)
        self.assertNotIn(CLEAN_SUMMARY, str(body.get("errors") or ""),
                         f"the passing second script is not filed; {body!r}")

    def test_the_envelope_lists_both_scripts_and_fails(self):
        self.assert_failed(self.result)
        erc = self.the_erc(self.result)
        self.assertEqual(len(erc), 2, f"one entry per declared script; {diagnostics(self.result)}")
        self.assert_erc_entry(self.result, erc[0], BOARD_SCRIPT, 0, 1, 17)
        self.assert_erc_entry(self.result, erc[1], SECOND_SCRIPT, 0, 0, 0)


class TheScriptRunsHeadlessInItsOwnDirectoryTest(_CheckOnAProject):
    """The client is handed a display, a Qt platform and a KiCad symbol
    directory; the script sees its own directory, no display, Qt offscreen,
    and the caller's symbol directory."""

    def setUp(self):
        super().setUp()
        self.interpreter, self.board_script = self.one_script(CLEAN, 0)
        env = self.project.env(DISPLAY=CLIENT_DISPLAY, WAYLAND_DISPLAY=CLIENT_WAYLAND_DISPLAY,
                               QT_QPA_PLATFORM=CLIENT_QT_PLATFORM,
                               KICAD8_SYMBOL_DIR=CALLER_SYMBOL_DIR)
        self.result, _posts = self.check(self.interpreter, env=env)

    def the_one_run(self):
        calls = self.interpreter.script_calls()
        self.assertEqual(len(calls), 1, f"the script runs once; {diagnostics(self.result)}")
        return calls[0]

    def test_the_script_runs_as_the_interpreter_given_the_script(self):
        call = self.the_one_run()
        self.assertEqual(real_dir(os.path.join(call["cwd"], call["argv"][0])),
                         real_dir(self.interpreter.path),
                         f"the script runs in the interpreter given; {call!r}")
        self.assertEqual(SkidlStubInterpreter.scripts_named(call), [self.board_script],
                         f"the interpreter is given the script and nothing else; {call!r}")

    def test_the_script_runs_in_its_own_directory(self):
        call = self.the_one_run()
        self.assertEqual(real_dir(call["cwd"]), os.path.dirname(self.board_script),
                         f"the working directory is the script's own; {call!r}")

    def test_the_script_runs_headless(self):
        call = self.the_one_run()
        self.assertEqual(
            ({k: call["env"][k] for k in ("QT_QPA_PLATFORM",)},
             {k: call["set"][k] for k in ("DISPLAY", "WAYLAND_DISPLAY")}),
            ({"QT_QPA_PLATFORM": "offscreen"}, {"DISPLAY": False, "WAYLAND_DISPLAY": False}),
            f"Qt is offscreen and no display is set; {call!r}")

    def test_a_variable_the_caller_set_reaches_the_script(self):
        call = self.the_one_run()
        self.assertEqual(call["env"]["KICAD8_SYMBOL_DIR"], CALLER_SYMBOL_DIR,
                         f"the caller's KICAD8_SYMBOL_DIR reaches the script; {call!r}")


class ACheckWithoutTheNetlistTraitIsRefusedTest(_CheckOnAProject):
    """A copy that maps no `netlist`: an explicit `check` has nothing to run
    and is refused, naming `[eda.traits] netlist`, before any POST."""

    def assert_refused_naming_the_netlist_trait(self, result, posts, stub):
        where = diagnostics(result)
        axi = self.the_envelope(result)
        self.assertEqual(axi.get("verb"), VERB, where)
        self.assertIs(axi.get("ok"), False, f"a check with no netlist is refused; {where}")
        self.assertNotEqual(result.returncode, 0, where)
        self.assertIn("[eda.traits] netlist", said(axi).replace("`", ""),
                      f"the refusal names [eda.traits] netlist; {where}")
        self.assertEqual(posts, [], f"refused before any POST; {where}")
        self.assertEqual(stub.script_calls(), [], f"no script is run; {where}")
        coded = [w for w in axi.get("warnings") or []
                 if isinstance(w, dict) and w.get("code") == COMPILED_NOTHING]
        self.assertEqual(coded, [], f"eda no longer says it compiled nothing; {where}")

    def test_a_project_with_no_eda_table_is_refused_naming_the_netlist_trait(self):
        stub = self.stub({})
        result, posts = self.check(stub)
        self.assert_refused_naming_the_netlist_trait(result, posts, stub)

    def test_a_project_declaring_only_its_interpreter_is_refused_naming_the_netlist_trait(self):
        stub = self.stub({}, path=self.project.path(DECLARED_PYTHON))
        self.project.declare(f'[eda]\npython = "{DECLARED_PYTHON}"\n')
        result, posts = self.check()
        self.assert_refused_naming_the_netlist_trait(result, posts, stub)

    def test_without_agent_it_is_refused_the_same_way(self):
        stub = self.stub({})
        result, posts = self.check(stub, agent="")
        self.assert_refused_naming_the_netlist_trait(result, posts, stub)


class TheCheckNeedsNoPytestTest(_CheckOnAProject):
    """An interpreter that answers the pytest probe "no pytest" runs the
    check, given as `--python` or declared as `[eda] python`."""

    def test_an_interpreter_without_pytest_given_as_python_runs_the_check(self):
        stub, script = self.one_script(CLEAN, 0)
        result, _posts = self.check(stub)
        self.assert_passed(result)
        self.assertEqual(stub.probe_calls(), [], f"pytest is never probed; {diagnostics(result)}")
        self.assertEqual([SkidlStubInterpreter.scripts_named(c) for c in stub.script_calls()],
                         [[script]], f"the script ran; {diagnostics(result)}")

    def test_the_declared_eda_python_without_pytest_runs_the_check(self):
        script = self.script(BOARD_SCRIPT)
        stub = self.stub({script: (WARNINGS_ONLY, 0)}, path=self.project.path(DECLARED_PYTHON))
        self.project.declare(f'[eda]\npython = "{DECLARED_PYTHON}"\n\n'
                             + skidl_tables(BOARD_SCRIPT))
        result, _posts = self.check()
        self.assert_passed(result)
        self.assertEqual(stub.probe_calls(), [], f"pytest is never probed; {diagnostics(result)}")
        self.assertEqual([SkidlStubInterpreter.scripts_named(c) for c in stub.script_calls()],
                         [[script]], f"the declared interpreter ran the script; {diagnostics(result)}")
        erc = self.the_erc(result)
        self.assertEqual(len(erc), 1, f"one entry per declared script; {diagnostics(result)}")
        self.assert_erc_entry(result, erc[0], BOARD_SCRIPT, 0, 0, 3)


class TheCheckVerbsFlagsAndHelpTest(_CheckOnAProject):
    """`check` takes the fleet's check flags, and its help is eda's own."""

    def help_text(self):
        result = self.project.drive(VERB, "--help", agent="", project_dir=False)
        self.assertEqual(result.returncode, 0, f"check --help answers; {diagnostics(result)}")
        return result, " ".join(result.stdout.split())

    def test_check_takes_agent_cycle_project_dir_and_python(self):
        result, text = self.help_text()
        for flag in ("--agent", "--cycle", "--project-dir", "--python"):
            self.assertIn(flag, text, f"check takes {flag}; {diagnostics(result)}")

    def test_check_help_names_no_lint_and_no_pytest_requirement(self):
        result, text = self.help_text()
        self.assertNotIn("lint", text.lower(), f"eda has no lint step; {diagnostics(result)}")
        self.assertNotIn("must import pytest", text,
                         f"the check's interpreter needs no pytest; {diagnostics(result)}")

    def test_the_check_envelope_help_names_no_lint(self):
        stub, _script = self.one_script(CLEAN, 0)
        result, _posts = self.check(stub)
        steps = self.the_envelope(result).get("help")
        self.assertTrue(steps, f"the envelope carries help steps; {diagnostics(result)}")
        steps = [steps] if isinstance(steps, str) else steps
        self.assertEqual([s for s in steps if "lint" in str(s).lower()], [],
                         f"the help names no lint step; {diagnostics(result)}")


del _CheckOnAProject


if __name__ == "__main__":
    unittest.main()
