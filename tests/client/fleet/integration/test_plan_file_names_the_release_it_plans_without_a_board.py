"""CR-CRU-121 §S2 (fleet half) — `plan-file` gains `--release`, in EVERY
client.

The route half lives in `tests/integration/plans.test.ts`: a `plan-file` carrying a
`release` performs the same queue write `cr-plan` performs, atomically with
the plan file. This file is the SURFACE half — an orchestrator on any stack
must be able to declare that release when it opens the cycle plan, which is
the whole failure CR-CRU-121 was born from (CR-CRU-120 ran a full RED phase
off a plan whose CR was on no roadmap at all).

What is asserted, and why in these two shapes:

1. **Every client, as a real subprocess.** Each client's own `plan-file
   --release` is driven against a recording board double, and the release
   must arrive on the POST body: one fact per client, any one of which can be
   forgotten silently.
2. **The wire, in detail.** A flag that parses and never reaches the POST
   body registers nothing. The whole round trip against a real board, which a
   POST body alone cannot prove until the QUEUE is read back, is the
   live-board module `test_plan_file_names_the_release_it_plans`.

RED, measured against the fleet today (2026-09-12): no client declares
`--release` on `plan-file` — `argparse` answers `unrecognized arguments:
--release` and exits 2 — and `cmd_plan_file` builds its payload with no
`release` key at all (`cmd_plan_file` in `clients/_crucible_axi.py`). The pass-side class
below pins what the addition must NOT disturb, and passes today.

Invocation:
    python3 -m unittest tests.client.fleet.integration.test_plan_file_names_the_release_it_plans_without_a_board
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (
    declare_and_require_board,
)
from tests.client.live_run_harness import RecordingBoard
from tests.client.plan_file_names_the_release_it_plans_helpers import (
    CLIENT_FILES,
    CLIENTS,
    ENV_KEYS,
    PLANS_PATH_SUFFIX,
    VERB,
    _PlanFileWireTestBase,
)

RELEASE_FLAG = "--release"


# The label under test, and one no normaliser can leave alone by accident: a
# pre-release suffix must arrive on the wire byte-for-byte.
RELEASE_LABEL = "0.2.0"
VERBATIM_LABEL = "9.9.9-rc.1"


# ═══════════════════════════════════════════════════════════════════════════
# §S2 — every client that ships the verb sends the release it plans
# ═══════════════════════════════════════════════════════════════════════════


class EveryClientSendsTheReleaseItPlansTest(unittest.TestCase):
    """§S2/AC1 — an orchestrator on ANY stack can name the release it is
    opening a cycle plan for: each client's own `plan-file --release`, run as
    a real subprocess against a recording board double, puts that release on
    the body it POSTs to the plans route."""

    AGENT = "plan-file-release-fleet-agent"
    CR = "CR-121-FLEET"

    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="plan-file-release-fleet-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        self.board = RecordingBoard()
        self.addCleanup(self.board.close)
        self.key = "plan-file-release-fleet-key"
        self.plans_path = f"/api/v2/projects/{self.key}{PLANS_PATH_SUFFIX}"
        (Path(self.tmpdir) / ".env").write_text(
            f"CRUCIBLE_PROJECT_KEY={self.key}\n"
            f"CRUCIBLE_PROJECT_NAME=plan-file-release-fleet-project\n")

    def _plan_file(self, client):
        script = CLIENT_FILES[client]
        declare_and_require_board(self.tmpdir, self.board.url, Path(script).name)
        env = {k: v for k, v in os.environ.items() if k not in ENV_KEYS}
        return subprocess.run(
            [sys.executable, str(script), VERB, "--cr", self.CR,
             "--title", "the fleet under test", "--cycle", "red-green",
             "--cycle-kind", "red-green", "--wave", "6",
             "--agent", self.AGENT, "--project-dir", self.tmpdir,
             RELEASE_FLAG, RELEASE_LABEL],
            cwd=self.tmpdir, env=env, capture_output=True, text=True,
            timeout=120)

    def test_every_client_posts_its_plan_file_with_the_declared_release(self):
        self.assertTrue(CLIENTS, "the fleet table names no client")
        for client in CLIENTS:
            with self.subTest(client=client):
                self.board.answer(
                    "POST", self.plans_path,
                    {"ok": True, "planId": 1, "cr": self.CR, "status": "open",
                     "cycles": [{"label": "red-green", "id": 7}]},
                    times=1)
                before = len(self.board.posts())

                run = self._plan_file(client)

                self.assertEqual(
                    run.returncode, 0,
                    f"{client}: `{VERB} {RELEASE_FLAG} {RELEASE_LABEL}` must "
                    f"succeed; stdout={run.stdout.strip()[:600]!r} "
                    f"stderr={run.stderr.strip()[:600]!r}")
                bodies = [body for path, body in self.board.posts()[before:]
                          if path == self.plans_path]
                self.assertEqual(
                    [(body.get("cr"), body.get("release")) for body in bodies],
                    [(self.CR, RELEASE_LABEL)],
                    f"{client}: exactly one plan-file POST, carrying the "
                    f"declared release as its own `release`; got {bodies!r}")


# ═══════════════════════════════════════════════════════════════════════════
# §S2 — the wire: the declared release reaches the POST body
# ═══════════════════════════════════════════════════════════════════════════
#
# Recorded at the TRANSPORT seam (`_post`) by `_PlanFileWireTestBase`
# (plan_file_names_the_release_it_plans_helpers).


class PlanFileCarriesTheDeclaredReleaseTest(_PlanFileWireTestBase):

    def test_the_declared_release_rides_the_plan_file_body_as_its_own_field(self):
        payload = self.the_one_plan_file_payload(RELEASE_FLAG, RELEASE_LABEL)

        self.assertEqual(
            payload.get("release"), RELEASE_LABEL,
            f"the release must ride as the body's own top-level `release` — "
            f"the field the route reads to perform cr-plan's queue write; got "
            f"{payload!r}")
        # BOUND — the flag ADDS a field; it re-homes none of the existing ones.
        self.assertEqual(
            (payload.get("cr"), payload.get("title"), payload.get("wave"),
             payload.get("agentId"), payload.get("cycles")),
            (self.CR, "the wire under test", "6", self.AGENT,
             [{"label": "red-green", "kind": "red-green"}]),
            f"every field plan-file already sends must arrive unchanged beside "
            f"the new one; got {payload!r}")

    def test_a_label_the_client_cannot_recognise_is_sent_verbatim(self):
        payload = self.the_one_plan_file_payload(RELEASE_FLAG, VERBATIM_LABEL)

        self.assertEqual(
            payload.get("release"), VERBATIM_LABEL,
            f"the label travels VERBATIM — the client never normalises a "
            f"pre-release suffix, strips a prefix, or otherwise rewrites what "
            f"the caller declared (§S9 puts no business rule in a client); got "
            f"{payload.get('release')!r}")


class TodaysPlanFileBodySurvivesTest(_PlanFileWireTestBase):
    """The measurement behind the word "additive": every test here passes
    BEFORE the `--release` flag exists and must pass after it.

    CR-CRU-127 amends the BASELINE the word "additive" is measured against —
    a filed cycle now carries its kind — so the body pinned below states that
    contract. `--release`'s own additivity, which is what this class is for,
    is unchanged and still asserted the same way."""

    def test_without_a_release_the_body_carries_no_release_key_at_all(self):
        payload = self.the_one_plan_file_payload()

        self.assertNotIn(
            "release", payload,
            f"a plan filed without a release makes no roadmap claim: the key "
            f"is ABSENT, never null and never empty — the route branches on "
            f"its presence, and a fabricated value would register the CR into "
            f"a release nobody declared; got {payload!r}")


if __name__ == "__main__":
    unittest.main()
