"""Every in-process arduino verb answers in the fleet's TOON-AXI envelope.

CR-CRU-030 §S2/§S4/§S6/§S7/§S8 for `clients/arduino-crucible.py`: register,
unregister, plan-file, the cycle transitions, cr-close, cycle-add,
status/plans, checkpoint/stop/abort and gate-report each print the shared
envelope. Beside them: `status` is hook-safe (CR-CRU-035 §S1), plan-file warns
on a missing wave or title, `register --cycle` rides the register body,
`queue-file` files a parsed queue, and plan-file's cycle flags refuse with a
structured envelope.

In process: the client's `main()` runs with `_post`/`_get`/`_patch` mocked
where a test answers the board, and `urllib.request.urlopen` refusing as an
unreachable board does everywhere else, so no socket is opened. The verbs that spawn a
runner or a stand-in `no-mistakes` are
`tests/client/arduino/integration/test_arduino_crucible_axi.py`.
"""

import contextlib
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
    install_project_limits,
)

SCRIPT_PATH = client_script("arduino-crucible.py")
TOON_PATH = client_script("toon.py")

#: What `urlopen` raises when no board listens.
_NO_BOARD = urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))

_QUEUE_FILE_ALPHA = "CR-QF-1"
_QUEUE_FILE_BETA = "CR-QF-2"

# Two rows exercising the parse's real conventions: an em-dash "depends on
# nothing" cell, a Wave cell with a parenthetical (`5 (0.2.0)` → `5`), and a
# bare dependency number normalised to a full id from its own row's namespace.
_QUEUE_FILE_TABLE = (
    "# Queue\n\n"
    "| CR | Title | Type | Status | Depends on | Wave |\n"
    "|---|---|---|---|---|---|\n"
    f"| [{_QUEUE_FILE_ALPHA}](alpha.md) | Alpha | patch | PENDING | — | 5 (0.2.0) |\n"
    f"| [{_QUEUE_FILE_BETA}](beta.md) | Beta | patch | PENDING | 1 | 6 |\n"
)

# The second row is missing its Wave cell (5 columns against the header's 6)
# — §S2's malformed row, which must fail LOUDLY and POST nothing.
_QUEUE_FILE_MALFORMED_TABLE = (
    "# Queue\n\n"
    "| CR | Title | Type | Status | Depends on | Wave |\n"
    "|---|---|---|---|---|---|\n"
    f"| [{_QUEUE_FILE_ALPHA}](alpha.md) | Alpha | patch | PENDING | — | 5 |\n"
    f"| [{_QUEUE_FILE_BETA}](beta.md) | Beta | patch | PENDING | 1 |\n"
)

# What the shared parser must make of `_QUEUE_FILE_TABLE`.
_QUEUE_FILE_ENTRIES = [
    {"cr": _QUEUE_FILE_ALPHA, "title": "Alpha", "wave": "5", "dependsOn": []},
    {"cr": _QUEUE_FILE_BETA, "title": "Beta", "wave": "6",
     "dependsOn": [_QUEUE_FILE_ALPHA]},
]


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched. Returns (code, stdout, stderr).
    Only SystemExit is caught -- any OTHER exception propagates so unittest
    reports it as an ERROR."""
    full_argv = ["arduino-crucible.py"] + argv
    stdout, stderr = io.StringIO(), io.StringIO()
    # os.environ is restored on exit: arduino's main() exports $AGENT_ID from --agent for its
    # children, which would otherwise leak into every later test in this process.
    with mock.patch.object(sys, "argv", full_argv), mock.patch.dict(os.environ), \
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


def _open_plans_response(plans):
    return {"ok": True, "plans": plans}


def _post_call_for_path(post_mock, path):
    for call in post_mock.call_args_list:
        args, kwargs = call
        call_path = args[0] if args else kwargs.get("path")
        if call_path == path:
            return call
    return None


class _BaseArduinoAxiTest(unittest.TestCase):
    PROJECT_KEY = "test-key-arduino-axi"
    PROJECT_NAME = "fixture-firmware"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_module(SCRIPT_PATH, "arduino_crucible_under_test_axi_unit")
        self.toon = _load_module(TOON_PATH, "toon_under_test_for_arduino_axi_unit")
        self.tmpdir = tempfile.mkdtemp(prefix="arduino-crucible-axi-")
        self.addCleanup(shutil.rmtree, self.tmpdir, True)
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
            f.write(f"CRUCIBLE_PROJECT_NAME={self.PROJECT_NAME}\n")
        install_project_limits(self.tmpdir)
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "arduino-crucible.py")
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        # A call no test answers is refused as by an unreachable board, at
        # the fleet transport's own `urlopen`, without a connection.
        transport = mock.patch("urllib.request.urlopen", side_effect=_NO_BOARD)
        transport.start()
        self.addCleanup(transport.stop)

    def _decode_axi(self, stdout_text):
        decoded = self.toon.decode(stdout_text)
        self.assertIn("axi", decoded,
                      f"stdout must decode to a TOON envelope with a top-level "
                      f"'axi' key; got stdout={stdout_text!r}")
        return decoded["axi"]

    def _active_cycle_plans(self, active_id=1101):
        return _open_plans_response([
            {"planId": "plan-active", "cr": "CR-CRU-030", "status": "open",
             "cycles": [{"id": active_id, "status": "active"},
                        {"id": active_id - 1, "status": "done"}]},
        ])

    def _plans_fetch_failure(self):
        """CR-CRU-036 §S1 tolerant case: the plans GET itself fails (infra
        hiccup / a non-UUID project key 400ing server-side) — not proof of
        "no active cycle", so the guard must PROCEED, never withhold."""
        return {"ok": False, "error": "connection failed: mock plans-fetch failure"}


class ArduinoCrucibleVerbEnvelopeTest(_BaseArduinoAxiTest):
    def _run(self, argv, post_return=None, get_return=None, patch_return=None):
        post_return = post_return if post_return is not None else {"ok": True}
        with mock.patch.object(self.module, "_post", return_value=post_return,
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get", return_value=get_return,
                                create=True) as get_mock, \
             mock.patch.object(self.module, "_patch", return_value=patch_return,
                                create=True) as patch_mock:
            code, out, err = _run_main(self.module, argv)
        return code, out, err, post_mock, get_mock, patch_mock

    def test_register_prints_toon_envelope(self):
        code, out, _err, _p, _g, _pa = self._run(
            ["register", "--role", "report", "--agent", "CR-A-1", "--project-dir", self.tmpdir],
            get_return=self._active_cycle_plans())
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "register")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("context", {}).get("projectKey"), self.PROJECT_KEY)

    def test_unregister_prints_toon_envelope(self):
        code, out, _err, _p, _g, _pa = self._run(
            ["unregister", "--agent", "CR-A-1", "--project-dir", self.tmpdir])
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "unregister")
        self.assertIs(axi.get("ok"), True)

    def test_plan_file_prints_toon_envelope_with_assigned_cycle_ids_and_context(self):
        os.environ["WORKFLOW_WAVE"] = "4"
        resp = {"ok": True, "planId": "plan-9", "cr": "CR-CRU-030",
                "cycles": [{"label": "a", "id": 1101}]}
        code, out, _err, _p, _g, _pa = self._run(
            ["plan-file", "--cr", "CR-CRU-030", "--cycle", "a",
             "--cycle-kind", "red-green",
             "--agent", "test-agent", "--project-dir", self.tmpdir], post_return=resp)
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "plan-file")
        self.assertIs(axi.get("ok"), True)
        cycles = axi.get("cycles")
        self.assertEqual(cycles[0].get("id"), 1101,
                          "the assigned numeric cycle id must stay machine-readable")
        context = axi.get("context", {})
        self.assertEqual(context.get("cr"), "CR-CRU-030")
        self.assertEqual(str(context.get("wave")), "4")

    def test_cycle_activate_prints_toon_envelope(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open",
             "cycles": [{"id": 1101, "status": "pending"}]},
        ])
        code, out, _err, _p, _g, _pa = self._run(
            ["cycle-activate", "1101", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, patch_return={"ok": True})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cycle-activate")
        self.assertIs(axi.get("ok"), True)

    def test_cycle_done_prints_toon_envelope(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open",
             "cycles": [{"id": 1101, "status": "active"}]},
        ])
        code, out, _err, _p, _g, _pa = self._run(
            ["cycle-done", "1101", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, patch_return={"ok": True})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cycle-done")
        self.assertIs(axi.get("ok"), True)

    def test_cr_close_prints_toon_envelope(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open", "cycles": []},
        ])
        # cr-close closes only over a green pre-merge-gate result: the board holds one.
        plans["milestones"] = [{"type": "pre-merge-gate", "label": plans["plans"][0]["cr"], "outcome": "pass", "passed": 1, "failed": 0, "timestamp": 1}]
        code, out, _err, _p, _g, _pa = self._run(
            ["cr-close", "--commit", "abc1234", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, patch_return={"ok": True})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cr-close")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("context", {}).get("cr"), "CR-CRU-030")

    def test_cycle_add_prints_toon_envelope_with_assigned_id(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open", "cycles": []},
        ])
        code, out, _err, _p, _g, _pa = self._run(
            ["cycle-add", "new-cycle", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, post_return={"ok": True, "id": 1191})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "cycle-add")
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("id"), 1191)

    def test_status_alias_plans_prints_toon_envelope_with_queue_table(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open",
             "cycles": [{"id": 1101, "status": "active"}], "merge": None},
        ])
        for verb in ("status", "plans"):
            with self.subTest(verb=verb):
                code, out, _err, _p, _g, _pa = self._run(
                    [verb, "--project-dir", self.tmpdir], get_return=plans)
                self.assertEqual(code, 0, f"stdout={out!r}")
                axi = self._decode_axi(out)
                self.assertEqual(axi.get("verb"), "status",
                                  "the `plans` alias must still report verb=status")
                self.assertIs(axi.get("ok"), True)
                rows = axi.get("plans")
                self.assertEqual(rows[0].get("cr"), "CR-CRU-030")

    def test_checkpoint_prints_toon_envelope(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open", "cycles": []},
        ])
        code, out, _err, _p, _g, _pa = self._run(
            ["checkpoint", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, post_return={"ok": True})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "checkpoint")
        self.assertIs(axi.get("ok"), True)

    def test_stop_prints_toon_envelope(self):
        code, out, _err, _p, _g, _pa = self._run(
            ["stop", "--agent", "test-agent", "--project-dir", self.tmpdir],
            post_return={"ok": True, "checkpointed": 2})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "stop")
        self.assertIs(axi.get("ok"), True)

    def test_abort_requires_user_approved_flag_else_409_envelope(self):
        plans = _open_plans_response([
            {"planId": "plan-9", "cr": "CR-CRU-030", "status": "open", "cycles": []},
        ])
        code, out, _err, _p, _g, _pa = self._run(
            ["abort", "--reason", "fixture abort", "--cause", "gap-analysis", "--spec-ref", "fixture S2b", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, post_return={"ok": False, "error": "409 userApproved required"})
        self.assertNotEqual(code, 0)
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "abort")
        self.assertIs(axi.get("ok"), False)

        code2, out2, _err2, _p2, _g2, _pa2 = self._run(
            ["abort", "--user-approved", "--reason", "fixture abort", "--cause", "gap-analysis", "--spec-ref", "fixture S2b", "--agent", "test-agent", "--project-dir", self.tmpdir],
            get_return=plans, post_return={"ok": True})
        self.assertEqual(code2, 0, f"stdout={out2!r}")
        axi2 = self._decode_axi(out2)
        self.assertIs(axi2.get("ok"), True)

    def test_gate_report_prints_toon_envelope_with_prefer_gate_run_warning(self):
        code, out, err, _p, _g, _pa = self._run(
            ["gate-report", "--outcome", "passed", "--agent", "test-agent",
             "--project-dir", self.tmpdir],
            post_return={"ok": True})
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "gate-report")
        self.assertIs(axi.get("ok"), True)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertIn("prefer-gate-run", codes,
                      f"gate-report must warn to prefer gate-run; got {axi!r}")
        self.assertIn("prefer-gate-run", err)


class ArduinoCrucibleStatusHookSafeTest(_BaseArduinoAxiTest):
    """CR-CRU-035 §S1 -- `status` must be safe for a session-start hook: a
    server-unreachable/plans-fetch-failure path must become a DEFINITIVE
    degraded data-state (`ok:true` + `warnings[]` `status-unavailable` +
    empty board + `help[]`), exiting 0 -- never today's `ok:false`/exit-1
    command-error path. The no-open-plan empty state (existing behavior)
    must stay DISTINCT from that degrade (AXI principle 5), and the
    underlying plans fetch must be bounded by a short `timeout=`.

    NOTE: `clients/arduino-crucible.py`'s `_request` already passes
    `timeout=10` to `urlopen` (confirmed by reading the source) -- unlike the
    other four clients, so the bounded-fetch test below is a PASSING
    characterization here, not new RED; it is still asserted so the fleet-wide
    §S1 guarantee is pinned uniformly across all five clients."""

    def _run(self, argv, post_return=None, get_return=None, patch_return=None):
        post_return = post_return if post_return is not None else {"ok": True}
        with mock.patch.object(self.module, "_post", return_value=post_return,
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get", return_value=get_return,
                                create=True) as get_mock, \
             mock.patch.object(self.module, "_patch", return_value=patch_return,
                                create=True) as patch_mock:
            code, out, err = _run_main(self.module, argv)
        return code, out, err, post_mock, get_mock, patch_mock

    def test_status_tolerant_when_plans_fetch_fails_emits_ok_true_status_unavailable_and_exits_zero(self):
        code, out, _err, _p, _g, _pa = self._run(
            ["status", "--project-dir", self.tmpdir],
            get_return=self._plans_fetch_failure())

        self.assertEqual(
            code, 0,
            f"a server-unreachable status must exit 0 (hook-safe), not the "
            f"command-error path; stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "status")
        self.assertIs(
            axi.get("ok"), True,
            "the unreachable degrade is a DEFINITIVE DATA state (AXI principle "
            "5), not a command failure -- ok must be True")
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertIn("status-unavailable", codes,
                      f"must carry a structured status-unavailable warning; got {axi!r}")
        unavailable = next(w for w in axi.get("warnings", [])
                            if w.get("code") == "status-unavailable")
        self.assertTrue(unavailable.get("detail"),
                         "the status-unavailable warning must carry a non-empty detail")
        self.assertEqual(axi.get("plans"), [],
                          "the unavailable state must report an EMPTY board, never "
                          "fabricated/stale plan rows")
        # CR-CRU-094 §S4/AC7 — the field now states the fact it computes (the
        # `cr` of the plan with the latest `closedAt`), and the old name that
        # read as "the CR of the most recent run" is a CLEAN BREAK, not an
        # alias (the CR-CRU-059 §S0 precedent: no dual-key handling).
        self.assertIn(
            "lastClosedCr", axi,
            f"the unavailable envelope must still carry the last-closed-CR key "
            f"as an EXPLICIT null (never a dropped key); got {sorted(axi)!r}")
        self.assertIsNone(axi.get("lastClosedCr"))
        # §S5/AC6 (the status open-plans change) — the degrade adds ONE field: filed, also an
        # explicit null (the board could not be read, so the number is
        # unknown, not zero).
        self.assertIn(
            "filed", axi,
            f"the unavailable envelope must carry `filed` as an explicit "
            f"null too; got {sorted(axi)!r}")
        self.assertIsNone(axi.get("filed"))
        self.assertNotIn(
            "lastRunCr", axi,
            f"the old key must be ABSENT from the envelope -- an envelope "
            f"carrying BOTH keys is the dual-key state the rename forbids; "
            f"got {sorted(axi)!r}")
        help_steps = axi.get("help") or []
        self.assertTrue(help_steps, "the unavailable envelope must carry a help[] "
                                     "next-step hint (AXI principle 9)")
        self.assertTrue(
            any("server" in str(h).lower() or "crucible" in str(h).lower()
                for h in help_steps),
            f"the help[] hint must point at reaching/starting the Crucible "
            f"server; got {help_steps!r}")

    def test_status_never_filed_reports_filed_zero_and_plan_file_only_help(self):
        """§S4/AC5 REWRITE of
        `test_status_no_open_plan_still_exits_zero_with_definitive_empty_state`,
        which pinned only `count:0`/`plans:[]` -- now ONE of TWO
        distinguishable empty-board states, told apart by `filed`. This is
        the "never filed" row: `filed:0`, `lastClosedCr:null`, help[] names
        `plan-file` ONLY (nothing to advance)."""
        code, out, _err, _p, _g, _pa = self._run(
            ["status", "--project-dir", self.tmpdir],
            get_return={"ok": True, "plans": [], "lastClosedCr": None, "filed": 0})

        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("plans"), [])
        self.assertEqual(axi.get("count"), 0)
        self.assertEqual(axi.get("filed"), 0)
        self.assertIsNone(axi.get("lastClosedCr"))
        self.assertEqual(
            axi.get("help"), ["plan-file --cr <cr> --cycle <label>"],
            f"the 'never filed' help is plan-file ONLY; got {axi!r}")
        self.assertEqual(
            axi.get("warnings"), [],
            "the no-plan empty state must NOT carry the status-unavailable "
            "warning -- it is a DIFFERENT definitive state than the "
            "server-unreachable degrade")

    def test_status_none_open_on_a_board_with_closed_history_names_next_then_plan_file(self):
        """§S4/AC5 -- the OTHER empty-board state: a board that HAS
        filed plans (`filed>0`) but none currently open. `lastClosedCr` is
        still published, and help[] names `next` THEN `plan-file`, never
        `cycle-activate` (nothing to activate)."""
        code, out, _err, _p, _g, _pa = self._run(
            ["status", "--project-dir", self.tmpdir],
            get_return={"ok": True, "plans": [], "lastClosedCr": "CR-DONE", "filed": 4})

        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("plans"), [])
        self.assertEqual(axi.get("count"), 0)
        self.assertEqual(
            axi.get("filed"), 4,
            "filed>0 tells 'none open' apart from 'never filed' even though "
            "both report an empty plans[]")
        self.assertEqual(axi.get("lastClosedCr"), "CR-DONE")
        self.assertEqual(
            axi.get("help"), ["next", "plan-file --cr <cr> --cycle <label>"],
            f"'none open' help names next then plan-file, NOT "
            f"cycle-activate; got {axi!r}")
        self.assertEqual(axi.get("warnings"), [])

    def test_status_none_open_aborted_only_board_last_closed_cr_stays_null(self):
        """§S4/AC5 -- the aborted-only variant Model B asked for
        (#1391): `filed>0` (the aborted plans still count) but
        `lastClosedCr` is null (an aborted plan never has a `closedAt`)."""
        code, out, _err, _p, _g, _pa = self._run(
            ["status", "--project-dir", self.tmpdir],
            get_return={"ok": True, "plans": [], "lastClosedCr": None, "filed": 2})

        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertIs(axi.get("ok"), True)
        self.assertEqual(axi.get("plans"), [])
        self.assertEqual(axi.get("count"), 0)
        self.assertEqual(axi.get("filed"), 2)
        self.assertIsNone(
            axi.get("lastClosedCr"),
            "an aborted-only board must still report lastClosedCr null even "
            "though filed>0 -- filed alone tells it apart from never-filed")
        self.assertEqual(
            axi.get("help"), ["next", "plan-file --cr <cr> --cycle <label>"])
        self.assertEqual(axi.get("warnings"), [])

    def test_status_reads_exactly_one_status_open_filtered_path(self):
        """AC4 -- 'cmd_status issues exactly one read, GET .../plans?status=open'."""
        code, out, _err, _p, get_mock, _pa = self._run(
            ["status", "--project-dir", self.tmpdir],
            get_return={"ok": True, "plans": [], "lastClosedCr": None, "filed": 0})

        self.assertEqual(code, 0, f"stdout={out!r}")
        self.assertEqual(
            get_mock.call_count, 1,
            f"cmd_status must issue EXACTLY one plans read; got "
            f"{get_mock.call_args_list!r}")
        called_path = get_mock.call_args.args[0] if get_mock.call_args.args \
            else get_mock.call_args.kwargs.get("path")
        self.assertTrue(
            str(called_path).endswith("?status=open"),
            f"the one read must carry the status=open filter (§S3); "
            f"got path={called_path!r}")

    def test_status_plans_fetch_is_bounded_by_a_short_timeout(self):
        """§S1 bounded fetch -- the underlying urlopen call must pass a short
        `timeout=` so an unreachable/slow server can't hang a session-start
        hook forever. arduino-crucible.py's `_request` uses `with urlopen(...)
        as r:`, so the fake response must support the context-manager
        protocol."""
        fake_response = mock.MagicMock()
        fake_response.read.return_value = json.dumps({"ok": True, "plans": []}).encode()
        fake_response.__enter__ = mock.Mock(return_value=fake_response)
        fake_response.__exit__ = mock.Mock(return_value=False)

        # The fetch resolves its board from the project the verb works in:
        # bind the fixture's own, whose crucible.toml declares it.
        axi = self.module._axi()
        axi.bind_project_dir(self.tmpdir)
        self.addCleanup(axi.bind_project_dir, None)
        with mock.patch("urllib.request.urlopen", return_value=fake_response) as urlopen_mock:
            result = self.module._get(self.module._plans_path(self.tmpdir))

        self.assertTrue(urlopen_mock.called,
                         "the fetch must go through urllib.request.urlopen")
        _args, kwargs = urlopen_mock.call_args
        timeout = kwargs.get("timeout")
        self.assertIsNotNone(
            timeout,
            "urlopen must be called WITH a timeout= kwarg (bounded fetch) -- an "
            "unbounded call can hang a session-start hook forever")
        self.assertIsInstance(timeout, (int, float))
        self.assertGreater(timeout, 0)
        self.assertLessEqual(timeout, 15,
                              f"the fetch timeout must be SHORT (hook-safe), got {timeout}")
        self.assertTrue(result.get("ok"))


class ArduinoCrucibleNoWaveWarningTest(_BaseArduinoAxiTest):
    """A `plan-file` with neither `--wave` nor `WORKFLOW_WAVE` resolvable must
    emit a `no-wave` warning (envelope `warnings[]` + stderr) naming the CR
    being filed; with either resolvable -> no `no-wave` warning, and the wave
    is still carried. `--wave` still overrides `WORKFLOW_WAVE`.

    RED: `cmd_plan_file` in arduino-crucible.py (confirmed by reading the
    function body) builds `warnings = []` unconditionally -- there is no
    no-wave detection at all, so the warning-presence assertion below fails
    against the CURRENT baseline."""

    def test_neither_wave_nor_env_emits_no_wave_warning_naming_the_cr(self):
        resp = {"ok": True, "planId": "plan-90", "cr": "CR-CRU-090",
                "cycles": [{"label": "a", "id": 900}]}
        code, out, err, post_mock, _g, _pa = self._run_plan_file(resp)

        self.assertEqual(code, 0,
                          f"a wave-less plan-file must still file (no hard block); "
                          f"stdout={out!r} stderr={err!r}")
        payload = post_mock.call_args[0][1]
        self.assertNotIn("wave", payload,
                          "with neither --wave nor WORKFLOW_WAVE resolvable, the "
                          "payload must still carry NO wave key at all")

        axi = self._decode_axi(out)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertIn("no-wave", codes,
                      f"plan-file with no resolvable wave must carry a `no-wave` "
                      f"warning; got {axi!r}")
        detail = " ".join(w.get("detail", "") for w in axi.get("warnings", [])
                           if w.get("code") == "no-wave")
        self.assertIn("CR-CRU-090", detail,
                      f"the no-wave warning must NAME the CR being filed; "
                      f"got detail={detail!r}")
        self.assertIn("no-wave", err, "the no-wave warning must also surface on stderr")
        self.assertIn("CR-CRU-090", err,
                       "stderr must name the CR being filed, not just the code")

    def test_wave_flag_present_omits_no_wave_warning(self):
        resp = {"ok": True, "planId": "plan-91", "cr": "CR-CRU-091",
                "cycles": [{"label": "a", "id": 901}]}
        code, out, err, post_mock, _g, _pa = self._run_plan_file(resp, wave_flag="5")

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        payload = post_mock.call_args[0][1]
        self.assertEqual(str(payload.get("wave")), "5")
        axi = self._decode_axi(out)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertNotIn("no-wave", codes,
                          f"--wave resolves the wave -- no no-wave warning should "
                          f"fire; got {axi!r}")
        self.assertNotIn("no-wave", err)

    def test_workflow_wave_env_present_omits_no_wave_warning(self):
        os.environ["WORKFLOW_WAVE"] = "4"
        resp = {"ok": True, "planId": "plan-92", "cr": "CR-CRU-092",
                "cycles": [{"label": "a", "id": 902}]}
        code, out, err, post_mock, _g, _pa = self._run_plan_file(resp)

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        payload = post_mock.call_args[0][1]
        self.assertEqual(str(payload.get("wave")), "4")
        axi = self._decode_axi(out)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertNotIn("no-wave", codes,
                          f"WORKFLOW_WAVE resolves the wave -- no no-wave warning "
                          f"should fire; got {axi!r}")
        self.assertNotIn("no-wave", err)

    def test_wave_flag_overrides_env_and_still_omits_no_wave_warning(self):
        os.environ["WORKFLOW_WAVE"] = "9"
        resp = {"ok": True, "planId": "plan-93", "cr": "CR-CRU-093",
                "cycles": [{"label": "a", "id": 903}]}
        code, out, err, post_mock, _g, _pa = self._run_plan_file(resp, wave_flag="5")

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        payload = post_mock.call_args[0][1]
        self.assertEqual(str(payload.get("wave")), "5", "--wave must win over WORKFLOW_WAVE")
        self.assertNotEqual(str(payload.get("wave")), "9")
        axi = self._decode_axi(out)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertNotIn("no-wave", codes)
        self.assertNotIn("no-wave", err)

    def _run_plan_file(self, post_return, wave_flag=None):
        argv = ["plan-file", "--cr", post_return["cr"],
                "--cycle", "a", "--cycle-kind", "red-green",
                "--agent", "test-agent", "--project-dir", self.tmpdir]
        if wave_flag is not None:
            argv += ["--wave", wave_flag]
        with mock.patch.object(self.module, "_post", return_value=post_return,
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get", return_value=None, create=True) as get_mock, \
             mock.patch.object(self.module, "_patch", return_value=None, create=True) as patch_mock:
            code, out, err = _run_main(self.module, argv)
        return code, out, err, post_mock, get_mock, patch_mock


class ArduinoCrucibleNoTitleWarningTest(_BaseArduinoAxiTest):
    """CR-CRU-037 §S2: a `plan-file` invoked with NO `--title` must emit a
    `no-title` warning (envelope `warnings[]` + stderr) naming the CR being
    filed, mirroring `ArduinoCrucibleNoWaveWarningTest` above -- the plan
    STILL files (title is optional; the orchestrator is just warned). With
    `--title` supplied -> no `no-title` warning fires.

    RED: `cmd_plan_file` in arduino-crucible.py (confirmed by reading the
    function body) has no no-title detection at all, so the warning-presence
    assertion below fails against the CURRENT baseline."""

    def test_no_title_flag_emits_no_title_warning_naming_the_cr(self):
        resp = {"ok": True, "planId": "plan-94", "cr": "CR-CRU-094",
                "cycles": [{"label": "a", "id": 904}]}
        code, out, err, post_mock, _g, _pa = self._run_plan_file(resp)

        self.assertEqual(code, 0,
                          f"a title-less plan-file must still file (no hard block); "
                          f"stdout={out!r} stderr={err!r}")
        payload = post_mock.call_args[0][1]
        self.assertNotIn("title", payload,
                          "with no --title, the payload must carry NO title key at all")

        axi = self._decode_axi(out)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertIn("no-title", codes,
                      f"plan-file with no --title must carry a `no-title` "
                      f"warning; got {axi!r}")
        detail = " ".join(w.get("detail", "") for w in axi.get("warnings", [])
                           if w.get("code") == "no-title")
        self.assertIn("CR-CRU-094", detail,
                      f"the no-title warning must NAME the CR being filed; "
                      f"got detail={detail!r}")
        self.assertIn("no-title", err, "the no-title warning must also surface on stderr")
        self.assertIn("CR-CRU-094", err,
                       "stderr must name the CR being filed, not just the code")

    def test_title_flag_present_omits_no_title_warning(self):
        resp = {"ok": True, "planId": "plan-95", "cr": "CR-CRU-095",
                "cycles": [{"label": "a", "id": 905}]}
        code, out, err, post_mock, _g, _pa = self._run_plan_file(resp, title="Some Title")

        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        payload = post_mock.call_args[0][1]
        self.assertEqual(payload.get("title"), "Some Title")
        axi = self._decode_axi(out)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertNotIn("no-title", codes,
                          f"--title resolves the title -- no no-title warning "
                          f"should fire; got {axi!r}")
        self.assertNotIn("no-title", err)

    def _run_plan_file(self, post_return, title=None):
        argv = ["plan-file", "--cr", post_return["cr"],
                "--cycle", "a", "--cycle-kind", "red-green",
                "--agent", "test-agent", "--project-dir", self.tmpdir]
        if title is not None:
            argv += ["--title", title]
        with mock.patch.object(self.module, "_post", return_value=post_return,
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get", return_value=None, create=True) as get_mock, \
             mock.patch.object(self.module, "_patch", return_value=None, create=True) as patch_mock:
            code, out, err = _run_main(self.module, argv)
        return code, out, err, post_mock, get_mock, patch_mock


class ArduinoCrucibleQueueFileVerbTest(_BaseArduinoAxiTest):
    """AC1/AC2 — what a caller on THIS client observes: the table is parsed,
    the whole set is POSTed once to §S1's full-replace endpoint, and BOTH
    failure paths answer with a structured `ok:false` envelope on stdout."""

    def _source(self, name, text):
        path = os.path.join(self.tmpdir, name)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        return path

    def _queue_path(self):
        return f"/api/v2/projects/{self.PROJECT_KEY}/queue"

    def _run_queue_file(self, source, post_return=None):
        post_return = post_return if post_return is not None else {
            "ok": True, "unknownDependencies": []}
        argv = ["queue-file", "--project-dir", self.tmpdir,
                "--from-file", source]
        with mock.patch.object(self.module, "_post", return_value=post_return,
                               create=True) as post_mock, \
             mock.patch.object(self.module, "_get", return_value=None,
                               create=True), \
             mock.patch.object(self.module, "_patch", return_value=None,
                               create=True) as patch_mock:
            code, out, err = _run_main(self.module, argv)
        return code, out, err, post_mock, patch_mock

    def _assert_structured_failure(self, code, out, err, post_mock, cause):
        """AC2, per client — AXI principle 6 (CR-CRU-030 §S13): a failure is a
        STRUCTURED envelope on STDOUT carrying a non-empty `help[]`, never a
        raw argparse usage error and never a traceback."""
        combined = out + err
        self.assertNotIn(
            "invalid choice", combined,
            f"{SCRIPT_PATH.name} must EXPOSE `queue-file` (§S1 fleet parity) — "
            f"argparse rejecting the subcommand is the bare SystemExit(2) AXI "
            f"principle 6 forbids; stdout={out!r} stderr={err!r}")
        self.assertNotIn(
            "Traceback (most recent call last)", combined,
            f"a failing `queue-file` must never surface a traceback; "
            f"stdout={out!r} stderr={err!r}")
        self.assertNotEqual(
            code, 0,
            f"a failed `queue-file` must exit non-zero (§S13); stdout={out!r}")
        self.assertEqual(
            post_mock.call_args_list, [],
            f"nothing may be POSTed when the source cannot be parsed or read "
            f"— a partial registration is a silent mis-registration; "
            f"calls={post_mock.call_args_list!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "queue-file")
        self.assertIs(
            axi.get("ok"), False,
            f"the failure envelope must carry ok:false; got {axi!r}")
        self.assertIn(
            cause, str(axi.get("error", "")),
            f"the envelope's `error` must NAME the cause so the failure is "
            f"actionable; got {axi!r}")
        help_steps = axi.get("help")
        self.assertIsInstance(
            help_steps, list,
            f"AXI principle 6 (§S13): an ok:false envelope carries "
            f"a `help[]` array of concrete next steps, on STDOUT; got {axi!r}")
        self.assertGreater(
            len(help_steps), 0,
            f"the `help[]` array must be NON-EMPTY — an empty one tells the "
            f"caller nothing; got {axi!r}")
        return axi

    def test_queue_file_parses_the_table_and_posts_the_whole_set_once_with_a_toon_envelope(self):
        source = self._source("queue.md", _QUEUE_FILE_TABLE)
        code, out, err, post_mock, patch_mock = self._run_queue_file(source)
        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        queue_posts = [call for call in post_mock.call_args_list
                       if (call[0][0] if call[0] else None) == self._queue_path()]
        self.assertEqual(
            len(queue_posts), 1,
            f"§S1's `/queue` is a FULL REPLACE — `queue-file` POSTs the whole "
            f"set exactly ONCE to {self._queue_path()}; "
            f"calls={post_mock.call_args_list!r}")
        patch_mock.assert_not_called()
        self.assertEqual(
            queue_posts[0][0][1].get("entries"), _QUEUE_FILE_ENTRIES,
            f"the POST body must carry every parsed row verbatim — wave from "
            f"the Wave cell's leading integer, dependsOn normalised to full "
            f"ids; got {queue_posts[0][0][1]!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "queue-file")
        self.assertIs(axi.get("ok"), True, f"got {axi!r}")
        self.assertEqual(
            axi.get("context", {}).get("projectKey"), self.PROJECT_KEY,
            f"the envelope's context must name the project the set was "
            f"registered against; got {axi!r}")

    def test_queue_file_malformed_row_fails_loudly_with_a_structured_envelope(self):
        source = self._source("broken.md", _QUEUE_FILE_MALFORMED_TABLE)
        code, out, err, post_mock, _patch = self._run_queue_file(source)
        self._assert_structured_failure(
            code, out, err, post_mock, _QUEUE_FILE_BETA)

    def test_queue_file_unreadable_source_fails_with_a_structured_envelope(self):
        absent = os.path.join(self.tmpdir, "absent-queue.md")
        code, out, err, post_mock, _patch = self._run_queue_file(absent)
        self._assert_structured_failure(code, out, err, post_mock, absent)


class ArduinoCruciblePlanFileCycleFlagTest(_BaseArduinoAxiTest):
    """§S1/§S2 driven through THIS client's real argparse and `run_verb`
    dispatch, so a client that never grew `--cycle` — or that kept `--cycles`
    `required=True` — is named by the failure rather than hidden behind "the
    fleet". The shared verb's own payload/refusal contract is asserted once,
    in `test_crucible_axi_shared.py`.

    RED, measured against this client today:
      * `--cycle` is not declared, so AC1/AC2/AC4 die in argparse with
        "unrecognized arguments: --cycle" — SystemExit 2 and an EMPTY stdout.
      * `--cycles` is `required=True`, so AC5's bare call gets argparse's own
        usage error: exit 2 with nothing on stdout, which is exactly why the
        exit code alone cannot discriminate and the ENVELOPE assertion carries
        the contract.
      * an empty `--cycles` reaches the shared
        `sys.exit("[crucible] ERROR: --cycles must name at least one cycle")`
        — exit 1, stderr, no envelope (AC6).
    """

    # Cycle 281's label, byte-for-byte off this project's own board: six
    # cycles the operator meant, ONE cycle `--cycles` filed, because the value
    # was semicolon-delimited. Input only — the row itself stays out of every
    # fixture (AC9) and the ids below are synthetic.
    SIX_SEGMENT_LABEL = (
        "C1 release gating — diamonds connected · membership from crs "
        "(AC1/AC1b/AC1c);C2 ordering — depends-on + queue sequence · fan-out "
        "· no synthetic wave edge (AC2/AC3/AC8);C3 labels — CR id + status · "
        "no title · track rides the node (AC6/AC5);C4 collapse by release "
        "(AC4);C5 live motion for IN_PROGRESS only · live roadmap renders "
        "(AC7/AC9);C6 VERIFY")

    # The CR-CRU-078 label, byte-for-byte: ordinary commas inside ONE label,
    # which `--cycles` split into three cycles nobody planned. The third
    # fixture is AC2's literal shape — commas AND semicolons in one value —
    # built as that label sitting inside a semicolon-delimited list, which is
    # exactly the collision. No single historical label carries both
    # delimiters: 281/324/328/340 are semicolon-only, and without a
    # comma-bearing case argparse's `--cycle`→`--cycles` prefix abbreviation
    # makes the assertion pass against today's client for the wrong reason.
    COMMA_LABEL = ("C1 data + authored order - proposals read, formatter "
                   "wiring, seq verbatim")
    UNSPLIT_LABELS = (SIX_SEGMENT_LABEL, COMMA_LABEL,
                      f"{COMMA_LABEL};C2 VERIFY")

    def _plan_file(self, extra_argv):
        resp = {"ok": True, "planId": "plan-x", "cr": "CR-FLAG",
                "cycles": [{"label": "a", "id": 9001}]}
        with mock.patch.object(self.module, "_post", return_value=resp,
                               create=True) as post_mock:
            code, out, err = _run_main(self.module, [
                "plan-file", "--cr", "CR-FLAG", "--title", "a plan",
                "--wave", "5", "--agent", "test-agent",
                "--project-dir", self.tmpdir] + extra_argv)
        return code, out, err, post_mock

    def _posted_payload(self, post_mock, out, err):
        calls = post_mock.call_args_list
        self.assertEqual(len(calls), 1,
                         f"exactly one plans POST expected; got {calls!r} "
                         f"stdout={out!r} stderr={err!r}")
        return calls[0][0][1]

    def _assert_structured_refusal(self, code, out, err, post_mock, *, ac):
        self.assertEqual(
            post_mock.call_args_list, [],
            f"{ac}: a refused plan-file must POST NOTHING — a mis-filed plan "
            f"is what the refusal exists to prevent")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "plan-file", f"{ac}: got {axi!r}")
        self.assertIs(axi.get("ok"), False,
                      f"{ac}: a refusal is an ok:false envelope; got {axi!r}")
        self.assertEqual(
            code, 2,
            f"{ac}: the fleet's hard-stop exit code is 2; got {code!r} with "
            f"stdout={out!r} stderr={err!r}")
        help_list = [str(h) for h in (axi.get("help") or [])]
        corrected = [h for h in help_list
                     if "--cycle " in h and "--cycles" not in h]
        self.assertTrue(
            corrected,
            f"{ac}: help[] must hand back the CORRECTED repeatable-`--cycle` "
            f"call, not the form that was refused; got help={help_list!r}")
        return axi

    def test_repeatable_cycle_flag_files_one_cycle_per_occurrence_in_order(self):
        """CR-CRU-107/AC1, REWRITTEN by CR-CRU-127 §S3: still one cycle per
        occurrence in the order given, but each entry now carries the kind
        declared at ITS position."""
        code, out, err, post_mock = self._plan_file(
            ["--cycle", "a", "--cycle-kind", "verify",
             "--cycle", "b", "--cycle-kind", "fix",
             "--cycle", "c", "--cycle-kind", "red-green"])
        self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
        payload = self._posted_payload(post_mock, out, err)
        self.assertEqual(
            payload.get("cycles"),
            [{"label": "a", "kind": "verify"},
             {"label": "b", "kind": "fix"},
             {"label": "c", "kind": "red-green"}],
            f"AC1 + §S1/§S3: three `--cycle` occurrences post three "
            f"cycles, in the order given, unsplit, each carrying its own "
            f"declared kind; got payload={payload!r}")

    def test_a_single_cycle_value_carrying_either_delimiter_files_exactly_one_cycle(self):
        """AC2, REWRITTEN by CR-CRU-127 §S4 to declare the kind the mandate now
        requires. The no-splitting rule itself is untouched."""
        for label in self.UNSPLIT_LABELS:
            with self.subTest(label=f"{label[:48]}…"):
                code, out, err, post_mock = self._plan_file(
                    ["--cycle", label, "--cycle-kind", "red-green"])
                self.assertEqual(code, 0, f"stdout={out!r} stderr={err!r}")
                payload = self._posted_payload(post_mock, out, err)
                self.assertEqual(
                    payload.get("cycles"),
                    [{"label": label, "kind": "red-green"}],
                    f"AC2: one `--cycle` is ONE cycle whose label is the value "
                    f"byte-for-byte, however many commas or semicolons it "
                    f"carries; got payload={payload!r}")

    def test_both_cycle_flags_together_are_refused_with_a_structured_envelope(self):
        code, out, err, post_mock = self._plan_file(
            ["--cycle", "a", "--cycles", "b,c"])
        axi = self._assert_structured_refusal(code, out, err, post_mock, ac="AC4")
        error = str(axi.get("error") or "")
        self.assertRegex(
            error, r"--cycle\b",
            f"AC4: the error must name BOTH flags; got error={error!r}")
        self.assertRegex(
            error, r"--cycles\b",
            f"AC4: the error must name BOTH flags; got error={error!r}")

    def test_neither_cycle_flag_is_refused_with_the_same_structured_envelope(self):
        code, out, err, post_mock = self._plan_file([])
        axi = self._assert_structured_refusal(code, out, err, post_mock, ac="AC5")
        self.assertRegex(
            str(axi.get("error") or ""), r"--cycle\b",
            f"AC5: the error must name the canonical flag the caller is "
            f"missing, not leave argparse to print a usage block; got {axi!r}")

    def test_an_empty_cycles_value_is_refused_with_an_envelope_not_a_bare_sys_exit(self):
        code, out, err, post_mock = self._plan_file(["--cycles", ",,"])
        axi = self._assert_structured_refusal(code, out, err, post_mock, ac="AC6")
        self.assertRegex(
            str(axi.get("error") or ""), r"--cycles\b",
            f"AC6: the converted refusal still names the flag that was empty; "
            f"got {axi!r}")
        self.assertNotIn(
            "[crucible] ERROR:", err,
            f"AC6: the bare sys.exit string is REPLACED by the envelope, not "
            f"printed beside it; got stderr={err!r}")


class ArduinoCrucibleRegisterCycleBindingTest(_BaseArduinoAxiTest):

    def test_register_cycle_flag_sends_cycleid_in_register_payload(self):
        with mock.patch.object(self.module, "_post", return_value={"ok": True},
                                create=True) as post_mock:
            code, out, _err = _run_main(self.module, [
                "register", "--role", "RED", "--agent", "CR-A-bound",
                "--cycle", "149", "--project-dir", self.tmpdir,
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        register_call = _post_call_for_path(post_mock, "/api/v2/agents/register")
        self.assertIsNotNone(register_call, "register must actually POST")
        self.assertEqual(
            register_call[0][1].get("cycleId"), 149,
            "the --cycle flag must ride the register body as cycleId verbatim")

    def test_register_without_cycle_flag_omits_cycleid_key(self):
        with mock.patch.object(self.module, "_post", return_value={"ok": True},
                                create=True) as post_mock:
            code, out, _err = _run_main(self.module, [
                "register", "--role", "report", "--agent", "CR-A-unbound",
                "--project-dir", self.tmpdir,
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        register_call = _post_call_for_path(post_mock, "/api/v2/agents/register")
        self.assertIsNotNone(register_call)
        self.assertNotIn(
            "cycleId", register_call[0][1],
            "no --cycle supplied -- the client must not fabricate a cycleId key")

    def test_register_409_refusal_envelope_surfaced_faithfully(self):
        server_message = "role RED requires a cycle binding — register with --cycle <cycleId>"
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": False, "error": server_message},
                                create=True) as post_mock:
            code, out, _err = _run_main(self.module, [
                "register", "--role", "RED", "--agent", "CR-A-refused",
                "--project-dir", self.tmpdir,
            ])
        self.assertNotEqual(code, 0, "a 409 refusal must exit non-zero")
        axi = self._decode_axi(out)
        self.assertIs(axi.get("ok"), False)
        self.assertEqual(
            axi.get("error"), server_message,
            "the server's refusal message must be passed through faithfully")
        self.assertIsNotNone(_post_call_for_path(post_mock, "/api/v2/agents/register"))


if __name__ == "__main__":
    unittest.main()
