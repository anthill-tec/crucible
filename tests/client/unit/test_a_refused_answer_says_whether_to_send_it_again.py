"""A refused answer says whether to send the same call again, as it is: the
field `resend` beside `error`, on every client.

The feature: a caller that got `ok: false` must know whether sending the
same call again helps (`yes`), harms nothing because nothing arrived or was
kept, is useless (`no`) because the call was wrong or refused, or may store
it twice (`check`) because the call was sent and its answer was lost. The
word comes from what happened at the transport and the status, never from
the words of `error`, which stay as they are, as do the exit codes and the
plain line on stderr. An accepted answer carries no `resend`, and no other
field is new.

| What happened | `resend` |
| --- | --- |
| a wrong call (exit 2) | `no` |
| refused by the client before anything was sent | `no` |
| the board answered 4xx | `no` |
| the board was never reached: refused connection, unknown host, connect timed out | `yes` |
| the board answered 503, busy | `yes` |
| a write sent and no answer came, or part of one: read timed out, cut, no JSON, any other 5xx | `check` |
| a read that failed for want of an answer | `yes` |

Each client's real `main()` runs in process; its transport is
`tests/client/resend_faults.py`'s `FaultyTransport`, which fails every
request the same way, and the word owed is worked out from the requests it
saw (`expected_resend`). No socket is opened. The same table on real
sockets and a real board is the fleet integration module of the same name.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_a_refused_answer_says_whether_to_send_it_again
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from tests.client.fleet_client_table import project_dir_variable
from tests.client.project_create_harness import CLIENT_SCRIPTS
from tests.client.resend_faults import (
    BUSY_BODY,
    REFUSAL_BODY,
    RESEND_WORDS,
    UNIT_FAULTS,
    FaultyTransport,
    answered_with,
    expected_resend,
)
from tests.client.session_report_board import (
    AGENT,
    ScriptedSessionBoard,
    drive,
    human_lines,
    write_project,
)
from tests.client.stand_in_dispatcher import write_junit

ORCHESTRATOR = "resend-orchestrator"

QUOTA = ["quota", "--agent", ORCHESTRATOR, "--provider", "anthropic", "--plan", "max",
         "--window", "week", "--used-percent", "37.5", "--resets-at", "1798761600000"]

#: One call of each kind, `{kind: argv}`; `{reports}` is a folder holding a
#: report. `test` runs a toolchain, so it is driven on real sockets only.
KINDS = {
    "a session verb": ["session-state", "--agent", AGENT, "--state", "working"],
    "quota": QUOTA,
    "orchestrator-event": ["orchestrator-event", "--agent", ORCHESTRATOR, "--type", "note",
                           "--text", "resend"],
    "auto-ingest": ["auto-ingest", "--agent", AGENT, "--reports", "{reports}"],
    "a plan verb": ["cycle-activate", "7", "--agent", ORCHESTRATOR],
    "a queue verb": ["cr-plan", "--cr", "WALK-1", "--release", "9.1.0", "--wave", "1",
                     "--title", "resend", "--agent", ORCHESTRATOR],
    "a read": ["history"],
}

_BASE = frozenset({"verb", "ok", "tier", "events", "error", "help", "context", "warnings"})

#: The keys each kind's refusal carried before `resend` (read through all
#: seven clients and every fault of `UNIT_FAULTS`): AC5 allows `resend` and
#: nothing else beside them.
TODAY_KEYS = {
    "a session verb": (_BASE,),
    "quota": (_BASE,),
    "orchestrator-event": (_BASE,),
    "auto-ingest": (_BASE, _BASE | {"run"}, _BASE | {"run", "verdict"}),
    "a plan verb": (_BASE, (_BASE - {"error"}) | {"cycle"}),
    "a queue verb": (_BASE, _BASE | {"converged", "requiredRole", "totalCount"}),
    "a read": (_BASE,),
}


class ARefusedAnswerSaysWhetherToSendItAgainTest(unittest.TestCase):

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="resend-unit-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        write_project(self.tmpdir)
        self.reports = str(write_junit(Path(self.tmpdir) / "reports",
                                       [("a_test_passes", "pass")]))

    def argv(self, kind):
        return [self.reports if word == "{reports}" else word for word in KINDS[kind]]

    def run_on(self, stack, argv, board, env=None, project_dir=None):
        return drive(CLIENT_SCRIPTS[stack], project_dir or self.tmpdir, argv, board, env=env,
                     project_dir_variable=project_dir_variable(stack))

    def assert_refused_with(self, run, word):
        self.assertIsNot(run.axi.get("ok"), True, run.where())
        self.assertIn(word, RESEND_WORDS)
        self.assertEqual(run.axi.get("resend"), word, run.where())

    # -- the table, row by row ---------------------------------------------

    def test_a_refusal_at_the_transport_says_what_the_table_rules_for_it(self):
        for stack in CLIENT_SCRIPTS:
            for kind in KINDS:
                for fault in UNIT_FAULTS:
                    with self.subTest(client=stack, kind=kind, fault=fault):
                        transport = FaultyTransport(fault)
                        run = self.run_on(stack, self.argv(kind), transport)
                        self.assertNotEqual(transport.requests, [], run.where())
                        self.assert_refused_with(run, expected_resend(transport.attempts()))

    def test_a_write_sent_whose_answer_was_lost_says_check(self):
        # The rows where the call may have been stored: the one call of a
        # session verb, `quota`, `orchestrator-event` and a queue verb is a write.
        lost = ("a read that timed out", "a connection cut with no answer",
                "a connection reset", "an answer cut short", "an answer that is no JSON",
                "a 500", "a 502")
        for stack in CLIENT_SCRIPTS:
            for kind in ("a session verb", "quota", "orchestrator-event", "a queue verb"):
                for fault in lost:
                    with self.subTest(client=stack, kind=kind, fault=fault):
                        transport = FaultyTransport(fault)
                        run = self.run_on(stack, self.argv(kind), transport)
                        self.assertIn("POST", [r["method"] for r in transport.requests],
                                      run.where())
                        self.assert_refused_with(run, "check")

    def test_a_read_that_failed_for_want_of_an_answer_says_yes(self):
        for stack in CLIENT_SCRIPTS:
            for fault in ("a read that timed out", "a connection cut with no answer",
                          "an answer cut short", "an answer that is no JSON", "a 500"):
                with self.subTest(client=stack, fault=fault):
                    transport = FaultyTransport(fault)
                    run = self.run_on(stack, self.argv("a read"), transport)
                    self.assertEqual({r["method"] for r in transport.requests}, {"GET"},
                                     run.where())
                    self.assert_refused_with(run, "yes")

    def test_a_board_never_reached_or_busy_says_yes_and_a_4xx_says_no(self):
        for stack in CLIENT_SCRIPTS:
            for kind in KINDS:
                for fault, word in (("a refused connection", "yes"), ("an unknown host", "yes"),
                                    ("a connect that timed out", "yes"),
                                    ("a busy board (503)", "yes"), ("a 400", "no"),
                                    ("a 404", "no"), ("a 409", "no")):
                    with self.subTest(client=stack, kind=kind, fault=fault):
                        run = self.run_on(stack, self.argv(kind), FaultyTransport(fault))
                        self.assert_refused_with(run, word)

    # -- the word comes from the transport, never from `error` -------------

    def test_the_word_comes_from_the_status_never_from_the_words_of_error(self):
        # A 4xx that says it was busy, and a 503 that says the call was wrong.
        says_busy = {"ok": False, "error": BUSY_BODY["error"] + "; connection failed"}
        says_wrong = {"ok": False, "error": REFUSAL_BODY["error"] + ": a field is missing"}
        for stack in CLIENT_SCRIPTS:
            for kind in ("a session verb", "orchestrator-event", "a read"):
                with self.subTest(client=stack, kind=kind, answer="409 that says busy"):
                    run = self.run_on(stack, self.argv(kind),
                                      FaultyTransport(answered_with(409, says_busy)))
                    self.assert_refused_with(run, "no")
                with self.subTest(client=stack, kind=kind, answer="503 that says wrong"):
                    run = self.run_on(stack, self.argv(kind),
                                      FaultyTransport(answered_with(503, says_wrong)))
                    self.assert_refused_with(run, "yes")

    # -- refused before anything was sent ------------------------------------

    def test_a_wrong_call_says_no_and_sends_nothing(self):
        for stack in CLIENT_SCRIPTS:
            calls = {kind: [*self.argv(kind), "--no-such-option"] for kind in KINDS}
            calls["an unknown command"] = ["no-such-command"]
            calls["a required option left out"] = ["session-state", "--agent", AGENT]
            for name, argv in calls.items():
                with self.subTest(client=stack, call=name):
                    transport = FaultyTransport("a refused connection")
                    run = self.run_on(stack, argv, transport)
                    self.assertEqual(run.code, 2, run.where())
                    self.assertEqual(transport.requests, [], run.where())
                    self.assert_refused_with(run, "no")

    def test_a_folder_with_no_report_or_one_that_cannot_be_read_says_no(self):
        empty = Path(self.tmpdir) / "empty-reports"
        empty.mkdir()
        broken = Path(self.tmpdir) / "broken-reports"
        broken.mkdir()
        (broken / "TEST-cut.xml").write_text('<testsuite name="cut" tests="1"><testcase',
                                             encoding="utf-8")
        for stack in CLIENT_SCRIPTS:
            for name, folder in (("no report", empty), ("a report cut short", broken)):
                with self.subTest(client=stack, folder=name):
                    # The board would take it: only the client can refuse.
                    run = self.run_on(stack, ["auto-ingest", "--agent", AGENT,
                                              "--reports", str(folder)],
                                      ScriptedSessionBoard())
                    self.assertEqual(run.code, 1, run.where())
                    self.assertNotIn("POST", [r["method"] for r in run.board.requests],
                                     run.where())
                    self.assert_refused_with(run, "no")

    def test_a_call_with_no_project_says_no(self):
        bare = Path(self.tmpdir) / "no-project"
        bare.mkdir()
        (bare / "crucible.toml").write_text((Path(self.tmpdir) / "crucible.toml")
                                            .read_text(encoding="utf-8"), encoding="utf-8")
        for stack in CLIENT_SCRIPTS:
            for kind in ("a session verb", "orchestrator-event"):
                with self.subTest(client=stack, kind=kind):
                    board = ScriptedSessionBoard()
                    run = self.run_on(stack, self.argv(kind), board, project_dir=bare)
                    self.assertEqual([r for r in board.requests if r["method"] == "POST"], [],
                                     run.where())
                    self.assert_refused_with(run, "no")

    # -- accepted answers, and the form of the envelope ----------------------

    def test_an_accepted_answer_carries_no_resend(self):
        calls = (["register", "--agent", AGENT, "--role", "RED"],
                 ["session-start", "--agent", AGENT, "--role", "RED"],
                 KINDS["a session verb"],
                 ["session-end", "--agent", AGENT, "--end-state", "done"],
                 ["unregister", "--agent", AGENT],
                 [])
        for stack in CLIENT_SCRIPTS:
            for argv in calls:
                with self.subTest(client=stack, call=" ".join(argv) or "(home view)"):
                    run = self.run_on(stack, argv, ScriptedSessionBoard())
                    self.assertIs(run.axi.get("ok"), True, run.where())
                    self.assertNotIn("resend", run.axi, run.where())

    def test_a_refusal_adds_resend_and_no_other_field(self):
        for stack in CLIENT_SCRIPTS:
            for kind in KINDS:
                for fault in ("a refused connection", "a busy board (503)", "a 409",
                              "a connection cut with no answer", "an answer that is no JSON"):
                    with self.subTest(client=stack, kind=kind, fault=fault):
                        run = self.run_on(stack, self.argv(kind), FaultyTransport(fault))
                        self.assertIn("resend", run.axi, run.where())
                        self.assertIn(frozenset(run.axi) - {"resend"}, TODAY_KEYS[kind],
                                      run.where())

    def test_the_plain_line_on_stderr_stays_as_it_is(self):
        for stack in CLIENT_SCRIPTS:
            for kind in KINDS:
                with self.subTest(client=stack, kind=kind):
                    run = self.run_on(stack, self.argv(kind), FaultyTransport("a 409"))
                    self.assertEqual(run.axi.get("resend"), "no", run.where())
                    self.assertEqual([line for line in human_lines(run.err) if "resend" in line],
                                     [], run.where())

    def test_the_json_format_carries_resend_too(self):
        # The verbs that take `--format json`: a read refused, and a wrong call.
        notes = ["release-notes", "--release", "9.1.0", "--format", "json"]
        calls = (("a read never reached", notes, "a refused connection", "yes"),
                 ("a read refused", notes, "a 409", "no"),
                 ("a read whose answer was lost", notes, "a read that timed out", "yes"),
                 ("a wrong call", ["queue", "--format", "json", "--no-such-option"],
                  "a refused connection", "no"))
        for stack in CLIENT_SCRIPTS:
            for name, argv, fault, word in calls:
                with self.subTest(client=stack, call=name):
                    run = self.run_on(stack, argv, FaultyTransport(fault))
                    lines = [line for line in run.out.splitlines() if line.startswith("{")]
                    self.assertEqual(len(lines), 1, run.where())
                    answer = json.loads(lines[0])
                    self.assertIs(answer.get("ok"), False, run.where())
                    self.assertEqual(answer.get("resend"), word, run.where())


if __name__ == "__main__":
    unittest.main()
