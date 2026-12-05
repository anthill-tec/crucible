"""CR-CRU-030 C4 RED -- migrate `clients/arduino-crucible.py` to the shared
TOON-AXI envelope module `clients/_crucible_axi.py`, mirroring the
bun-crucible.py reference (CR-CRU-030 C1/C2) and the already-migrated
python/rust/mvn clients (C3 commit 9a2b29a; C4 mvn sibling
`test_mvn_crucible_axi.py`).

Contract pinned VERBATIM from
docs/changes/CR-CRU-030-fleet-toon-axi-compliance.md:

  §S2 -- "Apply CR-013's bun-client pattern ... to ... `arduino-crucible.py`:
  every AXI verb (register, unregister, plan-file, cycle-activate,
  cycle-done, cr-close, and the test/regression/auto-ingest ingest result,
  plus each stack's typecheck/compile gate) returns the §S1 envelope. The
  ingest-verb envelopes carry `context` (cycleId included)."

  §S4/§S6/§S7/§S8 -- the net-new verbs (`cycle-add`, `status`/`plans`,
  `checkpoint`/`stop`/`abort`, `gate-run`/`gate-report`) must also exist on
  every client and return the §S1 envelope.

  §S9 -- ingest verbs (and `register`) auto-attach to the open plan's
  ACTIVE cycle when `WORKFLOW_CYCLE_ID` is unset; no active cycle is a HARD
  ERROR (`ok:false`, non-zero exit, no POST), never a silent orphan.

RED phase: `clients/arduino-crucible.py` today (confirmed by reading the
source) prints ad-hoc plain-text lines (`print(f"[crucible] register: ...")`),
never references `_crucible_axi` anywhere, has no `_get`/`_patch` transport
seam at all (only `_post`), and has NO plan-file / cycle-activate /
cycle-done / cr-close / cycle-add / status / checkpoint / stop / abort /
gate-run / gate-report subcommands, nor `test`/`check` (today it's
`unit`/`compile`, the pre-migration toolchain-verb names; `test`/`check` are
the fleet-uniform post-migration names per the CR-CRU-030 C4 dispatch) --
`argparse` raises `SystemExit(2)` ("invalid choice") for every one of them.
Every test below therefore fails: either a decode of plain (non-TOON) stdout,
an `AttributeError` for a wrapper (`_emit_axi`/`_axi_context`/`_get`/`_patch`)
that does not exist yet, or `SystemExit(2)` from an unknown subcommand --
all valid RED per the sub-agent procedure (a missing-SUT-symbol/collection
error is not skipped).

This file is deliberately THIN per the CR-CRU-030 C4 dispatch: the AXI-CLI
conventions themselves (§S10-§S15) are already exhaustively tested against
the shared module + the bun reference; this file only proves
arduino-crucible.py is correctly WIRED to that shared behavior plus its own
toolchain -- the native HOST test harness is kept REAL (a tiny `make junit`
fixture, no actual g++/hardware compile needed, mirroring the "python: real
xmlrunner" precedent) while the heavy/not-always-installed `arduino-cli`
target compile is stubbed by a fake executable substituted via the
`ARDUINO_CLI` env var (mirroring the `gate-run` fake `no-mistakes` binary
technique already used against every client in this fleet's test suite).

Module-loading + HTTP-mocking convention copied verbatim from the sibling
python/rust/mvn test harnesses: load by file path via `importlib`, mock the
module's `_post`/`_get`/`_patch` HTTP transport seam so no live board is ever
touched. The project fixture declares its own board, an unreachable loopback
address, so a path the mocks do not cover fails fast against it and never
falls through to whatever board the install declares.

Invocation:
    python3 -m pytest tests/client/integration/test_arduino_crucible_axi.py -q
Fallback:
    python3 tests/client/integration/test_arduino_crucible_axi.py
"""

import contextlib
import importlib.util
import io
import os
import shutil
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

# CR-CRU-131 §S1b — the project fixture carries the `crucible.toml` an
# installed project has; the fleet census owns that helper (one fixture shape
# for the fleet), exactly as its bin-dir and drive helpers are shared.
from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
    install_project_limits,
)
from tests.client.live_run_harness import get_answering_health

from tests.client import CLIENT_SOURCE_DIR, client_script

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT_PATH = client_script("arduino-crucible.py")
SCRIPT_PATH_SOURCE = CLIENT_SOURCE_DIR / "arduino-crucible.py"
AXI_MODULE_PATH = client_script("_crucible_axi.py")
TOON_PATH = client_script("toon.py")

PASS_NATIVE_JUNIT_XML = (
    '<?xml version="1.0"?>'
    '<testsuite name="native" tests="1" failures="0">'
    '<testcase name="test_passes" time="0.001"/>'
    '</testsuite>'
)
# The `run` block a board answers an ingest of one passing case with.
_ONE_PASSED_RUN = {"passed": 1, "failed": 0, "pending": 0, "total": 1, "files": 1}

_RELAY_MARKER = "arduino-gate-axi-relay-marker-111"
_FINAL_SNAPSHOT = (
    'run:\n'
    '  id: "gate-axi-arduino-001"\n'
    f'  branch: {_RELAY_MARKER}\n'
    '  status: completed\n'
    '  head: fe98cd7\n'
    '  findings: 0\n'
    '  steps[1]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,10\n'
    'outcome: passed\n'
)
_FAKE_NO_MISTAKES_BODY = f'''
import sys

argv = sys.argv[1:]
if len(argv) >= 2 and argv[0] == "axi" and argv[1] in ("run", "status"):
    sys.stdout.write({_FINAL_SNAPSHOT!r})
    sys.exit(0)
else:
    sys.stderr.write("fake no-mistakes: unsupported invocation: " + repr(argv) + "\\n")
    sys.exit(1)
'''

_INTERIM_RELAY_MARKER = "arduino-gate-axi-interim-relay-marker-555"
# TOOL VERSION: `no-mistakes` v1.70.1 — the NINE-row ladder below (and its step
# names) is that version's pipeline, 2026-09-10; v1.72.0 was already published.
# This nine-row fixture is a SEALING snapshot: `status: completed` with a
# resolved outcome. The genuinely NON-TERMINAL nine-row shape a run really has
# while it is in flight is `_LIVE_NINE_ROW_IN_FLIGHT_SNAPSHOT` at the foot of
# this file (CR-CRU-117 §S3).
_INTERIM_SNAPSHOT_FINAL = (
    'run:\n'
    '  id: "gate-axi-arduino-interim-001"\n'
    f'  branch: {_INTERIM_RELAY_MARKER}\n'
    '  status: completed\n'
    '  head: cc33dd4\n'
    '  findings: 1\n'
    '  steps[9]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,100\n'
    '    rebase,completed,0,50\n'
    '    review,completed,1,200\n'
    '    test,completed,0,300\n'
    '    document,completed,0,150\n'
    '    lint,completed,0,80\n'
    '    push,completed,0,40\n'
    '    pr,skipped,0,10\n'
    '    ci,skipped,0,10\n'
    'outcome: passed\n'
)

# A fake `arduino-cli` substituted for the real (heavy, not always installed)
# toolchain: always fails compilation with a recognizable error line.
_FAKE_ARDUINO_CLI_BODY = '''#!/usr/bin/env python3
import sys
sys.stderr.write("error: expected ';' before '}' token\\n")
sys.exit(1)
'''


def _write_fake_executable(path, body):
    with open(path, "w") as f:
        f.write(f"#!{sys.executable}\n")
        f.write(body)
    st = os.stat(path)
    os.chmod(path, st.st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
    return path


def _write_native_make_junit_fixture(project_dir, sub="tests/native"):
    """A REAL, fast `make junit` target -- no g++/hardware compile, just a
    tiny helper script writing a passing JUnit fixture -- so the native HOST
    test harness invocation itself is exercised for real (mirrors the
    "python: real xmlrunner" toolchain precedent)."""
    native_dir = os.path.join(project_dir, *sub.split("/"))
    os.makedirs(native_dir, exist_ok=True)
    with open(os.path.join(native_dir, "write_junit.py"), "w") as f:
        f.write(
            "import os\n"
            "os.makedirs('reports', exist_ok=True)\n"
            f"with open('reports/TEST-Fixture.xml', 'w') as fh:\n"
            f"    fh.write({PASS_NATIVE_JUNIT_XML!r})\n"
        )
    with open(os.path.join(native_dir, "Makefile"), "w") as f:
        f.write(f"junit:\n\t{sys.executable} write_junit.py\n")
    return native_dir


def _load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _load_client_module():
    return _load_module(SCRIPT_PATH, "arduino_crucible_under_test_axi")


def _load_axi_module():
    return _load_module(AXI_MODULE_PATH, "crucible_axi_under_test_for_arduino")


def _load_toon_module():
    return _load_module(TOON_PATH, "toon_under_test_for_arduino_axi")


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched. Returns (code, stdout, stderr).
    Only SystemExit is caught -- any OTHER exception propagates so unittest
    reports it as an ERROR (still a valid RED signal)."""
    full_argv = ["arduino-crucible.py"] + argv
    stdout, stderr = io.StringIO(), io.StringIO()
    # os.environ is restored on exit: arduino's main() exports $AGENT_ID from --agent for its
    # children, which would otherwise leak into every later test in this process.
    with mock.patch.object(sys, "argv", full_argv), mock.patch.dict(os.environ):
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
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


def _plans_gets(get_mock):
    """The GET paths this run issued against the PLANS surface.

    CR-CRU-056 §S3's contract is that the client-side attach RESOLVER is gone:
    no plans lookup picks a cycle, and the ingest body carries no cycleId.
    That is what the assertion below pins. It used to spell it
    `get_mock.assert_not_called()` -- "no GET at all" -- which pins the
    TRANSPORT rather than the contract, and CR-CRU-094 §S3 makes the
    difference load-bearing: pre-flight reads the caller's OWN binding
    (`GET /api/v2/agents?project=<key>` -> `boundCycleId`) to answer "am I
    bound?", which resolves nothing and attaches nothing. Forbidding that read
    would guarantee nothing extra while forbidding the CR the spec mandates.
    """
    paths = []
    for call in get_mock.call_args_list:
        args, kwargs = call
        path = args[0] if args else kwargs.get("path")
        paths.append(str(path))
    return [p for p in paths if "/plans" in p]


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
        self.module = _load_client_module()
        self.toon = _load_toon_module()
        self.tmpdir = tempfile.mkdtemp(prefix="arduino-crucible-axi-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
            f.write(f"CRUCIBLE_PROJECT_NAME={self.PROJECT_NAME}\n")
        install_project_limits(self.tmpdir)
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "arduino-crucible.py")
        self._saved_env = {k: os.environ.get(k) for k in self.ENV_KEYS}
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmpdir, ignore_errors=True)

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


# ── §S9 auto-attach + hard error (via the `test` verb -- arduino has no ────
# separate `auto-ingest` verb; the CR's non-goals explicitly forbid adding
# NEW verbs beyond cycle-add/status/checkpoint/stop/abort, so `test` itself
# carries the §S9 auto-attach contract for this client) ─────────────────────


class ArduinoCrucibleCycleBindingTest(_BaseArduinoAxiTest):
    """CR-CRU-056 §S3/§S3c — the CR-CRU-036-era client-side active-cycle
    resolver (`resolve_attach_cycle`/`resolve_active_cycle_id`) and its
    warn+withhold flow are DELETED: a bound TDD agent cannot hit "no active
    cycle" (registration validates the binding up front), and ingest
    attachment is now the SERVER's job, stamped from the agent's registered
    `--cycle` binding. This class supersedes the CR-CRU-036-era
    ArduinoCrucibleAutoAttachTest: the withhold-wording pins it carried have
    no surviving purpose -- the client-side plans lookup they exercised no
    longer exists at all (`_get` is never even called by register/ingest any
    more) -- so they are retired here, not edited."""


    def test_ingest_verb_never_calls_get_and_sends_no_resolved_cycle_in_context(self):
        _write_native_make_junit_fixture(self.tmpdir)
        # Health answers as a board that decodes the reports, so the shared
        # ingest sends; every other read is the tolerant failure.
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": True, "run": _ONE_PASSED_RUN},
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get", side_effect=get_answering_health(),
                               create=True) as get_mock:
            code, out, _err = _run_main(self.module, [
                "test", "--agent", "CR-A-auto", "--project-dir", self.tmpdir,
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        self.assertEqual(
            _plans_gets(get_mock), [],
            "the client-side active-cycle resolver is DELETED -- no plans lookup "
            "may run before an ingest; got %r" % (_plans_gets(get_mock),))
        self.assertIsNone(_post_call_for_path(post_mock, "/api/v2/runs/parsed"),
                          "the run is never posted to the parsed route")
        ingest_call = _post_call_for_path(post_mock, "/api/v2/runs")
        self.assertIsNotNone(ingest_call, "the run must actually be POSTed")
        self.assertNotIn(
            "cycleId", ingest_call[0][1].get("context", {}),
            "the client must send NO client-resolved cycleId -- attachment "
            "is stamped server-side from the agent's registered binding")
        axi = self._decode_axi(out)
        self.assertNotIn("cycleId", axi.get("context", {}))


# ── Toolchain-specific: `test` runs real native `make junit`; `check` runs ──
# a fake `arduino-cli` compile (the real toolchain substituted, per the
# C4 dispatch: "arduino -> native host tests + arduino-cli compile") ────────


class ArduinoCrucibleToolchainTest(_BaseArduinoAxiTest):
    def test_test_verb_runs_real_native_make_junit_and_ingests_with_run_summary(self):
        """CR-CRU-056 §S3 retarget: attachment is server-stamped now, not
        client-resolved -- keeps proving the real native make-junit wiring
        still ingests correctly, dropping the dead active-cycle fixture."""
        os.environ.pop("WORKFLOW_CYCLE_ID", None)
        _write_native_make_junit_fixture(self.tmpdir)
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": True, "run": _ONE_PASSED_RUN},
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get", side_effect=get_answering_health(),
                               create=True):
            code, out, _err = _run_main(self.module, [
                "test", "--project-dir", self.tmpdir, "--agent", "CR-A-toolchain",
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "test")
        self.assertIs(axi.get("ok"), True)
        run = axi.get("run", {})
        self.assertEqual(run.get("passed"), 1)
        self.assertEqual(run.get("failed"), 0)
        self.assertIsNone(_post_call_for_path(post_mock, "/api/v2/runs/parsed"),
                          "the native make-junit run is never posted to the parsed route")
        ingest_call = _post_call_for_path(post_mock, "/api/v2/runs")
        self.assertIsNotNone(ingest_call, "the real native make-junit run must actually be POSTed")
        self.assertNotIn(
            "cycleId", ingest_call[0][1].get("context", {}),
            "the real native test run's ingest payload must send no "
            "client-resolved cycleId -- attachment is server-stamped",
        )

    def test_test_verb_includes_captured_runner_output_as_raw_in_its_runs_ingest(self):
        """CR-CRU-038 §S2b -- `_run_native_tests_body` captures `make junit`'s
        combined output; that captured output flows into the `/api/v2/runs`
        body the shared ingest sends, as `raw`, for a successful run."""
        os.environ.pop("WORKFLOW_CYCLE_ID", None)
        marker = "ARDUINO_RAW_CAPTURE_MARKER_3390"
        native_dir = os.path.join(self.tmpdir, "tests", "native")
        os.makedirs(native_dir, exist_ok=True)
        with open(os.path.join(native_dir, "write_junit.py"), "w") as f:
            f.write(
                "import os\n"
                "os.makedirs('reports', exist_ok=True)\n"
                "with open('reports/TEST-Fixture.xml', 'w') as fh:\n"
                f"    fh.write({PASS_NATIVE_JUNIT_XML!r})\n"
            )
        with open(os.path.join(native_dir, "Makefile"), "w") as f:
            f.write(f"junit:\n\t@echo {marker}\n\t{sys.executable} write_junit.py\n")
        with mock.patch.object(self.module, "_post",
                                return_value={"ok": True,
                                               "run": {"passed": 1, "failed": 0, "total": 1}},
                                create=True) as post_mock, \
             mock.patch.object(self.module, "_get",
                                side_effect=get_answering_health(
                                    self._active_cycle_plans(51)),
                                create=True):
            code, out, _err = _run_main(self.module, [
                "test", "--project-dir", self.tmpdir, "--agent", "CR-A-raw",
            ])
        self.assertEqual(code, 0, f"stdout={out!r}")
        self.assertIsNone(_post_call_for_path(post_mock, "/api/v2/runs/parsed"),
                          "the native make-junit run is never posted to the parsed route")
        ingest_call = _post_call_for_path(post_mock, "/api/v2/runs")
        self.assertIsNotNone(ingest_call, "the native make-junit run must actually be POSTed")
        payload = ingest_call[0][1]
        self.assertIn(
            marker, payload.get("raw") or "",
            f"the real captured native make-junit runner output must flow "
            f"into the ingest payload's `raw` field; got payload "
            f"keys={sorted(payload)!r}",
        )

    def test_check_verb_runs_arduino_cli_compile_and_ingests_compile_errors(self):
        os.environ.pop("WORKFLOW_CYCLE_ID", None)
        fake_cli_dir = tempfile.mkdtemp(prefix="fake-arduino-cli-")
        fake_cli_path = os.path.join(fake_cli_dir, "arduino-cli")
        _write_fake_executable(fake_cli_path, _FAKE_ARDUINO_CLI_BODY)
        with mock.patch.object(self.module, "ARDUINO_CLI", fake_cli_path), \
             mock.patch.object(self.module, "_post", return_value={"ok": True},
                                create=True) as post_mock:
            try:
                code, out, _err = _run_main(self.module, [
                    "check", "--project-dir", self.tmpdir, "--agent", "CR-A-check",
                ])
            finally:
                shutil.rmtree(fake_cli_dir, ignore_errors=True)
        self.assertNotEqual(code, 0, "a failing arduino-cli compile must exit non-zero")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "check")
        self.assertIs(axi.get("ok"), False)
        compile_call = _post_call_for_path(post_mock, "/api/v2/runs/compile")
        self.assertIsNotNone(compile_call, "a failing check must ingest the compile error")
        self.assertIn("expected ';'", compile_call[0][1].get("errors", ""))

    def test_setting_workflow_cycle_id_env_has_no_effect_on_check_verb_ingest(self):
        """CR-CRU-036 §S1: WORKFLOW_CYCLE_ID is REMOVED -- setting it must not
        make a cycleId appear in the compile-error ingest context."""
        os.environ["WORKFLOW_CYCLE_ID"] = "51"
        fake_cli_dir = tempfile.mkdtemp(prefix="fake-arduino-cli-")
        fake_cli_path = os.path.join(fake_cli_dir, "arduino-cli")
        _write_fake_executable(fake_cli_path, _FAKE_ARDUINO_CLI_BODY)
        with mock.patch.object(self.module, "ARDUINO_CLI", fake_cli_path), \
             mock.patch.object(self.module, "_post", return_value={"ok": True},
                                create=True) as post_mock:
            try:
                code, out, _err = _run_main(self.module, [
                    "check", "--project-dir", self.tmpdir, "--agent", "CR-A-check",
                ])
            finally:
                shutil.rmtree(fake_cli_dir, ignore_errors=True)
        self.assertNotEqual(code, 0, "a failing arduino-cli compile must exit non-zero")
        compile_call = _post_call_for_path(post_mock, "/api/v2/runs/compile")
        self.assertIsNotNone(compile_call, "a failing check must ingest the compile error")
        self.assertIsNone(
            (compile_call[0][1].get("context") or {}).get("cycleId"),
            "WORKFLOW_CYCLE_ID=51 must have NO EFFECT -- the env var is no "
            "longer read anywhere in the client",
        )


# ═══════════════════════════════════════════════════════════════════════════
# CR-CRU-075 §S1 (AC1/AC2/AC6) — `queue-file` reaches THIS client too
#
# CR-CRU-014 §S2 shipped `queue-file` on python-crucible.py alone. The shared
# `_crucible_axi.cmd_queue_file` / `parse_queue_table` were fleet-available
# from the start; only the verb SURFACE was not, so an orchestrator on any
# other stack gets argparse's `invalid choice: 'queue-file'` — a bare
# SystemExit(2) — where every other workflow verb answers with an envelope
# (AXI principle 6, CR-CRU-030 §S13).
#
# Asserted HERE, in this client's own suite, rather than as one fleet-wide set
# comparison: a five-for-five that fails must NAME the client that lost the
# verb, not report "expected 5, got 4". The shared registrar's own contract
# lives in `test_crucible_axi_shared.py`.
#
# The fixture's CR ids live in module constants and are never spelled inside
# an assertion (CR-CRU-097 §S1's residue rule), in a namespace this section
# invents so no board id can decay here.
# ═══════════════════════════════════════════════════════════════════════════

# ── CR-CRU-117 §S3 — the REAL in-flight shape, driven as NON-TERMINAL ──────
#
# TOOL VERSION: `no-mistakes` v1.70.1 (captured 2026-09-10; v1.72.0 was already
# published). The nine rows and their step NAMES are that version's pipeline —
# recorded because the coupling is load-bearing: if the tool gains or loses a
# step, a nine-row assertion goes red for a TOOL-VERSION reason with no defect
# behind it, and a reader has to be able to tell which is which.
#
# WHY THIS FIXTURE EXISTS. The progressive 3/6/8-row snapshots above are a
# shape the tool never produces, and `_INTERIM_SNAPSHOT_FINAL` — the only
# nine-row fixture this suite had — is `status: completed` with a resolved
# outcome, i.e. a SEALING snapshot. So nothing here ever drove the shape a run
# REALLY has while in flight: nine rows, `status: running`, NO top-level
# `outcome`, unrun steps carrying `pending`. That gap is how `cmd_gate_run`'s
# `0 < nsteps < 9` guard reached a release while posting no interim gate for
# any real run.
_LIVE_LADDER_RELAY_MARKER = "arduino-gate-axi-live-ladder-marker-909"
_LIVE_NINE_ROW_IN_FLIGHT_SNAPSHOT = (
    'run:\n'
    '  id: "gate-axi-arduino-live-001"\n'
    f'  branch: {_LIVE_LADDER_RELAY_MARKER}\n'
    '  status: running\n'
    '  head: abc0909\n'
    '  findings: 0\n'
    '  steps[9]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,100\n'
    '    rebase,completed,0,50\n'
    '    review,running,0,412006\n'
    '    test,pending,0,0\n'
    '    document,pending,0,0\n'
    '    lint,pending,0,0\n'
    '    push,pending,0,0\n'
    '    pr,pending,0,0\n'
    '    ci,pending,0,0\n'
)

# That ladder as the GATE must carry it: every name present, every status
# mapped, `pending` REPRESENTED rather than dropped or inferred green.
_LIVE_LADDER_MAPPED_STATUSES = ["passed", "passed", "running", "pending",
                                "pending", "pending", "pending", "pending",
                                "pending"]

# `axi status` answers with the live ladder while `axi run` blocks, then the run
# resolves and prints its SEALING snapshot — the real tool's own division.
_FAKE_NO_MISTAKES_LIVE_LADDER_BODY = '''
import sys
import time

argv = sys.argv[1:]
if len(argv) >= 2 and argv[0] == "axi" and argv[1] == "status":
    sys.stdout.write({live!r})
    sys.exit(0)
if len(argv) >= 2 and argv[0] == "axi" and argv[1] == "run":
    time.sleep(1.0)
    sys.stdout.write({sealed!r})
    sys.exit(0)
sys.stderr.write("fake no-mistakes: unsupported invocation: " + repr(argv) + "\\n")
sys.exit(1)
'''.format(live=_LIVE_NINE_ROW_IN_FLIGHT_SNAPSHOT, sealed=_INTERIM_SNAPSHOT_FINAL)


class ArduinoCrucibleLiveInFlightLadderTest(_BaseArduinoAxiTest):
    """CR-CRU-117 §S2/§S3 — this client streams the ladder of a run that is
    still going, driven on the shape the tool really emits.

    The interim gate is asserted by its CONTENT rather than by its position:
    the seal is the only gate carrying the commit it gated, so `push` separates
    them however the loop happens to order its posts."""

    def test_gate_run_streams_the_live_nine_row_ladder_before_it_seals(self):
        saved_path = os.environ.get("PATH", "")
        fake_bin_dir = tempfile.mkdtemp(prefix="fake-no-mistakes-arduino-live-")
        fake_path = os.path.join(fake_bin_dir, "no-mistakes")
        _write_fake_executable(fake_path, _FAKE_NO_MISTAKES_LIVE_LADDER_BODY)
        os.environ["PATH"] = fake_bin_dir + os.pathsep + saved_path

        calls = []

        def fake_post(path, payload):
            calls.append((path, dict(payload) if isinstance(payload, dict) else payload))
            return {"ok": True}

        try:
            with mock.patch.object(self.module, "_post", side_effect=fake_post, create=True):
                code, out, _err = _run_main(self.module, [
                    "gate-run", "--intent", "stream the live ladder",
                    "--agent", "test-agent", "--project-dir", self.tmpdir,
                ])
        finally:
            os.environ["PATH"] = saved_path
            shutil.rmtree(fake_bin_dir, ignore_errors=True)

        self.assertEqual(code, 0, f"stdout={out!r}")
        gates = [p for path, p in calls if path == "/api/v2/gates"]
        interim = [p for p in gates if "push" not in p.get("gate", {})]
        seals = [p for p in gates if "push" in p.get("gate", {})]

        self.assertEqual(
            len(interim), 1,
            "a nine-row ladder with `pending` rows and no top-level `outcome` "
            "is a run STILL GOING, so exactly one interim gate reaches the "
            "board for it: the guard tests terminality, not the row count the "
            "tool always emits (no-mistakes v1.70.1); got " + repr(gates))
        self.assertEqual(
            [s.get("status") for s in interim[0].get("gate", {}).get("steps", [])],
            _LIVE_LADDER_MAPPED_STATUSES,
            "the interim gate carries ALL NINE steps with their mapped "
            "statuses — `pending` represented, not dropped and not inferred "
            "green; got " + repr(interim[0]))
        self.assertIs(
            interim[0].get("gate", {}).get("inFlight"), True,
            "and it is MARKED in flight inside the gate object, so the board's "
            "readers can tell a snapshot from a verdict; got " + repr(interim[0]))

        self.assertEqual(
            [(p.get("gate", {}).get("outcome"), p.get("gate", {}).get("inFlight"))
             for p in seals],
            [("passed", None)],
            "and the run still SEALS exactly once, unmarked: a marked seal "
            "would be ignored by the very readers the mark exists for; got "
            + repr(gates))


class ArduinoCrucibleGateRunEnvelopeTest(_BaseArduinoAxiTest):
    """`gate-run`, which spawns a stand-in `no-mistakes`, answers in its
    envelope; the in-process verbs' envelopes are
    `tests/client/unit/test_arduino_crucible_verbs_answer_in_their_envelope.py`."""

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

    def test_gate_run_prints_toon_envelope_with_no_prefer_gate_run_warning(self):
        saved_path = os.environ.get("PATH", "")
        fake_bin_dir = tempfile.mkdtemp(prefix="fake-no-mistakes-arduino-")
        fake_path = os.path.join(fake_bin_dir, "no-mistakes")
        _write_fake_executable(fake_path, _FAKE_NO_MISTAKES_BODY)
        os.environ["PATH"] = fake_bin_dir + os.pathsep + saved_path
        try:
            code, out, _err, _p, _g, _pa = self._run(
                ["gate-run", "--intent", "verify the refactor", "--agent", "test-agent",
                 "--project-dir", self.tmpdir], post_return={"ok": True})
        finally:
            os.environ["PATH"] = saved_path
            shutil.rmtree(fake_bin_dir, ignore_errors=True)

        self.assertEqual(code, 0, f"stdout={out!r}")
        self.assertIn(_RELAY_MARKER, out,
                      "gate-run must relay the no-mistakes axi detail to its own stdout")
        axi = self._decode_axi(out)
        self.assertEqual(axi.get("verb"), "gate-run")
        self.assertIs(axi.get("ok"), True)
        codes = [w.get("code") for w in axi.get("warnings", [])]
        self.assertNotIn("prefer-gate-run", codes,
                          "gate-run is itself the streaming standard -- it must never "
                          "carry the prefer-gate-run discouragement")


if __name__ == "__main__":
    unittest.main()
