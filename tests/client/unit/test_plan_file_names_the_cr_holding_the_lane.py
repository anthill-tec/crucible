"""`plan-file` names the CR that holds the lane when the board refuses a second.

One lane holds one open CR: the plans route answers a second CR's plan with
HTTP 409 and `code: "in-flight"`, naming the CR that holds the lane
(`openCr`), its plan id (`openPlanId`) and the lane itself (`lane`: the
normalised track, or JSON null for the Solo or Mainline lane), with a `help[]`
naming the two ways to free it. An orchestrator files plans through the
client, so the envelope must hand every one of those fields over -- a refusal
that only says "in-flight" does not tell the caller WHICH CR to close.

The stub sits at the transport seam (`urllib.request.urlopen`), as in
`test_plan_file_wave_refusal.py`: `http_request`'s real flattening of the HTTP
error stays under test, and the shared `cmd_plan_file` (one code path for the
whole fleet) then decides which fields reach the envelope.

The refusal bodies are the SERVER's, transcribed: `handlePlanFile` answers
`fail(409, <sentence>, { code: IN_FLIGHT, openCr, openPlanId, lane, help })`
(src/v2.ts) and the steps are `laneHints.inFlight` (src/hints.ts).
Transcribed rather than derived, so the fixture can disagree with the server.

Invocation:
    python3 -m unittest tests.client.unit.test_plan_file_names_the_cr_holding_the_lane
"""

import contextlib
import email.message
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

from tests.client import client_script
from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)

SCRIPT_PATH = client_script("bun-crucible.py")

PROJECT_KEY = "test-key-lane-refusal"
PLANS_PATH = f"/api/v2/projects/{PROJECT_KEY}/plans"

#: The CR whose plan is open on the lane, and that plan's id.
OPEN_CR = "CR-LANE-HOLDER"
OPEN_PLAN_ID = 41
#: The CR the caller is trying to file a plan for.
TARGET_CR = "CR-LANE-SECOND"


def _lane_help(open_cr):
    """`laneHints.inFlight(openCr)`, transcribed."""
    return [
        f"close {open_cr}'s plan: cr-close --cr {open_cr} --commit <sha> --agent <agentId>",
        f"or abort it: abort --cr {open_cr} --user-approved --reason <reason> "
        f"--cause <spec-design|gap-analysis> --spec-ref <ref> --agent <agentId>",
        "run next to see what the board holds",
    ]


def _in_flight_body(lane):
    """The 409 body `handlePlanFile` answers when `OPEN_CR` holds `lane`
    (None for the Solo or Mainline lane)."""
    where = "this plan's lane" if lane is None else f"lane {lane}"
    return {
        "ok": False,
        "error": (f"{OPEN_CR} has an open plan (plan {OPEN_PLAN_ID}) on {where} — "
                  f"one lane holds one open CR at a time"),
        "code": "in-flight",
        "openCr": OPEN_CR,
        "openPlanId": OPEN_PLAN_ID,
        "lane": lane,
        "help": _lane_help(OPEN_CR),
    }


#: A wave-scope refusal: it names no lane, no open CR field and no plan id.
WAVE_REFUSAL_BODY = {
    "ok": False,
    "error": (f"wave 6 is already active: {OPEN_CR} has an open plan — "
              f"only one wave holds open work at a time"),
    "code": "already-active",
    "help": [f"close or abort {OPEN_CR}'s open plan first — wave 6 holds the "
             f"open work, and one wave is active at a time"],
}


def _load_bun_crucible_module():
    """Load clients/bun-crucible.py by file path (a hyphenated filename cannot
    be `import`ed)."""
    if not SCRIPT_PATH.exists():
        raise unittest.SkipTest(f"bun-crucible.py not found at {SCRIPT_PATH}")
    spec = importlib.util.spec_from_file_location(
        "bun_crucible_under_test_lane_refusal", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched -> (exit code, stdout,
    stderr). Only SystemExit is caught, so any other exception is an ERROR."""
    stdout = io.StringIO()
    stderr = io.StringIO()
    with mock.patch.object(sys, "argv", ["bun-crucible.py"] + argv), \
            contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            module.main()
            code = 0
        except SystemExit as e:
            if e.code is None:
                code = 0
            elif isinstance(e.code, int):
                code = e.code
            else:
                code = 1
    return code, stdout.getvalue(), stderr.getvalue()


class _RefusingTransport:
    """A `urlopen` double that answers every request with HTTP `status` and
    the JSON `body`, and records `(method, url, payload)` of each request."""

    def __init__(self, status, body):
        self.status = status
        self.body = body
        self.requests = []

    def __call__(self, request, timeout=None):
        data = request.data
        self.requests.append((request.get_method(), request.full_url,
                              json.loads(data) if data else None))
        raise urllib.error.HTTPError(
            request.full_url, self.status, "Conflict", email.message.Message(),
            io.BytesIO(json.dumps(self.body).encode()))


class PlanFileNamesTheCrHoldingTheLaneTest(unittest.TestCase):
    """`plan-file` refused 409 `in-flight`, end to end through the client."""

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.toon = self.module._toon()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-lane-refusal-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={PROJECT_KEY}\n")
        # The verb resolves its board from the project it works in: declare
        # one. `urlopen` is patched, so it is never contacted.
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "bun-crucible.py")
        self._saved = {k: os.environ.get(k)
                       for k in ("WORKFLOW_WAVE", "WORKFLOW_ROLE")}
        for k in self._saved:
            os.environ.pop(k, None)

    def tearDown(self):
        for k, v in self._saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _file_a_plan(self, status, body, track=None):
        """Drive `plan-file` for `TARGET_CR` against a board answering
        `status`/`body` -> (exit code, envelope, stderr, transport)."""
        transport = _RefusingTransport(status, body)
        env = {"WORKFLOW_ROLE": track} if track is not None else {}
        with mock.patch.dict(os.environ, env), \
                mock.patch("urllib.request.urlopen", transport):
            code, out, err = _run_main(self.module, [
                "plan-file", "--cr", TARGET_CR, "--title", "a second cr",
                "--cycle", "c1", "--cycle-kind", "red-green", "--wave", "6",
                "--agent", "test-agent", "--project-dir", self.tmpdir,
            ])
        decoded = self.toon.decode(out)
        self.assertIn("axi", decoded,
                      f"stdout must decode to a TOON envelope with a top-level "
                      f"'axi' key; got {decoded!r} from stdout={out!r}")
        return code, decoded["axi"], err, transport

    def _assert_one_plans_post(self, transport):
        """Nothing is filed: the one request is the refused plans POST, and
        the client never retries or posts anything else."""
        self.assertEqual(
            [(method, url.split("://", 1)[-1].split("/", 1)[-1])
             for method, url, _ in transport.requests],
            [("POST", PLANS_PATH.lstrip("/"))],
            f"a refused plan-file sends exactly ONE request, the plans POST; "
            f"got {transport.requests!r}")

    def _assert_in_flight_envelope(self, code, axi, lane):
        self.assertNotEqual(code, 0, f"a refused plan-file exits non-zero; got {axi!r}")
        self.assertEqual(axi.get("verb"), "plan-file")
        self.assertIs(axi.get("ok"), False, f"got {axi!r}")
        self.assertEqual(axi.get("openCr"), OPEN_CR,
                         f"the envelope names the CR that holds the lane; got {axi!r}")
        self.assertEqual(axi.get("openPlanId"), OPEN_PLAN_ID,
                         f"the envelope names the holder's plan id; got {axi!r}")
        self.assertIn("lane", axi,
                      f"the envelope carries the lane, even when it is the "
                      f"null Solo/Mainline lane; got {axi!r}")
        self.assertEqual(axi["lane"], lane, f"got {axi!r}")
        self.assertEqual(axi.get("code"), "in-flight", f"got {axi!r}")
        self.assertEqual(
            axi.get("help"),
            [f"close {OPEN_CR}'s plan: cr-close --cr {OPEN_CR} --commit <sha> "
             f"--agent test-agent",
             f"or abort it: abort --cr {OPEN_CR} --user-approved --reason <reason> "
             f"--cause <spec-design|gap-analysis> --spec-ref <ref> --agent test-agent",
             "run next to see what the board holds"],
            f"the server's help[] arrives with the caller's agent filled in, "
            f"and a refusal gains no next step; got {axi!r}")
        self.assertEqual(axi.get("cr"), TARGET_CR,
                         f"`cr` stays the CR the caller asked to file, never the "
                         f"holder; got {axi!r}")

    def test_a_refusal_on_the_solo_lane_names_the_open_cr_its_plan_and_a_null_lane(self):
        code, axi, _err, transport = self._file_a_plan(409, _in_flight_body(None))

        self._assert_in_flight_envelope(code, axi, None)
        self._assert_one_plans_post(transport)

    def test_a_refusal_on_a_track_names_that_track_as_the_lane(self):
        code, axi, _err, transport = self._file_a_plan(
            409, _in_flight_body("track-1"), track="track-1")

        self._assert_in_flight_envelope(code, axi, "track-1")
        self._assert_one_plans_post(transport)
        posted = transport.requests[0][2] or {}
        self.assertEqual((posted.get("cr"), posted.get("track")),
                         (TARGET_CR, "track-1"),
                         f"the refused POST was the caller's own plan, on its "
                         f"track; got {posted!r}")

    def test_a_refusal_that_names_no_lane_gets_no_lane_fields_invented(self):
        """Pin: `lane: null` is a CLAIM (the Solo or Mainline lane), so the
        client lifts the lane fields only when the server declared them. A
        wave-scope refusal names no lane, no holder and no plan id, and its
        envelope must not grow any of them."""
        code, axi, _err, transport = self._file_a_plan(400, WAVE_REFUSAL_BODY)

        self.assertNotEqual(code, 0)
        self.assertIs(axi.get("ok"), False)
        self.assertEqual(axi.get("code"), "already-active", f"got {axi!r}")
        for field in ("openCr", "openPlanId", "lane"):
            self.assertNotIn(field, axi,
                             f"the server declared no {field!r}, so none may be "
                             f"synthesised; got {axi!r}")
        self._assert_one_plans_post(transport)


if __name__ == "__main__":
    unittest.main()
