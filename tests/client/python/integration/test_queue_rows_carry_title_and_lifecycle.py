"""CR-CRU-147 §S3 RED tests — queue rows carry title and a nullable lifecycle
column (Ruling 3, gap-analysis box: "queue rows use a null column, not an
omitted key").

Today `build_queue_rows` (clients/_crucible_axi.py) emits ONLY
`{cr, wave, status, planId}` per row. §S3's two ACs require every row to gain
two more keys:

  - `title`  — the entry's title, verbatim (null when the entry has none,
    same idiom `planId` already uses).
  - `lifecycle` — the DEAD entry's lifecycle STATE string (`VOID` or
    `SUPERSEDED`), never the whole lifecycle object and never the reason or
    successor folded in; null for a live entry (no `lifecycle` key at all).
    Never an invented state.

The existing four keys keep their names, order and values (§S3's second AC):
this is an ADDITIVE change to the row shape, not a replacement, and the Risk
box is explicit that `status` stays the DERIVED value even for a dead row —
lifecycle is a second axis, never folded into it.

The PURE suite driving `build_queue_rows` directly lives in
`tests/client/unit/test_a_queue_row_carries_its_title_and_lifecycle.py`.
This file holds the end-to-end half:

`QueueVerbCarriesTitleAndLifecycleEndToEndTest` — the real `queue` verb
   (python-crucible.py, a genuine subprocess) driven against a fake board
   (`RecordingBoard`) whose queue answer holds one live CR, one voided CR
   and one superseded CR, in the server's shape.
   The verb's TOON stdout is decoded with `clients/toon.py`'s OWN decoder
   (never a third-party one), and the rows' one shared key set, per-row
   title/lifecycle, and the dead rows' still-DERIVED `status` are all
   asserted.

RED today (measured against `build_queue_rows` in
`clients/_crucible_axi.py`): every row `build_queue_rows` returns carries ONLY `cr`/`wave`/`status`/`planId` —
`row["title"]`/`row["lifecycle"]` raise `KeyError` on every row, in every
test below, including through the real `queue` verb's own decoded output.

Invocation:
    python3 -m unittest tests.client.python.integration.test_queue_rows_carry_title_and_lifecycle
"""

import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path

from tests.client.client_fleet_envelope_census_helpers import (  # noqa: E402
    declare_and_require_board,
)
from tests.client.live_run_harness import (
    MILESTONES_ANSWER, QUEUE_ANSWER, RecordingBoard)
from tests.client import TEST_INSTALL_CLIENTS

REPO_ROOT = Path(__file__).resolve().parents[4]
CLIENTS_DIR = TEST_INSTALL_CLIENTS
AXI_MODULE_PATH = CLIENTS_DIR / "_crucible_axi.py"
PYTHON_CLIENT_PATH = CLIENTS_DIR / "python-crucible.py"
TOON_PATH = CLIENTS_DIR / "toon.py"

# The env keys the fleet's `context` block reads — cleared before every
# subprocess drive so an ambient orchestrator session can never colour the
# envelope under test (the same idiom `test_plan_file_names_the_release_it_
# plans.py` uses).
ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID",
            "WORKFLOW_CYCLE", "CRUCIBLE_AGENT_ID", "CRUCIBLE_PROJECT_KEY")


def _load_module_by_path(path, module_name):
    """Load a hyphen-named client (or the shared module) by file path — the
    fleet harness idiom (mirrors `_load_module_by_path` in
    `test_plan_file_names_the_release_it_plans.py`)."""
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ═══════════════════════════════════════════════════════════════════════════
# §S3 — the `queue` verb end-to-end, against a fake board
# ═══════════════════════════════════════════════════════════════════════════

RELEASE_LABEL = "9.9.9"


class QueueVerbCarriesTitleAndLifecycleEndToEndTest(unittest.TestCase):
    """§S3 end-to-end (both ACs, "wire the call path") — the REAL `queue`
    verb (`clients/python-crucible.py`, a genuine subprocess, never a stub)
    driven against a fake board (`RecordingBoard`) whose `GET …/queue`
    answers, in the server's own shape (`QueueEntry`, src/types.ts), one live
    CR, one VOID CR and one SUPERSEDED CR — the answer the real board gives
    once `cr-void` and `cr-supersede` are posted (that server half is held in
    bun by `roadmap-registration-routes.test.ts`, and the stored title by
    `queue-registration.test.ts`). The verb's TOON stdout is decoded with
    `clients/toon.py`'s OWN decoder (never a third-party one), and the
    decoded table's header — every row's shared key set — plus each row's
    title/lifecycle and the dead rows' still-DERIVED `status` are asserted."""

    ORCHESTRATOR = "cr147-c2-queue-e2e-orchestrator"
    LIVE_CR = "CR-Q147-LIVE"
    VOID_CR = "CR-Q147-VOID"
    SUPERSEDED_CR = "CR-Q147-SUPERSEDED"
    SUCCESSOR_CR = "CR-Q147-SUCCESSOR"
    WAVE = "1"
    LIVE_TITLE = "the live cr keeps working"
    VOID_TITLE = "the voided cr is abandoned"
    SUPERSEDED_TITLE = "the superseded cr moved on"
    VOID_REASON = "duplicated by another effort"

    @classmethod
    def setUpClass(cls):
        cls._tmpdir = tempfile.mkdtemp(prefix="cr147-c2-queue-e2e-")
        cls.board = RecordingBoard()
        cls.base = cls.board.url
        cls.key = str(uuid.uuid4())
        at_ms = int(time.time() * 1000)
        entries = []
        for seq, (cr, title) in enumerate(
                ((cls.LIVE_CR, cls.LIVE_TITLE),
                 (cls.VOID_CR, cls.VOID_TITLE),
                 (cls.SUPERSEDED_CR, cls.SUPERSEDED_TITLE)), start=1):
            entries.append({"cr": cr, "title": title, "wave": cls.WAVE,
                            "dependsOn": [], "status": "PENDING",
                            "seq": seq, "release": RELEASE_LABEL})
        entries[1]["lifecycle"] = {"state": "VOID", "reason": cls.VOID_REASON,
                                   "at": at_ms, "author": cls.ORCHESTRATOR}
        entries[2]["lifecycle"] = {"state": "SUPERSEDED",
                                   "by": cls.SUCCESSOR_CR, "at": at_ms,
                                   "author": cls.ORCHESTRATOR}
        queue = dict(QUEUE_ANSWER, entries=entries)
        cls.board.answer("GET", f"/api/v2/projects/{cls.key}/queue", queue)
        cls.board.answer("GET", f"/api/v2/projects/{cls.key}/milestones",
                         MILESTONES_ANSWER, prefix=True)

        cls.project_dir = os.path.join(cls._tmpdir, "project")
        os.makedirs(cls.project_dir)
        Path(cls.project_dir, ".env").write_text(
            f"CRUCIBLE_PROJECT_KEY={cls.key}\n")
        cls.toon = _load_module_by_path(
            TOON_PATH, "cr147_c2_queue_e2e_toon")

    @classmethod
    def tearDownClass(cls):
        cls.board.close()
        shutil.rmtree(cls._tmpdir, ignore_errors=True)

    def _run_queue_verb(self):
        # CR-CRU-139 §S2 — the board is declared in the fixture's OWN project
        # file, and the interlock refuses the spawn unless the client would
        # really resolve it — this read must land on the SCRATCH board, never
        # the shipped default (which on this machine is production).
        declare_and_require_board(self.project_dir, self.base,
                                  "python-crucible.py")
        env = {k: v for k, v in os.environ.items() if k not in ENV_KEYS}
        run = subprocess.run(
            [sys.executable, str(PYTHON_CLIENT_PATH), "queue",
             "--project-dir", self.project_dir],
            cwd=str(REPO_ROOT), env=env, capture_output=True, text=True,
            timeout=120)
        self.assertEqual(
            run.returncode, 0,
            f"the `queue` verb must succeed against the ephemeral board; "
            f"exit={run.returncode} stdout={run.stdout.strip()[:600]!r} "
            f"stderr={run.stderr.strip()[:600]!r}")
        decoded = self.toon.decode(run.stdout)
        self.assertIn(
            "axi", decoded,
            f"`queue` must answer with a TOON-AXI envelope; got "
            f"stdout={run.stdout!r}")
        rows = decoded["axi"].get("queue")
        self.assertIsInstance(
            rows, list,
            f"the `queue` field must decode as a list of rows; got "
            f"{rows!r} from stdout={run.stdout!r}")
        return rows

    def test_queue_verb_header_and_rows_carry_title_and_lifecycle_end_to_end(self):
        rows = self._run_queue_verb()
        by_cr = {row.get("cr"): row for row in rows}

        for cr in (self.LIVE_CR, self.VOID_CR, self.SUPERSEDED_CR):
            self.assertIn(
                cr, by_cr,
                f"the ephemeral board's {cr} must appear in the decoded "
                f"`queue` rows; got crs={sorted(k for k in by_cr if k)!r}")

        # §S3/AC1 — the table's header IS every row's shared key set (a
        # uniform TOON table round-trips that way); a table with two
        # different key sets across rows never decodes as one construct.
        key_sets = {frozenset(row.keys()) for row in rows}
        self.assertEqual(
            len(key_sets), 1,
            f"the decoded `queue` rows must round-trip as a UNIFORM TOON "
            f"table — every row the same key set; got "
            f"{[sorted(ks) for ks in key_sets]!r}")

        live_row = by_cr[self.LIVE_CR]
        void_row = by_cr[self.VOID_CR]
        superseded_row = by_cr[self.SUPERSEDED_CR]

        # §S3/AC1 — title, verbatim per row.
        self.assertEqual(
            live_row.get("title"), self.LIVE_TITLE,
            f"the live cr's row must carry its board title verbatim; got "
            f"{live_row!r}")
        self.assertEqual(
            void_row.get("title"), self.VOID_TITLE,
            f"the voided cr's row must still carry its title (the record "
            f"survives — §S1); got {void_row!r}")
        self.assertEqual(
            superseded_row.get("title"), self.SUPERSEDED_TITLE,
            f"the superseded cr's row must still carry its title; got "
            f"{superseded_row!r}")

        # §S3/AC1/Ruling 3 — lifecycle: null for the live row, the exact
        # state for the dead rows, never an invented value.
        self.assertIsNone(
            live_row.get("lifecycle"),
            f"the live cr's row must carry lifecycle=None; got "
            f"{live_row!r}")
        self.assertEqual(
            void_row.get("lifecycle"), "VOID",
            f"the voided cr's row must carry lifecycle='VOID'; got "
            f"{void_row!r}")
        self.assertEqual(
            superseded_row.get("lifecycle"), "SUPERSEDED",
            f"the superseded cr's row must carry lifecycle='SUPERSEDED' "
            f"(the successor never folds into this cell); got "
            f"{superseded_row!r}")

        # §S3/AC2 + Risk box — the dead rows' `status` field stays the
        # DERIVED value; lifecycle is a second axis and must never replace
        # it. Neither dead cr has an open plan, so the derived status is
        # PENDING, same as the live cr's.
        self.assertEqual(
            void_row.get("status"), "PENDING",
            f"a VOID cr's `status` FIELD must stay the DERIVED value "
            f"(PENDING, no open plan) — lifecycle must never replace it; "
            f"got {void_row!r}")
        self.assertEqual(
            superseded_row.get("status"), "PENDING",
            f"a SUPERSEDED cr's `status` FIELD must stay the DERIVED value "
            f"(PENDING, no open plan) — lifecycle must never replace it; "
            f"got {superseded_row!r}")

        # §S3/AC2 — the existing keys keep their today values, untouched.
        self.assertEqual(
            (live_row.get("wave"), live_row.get("status")),
            (self.WAVE, "PENDING"),
            f"the live row's existing `wave`/`status` fields must be "
            f"untouched by the new columns; got {live_row!r}")


if __name__ == "__main__":
    unittest.main()
