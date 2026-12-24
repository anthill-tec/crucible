"""Every client declares a wave's budget, in US dollars, through
`wave-sequence`: `--budget <dollars>` with or without `--crs`, and
`--withdraw budget` to withdraw it.

- `--budget` is sent as the body's `budget`, a number; a budget of 0 is a
  budget, sent as 0. `--withdraw budget` sends `budget: null`. Neither given,
  no `budget` is sent, and the call is today's.
- With `--crs`, the order rides beside the budget in the one call; without it,
  no `crs` is sent.
- With neither `--crs` nor a budget, the call is refused naming both flags.
- A budget the board would refuse (below 0, not a number, not finite), a
  budget both given and withdrawn, and a `--withdraw` naming anything but
  `budget` are refused before anything is sent, with the usage exit and an
  error naming the flag.
- What the board refuses reaches the envelope with its error, exit 1.

Each client's real `main()` runs in process with its `_post` and `_get`
replaced by recording stubs; no socket is opened.

Invocation:
    .venv/bin/python clients/python-crucible.py test --agent <id> --tests \
        tests.client.unit.test_every_client_declares_a_wave_budget_through_wave_sequence
"""

import contextlib
import io
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

from tests.client import load_client
from tests.client.client_fleet_envelope_census_helpers import install_project_limits
from tests.client.project_create_harness import CLIENT_SCRIPTS, decode_envelope

PROJECT_KEY = "wave-budget-key"
SEQUENCE_PATH = f"/api/v2/projects/{PROJECT_KEY}/queue/sequence"
ORCHESTRATOR = "orchestrator-1"
WAVE = ["wave-sequence", "--release", "1.1.0", "--wave", "13"]

#: The board's answer to an accepted call that carried no order.
ACCEPTED = {"ok": True, "converged": False, "entries": [], "warnings": [],
            "unknownDependencies": []}

#: The board's answer to a budget on a release nobody proposed, as a client's
#: `_post` hands a refusal back.
UNPROPOSED = {
    "ok": False,
    "error": ('HTTP 404: {"ok":false,"error":"release 9.9.9 has no live proposal '
              '— it is not a plannable target","help":["release-propose --label '
              '9.9.9 — the super container must exist before a CR can target it"]}'),
}

#: The environment the envelope's context reads, cleared for every drive.
ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE",
            "CRUCIBLE_PROJECT_KEY", "CRUCIBLE_PROJECT_NAME", "CRUCIBLE_AGENT_ID",
            "AGENT_ID")


class AWaveBudgetIsDeclaredThroughWaveSequenceTest(unittest.TestCase):

    def setUp(self):
        super().setUp()
        self.tmpdir = tempfile.mkdtemp(prefix="wave-budget-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w", encoding="utf-8") as handle:
            handle.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
                         "CRUCIBLE_PROJECT_NAME=wave-budget-project\n")
        install_project_limits(self.tmpdir)
        self.modules = {}

    def module(self, client):
        if client not in self.modules:
            self.modules[client] = load_client(CLIENT_SCRIPTS[client])
        return self.modules[client]

    def drive(self, client, *argv, answer=None):
        """`wave-sequence …` through `client`'s `main()`: `(exit, axi, posts)`,
        `posts` being every `(path, body)` its `_post` received."""
        module = self.module(client)
        out, err = io.StringIO(), io.StringIO()
        code = 0
        argv = ["client", *WAVE, *argv, "--agent", ORCHESTRATOR, "--project-dir", self.tmpdir]
        with mock.patch.object(module, "_post", create=True,
                               return_value=ACCEPTED if answer is None else answer) as post, \
                mock.patch.object(module, "_get", create=True,
                                  return_value={"ok": True, "proposals": [], "totalCount": 0}), \
                mock.patch.object(module, "_patch", create=True, return_value=None), \
                mock.patch.object(sys, "argv", argv), \
                mock.patch.dict(os.environ), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            for key in ENV_KEYS:
                os.environ.pop(key, None)
            try:
                module.main()
            except SystemExit as exc:
                code = exc.code if isinstance(exc.code, int) else (0 if exc.code is None else 1)
        posts = [(call.args[0] if call.args else call.kwargs.get("path"),
                  call.args[1] if len(call.args) > 1 else call.kwargs.get("payload"))
                 for call in post.call_args_list]
        self.last = f"exit={code} stdout={out.getvalue()[-800:]!r} stderr={err.getvalue()[-800:]!r}"
        return code, decode_envelope(out.getvalue()) or {}, posts

    def assert_sent(self, client, argv, expected_body):
        code, axi, posts = self.drive(client, *argv)
        context = f"{client} {argv}: {self.last}"
        self.assertEqual(code, 0, context)
        self.assertEqual(axi.get("verb"), "wave-sequence", context)
        self.assertIs(axi.get("ok"), True, context)
        self.assertEqual(posts, [(SEQUENCE_PATH, expected_body)], context)
        sent = posts[0][1]
        if not isinstance(sent, dict):
            self.fail(f"the body is an object; {context}")
        return axi, sent

    def assert_refused(self, client, argv, *named):
        code, axi, posts = self.drive(client, *argv)
        context = f"{client} {argv}: {self.last}"
        self.assertEqual(posts, [], f"nothing is sent; {context}")
        self.assertEqual(code, 2, context)
        self.assertEqual(axi.get("verb"), "wave-sequence", context)
        self.assertIs(axi.get("ok"), False, context)
        for word in named:
            self.assertIn(word, str(axi.get("error") or ""), context)

    def body(self, **fields):
        return {"release": "1.1.0", "wave": "13", **fields, "agentId": ORCHESTRATOR}

    # ── declaring ─────────────────────────────────────────────────────────

    def test_a_budget_alone_is_sent_as_a_number_with_no_order(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                axi, body = self.assert_sent(client, ["--budget", "12.50"],
                                             self.body(budget=12.5))
                self.assertIn(type(body["budget"]), (int, float), f"{client}: {body!r}")
                self.assertIs(axi.get("converged"), False, f"{client}: {axi!r}")
                self.assertEqual(axi.get("totalCount"), 0, f"{client}: {axi!r}")

    def test_a_budget_beside_crs_rides_with_the_whole_order_in_one_call(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.assert_sent(client, ["--crs", "CR-A,CR-B", "--budget", "40"],
                                 self.body(crs=["CR-A", "CR-B"], budget=40))

    def test_a_budget_of_zero_is_a_budget_sent_as_zero_and_never_a_withdrawal(self):
        for client in CLIENT_SCRIPTS:
            for raw in ("0", "0.00"):
                with self.subTest(client=client, budget=raw):
                    _axi, body = self.assert_sent(client, ["--budget", raw], self.body(budget=0))
                    self.assertIsNotNone(body["budget"], f"{client}: {body!r}")
                    self.assertIn(type(body["budget"]), (int, float), f"{client}: {body!r}")

    def test_withdraw_budget_sends_a_null_budget_with_or_without_crs(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, crs=False):
                self.assert_sent(client, ["--withdraw", "budget"], self.body(budget=None))
            with self.subTest(client=client, crs=True):
                self.assert_sent(client, ["--crs", "CR-A", "--withdraw", "budget"],
                                 self.body(crs=["CR-A"], budget=None))

    def test_a_call_without_a_budget_sends_none_and_leaves_it_as_it_stands(self):
        """A pin: today's call already sends no `budget`. It fails against a
        client that sent `budget: null` by default, which would withdraw every
        budget each time a wave is re-sequenced."""
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.assert_sent(client, ["--crs", "CR-A,CR-B"], self.body(crs=["CR-A", "CR-B"]))

    def test_the_boards_converged_answer_reaches_the_envelope(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                code, axi, posts = self.drive(client, "--budget", "12.5",
                                              answer={**ACCEPTED, "converged": True})
                context = f"{client}: {self.last}"
                self.assertEqual(code, 0, context)
                self.assertEqual(posts, [(SEQUENCE_PATH, self.body(budget=12.5))], context)
                self.assertIs(axi.get("converged"), True, context)

    # ── refusing ──────────────────────────────────────────────────────────

    def test_neither_crs_nor_a_budget_is_refused_naming_both_flags(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                self.assert_refused(client, [], "--crs", "--budget")

    def test_a_budget_the_board_would_refuse_is_refused_naming_the_flag(self):
        bad = ("-1", "-0.01", "lots", "$12", "", "nan", "inf", "-inf", "1e400")
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, budget="12.5"):
                self.assert_sent(client, ["--budget", "12.5"], self.body(budget=12.5))
            for raw in bad:
                with self.subTest(client=client, budget=raw):
                    self.assert_refused(client, ["--budget", raw], "--budget")
                with self.subTest(client=client, budget=raw, crs=True):
                    self.assert_refused(client, ["--crs", "CR-A", "--budget", raw], "--budget")

    def test_a_budget_both_given_and_withdrawn_is_refused_naming_it(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, case="withdrawn"):
                self.assert_sent(client, ["--withdraw", "budget"], self.body(budget=None))
            with self.subTest(client=client, case="both"):
                self.assert_refused(client, ["--budget", "5", "--withdraw", "budget"], "budget")

    def test_withdraw_takes_the_budget_alone(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client, word="budget"):
                self.assert_sent(client, ["--withdraw", "budget"], self.body(budget=None))
            for word in ("goal", "crs", "Budget", ""):
                with self.subTest(client=client, word=word):
                    self.assert_refused(client, ["--withdraw", word], "--withdraw")

    def test_the_boards_refusal_of_a_budget_reaches_the_envelope_with_exit_one(self):
        for client in CLIENT_SCRIPTS:
            with self.subTest(client=client):
                code, axi, posts = self.drive(client, "--budget", "3", answer=UNPROPOSED)
                context = f"{client}: {self.last}"
                self.assertEqual(posts, [(SEQUENCE_PATH, self.body(budget=3))], context)
                self.assertEqual(code, 1, context)
                self.assertIs(axi.get("ok"), False, context)
                self.assertIn("release 9.9.9 has no live proposal", str(axi.get("error")),
                              context)
                self.assertTrue(
                    any(str(step).startswith("release-propose --label 9.9.9")
                        for step in axi.get("help") or []), context)


if __name__ == "__main__":
    unittest.main()
