"""The one run emitter, `emit_run_axi` (`clients/_crucible_run.py`, re-exported
by the core every client loads), builds the run envelope the clients' own
emitters built: the run's five figures, the verb's help, the caller's and the
answer's warnings, the caller's verdict and fields, and coverage percents only
when asked.

PURE: the emitter is called in process with a recording emit function;
nothing is spawned and nothing reaches a board.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_the_shared_run_emitter_builds_the_run_envelope
"""

import unittest

from tests.client.live_run_harness import load_client

COUNT_KEYS = ("passed", "failed", "pending", "total", "files")


class _RecordingEmit:
    """An emit function standing in for a client's `_emit_axi`: it records
    each envelope it is handed."""

    def __init__(self):
        self.calls = []

    def __call__(self, verb, ok, result_fields, context, warnings):
        self.calls.append({"verb": verb, "ok": ok, "fields": result_fields,
                           "context": context, "warnings": list(warnings)})


class TheSharedRunEmitterBuildsTheRunEnvelopeTest(unittest.TestCase):
    """`emit_run_axi(verb, resp, context, emit_fn, *, ok, help_steps,
    warnings, fields, coverage)` emits through `emit_fn` the envelope the
    four clients' emitters built."""

    CONTEXT = {"projectKey": "key-3", "agentId": "agent-3", "wave": None}

    def setUp(self):
        self.core = load_client("_crucible_axi.py")
        self.assertTrue(callable(getattr(self.core, "emit_run_axi", None)),
                        "the core re-exports the run module's `emit_run_axi`")

    def emit(self, verb, resp, *, ok=None, help_steps=None, warnings=(),
             fields=None, coverage=False):
        recorder = _RecordingEmit()
        self.core.emit_run_axi(verb, resp, dict(self.CONTEXT), recorder, ok=ok,
                               help_steps=help_steps, warnings=list(warnings),
                               fields=dict(fields or {}), coverage=coverage)
        self.assertEqual(len(recorder.calls), 1,
                         f"one envelope is emitted; got {recorder.calls!r}")
        return recorder.calls[0]

    def test_a_filed_run_states_its_five_figures_its_verbs_help_and_both_warnings(self):
        block = {"passed": 3, "failed": 0, "pending": 1, "total": 4, "files": 2}
        caller = {"code": "caller-warning", "detail": "said by the client"}
        board = {"code": "board-warning", "detail": "said by the board"}
        sent = self.emit("test", {"ok": True, "event": "evt-3", "run": block,
                                  "warnings": [board, "not a warning"]},
                         warnings=[caller])
        self.assertEqual(sent["verb"], "test")
        self.assertIs(sent["ok"], True)
        self.assertEqual(sent["fields"],
                         {"run": block,
                          "help": self.core.HELP_STEPS.get("test", ["status"])})
        self.assertEqual(sent["context"], self.CONTEXT)
        self.assertEqual(sent["warnings"], [caller, board],
                         "the caller's warnings, then the answer's own, and "
                         "nothing that is not a warning")

    def test_an_unfiled_run_states_null_figures_beside_the_answers_error(self):
        error = "connection lost: RemoteDisconnected('gone')"
        sent = self.emit("regression", {"ok": False, "error": error})
        self.assertIs(sent["ok"], False)
        self.assertEqual(sent["fields"]["run"], dict.fromkeys(COUNT_KEYS))
        self.assertEqual(sent["fields"]["error"], error)
        self.assertEqual(sent["warnings"], [])

    def test_a_figure_that_is_not_an_integer_is_null(self):
        sent = self.emit("test", {"ok": True, "run": {
            "passed": True, "failed": "1", "pending": 0, "total": 1}})
        self.assertEqual(sent["fields"]["run"],
                         {"passed": None, "failed": None, "pending": 0,
                          "total": 1, "files": None})

    def test_the_callers_verdict_help_and_fields_are_kept(self):
        sent = self.emit(
            "pre-merge-gate",
            {"ok": True, "run": {"passed": 1, "failed": 2, "pending": 0,
                                 "total": 3, "files": 1},
             "error": "two failed"},
            ok=False, help_steps=["fix the two failures"],
            fields={"runId": "run-7", "name": "only_this", "script": "test:unit"})
        self.assertIs(sent["ok"], False, "the caller's verdict overrides the answer's")
        self.assertEqual(sent["fields"]["help"], ["fix the two failures"])
        self.assertEqual(
            {key: sent["fields"][key] for key in ("runId", "name", "script")},
            {"runId": "run-7", "name": "only_this", "script": "test:unit"})

    def test_coverage_states_the_lines_and_functions_percents_only_when_asked(self):
        resp = {"ok": True, "run": {
            "passed": 1, "failed": 0, "pending": 0, "total": 1, "files": 1,
            "coverage": {"lines": {"percent": 81.5}, "functions": {"percent": 60},
                         "branches": {"percent": 10}}}}
        asked = self.emit("regression", resp, coverage=True)
        self.assertEqual(asked["fields"]["coverage"], {"lines": 81.5, "functions": 60})
        self.assertNotIn("coverage", self.emit("regression", resp)["fields"])

    def test_coverage_asked_of_a_run_that_kept_none_states_no_coverage(self):
        sent = self.emit("regression", {"ok": True, "run": {
            "passed": 0, "failed": 1, "pending": 0, "total": 1}}, coverage=True)
        self.assertNotIn("coverage", sent["fields"])


if __name__ == "__main__":
    unittest.main()
