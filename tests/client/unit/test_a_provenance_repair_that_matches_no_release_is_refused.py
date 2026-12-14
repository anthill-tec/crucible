"""A provenance repair the board refuses because it matched no recorded release
is reported by the client as a refused repair: nothing recorded, the refusal
named on both channels, and the refused-repair exit status.

The board's refusal is `POST /api/v2/milestones` answering HTTP 409 with

    error        "release <label> repair refused: no recorded release of
                  <label> has commit <commit>; it holds <c1>, <c2>"
    heldCommits  the commits the board holds for the label, in record order
    help         ["milestone --type release --label <label>
                   --repair-provenance --commit <sha> …"]

and the client reports it through the refused-repair path its other two
refusals already take (an empty derivation, a lossy replay):

    stderr    one line, "milestone: REFUSED to repair type=release
              label=<label> — <detail>"
    envelope  `refused: true`, `recorded: false`, one warning
              `{code: "repair-unmatched", detail}` whose detail names the label
              and the held commits, and a `help` holding the `--commit <sha>`
              form
    exit      `EXIT_REPAIR_REFUSED`, the status the release ceremony buckets
              as "REFUSED (nothing written)".

No network, no server, no database: `cmd_milestone` is driven directly with a
scripted `ClientOps` whose `post_milestone` answers what the client's own HTTP
layer (`http_request`) makes of that 409 — `ok: false`, `error` as
`HTTP 409: <body>`, and the body's other keys carried beside it.

Invocation:
    python3 -m unittest tests.client.unit.test_a_provenance_repair_that_matches_no_release_is_refused -v
"""

import argparse
import contextlib
import importlib.util
import io
import json
import unittest

from tests.client import TEST_INSTALL_CLIENTS

AXI_MODULE_PATH = TEST_INSTALL_CLIENTS / "_crucible_axi.py"


def _load_axi():
    """Load `_crucible_axi.py` from the test install by path, the idiom every
    sibling test in this directory uses."""
    spec = importlib.util.spec_from_file_location(
        "crucible_axi_under_test_repair_unmatched", AXI_MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


AXI = _load_axi()

LABEL = "1.0.0"
NEWER_COMMIT = "a" * 40
OLDER_COMMIT = "b" * 40
UNKNOWN_COMMIT = "c" * 40
QUEUED_CRS = ("SHIPPED-1", "SHIPPED-2")
STDERR_PREFIX = f"milestone: REFUSED to repair type=release label={LABEL} — "
COMMIT_HELP_FORM = "--commit <sha>"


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
    1.0.0 --repair-provenance`, with no `--commit` unless one is given."""
    values = {"type": "release", "label": LABEL, "commit": None,
              "cr": None, "agent": "release-ceremony-1",
              "released_at": 1797163200, "crs": ",".join(QUEUED_CRS),
              "repair_provenance": True, "packages": None}
    values.update(overrides)
    return argparse.Namespace(**values)


def _board_refusal(label, held, commit=None, holds=None):
    """The board's 409 body for a repair that matched nothing, as the client's
    HTTP layer hands it on: `error` rendered as `HTTP 409: <body>`, every
    other key of the body carried beside it. `holds` replaces the error's
    closing clause when the board words it otherwise."""
    names = (f"has commit {commit}" if commit is not None
             else "has the commit it names (none was given)")
    if holds is None:
        holds = (f"it holds {', '.join(held)}" if held
                 else "it holds no delivered release")
    body = {"ok": False,
            "error": (f"release {label} repair refused: no recorded release "
                      f"of {label} {names}; {holds}"),
            "heldCommits": list(held),
            "help": [f"milestone --type release --label {label} "
                     f"--repair-provenance --commit <sha> …"]}
    return {"ok": False, "error": f"HTTP 409: {json.dumps(body)}",
            "heldCommits": body["heldCommits"], "help": body["help"]}


def _run(response, **overrides):
    """Drive `cmd_milestone` once; answer (exit status, stderr, scripted ops)."""
    rec = _ScriptedOps(response)
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        rc = AXI.cmd_milestone(_args(**overrides), "/fake/dir", rec.ops)
    return rc, err.getvalue(), rec


class AnUnmatchedRepairIsReportedAsRefusedTest(unittest.TestCase):
    """The board refused the repair because it matched no recorded release:
    the client reports a refused repair, not a recorded write and not a
    failure."""

    def test_a_repair_with_no_commit_the_board_refuses_exits_with_the_refused_repair_status(self):
        rc, said, rec = _run(_board_refusal(LABEL, [NEWER_COMMIT]))

        self.assertEqual(
            rc, AXI.EXIT_REPAIR_REFUSED,
            f"a repair the board refused wrote nothing and failed at nothing; "
            f"got exit {rc}. Said: {said!r}")
        self.assertEqual(len(rec.milestone_calls), 1, "the board was asked once")
        self.assertIs(rec.milestone_calls[0]["repair_provenance"], True)
        self.assertIsNone(rec.milestone_calls[0]["commit"])
        self.assertEqual(rec.milestone_calls[0]["label"], LABEL)

    def test_the_refusal_is_one_stderr_line_naming_the_label_and_the_held_commits(self):
        _rc, said, _rec = _run(
            _board_refusal(LABEL, [NEWER_COMMIT, OLDER_COMMIT], UNKNOWN_COMMIT),
            commit=UNKNOWN_COMMIT)

        lines = [line for line in said.splitlines() if line.strip()]
        self.assertEqual(
            len(lines), 1,
            f"the refusal is ONE stderr line, never beside an ok= line; got {lines!r}")
        self.assertTrue(
            lines[0].startswith(STDERR_PREFIX),
            f"the line opens {STDERR_PREFIX!r}; got {lines[0]!r}")
        detail = lines[0][len(STDERR_PREFIX):]
        self.assertIn(NEWER_COMMIT, detail)
        self.assertIn(OLDER_COMMIT, detail)
        self.assertLess(
            detail.index(NEWER_COMMIT), detail.index(OLDER_COMMIT),
            "the held commits are named in the board's record order")

    def test_the_envelope_says_refused_and_not_recorded_with_one_repair_unmatched_warning(self):
        _rc, said, rec = _run(
            _board_refusal(LABEL, [NEWER_COMMIT, OLDER_COMMIT], UNKNOWN_COMMIT),
            commit=UNKNOWN_COMMIT)

        self.assertEqual(len(rec.emits), 1, "one verb, one envelope")
        (verb, _ok, data, warnings) = rec.emits[0]
        self.assertEqual(verb, "milestone")
        self.assertIs(data.get("refused"), True, f"got {data!r}")
        self.assertIs(data.get("recorded"), False, f"got {data!r}")
        self.assertEqual(
            [w.get("code") for w in (warnings or [])], ["repair-unmatched"],
            f"exactly one warning, coded repair-unmatched; got {warnings!r}")
        detail = warnings[0]["detail"]
        self.assertIn(LABEL, detail, "the warning names the label")
        self.assertIn(NEWER_COMMIT, detail, "…and every held commit")
        self.assertIn(OLDER_COMMIT, detail)
        self.assertEqual(
            said.strip(), STDERR_PREFIX + detail,
            "the stderr line carries the same detail as the warning")

    def test_the_envelope_help_holds_the_commit_form_that_names_a_release(self):
        _rc, _said, rec = _run(_board_refusal(LABEL, [NEWER_COMMIT]))

        (_verb, _ok, data, _warnings) = rec.emits[0]
        helps = data.get("help") or []
        self.assertTrue(
            any(COMMIT_HELP_FORM in h for h in helps),
            f"the help names the release by {COMMIT_HELP_FORM!r}; got {helps!r}")

    def test_a_label_holding_no_delivered_release_is_still_refused_naming_the_label(self):
        rc, said, rec = _run(
            _board_refusal(LABEL, [], UNKNOWN_COMMIT), commit=UNKNOWN_COMMIT)

        self.assertEqual(rc, AXI.EXIT_REPAIR_REFUSED, f"Said: {said!r}")
        self.assertTrue(
            said.strip().startswith(STDERR_PREFIX), f"got {said!r}")
        (_verb, _ok, data, warnings) = rec.emits[0]
        self.assertIs(data.get("refused"), True)
        self.assertIs(data.get("recorded"), False)
        self.assertEqual([w.get("code") for w in warnings], ["repair-unmatched"])
        self.assertIn(LABEL, warnings[0]["detail"])

    def test_a_label_whose_delivered_releases_store_no_commit_is_refused_saying_so(self):
        """The board holds two delivered releases of the label, neither with a
        commit: the detail says that, never that it holds no delivered
        release."""
        holds = "it holds 2 delivered release(s), none with a commit"
        rc, said, rec = _run(
            _board_refusal(LABEL, [], UNKNOWN_COMMIT, holds=holds),
            commit=UNKNOWN_COMMIT)

        self.assertEqual(rc, AXI.EXIT_REPAIR_REFUSED, f"Said: {said!r}")
        (_verb, _ok, data, warnings) = rec.emits[0]
        self.assertIs(data.get("refused"), True)
        self.assertEqual([w.get("code") for w in warnings], ["repair-unmatched"])
        detail = warnings[0]["detail"]
        self.assertIn(LABEL, detail)
        self.assertIn(holds, detail)
        self.assertNotIn("no delivered release", detail)
        self.assertEqual(said.strip(), STDERR_PREFIX + detail)

    def test_a_repair_that_fails_for_another_reason_stays_a_failure_and_is_never_refused(self):
        """The bound: only the board's matched-nothing answer is a refusal. A
        not-ok answer carrying no held commits — an unreachable board — keeps
        the failed status, so a real failure is never hidden as refused."""
        rc, said, rec = _run(
            {"ok": False, "error": "connection failed: refused"},
            commit=UNKNOWN_COMMIT)

        self.assertEqual(rc, 1, f"Said: {said!r}")
        self.assertNotIn("REFUSED", said)
        (_verb, _ok, data, warnings) = rec.emits[0]
        self.assertNotIn("refused", data)
        self.assertEqual(warnings, [])


if __name__ == "__main__":
    unittest.main()
