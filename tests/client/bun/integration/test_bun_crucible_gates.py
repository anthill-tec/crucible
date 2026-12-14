"""CR-CRU-013 §S4c/§S5 (cycle 48) — fleet gate/milestone verbs in
`clients/bun-crucible.py`: `gate-run` (the axi-PROXY wrapper), `gate-report`
(report-only), `milestone`, and the `cr-close` cr-merged hook.

Endpoint contracts pinned VERBATIM from docs/changes/CR-CRU-013-gate-events.md:

  §S1  POST /api/v2/gates
       {projectKey, agentId, context?{wave, track?},
        gate:{intent, outcome, steps:[{name, status, findings?, fixRounds?}],
              fixes?, push?:{commit, remote}, pr?}}
       outcome in {checks-passed, passed, failed, cancelled}.

  §S4b/§S4c POST /api/v2/milestones
       {projectKey, agentId, type, label?, context?{cr, wave, track}, commit?}
       type in {gap-analysis, design-review, stage-flip, custom, cr-merged}.

  §S4c cr-merged marker (AC 141, verbatim example):
       {type:"cr-merged", label:<CR id>, context:{cr, wave}, commit:<sha>}
       — sent by the `cr-close` verb automatically on a successful close.

  AC 147 (gate-report, verbatim): `bun-crucible.py gate-report --outcome passed
       --commit abc1234 --steps "review:passed,test:passed"` posts a valid gate
       with context.wave from WORKFLOW_WAVE; unset env -> no wave key.

  AC 148 (gate-run, verbatim): with a fake `no-mistakes` on PATH emitting a
       scripted TOON stream (steps completing over a few seconds),
       `bun-crucible.py gate-run --intent "..."` (a) posts >=1 INTERIM gate to
       /api/v2/gates before the final sealing post (throttled per §S2b) and
       (b) a final gate whose outcome matches the stream -- WITHOUT the caller
       issuing any POST itself; (c) the no-mistakes axi detail is still
       RELAYED to the caller (proxy role).

RED phase: `clients/bun-crucible.py` today (as of C4 GREEN) defines no
`cmd_gate_run`, `cmd_gate_report`, or `cmd_milestone` subcommands at all, and
`cmd_cr_close` does not emit any /api/v2/milestones POST. Every test below
therefore fails either at argparse dispatch (`gate-run`/`gate-report`/
`milestone` are not registered subcommands -> SystemExit(2) "invalid choice",
not the asserted 0) or on the cr-merged call-count assertion (0 calls found,
not 1) -- real behavioral RED, not a missing-symbol accident.

Module-loading convention: this file targets the REPO's `clients/` copy
directly (REPO_ROOT-relative), NOT the `~/.claude/scripts` mirror that an older
generation of sibling harnesses once loaded from (history — that mirror is
retired now, and every harness here is REPO_ROOT-relative). Reason: `gate-report`/`gate-run` are speced to consume
`clients/toon.py` (§S5, C4) for TOON decoding, and only the in-repo `clients/`
directory has `toon.py` sitting next to `bun-crucible.py` (the home mirror is
retired and nothing syncs it — there is no install step that ever will). This
matched the REPO_ROOT-relative loading convention of `test_toon.py`, retired by
CR-CRU-046 C2 (`987b331`) once `clients/toon.py` was rewritten as a full
official-spec port; the live example of that convention is now
`test_cr046_official_toon_roundtrip.py`.

HTTP isolation: per the dispatch's cycle-specific constraint, every test here
mocks the module's SAME single HTTP transport seams the sibling lifecycle
harness already established -- `_post`/`_get`/`_patch` -- so nothing here ever
touches the live server at :3849. `bun test`/`bun`/network are never invoked;
CLI dispatch goes through the REAL `argparse` parser via `module.main()` with
`sys.argv` patched, so this file never has to guess internal Namespace
attribute ('dest') names for the brand-new subcommands -- only the flag names
the CR text/AC give verbatim (--outcome, --commit, --steps, --type, --label,
--cr, --intent).

GATE-RUN WIRE CONTRACT (resolved 2026-07-18 via `no-mistakes axi ... --help`,
orchestrator correction -- supersedes an earlier single-stream assumption):
`axi run --intent "<goal>" [--yes]` BLOCKS and, once resolved, prints the
FINAL TOON snapshot; `axi status [--run ID]` is a SEPARATE one-shot poll that
returns the active/most-recent run's current detail WITHOUT disturbing it
(exactly the shape of tests/fixtures/no-mistakes-axi-status.toon); `axi
respond --action ...` answers an awaiting gate. There is no single streaming
call. gate-run must therefore: launch `axi run` in the background, POLL `axi
status` at the throttled §S2b cadence while it is in flight (posting
throttled INTERIM gates decoded via clients/toon.py), and POST the FINAL
sealing gate from `axi run`'s own resolved outcome when it exits -- all
without the caller issuing any POST itself, while relaying the axi detail to
the caller's own stdout (proxy role). The fake `no-mistakes` below implements
BOTH `axi run` (writes progressive snapshots to a shared state file over
~3 real seconds, then prints the final) and `axi status` (reads whatever is
currently in that state file, fast, no sleep). §S2b cadence is still assumed
to reuse the same >=2-second `_Narrator` constant (CR-CRU-008) since that is
the only concrete cadence value this codebase defines; this file's `--yes` /
ask-user proxy-decision path (`axi respond`) is intentionally NOT covered --
AC 148 does not exercise a genuine ask-user gate, so that path is out of
scope here.

Only `gate-run`, which spawns a stand-in `no-mistakes`, is driven here; the
in-process `gate-report`, `milestone` and `cr-close` verbs are
`tests/client/unit/test_a_bun_gate_report_milestone_and_cr_close_post_their_markers.py`.

Invocation:
    python3 -m pytest tests/client/bun/integration/test_bun_crucible_gates.py -q
Fallback:
    python3 tests/client/bun/integration/test_bun_crucible_gates.py
"""

import contextlib
import copy
import importlib.util
import io
import json
import os
import shutil
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tests.client.client_fleet_envelope_census_helpers import (
    _UNREACHABLE_CRUCIBLE_URL,
    declare_and_require_board,
)
from tests.client import client_script
from tests.client.client_cadence_settings import short_settings

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT_PATH = client_script("bun-crucible.py")
#: The factor the gate-run drive's poll cadence and tick, and the fake run's
#: own durations, are shortened by: 2.0 s / 0.4 s become 0.6 s / 0.12 s.
GATE_RUN_SCALE = 0.3


def _load_bun_crucible_module():
    """Load clients/bun-crucible.py by file path (hyphenated filename can't be
    `import`ed normally) -- same technique as the sibling client harnesses,
    but pointed at the REPO copy (see module docstring for why)."""
    if not SCRIPT_PATH.exists():
        raise unittest.SkipTest(f"bun-crucible.py not found at {SCRIPT_PATH}")
    spec = importlib.util.spec_from_file_location("bun_crucible_under_test_gates", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_main(module, argv):
    """Invoke module.main() with sys.argv patched to `argv` (prefixed with a
    fake prog name). Returns (exit_code, captured_stdout, captured_stderr).
    Only SystemExit is caught -- any OTHER exception propagates so unittest
    reports it as an ERROR (still a valid RED signal, not silently
    swallowed)."""
    full_argv = ["bun-crucible.py"] + argv
    stdout = io.StringIO()
    stderr = io.StringIO()
    with mock.patch.object(sys, "argv", full_argv):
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


def _assert_subcommand_recognized(testcase, stderr):
    """A negative-path test that merely asserts `code != 0` would ALSO pass
    (vacuously) against today's RED baseline, where the subcommand doesn't
    exist at all and argparse itself rejects it with exit code 2. Guard every
    such test with this: it fails loudly while the verb is unregistered
    (`invalid choice`) and only stops failing once the real subcommand exists
    and is doing its OWN error handling."""
    testcase.assertNotIn(
        "invalid choice", stderr,
        f"the subcommand itself must be registered (argparse rejected it "
        f"outright, this is not the target error path yet): {stderr!r}",
    )


class _BaseClientVerbTest(unittest.TestCase):
    """Shared tmp-project-dir + WORKFLOW_* env isolation for the verb tests."""

    PROJECT_KEY = "test-key-override-me"
    ENV_KEYS = ("WORKFLOW_WAVE", "WORKFLOW_ROLE", "WORKFLOW_CYCLE_ID", "WORKFLOW_CYCLE")

    def setUp(self):
        self.module = _load_bun_crucible_module()
        self.tmpdir = tempfile.mkdtemp(prefix="bun-crucible-gates-")
        with open(os.path.join(self.tmpdir, ".env"), "w") as f:
            f.write(f"CRUCIBLE_PROJECT_KEY={self.PROJECT_KEY}\n")
        # A verb resolves its board from the project it works in: declare
        # one. The transport is patched, so it is never contacted.
        declare_and_require_board(self.tmpdir, _UNREACHABLE_CRUCIBLE_URL,
                                  "bun-crucible.py")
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


# ---------------------------------------------------------------------------
# gate-run -- the axi-PROXY wrapper. AC 148.
# ---------------------------------------------------------------------------

# A distinctive marker planted in every scripted TOON snapshot's `run.branch`
# field -- proves the axi detail was genuinely RELAYED to gate-run's own
# stdout (the caller/orchestrator's view), not swallowed behind a terse
# "ingest: ok=True" line.
_RELAY_MARKER = "gate-run-relay-marker-xyz123"

# Four progressive snapshots of a 9-step no-mistakes ladder. R1/R2/R3 are
# NOT resolved (no top-level `outcome`); FINAL is. Real elapsed time between
# R1 and R3 exceeds the >=2s §S2b cadence (CR-CRU-008 `_Narrator` default)
# so a correctly-throttled implementation has exactly one legitimate window
# to fire an INTERIM post before the unconditional final seal.
_SNAPSHOT_1 = (
    'run:\n'
    '  id: "gate-run-test-001"\n'
    f'  branch: {_RELAY_MARKER}\n'
    '  status: running\n'
    '  head: abc1234\n'
    '  findings: 0\n'
    '  steps[3]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,100\n'
    '    rebase,completed,0,50\n'
    '    review,completed,1,200\n'
)
_SNAPSHOT_2 = (
    'run:\n'
    '  id: "gate-run-test-001"\n'
    f'  branch: {_RELAY_MARKER}\n'
    '  status: running\n'
    '  head: abc1234\n'
    '  findings: 1\n'
    '  steps[6]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,100\n'
    '    rebase,completed,0,50\n'
    '    review,completed,1,200\n'
    '    test,completed,0,300\n'
    '    document,completed,0,150\n'
    '    lint,completed,0,80\n'
)
_SNAPSHOT_3 = (
    'run:\n'
    '  id: "gate-run-test-001"\n'
    f'  branch: {_RELAY_MARKER}\n'
    '  status: running\n'
    '  head: abc1234\n'
    '  findings: 1\n'
    '  steps[8]{step,status,findings,duration_ms}:\n'
    '    intent,completed,0,100\n'
    '    rebase,completed,0,50\n'
    '    review,completed,1,200\n'
    '    test,completed,0,300\n'
    '    document,completed,0,150\n'
    '    lint,completed,0,80\n'
    '    push,completed,0,40\n'
    '    pr,skipped,0,10\n'
)
_SNAPSHOT_FINAL = (
    'run:\n'
    '  id: "gate-run-test-001"\n'
    f'  branch: {_RELAY_MARKER}\n'
    '  status: completed\n'
    '  head: abc1234\n'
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

# Real `no-mistakes axi` contract (confirmed via `no-mistakes axi ... --help`,
# per orchestrator correction 2026-07-18): `axi run --intent "<goal>" [--yes]`
# BLOCKS and, once resolved, prints the FINAL TOON snapshot. `axi status
# [--run ID]` is the separate ONE-SHOT poll target -- it returns whatever the
# active/most-recent run currently looks like, WITHOUT disturbing it (this is
# exactly the shape of tests/fixtures/no-mistakes-axi-status.toon). There is
# no single "streaming stdout" from one call; gate-run must launch `axi run`
# in the background and separately POLL `axi status` while it is in flight.
#
# The fake below is TWO behaviours in one script, dispatched on argv[0:2]:
#   `axi run`    -- writes progressive snapshots to a shared STATE_FILE (env
#                   GATE_RUN_FAKE_STATE) as steps complete over ~3.3 seconds
#                   times GATE_RUN_FAKE_TIME_SCALE (default 1; the test sets
#                   the same factor its gate-run cadence is shortened by, so
#                   the run still spans the same cadence windows), then
#                   prints the FINAL resolved TOON to its OWN stdout and
#                   exits -- mirroring axi run's real blocking-until-outcome
#                   behavior.
#   `axi status` -- reads whatever is CURRENTLY in STATE_FILE and prints it,
#                   fast, no sleep -- mirroring the real non-disturbing poll.
_FAKE_NO_MISTAKES_BODY = '''
import json
import os
import sys
import time

argv = sys.argv[1:]
state_file = os.environ.get("GATE_RUN_FAKE_STATE")
scale = float(os.environ.get("GATE_RUN_FAKE_TIME_SCALE", "1"))


def _write_state(text):
    if state_file:
        with open(state_file, "w") as f:
            f.write(text)


if len(argv) >= 2 and argv[0] == "axi" and argv[1] == "run":
    argv_file = os.environ.get("GATE_RUN_FAKE_ARGV_FILE")
    if argv_file:
        with open(argv_file, "w") as f:
            json.dump(argv, f)
    _write_state({s1!r})
    time.sleep(1.0 * scale)
    _write_state({s2!r})
    time.sleep(1.5 * scale)
    _write_state({s3!r})
    time.sleep(0.8 * scale)
    _write_state({sf!r})
    sys.stdout.write({sf!r})
    sys.exit(0)
elif len(argv) >= 2 and argv[0] == "axi" and argv[1] == "status":
    content = ""
    if state_file and os.path.exists(state_file):
        with open(state_file) as f:
            content = f.read()
    sys.stdout.write(content or {s1!r})
    sys.exit(0)
else:
    sys.stderr.write("fake no-mistakes: unsupported invocation: " + repr(argv) + "\\n")
    sys.exit(1)
'''.format(s1=_SNAPSHOT_1, s2=_SNAPSHOT_2, s3=_SNAPSHOT_3, sf=_SNAPSHOT_FINAL)


class GateRunAxiProxyTest(_BaseClientVerbTest):
    PROJECT_KEY = "test-key-gaterun"

    def setUp(self):
        super().setUp()
        self._saved_path = os.environ.get("PATH", "")
        self.fake_bin_dir = tempfile.mkdtemp(prefix="fake-no-mistakes-bin-")
        fake_path = os.path.join(self.fake_bin_dir, "no-mistakes")
        with open(fake_path, "w") as f:
            f.write(f"#!{sys.executable}\n")
            f.write(_FAKE_NO_MISTAKES_BODY)
        st = os.stat(fake_path)
        os.chmod(fake_path, st.st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
        os.environ["PATH"] = self.fake_bin_dir + os.pathsep + self._saved_path

        self.argv_file = os.path.join(self.tmpdir, "argv.json")
        self.state_file = os.path.join(self.tmpdir, "state.toon")
        os.environ["GATE_RUN_FAKE_ARGV_FILE"] = self.argv_file
        os.environ["GATE_RUN_FAKE_STATE"] = self.state_file
        os.environ["GATE_RUN_FAKE_TIME_SCALE"] = repr(GATE_RUN_SCALE)

    def tearDown(self):
        os.environ["PATH"] = self._saved_path
        os.environ.pop("GATE_RUN_FAKE_ARGV_FILE", None)
        os.environ.pop("GATE_RUN_FAKE_STATE", None)
        os.environ.pop("GATE_RUN_FAKE_TIME_SCALE", None)
        shutil.rmtree(self.fake_bin_dir, ignore_errors=True)
        super().tearDown()

    def test_gate_run_polls_status_for_interim_gates_and_seals_final_from_run_outcome(self):
        """gate-run must (1) launch `axi run --intent ...` in the BACKGROUND
        (not block on it immediately), (2) POLL `axi status` at the throttled
        §S2b cadence WHILE it is in flight, decoding each snapshot via
        clients/toon.py and POSTing throttled INTERIM gates, (3) POST the
        FINAL sealing gate from `axi run`'s own resolved outcome once it
        exits, (4) do all of this WITHOUT the caller issuing any POST itself,
        and (5) still RELAY the axi detail to the caller's own stdout (proxy
        role)."""
        short_settings(self, self.module,
                       gate_poll_cadence_seconds=2.0 * GATE_RUN_SCALE,
                       gate_poll_tick_seconds=0.4 * GATE_RUN_SCALE)
        calls = []

        def fake_post(path, payload):
            calls.append((path, copy.deepcopy(payload)))
            return {"ok": True}

        argv = ["gate-run", "--intent", "verify the auth flow refactor",
                "--agent", "test-agent", "--project-dir", self.tmpdir]
        with mock.patch.object(self.module, "_post", side_effect=fake_post):
            code, out, _err = _run_main(self.module, argv)

        self.assertEqual(code, 0)

        # (5) proxy role: the underlying axi detail must be genuinely
        # relayed to the CALLER's own stdout, not swallowed behind a terse
        # ingest confirmation line.
        self.assertIn(_RELAY_MARKER, out,
                       "gate-run must relay the no-mistakes axi detail to its "
                       "own stdout (proxy role) -- the caller must see it")

        gate_calls = [c for c in calls if c[0] == "/api/v2/gates"]
        # (2) + (3): at least one throttled interim (from an `axi status`
        # poll while the run was still in flight) BEFORE an unconditional
        # final seal (from `axi run`'s own resolved outcome). Upper bound is
        # generous (poll cadence is a GREEN implementation detail) but still
        # proves throttling isn't posting on every tick of a fast loop.
        self.assertGreaterEqual(len(gate_calls), 2,
                                 f"expected >=1 interim + 1 final gate POST, got {calls}")
        self.assertLessEqual(len(gate_calls), 5,
                              f"throttling must bound the poll-driven interim posts, got {calls}")
        # (4) the caller issues NO POST itself -- gate-run owns ALL plumbing,
        # and nothing besides /api/v2/gates should ever be hit here.
        # Re-pin (approved by the orchestrator — user ruling 2026-10-08): the
        # gate's snapshots post under the RUN IDENTITY (`<caller>\u00b7gate\u00b7<run>`,
        # `<run>` the first 8 characters of the no-mistakes run id),
        # whose own lifecycle (open/heartbeat/removal) is the ONLY other
        # plumbing allowed; any other call, or a lifecycle call for any
        # other id, still fails the comparison below.
        run_identity = "test-agent\u00b7gate\u00b7" + "gate-run-test-001"[:8]
        lifecycle_paths = ("/api/v2/agents/heartbeat", "/api/v2/agents/register",
                           "/api/v2/agents/unregister")
        identity_calls = [c for c in calls if c[0] in lifecycle_paths
                          and isinstance(c[1], dict)
                          and c[1].get("agentId") == run_identity]
        self.assertTrue(
            any(c[0] == "/api/v2/agents/heartbeat" for c in identity_calls),
            f"the run identity {run_identity!r} must be opened/heartbeated; "
            f"got {calls}")
        other_calls = [c for c in calls if c not in identity_calls]
        self.assertEqual(other_calls, gate_calls,
                          "gate-run owns ALL Crucible plumbing -- the caller "
                          "must not have to issue any POST itself, and no "
                          "other endpoint should be hit")

        *interim, final = gate_calls
        self.assertGreaterEqual(len(interim), 1)

        final_gate = final[1].get("gate", {})
        self.assertEqual(final_gate.get("outcome"), "passed",
                          "the final gate's outcome must match `axi run`'s resolved outcome")
        self.assertEqual(len(final_gate.get("steps", [])), 9)
        final_names = [s.get("name") for s in final_gate.get("steps", [])]
        self.assertEqual(
            final_names,
            ["intent", "rebase", "review", "test", "document", "lint", "push", "pr", "ci"],
        )

        for path, payload in interim:
            interim_gate = payload.get("gate", {})
            # bound: an interim gate (from an `axi status` POLL while the
            # run was still in flight) must be a NOT-YET-COMPLETE ladder,
            # strictly fewer steps than the final's full 9.
            self.assertLess(len(interim_gate.get("steps", [])), 9,
                             f"an interim gate must be a PARTIAL snapshot, got {interim_gate}")
            self.assertIn(interim_gate.get("outcome"), ("checks-passed", "passed",
                                                          "failed", "cancelled"),
                           "gate.outcome is REQUIRED by the server and must be a valid "
                           "GATE_OUTCOMES member even for an interim snapshot")

        # --intent must flow down to the underlying `axi run` invocation
        # (NOT to `axi status`, which takes no --intent).
        self.assertTrue(os.path.exists(self.argv_file),
                         "no-mistakes `axi run` was never invoked")
        with open(self.argv_file) as f:
            proxied_argv = json.load(f)
        self.assertEqual(proxied_argv[:2], ["axi", "run"],
                          f"gate-run must invoke `no-mistakes axi run`, got argv={proxied_argv}")
        self.assertIn("verify the auth flow refactor", proxied_argv,
                      f"--intent must be passed down to `axi run`, got argv={proxied_argv}")

    def test_gate_run_missing_no_mistakes_executable_fails_cleanly(self):
        empty_bin = tempfile.mkdtemp(prefix="empty-path-")
        os.environ["PATH"] = empty_bin
        calls = []

        def fake_post(path, payload):
            calls.append((path, payload))
            return {"ok": True}

        try:
            argv = ["gate-run", "--intent", "test intent", "--project-dir", self.tmpdir]
            with mock.patch.object(self.module, "_post", side_effect=fake_post):
                code, _out, err = _run_main(self.module, argv)
        finally:
            shutil.rmtree(empty_bin, ignore_errors=True)

        _assert_subcommand_recognized(self, err)
        self.assertNotEqual(code, 0,
                             "gate-run must fail cleanly (non-zero exit) when "
                             "no-mistakes is not on PATH, not crash silently or return 0")
        self.assertEqual(calls, [],
                          "no gate should ever be posted when no-mistakes could not be invoked")


if __name__ == "__main__":
    unittest.main()
