"""A release's start is recorded through the client's `release-start` verb,
on every client.

    release-start --label <X> [--commit <sha>] --agent <id>

- It sends `POST /api/v2/projects/<key>/release-proposals/<X>/start` with the
  body `{agentId, commit}`; `--commit` sets the commit (its default, the
  project's HEAD, is the integration module's: it needs a real repository).
- On success the envelope answers the board's `release` and the verb exits 0.
- A refusal is relayed `ok: false`, with the board's `error` and `help`, and
  the verb exits 1.

UNIT. Each client is loaded in process from the test install and driven
through its real `main()`. The transport is a scripted fake of
`urllib.request.urlopen` that records every request (method, path, JSON
body) and answers only what a test scripts. No socket is opened, no process
is started: `--commit` is always given here.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_release_start_is_recorded_through_the_client
"""

import unittest
from unittest import mock

from tests.client.a_release_start_is_recorded_through_the_client_helpers import (
    AGENT,
    LABEL,
    START_PATH,
    VERB,
    ReleaseStartCase,
    ScriptedBoard,
)
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    _load_module_by_path,
    _run_main,
)

GIVEN_COMMIT = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00"
STARTED = {"label": LABEL, "startedAt": 1797000000, "startCommit": GIVEN_COMMIT}
NOT_PROPOSED_ERROR = f"release {LABEL} is not proposed; release-propose it first"
NOT_PROPOSED_HELP = [f"release-propose --label {LABEL} --target <YYYY-MM-DD>"]
SHIPPED_ERROR = f"release {LABEL} has shipped; a shipped release does not start"


class AStartSendsTheCommitAndRelaysTheReleaseTest(ReleaseStartCase):

    def test_the_start_is_posted_with_the_agent_and_the_given_commit_and_the_release_is_relayed(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("POST", START_PATH): (200, {"ok": True, "changed": True, "release": STARTED}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL,
                                            "--commit", GIVEN_COMMIT)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), True, f"[{client}] {axi!r}")
                starts = board.sent("POST", START_PATH)
                self.assertEqual(len(starts), 1,
                                 f"[{client}] exactly one start; {board.requests!r}")
                _method, _path, body = starts[0]
                self.assertEqual(body.get("agentId"), AGENT, f"[{client}] body={body!r}")
                self.assertEqual(body.get("commit"), GIVEN_COMMIT, f"[{client}] body={body!r}")
                self.assertEqual(axi.get("release"), STARTED, f"[{client}] {axi!r}")

    def test_a_repeat_start_is_relayed_with_the_existing_start_and_exits_zero(self):
        existing = {"label": LABEL, "startedAt": 1796000000,
                    "startCommit": "1111111111111111111111111111111111111111"}
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("POST", START_PATH): (200, {"ok": True, "changed": False, "release": existing}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL,
                                            "--commit", GIVEN_COMMIT)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), True, f"[{client}] {axi!r}")
                self.assertEqual(axi.get("release"), existing, f"[{client}] {axi!r}")

    def test_a_new_starts_help_names_the_history_verb_for_the_release_not_the_route(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("POST", START_PATH): (200, {"ok": True, "changed": True, "release": STARTED}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL,
                                            "--commit", GIVEN_COMMIT)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                help_lines = self.help_lines(axi)
                self.assertEqual(len(help_lines), 3, f"[{client}] {axi!r}")
                self.assertTrue(help_lines[0].startswith(f"history --release {LABEL} "),
                                f"[{client}] {help_lines!r}")
                self.assertEqual(help_lines[1:],
                                 [f"release-gate --release {LABEL} --agent {AGENT} — the release's gate",
                                  f"release-notes --release {LABEL} — its notes"],
                                 f"[{client}] {help_lines!r}")
                self.assertNotIn("release-proposals", help_lines[0], f"[{client}] {help_lines!r}")


class ARefusalIsRelayedAndExitsOneTest(ReleaseStartCase):

    def test_an_unproposed_label_relays_the_boards_error_and_help(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("POST", START_PATH): (404, {"ok": False, "error": NOT_PROPOSED_ERROR,
                                                 "help": NOT_PROPOSED_HELP}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL,
                                            "--commit", GIVEN_COMMIT)

                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertEqual(len(board.sent("POST", START_PATH)), 1,
                                 f"[{client}] {board.requests!r}")
                self.assertIn(NOT_PROPOSED_ERROR, str(axi.get("error")), f"[{client}] {axi!r}")
                for line in NOT_PROPOSED_HELP:
                    self.assertIn(f"{line} --agent {AGENT}", self.help_lines(axi),
                                  f"[{client}] {axi!r}")
                self.assertNotIn("release", axi, f"[{client}] {axi!r}")

    def test_a_shipped_label_relays_the_boards_error_and_exits_one(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("POST", START_PATH): (409, {"ok": False, "error": SHIPPED_ERROR}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL,
                                            "--commit", GIVEN_COMMIT)

                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                self.assertIn(SHIPPED_ERROR, str(axi.get("error")), f"[{client}] {axi!r}")
                self.assertNotIn("release", axi, f"[{client}] {axi!r}")


class EveryClientCarriesTheVerbTest(ReleaseStartCase):

    def test_every_client_answers_the_verbs_help_without_reaching_a_board(self):
        for client in self.clients:
            with self.subTest(client=client):
                module = _load_module_by_path(
                    self.clients[client], f"release_start_help_{client.replace('-', '_')}")
                board = ScriptedBoard({})
                with mock.patch("urllib.request.urlopen", board):
                    code, out, err = _run_main(module, [VERB, "--help"])
                self.assertEqual(code, 0, f"[{client}] stdout={out!r} stderr={err!r}")
                self.assertIn("--label", out, f"[{client}] stdout={out!r}")
                self.assertIn("--commit", out, f"[{client}] stdout={out!r}")
                self.assertEqual(board.requests, [], f"[{client}] a help reaches no board")


if __name__ == "__main__":
    unittest.main()
