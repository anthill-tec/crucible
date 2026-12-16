"""A release gate's record, filed by a real `release-gate`, reads back from
a real board with every field it was filed with, on every client.

    release-gate --release X.Y.Z --agent <id>
    GET /api/v2/projects/<key>/milestones?type=release-gate

The gate stops on a review finding after a doc fix: its record holds the
base and its tag, the no-mistakes run, each stage with its outcome and
duration, the fix commit, the stopping finding and its final outcome. Every
snapshot the client filed is stored, and each reads back as filed.

INTEGRATION: a real, throwaway board (`tests/client/real_board.py`: `bun run
src/server.ts` over a scratch store, on a free port, never a live one) holds
the release as proposed; a recording proxy in front of it logs what the
client filed. No fake can prove this: the read-back is the board's own
validation and storage of the record. The project is a scratch git-flow
repository built by a real local `git`; the `no-mistakes` on PATH is a
recording double playing a run in the shapes no-mistakes v1.106.1 gave. Each
client is driven in process through its real `main()`, with a stand-in for
the full verification.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_record_reads_back_from_a_real_board
"""

import json
import os
import shutil
import unittest
from unittest import mock

from tests.client.a_release_gate_files_its_record_helpers import (
    BASE,
    BASE_TAG,
    RELEASE_GATE_TYPE,
    RUNNING,
    SCRIPTED_STEP_DURATION,
    STOPPED,
    RecordFilingCase,
    passed_pipeline,
    stage_rows,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    _REAL_URLOPEN,
    AGENT,
    FIX_SUBJECT,
    MILESTONES_PATH,
    RELEASE,
    RUN_ID,
    answer,
    stopping,
)
from tests.client.client_fleet_envelope_census_helpers import declare_and_require_board
from tests.client.live_run_harness import ENV_KEYS_TO_SCRUB
from tests.client.real_board import RealBoard

CODE_FINDING = ("nameerror-nam", "error", "greet.py", "auto-fix",
                "greet.py renames `greet` to `hello`, but the body still calls `greet(name)`.")
DOC_FINDING = ("readme-stale-greet", "error", "README.md", "auto-fix",
               "README.md still says \"Call `greet(name)`\", but the function is now `hello`.")

#: The release's proposed target date, epoch seconds.
TARGET_AT = 1830000000


def _canonical(record):
    return json.dumps(record, sort_keys=True)


class AReleaseGateRecordReadsBackFromARealBoardTest(RecordFilingCase):
    """One real board, the release proposed on it, each client's gate filed
    to it through the proxy."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.real_board = None
        bun = shutil.which("bun")
        if bun is None:
            raise unittest.SkipTest(
                "the record's validation and storage are the real board's: "
                "without `bun` there is no board to file to. A missing "
                "toolchain, not a passing assertion.")
        cls.real_board = RealBoard(bun, "release-gate-record-e2e", proxy=True)
        try:
            registered = cls.real_board.http("/api/v2/agents/register", {
                "projectKey": cls.real_board.key, "agentId": AGENT,
                "role": "ORCHESTRATOR"})
            assert registered.get("ok"), f"registration failed: {registered!r}"
            proposed = cls.real_board.http(
                f"/api/v2/projects/{cls.real_board.key}/release-proposals",
                {"agentId": AGENT, "label": RELEASE, "targetAt": TARGET_AT})
            assert proposed.get("ok"), f"release proposal failed: {proposed!r}"
        except BaseException:
            cls.real_board.close()
            cls.real_board = None
            raise

    @classmethod
    def tearDownClass(cls):
        board, cls.real_board = cls.real_board, None
        if board is not None:
            board.close()
        super().tearDownClass()

    def setUp(self):
        super().setUp()
        scrubbed = mock.patch.dict(os.environ)
        scrubbed.start()
        self.addCleanup(scrubbed.stop)
        for key in ENV_KEYS_TO_SCRUB:
            os.environ.pop(key, None)
        board = self.real_board
        assert board is not None
        with open(os.path.join(self.tmpdir, ".env"), "w", encoding="utf-8") as fh:
            fh.write(f"CRUCIBLE_PROJECT_KEY={board.key}\n"
                     f"CRUCIBLE_PROJECT_NAME={board.name}\n")
        declare_and_require_board(self.tmpdir, board.url, "a release-gate drive")

    def register_gate_agent(self):
        board = self.real_board
        assert board is not None
        registered = board.http("/api/v2/agents/register", {
            "projectKey": board.key, "agentId": AGENT, "role": "ORCHESTRATOR"})
        self.assertTrue(registered.get("ok"), f"registration failed: {registered!r}")

    def stored_records(self):
        board = self.real_board
        assert board is not None
        read = board.http(f"/api/v2/projects/{board.key}/milestones?type={RELEASE_GATE_TYPE}")
        self.assertTrue(read.get("ok"), f"milestones read failed: {read!r}")
        return [m for m in read.get("milestones") or [] if isinstance(m, dict)]

    def test_every_snapshot_filed_reads_back_as_filed_with_every_field(self):
        board = self.real_board
        assert board is not None and board.proxy is not None
        for client in self.clients:
            with self.subTest(client=client):
                self.register_gate_agent()
                seen = {m.get("id") for m in self.stored_records()}
                start = board.proxy.count()
                code, axi, err = self.drive_against(client, _REAL_URLOPEN, [
                    answer(self.parked("review", "awaiting_approval",
                                       [CODE_FINDING, DOC_FINDING])),
                    answer(self.parked("review", "fix_review", [CODE_FINDING])),
                    answer(self.ended("passed-with-override", preserved=True), ended=True,
                           preserves=True),
                ])
                posted = [r for r in board.proxy.since(start)
                          if r.get("method") == "POST" and r.get("path") == MILESTONES_PATH
                          and isinstance(r.get("body"), dict)
                          and r["body"].get("type") == RELEASE_GATE_TYPE]
                where = (f"[{client}] code={code} axi={axi!r} stderr={err!r} "
                         f"posted={[(r.get('status'), r.get('answer')) for r in posted]!r}")
                self.assertIs(axi.get("ok"), False, where)
                self.assertEqual(len(posted), 4, where)
                self.assertEqual([r.get("status") for r in posted], [201] * 4, where)
                filed = [r["body"]["releaseGate"] for r in posted]

                new = [m for m in self.stored_records() if m.get("id") not in seen]
                where = f"{where} stored={new!r}"
                self.assertEqual(len(new), 4, where)
                self.assertEqual({m.get("label") for m in new}, {RELEASE}, where)
                self.assertEqual({m.get("type") for m in new}, {RELEASE_GATE_TYPE}, where)
                self.assertEqual(sorted(_canonical(m.get("releaseGate")) for m in new),
                                 sorted(_canonical(r) for r in filed), where)

                final = [m["releaseGate"] for m in new
                         if isinstance(m.get("releaseGate"), dict)
                         and m["releaseGate"].get("outcome") != RUNNING]
                self.assertEqual(len(final), 1, where)
                record = final[0]
                self.assertEqual(record, filed[-1], where)
                self.assertIsInstance(record.get("gateRun"), str, where)
                self.assertNotEqual(record.get("gateRun"), "", where)
                self.assertEqual(record.get("base"), BASE, where)
                self.assertEqual(record.get("baseTag"), BASE_TAG, where)
                self.assertEqual(record.get("noMistakesRun"), RUN_ID, where)
                self.assertEqual(record.get("outcome"), STOPPED, where)
                self.assertEqual(stage_rows(record), passed_pipeline(), where)
                self.assertEqual([s.get("durationMs") for s in record.get("stages") or []],
                                 [SCRIPTED_STEP_DURATION] * len(passed_pipeline()), where)
                self.assertEqual(record.get("fixes"),
                                 [{"sha": self.fix_sha, "subject": FIX_SUBJECT}], where)
                self.assertEqual(record.get("stopped"), [stopping("review", CODE_FINDING)],
                                 where)


if __name__ == "__main__":
    unittest.main()
