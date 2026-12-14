"""A release milestone sends its `--crs` cross-check as the caller gave it.

The board derives a release's CRs and compares a post's `crs` with that list,
answering a difference with a `crs-differ` warning whose `onlyInCall` names the
ids the call carried and the board does not hold. So the client posts `--crs`
as given, de-duplicated in first-seen order, and never filters it against the
project's registered queue first: an id the board never registered has to
reach the post to show in `onlyInCall`.

The milestone envelope names that list `crsChecked`, so a reader cannot take
the call's list for the release's own.

No network, no server, no database: `cmd_milestone` is driven directly with a
scripted `ClientOps`, the sibling idiom in this directory.

Invocation:
    python3 -m unittest tests.client.unit.test_a_release_milestone_sends_its_crs_cross_check_as_given -v
"""

import argparse
import contextlib
import io
import unittest

from tests.client import load_client

AXI = load_client("_crucible_axi.py")

LABEL = "0.4.0"
COMMIT = "e" * 40
#: The only CR the project's queue registered.
QUEUED_CRS = ("SHIPPED-1",)
#: What the ceremony found: a registered id, an unregistered one, and a repeat.
CALL_FLAG = "SHIPPED-1, UNREGISTERED-99,SHIPPED-1"
SENT_CRS = ["SHIPPED-1", "UNREGISTERED-99"]


class _ScriptedOps:
    """A `ClientOps` whose `post_milestone` answers `ok` and records what it was
    handed. Built from the real class, so a signature change to `ClientOps`
    breaks here loudly."""

    def __init__(self):
        self.milestone_calls = []
        self.emits = []
        self.ops = AXI.ClientOps(
            get=lambda path: {"ok": True,
                              "entries": [{"cr": cr} for cr in QUEUED_CRS]},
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

    def _emit(self, verb, ok, data, context, warnings, legacy):
        self.emits.append((verb, ok, data, warnings))

    def _post_milestone(self, project_dir, agent_id, mtype, **kwargs):
        self.milestone_calls.append(kwargs)
        return {"ok": True, "changed": True, "event": "evt-9"}


def _post(crs):
    """Drive one ordinary `milestone --type release` call; answer (exit status,
    scripted ops)."""
    rec = _ScriptedOps()
    args = argparse.Namespace(
        type="release", label=LABEL, commit=COMMIT, cr=None,
        agent="release-ceremony-1", released_at=1797163200, crs=crs,
        repair_provenance=False, packages=None)
    with contextlib.redirect_stderr(io.StringIO()):
        rc = AXI.cmd_milestone(args, "/fake/dir", rec.ops)
    return rc, rec


class AReleaseMilestoneSendsItsCrsCrossCheckAsGivenTest(unittest.TestCase):

    def test_an_id_the_queue_does_not_hold_reaches_the_post_de_duplicated(self):
        rc, rec = _post(CALL_FLAG)
        self.assertEqual(rc, 0)
        self.assertEqual(rec.milestone_calls[0]["crs"], SENT_CRS)

    def test_the_envelope_names_the_calls_list_crs_checked(self):
        _rc, rec = _post(CALL_FLAG)
        data = rec.emits[0][2]
        self.assertEqual(data.get("crsChecked"), SENT_CRS)
        self.assertNotIn("crs", data)

    def test_a_post_with_no_crs_sends_none_and_echoes_none(self):
        _rc, rec = _post(None)
        self.assertIsNone(rec.milestone_calls[0]["crs"])
        self.assertNotIn("crsChecked", rec.emits[0][2])


if __name__ == "__main__":
    unittest.main()
