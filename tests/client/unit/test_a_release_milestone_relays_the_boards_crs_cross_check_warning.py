"""A release milestone relays the board's `crs` cross-check warning.

The board never stores a release post's `crs`. It compares the list with the
one it derives for the release, as sets, after the write. When they differ it
answers `POST /api/v2/milestones` with `ok: true` and

    warnings   [{code: "crs-differ", detail: "release <R>: --crs differs from
                the board's list — only in the call: <a, b>; only on the
                board: <c>"}]
    crsDiffer  {onlyInCall: […], onlyOnBoard: […]}

An empty side reads `none`. With no difference, or no `crs`, it answers no such
warning. A repair's `crs` is the same cross-check.

The client's `milestone` relays that warning:

    envelope  the warning, verbatim, in `warnings`
    stderr    one line, "milestone: warning — <detail>"
    exit      0, since the write happened

and says nothing of the kind when the board sent no such warning.

No network, no server, no database: `cmd_milestone` is driven directly with a
scripted `ClientOps` whose `post_milestone` answers the board's exact body.

Invocation:
    python3 -m unittest tests.client.unit.test_a_release_milestone_relays_the_boards_crs_cross_check_warning -v
"""

import argparse
import contextlib
import importlib.util
import io
import unittest

from tests.client import TEST_INSTALL_CLIENTS

AXI_MODULE_PATH = TEST_INSTALL_CLIENTS / "_crucible_axi.py"


def _load_axi():
    """Load `_crucible_axi.py` from the test install by path, the idiom every
    sibling test in this directory uses."""
    spec = importlib.util.spec_from_file_location(
        "crucible_axi_under_test_crs_cross_check", AXI_MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


AXI = _load_axi()

LABEL = "0.4.0"
COMMIT = "d" * 40
#: The CRs the project's queue registered; `release_crs` keeps only these.
QUEUED_CRS = ("SHIPPED-1", "SHIPPED-2", "SHIPPED-3")
#: What the ceremony's tag-range scan found, and so what the call sends.
CALL_CRS = ("SHIPPED-1", "SHIPPED-2")
WARNING_PREFIX = "milestone: warning — "

#: The board's detail when the call names SHIPPED-2 and the board's derived
#: list holds SHIPPED-1 and SHIPPED-3 instead.
TWO_SIDED_DETAIL = (f"release {LABEL}: --crs differs from the board's list — "
                    "only in the call: SHIPPED-2; only on the board: SHIPPED-3")
#: The board's detail when the call names everything the board holds and more:
#: the board's side is empty, and reads `none`.
ONE_SIDED_DETAIL = (f"release {LABEL}: --crs differs from the board's list — "
                    "only in the call: SHIPPED-1, SHIPPED-2; only on the board: "
                    "none")


class _ScriptedOps:
    """A `ClientOps` whose `post_milestone` answers a scripted response and
    records what it was handed. Built from the real class, so a signature
    change to `ClientOps` breaks here loudly."""

    def __init__(self, response):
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

    def _get(self, path):
        # The registered CR queue `release_crs` intersects `--crs` against.
        return {"ok": True, "entries": [{"cr": cr} for cr in QUEUED_CRS]}

    def _emit(self, verb, ok, data, context, warnings, legacy):
        self.emits.append((verb, ok, data, warnings))

    def _post_milestone(self, project_dir, agent_id, mtype, **kwargs):
        self.milestone_calls.append(kwargs)
        return self.response


def _args(**overrides):
    """The Namespace argparse produces for `milestone --type release --label
    0.4.0 --commit <sha> --crs SHIPPED-1,SHIPPED-2`: an ordinary release post,
    not a repair, unless overridden."""
    values = {"type": "release", "label": LABEL, "commit": COMMIT,
              "cr": None, "agent": "release-ceremony-1",
              "released_at": 1797163200, "crs": ",".join(CALL_CRS),
              "repair_provenance": False, "packages": None}
    values.update(overrides)
    return argparse.Namespace(**values)


def _differing_answer(detail, only_in_call, only_on_board, changed=True):
    """The board's answer to a release post whose `crs` differs from the list it
    derives: ok, the `crs-differ` warning, and `crsDiffer` naming each side."""
    return {"ok": True, "changed": changed, "event": "evt-7",
            "warnings": [{"code": "crs-differ", "detail": detail}],
            "crsDiffer": {"onlyInCall": list(only_in_call),
                          "onlyOnBoard": list(only_on_board)}}


def _matching_answer():
    """The board's answer when the call's `crs` matches its derived list, or
    the call sent none: ok, and no warning at all."""
    return {"ok": True, "changed": True, "event": "evt-7"}


def _run(response, **overrides):
    """Drive `cmd_milestone` once; answer (exit status, stderr, scripted ops)."""
    rec = _ScriptedOps(response)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        rc = AXI.cmd_milestone(_args(**overrides), "/fake/dir", rec.ops)
    return rc, err.getvalue(), rec


def _warning_lines(stderr):
    """Every stderr line that relays a board warning."""
    return [line for line in stderr.splitlines()
            if line.startswith(WARNING_PREFIX)]


class AReleaseMilestoneRelaysTheCrsCrossCheckWarningTest(unittest.TestCase):
    """The board accepted the release and said its `crs` differs from the list
    it derives: the client records the write and relays the difference on both
    channels."""

    def test_a_differing_crs_exits_zero_because_the_write_happened(self):
        rc, said, rec = _run(_differing_answer(
            TWO_SIDED_DETAIL, ["SHIPPED-2"], ["SHIPPED-3"]))
        self.assertEqual(
            rc, 0,
            f"the board recorded the release; a cross-check difference is a "
            f"warning, never a failure. Said: {said!r}")
        self.assertEqual(len(rec.milestone_calls), 1, "exactly one post")
        self.assertEqual(
            rec.milestone_calls[0]["crs"], list(CALL_CRS),
            "the call still sends the ceremony's list, as the cross-check")

    def test_a_differing_crs_puts_the_boards_warning_verbatim_in_the_envelope(self):
        _rc, _said, rec = _run(_differing_answer(
            TWO_SIDED_DETAIL, ["SHIPPED-2"], ["SHIPPED-3"]))
        self.assertEqual(len(rec.emits), 1, "one verb, one envelope")
        verb, ok, _data, warnings = rec.emits[0]
        self.assertEqual(verb, "milestone")
        self.assertIs(ok, True, "the envelope reports the recorded write as ok")
        self.assertEqual(
            list(warnings or []),
            [{"code": "crs-differ", "detail": TWO_SIDED_DETAIL}],
            "the envelope carries the board's warning exactly once, its code "
            "and detail unchanged")

    def test_a_differing_crs_prints_one_warning_line_naming_the_boards_detail(self):
        _rc, said, _rec = _run(_differing_answer(
            TWO_SIDED_DETAIL, ["SHIPPED-2"], ["SHIPPED-3"]))
        self.assertEqual(
            _warning_lines(said), [WARNING_PREFIX + TWO_SIDED_DETAIL],
            f"stderr carries exactly one warning line, the board's detail "
            f"after 'milestone: warning — '. Said: {said!r}")

    def test_an_empty_side_is_relayed_as_the_board_words_it(self):
        rc, said, rec = _run(_differing_answer(
            ONE_SIDED_DETAIL, ["SHIPPED-1", "SHIPPED-2"], []))
        self.assertEqual(rc, 0)
        self.assertEqual(
            _warning_lines(said), [WARNING_PREFIX + ONE_SIDED_DETAIL],
            f"the detail reaches stderr as the board sent it. Said: {said!r}")
        self.assertEqual(
            list(rec.emits[0][3] or []),
            [{"code": "crs-differ", "detail": ONE_SIDED_DETAIL}])

    def test_a_replayed_post_the_board_did_not_change_still_relays_the_warning(self):
        rc, said, rec = _run(_differing_answer(
            TWO_SIDED_DETAIL, ["SHIPPED-2"], ["SHIPPED-3"], changed=False))
        self.assertEqual(rc, 0, "a replay the board accepted is recorded")
        self.assertEqual(
            _warning_lines(said), [WARNING_PREFIX + TWO_SIDED_DETAIL],
            f"the difference is relayed whether or not the post changed the "
            f"record. Said: {said!r}")
        self.assertEqual(
            list(rec.emits[0][3] or []),
            [{"code": "crs-differ", "detail": TWO_SIDED_DETAIL}])

    def test_a_repair_whose_crs_differs_relays_the_same_warning(self):
        rc, said, rec = _run(
            _differing_answer(TWO_SIDED_DETAIL, ["SHIPPED-2"], ["SHIPPED-3"]),
            repair_provenance=True, packages="npm:crucible:0.4.0")
        self.assertEqual(
            rc, 0,
            f"a repair the board applied is a recorded write, its crs only the "
            f"cross-check. Said: {said!r}")
        self.assertIs(rec.milestone_calls[0]["repair_provenance"], True)
        self.assertEqual(
            _warning_lines(said), [WARNING_PREFIX + TWO_SIDED_DETAIL],
            f"a repair's cross-check difference is relayed like a post's. "
            f"Said: {said!r}")
        self.assertEqual(
            list(rec.emits[0][3] or []),
            [{"code": "crs-differ", "detail": TWO_SIDED_DETAIL}])


class AReleaseMilestoneWithNoDifferenceSaysNoWarningTest(unittest.TestCase):
    """The board sent no `crs-differ` warning: the client prints none and its
    envelope carries none."""

    def test_a_matching_crs_prints_no_warning_line_and_carries_no_warning(self):
        rc, said, rec = _run(_matching_answer())
        self.assertEqual(rc, 0)
        self.assertEqual(
            _warning_lines(said), [],
            f"no warning from the board, no warning line. Said: {said!r}")
        self.assertEqual(len(rec.emits), 1)
        self.assertEqual(list(rec.emits[0][3] or []), [],
                         "no warning from the board, none in the envelope")

    def test_a_post_with_no_crs_prints_no_warning_line_and_carries_no_warning(self):
        rc, said, rec = _run(_matching_answer(), crs=None)
        self.assertEqual(rc, 0)
        self.assertIsNone(
            rec.milestone_calls[0]["crs"],
            "a post with no --crs sends no crs to cross-check")
        self.assertEqual(_warning_lines(said), [])
        self.assertEqual(list(rec.emits[0][3] or []), [])


if __name__ == "__main__":
    unittest.main()
