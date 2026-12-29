"""A stray release record is removed through the client's `release-remove`
verb, on every client.

    release-remove --label <version> [--id <id>] [--user-approved] --agent <id>

- Without `--id`, the verb lists the label's records from
  `GET /api/v2/projects/<key>/releases`, each with `id`, `commit`,
  `releasedAt`, `packages` and `timestamp`. It removes nothing, exits 0, and
  its `help` holds the removal command with `--id <id> --user-approved`.
- With `--id`, it sends `DELETE /api/v2/projects/<key>/releases/<id>` with
  the JSON body `{userApproved, agentId}`, `userApproved` set only when
  `--user-approved` is given. On success its envelope carries `removed` as the
  board gave it and it exits 0; on a refusal it answers `ok: false` with the
  board's `error` and `help`, and exits 1.
- An `--id` that is not one of the label's records is refused by the client
  before any DELETE: `ok: false`, an `error` naming the label and the id,
  exit 1, and the label's ids in `help`.

UNIT. Each client is loaded in process from the test install and driven
through its real `main()`. The transport is a scripted fake of
`urllib.request.urlopen` — the fleet's one HTTP seam — that records every
request it is handed (method, path, JSON body) and answers only what a test
scripts, so the client half is asserted from that request log and the
envelope. The board is declared in a scratch project directory this module
owns; no socket is opened, no process is started.

Invocation:
    .venv/bin/python clients/python-crucible.py test \
        --tests tests.client.unit.test_a_stray_release_record_is_removed_through_the_client
"""

import io
import json
import os
import shutil
import tempfile
import unittest
import urllib.error
import urllib.parse
from email.message import Message
from unittest import mock

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.client_fleet_envelope_census_helpers import declare_and_require_board
from tests.client.live_run_harness import load_toon
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    ENV_KEYS,
    _load_module_by_path,
    _run_main,
)

VERB = "release-remove"
AGENT = "release-remover-under-test"
PROJECT_KEY = "6f1c2a4e-9d3b-4c8a-b5e7-2a1f0c9d8e7b"
LABEL = "1.0.0"
UNREACHABLE_BOARD = "http://127.0.0.1:1"
RELEASES_PATH = f"/api/v2/projects/{PROJECT_KEY}/releases"

PACKAGES = [{"registry": "npm", "name": "@crucible/board", "version": LABEL}]

KEPT = {
    "id": "evt-1765000000000-1",
    "version": LABEL,
    "commit": "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0",
    "releasedAt": 1765000000,
    "crs": ["WIDGET-001"],
    "packages": PACKAGES,
    "timestamp": 1765000100000,
}
STRAY = {
    "id": "evt-1765100000000-2",
    "version": LABEL,
    "commit": "ffffeeeeddddccccbbbbaaaa9999888877776666",
    "releasedAt": 1765100000,
    "crs": ["WIDGET-001"],
    "packages": PACKAGES,
    "timestamp": 1765100100000,
}
OTHER_LABEL = {
    "id": "evt-1760000000000-3",
    "version": "0.9.0",
    "commit": "0909090909090909090909090909090909090909",
    "releasedAt": 1760000000,
    "crs": [],
    "timestamp": 1760000100000,
}
RELEASES = {"ok": True, "releases": [STRAY, KEPT, OTHER_LABEL]}

LISTED_FIELDS = ("id", "commit", "releasedAt", "packages", "timestamp")

PROPOSALS_PATH = f"/api/v2/projects/{PROJECT_KEY}/release-proposals"
STARTED_LABEL = "1.0.1"
UNSTARTED_LABEL = "1.1.0"
STARTED_PROPOSAL = {
    "id": "evt-1797000000000-11",
    "label": STARTED_LABEL,
    "targetAt": 1797768000,
    "startedAt": 1797208200,
    "startCommit": "4f1c2ab9e0d74f1c2ab9e0d74f1c2ab9e0d74f1c",
    "timestamp": 1797000000000,
    "waves": ["12"],
}
UNSTARTED_PROPOSAL = {
    "id": "evt-1798000000000-12",
    "label": UNSTARTED_LABEL,
    "targetAt": 1800000000,
    "timestamp": 1798000000000,
    "waves": [],
}
PROPOSALS = {"ok": True, "proposals": [STARTED_PROPOSAL, UNSTARTED_PROPOSAL]}
NO_PROPOSALS = {"ok": True, "proposals": [], "totalCount": 0}
#: The line a refused removal ends with: where the releases are read.
HISTORY_LINE = "history — the releases and what each shipped"


def _clients():
    """Every client in the clients directory, by its script name."""
    scripts = sorted(p for p in TEST_INSTALL_CLIENTS.glob("*-crucible.py"))
    return {p.name[: -len("-crucible.py")]: p for p in scripts}


class _Response:
    """A plain response double, read and closed the way the transport does."""

    def __init__(self, payload):
        self._bytes = json.dumps(payload).encode()

    def read(self):
        return self._bytes

    def close(self):
        pass


class ScriptedBoard:
    """A fake `urllib.request.urlopen`. Records `(method, path, body)` for
    every request; answers a scripted `(status, body)` for a `(method, path)`
    it was given, and an unreachable board for anything else."""

    def __init__(self, answers):
        self.answers = answers
        self.requests = []

    def __call__(self, request, *args, **kwargs):
        path = urllib.parse.urlsplit(request.full_url).path
        data = request.data
        body = json.loads(data.decode()) if data else None
        method = request.get_method()
        self.requests.append((method, path, body))
        if (method, path) not in self.answers:
            raise urllib.error.URLError("the scripted board answers nothing here")
        status, payload = self.answers[(method, path)]
        if status >= 400:
            raise urllib.error.HTTPError(
                request.full_url, status, "refused", Message(),
                io.BytesIO(json.dumps(payload).encode()))
        return _Response(payload)

    def sent(self, method):
        return [r for r in self.requests if r[0] == method]


class _ReleaseRemoveBase(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.clients = _clients()
        assert cls.clients, f"no client found in {TEST_INSTALL_CLIENTS}"
        cls.toon = load_toon()

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="release-remove-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as fh:
            fh.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n"
                     "CRUCIBLE_PROJECT_NAME=release-remove-project\n")
        declare_and_require_board(self.tmpdir, UNREACHABLE_BOARD, "a release-remove drive")
        self._saved_env = {k: os.environ.get(k) for k in ENV_KEYS}
        for k in ENV_KEYS:
            os.environ.pop(k, None)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def drive(self, client, board, *argv):
        module = _load_module_by_path(
            self.clients[client], f"release_remove_under_test_{client.replace('-', '_')}")
        with mock.patch("urllib.request.urlopen", board):
            code, out, err = _run_main(module, [
                VERB, *argv, "--agent", AGENT, "--project-dir", self.tmpdir])
        decoded = self.toon.decode(out)
        self.assertIn("axi", decoded,
                      f"[{client}] stdout must be a TOON-AXI envelope; "
                      f"stdout={out!r} stderr={err!r}")
        return code, decoded["axi"], err

    @staticmethod
    def listed_records(axi):
        """Every list of records in the envelope (whatever its key) whose
        items carry an `id`."""
        found = []
        for value in axi.values():
            if (isinstance(value, list) and value
                    and all(isinstance(item, dict) and "id" in item for item in value)):
                found.append(value)
        return found

    @staticmethod
    def help_lines(axi):
        return [str(line) for line in axi.get("help") or []]


class WithoutAnIdTheVerbListsTheLabelsRecordsTest(_ReleaseRemoveBase):

    def test_the_labels_records_are_listed_with_their_fields_and_nothing_is_removed(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                                       ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS)})

                code, axi, err = self.drive(client, board, "--label", LABEL)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), True, f"[{client}] {axi!r}")
                self.assertEqual(board.sent("DELETE"), [],
                                 f"[{client}] listing must remove nothing")
                lists = self.listed_records(axi)
                self.assertEqual(len(lists), 1,
                                 f"[{client}] exactly one list of records; {axi!r}")
                listed = sorted(lists[0], key=lambda r: r["id"])
                expected = sorted((KEPT, STRAY), key=lambda r: r["id"])
                self.assertEqual([r["id"] for r in listed], [r["id"] for r in expected],
                                 f"[{client}] only {LABEL}'s records are listed")
                for record, source in zip(listed, expected, strict=True):
                    for field in LISTED_FIELDS:
                        self.assertEqual(record.get(field), source[field],
                                         f"[{client}] record {source['id']} field {field}")

    def test_the_help_holds_the_removal_command(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                                       ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS)})

                code, axi, _err = self.drive(client, board, "--label", LABEL)

                self.assertEqual(code, 0, f"[{client}] {axi!r}")
                removal = [line for line in self.help_lines(axi)
                           if VERB in line and "--id" in line and "--user-approved" in line
                           and "--label" in line]
                self.assertNotEqual(removal, [],
                                    f"[{client}] help must hold the removal command; "
                                    f"got {axi.get('help')!r}")


class WithAnIdTheVerbSendsTheDeleteTest(_ReleaseRemoveBase):

    REMOVED: dict = {
        "id": STRAY["id"],
        "version": LABEL,
        "commit": STRAY["commit"],
        "releasedAt": STRAY["releasedAt"],
        "packages": PACKAGES,
        "timestamp": STRAY["timestamp"],
    }

    def test_an_approved_removal_sends_the_delete_and_relays_what_was_removed(self):
        delete_path = f"{RELEASES_PATH}/{STRAY['id']}"
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("GET", RELEASES_PATH): (200, RELEASES),
                    ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS),
                    ("DELETE", delete_path): (200, {"ok": True, "removed": self.REMOVED}),
                })

                code, axi, err = self.drive(
                    client, board, "--label", LABEL, "--id", STRAY["id"], "--user-approved")

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), True, f"[{client}] {axi!r}")
                deletes = board.sent("DELETE")
                self.assertEqual(len(deletes), 1, f"[{client}] exactly one DELETE; {board.requests!r}")
                _method, path, body = deletes[0]
                self.assertEqual(path, delete_path)
                self.assertIs(body.get("userApproved"), True, f"[{client}] body={body!r}")
                self.assertEqual(body.get("agentId"), AGENT, f"[{client}] body={body!r}")
                self.assertEqual(axi.get("removed"), self.REMOVED, f"[{client}] {axi!r}")

    def test_an_unapproved_removal_relays_the_boards_refusal_and_exits_one(self):
        delete_path = f"{RELEASES_PATH}/{STRAY['id']}"
        refusal_error = "explicit user approval is required to remove a release record - refused"
        refusal_help = [
            "removing a release record permanently destroys release history - never retry this call on your own initiative",
            "present the removal to the user first; retry with {userApproved: true} ONLY after the user has explicitly approved it",
        ]
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("GET", RELEASES_PATH): (200, RELEASES),
                    ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS),
                    ("DELETE", delete_path): (409, {"ok": False, "error": refusal_error,
                                                    "help": refusal_help}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL, "--id", STRAY["id"])

                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                deletes = board.sent("DELETE")
                self.assertEqual(len(deletes), 1, f"[{client}] {board.requests!r}")
                _method, path, body = deletes[0]
                self.assertEqual(path, delete_path)
                self.assertIsNot(body.get("userApproved"), True,
                                 f"[{client}] approval is stated only with --user-approved; body={body!r}")
                self.assertEqual(body.get("agentId"), AGENT, f"[{client}] body={body!r}")
                self.assertIn(refusal_error, str(axi.get("error")), f"[{client}] {axi!r}")
                for line in refusal_help:
                    self.assertIn(line, self.help_lines(axi), f"[{client}] {axi!r}")
                self.assertNotIn("removed", axi, f"[{client}] {axi!r}")


class AnIdThatIsNotOneOfTheLabelsRecordsIsRefusedByTheClientTest(_ReleaseRemoveBase):

    def test_an_unknown_id_or_another_labels_id_is_refused_before_any_delete(self):
        for name, wrong in (("an unknown id", "evt-0000000000000-9"),
                            ("another label's record", OTHER_LABEL["id"])):
            for client in self.clients:
                with self.subTest(client=client, case=name):
                    board = ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                                           ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS)})

                    code, axi, err = self.drive(
                        client, board, "--label", LABEL, "--id", wrong, "--user-approved")

                    self.assertEqual(code, 1, f"[{client}/{name}] axi={axi!r} stderr={err!r}")
                    self.assertIs(axi.get("ok"), False, f"[{client}/{name}] {axi!r}")
                    self.assertEqual(board.sent("DELETE"), [],
                                     f"[{client}/{name}] no DELETE; {board.requests!r}")
                    error = str(axi.get("error"))
                    self.assertIn(LABEL, error, f"[{client}/{name}] {axi!r}")
                    self.assertIn(wrong, error, f"[{client}/{name}] {axi!r}")
                    help_text = "\n".join(self.help_lines(axi))
                    self.assertIn(KEPT["id"], help_text, f"[{client}/{name}] {axi!r}")
                    self.assertIn(STRAY["id"], help_text, f"[{client}/{name}] {axi!r}")
                    self.assertNotIn(OTHER_LABEL["id"], help_text,
                                     f"[{client}/{name}] only {LABEL}'s ids; {axi!r}")


class AnUnapprovedRemovalNamesTheVerbsOwnRetryTest(_ReleaseRemoveBase):

    def test_the_boards_help_is_followed_by_the_verbs_retry_command(self):
        delete_path = f"{RELEASES_PATH}/{STRAY['id']}"
        refusal_help = [
            "removing a release record permanently destroys release history - never retry this call on your own initiative",
            "present the removal to the user first; retry with {userApproved: true} ONLY after the user has explicitly approved it",
        ]
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("GET", RELEASES_PATH): (200, RELEASES),
                    ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS),
                    ("DELETE", delete_path): (409, {"ok": False, "error": "approval required",
                                                    "help": refusal_help}),
                })

                code, axi, err = self.drive(client, board, "--label", LABEL, "--id", STRAY["id"])

                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                lines = self.help_lines(axi)
                self.assertEqual(lines[:len(refusal_help)], refusal_help,
                                 f"[{client}] the board's help comes first; {lines!r}")
                self.assertEqual(len(lines), len(refusal_help) + 2,
                                 f"[{client}] one retry line follows the board's help, "
                                 f"then the history; {lines!r}")
                self.assertEqual(lines[-1], HISTORY_LINE, f"[{client}] {lines!r}")
                retry = lines[len(refusal_help)].split()
                self.assertEqual(retry[0], VERB, f"[{client}] {lines!r}")
                self.assertEqual(retry[retry.index("--label") + 1], LABEL, f"[{client}] {lines!r}")
                self.assertEqual(retry[retry.index("--id") + 1], STRAY["id"], f"[{client}] {lines!r}")
                self.assertIn("--user-approved", retry, f"[{client}] {lines!r}")


class ALabelsOnlyShippedRecordIsRefusedWithNoRetryTest(_ReleaseRemoveBase):

    def test_the_boards_refusal_is_relayed_with_its_help_then_the_list_command_and_no_retry(self):
        delete_path = f"{RELEASES_PATH}/{KEPT['id']}"
        list_command = f"{VERB} --label {LABEL} --agent <agentId>"
        refusal_error = f"release {LABEL}: {KEPT['id']} is its only shipped record - refused"
        refusal_help = [
            f"{KEPT['id']} is release {LABEL}'s only shipped record; removing it would make a shipped release look unshipped",
            "only a duplicate shipped record of a release can be removed",
        ]
        only_record = {"ok": True, "releases": [KEPT, OTHER_LABEL]}
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("GET", RELEASES_PATH): (200, only_record),
                    ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS),
                    ("DELETE", delete_path): (409, {"ok": False, "code": "only-shipped-record",
                                                    "error": refusal_error, "help": refusal_help}),
                })

                code, axi, err = self.drive(
                    client, board, "--label", LABEL, "--id", KEPT["id"], "--user-approved")

                self.assertEqual(code, 1, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertIs(axi.get("ok"), False, f"[{client}] {axi!r}")
                deletes = board.sent("DELETE")
                self.assertEqual(len(deletes), 1, f"[{client}] exactly one DELETE; {board.requests!r}")
                _method, path, body = deletes[0]
                self.assertEqual(path, delete_path)
                self.assertIs(body.get("userApproved"), True, f"[{client}] body={body!r}")
                self.assertIn(refusal_error, str(axi.get("error")), f"[{client}] {axi!r}")
                self.assertNotIn("removed", axi, f"[{client}] {axi!r}")
                lines = self.help_lines(axi)
                self.assertEqual(lines, [*refusal_help, list_command, HISTORY_LINE],
                                 f"[{client}] the board's help, then the verb's list command, "
                                 f"then the history; {lines!r}")
                retries = [line for line in lines
                           if line.split()[:1] == [VERB] and "--user-approved" in line]
                self.assertEqual(retries, [],
                                 f"[{client}] a removal that can never pass offers no retry; {lines!r}")


class TheEnvelopesContextCarriesTheAgentTest(_ReleaseRemoveBase):

    def test_the_list_envelopes_context_names_the_agent(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                                       ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS)})

                code, axi, err = self.drive(client, board, "--label", LABEL)

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertEqual((axi.get("context") or {}).get("agentId"), AGENT,
                                 f"[{client}] {axi!r}")

    def test_the_remove_envelopes_context_names_the_agent(self):
        delete_path = f"{RELEASES_PATH}/{STRAY['id']}"
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({
                    ("GET", RELEASES_PATH): (200, RELEASES),
                    ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS),
                    ("DELETE", delete_path): (200, {"ok": True, "removed": {"id": STRAY["id"]}}),
                })

                code, axi, err = self.drive(
                    client, board, "--label", LABEL, "--id", STRAY["id"], "--user-approved")

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertEqual((axi.get("context") or {}).get("agentId"), AGENT,
                                 f"[{client}] {axi!r}")


class ALabelWithNoRecordOffersNoRemovalTest(_ReleaseRemoveBase):

    def test_the_help_keeps_the_history_line_and_omits_the_removal_command(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                                       ("GET", PROPOSALS_PATH): (200, NO_PROPOSALS)})

                code, axi, err = self.drive(client, board, "--label", "7.7.7")

                self.assertEqual(code, 0, f"[{client}] axi={axi!r} stderr={err!r}")
                self.assertEqual(self.listed_records(axi), [], f"[{client}] {axi!r}")
                lines = self.help_lines(axi)
                self.assertEqual([line for line in lines if "--id" in line], [],
                                 f"[{client}] no removal command for a label with no record; {lines!r}")
                self.assertTrue(any(line.startswith("history") for line in lines),
                                f"[{client}] the history line stays; {lines!r}")


class AProposalIsListedBesideTheShippedRecordsTest(_ReleaseRemoveBase):
    """Without `--id`, the verb lists the label's shipped records and its
    proposal (`GET …/release-proposals`), each with a `kind` of `shipped` or
    `proposal`; a proposal carries its `id`, its `startedAt` and
    `startCommit` when it holds a start, and its `timestamp`."""

    def board(self):
        return ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                              ("GET", PROPOSALS_PATH): (200, PROPOSALS)})

    def only_list(self, client, axi):
        lists = self.listed_records(axi)
        self.assertEqual(len(lists), 1, f"[{client}] exactly one list of records; {axi!r}")
        return lists[0]

    def test_a_started_proposal_is_listed_as_a_proposal_with_its_id_and_start(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = self.board()

                code, axi, err = self.drive(client, board, "--label", STARTED_LABEL)

                where = f"[{client}] axi={axi!r} stderr={err!r}"
                self.assertEqual(code, 0, where)
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(board.sent("DELETE"), [], f"{where} listing removes nothing")
                listed = self.only_list(client, axi)
                self.assertEqual(len(listed), 1, where)
                record = listed[0]
                self.assertEqual(record.get("kind"), "proposal", where)
                for field in ("id", "startedAt", "startCommit", "timestamp"):
                    self.assertEqual(record.get(field), STARTED_PROPOSAL[field],
                                     f"{where} field={field}")
                removal = [line for line in self.help_lines(axi)
                           if STARTED_PROPOSAL["id"] in line and "--user-approved" in line
                           and VERB in line]
                self.assertNotEqual(removal, [], f"{where} help holds the proposal's removal")

    def test_a_proposal_with_no_start_is_listed_without_one(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive(client, self.board(), "--label", UNSTARTED_LABEL)

                where = f"[{client}] axi={axi!r} stderr={err!r}"
                self.assertEqual(code, 0, where)
                listed = self.only_list(client, axi)
                self.assertEqual(len(listed), 1, where)
                record = listed[0]
                self.assertEqual(record.get("kind"), "proposal", where)
                self.assertEqual(record.get("id"), UNSTARTED_PROPOSAL["id"], where)
                self.assertEqual(record.get("timestamp"), UNSTARTED_PROPOSAL["timestamp"], where)
                self.assertNotIn("startedAt", record, where)
                self.assertNotIn("startCommit", record, where)

    def test_shipped_records_are_marked_shipped_and_no_other_labels_proposal_is_listed(self):
        for client in self.clients:
            with self.subTest(client=client):
                code, axi, err = self.drive(client, self.board(), "--label", LABEL)

                where = f"[{client}] axi={axi!r} stderr={err!r}"
                self.assertEqual(code, 0, where)
                listed = self.only_list(client, axi)
                self.assertEqual(sorted((r.get("id"), r.get("kind")) for r in listed),
                                 sorted([(KEPT["id"], "shipped"), (STRAY["id"], "shipped")]),
                                 where)


class AProposalIsRemovedByItsIdTest(_ReleaseRemoveBase):
    """`--id <proposal id>` sends the board's own gated DELETE for the
    proposal, stating approval only with `--user-approved`."""

    DELETE_PATH = f"{RELEASES_PATH}/{STARTED_PROPOSAL['id']}"
    REMOVED: dict = {"id": STARTED_PROPOSAL["id"], "version": STARTED_LABEL,
                     "timestamp": STARTED_PROPOSAL["timestamp"]}

    def board(self, delete_answer):
        return ScriptedBoard({("GET", RELEASES_PATH): (200, RELEASES),
                              ("GET", PROPOSALS_PATH): (200, PROPOSALS),
                              ("DELETE", self.DELETE_PATH): delete_answer})

    def test_an_approved_removal_of_a_proposal_sends_the_delete_and_relays_it(self):
        for client in self.clients:
            with self.subTest(client=client):
                board = self.board((200, {"ok": True, "removed": self.REMOVED}))

                code, axi, err = self.drive(client, board, "--label", STARTED_LABEL,
                                            "--id", STARTED_PROPOSAL["id"], "--user-approved")

                where = f"[{client}] axi={axi!r} stderr={err!r} requests={board.requests!r}"
                self.assertEqual(code, 0, where)
                self.assertIs(axi.get("ok"), True, where)
                deletes = board.sent("DELETE")
                self.assertEqual(len(deletes), 1, where)
                _method, path, body = deletes[0]
                self.assertEqual(path, self.DELETE_PATH, where)
                self.assertIs(body.get("userApproved"), True, where)
                self.assertEqual(body.get("agentId"), AGENT, where)
                self.assertEqual(axi.get("removed"), self.REMOVED, where)

    def test_a_removal_without_approval_states_none_and_relays_the_refusal(self):
        refusal = "explicit user approval is required to remove a release record - refused"
        for client in self.clients:
            with self.subTest(client=client):
                board = self.board((409, {"ok": False, "error": refusal,
                                          "help": ["present the removal to the user first"]}))

                code, axi, err = self.drive(client, board, "--label", STARTED_LABEL,
                                            "--id", STARTED_PROPOSAL["id"])

                where = f"[{client}] axi={axi!r} stderr={err!r} requests={board.requests!r}"
                self.assertEqual(code, 1, where)
                self.assertIs(axi.get("ok"), False, where)
                deletes = board.sent("DELETE")
                self.assertEqual(len(deletes), 1, where)
                self.assertIsNot(deletes[0][2].get("userApproved"), True, where)
                self.assertIn(refusal, str(axi.get("error")), where)
                self.assertNotIn("removed", axi, where)


class EveryClientCarriesTheVerbTest(_ReleaseRemoveBase):

    def test_every_client_answers_the_verbs_help(self):
        for client in self.clients:
            with self.subTest(client=client):
                module = _load_module_by_path(
                    self.clients[client], f"release_remove_help_{client.replace('-', '_')}")
                board = ScriptedBoard({})
                with mock.patch("urllib.request.urlopen", board):
                    code, out, err = _run_main(module, [VERB, "--help"])
                self.assertEqual(code, 0, f"[{client}] stdout={out!r} stderr={err!r}")
                self.assertEqual(board.requests, [], f"[{client}] a help reaches no board")


if __name__ == "__main__":
    unittest.main()
