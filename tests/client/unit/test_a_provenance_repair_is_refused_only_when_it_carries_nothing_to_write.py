"""A provenance repair is refused before the wire only when it carries nothing
the board writes.

A repair (`milestone --type release --repair-provenance`) writes what it
carries: a `--released-at` date and a non-empty `--packages` list. Its `--crs`
is only the cross-check, which the board compares with the list it derives and
never stores, so `--crs` neither blocks a repair nor makes one worth posting:

    --released-at, with a --crs     reaches the wire, whatever the --crs holds
    --crs alone                     refused: nothing posted, the refused-repair
                                    exit status, the refusal named on stderr and
                                    carried as a `repair-refused` warning

No network, no server, no database: `cmd_milestone` is driven directly with a
scripted `ClientOps`, the sibling idiom in this directory.

Invocation:
    python3 -m unittest tests.client.unit.test_a_provenance_repair_is_refused_only_when_it_carries_nothing_to_write -v
"""

import argparse
import contextlib
import io
import unittest

from tests.client import load_client

AXI = load_client("_crucible_axi.py")

LABEL = "0.1.0"
COMMIT = "abc1234def5678abc1234def5678abc1234def56"
RELEASED_AT = 1752148800
#: The ids the ceremony's tag-range scan found.
CALL_CRS = ("SHIPPED-1", "SHIPPED-2")


class _ScriptedOps:
    """A `ClientOps` whose `post_milestone` answers `ok` and records what it was
    handed. `queue_crs` is what the project's registered queue answers, for a
    client that reads it. Built from the real class, so a signature change to
    `ClientOps` breaks here loudly."""

    def __init__(self, queue_crs=()):
        self.milestone_calls = []
        self.emits = []
        self._queue_crs = list(queue_crs)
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

    def _get(self, path):
        return {"ok": True, "entries": [{"cr": cr} for cr in self._queue_crs]}

    def _emit(self, verb, ok, data, context, warnings, legacy):
        self.emits.append((verb, ok, data, warnings))

    def _post_milestone(self, project_dir, agent_id, mtype, **kwargs):
        self.milestone_calls.append(kwargs)
        return {"ok": True, "changed": True, "event": "evt-1"}


def _repair(rec, **overrides):
    """Drive one `milestone --type release --repair-provenance` call; answer
    (exit status, stderr)."""
    values = {"type": "release", "label": LABEL, "commit": COMMIT,
              "cr": None, "agent": "release-ceremony-1",
              "released_at": None, "crs": None, "repair_provenance": True,
              "packages": None}
    values.update(overrides)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        rc = AXI.cmd_milestone(argparse.Namespace(**values), "/fake/dir",
                               rec.ops)
    return rc, err.getvalue()


class AProvenanceRepairIsRefusedOnlyWhenItCarriesNothingToWriteTest(unittest.TestCase):

    def test_a_dated_repair_reaches_the_wire_when_the_queue_knows_none_of_its_crs(self):
        rec = _ScriptedOps(queue_crs=[])
        rc, said = _repair(rec, released_at=RELEASED_AT,
                           crs=",".join(CALL_CRS))
        self.assertEqual(len(rec.milestone_calls), 1, f"Said: {said!r}")
        self.assertEqual(rec.milestone_calls[0]["released_at"], RELEASED_AT)
        self.assertTrue(rec.milestone_calls[0]["repair_provenance"])
        self.assertEqual(rc, 0, f"Said: {said!r}")
        self.assertNotIn("REFUSED", said)

    def test_a_repair_carrying_only_crs_is_refused_with_nothing_posted(self):
        rec = _ScriptedOps(queue_crs=CALL_CRS)
        rc, said = _repair(rec, crs=",".join(CALL_CRS))
        self.assertEqual(rec.milestone_calls, [])
        self.assertEqual(rc, AXI.EXIT_REPAIR_REFUSED)
        self.assertIn(f"milestone: REFUSED to repair type=release label={LABEL}",
                      said)
        warnings = [w for (_verb, _ok, _data, ws) in rec.emits for w in ws or []]
        self.assertEqual([w.get("code") for w in warnings], ["repair-refused"])
        self.assertEqual(rec.emits[0][2]["recorded"], False)


if __name__ == "__main__":
    unittest.main()
