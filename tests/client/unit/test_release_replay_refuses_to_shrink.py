"""A release milestone's exit status, kept honest on the paths the board still
answers: an ordinary failure stays a failure, and an applied repair that
reports a shrink stays a recorded write.

WHY THE STATUS MATTERS. The release ceremony reads each tag's outcome through
this client's exit status, and bash has exactly three buckets for a tag:
recorded, REFUSED (nothing written) and failed (`cmd_backfill_releases`,
scripts/release.sh). `EXIT_REPAIR_REFUSED` is the REFUSED bucket, and only a
board decision that wrote nothing on purpose belongs in it — today, the refused
repair (`refuse_repair`), whose own tests live beside this module.

The board no longer stores a release post's `crs`, so it no longer refuses a
replay for shrinking one; the client's relay of that refusal went with it. The
two tests below pin what that removal must not disturb: a not-ok answer that is
an ordinary failure exits 1, the bucket that prints the recovery command, and
an applied repair answering `ok` with a `shrink` exits 0 and says what it
dropped, never "REFUSED".

No network, no server, no database: `cmd_milestone` is driven directly with a
scripted `ClientOps`, the sibling idiom in this directory.

Invocation:
    python3 -m unittest tests.client.unit.test_release_replay_refuses_to_shrink -v
"""

import argparse
import contextlib
import importlib.util
import io
import unittest
from pathlib import Path
from tests.client import TEST_INSTALL_CLIENTS

REPO_ROOT = Path(__file__).resolve().parents[3]
CLIENTS_DIR = TEST_INSTALL_CLIENTS
AXI_MODULE_PATH = CLIENTS_DIR / "_crucible_axi.py"


def _load_axi():
    """Load `clients/_crucible_axi.py` by path -- the fleet's own `_axi()`
    loader idiom, and the convention every sibling test in this directory
    uses for a hyphen-named or path-loaded client module."""
    spec = importlib.util.spec_from_file_location(
        "crucible_axi_under_test_replay_shrink", AXI_MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


AXI = _load_axi()

#: The release whose replay came back smaller -- this project's first release,
#: spelled as a version rather than as a CR id.
VERSION = "0.1.0"
COMMIT = "abc1234def5678abc1234def5678abc1234def56"

#: The 2026-09-13 shape at its measured scale: the record held sixty CR ids and
#: the rebuild could still place fifty-one of them, because the `cr-merged`
#: records for the other nine had been evicted in the same retention sweep.
#: Synthetic ids, at the real scale, so "a strict subset" cannot be mistaken for
#: a two-row fixture artefact.
STORED_CRS = tuple(f"CR-SHIPPED-{n}" for n in range(1, 61))
REBUILT_CRS = STORED_CRS[:51]
LOST_CRS = STORED_CRS[51:]


class _ScriptedOps:
    """A `ClientOps` whose `post_milestone` answers with a scripted response and
    records what it was handed. Built from the real class, so a signature change
    to `ClientOps` breaks here loudly instead of being absorbed by a duck-typed
    stub."""

    def __init__(self, response, queue_crs=()):
        self.response = response
        self.milestone_calls = []
        self.emits = []
        self.ops = AXI.ClientOps(
            get=self._get,
            post=lambda path, payload: {"ok": True},
            patch=lambda path, payload: {"ok": True},
            emit=self._emit,
            context=lambda project_dir, **kw: {},
            agent_id=lambda args: "release-ceremony-1",
            project_key=lambda project_dir: "pk",
            plans_path=lambda project_dir: "/api/v2/projects/pk/plans",
            open_plans=lambda project_dir: [],
            resolve_plan=lambda *a, **kw: None,
            post_gate=lambda *a, **kw: {"ok": True},
            post_milestone=self._post_milestone,
            base_url="http://localhost:0")
        self._queue_crs = list(queue_crs)

    def _get(self, path):
        # The only GET the milestone verb makes: the registered CR queue that
        # `release_crs` intersects the ceremony's tag-range scan against.
        return {"ok": True, "entries": [{"cr": cr} for cr in self._queue_crs]}

    def _emit(self, verb, ok, data, context, warnings, legacy):
        self.emits.append((verb, ok, data, warnings))

    def _post_milestone(self, project_dir, agent_id, mtype, **kwargs):
        self.milestone_calls.append(kwargs)
        return self.response


def _args(**overrides):
    """The Namespace argparse produces for `milestone --type release …`. A
    REPLAY by default: `repair_provenance` is False, which is the path the
    ceremony's backfill takes."""
    values = {"type": "release", "label": VERSION, "commit": COMMIT,
              "cr": None, "agent": "release-ceremony-1",
              "released_at": 1752148800, "crs": ",".join(REBUILT_CRS),
              "repair_provenance": False, "packages": None}
    values.update(overrides)
    return argparse.Namespace(**values)


class AReleaseMilestoneKeepsItsExitStatusTest(unittest.TestCase):
    """A not-ok answer that is no refusal fails; an applied repair records."""

    def test_an_ordinary_failure_is_still_a_failure_and_never_the_refused_bucket(self):
        """The negative bound: an unreachable server, a rejected identity or a
        malformed body must keep landing in the ceremony's FAILED bucket, which
        is the one that prints the recovery command. A client that mapped every
        not-ok answer to REFUSED would silence real failures."""
        rec = _ScriptedOps({"ok": False, "error": "connection refused"},
                           queue_crs=STORED_CRS)
        with contextlib.redirect_stderr(io.StringIO()):
            rc = AXI.cmd_milestone(_args(), "/fake/dir", rec.ops)
        self.assertEqual(
            rc, 1,
            "a failure that wrote nothing BECAUSE it failed is not a refusal: "
            "only a board decision that wrote nothing on purpose is")

    def test_a_reported_shrink_on_an_accepted_repair_still_succeeds_and_still_says_what_it_dropped(self):
        """An opt-in `--repair-provenance` correction the board APPLIED, and
        whose answer reports a `shrink`, is a recorded write and is never
        silent about what it dropped. If the client read that `shrink` as a
        refusal, the ceremony's own repair path would report REFUSED for a
        write it actually made."""
        accepted = {"ok": True, "changed": True, "event": "evt-1",
                    "shrink": {"before": len(STORED_CRS),
                               "after": len(REBUILT_CRS),
                               "removed": list(LOST_CRS)}}
        rec = _ScriptedOps(accepted, queue_crs=STORED_CRS)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            rc = AXI.cmd_milestone(
                _args(repair_provenance=True), "/fake/dir", rec.ops)
        said = err.getvalue()
        self.assertEqual(
            rc, 0, "an applied correction is a recorded write")
        self.assertIn("SHRANK", said, "…and it is never silent")
        self.assertIn(LOST_CRS[-1], said, "…naming what it dropped")
        self.assertNotIn(
            "REFUSED", said,
            "a write that HAPPENED must not be reported as refused")


if __name__ == "__main__":
    unittest.main()
