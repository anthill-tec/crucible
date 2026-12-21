"""After a real `release-gate` files its record on a real board,
`release-gate --status` answers that run's outcome and the commit it ended
on, on every client.

    release-gate --release X.Y.Z --agent <id>
    release-gate --release X.Y.Z --status

The gate stops on a review finding filed for the run that nobody has
answered, after a doc fix it brought home: the status answers the run the gate just filed, `stopped` at `review`, its
`head` the fix commit (the project's HEAD after the fixes came home), and
its `filedAt` the stored timestamp of that run's last snapshot.

INTEGRATION: a real, throwaway board (`tests/client/real_board.py`: `bun run
src/server.ts` over a scratch store, on a free port, never a live one) holds
the release as proposed. No fake can prove this: the read is the board's own
storage of the record, its label filter and its newest-first order. The
project is a scratch git-flow repository built by a real local `git`; the
`no-mistakes` on PATH is a recording double playing a run in the shapes
no-mistakes v1.106.1 gave. Each client is driven in process through its real
`main()`, with a stand-in for the full verification.

Invocation:
    .venv/bin/python clients/python-crucible.py test --tests \
        tests.client.fleet.integration.test_a_release_gate_status_reads_a_real_gate_run_back
"""

import os
import shutil
import unittest
from unittest import mock

from tests.client.a_release_gate_answers_its_status_helpers import (
    decode_status,
    run_status,
)
from tests.client.a_release_gate_files_its_record_helpers import (
    RELEASE_GATE_TYPE,
    STOPPED,
    RecordFilingCase,
    record_stopping_on,
    stopped_run,
)
from tests.client.a_release_gate_reviews_the_release_helpers import (
    _REAL_URLOPEN,
    AGENT,
    MILESTONES_PATH,
    RELEASE,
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


class TheStatusReadsARealGateRunBackTest(RecordFilingCase):
    """One real board, the release proposed on it; each client's gate files
    to it, then each client's status reads it back."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.real_board = None
        bun = shutil.which("bun")
        if bun is None:
            raise unittest.SkipTest(
                "the record's storage and read are the real board's: without "
                "`bun` there is no board to read. A missing toolchain, not a "
                "passing assertion.")
        cls.real_board = RealBoard(bun, "release-gate-status-e2e")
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
        declare_and_require_board(self.tmpdir, board.url, "a release-gate status drive")

    def stored_records(self):
        board = self.real_board
        assert board is not None
        read = board.http(f"/api/v2/projects/{board.key}/milestones"
                          f"?type={RELEASE_GATE_TYPE}&label={RELEASE}")
        self.assertTrue(read.get("ok"), f"milestones read failed: {read!r}")
        return [m for m in read.get("milestones") or [] if isinstance(m, dict)]

    def test_after_a_real_gate_run_the_status_answers_its_outcome_and_head(self):
        board = self.real_board
        assert board is not None
        for client in self.clients:
            with self.subTest(client=client):
                registered = board.http("/api/v2/agents/register", {
                    "projectKey": board.key, "agentId": AGENT, "role": "ORCHESTRATOR"})
                self.assertTrue(registered.get("ok"), f"registration failed: {registered!r}")
                earlier = board.http(MILESTONES_PATH, {
                    "projectKey": board.key, "agentId": AGENT, "type": RELEASE_GATE_TYPE,
                    "label": RELEASE,
                    "releaseGate": record_stopping_on(stopping("review", CODE_FINDING))})
                self.assertIs(earlier.get("ok"), True, f"the earlier record failed: {earlier!r}")
                seen = {m.get("id") for m in self.stored_records()}
                gate_code, gate_axi, gate_err = self.drive_against(
                    client, _REAL_URLOPEN, **stopped_run(self, DOC_FINDING))
                filed = [m for m in self.stored_records() if m.get("id") not in seen]
                where = (f"[{client}] gate: code={gate_code} axi={gate_axi!r} "
                         f"stderr={gate_err!r} filed={filed!r}")
                self.assertIs(gate_axi.get("ok"), False, where)
                self.assertEqual(gate_axi.get("warnings") or [], [], where)
                self.assertEqual(len(filed), 4, where)
                final = [m for m in filed
                         if (m.get("releaseGate") or {}).get("outcome") == STOPPED]
                self.assertEqual(len(final), 1, where)
                gate_run = final[0]["releaseGate"].get("gateRun")
                head_after = self.git("rev-parse", "HEAD")
                self.assertEqual(head_after, self.fix_sha, where)

                code, out, err = run_status(self, client, _REAL_URLOPEN)
                axi = decode_status(self, client, code, out, err)
                where = f"{where} status: code={code} axi={axi!r} stderr={err!r}"
                self.assertEqual(code, 0, where)
                self.assertIs(axi.get("ok"), True, where)
                self.assertEqual(axi.get("release"), RELEASE, where)
                self.assertEqual(axi.get("gateRun"), gate_run, where)
                self.assertEqual(axi.get("outcome"), STOPPED, where)
                self.assertEqual(axi.get("head"), self.fix_sha, where)
                self.assertEqual(axi.get("stoppedAt"), "review", where)
                self.assertEqual(axi.get("filedAt"), final[0].get("timestamp"), where)


if __name__ == "__main__":
    unittest.main()
