"""A coverage run's envelope names its least covered files.

The shared run emitter, `emit_run_axi`, states a run's kept coverage in the
envelope's `coverage` block when its caller asks (`coverage=True`). The block
keeps its percent keys, `lines` and `functions`. When the board's ingest
answer also carries the run's files (an integer `run.coverageFileCount` and a
list `run.coverageFiles`), the block gains, in order:

  * `event`: the answer's top-level `event`, the run that kept this coverage;
  * `fileCount`: the answer's `coverageFileCount`;
  * `moreFiles`: the files the block does not list, never below 0;
  * `files`: one row per answered file, in the answer's order. A row's keys,
    in order, are `file`, `linesPercent`, `linesCovered`, `linesTotal`,
    `functionsPercent`, `functionsCovered` and `functionsTotal`; `file` is
    the answer's `path`, whole, every figure is the answer's own number, and
    the three function keys are null for a file with no functions axis.

An answer that carries no files, or only half of them, gives the block its
percent keys alone; an answer that kept no coverage gives no block; a caller
that does not ask gets none.

Every stack asks: each client, driven in process the way its run verbs emit
a filed run, states the files in its own envelope -- rust when its run
measured coverage.

The answers and the block they are stated as come from
`tests/client/kept_coverage_answer.py`.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_coverage_runs_envelope_names_its_least_covered_files
"""

import argparse
import contextlib
import io
import os
import shutil
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
    install_project_limits,
)
from tests.client.kept_coverage_answer import (
    EVENT,
    KEPT_COVERAGE,
    KEPT_LINES_ONLY,
    LEAST_COVERED,
    LEAST_COVERED_LINES_ONLY,
    answered_files,
    filed_answer,
    listed_rows,
    stated_block,
)
from tests.client.live_run_harness import load_client, load_toon

BLOCK_KEYS_WITHOUT_FUNCTIONS = ["lines", "event", "fileCount", "moreFiles", "files"]
SEVEN_ROW_KEYS = ["file", "linesPercent", "linesCovered", "linesTotal",
                  "functionsPercent", "functionsCovered", "functionsTotal"]
PERCENT_KEYS_ALONE = {"lines": 61.46, "functions": 42.19}


# ── the emitter, driven as a client's wrapper drives it ─────────────────────

class _RecordingEmit:
    """An emit function standing in for a client's `_emit_axi`: it records
    each envelope it is handed."""

    def __init__(self):
        self.calls = []

    def __call__(self, verb, ok, result_fields, context, warnings):
        self.calls.append({"verb": verb, "ok": ok, "fields": result_fields,
                           "context": context, "warnings": list(warnings)})


class _EmitterCase(unittest.TestCase):
    maxDiff = None
    CONTEXT = {"projectKey": "key-kept-coverage", "agentId": "agent-kept-coverage",
               "wave": None}

    def setUp(self):
        self.core = load_client("_crucible_axi.py")

    def fields(self, resp, **asked):
        """The result fields of the one envelope the emitter emits for `resp`."""
        recorder = _RecordingEmit()
        self.core.emit_run_axi("regression", resp, dict(self.CONTEXT), recorder,
                               fields={}, **asked)
        self.assertEqual(len(recorder.calls), 1,
                         f"one envelope is emitted; got {recorder.calls!r}")
        return recorder.calls[0]["fields"]

    def block(self, resp):
        """The `coverage` block a caller that asks gets for `resp`."""
        fields = self.fields(resp, coverage=True)
        self.assertIn("coverage", fields,
                      f"a kept coverage is stated; fields={fields!r}")
        return fields["coverage"]

    def rows(self, resp):
        """The block's `files` rows for `resp`."""
        block = self.block(resp)
        self.assertIn("files", block,
                      f"an answer that carries the run's files gives the block "
                      f"its `files` rows; block={block!r}")
        rows = block["files"]
        self.assertIsInstance(rows, list, f"block={block!r}")
        return rows

    def row_of(self, resp, name):
        """The one row of `resp`'s block whose `file` is `name`."""
        rows = self.rows(resp)
        found = [row for row in rows if isinstance(row, dict) and row.get("file") == name]
        self.assertEqual(len(found), 1,
                         f"one row names {name!r} as its `file`; rows={rows!r}")
        return found[0]


class TheBlockNamesTheFilesTest(_EmitterCase):
    """An answer with a kept coverage, twelve files counted and ten answered."""

    def test_twelve_files_ten_of_them_answered_state_the_count_two_more_and_ten_rows(self):
        block = self.block(filed_answer())
        self.assertEqual(
            (block.get("lines"), block.get("functions"), block.get("event"),
             block.get("fileCount"), block.get("moreFiles"),
             len(block.get("files") or [])),
            (61.46, 42.19, "evt-kept-coverage-7f3a", 12, 2, 10),
            f"the block states both percents, the run that kept them, its "
            f"twelve files, the two it does not list and ten rows; "
            f"block={block!r}")
        self.assertEqual(block, stated_block(),
                         "the block is the answer's coverage and its files, "
                         "and nothing else")

    def test_the_rows_keep_the_answers_order(self):
        answer = filed_answer()
        answered = [kept["path"] for kept in answer["run"]["coverageFiles"]]
        percents = [kept["lines"]["percent"] for kept in answer["run"]["coverageFiles"]]
        # The answer's order follows neither the names nor the percents, so a
        # block that sorts its rows again cannot reproduce it.
        self.assertNotEqual(answered, sorted(answered))
        self.assertNotEqual(percents, sorted(percents))
        rows = self.rows(answer)
        self.assertEqual([row.get("file") for row in rows], answered,
                         "the rows are the answer's files in the answer's "
                         "order, the board's least covered first")

    def test_a_rows_figures_are_the_answers_own_numbers(self):
        # The board says 7.5 for 3 lines of 41 and 16.667 for 1 function of 6:
        # a block that divides the counts again, or rounds the percent again,
        # states another number.
        row = self.row_of(filed_answer(), "src/ingest/decode.ts")
        self.assertEqual(
            row,
            {"file": "src/ingest/decode.ts", "linesPercent": 7.5,
             "linesCovered": 3, "linesTotal": 41, "functionsPercent": 16.667,
             "functionsCovered": 1, "functionsTotal": 6},
            "a row states the answer's percents and counts as the board gave "
            "them")

    def test_a_rows_file_is_the_answers_path_whole(self):
        path = "/work/project/src/drivers/motor controller, v2.cpp"
        rows = self.rows(filed_answer())
        self.assertEqual(rows[0].get("file") if rows else None, path,
                         f"the first row names the answer's first path whole: "
                         f"its directories, its spaces and its comma; "
                         f"rows={rows[:1]!r}")

    def test_the_event_is_the_answers_top_level_event(self):
        block = self.block(filed_answer(event="evt-another-run-91c2"))
        self.assertEqual(block.get("event"), "evt-another-run-91c2",
                         f"`event` is the id the answer carries at its top "
                         f"level; block={block!r}")

    def test_three_files_of_three_are_all_listed_and_none_remain(self):
        block = self.block(filed_answer(file_count=3, figures=LEAST_COVERED[:3]))
        self.assertEqual(
            (block.get("fileCount"), block.get("moreFiles"),
             len(block.get("files") or [])),
            (3, 0, 3),
            f"a run of three files, all three answered, lists the three and "
            f"states no more; block={block!r}")
        self.assertEqual(block.get("files"), listed_rows(LEAST_COVERED[:3]))

    def test_more_files_is_never_below_zero(self):
        # A count smaller than the rows answered: the count stays the
        # answer's, and the block never states a negative remainder.
        block = self.block(filed_answer(file_count=2, figures=LEAST_COVERED[:3]))
        self.assertEqual(
            (block.get("fileCount"), block.get("moreFiles"),
             len(block.get("files") or [])),
            (2, 0, 3),
            f"`moreFiles` is the count less the rows listed, and 0 when that "
            f"would be negative; block={block!r}")


class AFileWithoutFunctionsTest(_EmitterCase):
    """A file with no functions axis, and a run with none."""

    def test_a_file_with_no_functions_axis_has_null_for_its_three_function_keys(self):
        answer = filed_answer()
        for name in ("src/types.ts", "lib/plain_constants.py"):
            row = self.row_of(answer, name)
            self.assertEqual(
                list(row), SEVEN_ROW_KEYS,
                f"a file with no functions axis still holds the seven keys; "
                f"row={row!r}")
            self.assertEqual(
                [row["functionsPercent"], row["functionsCovered"],
                 row["functionsTotal"]],
                [None, None, None],
                f"{name} has no functions axis: its three function keys are "
                f"null; row={row!r}")
        self.assertEqual(
            {key: self.row_of(answer, "src/types.ts").get(key)
             for key in ("linesPercent", "linesCovered", "linesTotal")},
            {"linesPercent": 11.11, "linesCovered": 1, "linesTotal": 9},
            "its lines figures are still the answer's")

    def test_a_file_with_functions_keeps_them_beside_one_that_has_none(self):
        row = self.row_of(filed_answer(), "app/reports/summary.py")
        self.assertEqual(
            [row.get("functionsPercent"), row.get("functionsCovered"),
             row.get("functionsTotal")],
            [22.22, 2, 9],
            f"a file with a functions axis states it, whatever its "
            f"neighbours hold; row={row!r}")

    def test_a_run_with_no_functions_axis_has_no_functions_key_in_the_block(self):
        block = self.block(filed_answer(coverage=KEPT_LINES_ONLY,
                                        figures=LEAST_COVERED_LINES_ONLY))
        self.assertEqual(list(block), BLOCK_KEYS_WITHOUT_FUNCTIONS,
                         f"a run with no functions axis states no `functions` "
                         f"percent, and still names its files; block={block!r}")
        self.assertEqual(block, stated_block(coverage=KEPT_LINES_ONLY,
                                             figures=LEAST_COVERED_LINES_ONLY))

    def test_a_run_with_no_functions_axis_has_null_function_keys_on_every_row(self):
        rows = self.rows(filed_answer(coverage=KEPT_LINES_ONLY,
                                      figures=LEAST_COVERED_LINES_ONLY))
        self.assertEqual([list(row) for row in rows], [SEVEN_ROW_KEYS] * 10,
                         f"every row still holds the seven keys; rows={rows!r}")
        self.assertEqual(
            [[row["functionsPercent"], row["functionsCovered"], row["functionsTotal"]]
             for row in rows],
            [[None, None, None]] * 10,
            f"no file of the run has a functions axis: each row's three "
            f"function keys are null; rows={rows!r}")
        self.assertEqual(rows, listed_rows(LEAST_COVERED_LINES_ONLY))


class AnAnswerWithoutFilesTest(_EmitterCase):
    """An answer that carries no files, half of them, or no coverage at all:
    the block is what it was before a board answered files."""

    def kept_only(self, **run_keys):
        """A green answer that kept its coverage, with `run_keys` beside it in
        the `run` block and no other word of the run's files."""
        return {"ok": True, "changed": True, "event": EVENT,
                "run": {"passed": 7, "failed": 0, "pending": 0, "total": 7,
                        "files": 3, "coverage": KEPT_COVERAGE, **run_keys}}

    def assert_percent_keys_alone(self, resp, why):
        block = self.block(resp)
        self.assertEqual(block, PERCENT_KEYS_ALONE, f"{why}; block={block!r}")
        self.assertEqual(list(block), ["lines", "functions"], f"{why}; block={block!r}")

    def test_a_kept_coverage_with_no_file_keys_states_its_percent_keys_alone(self):
        self.assert_percent_keys_alone(
            self.kept_only(),
            "a board that answers no files gives the block its two percents "
            "and no `event`, no count and no rows")

    def test_an_answer_that_kept_no_coverage_states_no_block(self):
        fields = self.fields({"ok": True, "changed": True, "event": EVENT,
                              "run": {"passed": 6, "failed": 1, "pending": 0,
                                      "total": 7, "files": 3}},
                             coverage=True)
        self.assertNotIn("coverage", fields,
                         f"the board kept no coverage, so the envelope states "
                         f"none; fields={fields!r}")

    def test_a_file_count_with_no_file_list_states_the_percent_keys_alone(self):
        self.assert_percent_keys_alone(
            self.kept_only(coverageFileCount=12),
            "a count with no list is not the run's files")

    def test_a_file_list_with_no_file_count_states_the_percent_keys_alone(self):
        self.assert_percent_keys_alone(
            self.kept_only(coverageFiles=answered_files()),
            "a list with no count is not the run's files")

    def test_a_file_count_that_is_not_an_integer_states_the_percent_keys_alone(self):
        for count in ("12", 12.5, None, True):
            self.assert_percent_keys_alone(
                self.kept_only(coverageFileCount=count,
                               coverageFiles=answered_files()),
                f"a count of {count!r} is not an integer")

    def test_a_file_list_that_is_not_a_list_states_the_percent_keys_alone(self):
        for files in ({"0": answered_files()[0]}, "src/types.ts", None):
            self.assert_percent_keys_alone(
                self.kept_only(coverageFileCount=12, coverageFiles=files),
                f"files answered as {type(files).__name__} are not a list")

    def test_a_caller_that_does_not_ask_gets_no_block(self):
        answer = filed_answer()
        for asked in ({"coverage": False}, {}):
            fields = self.fields(answer, **asked)
            self.assertNotIn("coverage", fields,
                             f"a caller asking {asked!r} gets no block, "
                             f"whatever the answer carries; fields={fields!r}")


# ── every stack's run envelope states the files ─────────────────────────────

class _Relay:
    """A stream relay that relayed nothing."""

    def finish(self, _deadline):
        return 0, True


class EveryStacksRunEnvelopeStatesTheKeptFilesTest(unittest.TestCase):
    """Each client, in process, emits a filed run's envelope the way its run
    verbs do, against a board answer that kept the run's coverage file by
    file: the envelope on stdout carries the `coverage` block with the
    answer's files. Nothing is spawned and no board is contacted."""

    maxDiff = None
    AGENT = "agent-kept-coverage"

    def setUp(self):
        self.project = tempfile.mkdtemp(prefix="kept-coverage-envelope-")
        self.addCleanup(shutil.rmtree, self.project, ignore_errors=True)
        Path(self.project, ".env").write_text(
            "CRUCIBLE_PROJECT_KEY=key-kept-coverage\n", encoding="utf-8")
        install_project_limits(self.project)
        declare_and_require_board(self.project, _UNREACHABLE_CRUCIBLE_URL,
                                  "the kept-coverage envelope fixture")
        self.toon = load_toon()

    def envelope(self, drive):
        """The `axi` object `drive()` printed on stdout."""
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            drive()
        decoded = self.toon.decode(out.getvalue())
        self.assertIn("axi", decoded,
                      f"one envelope on stdout; stdout={out.getvalue()!r} "
                      f"stderr={err.getvalue()[-600:]!r}")
        return decoded["axi"]

    def assert_states_the_files(self, axi, stack):
        self.assertEqual(
            axi.get("coverage"), stated_block(),
            f"{stack}: the run's envelope states the kept coverage and its "
            f"files; envelope={axi!r}")

    def test_the_ingest_wrapper_of_bun_python_maven_and_arduino_states_the_files(self):
        wrappers = {"bun": "_emit_ingest_axi", "python": "_emit_ingest_axi",
                    "mvn": "_emit_run_axi", "arduino": "_emit_run_axi"}
        for stack, wrapper in wrappers.items():
            with self.subTest(stack=stack):
                client = load_client(f"{stack}-crucible.py")
                emit = getattr(client, wrapper)
                axi = self.envelope(lambda emit=emit: emit(
                    "regression", filed_answer(), self.project, self.AGENT))
                self.assert_states_the_files(axi, stack)

    def test_a_rust_run_that_measured_coverage_states_the_files_and_one_that_did_not_none(self):
        rust = load_client("rust-crucible.py")
        rust._resolve_project_dir(self.project)
        measured = rust._streamed_envelope("regression-ingest", self.project,
                                           self.AGENT, coverage=True)
        axi = self.envelope(lambda: measured(filed_answer(), None, [], None, 0))
        self.assert_states_the_files(axi, "rust")
        unmeasured = rust._streamed_envelope("regression", self.project, self.AGENT)
        axi = self.envelope(lambda: unmeasured(filed_answer(), None, [], None, 0))
        self.assertNotIn("coverage", axi,
                         f"a rust run that measured no coverage states none; "
                         f"envelope={axi!r}")

    def test_a_go_test_run_states_the_files_its_close_answered(self):
        go = load_client("go-crucible.py")
        go._resolve_project_dir(self.project)
        core = go._axi()
        args = argparse.Namespace(release=None, run=None, cycle=None, coverage=False,
                                  hermetic=False, log=None,
                                  reports=os.path.join(self.project, "reports"))

        @contextlib.contextmanager
        def unwrapped(cmd, env, **_kwargs):
            yield types.SimpleNamespace(cmd=cmd, env=env)

        with mock.patch.object(go, "_listed_total", return_value=7), \
                mock.patch.object(core, "preflight_cycle_warnings", return_value=[]), \
                mock.patch.object(core, "open_run", return_value=("run-kept-7", [])), \
                mock.patch.object(core, "start_stream_relay",
                                  return_value=(_Relay(), None)), \
                mock.patch.object(core, "hermetic_wrap", unwrapped), \
                mock.patch.object(core, "run_streamed",
                                  return_value=types.SimpleNamespace(
                                      returncode=0, stdout="")), \
                mock.patch.object(core, "close_stream",
                                  return_value=filed_answer()) as close:
            axi = self.envelope(lambda: go._go_test_run(
                "test", args, self.project, self.AGENT, ["."], {}))
        close.assert_called_once()
        self.assertEqual(close.call_args.kwargs.get("run_id"), "run-kept-7")
        self.assert_states_the_files(axi, "go")


if __name__ == "__main__":
    unittest.main()
