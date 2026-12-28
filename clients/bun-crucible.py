#!/usr/bin/env python3
# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Bun + TypeScript Crucible CLI — single entry point for orchestrator + RED/GREEN/
FIX/VERIFY agent lifecycle ops AND for running TypeScript test targets (`bun test` →
JUnit XML, optional lcov coverage). Replaces inline bun -e / loose curl so each
invocation has a stable command signature.

Modelled exactly on python-crucible.py / rust-crucible.py (same agent lifecycle,
.env project-key resolution, /api/* ingest contract) — only the toolchain differs:
unittest/coverage.py → `bun test --reporter=junit` (+ `--coverage --coverage-reporter=lcov`)
and `tsc --noEmit` for the syntax gate.

This script is tool-specific (bun test / JUnit-XML / lcov / tsc), not project-specific —
the project path, the bun package dir, and the bun binary are parameterizable.

Subcommands:
  register, unregister  Agent lifecycle.
  test                  Run a TARGETED test (file/path) or the whole suite, via
                        `bun test --reporter=junit`, and send the JUnit report, inline
                        and unparsed, with the captured output, to /api/v2/runs for the
                        board to decode. The per-cycle RED/GREEN workhorse. With --agent
                        the result is ingested regardless of pass/fail (junit captures
                        failures). The reports file is wiped first so only THIS run's
                        XML is ingested.
  regression            Run the entry marked `"test": true` when one is marked, else the
                        FULL suite (`bun test`), and send its report to /api/v2/runs.
                        With --coverage a `bun-test` flag run (an entry with `junit: flag`,
                        or no entry; bun --coverage-reporter=lcov) sends its lcov report
                        with it, for the board to decode; any other run is handed no
                        coverage flags. Orchestrator pre-merge gate path.
  auto-ingest           Ingest only: send an already-produced junit file to /api/v2/runs.
  check                 `tsc --noEmit` typecheck gate over the package; ingest any errors to
                        /api/v2/runs/compile. (Most TS RED failures are runtime, but a type
                        error should still surface.)
  pre-merge-gate        ORCHESTRATOR gate: fail-fast `check` (tsc) → lint → unit-check →
                        `regression --coverage`, plus each of the declared suites
                        it does not run, as a run of its own.
  plan-file             File a cycle plan: --cr, --title, one --cycle "<label>" per cycle →
                        POST /api/v2/projects/<key>/plans. Prints the assigned NUMERIC
                        cycle ids on stdout (never guess ids — the plan-7 incident).
                        track comes from $WORKFLOW_ROLE; the registered --agent id
                        is the caller AND the plan's orchestrator (§S2b).
  cycle-activate <id>   Transition a cycle to active. Cycle ids are unique per PROJECT:
                        resolved by scanning the OPEN plans for the id.
  cycle-done <id>       Transition an ACTIVE cycle to done (closes the span).
  cr-close --commit <sha> [--cr <CR>]
                        Close the single OPEN plan (PATCH status=closed + merge.commit).
                        Multiple open plans → --cr picks one; ambiguous without it →
                        non-zero exit naming the open plans.

Project + Crucible endpoint:
  Reads CRUCIBLE_PROJECT_KEY from <project-dir>/.env.
  Project path resolution: --project-dir > $BUN_CRUCIBLE_PROJECT_DIR > the git repo
  containing the current directory > CWD. No project is hardcoded.
  Package (bun cwd) resolution: --package-dir > $BUN_CRUCIBLE_PACKAGE_DIR >
  the project's `[bun] package_dir` in crucible.toml > <project-dir>; a relative
  value resolves against <project-dir>.
  Bun resolution: --bun > $BUN_CRUCIBLE_BUN > `bun` on PATH.
  Run-lifecycle opt-out (CR-CRU-017 §S4): --no-lifecycle > $BUN_CRUCIBLE_NO_LIFECYCLE.
  Posts to the first `[client] url` declared by the project's crucible.toml,
  then the install's (with neither declaring one, a verb that must reach the
  board refuses); v2 endpoints ONLY:
  /api/v2/agents/register|unregister, /api/v2/runs, /api/v2/runs/start|compile,
  /api/v2/projects/<key>/plans. This in-repo clients/ copy is the SOURCE OF
  TRUTH (CR-CRU-008 Risk section) — ~/.claude/scripts/ mirrors it.

Examples:
  # Targeted RED/GREEN run + ingest in one call
  bun-crucible.py test --tests src/tools/send.test.ts --agent CR-SAN-013-C1-RED

  # Whole suite without ingest (just see if it passes)
  bun-crucible.py test

  # Full regression + coverage + ingest (orchestrator gate)
  bun-crucible.py pre-merge-gate --agent claude-sandesh

Agent naming (CR-CRU-044 §S4/§S5): the agentId is a FREE-FORM identifier carrying no
structure the system reads. It is DECLARED with `--agent` or the verb fails — there is no
filename default and no env fallback ($WORKFLOW_ROLE is the track lane, not an identity).
The role comes from `--role` alone and is never inferred from the agentId's shape, so
`<agent-type>-<project>` (e.g. claude-sandesh) and `CR-<PROJ>-NNN-<cycle>-<ROLE>` (e.g.
CR-SAN-013-C1-RED) are readability habits only. Identity carries displayName + source
(default claude-md) + repoPath, inside the `identity` object.
"""

import argparse
import contextlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import tomllib

DEFAULT_JUNIT = "junit.xml"
# The STACK this client's runs belong to — the server's own `{tier, stack,
# context}` field (`src/v2.ts`), stated once so the ingest that claims it and
# the gate that composes by it cannot disagree (CR-CRU-112 §S1/AC5).
_STACK = "bun"


def _resolve_project_dir(arg_value):
    """--project-dir > $BUN_CRUCIBLE_PROJECT_DIR > git repo of CWD > CWD.
    The `.env` holding CRUCIBLE_PROJECT_KEY must live at the resolved root.

    CR-CRU-131 §S1b — the resolved root is BOUND into the shared module, which
    reads this project's `crucible.toml` beside that `.env` for the three
    display limits. Bound HERE, on the client's own boot path, because
    project-dir resolution stays client-specific and the shared module takes it
    ALREADY RESOLVED."""
    if arg_value:
        root = arg_value
    elif (env_value := os.environ.get("BUN_CRUCIBLE_PROJECT_DIR")):
        root = env_value
    else:
        r = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True
        )
        root = (r.stdout.strip() if r.returncode == 0 and r.stdout.strip()
                else os.getcwd())
    root = os.path.abspath(root)
    _axi().bind_project_dir(root)
    return root


_PACKAGE_DIR_FLAG = "--package-dir"
_PACKAGE_DIR_VARIABLE = "BUN_CRUCIBLE_PACKAGE_DIR"
_BUN_TABLE = "bun"
_PACKAGE_DIR_FIELD = "package_dir"


class PackageDirRefused(Exception):
    """A package dir that cannot be run in: a flag or variable value that is
    not a directory, or a declared value that is not a directory holding a
    `package.json`. The message names the value and where it came from.

    Deliberately NOT an `OSError`/`ValueError`: the shared dispatch turns
    those into a failed verb and lets a gate record its outcome on the board,
    while a refused package dir has run nothing and must post nothing; `main`
    emits its envelope instead."""


def _declared_package_dir(project_dir):
    """`(value, path)` \u2014 `[bun] package_dir` as the PROJECT's own
    `crucible.toml` states it, or `(None, path)` when it declares none. Never
    the install's file: an install-wide package dir would make one project
    everyone's default. A file that is absent or does not parse declares
    nothing, exactly as the shared config walk treats it."""
    path = os.path.join(project_dir, "crucible.toml")
    try:
        with open(path, "rb") as fh:
            parsed = tomllib.load(fh)
    except (OSError, ValueError):
        return None, path
    table = parsed.get(_BUN_TABLE)
    if not isinstance(table, dict) or _PACKAGE_DIR_FIELD not in table:
        return None, path
    return table[_PACKAGE_DIR_FIELD], path


def _resolve_package_dir(arg_value, project_dir):
    """--package-dir > $BUN_CRUCIBLE_PACKAGE_DIR > `[bun] package_dir` in the
    project's own crucible.toml > <project>. This is the cwd `bun test` / `tsc`
    run in. A relative value from any of the three resolves against the project
    root, never the working directory.

    Raises `PackageDirRefused` for a flag or variable value that is not a
    directory, and for a declared value that is not a directory holding a
    `package.json`."""
    if arg_value:
        return _existing_dir(arg_value, project_dir, f"`{_PACKAGE_DIR_FLAG}`")
    env_value = os.environ.get(_PACKAGE_DIR_VARIABLE)
    if env_value:
        return _existing_dir(env_value, project_dir, f"`${_PACKAGE_DIR_VARIABLE}`")
    declared, path = _declared_package_dir(project_dir)
    if declared is None:
        return project_dir
    source = f"`[{_BUN_TABLE}] {_PACKAGE_DIR_FIELD}` in {path}"
    if not isinstance(declared, str) or not declared.strip():
        raise PackageDirRefused(
            f"{source} is {declared!r}, which is not a directory path; declare "
            f"the bun package dir as a string, e.g. `{_PACKAGE_DIR_FIELD} = \"pkg\"`")
    resolved = os.path.join(project_dir, declared)
    if not os.path.isfile(os.path.join(resolved, "package.json")):
        raise PackageDirRefused(
            f"{source} is {declared!r}, which resolves to {resolved}: not a "
            "directory holding a package.json. Correct the declared value, or "
            "remove it to run from the project root.")
    return resolved


def _existing_dir(value, project_dir, source):
    """`value` resolved against the project root, refused unless it names a
    directory."""
    resolved = os.path.join(project_dir, value)
    if not os.path.isdir(resolved):
        raise PackageDirRefused(
            f"{source} is {value!r}, which resolves to {resolved}: not a "
            "directory. Name the bun package dir to run in.")
    return resolved


def _resolve_bun(arg_value):
    """--bun > $BUN_CRUCIBLE_BUN > `bun` on PATH."""
    return arg_value or os.environ.get("BUN_CRUCIBLE_BUN") or "bun"


def _read_env(project_dir):
    env = {}
    path = f"{project_dir}/.env"
    if os.path.exists(path):
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    env[k.strip()] = v.strip()
    return env


def _project_key(project_dir):
    key = _read_env(project_dir).get("CRUCIBLE_PROJECT_KEY", "").strip()
    if not key:  # an empty or whitespace-only key is a missing one
        sys.exit(f"[crucible] ERROR: CRUCIBLE_PROJECT_KEY not found in {project_dir}/.env")
    return key


def _base_url():
    """CR-CRU-139 §S2 — the BOARD this client posts to, read at the POINT OF
    USE from the fleet's ONE resolver: the project's own `crucible.toml`
    (`[client] url`), else the install's; with neither declaring one it
    refuses.

    A call rather than the module constant this line used to hold. A constant
    bound at import was a setting no edit an operator made could reach, and it
    froze the board for the whole process — so a verb handed a different
    `--project-dir` posted to the previous one's board. `resolve_base_url()` in
    `_crucible_board.py` documents the resolution and the environment channel it
    retired."""
    return _axi().resolve_base_url()


def _request(method, path, payload=None, timeout=None):
    """JSON request to Crucible. Returns parsed JSON, or {ok:False,error} on HTTP/conn error.

    CR-CRU-035 §S1 — `timeout=None` (the default) is UNBOUNDED: ingest POSTs
    (`/api/v2/runs`) for a large regression/coverage run can legitimately
    take the server >10s, and a short bound there is a false-negative. The short
    hook-safe bound is applied ONLY on the status/plans read path via `_get`.

    CR-CRU-054 §S2 — a thin delegator to the fleet's ONE transport,
    `_crucible_axi.http_request`, which documents the full contract (including
    the §S2b empty-body correction). The local name is kept deliberately: the
    CR-CRU-030 delegation pattern, addressed unqualified by every call site
    here and by the client test harnesses."""
    return _axi().http_request(_base_url(), method, path, payload, timeout)


def _post(path, payload):
    return _request("POST", path, payload)


def _get(path, timeout=None):
    # §S1 — the read path (status/plans) is bounded by a SHORT hook-safe timeout
    # so an unreachable/slow server can't hang a session-start hook forever.
    # The bound is the `read_timeout_seconds` setting, read at each call; an
    # explicit `timeout` wins.
    if timeout is None:
        timeout = _axi().SETTINGS.read_timeout_seconds
    return _request("GET", path, timeout=timeout)


def _patch(path, payload):
    return _request("PATCH", path, payload)


# ── §S2b (CR-CRU-008) — in-run progress narration ──────────────────────────

# bun's per-test completion line family (piped, non-quiet mode). bun ≥1.3
# marks each finished test with a tick/cross glyph — and colourises it EVEN
# THROUGH A PIPE, so the real captured bytes are
# `\x1b[0m\x1b[32m✓\x1b[0m\x1b[0m\x1b[1m <name>…`. An anchored bare `^✓`
# therefore matches ZERO real output; the SGR runs around the glyph must be
# tolerated on both sides. Pass (✓) and fail (✗) both count as completions.
# §S1b (CR-CRU-055): the tick family has a SECOND legal wire form — an
# uncoloured pipe (bun ≥1.3.14 canary) emits PLAIN result lines,
# `(pass) suite > name [0.04ms]` / `(fail) suite > name [0.15ms]`, with no
# SGR runs at all. Both forms must count. Plain `(skip)`/`(todo)` lines are
# NOT completions — mirroring the ANSI family, where skip (») and todo (✎)
# never matched here either.
_ANSI_SGR_RUN = r"(?:\x1b\[[0-9;]*m)*"
_COMPLETION_LINE = re.compile(
    r"^" + _ANSI_SGR_RUN + r"(?:[✓✗]" + _ANSI_SGR_RUN + r"|\((?:pass|fail)\))\s"
)
# bun's per-file section header, e.g. `narration.test.ts:`.
_FILE_HEADER_LINE = re.compile(r"^(\S+\.[cm]?[jt]sx?):$")
# A test declaration call site in a test source (`test(`/`it(`, with optional
# modifier chain). The leading guard rejects method calls like `re.test(`.
_TEST_DECL = re.compile(
    r"(?:^|[^\w.])(?:test|it)"
    r"(?:\s*\.\s*(?:only|failing|skip|todo|serial|concurrent|each))*\s*\("
)
_TEST_FILE = re.compile(r"\.(?:test|spec)\.[cm]?[jt]sx?$")
_PRESCAN_SKIP_DIRS = {"node_modules", ".git", "coverage", "test-reports",
                      "dist", "build", "target"}


def _prescan_test_total(package_dir, targets):
    """Best-known total test count — the narration's M. bun's own stream only
    reveals the total AFTER the run ('Ran N tests…'), so M is counted from the
    test SOURCES up front: targeted runs scan the targeted files/dirs, a
    whole-suite run walks the package. Approximate by design (test.each
    expands at runtime); the narrator clamps M to max(M, completions-so-far)
    so it can never read below N."""
    paths = []
    for t in targets or [None]:
        base = package_dir if t is None else (
            t if os.path.isabs(t) else os.path.join(package_dir, t))
        if os.path.isfile(base):
            paths.append(base)
        elif os.path.isdir(base):
            for root, dirnames, filenames in os.walk(base):
                dirnames[:] = [d for d in dirnames if d not in _PRESCAN_SKIP_DIRS]
                paths += [os.path.join(root, f) for f in filenames
                          if _TEST_FILE.search(f)]
    total = 0
    for p in paths:
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                total += len(_TEST_DECL.findall(f.read()))
        except OSError:
            # pi-lens-ignore: python-empty-except — the total is approximate by design; an unreadable source is simply not counted
            pass
    return total


def _recognise_completion(line):
    """§S2b (CR-CRU-008) — bun's half of the shared narration:
    `(completed, label)` for one line of its piped output. A `<file>:` section
    header names the current file (the label shown after the count) and
    completes nothing; a ✓/✗ (or plain `(pass)`/`(fail)`) result line is one
    completed test."""
    text = line.rstrip("\r\n")
    header = _FILE_HEADER_LINE.match(text)
    if header:
        return False, header.group(1)
    return bool(_COMPLETION_LINE.match(text)), None


def _narrator(project_dir, agent_id, identity, total, poster=None):
    """This client's `RunNarrator`: bun's recogniser, the prescanned total, and
    a tick that reports through the gated identity — if the row is pruned
    mid-run and a tick re-creates it, this run owns that ghost.

    CR-CRU-201 \u00a7S4 step 6 \u2014 on a relayed run (`poster` is its relay's
    shared `LandingPoster`), the in-run `running N/M` ticks are not posted while the
    relay's last batch was held (its batches keep the agent alive); whenever
    it is not landing batches \u2014 a refusal, a cut, or a 5xx or unreachable
    board it is retrying \u2014 they are, so the run is never swept as a dead
    agent's. The closing `ran N/M` and `ingesting\u2026` are posted either way."""
    tick = _heartbeat_tick(project_dir, agent_id, identity)
    if poster is not None:
        tick = poster.withhold_ticks(tick)
    return _axi().RunNarrator(tick, _recognise_completion, total=total)


def _heartbeat_tick(project_dir, agent_id, identity):
    """The narration's `post(message)`: one heartbeat that reports through the
    gated identity, so a tick that re-creates a pruned row makes it this
    run's."""
    def _tick(message):
        resp = _register_agent(project_dir, agent_id, message)
        if identity is not None:
            identity.observe(resp)
        return resp
    return _tick


def _run_logged(cmd, cwd, env, log_path, narrator=None):
    """Run `cmd` on the shared run path (`run_streamed`): the combined output
    streams live to stderr and `log_path` while the runner works, the optional
    `narrator` observes every line, and the returned capture stays
    byte-identical for the `raw` the board reads failure detail from. CR-CRU-017 §S4: a
    signal trap raising through the read reaps the runner before it propagates."""
    return _axi().run_streamed(cmd, cwd, env, log_path, narrator)


# ── CR-CRU-201 §S4 — the console relay ──────────────────────────────────────
#
# A run whose console is bun's own (this client's `bun test`, or a declared
# script with no report declaration) writes that console, as `run_streamed`
# reads it, to `<reports dir>/bun-console.log`, and the shared `StreamRelay`
# (CR-CRU-224 §S2) follows the file to the open run under the board's
# `bun-console` view codec. It relays only when the board's health lists that
# codec under `codecs.view`; otherwise the run is exactly as before.

CONSOLE_FILE = "bun-console.log"
CONSOLE_CODEC = "bun-console"
# How long the relay's `finish` may take once the runner exited, and once a
# signal interrupted the run.
_CONSOLE_FINISH_SECONDS = 60.0
_INTERRUPTED_FINISH_SECONDS = 5.0


def _board_reads_console(health, codec=CONSOLE_CODEC):
    """(PURE) True only when the board's `health` answer lists `codec`
    (`bun-console` unless a target declares its own) in a `codecs.view`
    list."""
    return _health_lists(health, "view", codec)


def _health_lists(health, kind, codec):
    """(PURE) True only when the board's `health` answer lists `codec` in its
    `codecs.<kind>` list."""
    codecs = health.get("codecs") if isinstance(health, dict) else None
    listed = codecs.get(kind) if isinstance(codecs, dict) else None
    return isinstance(listed, list) and codec in listed


def _console_health(args):
    """The board's health, read before the run opens, for a run whose console
    may relay; None for a run that opens none (`--no-lifecycle`)."""
    if not _lifecycle_enabled(args):
        return None
    return _get(_axi().INGEST_HEALTH_PATH)


def _relay_post(path, payload, timeout=None):
    """The relay's poster: one POST bounded by the relay's own `timeout`."""
    return _request("POST", path, payload, timeout)


def _console_poster():
    """The relay's poster on a relayed run: the shared `LandingPoster` over
    `_relay_post`, keeping whether the board held the last batch."""
    return _axi().LandingPoster(_relay_post)


def _console_relay(project_dir, agent_id, run_id, reports_dir, health,
                   poster=None, codec: str | None = CONSOLE_CODEC):
    """A started `StreamRelay` following `<reports_dir>/bun-console.log` to the
    open run `run_id` under the view `codec` (`bun-console`), posting through
    `poster` (a fresh `_console_poster()` when none is given), or None when the
    run does not relay: no run is open, it relays no console (`codec` None),
    or `health` does not list the codec under `codecs.view`."""
    if not run_id or not codec or not _board_reads_console(health, codec):
        return None
    relay = _axi().StreamRelay(poster or _console_poster(),
                               _project_key(project_dir), agent_id,
                               run_id, os.path.join(reports_dir, CONSOLE_FILE),
                               codec, _axi()._ingest_body_limit(health))
    relay.start()
    return relay


def _finish_console_relay(relay, deadline_seconds):
    """Finish the relay (when one runs) within `deadline_seconds`, sending what
    the board has not acknowledged; answer the `held` the board confirmed (0
    when no relay ran). A failure is the relay's to say, once, on stderr: it
    never changes the run or its exit."""
    if relay is None:
        return 0
    held, _stopped = relay.finish(deadline_seconds)
    return held


def _ConsoleTee(handle, path, narrator):
    """The shared `ConsoleTee`: each line written to the console file, then
    handed to the narrator."""
    return _axi().ConsoleTee(handle, path, narrator)


def _console_observer(relay, reports_dir, narrator):
    """The shared `console_observer` over `<reports_dir>/bun-console.log`:
    the narrator itself when nothing relays, otherwise a tee writing that
    file for the relay to follow."""
    return _axi().console_observer(relay, os.path.join(reports_dir, CONSOLE_FILE),
                                   narrator)


@contextlib.contextmanager
def _run_scoped_tmpdir(env):
    """A test-family runner's environment with `TMPDIR` pointed at ONE fresh
    directory under the system temp root, removed once the runner has exited
    \u2014 on a pass, a failure, a run with no report and a trapped signal alike.

    Bun hands a child spawned without an explicit `env` the environment as it
    stood when bun started, so a `TMPDIR` the test preload sets never reaches
    it; exported here, before the runner starts, every child of the run
    inherits it, and whatever the run leaves under it goes with it."""
    path = tempfile.mkdtemp(prefix="bun-crucible-run-")
    try:
        yield dict(env, TMPDIR=path)
    finally:
        try:
            shutil.rmtree(path)
        except OSError as e:
            print(f"[crucible] WARN: could not remove the run's temp root "
                  f"{path}: {e}", file=sys.stderr)


def _register_agent(project_dir, agent_id, message, display_name=None, source="claude-md",
                    role=None, cycle_id=None):
    """POST the agent-online heartbeat. Single payload builder shared by
    cmd_register and the gate-run lifecycle brackets (CR-CRU-021 §S5).

    CR-CRU-044 §S1 — a real REGISTRATION must declare its role. The
    role-less callers here are the §S2b narration heartbeats, which route to
    /api/v2/agents/heartbeat: the role-optional liveness ping, so a narration
    tick never re-declares — nor blanks — the role the agent registered with.

    CR-CRU-056 §S1/§S4 — `cycle_id` rides the register body as `cycleId`,
    binding the agent to a cycle; the server validates it (ACTIVE cycle in an
    OPEN plan) and REQUIRES it for TDD roles (RED/GREEN/FIX/VERIFY).
    """
    payload = {
        "agentId": agent_id,
        "projectKey": _project_key(project_dir),
        "status": "online",
        "message": message,
        "identity": {
            "displayName": display_name or agent_id,
            "source": source,
            "repoPath": project_dir,
        },
    }
    if role is None:
        return _post("/api/v2/agents/heartbeat", payload)
    payload["role"] = role
    if cycle_id is not None:
        payload["cycleId"] = cycle_id
    return _post("/api/v2/agents/register", payload)


def _unregister_agent(project_dir, agent_id):
    """POST the agent removal (the v2 unregister VERB — journals a
    'unregistered' lifecycle event, CR-CRU-011 §S1). Used by cmd_unregister."""
    return _post(
        "/api/v2/agents/unregister",
        {"agentId": agent_id, "projectKey": _project_key(project_dir)},
    )


def _remove_agent_silent(project_dir, agent_id):
    """CR-CRU-008 §S4 anti-ghost cleanup for a gated run — CR-CRU-054 §S2b thin
    delegator to `_crucible_axi.remove_agent_silent`, which owns the guarded
    POST and the honest outcome signal (the real response when the server
    answered, None when the call never reached it; DN §4 finding #6)."""
    return _axi().remove_agent_silent(project_dir, agent_id, _ops())


def _open_gate_identity(project_dir, agent_id, cycle_id, message):
    """CR-CRU-056 — open a gated run's identity and learn whether the run
    CREATED it. CR-CRU-054 §S2b — a thin delegator to
    `_crucible_axi.open_gate_identity`, which owns the role-optional heartbeat
    touch and the documented-enum identity `source`."""
    return _axi().open_gate_identity(project_dir, agent_id, cycle_id, message, _ops())


def _close_gate_identity(project_dir, identity):
    """CR-CRU-056 — the closing half of the gated-run bracket. CR-CRU-054 §S2b —
    a thin delegator to `_crucible_axi.close_gate_identity`, which owns the
    ownership gate and the honest cleanup reporting (DN §4 finding #6); this
    module's own silent removal rides along as the client-side seam."""
    return _axi().close_gate_identity(project_dir, identity, _ops(),
                                      remove_fn=_remove_agent_silent)


def cmd_register(args):
    """Register / heartbeat. CR-CRU-056 §S1/§S2 — `--cycle` binds the agent to
    an ACTIVE cycle of an OPEN plan; the server validates the binding and
    REQUIRES it for TDD roles (RED/GREEN/FIX/VERIFY) — a refused registration
    surfaces the server's 409 envelope (error + help) and exits non-zero.
    ORCHESTRATOR/report may register unbound.

    CR-CRU-054 §S2b — delegates to the shared implementation, which owns the
    §S5 runtime identity hard stop (DN §4 finding #3) and the documented-enum
    `--source` strategy (finding #5).
    This client's own `_register_agent` payload builder stays a per-client
    PARAMETER: it sends an `identity.repoPath` and honours `--display-name`."""
    return _axi().cmd_register(args, _resolve_project_dir(args.project_dir), _ops(),
                               register_fn=_register_agent)


def cmd_unregister(args):
    """Remove this agent's row (journals an 'unregistered' lifecycle event).

    CR-CRU-054 §S2b — delegates to the shared implementation, whose §S5 runtime
    identity hard stop replaced argparse `required=True` (DN §4 finding #3).
    This client's own `_unregister_agent` poster stays a per-client PARAMETER."""
    return _axi().cmd_unregister(args, _resolve_project_dir(args.project_dir), _ops(),
                                 unregister_fn=_unregister_agent)


def _reports_dir(package_dir, arg_value, agent_id=None):
    """The run's reports dir under the package (the shared rule,
    `run_reports_dir`)."""
    return _axi().run_reports_dir(package_dir, arg_value, agent_id)


def _junit_path(reports_dir):
    return os.path.join(reports_dir, DEFAULT_JUNIT)


def _wipe(reports_dir, *extra):
    """Remove the stale report(s) so only THIS run's results can be ingested.

    CR-CRU-015 §S2 — `extra` names any additional report the run is about to
    write (the RAW report a declared target produces for server-side decode).
    A stale one left in place is worse than none: the ingest would succeed and
    file the PREVIOUS run's evidence under this run's agent."""
    for path in (_junit_path(reports_dir),
                 os.path.join(reports_dir, CONSOLE_FILE), *extra):
        if os.path.exists(path):
            with contextlib.suppress(OSError):
                os.remove(path)


# CR-CRU-133 §S2 — the vocabulary a project states a declared target's
# report-path mechanism in (a `crucible.targets` entry's `junit`, beside the
# script table the target is already declared in). `flag` — or NO
# entry at all — is the DEFAULT: `bun test`'s own flag contract, which is every
# target this project declares today except `test:e2e`. `env:<VAR>` names the
# environment variable the target's OWN runner reads the path from.
REPORT_MECHANISM_FLAG = "flag"
REPORT_MECHANISM_ENV_PREFIX = "env:"

# CR-CRU-137 §S1 — the default per-test budget this project CHOOSES, rather
# than the 5000 ms bun happens to ship. Two content assertions failed CI on
# wall clock alone (5.1 s, 6.2 s) on trees whose suites were green; 30 s clears
# them while a genuine hang still dies inside a bounded time. Declared ONCE
# here and SELECTED by every invocation this client builds — `bunfig.toml`'s
# `[test] timeout` is silently ignored by bun, so the CLI flag is the only
# honoured channel. That is also why `.github/workflows/release.yml`'s
# `test-bun` step names the same figure: CI does not shell through this client,
# and a test asserts the two cannot drift apart.
DEFAULT_TEST_TIMEOUT_MS = 30000


def _bun_test_report_flags(junit_path, coverage, coverage_dir):
    """The FLAG mechanism: `bun test`'s own report/coverage flag contract,
    spelled in ONE place (CR-CRU-133 §S2) so an invocation can SELECT it
    without naming any runner's flags itself."""
    flags = ["--reporter=junit", f"--reporter-outfile={junit_path}"]
    if coverage:
        flags += ["--coverage", "--coverage-reporter=lcov",
                  f"--coverage-dir={coverage_dir}"]
    return flags


def _bun_test_cmd(bun, targets, junit_path, coverage, coverage_dir, *,
                  name=None):
    """Build the `bun test` invocation. Targeted (file paths) or whole-suite.

    This one IS `bun test` — the runner is this client's own choice, not a
    project's declaration — so it takes the flag contract unconditionally, and
    with it (CR-CRU-137 §S1) the project's own default per-test budget: both
    shapes, targeted and whole-suite, run on the same declared figure.

    `name` is a test-name pattern, handed to bun unchanged as `-t <name>`;
    without one the invocation is exactly what it was."""
    cmd = [bun, "test", "--timeout", str(DEFAULT_TEST_TIMEOUT_MS)]
    if targets:
        cmd += list(targets)
    if name is not None:
        cmd += ["-t", name]
    return cmd + _bun_test_report_flags(junit_path, coverage, coverage_dir)


def _report_path_variable(mechanism):
    """CR-CRU-133 §S2 — the environment variable a declared mechanism names, or
    None when the declaration is the flag default (`flag`, or no entry at all).

    The mechanism is a table entry's `junit`, which `_read_target_entry` has
    already refused unless it is `flag` or `env:<VAR>`."""
    text = (mechanism or "").strip()
    if text.startswith(REPORT_MECHANISM_ENV_PREFIX):
        variable = text[len(REPORT_MECHANISM_ENV_PREFIX):].strip()
        if variable:
            return variable
    return None


# CR-CRU-225 \u00a7S2 \u2014 the `crucible.targets` table: one entry per script,
# naming its `framework`, its record (`stream: {codec, path}` or `junit`:
# `flag` | `env:<VAR>`), and optionally a `console` view codec and a
# `coverage` codec. A script with no entry runs as before, as `bun-test`.
TARGETS_DECLARATION = "crucible.targets"
DEFAULT_FRAMEWORK = "bun-test"
BUN_FRAMEWORKS = (DEFAULT_FRAMEWORK, "vitest", "playwright", "playwright-bdd")
# A stream target's record: the file the shipped reporters write, named to
# the runner in `CRUCIBLE_STREAM`, and the directory they are installed in,
# named in `CRUCIBLE_REPORTERS` (the client's own install's `reporters/`).
STREAM_FILE = "crucible-events.ndjson"
STREAM_VAR = "CRUCIBLE_STREAM"
REPORTERS_VAR = "CRUCIBLE_REPORTERS"
STREAM_PATH_DECLARATION = f"{REPORT_MECHANISM_ENV_PREFIX}{STREAM_VAR}"
# The codec a `stream` entry that names none carries: the declaration
# schema's own default for bun's `stream.codec`, read from the schema the
# install ships beside this client. Where that copy cannot be read, the
# codec the shipped reporters write.
DECLARATION_SCHEMA_FILE = "crucible-declaration.schema.json"
REPORTERS_STREAM_CODEC = "crucible-events"
# The report a stream target's Playwright config still writes beside the
# stream (its `junit` reporter), named to the runner in the variable
# Playwright reads, and placed in the run's reports dir so the run writes
# nothing into the package's `test-reports/`.
STREAM_KEPT_REPORTS = (
    ("PLAYWRIGHT_JUNIT_OUTPUT_NAME", "playwright-junit.xml"),
)


def _default_stream_codec():
    """The codec a `stream` entry naming no `codec` streams as: the default
    the shipped declaration schema gives bun's `stream.codec`, or, when that
    schema is missing, unreadable or gives no codec, the codec the shipped
    reporters write (`REPORTERS_STREAM_CODEC`)."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        DECLARATION_SCHEMA_FILE)
    try:
        with open(path, encoding="utf-8") as handle:
            schema = json.load(handle)
        default = (schema["stacks"]["bun"]["entry"]["fields"]["stream"]
                   ["fields"]["codec"]["default"])
    except (OSError, ValueError, KeyError, TypeError):
        return REPORTERS_STREAM_CODEC
    if isinstance(default, str) and default.strip():
        return default.strip()
    return REPORTERS_STREAM_CODEC


def _reporters_dir():
    """The shipped reporters' directory: this install's `reporters/`."""
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "reporters")


# The keys `crucible.targets` replaced, each with the table field that says
# the same thing now. A package still declaring one is refused by every verb
# that reads the package, before anything is posted.
_REFUSED_KEYS = (
    ("reportPath", "an entry's `junit`"),
    ("rawReport", "an entry's `stream`"),
    ("testScript", "the entry marked `\"test\": true`"),
)


def _refuse_old_keys(package_dir, verb):
    """Refuse a package whose `crucible` block still declares a key
    `crucible.targets` replaced, each named in full beside what replaced it:
    raises the shared `DeclarationRefused` hard stop, so nothing is run and
    nothing is posted (a refused gate records no outcome either). Returns
    None when the package declares none."""
    crucible = _package_manifest(package_dir).get("crucible")
    if not isinstance(crucible, dict):
        return
    declared = [(key, by) for key, by in _REFUSED_KEYS if key in crucible]
    if not declared:
        return
    named = "; ".join(f"crucible.{key} is replaced by {by} in "
                      f"{TARGETS_DECLARATION}" for key, by in declared)
    where = os.path.join(package_dir, "package.json")
    raise _axi().DeclarationRefused(
        f"{where} declares a key {TARGETS_DECLARATION} replaced, so nothing "
        f"was run: {named}. Declare each script in its {TARGETS_DECLARATION} "
        f"entry and remove the old key",
        [f"move the declaration into {TARGETS_DECLARATION} in package.json, "
         f"then re-run {verb}", "status"])


def _declared_target(package_dir, script):
    """The `crucible.targets` entry of `script`, read from the same
    `package.json` its script table lives in: `(target, refusal)`.

    `(None, None)` for a script with no entry (it runs as before);
    `(target, None)` for an entry the client can run, as `{framework, stream,
    junit, console, coverage}` (`stream` is `{codec}` or None, `junit` the
    `flag` / `env:<VAR>` declaration or None), plus `stream_codec_defaulted`
    on a stream entry: True when it names no `codec` and so takes the
    schema's default; `(None, detail)` for one it
    refuses, the detail naming `crucible.targets`, the script and the field at
    fault."""
    if not script:
        return None, None
    crucible = _package_manifest(package_dir).get("crucible")
    if not isinstance(crucible, dict):
        return None, None
    targets = crucible.get("targets")
    if not isinstance(targets, dict) or script not in targets:
        return None, None
    key = f"{TARGETS_DECLARATION}.{script}"
    entry = targets[script]
    if not isinstance(entry, dict):
        return None, (f"{key} must be an object naming its `framework` and its "
                      f"record (`stream` or `junit`), not {entry!r}")
    return _read_target_entry(key, entry)


def _read_target_entry(key, entry):
    """`(target, refusal)` for the table entry `entry` keyed `key`."""
    framework = entry.get("framework")
    if framework not in BUN_FRAMEWORKS:
        return None, (f"{key} `framework` {framework!r} is not one of the bun "
                      f"frameworks ({', '.join(BUN_FRAMEWORKS)})")
    stream, junit = entry.get("stream"), entry.get("junit")
    console, coverage = entry.get("console"), entry.get("coverage")
    if (stream is None) == (junit is None):
        return None, (f"{key} declares its record as exactly one of `stream` "
                      f"and `junit`, not {'both' if stream is not None else 'neither'}")
    target = {"framework": framework, "stream": None, "junit": None,
              "console": None, "coverage": None}
    if stream is not None:
        codec = stream.get("codec") if isinstance(stream, dict) else None
        path = stream.get("path") if isinstance(stream, dict) else None
        if not isinstance(stream, dict):
            return None, f"{key} `stream` must be an object of {{codec, path}}"
        defaulted = "codec" not in stream
        if defaulted:
            codec = _default_stream_codec()
        elif not isinstance(codec, str) or not codec.strip():
            return None, f"{key} `stream` names no `codec`"
        if path != STREAM_PATH_DECLARATION:
            return None, (f"{key} `stream` `path` must be "
                          f"{STREAM_PATH_DECLARATION!r}, the one variable the "
                          f"shipped reporters read, not {path!r}")
        if console is not None:
            return None, (f"{key} declares a `console` on a `stream` entry: a "
                          f"stream is its own live view")
        target["stream"] = {"codec": codec.strip()}
        target["stream_codec_defaulted"] = defaulted
    else:
        if junit != REPORT_MECHANISM_FLAG and not _junit_variable(junit):
            return None, (f"{key} `junit` must be {REPORT_MECHANISM_FLAG!r} or "
                          f"'env:<VAR>', not {junit!r}")
        target["junit"] = junit
        if console is not None:
            if not isinstance(console, str) or not console.strip():
                return None, f"{key} `console` must name a view codec"
            if console == CONSOLE_CODEC and framework != DEFAULT_FRAMEWORK:
                return None, (f"{key} `console` {CONSOLE_CODEC!r} reads bun's "
                              f"own console, which framework {framework!r} "
                              f"does not print")
            target["console"] = console
    if coverage is not None:
        if not (coverage == LCOV_CODEC and junit == REPORT_MECHANISM_FLAG
                and framework == DEFAULT_FRAMEWORK):
            return None, (f"{key} `coverage` {coverage!r} cannot be produced: "
                          f"only {LCOV_CODEC!r}, on a `junit: flag` target of "
                          f"framework {DEFAULT_FRAMEWORK!r}")
        target["coverage"] = coverage
    return target, None


def _junit_variable(junit):
    """(PURE) The variable an `env:<VAR>` declaration names, or None."""
    if not isinstance(junit, str) or not junit.startswith(REPORT_MECHANISM_ENV_PREFIX):
        return None
    return junit[len(REPORT_MECHANISM_ENV_PREFIX):].strip() or None


def _target_board_refusal(script, target, health):
    """Why the board whose `health` was read cannot take the codecs `script`'s
    table entry declares (`stream` under `codecs.stream`, `console` under
    `codecs.view`, `coverage` under `codecs.coverage`), or None. A health that
    could not be read checks nothing here."""
    if not isinstance(health, dict) or health.get("ok") is False:
        return None
    declared = (("stream", (target["stream"] or {}).get("codec")),
                ("view", target["console"]), ("coverage", target["coverage"]))
    lacking = [(kind, codec) for kind, codec in declared
               if codec and not _health_lists(health, kind, codec)]
    if not lacking:
        return None
    # A stream codec the entry left out is the schema's default, never one
    # the entry declares.
    defaulted = target.get("stream_codec_defaulted", False)
    taken = [f"`{codec}` (codecs.{kind})" for kind, codec in lacking
             if kind == "stream" and defaulted]
    stated = [f"`{codec}` (codecs.{kind})" for kind, codec in lacking
              if not (kind == "stream" and defaulted)]
    said = ([f"takes the schema's default {taken[0]}"] if taken else []) + (
        [f"declares {', '.join(stated)}"] if stated else [])
    return (f"{TARGETS_DECLARATION}.{script} {' and '.join(said)}, which the "
            f"board at {_base_url()} does not list in its health; nothing was run")


def _emit_target_refused(verb, project_dir, agent_id, detail):
    """The exit of a run whose `crucible.targets` entry cannot be honoured:
    nothing is run and no run is opened; ONE ok:false envelope names it.
    Returns 1."""
    _emit_axi(verb, False,
              {"error": detail,
               "help": [f"fix {TARGETS_DECLARATION} in package.json, then "
                        f"re-run {verb}", "status"]},
              _axi_context(project_dir, agent_id=agent_id),
              [{"code": "target-refused", "detail": detail}],
              f"[crucible] ERROR: {detail}")
    return 1


# The markers bun reads in a file name to call it a test file.
_BUN_TEST_FILE_MARKERS = (".test", "_test_", ".spec", "_spec_")
_TESTS_NOT_FOUND = "tests-not-found"
_TESTS_NOT_A_TEST_FILE = "tests-not-a-test-file"


def _refused_test_entries(package_dir, entries):
    """The `--tests` entries a plain `bun test` run cannot honour, as
    `{code: [entry, ...]}` in the order given. Each entry is resolved against
    `package_dir` unless it is absolute; it is refused when it names nothing
    (`tests-not-found`) or an existing file whose name carries none of bun's
    test-file markers (`tests-not-a-test-file`). A directory passes."""
    refused = {}
    for entry in entries or ():
        path = entry if os.path.isabs(entry) else os.path.join(package_dir, entry)
        if not os.path.exists(path):
            refused.setdefault(_TESTS_NOT_FOUND, []).append(entry)
        elif os.path.isfile(path) and not any(
                marker in os.path.basename(path)
                for marker in _BUN_TEST_FILE_MARKERS):
            refused.setdefault(_TESTS_NOT_A_TEST_FILE, []).append(entry)
    return refused


def _emit_tests_refused(project_dir, package_dir, agent_id, refused):
    """The exit of a `bun test` run whose `--tests` entries were refused:
    nothing is run and no run is opened; ONE ok:false envelope lists every
    refused entry, one warning per refusal kind. Returns 1."""
    reasons = {_TESTS_NOT_FOUND: "name nothing that exists",
               _TESTS_NOT_A_TEST_FILE: ("name a file that is not a test (its "
                                        "name carries none of `.test`, "
                                        "`_test_`, `.spec`, `_spec_`)")}
    warnings = [{"code": code,
                 "detail": f"--tests {', '.join(entries)}: {reasons[code]}"}
                for code, entries in refused.items()]
    every = [entry for entries in refused.values() for entry in entries]
    detail = (f"--tests entries refused, nothing was run: {', '.join(every)}")
    _emit_axi("test", False,
              {"error": detail,
               "help": [f"paths are relative to {package_dir}; fix the "
                        f"--tests entries, then re-run test", "status"]},
              _axi_context(project_dir, agent_id=agent_id),
              warnings,
              f"[crucible] ERROR: {detail}")
    return 1


def _as_bun_paths(entries):
    """The `--tests` entries in the form `bun test` reads as PATHS, never as
    name filters: a relative entry not starting with `./` or `../` gains a
    `./`; every other entry is handed on as given."""
    if not entries:
        return entries
    return [entry if os.path.isabs(entry) or entry.startswith(("./", "../"))
            else f"./{entry}" for entry in entries]


def _bun_run_script_cmd(bun, script, junit_path, coverage, coverage_dir,
                        mechanism=None, passthrough=()):
    """§S6 ruling 2 — a DECLARED tier target is a `package.json` script, and it
    is run BY NAME (`bun run test:unit`), never by re-parsing its body.

    That is the whole point of a declaration: the project can change what the
    script does without this client noticing, and the client never classifies
    what the project declared.

    CR-CRU-133 §S1/§S2 — that includes how the target is TOLD where to write its
    report. This client needs the XML at `junit_path`; WHICH mechanism carries
    it there is the declaration's business, never an inference about the runner
    standing behind the name. Returns `(cmd, env)` — the invocation, and the
    environment OVERLAY it must be spawned with: empty under the flag default,
    one variable under `env:<VAR>`, and under the latter the invocation carries
    nothing the target's runner never agreed to accept.

    `passthrough` is what the operator typed after `--` on the tier verb. It
    rides the END of the invocation; with none typed the invocation is exactly
    what it was without it. Under `env:<VAR>` nothing is appended and it
    follows a `--`, as it always has. Under the flag default it follows the
    appended report flags with NO `--`: `bun run` already hands everything
    after the script name to the script's command, and would forward a literal
    `--` with it, which `bun test` then reads as the start of its file
    filters."""
    variable = _report_path_variable(mechanism)
    if variable:
        tail = ["--", *passthrough] if passthrough else []
        return [bun, "run", script] + tail, {variable: junit_path}
    return ([bun, "run", script]
            + _bun_test_report_flags(junit_path, coverage, coverage_dir)
            + list(passthrough), {})


def _render_invocation(cmd, report_env=None, passthrough=()):
    """CR-CRU-133 §S3 — the invocation as an operator must TYPE it, which under
    the env mechanism is not the argv alone: the report path rides an
    environment overlay THIS client supplied, so a message printing only
    `bun run test:e2e` hands back a command that writes its report somewhere
    else under any non-default `--reports` dir. The overlay renders as sorted
    `VAR=value` prefixes so the string is stable; under the flag default the
    overlay is empty and the rendering is the argv, unchanged.

    `passthrough` names the trailing tokens of `cmd` the operator typed after
    `--`; they are shell-quoted so a `--grep "a title"` prints as it ran. With
    none, the rendering is the argv joined, unchanged."""
    prefix = "".join(f"{name}={value} "
                     for name, value in sorted((report_env or {}).items()))
    head = cmd[:len(cmd) - len(passthrough)]
    return prefix + " ".join(list(head) + [shlex.quote(a) for a in passthrough])


def _run_context():
    """CR-CRU-008 §S2 — env + git → run context for declared cycle linkage.

    CR-CRU-054 §S2 — a thin delegator to `_crucible_axi.run_context`, which
    documents the full contract (WORKFLOW_CYCLE/WAVE/ROLE, tolerant git
    provenance, and None — never a bare `{}` — when no workflow env is set).
    The local name is kept deliberately: the CR-CRU-030 delegation pattern,
    addressed unqualified by every call site here and by the client test
    harnesses."""
    return _axi().run_context()


JUNIT_CODEC = "junit"
LCOV_CODEC = "lcov"


def _file_reports(project_dir, agent_id, *, codec, report_paths, raw=None,
                  coverage_paths=(), tier=None, context=None, run_id=None,
                  release=None, runner_exit=None, framework=None,
                  coverage_codec=LCOV_CODEC):
    """Send a run's reports to the board for it to decode: the shared
    `ingest_reports`, which reads the board's health first and, unless it
    refuses, makes ONE `POST /api/v2/runs` carrying `codec`, the report texts
    inline, the coverage report (under `coverage_codec`) when one is given,
    `raw`, `runnerExit` and the run's `framework`. This client parses none
    of them. Returns the board's answer."""
    return _axi().ingest_reports(
        _post, _get, stack=_STACK, project_key=_project_key(project_dir),
        agent_id=agent_id, codec=codec, report_paths=report_paths, raw=raw,
        coverage_codec=coverage_codec if coverage_paths else None,
        coverage_paths=coverage_paths, tier=tier, context=context,
        run_id=run_id, release=release, runner_exit=runner_exit,
        framework=framework)


def _ingest_compile(project_dir, agent_id, errors_text, run_id=None, release=None,
                    cycle_id=None, framework=None):
    """File `errors_text` to /api/v2/runs/compile, closing `run_id` when
    given; a test run's compile close states its `framework`, `check` none.
    Returns the board's answer, `{}` when there was none."""
    payload = {
        "projectKey": _project_key(project_dir),
        "format": "typescript",
        "errors": errors_text,
        "agentId": agent_id,
    }
    # A `--cycle` the result is filed under.
    if cycle_id is not None:
        payload["context"] = _axi().cycle_context(None, cycle_id)
    # CR-CRU-017 §S4 — a collection/compile failure is still an END: it closes
    # the run this client opened, so the span is measured instead of abandoned.
    if run_id:
        payload["runId"] = run_id
    resp = _axi().post_ingest(_post, "/api/v2/runs/compile", payload, stack=_STACK,
                              release=release,
                              **({"framework": framework} if framework else {}))
    # CR-CRU-058 §S3 — the human ingest line is interactive-only (stderr); it
    # used to land on stdout AHEAD of the caller's envelope (`check`'s failure
    # path, and with it `pre-merge-gate`'s), leaving stdout un-decodable.
    print(f"ingest compile (typescript): ok={resp.get('ok')}"
          + (f" error={resp['error']}" if resp.get("error") else ""),
          file=sys.stderr)
    return resp or {}


# ── CR-CRU-017 §S4 — the RUN LIFECYCLE bracket around a wrapped run ─────────
#
# A wrapped run is two events, not one: `POST /api/v2/runs/start` fires BEFORE
# the tool is spawned (so queue + spawn + teardown time sits INSIDE the
# measured span) and the ordinary ingest CLOSES that run by carrying its
# `runId`. The server then stores `startedAt` + a server-computed `runtime_ms`
# alongside the tool-reported `duration_ms` — the wall-clock the tool's own
# number structurally cannot see.
#
# Everything here is ADDITIVE. Without a runId the ingest body is byte-identical
# to the pre-CR single-shot POST, which is what BOTH degradation paths fall back
# to: the explicit opt-out (`--no-lifecycle` / $BUN_CRUCIBLE_NO_LIFECYCLE), and
# an OLDER SERVER whose /runs/start route does not exist (404) — the latter
# warns, naming the fallback, because it was not asked for.
#
# A run that reaches an exit filing nothing (a signal mid-run, no report, a
# refused ingest) is CLOSED by this client through the shared `abort_run`
# (`POST /runs/<id>/abort`, reason naming the exit). Only when that abort
# itself fails is the run left to the server-side sweep (reason `agent died`
# when its agent tombstones, `abandoned` past the server's `run_abandon_ms`
# limit), and the envelope then STATES so.

NO_LIFECYCLE_ENV = "BUN_CRUCIBLE_NO_LIFECYCLE"
_TRUTHY = ("1", "true", "yes", "on")


def _lifecycle_enabled(args):
    """Should this run be WRAPPED? `--no-lifecycle`, or its env twin
    $BUN_CRUCIBLE_NO_LIFECYCLE, opts out; the argparse default is
    `no_lifecycle=False`, so every real CLI `test`/`regression`/`pre-merge-gate`
    invocation wraps.

    A Namespace carrying NO `no_lifecycle` attribute at all is an internal
    caller written against the pre-lifecycle signature, and gets the unchanged
    single-shot path — the same absent-means-inert reading `log` and `cycle`
    already get at their call sites here."""
    if getattr(args, "no_lifecycle", True):
        return False
    return os.environ.get(NO_LIFECYCLE_ENV, "").strip().lower() not in _TRUTHY


def _run_lifecycle_unavailable_warning(error):
    """The structured warning for a start the SERVER refused — an older build
    with no /runs/start route (404) being the case the CR names. One wording
    for the fleet: built by the shared `run_lifecycle_unavailable_warning`."""
    return _axi().run_lifecycle_unavailable_warning(error)


def _run_left_open_warning(run_id, cause):
    """The structured warning for a run this client OPENED and then could not
    close — one wording for the fleet, built by the shared
    `run_left_open_warning`."""
    return _axi().run_left_open_warning(run_id, cause)


def _run_left_open_help():
    """The next step for a run being settled by the server — the shared
    `run_left_open_help`."""
    return _axi().run_left_open_help()


def _start_run(project_dir, agent_id, tier=None, context=None, release=None,
               total=None, framework=None):
    """Open the run BEFORE the tool is spawned. Returns `(run_id, warnings)`,
    through the shared `open_run`: a refusal degrades to single-shot with a
    warning naming the fallback; an `ok` answer with no runId is a server that
    simply did not open one, and the ingest is the unchanged single-shot POST.

    CR-CRU-201 \u00a7S4 step 2 \u2014 `total`, when given, rides the start body as its
    `total`: the prescanned count of a run whose scan covers what runs."""
    post_fn = _post
    if total is not None:
        def post_fn(path, payload):
            if path == _axi().RUN_START_PATH:
                payload = {**payload, "total": total}
            return _post(path, payload)
    return _axi().open_run(post_fn, _project_key(project_dir), agent_id, _STACK,
                           tier=tier, context=context, release=release,
                           framework=framework)


def _abandon_trap(run_id):
    """Trap SIGINT/SIGTERM for as long as `run_id` names an OPEN run — the
    shared `abandon_trap`, which every stack client wraps its run in."""
    return _axi().abandon_trap(run_id)


def _emit_run_abandoned(verb, project_dir, agent_id, run_id, abandoned,
                        warnings=None):
    """The signal path's ONLY output — the shared `emit_run_abandoned`, which
    aborts the open run through `abort_run`, names the signal and the run, and
    returns the exit code (128+signum)."""
    return _axi().emit_run_abandoned(verb, _project_key(project_dir), agent_id,
                                     run_id, abandoned, warnings, post_fn=_post)


def _leaked_run_exit(verb, result, project_dir, agent_id, run_id, *, tier,
                     release, framework, warnings, no_report, name=None,
                     script=None):
    """The exit of a run whose runner wrote no report this client can file:
    when its hermetic run caught a tripwire hit, the run is filed with its
    leaks through the shared `emit_leaked_run` and its envelope written, so
    the leak is never lost. None when it caught none (nothing is sent)."""
    return _axi().emit_leaked_run(
        result, post_fn=_post, stack=_STACK,
        project_key=_project_key(project_dir),
        agent_id=agent_id, run_id=run_id, tier=tier, context=_run_context(),
        release=release, framework=framework, warnings=warnings,
        no_report=no_report,
        emit_ingest=lambda resp, found: _emit_ingest_axi(
            verb, resp, project_dir, agent_id, warnings=found, run_id=run_id,
            name=name, script=script, ok=False))


def _emit_filter_ran_nothing(project_dir, agent_id, run_id, pattern,
                             warnings=(), script=None):
    """The exit of a `test --name` run in which nothing passed and nothing
    failed: the filter selected no test, so the run ran nothing. Nothing is
    ingested; the run this verb opened is aborted, and ONE ok:false envelope
    carries a warning naming the pattern. Returns 1."""
    reason = f"the name filter {pattern!r} matched no test, so the run ran nothing"
    closing = []
    if run_id:
        closing.append(_axi().abort_run(_post, _project_key(project_dir),
                                        agent_id, run_id, reason))
    fields = {"name": pattern,
              "help": [("re-run test --name <pattern> with a pattern that "
                        "matches a test"), "status"]}
    if script:
        fields["script"] = script
    _emit_axi("test", False, fields,
              _axi_context(project_dir, agent_id=agent_id),
              list(warnings) + closing
              + [{"code": "name-filter-ran-nothing",
                  "detail": f"--name {pattern!r} matched no test: nothing "
                            f"passed and nothing failed, so nothing was filed"}],
              f"[crucible] ERROR: --name {pattern!r} matched no test "
              f"\u2014 nothing was filed")
    return 1


# The field a `crucible.targets` entry carries to mark itself as the script
# `test` runs; `test`, `regression` and the gate read it (the tier verbs do
# not), and only the JSON boolean `true` marks.
TEST_MARKER = "test"
# The name filter each bun framework takes on its command line.
_NAME_FILTER_FLAGS = {"bun-test": "-t", "vitest": "-t",
                      "playwright": "--grep", "playwright-bdd": "--grep"}


def _marked_test_script(package_dir):
    """The `crucible.targets` entry marked `"test": true`, read from the same
    `package.json` its script table lives in: `(script, framework, refusal)`.

    `(None, None, None)` when no entry carries the marker (the run is this
    client's own `bun test`); `(script, framework, None)` for one marked entry
    whose script has a body; `(None, None, detail)` for a table `test` cannot
    honour -- two marked entries, a marker that is not `true`, or a marked
    script missing from `scripts` or with an empty body. Only the marked
    entry's script is checked here; its entry is read by the run itself."""
    manifest = _package_manifest(package_dir)
    crucible = manifest.get("crucible")
    targets = crucible.get("targets") if isinstance(crucible, dict) else None
    if not isinstance(targets, dict):
        return None, None, None
    marked = []
    for script, entry in targets.items():
        if not isinstance(entry, dict) or TEST_MARKER not in entry:
            continue
        if entry[TEST_MARKER] is not True:
            return None, None, (
                f"{TARGETS_DECLARATION}.{script} `{TEST_MARKER}` must be "
                f"true, not {entry[TEST_MARKER]!r}: an entry `test` does not "
                f"run omits the field")
        marked.append(script)
    if not marked:
        return None, None, None
    if len(marked) > 1:
        named = ", ".join(f"{TARGETS_DECLARATION}.{s}" for s in marked)
        return None, None, (f"{named} are each marked `\"{TEST_MARKER}\": "
                            f"true`: `test` runs one script, so mark one")
    script = marked[0]
    key = f"{TARGETS_DECLARATION}.{script}"
    where = os.path.join(package_dir, "package.json")
    scripts = manifest.get("scripts") or {}
    if script not in scripts:
        return None, None, (f"{key} is marked for `test`, but the scripts "
                            f"table of {where} does not hold `{script}`")
    body = scripts[script]
    if not isinstance(body, str) or not body.strip():
        return None, None, (f"{key} is marked for `test`, but its script's "
                            f"body in {where} is empty")
    return script, targets[script].get("framework"), None


def _hermetic_bun_cmd(cmd, *, is_bun_test=False):
    """Prevent bun from auto-loading the working tree's `.env` during a
    hermetic run so operator registry variables are not re-injected."""
    if not cmd:
        return cmd
    out = [cmd[0], "--no-env-file", *cmd[1:]]
    if is_bun_test and len(cmd) >= 2 and cmd[1] == "run":
        out.append("--no-env-file")
    return out


def cmd_test(args, tier=None):
    """Targeted/whole-suite `bun test` → junit → ingest.

    CR-CRU-111 §S2/AC3 — `tier` is the tier the CALLER stated, and the only caller
    that can state one is a §S1 tier VERB, which passes it here as a parameter the
    way mvn's `unit`/`module` pass theirs to `_run_surefire_tier`. There is no
    `--tier` flag (AC11 retires the one CR-CRU-008's contract named). A file path
    says nothing about the dependency the tests under it take, so absent a stated
    tier this run claims none — on BOTH endpoints, the run this verb OPENS
    (`/api/v2/runs/start`) as well as the one it ingests (`/api/v2/runs`),
    since the run row is what the board's tier column reads first."""
    project_dir = _resolve_project_dir(args.project_dir)
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    name = getattr(args, "name", None)
    # A package declaring a key the table replaced is refused before
    # anything reaches the board.
    _refuse_old_keys(package_dir, "test")
    # The table entry marked `"test": true` is the script every `test` runs,
    # the name filter passed in the flag its framework takes.
    script, framework, refusal = _marked_test_script(package_dir)
    if refusal:
        return _emit_target_refused("test", project_dir, args.agent, refusal)
    if script:
        flag = _NAME_FILTER_FLAGS.get(str(framework), "-t")
        passthrough = list(args.tests or []) + (
            [flag, name] if name is not None else [])
        return cmd_regression(args, verb="test", tier=tier, script=script,
                              passthrough=passthrough, name=name)
    # A plain `bun test` run reads its entries as paths: one that names no
    # test refuses the run before the reports directory or the board is
    # touched, and the rest reach bun in their path form.
    refused = _refused_test_entries(package_dir, args.tests)
    if refused:
        return _emit_tests_refused(project_dir, package_dir, args.agent, refused)
    tests = _as_bun_paths(args.tests)
    bun = _resolve_bun(args.bun)
    reports_dir = _reports_dir(package_dir, args.reports, args.agent)
    os.makedirs(reports_dir, exist_ok=True)
    _wipe(reports_dir)
    junit_path = _junit_path(reports_dir)

    # Gate-run lifecycle bracket (CR-CRU-021 §S5): an opening heartbeat DECLARES
    # the run's identity (and binds it when --cycle is given), and AFTER the
    # final ingest the agent row is silently removed — even on a failing run or
    # a mid-ingest exception — so gate/close-out agents never linger as online
    # ghosts. CR-CRU-056: the removal fires ONLY for an identity this run
    # created; a caller who registered BEFORE the run keeps its registration
    # and its cycle binding. Omitted --agent: no lifecycle calls at all.
    # The bracket is the shared `gated_run`; the command, environment and log
    # path are built ahead of it, which touches nothing on the board.
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    # CR-CRU-017 §S4 — the RUN lifecycle rides INSIDE the identity bracket: the
    # server refuses a run-start from an unregistered caller, so the run can
    # only be opened once the identity heartbeat above has landed.
    run_id, run_warnings, preflight_warnings = None, [], []
    cmd = _bun_test_cmd(bun, tests, junit_path, False, None, name=name)
    if getattr(args, "hermetic", False):
        cmd = _hermetic_bun_cmd(cmd, is_bun_test=True)
    env = os.environ.copy()
    print(f"[crucible] running: {' '.join(cmd)}  (cwd={package_dir})", file=sys.stderr)
    # Capture output whenever an ingest may be needed: bun's JUnit reporter
    # writes NOTHING when collection crashes, and the failure detail only
    # exists on stdout/stderr.
    log_path = getattr(args, "log", None)
    if args.agent and not log_path:
        log_path = os.path.join(reports_dir, "run.log")
    narrator, relay = None, None
    with _axi().gated_run(project_dir, args.agent,
                          getattr(args, "cycle", None),
                          "gated test run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        if args.agent:
            # CR-CRU-094 §S3 — PRE-FLIGHT, while `--cycle` can still be
            # supplied: ask the board whether this agent is bound and say so
            # on both channels if it is not. Best-effort — a failed lookup
            # warns about nothing and never delays the run.
            preflight_warnings = _axi().preflight_cycle_warnings(
                _get, _project_key(project_dir), args.agent,
                cycle_id=getattr(args, "cycle", None),
                context=_run_context(), release=release)
            # bun ≥1.3 hides per-test completion lines when it detects an agent
            # session (CLAUDECODE / AGENT / REPL_ID / AI_AGENT env). Drop them all for the
            # wrapped runner so the full ✓/✗ line family streams: §S2b counts it
            # live and the §S2c run.log keeps its result-line block boundaries.
            for _quieting_var in ("CLAUDECODE", "AGENT", "REPL_ID", "AI_AGENT"):
                env.pop(_quieting_var, None)
            scanned = _prescan_test_total(package_dir, tests)
            # CR-CRU-201 \u00a7S4 \u2014 this client's own `bun test` relays its
            # console when the board reads it; the start then carries the
            # scan's total, unless a name filter runs fewer than it counts.
            health = _console_health(args)
            reads_console = _board_reads_console(health)
            if _lifecycle_enabled(args):
                run_id, run_warnings = _start_run(
                    project_dir, args.agent, tier=tier, context=_run_context(),
                    release=release,
                    total=scanned if reads_console and name is None else None,
                    framework=DEFAULT_FRAMEWORK)
            poster = _console_poster()
            relay = _console_relay(project_dir, args.agent, run_id,
                                   reports_dir, health, poster)
            narrator = _narrator(project_dir, args.agent, identity, scanned,
                                 poster if relay is not None else None)
            # The pre-flight finding rides the SAME envelope warnings[] the
            # run's own lifecycle warnings do, ahead of them (it was decided
            # first) — §S3's second channel.
            run_warnings = preflight_warnings + run_warnings
        # §S4 — the wrapped span: the run is already OPEN, so a signal from here
        # on has an open run to disclose (the trap is inert without one).
        # CR-CRU-111 §S4/AC6b — the ONE child this verb spawns, bracketed: the
        # day this project declares a `unit` script, that cell runs THIS body
        # and a run of it that spends its wall clock waiting says so in its own
        # envelope. The shared check is scoped to `unit` by the tier it is
        # handed, so an untiered `bun test` measures and warns about nothing.
        try:
            with _axi().ChildRunTiming() as timing, _abandon_trap(run_id), \
                    _run_scoped_tmpdir(env) as run_env, \
                    _axi().hermetic_wrap(cmd, run_env,
                                         enabled=bool(getattr(args, "hermetic", False)),
                                         project_dir=project_dir) as wrapped, \
                    _console_observer(relay, reports_dir, narrator) as observer:
                result = _run_logged(wrapped.cmd, package_dir, wrapped.env,
                                     log_path, observer)
        except _axi().RunAbandoned as abandoned:
            # What the runner wrote before the signal reaches the board
            # before the run is aborted.
            _finish_console_relay(relay, _INTERRUPTED_FINISH_SECONDS)
            return _emit_run_abandoned("test", project_dir, args.agent,
                                       run_id, abandoned, run_warnings)
        except BaseException:
            _finish_console_relay(relay, 0)
            raise
        # \u00a7S4 step 4 \u2014 every exit below closes the run, so the relay is
        # finished first and nothing is sent to the run after its close.
        _finish_console_relay(relay, _CONSOLE_FINISH_SECONDS)
        print(f"[crucible] bun test exit={result.returncode}", file=sys.stderr)

        if not args.agent:
            return result.returncode
        # The final count, then `ingesting…`, both ahead of the ingest below.
        _axi().close_narration(narrator)
        runner_exit = _axi().runner_exit_code(result.returncode)

        if os.path.exists(junit_path):
            # The client decides two things locally, from the runner's exit
            # and two counts over its JUnit report; everything else is the
            # board's.
            # A run that caught a tripwire hit is filed whatever it ran.
            leaked = bool(_axi().pending_hermetic_run_leaks())
            if not leaked and _axi().ran_nothing(
                    result.returncode, _axi().junit_testcase_count([junit_path])):
                return _axi().emit_ran_nothing(
                    "test", "junit.xml", result.returncode,
                    getattr(result, "stdout", None) or "", run_id,
                    run_warnings, post_fn=_post,
                    project_key=_project_key(project_dir),
                    agent_id=args.agent)
            if (not leaked and name is not None
                    and _axi().junit_non_skipped_count([junit_path]) == 0):
                return _emit_filter_ran_nothing(project_dir, args.agent, run_id,
                                                name, run_warnings)
            # The board decodes the report, the captured console with it
            # (failure detail, files that failed to load).
            resp = _file_reports(project_dir, args.agent, codec=JUNIT_CODEC,
                                 report_paths=[junit_path],
                                 raw=getattr(result, "stdout", None),
                                 tier=tier, context=_run_context(),
                                 run_id=run_id, release=release,
                                 runner_exit=runner_exit,
                                 framework=DEFAULT_FRAMEWORK)
            _emit_ingest_axi("test", resp, project_dir, args.agent,
                             warnings=(run_warnings
                                       + _axi().unit_run_wall_vs_cpu_warnings(
                                           tier, "bun", timing)),
                             run_id=run_id, name=name)
            # The exit carries the runner's verdict and the filed run's, and
            # a refused ingest is never green.
            return _axi().verb_exit(runner_exit, resp)
        tail = (getattr(result, "stdout", None) or "")[-4000:]
        # A hermetic run that caught a tripwire hit is filed with its leaks.
        leaked_exit = _leaked_run_exit(
            "test", result, project_dir, args.agent, run_id, tier=tier,
            release=release, framework=DEFAULT_FRAMEWORK,
            warnings=run_warnings,
            no_report=_axi().no_report_warning("test", "junit.xml",
                                               result.returncode, tail),
            name=name)
        if leaked_exit is not None:
            return leaked_exit
        # No XML → a hard collection/compile failure. Ingest as a FAILING compile:
        # one synthetic tsc-format diagnostic (so errorCount=1 and the card reads
        # red — never a misleading clean '0 errors') + the captured output as raw.
        synthetic = ("bun-test(1,1): error TS0000: "
                     "bun test produced no JUnit XML (collection/compile failure)")
        resp = _ingest_compile(project_dir, args.agent,
                               synthetic + ("\n\n" + tail if tail else ""),
                               run_id=run_id, release=release,
                               framework=DEFAULT_FRAMEWORK)
        # CR-CRU-064 §S3 — the synthetic TS0000 ingest above is UNCHANGED
        # (errorCount=1, red card); the envelope is additive and states the
        # cycle the board answered it with. A runner that exited non-zero
        # exits non-zero whatever the compile ingest answered.
        _emit_axi("test", False,
                  {"help": _axi().no_report_help("test", "junit.xml")},
                  _axi_context(project_dir, agent_id=args.agent,
                               cycle_id=_axi().echoed_cycle_id(resp)),
                  run_warnings + [_axi().no_report_warning("test", "junit.xml",
                                                           result.returncode, tail)],
                  "[crucible] ERROR: no JUnit XML produced — ingested as compile")
        return _axi().verb_exit(runner_exit, {"ok": bool(resp.get("ok"))})


def cmd_regression(args, verb="regression", tier: str | None = "regression",
                   script=None, passthrough=(), name=None,
                   name_unfiled=False):
    """CR-CRU-058 §S1 — `verb` names the envelope this run belongs to:
    `pre-merge-gate` runs this body AS its regression step, so the gate's stdout
    carries ONE document under the GATE's own verb, not the inner one's.

    §S6 — `script` is a DECLARED `package.json` target detected for a tier verb
    (run by name; `None` is this verb's own full-suite `bun test`), and `tier`
    is the tier the run is stamped with. They move together because §S2's rule
    is unchanged: the tier a run reports is the VERB's, so a declared target
    detected for `unit` rides `unit` and never this body's own name.

    `passthrough` — what was typed after `--` on a declared tier verb — rides
    only a declared `script`; this verb's own `bun test` takes none.

    A `test` run through the table entry marked for `test` runs this body
    under `verb="test"`: its files and name filter are the passthrough,
    `name` is that filter (a filtered run that ran nothing is aborted, as on
    `test`'s own path), and its envelope names the script it went through.

    The `regression` verb itself reads the table entry marked `"test": true`
    the way `test` does, and runs that whole script (no passthrough, no name)
    in place of its own `bun test`; its envelope names the script. The gate
    calls this body under its own verb, so it does not read the marker here.

    `name_unfiled` — set only by a gate whose whole answer is this run — adds
    one `gate-suite-unreported` warning when the run was not filed."""
    project_dir = _resolve_project_dir(args.project_dir)
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    agent = getattr(args, "agent", None)
    # A package declaring a key the table replaced is refused first, before
    # anything is posted, whatever script this run would take.
    _refuse_old_keys(package_dir, verb)
    marked_run = False
    if verb == "regression" and script is None:
        # The marker is refused here exactly as `test` refuses it.
        script, _framework, refusal = _marked_test_script(package_dir)
        if refusal:
            return _emit_target_refused(verb, project_dir, agent, refusal)
        marked_run, passthrough, name = script is not None, (), None
    # CR-CRU-225 \u00a7S2 \u2014 a script's `crucible.targets` entry is read first:
    # one the client cannot honour is refused before anything is posted.
    target, refusal = _declared_target(package_dir, script)
    if refusal:
        return _emit_target_refused(verb, project_dir, agent, refusal)
    reports_dir = _reports_dir(package_dir, args.reports, agent)
    os.makedirs(reports_dir, exist_ok=True)
    if target is not None and target["stream"] is not None:
        return _stream_target_run(args, verb, tier, script, target, passthrough,
                                  name, name_unfiled, project_dir, package_dir,
                                  reports_dir, marked_run=marked_run)
    bun = _resolve_bun(args.bun)
    # A script with no table entry runs as before, as `bun-test`.
    framework = target["framework"] if target else DEFAULT_FRAMEWORK
    # A script with no table entry takes the flag default.
    mechanism = target["junit"] if target else None
    _wipe(reports_dir)
    junit_path = _junit_path(reports_dir)
    coverage_on = bool(getattr(args, "coverage", False))
    # Only a run through the marked entry (`test`, or `regression` reading
    # the marker) names its script in the envelope: a tier verb's envelope,
    # and an unmarked run's, is unchanged.
    named_script = script if verb == "test" or marked_run else None
    # Only a `bun-test` script (an entry, or none) is handed bun's coverage
    # flags: another framework's runner does not take them.
    coverage_flags = coverage_on and framework == DEFAULT_FRAMEWORK
    # Coverage follows the run: an agent's own directory holds its lcov too;
    # otherwise bun keeps writing it to the package's `coverage/`.
    per_agent = _axi().reports_dir_is_agents_own(args.reports, agent)
    coverage_dir = os.path.join(reports_dir if per_agent else package_dir, "coverage")
    env = os.environ.copy()

    # Gate-run lifecycle bracket (CR-CRU-021 §S5): identical to cmd_test —
    # opening heartbeat (binding when --cycle is given), silent removal after
    # the final ingest, try/finally, and (CR-CRU-056) removal ONLY of an
    # identity this run created — the shared `gated_run`, entered once the
    # command is built, as `cmd_test` does.
    # §S1 — the release this run is filed under, exactly as `cmd_test` reads it.
    release = getattr(args, "release", None)
    # CR-CRU-017 §S4 — the run lifecycle, opened inside the identity bracket
    # exactly as `cmd_test` does.
    run_id, run_warnings, preflight_warnings = None, [], []
    report_env = {}
    if script:
        # CR-CRU-133 §S1 — a declared target is invoked on ITS terms: the
        # builder returns both the command and the environment overlay the
        # target's DECLARATION asked the report path to be carried in.
        cmd, report_env = _bun_run_script_cmd(
            bun, script, junit_path, coverage_flags, coverage_dir,
            mechanism, passthrough)
        env.update(report_env)
    else:
        passthrough = ()
        cmd = _bun_test_cmd(bun, None, junit_path, coverage_on, coverage_dir)
    # §S3 — the echo names the invocation INCLUDING the overlay this client
    # supplied, so what is printed is what actually ran.
    invocation = _render_invocation(cmd, report_env, passthrough)
    print(f"[crucible] running: {invocation}  (cwd={package_dir})", file=sys.stderr)
    # §S2c — capture the run output (failure detail lives only there).
    log_path = getattr(args, "log", None)
    if args.agent and not log_path:
        log_path = os.path.join(reports_dir, "run.log")
    # CR-CRU-201 \u00a7S4 \u2014 a run whose console is bun's own may relay it: this
    # verb's own `bun test`, or a declared script with no table entry.
    # A table entry relays the `console` it declares, and only that.
    console_codec = target["console"] if target else CONSOLE_CODEC
    narrator, relay = None, None
    with _axi().gated_run(project_dir, args.agent,
                          getattr(args, "cycle", None),
                          f"gated {verb} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        if args.agent:
            # CR-CRU-094 §S3 — the same pre-flight attribution check cmd_test
            # makes, before this (far longer) sweep burns its minutes.
            preflight_warnings = _axi().preflight_cycle_warnings(
                _get, _project_key(project_dir), args.agent,
                cycle_id=getattr(args, "cycle", None),
                context=_run_context(), release=release)
            # Same §S2b setup as cmd_test (whole-suite M via package walk),
            # including the agent-quieting env strip.
            for _quieting_var in ("CLAUDECODE", "AGENT", "REPL_ID", "AI_AGENT"):
                env.pop(_quieting_var, None)
            # A `test` run counts the files it targets; every other run
            # walks the whole package.
            targets = getattr(args, "tests", None) if verb == "test" else None
            scanned = _prescan_test_total(package_dir, targets)
            health = (_console_health(args) if console_codec or target
                      else None)
            reads_console = _board_reads_console(health)
            # A codec the table declares that the board does not list is
            # refused before the run opens (unchecked under --no-lifecycle).
            board_refusal = (_target_board_refusal(script, target, health)
                             if target and _lifecycle_enabled(args) else None)
            if board_refusal:
                return _emit_target_refused(verb, project_dir, args.agent,
                                            board_refusal)
            if _lifecycle_enabled(args):
                # The scan covers what runs only for this verb's own
                # `bun test`: a declared script's start carries no total.
                run_id, run_warnings = _start_run(
                    project_dir, args.agent, tier=tier, context=_run_context(),
                    release=release,
                    total=(scanned if reads_console and script is None
                           and name is None else None),
                    framework=framework)
            poster = _console_poster()
            relay = _console_relay(project_dir, args.agent, run_id,
                                   reports_dir, health, poster,
                                   codec=console_codec)
            narrator = _narrator(project_dir, args.agent, identity, scanned,
                                 poster if relay is not None else None)
            run_warnings = preflight_warnings + run_warnings
        try:
            with _abandon_trap(run_id), _run_scoped_tmpdir(env) as run_env, \
                    _axi().hermetic_wrap(
                        _hermetic_bun_cmd(cmd, is_bun_test=(framework == DEFAULT_FRAMEWORK))
                        if getattr(args, "hermetic", False) else cmd,
                        run_env,
                        enabled=bool(getattr(args, "hermetic", False)),
                        project_dir=project_dir) as wrapped, \
                    _console_observer(relay, reports_dir, narrator) as observer:
                result = _run_logged(wrapped.cmd, package_dir, wrapped.env,
                                     log_path, observer)
        except _axi().RunAbandoned as abandoned:
            _finish_console_relay(relay, _INTERRUPTED_FINISH_SECONDS)
            return _emit_run_abandoned(verb, project_dir, args.agent,
                                       run_id, abandoned, run_warnings)
        except BaseException:
            _finish_console_relay(relay, 0)
            raise
        # \u00a7S4 step 4 \u2014 finished before any exit below closes the run.
        _finish_console_relay(relay, _CONSOLE_FINISH_SECONDS)
        runner = f"declared script `{script}`" if script else "bun test"
        print(f"[crucible] {runner} exit={result.returncode}", file=sys.stderr)

        # An unfiled run (no --agent — reachable only through an
        # optional-agent caller such as a declared tier verb) files nothing,
        # exactly as `cmd_test`: no ingest, no abort, the runner's own code.
        if not args.agent:
            return result.returncode

        # The report this run ingests is the JUnit XML it wrote.
        ingest_path = junit_path
        ingest_name = os.path.basename(ingest_path)
        # A run that caught a tripwire hit is filed whatever it wrote.
        leaked = bool(_axi().pending_hermetic_run_leaks())
        if leaked and not os.path.exists(ingest_path):
            _axi().close_narration(narrator)
            return _leaked_run_exit(
                verb, result, project_dir, args.agent, run_id, tier=tier,
                release=release, framework=framework, warnings=run_warnings,
                no_report=_axi().no_report_warning(
                    verb, ingest_name, result.returncode,
                    getattr(result, "stdout", None) or ""),
                name=name, script=named_script)
        if not os.path.exists(ingest_path):
            print(f"[crucible] ERROR: no {ingest_name} produced — nothing to "
                  f"ingest", file=sys.stderr)
            # CR-CRU-064 §S3/AC6 — under the `verb` PARAMETER, so a starved
            # `pre-merge-gate` speaks as the gate, never as the inner
            # `regression`. The capture exists here today and was simply
            # discarded; it now carries the cause.
            # §S4 — nothing was produced, so nothing will ever file the open
            # run: close it through the shared `abort_run`.
            warnings = list(run_warnings) + _axi().no_report_left_open_warnings(
                run_id, ingest_name, post_fn=_post,
                project_key=_project_key(project_dir), agent_id=args.agent)
            # CR-CRU-133 §S3/AC5 — a DECLARED target that produced nothing is
            # named: which script starved, the exact command that ran it, and
            # the path the report was expected at. It rides the ADDITIVE
            # `remedy=`/`cause=` keywords of the shared helpers, so neither
            # helper's shape changes for the other four clients.
            starved = None
            if script:
                starved = (f"declared target `{script}` exited "
                           f"{result.returncode} and wrote no report at "
                           f"{ingest_path} — re-run `{invocation}` in "
                           f"{package_dir} and make `{script}` write its "
                           f"{ingest_name} to that path")
            starved_fields = {"help": _axi().no_report_help(verb, ingest_name,
                                                            remedy=starved)}
            if named_script:
                starved_fields["script"] = named_script
            _emit_axi(verb, False, starved_fields,
                      _axi_context(project_dir, agent_id=args.agent),
                      warnings + [_axi().no_report_warning(
                          verb, ingest_name, result.returncode,
                          getattr(result, "stdout", None) or "",
                          cause=starved)],
                      f"{verb}: ok=False — no {ingest_name}, nothing to ingest")
            return 1

        # A report that EXISTS but holds no results, from a runner that
        # exited non-zero, is a run that never ran: it takes the no-report
        # exit above, never a `total: 0` ingest.
        result_count = _axi().junit_testcase_count([junit_path])
        if not leaked and _axi().ran_nothing(result.returncode, result_count):
            return _axi().emit_ran_nothing(
                verb, ingest_name, result.returncode,
                getattr(result, "stdout", None) or "", run_id, run_warnings,
                post_fn=_post, project_key=_project_key(project_dir),
                agent_id=args.agent)

        runner_exit = _axi().runner_exit_code(result.returncode)
        # Something WILL be ingested: the final count, then `ingesting…`.
        _axi().close_narration(narrator)
        # A filtered run in which nothing passed and nothing failed ran
        # nothing: it is aborted, exactly as on `test`'s own path.
        if (not leaked and name is not None
                and _axi().junit_non_skipped_count([junit_path]) == 0):
            return _emit_filter_ran_nothing(project_dir, args.agent, run_id,
                                            name, run_warnings,
                                            script=named_script)
        # The board decodes every report this run sends; the client parses
        # none: the run sends its JUnit report.
        codec = JUNIT_CODEC
        coverage_paths = []
        if coverage_on:
            lcov_path = os.path.join(coverage_dir, "lcov.info")
            # Only an invocation handed bun's coverage flags measures any: a
            # target told its report path through `env:<VAR>`, or of another
            # framework, is handed none, so an lcov left at that path is not
            # this run's.
            if "--coverage" in cmd and os.path.exists(lcov_path):
                coverage_paths = [lcov_path]
            else:
                why = ("is told its report path through the environment"
                       if _report_path_variable(mechanism) else
                       f"is not a `{DEFAULT_FRAMEWORK}` entry")
                where = (f"the run left no lcov coverage report at {lcov_path}"
                         if "--coverage" in cmd else
                         f"`{script}` (framework `{framework}`) {why} and is "
                         f"handed no coverage flags, so it measured none")
                print(f"[crucible] WARN: --coverage was requested but {where} "
                      f"— this run is filed with no coverage", file=sys.stderr)
                run_warnings.append(_axi().coverage_not_measured_warning(where))
        resp = _file_reports(project_dir, args.agent, codec=codec,
                             report_paths=[ingest_path],
                             raw=getattr(result, "stdout", None),
                             coverage_paths=coverage_paths, tier=tier,
                             context=_run_context(), run_id=run_id,
                             release=release, runner_exit=runner_exit,
                             framework=framework,
                             coverage_codec=(target or {}).get("coverage")
                             or LCOV_CODEC)
        exit_code = _axi().verb_exit(runner_exit, resp)
        ok = exit_code == 0
        # §S2 — a GATE run's next step is derived from the run state it reached
        # (unrecorded / red / green); the plain `regression` verb keeps its
        # canned _HELP_STEPS entry, unchanged.
        help_steps = (_axi().run_help(verb, ok,
                                      _axi().filed_run(resp).get("failed"),
                                      _base_url())
                      if verb not in ("regression", "test") else None)
        if name_unfiled:
            run_warnings += _axi().whole_suite_unreported_warnings(_STACK,
                                                                   resp)
        _emit_ingest_axi(verb, resp, project_dir, args.agent,
                         help_steps=help_steps, warnings=run_warnings,
                         run_id=run_id, name=name, script=named_script)
        return exit_code


def _stream_target_run(args, verb, tier, script, target, passthrough, name,
                       name_unfiled, project_dir, package_dir, reports_dir,
                       marked_run=False):
    """CR-CRU-225 \u00a7S2 \u2014 a declared script whose `crucible.targets` entry
    declares a `stream`: its record is the event stream its runner writes.

    The runner (`bun run <script>`, handed no report flags) is told the
    stream file in `CRUCIBLE_STREAM` (`<reports dir>/crucible-events.ndjson`,
    wiped first) and the shipped reporters in `CRUCIBLE_REPORTERS`; a
    `StreamRelay` follows the file to the open run under the declared codec,
    and once the runner exits the shared `close_streamed_run` files the run.
    A codec the board's health does not list is refused before the run
    opens; with no open run (`--no-lifecycle`, a board that cannot be reached
    or opens none) the suite runs and nothing is filed. A `--name` run that
    ran no test, counted from the stream, is aborted. `marked_run` is a
    `regression` through the marked entry, whose envelope names the script
    as a `test` run's does. Returns the exit code."""
    bun = _resolve_bun(args.bun)
    agent = getattr(args, "agent", None)
    framework, codec = target["framework"], target["stream"]["codec"]
    stream_path = os.path.join(reports_dir, STREAM_FILE)
    # The kept reports go to the run's reports dir whether or not a run
    # opens, so a `--no-lifecycle` run writes nothing into the package's
    # `test-reports/` either; they replace any path the caller's env carries.
    kept_env = {variable: os.path.join(reports_dir, file_name)
                for variable, file_name in STREAM_KEPT_REPORTS}
    _wipe(reports_dir, stream_path, *kept_env.values())
    named_script = script if verb == "test" or marked_run else None
    release = getattr(args, "release", None)
    cmd = [bun, "run", script] + (["--", *passthrough] if passthrough else [])
    stream_env = {STREAM_VAR: stream_path, REPORTERS_VAR: _reporters_dir()}
    rendered = _render_invocation(cmd, {**stream_env, **kept_env}, passthrough)
    print(f"[crucible] running: {rendered}  (cwd={package_dir})", file=sys.stderr)
    log_path = getattr(args, "log", None)
    if agent and not log_path:
        log_path = os.path.join(reports_dir, "run.log")
    env = os.environ.copy()
    env.update(kept_env)
    warnings, unfiled = [], None
    if getattr(args, "coverage", False):
        where = (f"`{script}` (framework `{framework}`) streams its record "
                 f"and declares no coverage")
        print(f"[crucible] WARN: --coverage was requested but {where} "
              f"\u2014 this run is filed with no coverage", file=sys.stderr)
        warnings.append(_axi().coverage_not_measured_warning(where))
    run_id, relay, narrator = None, None, None
    with _axi().gated_run(project_dir, agent, getattr(args, "cycle", None),
                          f"gated {verb} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        if agent:
            warnings = _axi().preflight_cycle_warnings(
                _get, _project_key(project_dir), agent,
                cycle_id=getattr(args, "cycle", None),
                context=_run_context(), release=release) + warnings
            for _quieting_var in ("CLAUDECODE", "AGENT", "REPL_ID", "AI_AGENT"):
                env.pop(_quieting_var, None)
            health = _console_health(args)
            if not _lifecycle_enabled(args):
                unfiled = ("the run lifecycle is opted out of (--no-lifecycle), "
                           "so no run was opened; the suite ran with no stream "
                           "and nothing was filed")
            elif not isinstance(health, dict) or health.get("ok") is False:
                error = health.get("error") if isinstance(health, dict) else None
                unfiled = (f"the board at {_base_url()} could not be reached "
                           f"({error or 'its health could not be read'}); the "
                           f"suite ran with no stream and nothing was filed")
                warnings.append(_run_lifecycle_unavailable_warning(unfiled))
            else:
                refusal = _target_board_refusal(script, target, health)
                if refusal:
                    return _emit_target_refused(verb, project_dir, agent, refusal)
                run_id, lifecycle = _start_run(
                    project_dir, agent, tier=tier, context=_run_context(),
                    release=release, framework=framework)
                warnings += lifecycle
                if run_id is None:
                    cause = (lifecycle[0].get("detail") if lifecycle
                             and isinstance(lifecycle[0], dict) else None)
                    unfiled = (f"the board at {_base_url()} opened no run "
                               f"({cause or 'it answered no runId'}); the suite "
                               f"ran with no stream and nothing was filed")
            if run_id:
                # The runner alone is handed the stream and the reporters.
                env.update(stream_env)
                # CR-CRU-201 §S4 step 6, counted from the STREAM: no in-run
                # tick while the relay lands batches, the stream's `test-end`s
                # whenever it does not; the closing count is the stream's.
                relay, narrator = _axi().start_stream_relay(
                    _relay_post, _heartbeat_tick(project_dir, agent, identity),
                    _project_key(project_dir), agent, run_id, stream_path,
                    codec, _axi()._ingest_body_limit(health))
        try:
            with _abandon_trap(run_id), _run_scoped_tmpdir(env) as run_env, \
                    _axi().hermetic_wrap(
                        _hermetic_bun_cmd(cmd, is_bun_test=(framework == DEFAULT_FRAMEWORK))
                        if getattr(args, "hermetic", False) else cmd,
                        run_env,
                        enabled=bool(getattr(args, "hermetic", False)),
                        project_dir=project_dir) as wrapped:
                result = _run_logged(wrapped.cmd, package_dir, wrapped.env,
                                     log_path)
        except _axi().RunAbandoned as abandoned:
            _finish_console_relay(relay, _INTERRUPTED_FINISH_SECONDS)
            return _emit_run_abandoned(verb, project_dir, agent, run_id,
                                       abandoned, warnings)
        except BaseException:
            _finish_console_relay(relay, 0)
            raise
        held = _finish_console_relay(relay, _CONSOLE_FINISH_SECONDS)
        print(f"[crucible] declared script `{script}` exit={result.returncode}",
              file=sys.stderr)
        if not agent:
            return result.returncode
        # A run that caught a tripwire hit is closed by its stream, which
        # files the hits, whatever it ran.
        if (name is not None and run_id
                and not _axi().pending_hermetic_run_leaks()
                and _axi().stream_counts(stream_path)[3] == 0):
            return _emit_filter_ran_nothing(project_dir, agent, run_id, name,
                                            warnings, script=named_script)
        named = {**({"name": name} if name is not None else {}),
                 **({"script": named_script} if named_script else {})}
        return _axi().close_streamed_run(
            verb, result, run_id=run_id, held=held, stream_path=stream_path,
            stack=_STACK, framework=framework, post_fn=_post,
            project_key=_project_key(project_dir), agent_id=agent, tier=tier,
            context=_run_context(), release=release, warnings=warnings,
            emit=lambda ok, fields, found, line, cycle_id=_AXI_UNSET: _emit_axi(
                verb, ok, {**fields, **named},
                _axi_context(project_dir, agent_id=agent, cycle_id=cycle_id),
                found, line),
            emit_ingest=lambda resp, help_steps, found, ok: _emit_ingest_axi(
                verb, resp, project_dir, agent, help_steps=help_steps,
                warnings=found, run_id=run_id, name=name, script=named_script,
                ok=ok),
            ingest_compile=lambda ran: _ingest_compile(
                project_dir, agent, _stream_compile_errors(script, framework, ran),
                run_id=run_id, release=release, framework=framework),
            no_report_warning=lambda ran: _axi().no_report_warning(
                verb, STREAM_FILE, ran.returncode, ran.stdout or ""),
            narrator=narrator, unfiled=unfiled, gate=name_unfiled, codec=codec,
            base_url=_base_url())


def _stream_compile_errors(script, framework, result):
    """The compile ingest of a stream target whose runner failed having
    written no test: one synthetic tsc-format diagnostic (so the card reads
    red) and the tail of the runner's captured output."""
    tail = (getattr(result, "stdout", None) or "")[-4000:]
    synthetic = (f"{framework}(1,1): error TS0000: declared script `{script}` "
                 f"wrote no test to {STREAM_FILE} (collection/compile failure)")
    return synthetic + ("\n\n" + tail if tail else "")


def cmd_auto_ingest(args):
    project_dir = _resolve_project_dir(args.project_dir)
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    reports_dir = _reports_dir(package_dir, args.reports)
    junit_path = _junit_path(reports_dir)
    if not os.path.exists(junit_path):
        print(f"[crucible] no {junit_path} — nothing to ingest", file=sys.stderr)
        # This verb runs no runner of its own (it ingests a pre-existing
        # report), so there is no capture to carry: the blank-capture form
        # is the honest detail, as in the python and arduino twins.
        _emit_axi("auto-ingest", False,
                  {"help": _axi().no_report_help("auto-ingest", DEFAULT_JUNIT)},
                  _axi_context(project_dir, agent_id=args.agent),
                  [_axi().no_report_warning("auto-ingest", DEFAULT_JUNIT, 1, "")],
                  f"auto-ingest: ok=False — no {DEFAULT_JUNIT} in {reports_dir}")
        return 1
    # CR-CRU-094 §S3 — this verb offers no `--cycle` at all and its ingest is
    # the furthest of any from the run that produced the report, so an
    # unattributed store here is the hardest to notice; the check runs before
    # the POST, on the same best-effort terms as the wrapped verbs.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=_run_context())
    # CR-CRU-111 §S2/AC3 — this verb runs NO tests: it ingests a report it merely
    # found, so it cannot know its tier by construction and states none, and
    # it ran no runner, so it sends neither `raw` nor `runnerExit`.
    resp = _file_reports(project_dir, args.agent, codec=JUNIT_CODEC,
                         report_paths=[junit_path],
                         context=_axi().cycle_context(
                             _run_context(), getattr(args, "cycle", None)))
    _emit_ingest_axi("auto-ingest", resp, project_dir, args.agent,
                     warnings=preflight_warnings)
    return 0 if resp.get("ok") else 1


def cmd_check(args):
    """`tsc --noEmit` typecheck gate over the package. With --agent, ingest errors."""
    project_dir = _resolve_project_dir(args.project_dir)
    # A package dir that cannot be run in is refused before the board is asked
    # anything.
    _resolve_package_dir(args.package_dir, project_dir)
    # CR-CRU-094 §S3 — `check` INGESTS on a failing tsc, so it is one of the
    # five ingesting verbs the pre-flight covers. The seam is HERE rather than
    # in `_check_gate`: that helper is also `pre-merge-gate`'s step 0, whose
    # own regression step already makes this check, and whose step form must
    # stay emit-free (CR-CRU-058 §S1). Before the tsc spawn, so a caller who
    # sees the line can still re-run bound.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=_run_context())
    state = _check_gate(args, project_dir)
    # §S2/§S13/§S15 — the typecheck gate returns the §S1 envelope (verb=check,
    # ok, exit code, help[]) on BOTH clean and error compile, not ad-hoc prints.
    legacy = f"check: ok={state['ok']} exit={state['exit']}"
    _emit_axi("check", state["ok"],
              {"exit": state["exit"], "help": _HELP_STEPS["check"]},
              _axi_context(project_dir, agent_id=args.agent,
                           cycle_id=state["cycleId"]),
              preflight_warnings, legacy)
    return 0 if state["ok"] else 1


def _check_gate(args, project_dir):
    """The tsc typecheck itself — CR-CRU-058 §S1: this helper NEVER emits, so
    the two envelope-owning verbs that run it (`check` standalone, and
    `pre-merge-gate`'s fail-fast step 0) each put exactly ONE document on
    stdout. Returns the measured state — `{exit, ok, cycleId}`, `cycleId` the
    cycle the board answered a filed compile record with (`AXI_UNSET` when
    nothing was filed) — and its caller emits."""
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    bun = _resolve_bun(args.bun)
    # Prefer the package's local tsc via `bun x tsc`; falls back to a tsc on PATH.
    cmd = [bun, "x", "tsc", "--noEmit"]
    if os.path.exists(os.path.join(package_dir, "tsconfig.json")):
        cmd += ["-p", "tsconfig.json"]
    # §S1 — stdout is the TOON AXI channel; the human-readable run echo is
    # interactive-only (stderr) so the envelope is the sole stdout content.
    print(f"[crucible] running: {' '.join(cmd)}  (cwd={package_dir})", file=sys.stderr)
    result = subprocess.run(cmd, cwd=package_dir, capture_output=True, text=True)
    print(f"[crucible] tsc exit={result.returncode}", file=sys.stderr)
    out = (result.stdout or "") + (result.stderr or "")
    ok = result.returncode == 0
    echoed = _AXI_UNSET
    if ok:
        _axi().gate_log_note(out)
    else:
        sys.stderr.write(out)
        if args.agent:
            echoed = _axi().echoed_cycle_id(_ingest_compile(
                project_dir, args.agent, out,
                cycle_id=getattr(args, "cycle", None)))
    return {"exit": result.returncode, "ok": ok, "cycleId": echoed}


def _gate_scope_inputs(args):
    """What this client's gate scopes by, handed both to `pre-merge-gate`
    and to `scope`, so the two answer from one place."""
    return {"surface": _TIER_DECLARATION_SURFACE, "stack": _STACK,
            "project_dir": lambda: _resolve_project_dir(args.project_dir)}


def cmd_scope(args):
    """What `pre-merge-gate --scope` would select for the current change,
    with nothing run and nothing filed. Delegates to the shared
    implementation."""
    return _axi().answer_gate_scope(
        args, project_key_fn=lambda a: _project_key(
            _resolve_project_dir(getattr(a, "project_dir", None))),
        **_gate_scope_inputs(args))


def cmd_pre_merge_gate(args):
    """ORCHESTRATOR pre-merge gate — the ONLY path that measures coverage (project policy:
    coverage reserved for the pre-merge gate). fail-fast `check` (tsc) → `regression
    --coverage`. A check failure aborts before the suite."""
    # A gate scoped to named suites that cannot run as asked is refused before
    # anything else.
    _axi().refuse_unrunnable_scoped_gate(
        args, get=_get,
        project_key=lambda: _project_key(_resolve_project_dir(args.project_dir)),
        **_gate_scope_inputs(args))
    project_dir = _resolve_project_dir(args.project_dir)
    # A package dir that cannot be run in is refused before the board is asked
    # anything.
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    # A package declaring a key the table replaced is refused before the tsc
    # step, which files a compile result of its own.
    _refuse_old_keys(package_dir, "pre-merge-gate")
    # The entry marked `"test": true` is the whole-suite run; one the gate
    # cannot run is refused here too, before anything runs or is posted.
    marked = _gate_marked_script(package_dir)
    # A non-`bun-test` entry the gate cannot enumerate is refused before
    # anything runs, so the gate records nothing.
    hidden = _off_template_target(args, _TIER_DECLARATION_SURFACE)
    if hidden is not None:
        return _axi().refuse_before_suites(_emit_target_refused(
            "pre-merge-gate", project_dir, args.agent,
            f"{TARGETS_DECLARATION}.{hidden} declares a framework other than "
            f"{DEFAULT_FRAMEWORK!r} on a key that is not a `test:` script in "
            f"package.json's `scripts`, so the gate cannot run it; nothing "
            f"was run"))
    # The gate files from its first step on (a failing tsc files a compile
    # result), so an unattributed gate is refused before that step.
    _axi().refuse_unattributed_run(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=_run_context())
    if not getattr(args, "skip_check", False):
        check_args = argparse.Namespace(
            agent=args.agent, bun=args.bun, package_dir=args.package_dir,
            project_dir=args.project_dir, cycle=getattr(args, "cycle", None),
        )
        # The STEP form (no envelope of its own) — this gate owns stdout.
        _axi().gate_log_stage("check")
        state = _check_gate(check_args, project_dir)
        if not state["ok"]:
            # §S3 — the abort narration is interactive-only; §S2 — the state
            # reached is "aborted at step 0, the regression never ran", so the
            # next action is the type errors, never the gate's own successor.
            print("[crucible] pre-merge gate FAILED at the tsc check step — skipped the "
                  "regression. Fix type errors first (or --skip-check to bypass).",
                  file=sys.stderr)
            _emit_axi("pre-merge-gate", False,
                      {"stage": "check", "exit": state["exit"],
                       "help": _axi().gate_step_abort_help(
                           "pre-merge-gate",
                           "fix the tsc type error(s) reported on stderr "
                           "(or --skip-check to bypass)")},
                      _axi_context(project_dir, agent_id=args.agent,
                                   cycle_id=state["cycleId"]),
                      [_axi().gate_step_abort_warning(
                          "pre-merge-gate", "tsc typecheck",
                          "the package does not typecheck")],
                      f"pre-merge-gate: ok=False exit={state['exit']} — "
                      f"aborted at the tsc check step")
            return 1
    # The lint stage follows check, in the package dir check runs in.
    stopped = _axi().gate_lint_stage(args, project_dir, _ops(), stack=_STACK,
                                     agent_id=args.agent, verb="pre-merge-gate",
                                     run_dir=package_dir)
    if stopped is None:
        # The declared unit-check stage follows lint, in lint's directory.
        stopped = _axi().gate_unit_check_stage(
            args, project_dir, _ops(), agent_id=args.agent,
            verb="pre-merge-gate", run_dir=package_dir)
    if stopped is not None:
        return stopped
    # CR-CRU-112 §S1/§S2 — the gate's scope is this stack's whole suite PLUS
    # every declared suite another stack owns, each run by the client of the
    # stack that OWNS it. Additive, never exclusionary: the whole-suite
    # regression below runs unless the package declares at least one bun suite
    # and every bun suite, excluded ones included, runs under another
    # framework (it is then skipped, and the envelope says so); a declared
    # `bun-test` target is a subset of it rather than a replacement for it.
    # On a marked project the whole-suite run is the marked script, never
    # skipped, and every other declared bun suite runs on its own.
    return _axi().gate_regression(
        args, surface=_TIER_DECLARATION_SURFACE, stack=_STACK,
        verb="pre-merge-gate",
        dispatch=lambda suite: _dispatch_gate_suite(args, suite),
        # §S1 — the regression body emits under THIS gate's verb, so the gate
        # puts exactly one envelope on stdout under the name the caller
        # invoked.
        whole_suite=lambda: cmd_regression(_gate_regression_args(args),
                                           verb="pre-merge-gate",
                                           script=marked),
        # With no declared suite that run IS the gate: its envelope names it
        # unreported when it was not filed (the composition names it itself).
        whole_suite_alone=lambda: cmd_regression(
            _gate_regression_args(args), verb="pre-merge-gate",
            script=marked, name_unfiled=True),
        # A suite of another framework, or one a gate scoped by its change
        # selected, runs here, by its own script, filed under the tier its
        # name names, and measures no coverage.
        run_suite=lambda suite: cmd_regression(
            argparse.Namespace(**{**vars(_gate_regression_args(args)),
                                  "coverage": False}),
            verb="pre-merge-gate", tier=suite.tier or "regression",
            script=suite.target),
        whole_framework=DEFAULT_FRAMEWORK, whole_script=marked,
        context=_axi_context(project_dir, agent_id=args.agent),
        crucible_url=_base_url)


def _gate_marked_script(package_dir):
    """The script of the entry marked `"test": true`, which the gate runs as
    its whole-suite run, or None when no entry is marked.

    A marker `test` refuses (with `test`'s detail), a marked entry whose table
    entry is refused, and a marked entry whose key names a tier the gate
    excludes each raise the shared `DeclarationRefused` hard stop carrying one
    `target-refused` warning, so nothing is run and nothing is posted."""
    script, _framework, refusal = _marked_test_script(package_dir)
    if refusal is None and script is not None:
        _target, refusal = _declared_target(package_dir, script)
    if refusal is None and script is not None:
        tier = _axi().declared_target_tier(_TIER_DECLARATION_SURFACE, script)
        if tier in _axi().GATE_UNCOVERED_TIERS:
            refusal = (f"{TARGETS_DECLARATION}.{script} is marked `\""
                       f"{TEST_MARKER}\": true`, but its key names the `{tier}` "
                       f"tier, which the gate excludes; `regression` runs it. "
                       f"Nothing was run")
    if refusal is None:
        return script
    fix = f"fix {TARGETS_DECLARATION} in package.json, then re-run pre-merge-gate"
    raise _axi().DeclarationRefused(
        refusal, [fix, "status"],
        [{"code": "target-refused", "detail": refusal}])


def _gate_regression_args(args):
    """CR-CRU-058 §S1 / CR-CRU-112 §S2 — the regression step's own Namespace:
    the flags the gate's whole-suite regression takes, so the run that covers
    every own-stack `bun test` target cannot run under different flags from
    the gate that asked for it. The gate skips that run when every bun suite
    the project declares runs under another framework (rule 4 of
    `run_gate_suites`); this Namespace is then never used."""
    return argparse.Namespace(
        agent=args.agent, coverage=True, reports=args.reports, bun=args.bun,
        package_dir=args.package_dir, project_dir=args.project_dir,
        # The gate's `--log` is the gate's own (`gate_log`), which this run
        # reaches through its stderr: a log of the run's own would truncate it.
        log=None, cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
        # CR-CRU-017 §S4 — the gate's own opt-out decision carries into the
        # regression it runs; the step must never re-decide it.
        no_lifecycle=getattr(args, "no_lifecycle", True),
        hermetic=bool(getattr(args, "hermetic", False)),
    )


def _dispatch_gate_suite(args, suite):
    """CR-CRU-112 §S1, bun's DISPATCH — how THIS client invokes the sibling
    client that owns a declared target it does not.

    The shared builder turns the declaration into that client's own invocation
    (the declaration is what named the stack in the first place), and this
    client supplies only WHERE a declared command of its project runs: the
    package dir, which is where `bun run` would have run it."""
    project_dir = _resolve_project_dir(args.project_dir)
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    return (_axi().sibling_client_argv(suite.stack, suite.command,
                                       agent=args.agent,
                                       release=getattr(args, "release", None),
                                       cycle=getattr(args, "cycle", None),
                                       hermetic=bool(getattr(args, "hermetic", False))),
            package_dir)


# ── CR-CRU-008 — plan verbs (plan-file / cycle-activate / cycle-done / cr-close) ──


def _plans_path(project_dir):
    """This project's plans-collection URL — CR-CRU-054 §S2 delegator to
    `_crucible_axi.plans_path`. Only the URL TEMPLATE is shared: `_project_key`
    stays client-owned (each client owns its own `.env`/project-dir layout)."""
    return _axi().plans_path(_project_key(project_dir))


def _open_plans(project_dir):
    """This project's open plans — CR-CRU-054 §S2 delegator to
    `_crucible_axi.open_plans`, which owns the status filter and the hard stop
    on a failed plans GET."""
    return _axi().open_plans(_get, _plans_path(project_dir))


def cmd_plan_file(args):
    """§S4 — file a workflow plan (CR + its cycles). CR-CRU-054 §S2b — delegates
    to the shared implementation, which owns the §S5 identity hard stop, the
    wave/title warnings and `context.cr` on BOTH the success and failure
    envelopes (DN §4 finding #2)."""
    return _axi().cmd_plan_file(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_plan_backfill(args):
    """§S2: resolve the target plan (single plan, or --cr to disambiguate) and
    PATCH its wave via S1. A wave-only PATCH body is closed-plan-safe, so the
    resolver considers ALL plans (open AND closed) — a merged plan's wave is
    exactly what a backfill corrects. Unknown/ambiguous/zero -> non-zero +
    ok=False envelope. A server PATCH failure surfaces the same way.

    CR-CRU-056 §S2b — the plan PATCH requires a live registered caller;
    resolve the identity FIRST so the hard stop precedes any request."""
    agent_id = _agent_id(args)
    project_dir = _resolve_project_dir(args.project_dir)
    resp = _get(_plans_path(project_dir))
    if not resp.get("ok"):
        legacy = f"[crucible] ERROR: could not list plans: {resp.get('error')}"
        _emit_axi("plan-backfill", False, {"wave": args.wave},
                  _axi_context(project_dir, cr=args.cr), [], legacy)
        return 1
    plans = resp.get("plans", [])
    if args.cr:
        plans = [p for p in plans if p.get("cr") == args.cr]
    if len(plans) == 0:
        legacy = ("[crucible] ERROR: no plan to backfill"
                  + (f" for cr={args.cr}" if args.cr else ""))
        _emit_axi("plan-backfill", False, {"wave": args.wave},
                  _axi_context(project_dir, cr=args.cr), [], legacy)
        return 1
    if len(plans) > 1:
        names = ", ".join(f"{p.get('cr')} (plan {p.get('planId')})" for p in plans)
        legacy = (f"[crucible] ERROR: {len(plans)} plans — ambiguous plan-backfill. "
                  f"Pass --cr to pick one of: {names}")
        _emit_axi("plan-backfill", False, {"wave": args.wave},
                  _axi_context(project_dir, cr=args.cr), [], legacy)
        return 1
    plan = plans[0]
    # Wave-only body: NEVER a `status` key (S1 closed-plan-safe backfill).
    patch_resp = _patch(f"{_plans_path(project_dir)}/{plan['planId']}",
                        {"wave": args.wave, "agentId": agent_id})
    ok = patch_resp.get("ok", False)
    cr_label = plan.get("cr")
    legacy = (f"plan-backfill: ok={ok} plan={plan['planId']} cr={cr_label} "
              f"wave={args.wave}"
              + (f" error={patch_resp.get('error')}" if patch_resp.get("error") else ""))
    _emit_axi("plan-backfill", bool(ok),
              {"plan": plan["planId"], "cr": cr_label, "wave": args.wave},
              _axi_context(project_dir, cr=cr_label), [], legacy)
    return 0 if ok else 1


def _cycle_transition(args, status):
    """§S4 — transition a cycle to `status`, resolving its owning OPEN plan
    first. CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cycle_transition(args, _resolve_project_dir(args.project_dir), _ops(), status)


def cmd_cycle_activate(args):
    return _cycle_transition(args, "active")


def cmd_cycle_done(args):
    return _cycle_transition(args, "done")


def cmd_cycle_skip(args):
    """S2 -- mark a PENDING cycle skipped (exceptional; recorded
    with reason, cause and spec reference). Delegates to the shared
    implementation."""
    return _axi().cmd_cycle_skip(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_close(args):
    """§S4c — close the resolved OPEN plan and post the cr-merged milestone,
    requiring a live registered caller. CR-CRU-054 §S2 — delegates to the
    shared implementation."""
    return _axi().cmd_cr_close(args, _resolve_project_dir(args.project_dir), _ops(),
                               surface=_TIER_DECLARATION_SURFACE, stack=_STACK)


# ── CR-CRU-030 §S4/§S7 — append-cycle + CR-024 workflow client verbs ────────


def _resolve_plan_or_emit(verb, project_dir, cr, result_fields, open_only):
    """Resolve exactly ONE target plan for a write verb (cycle-add /
    checkpoint / abort), or emit the ok:false envelope and return `(None, 1)`.

    CR-CRU-054 §S2 — a thin delegator to `_crucible_axi.resolve_plan_or_emit`,
    which owns the whole prelude; this client injects only its own transport,
    emitter and resolved plans path."""
    return _axi().resolve_plan_or_emit(
        verb, cr, result_fields, open_only,
        _get, _plans_path(project_dir), _emit_axi,
        lambda: _axi_context(project_dir, cr=cr))


def cmd_cycle_add(args):
    """§S4 — append a cycle to the resolved plan, requiring a live registered
    caller. CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_cycle_add(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_checkpoint(args):
    """§S7 — checkpoint the resolved OPEN plan, requiring a live registered
    caller. CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_checkpoint(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_stop(args):
    """§S7 — project-level stop (POST …/projects/<key>/stop), requiring a live
    registered caller. CR-CRU-054 §S2 — delegates to the shared
    implementation."""
    return _axi().cmd_stop(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_abort(args):
    """§S7 — abort the resolved OPEN plan, requiring a live registered caller.
    CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_abort(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_status(args):
    """§S6 — the work-in-flight READ verb (alias `plans`, no --agent): GET
    …/plans?status=open and return the open plans as a uniform-table §S1
    envelope plus the server's lastClosedCr and filed, encoded per --format
    (toon, the default, or json — one JSON object).
    CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_status(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_queue(args):
    """CR-CRU-081 §S2 — the queue READ verb (no --agent): the registered CR
    queue (GET …/queue) plus the CR ids a `cr-merged` milestone covers, the two
    landing-record sources the release ceremony's provenance needs. Delegates
    to the shared implementation."""
    return _axi().cmd_queue(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_landings(args):
    """§S9 — the closed plans and the merge commit each recorded, for programs
    such as the release ceremony (read-only, no --agent): GET
    …/plans?status=closed, one {cr, mergeCommit} row per closed plan, encoded
    per --format. Delegates to the shared implementation."""
    return _axi().cmd_landings(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_history(args):
    """§S4 — a project's releases through its client (read-only,
    no --agent): GET …/history as one TOON-AXI table — the default seven
    columns, --fields/--full extras, or --release <label>'s gate runs.
    Delegates to the shared implementation."""
    return _axi().cmd_history(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_notes(args):
    """Draft one release's CHANGELOG section from the board (read-only, no
    --agent). Delegates to the shared implementation."""
    return _axi().cmd_release_notes(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_activity(args):
    """The indices of one scope and its spend (read-only, no --agent).
    Delegates to the shared implementation."""
    return _axi().cmd_activity(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_runs(args):
    """List a cycle's or a release's stored test and compile runs
    (read-only, no --agent). Delegates to the shared implementation."""
    return _axi().cmd_runs(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_run(args):
    """Show one stored test or compile run of this project (read-only, no
    --agent). Delegates to the shared implementation."""
    return _axi().cmd_run(args, _resolve_project_dir(args.project_dir), _ops())

def cmd_project_meta(args):
    """§S4 — a project's metadata map: a read (GET …/metadata, no
    --agent) or, with --set/--unset, a write (PATCH …/metadata, --agent
    required). Delegates to the shared implementation."""
    return _axi().cmd_project_meta(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_session(args):
    """An agent's session reported to the board: one of the four session
    verbs. Delegates to the shared implementation."""
    return _axi().cmd_session(args, _resolve_project_dir(args.project_dir), _ops())

def cmd_lint(args):
    """Run the project's declared linter in the package dir `check` runs in
    and, with --agent, file it as a lint record. Delegates to the shared lint
    runner."""
    project_dir = _resolve_project_dir(args.project_dir)
    return _axi().cmd_lint(args, project_dir, _ops(), stack=_STACK,
                           run_dir=_resolve_package_dir(args.package_dir, project_dir))

def cmd_project_create(args):
    """Create this project on the board, or find it, by its token. The root
    is `--project-dir` made absolute, never resolved here. Delegates to the
    shared implementation."""
    return _axi().cmd_project_create(args, os.path.abspath(args.project_dir), _ops())

# ── CR-CRU-091 §S3/§S9 — roadmap registration: five thin delegators ────────
#
# The verbs land ONCE in `clients/_crucible_axi.py` (the CR-CRU-054 DRY rule);
# what lives here is one delegator per verb and nothing more. §S9: the client
# half owns argument parsing, the asking, exit codes and the envelope — never
# a business rule, so every one of these bodies is a single delegating call.


def cmd_release_propose(args):
    """§S3 — record or REVISE a proposed release → POST …/release-proposals.
    Delegates to the shared implementation."""
    return _axi().cmd_release_propose(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_plan(args):
    """§S3/§S6 — declare one CR's release, wave and title → POST …/queue/plan;
    with either undeclared the client ASKS instead of guessing. Delegates to
    the shared implementation."""
    return _axi().cmd_cr_plan(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_wave_sequence(args):
    """§S4 — author a whole wave's order in ONE call → POST …/queue/sequence.
    Delegates to the shared implementation."""
    return _axi().cmd_wave_sequence(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_depends(args):
    """CR-CRU-106 §S1 — declare one CR's COMPLETE dependency set → POST
    …/queue/depends; with `--on` undeclared the client ASKS instead of
    guessing. Delegates to the shared implementation."""
    return _axi().cmd_cr_depends(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_remove(args):
    """List one label's release records, or remove a stray one behind the
    run-deletion gate. Delegates to the shared implementation."""
    return _axi().cmd_release_remove(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_start(args):
    """Record that a proposed release has started: its branch was cut.
    Delegates to the shared implementation."""
    return _axi().cmd_release_start(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_release_gate(args):
    """Review the whole release with no-mistakes, measured from the
    production branch. Delegates to the shared implementation."""
    return _axi().cmd_release_gate(args, _resolve_project_dir(args.project_dir), _ops(),
                                    client_main=main)


def cmd_cr_supersede(args):
    """§S3 — record that a CR's work moves to a successor → POST
    …/queue/<cr>/supersede. Delegates to the shared implementation."""
    return _axi().cmd_cr_supersede(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_cr_void(args):
    """§S3 — record that a CR's work is not happening → POST
    …/queue/<cr>/void. Delegates to the shared implementation."""
    return _axi().cmd_cr_void(args, _resolve_project_dir(args.project_dir), _ops())


# ── CR-CRU-092 §S6/§S9 — `next`: one thin delegator ────────────────────────


def cmd_next(args):
    """§S2 — ask the DECLARED roadmap what is actionable now → GET …/next,
    answering NEXT | HOLD | DRAINED. Read-only (§S4): no --agent, no write.
    Delegates to the shared implementation."""
    return _axi().cmd_next(args, _resolve_project_dir(args.project_dir), _ops())


# ── CR-CRU-013 §S5 — fleet gate / milestone verbs ──────────────────────────
#
# `gate-run`    axi PROXY: launch `no-mistakes axi run`, poll `axi status`
#               while it is in flight for throttled INTERIM gates, seal a FINAL
#               gate from the run's own resolved outcome, relay the axi detail
#               to the caller (the caller issues NO POST itself). AC 148.
# `gate-report` report-only: flags (or an `axi status` TOON) → one POST
#               /api/v2/gates. AC 147.
# `milestone`   POST /api/v2/milestones. §S4b / AC 149.
# `cr-close`    now also emits a `type:"cr-merged"` milestone on a successful
#               close (withheld on a failed close). §S4c / AC 141.

_TOON_MOD = None


def _toon():
    """Lazily load the sibling `clients/toon.py` (C4) TOON codec by file path.

    The hyphenated `bun-crucible.py` is itself loaded by path (not importable),
    so `toon.py` sitting next to it is not on `sys.path` for a plain `import`.
    """
    global _TOON_MOD
    if _TOON_MOD is None:
        import importlib.util
        toon_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "toon.py")
        spec = importlib.util.spec_from_file_location(f"{__name__}_toon", toon_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"could not load TOON codec at {toon_path}")
        _TOON_MOD = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_TOON_MOD)
    return _TOON_MOD


# ── CR-CRU-013 C51 §S1 — the TOON AXI envelope on stdout ────────────────────
#
# Every AXI verb prints a `clients/toon.py`-encoded envelope
# `{"axi": {verb, ok, <result fields>, context, warnings}}` on STDOUT (the
# machine channel); the former human-readable line moves to STDERR
# (interactive only). §S3: an unresolved classifying field (cycleId) is emitted
# as an EXPLICIT null AND raises a `warnings[]` entry — never silently dropped.

_AXI_MOD = None


def _axi():
    """Lazily load the shared `clients/_crucible_axi.py` envelope module (§S1)
    by file path — like `_toon()`, it sits next to this hyphen-named script and
    is not guaranteed to be on `sys.path` for a plain `import`."""
    global _AXI_MOD
    if _AXI_MOD is None:
        import importlib.util
        axi_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_crucible_axi.py")
        spec = importlib.util.spec_from_file_location(f"{__name__}_axi_shared", axi_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"could not load shared AXI module at {axi_path}")
        _AXI_MOD = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_AXI_MOD)
    return _AXI_MOD


# §S1: the envelope + context builders now live in the shared module; the
# bun-local wrappers keep bun's project_dir-based signatures (resolving the key
# from `.env` first) and DELEGATE, so extraction is byte-identical.
_AXI_UNSET = _axi().AXI_UNSET
# The `--reports` help every running verb carries: the shared per-agent rule,
# resolved under the package.
_REPORTS_HELP = _axi().REPORTS_HELP + " Relative to the package."


def _axi_context(project_dir, agent_id=None, cr=None, cycle_id=_AXI_UNSET):
    """§S1 envelope context: { projectKey, agentId?, cycleId?, wave, cr, track? }.
    Resolves the project_key from `.env`, then delegates to the shared
    `_crucible_axi.axi_context`."""
    return _axi().axi_context(
        _project_key(project_dir), agent_id=agent_id, cr=cr, cycle_id=cycle_id)


def _emit_axi(verb, ok, result_fields, context, warnings, legacy_line=None):
    """Write the §S1 TOON AXI envelope (delegates to the shared module)."""
    return _axi().emit_axi(verb, ok, result_fields, context, warnings, legacy_line)


def _ops():
    """CR-CRU-054 §S2 — this client's own callables, handed to the shared verb
    implementations in `_crucible_axi.py`.

    Built FRESH per call from the module globals so the lifted logic observes a
    test that patches `_post`/`_emit_axi`/`_agent_id` (the fleet's established
    harness idiom) rather than a reference captured at import time."""
    return _axi().ClientOps(
        get=_get, post=_post, patch=_patch,
        emit=_emit_axi, context=_axi_context, agent_id=_agent_id,
        project_key=_project_key, plans_path=_plans_path,
        open_plans=_open_plans, resolve_plan=_resolve_plan_or_emit,
        post_gate=_post_gate, post_milestone=_post_milestone,
        base_url=_base_url)


# §S15 — per-verb next-step command TEMPLATES: every envelope names the sane
# next move (fixed disambiguating flags carried forward, runtime values as
# `<placeholders>`), so the orchestrator never loses the process thread. The
# plan-file/cycle-activate/cycle-done templates are wired inline at their call
# sites (they carry runtime-derived ids); the rest are the fixed next-step
# suggestions below.
_HELP_STEPS = {
    "register": ["test --agent <agentId>"],
    "unregister": ["status"],
    "test": ["cycle-done <id>", "status"],
    "regression": ["cycle-done <id>", "status"],
    "auto-ingest": ["cycle-done <id>", "status"],
    "check": ["lint --agent <agentId>", "test --agent <agentId>"],
    "cycle-add": ["cycle-activate <id>"],
    "checkpoint": ["status"],
    "stop": ["status"],
    "abort": ["status"],
    "status": ["cycle-activate <id>"],
    "cr-close": ["status"],
}


def _emit_ingest_axi(verb, resp, project_dir, agent, help_steps=None,
                     warnings=None, run_id=None, name=None, script=None,
                     ok=None):
    """Emit the envelope of an ingest verb (test/regression/auto-ingest)
    through the shared run emitter, `emit_run_axi`: its `run:` block, `help`
    (the caller's state-derived `help_steps`, else this client's `_HELP_STEPS`
    entry), the answer's `error` and `warnings[]` after the caller's
    `warnings`. The context echoes the cycle the board attached the run to.

    A wrapped run also names the `runId` its ingest closed; `name` is the
    test-name filter the run was narrowed by and `script` the declared suite
    it ran; each is absent when unset. `ok` overrides the envelope's verdict
    (default: the answer's `ok`)."""
    return _axi().emit_run_axi(
        verb, resp,
        _axi_context(project_dir, agent_id=agent,
                     cycle_id=_axi().echoed_cycle_id(resp)),
        _emit_axi, ok=ok,
        help_steps=help_steps or _HELP_STEPS.get(verb, ["status"]),
        warnings=warnings,
        fields={**({"runId": run_id} if run_id else {}),
                **({"name": name} if name is not None else {}),
                **({"script": script} if script else {})},
        coverage=True)


def _agent_id(args):
    """CR-CRU-044 §S5 — the agentId for a fleet event: the identity is
    DECLARED (`--agent`) or the verb FAILS. Delegates to the shared fleet
    resolver so all five clients cannot drift apart again.

    There is no fallback: the old filename-derived default
    (`"bun-crucible"`) fabricated an identity from this script's own
    filename and planted a phantom row on the dashboard agent rail, and
    $WORKFLOW_ROLE is the TRACK LANE (mainline | track-n), not an identity.
    Raises `_crucible_axi.AgentIdentityRequired`, which `main` converts into
    the ok:false hard-stop envelope + a non-zero exit, POSTing nothing."""
    return _axi().require_agent_id(args)


def _post_gate(project_dir, agent_id, gate, context=None, release=None):
    """POST a gate event (CR-CRU-054 §S2 — delegates to the shared builder).
    `release` is the label of the release the gate gates; it rides on to the
    builder untouched and reaches the wire as the event's top-level
    `version`."""
    return _axi().post_gate(_project_key(project_dir), agent_id, gate, _post,
                            context, release)


def _post_milestone(project_dir, agent_id, mtype, label=None, commit=None,
                    context=None, released_at=None, crs=None, packages=None,
                    repair_provenance=False):
    """POST a workflow milestone (CR-CRU-054 §S2 — delegates to the shared
    builder). CR-CRU-080 §S4 — `released_at`/`crs` carry a release's
    provenance through the same builder. CR-CRU-081 §S3 —
    `repair_provenance` carries the opt-in that CORRECTS an already-recorded
    release instead of replaying it. CR-CRU-084 §S1 — `packages` carries the
    artifacts that release delivered."""
    return _axi().post_milestone(_project_key(project_dir), agent_id, mtype,
                                 _post, label=label, commit=commit,
                                 context=context, released_at=released_at,
                                 crs=crs, packages=packages,
                                 repair_provenance=repair_provenance)


# §S8 (CR-CRU-030): gate-run is the AXI streaming standard; gate-report is
# discouraged. EVERY gate-report invocation emits this warning — in the §S1
# envelope's warnings[] AND on stderr — regardless of the POST outcome (the
# discouragement is a property of using gate-report at all).
def cmd_gate_report(args):
    """§S8 — report a single already-run gate (flags path), always raising the
    prefer-gate-run discouragement. CR-CRU-054 §S2 — delegates to the shared
    implementation."""
    return _axi().cmd_gate_report(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_gate_run(args):
    """§S8 — axi PROXY wrapper around `no-mistakes axi run`. CR-CRU-054 §S2 —
    delegates to the shared implementation; tool discovery stays HERE (this
    module's own `shutil`) so each client's harness keeps its patch seam."""
    return _axi().cmd_gate_run(
        args, _resolve_project_dir(args.project_dir), shutil.which("no-mistakes"), _ops())


def cmd_gate_respond(args):
    """§S1 — axi PROXY wrapper around `no-mistakes axi respond`: delegates to
    the shared implementation, which records the decision and drives the run
    through the runner `gate-run` uses; tool discovery stays HERE (this
    module's own `shutil`) so each client's harness keeps its patch seam."""
    return _axi().cmd_gate_respond(
        args, _resolve_project_dir(args.project_dir), shutil.which("no-mistakes"), _ops())

def cmd_milestone(args):
    """POST a workflow milestone. §S4b — CR-CRU-054 §S2b delegator to the shared
    implementation, which writes the legacy line to STDERR so it can never
    corrupt the §S1 envelope stream (DN §4 finding #1)."""
    return _axi().cmd_milestone(args, _resolve_project_dir(args.project_dir), _ops())


def _add_project_dir_arg(p):
    p.add_argument("--project-dir",
                   help="Override project root (default: $BUN_CRUCIBLE_PROJECT_DIR, else the "
                        "git repo of CWD). The .env at the root must contain CRUCIBLE_PROJECT_KEY.")


def _add_workflow_agent_arg(p, extra=""):
    """CR-CRU-056 §S2b — the shared `--agent` flag for workflow verbs: every
    mutating workflow verb posts as a LIVE registered caller (`agentId` on the
    wire) and hard-stops client-side when the identity is undeclared."""
    p.add_argument(
        "--agent",
        help="Registered agent id — REQUIRED (§S2b): every workflow verb posts as a "
             "live registered caller; the identity is declared or the verb fails, "
             "with no fallback. An unregistered id is refused by the server (409)."
             + extra,
    )


def _add_package_dir_arg(p):
    p.add_argument("--package-dir",
                   help="Bun package dir / test cwd (default: $BUN_CRUCIBLE_PACKAGE_DIR, else "
                        "the project's `[bun] package_dir` in crucible.toml, else the "
                        "project root). A relative value resolves against the project root.")


def _add_bun_arg(p):
    p.add_argument("--bun", help="bun binary (default: $BUN_CRUCIBLE_BUN, else `bun`).")


def _add_reports_arg(p):
    p.add_argument("--reports", help=_REPORTS_HELP)


def _add_log_arg(p):
    p.add_argument("--log", help="Write the FULL run output (combined stdout+stderr) to this path "
                                 "in addition to streaming it.")


def _add_no_lifecycle_arg(p):
    """CR-CRU-017 §S4 — the run-lifecycle opt-out on a RUN verb. Default off:
    a run wraps itself (run-start before the tool, ingest closing it) so the
    board learns the real wall-clock span. Set the flag — or
    $BUN_CRUCIBLE_NO_LIFECYCLE — for the unchanged single-shot ingest."""
    p.add_argument("--no-lifecycle", action="store_true",
                   help="Do NOT wrap the run in the run lifecycle: skip "
                        "POST /api/v2/runs/start and send no runId, so the ingest is "
                        "the single-shot event it was before the lifecycle existed "
                        "(env twin: $BUN_CRUCIBLE_NO_LIFECYCLE=1).")


def _add_gate_cycle_arg(p):
    """CR-CRU-056 — bind `--cycle` on a GATED verb (CR-CRU-054 §S2 — delegates
    to the shared binding so all five clients document it identically)."""
    return _axi().add_gate_cycle_arg(p)


def _add_run_release_arg(p):
    """§S1 — `--release` on a test-run verb, beside `--cycle` (delegates to the
    shared declaration so all five clients document it identically)."""
    return _axi().add_run_release_arg(p)


def _add_regression_tier_args(p):
    """CR-CRU-111 §S1/AC5 — `regression`'s OWN flags. The verb pre-dates the
    shared tier registration and keeps every flag it had; the registrar
    supplies the name, the help and the tier binding, this supplies the rest."""
    p.add_argument("--agent", required=True, help="Agent id (typically the orchestrator)")
    _axi().add_regression_coverage_arg(p, "lcov")


# CR-CRU-111 §S3/AC6a — WHERE this stack declares a tier, in one line, carried
# by every refusal the shared registrar builds here. `bun test` splits no tiers
# of its own (it has no tier notion at all), so every cell but `regression` is
# a DECLARED cell and the only surface that can carry the declaration is the
# package manifest's script table — which is also where this project's other
# run targets already live.
def _add_declared_tier_args(p):
    """§S6 ruling 4 — a DECLARED cell's flag surface: the one its test-running
    sibling (`regression`) already takes, so the instruction a refusal gives
    can actually be typed (AC14b). `--agent` is accepted here and NOT required
    as it is on `regression`: a cell with no declaration must reach the §S3
    refusal, and argparse's usage error is not a refusal."""
    p.add_argument("--agent", help="If set, ingest the declared run's junit result")
    p.add_argument("--coverage", action="store_true",
                   help="Run with bun lcov coverage; the lcov report is filed with the run's results")
    _add_gate_cycle_arg(p)
    _add_run_release_arg(p)
    _add_reports_arg(p)
    _add_bun_arg(p)
    _add_package_dir_arg(p)
    _add_log_arg(p)
    _add_no_lifecycle_arg(p)
    p.add_argument("passthrough", nargs=argparse.REMAINDER,
                   action=_AfterDashDash, metavar="-- ARGS",
                   help="Everything after `--` is passed verbatim to the declared "
                        "target (`bun run <target> -- ARGS`).")


class _AfterDashDash(argparse.Action):
    """A declared tier verb's passthrough: only what follows a bare `--`, with
    that `--` dropped. A stray positional NOT behind `--` stays the usage error
    it always was, so nothing reaches the target that was not asked to."""

    def __call__(self, parser, namespace, values, option_string=None):
        values = list(values or [])
        if values and values[0] != "--":
            parser.error(f"unrecognized arguments: {' '.join(values)}")
        setattr(namespace, self.dest, values[1:])


def _package_manifest(package_dir):
    """The `package.json` a bun package declares itself in, read in ONE place —
    the script table (§S6 / CR-CRU-112 §S1) and the report-path declaration
    beside it (CR-CRU-133 §S2) are two readings of the same file, and a second
    reader is a second answer about what the project declared."""
    manifest = os.path.join(package_dir, "package.json")
    try:
        with open(manifest, encoding="utf-8") as handle:
            return json.load(handle) or {}
    except OSError:
        return {}
    except ValueError as error:
        print(f"[crucible] WARN: {manifest} is not readable JSON ({error}) — "
              f"no declared tier target can be read from it", file=sys.stderr)
        return {}


def _package_scripts(args):
    """The `package.json` script table — bun's declaration surface, read in ONE
    place for both the by-name lookup (§S6) and the enumeration a gate composes
    over (CR-CRU-112 §S1), so the two cannot disagree about what is declared."""
    project_dir = _resolve_project_dir(args.project_dir)
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    return _package_manifest(package_dir).get("scripts") or {}


def _read_declared_script(args, target):
    """§S6, bun's READ — the `package.json` script table, which is where this
    project's other run targets already live. Returns the script NAME when the
    manifest declares it, so what is run is the declaration and never a body
    this client re-parsed."""
    return target if _package_scripts(args).get(target) else None


def _read_declared_suites(args, surface):
    """CR-CRU-112 §S1, bun's ENUMERATION — every target this project declares
    in that same script table, each with the COMMAND it was declared with.

    The template's own head (`test:`) is what marks a script as a declared test
    target, so the set is the PROJECT's and never a list this client keeps: a
    `test:client` that names no tier is a declared suite exactly as `test:unit`
    is. The command rides along because it is what names the STACK that owns
    the target (`_crucible_axi.declaring_stack`) — the only place a script
    table can state ownership without inventing the second format §S1 forbids.
    Reading it decides WHO owns the target and never what to run: an own-stack
    target is still run by NAME (`bun run <target>`)."""
    head = surface.target.split("<tier>")[0]
    entries = _targets_table(args)
    return tuple((name, body, _entry_framework(entries.get(name)))
                 for name, body in _package_scripts(args).items()
                 if name.startswith(head))


def _targets_table(args):
    """The package's `crucible.targets` table, `{}` when it declares none."""
    project_dir = _resolve_project_dir(args.project_dir)
    package_dir = _resolve_package_dir(args.package_dir, project_dir)
    crucible = _package_manifest(package_dir).get("crucible")
    targets = crucible.get("targets") if isinstance(crucible, dict) else None
    return targets if isinstance(targets, dict) else {}


def _entry_framework(entry):
    """The framework a table entry names; `bun-test` for a script with no
    entry. The `test` marker is not read here: `test`, `regression` and the
    gate read it through `_marked_test_script`."""
    if isinstance(entry, dict) and entry.get("framework") is not None:
        return entry.get("framework")
    return DEFAULT_FRAMEWORK


def _off_template_target(args, surface):
    """The first non-`bun-test` table entry whose key is not a script the
    gate enumerates, or None: the gate could not see it, so it refuses it.
    The gate enumerates `scripts`, so a key that is not `test:`-prefixed, and
    a `test:` key with no script of that name, are both unseen. The entry
    marked `"test": true` is the gate's whole-suite run, so it is exempt."""
    head = surface.target.split("<tier>")[0]
    scripts = _package_scripts(args)
    for key, entry in _targets_table(args).items():
        if isinstance(entry, dict) and entry.get(TEST_MARKER) is True:
            continue
        if (_entry_framework(entry) != DEFAULT_FRAMEWORK
                and not (key.startswith(head) and key in scripts)):
            return key
    return None


def _run_declared_script(args, tier, script):
    """§S6, bun's RUN — the declared script, by name, ingested under the tier
    of the VERB that asked for it, with whatever was typed after `--`."""
    return cmd_regression(args, verb=tier, tier=tier, script=script,
                          passthrough=getattr(args, "passthrough", None) or ())


_TIER_DECLARATION_SURFACE = _axi().DeclaredTierSurface(
    target="test:<tier>",
    names='a `package.json` script for it (e.g. "<target>": "bun test <paths>")',
    read=_read_declared_script,
    run=_run_declared_script,
    add_args=(_add_declared_tier_args,),
    suites=_read_declared_suites,
)


# §S14 — content-first: the one-line tool purpose printed by a bare invocation
# (the no-arg live dashboard), alongside the ~-abbreviated executable path.
_DASHBOARD_PURPOSE_LINE = (
    "bun-crucible.py -- Bun/TypeScript Crucible CLI "
    "(agent lifecycle, test/ingest, plan/cycle verbs)."
)


def _abbrev_home(path):
    """Render an absolute path with `~` for the home dir (§S14) — CR-CRU-054 §S2
    delegator to `_crucible_axi.abbrev_home`."""
    return _axi().abbrev_home(path)


def cmd_dashboard():
    """§S14 — a bare invocation (no args) returns the LIVE board: the §S6
    `status` dashboard envelope on stdout (the machine channel), plus a one-line
    tool purpose and the ~-abbreviated executable path on stderr (interactive) —
    NOT argparse's required-subcommand usage error."""
    print(_DASHBOARD_PURPOSE_LINE, file=sys.stderr)
    print(_abbrev_home(os.path.abspath(__file__)), file=sys.stderr)
    return cmd_status(_axi().status_namespace())


# CR-CRU-097 §S2/AC2 — the ROOT help's description, and deliberately NOT
# `__doc__`. The module docstring is this client's design record: it cites the
# CRs that shaped it, and argparse printed all of it to every user of every
# project. The docstring stays exactly as it is (AC8 — provenance intact);
# what the CLI RENDERS states the tool's behaviour and names no backlog.
_CLI_DESCRIPTION = (
    "Bun + TypeScript Crucible CLI — one entry point for the orchestrator and for the\n"
    "RED/GREEN/FIX/VERIFY agent lifecycle, and for running TypeScript test targets\n"
    "(`bun test` → JUnit XML, optional lcov coverage) with the result ingested to\n"
    "Crucible.\n"
    "\n"
    "Tool-specific (bun test / JUnit-XML / lcov / tsc), never project-specific: the\n"
    "project path, the bun package dir and the bun binary are all parameterizable.\n"
    "\n"
    "A tier verb this client has no run of its own for runs the `test:<tier>` script\n"
    "the project declares in package.json, by name. Each script's record is declared\n"
    "beside it, in its `crucible.targets` entry: its `framework`, and either `junit`\n"
    "(`flag`, the default: `bun test`'s own report flags are appended; or `env:<VAR>`,\n"
    "the variable the script's own runner reads the path from, so nothing is appended\n"
    "that the runner never agreed to accept) or `stream` (the event stream the shipped\n"
    "reporters write). Every report is decoded by the board; this client parses none.\n"
    "\n"
    "Run `<verb> --help` for a verb's own flags.\n"
    "\n" + _axi().BOARD_CONFIGURATION_HELP
)


def main():
    p = _axi().UsageParser(prog="bun-crucible", description=_CLI_DESCRIPTION,
                           formatter_class=argparse.RawDescriptionHelpFormatter)
    # §S14 — subcommand is OPTIONAL: a bare invocation falls through to the
    # no-arg live dashboard (below), never argparse's required-subcommand error.
    sub = p.add_subparsers(dest="cmd", required=False)

    r = sub.add_parser("register",
                       help="Register / heartbeat an agent. TDD roles must bind a "
                            "cycle with --cycle.")
    # CR-CRU-054 §S2b (DN §4 finding #3) — NOT argparse-required: the §S5
    # runtime hard stop owns the refusal so it arrives as a structured envelope.
    r.add_argument("--agent",
                   help="Agent id — a free-form identifier. REQUIRED, but enforced at "
                        "RUNTIME by the §S5 hard stop so a missing "
                        "id yields the ok:false AXI envelope, not a bare argparse "
                        "usage error. "
                                                "Agent id — a free-form identifier. The role is declared by "
                        "--role and is never inferred from the agentId's shape; any "
                        "`CR-<PROJ>-NNN-<cycle>-<ROLE>` convention is a naming habit only.")
    # CR-CRU-044 §S3 — role is first-class DATA: --role is REQUIRED and
    # enum-constrained (this supersedes CR-CRU-008 §S2's `default="report"`
    # ergonomics; pass `--role report` for a non-TDD registration).
    r.add_argument("--role", required=True,
                   choices=["RED", "GREEN", "FIX", "VERIFY", "ORCHESTRATOR", "report"],
                   help="Declared role — the ONLY role channel. Use `report` for a "
                        "registration that is not exercising a TDD role.")
    # CR-CRU-056 §S1/§S2 — cycle binding. Optional at the CLI; the SERVER
    # enforces the per-role requirement.
    r.add_argument("--cycle", type=int,
                   help="Cycle id to BIND this agent to (an ACTIVE cycle of an OPEN "
                        "plan). TDD roles (RED/GREEN/FIX/VERIFY) MUST bind — the "
                        "server refuses an unbound TDD registration (409). "
                        "ORCHESTRATOR/report may register unbound. A bound agent's "
                        "ingests are server-stamped with this cycle.")
    r.add_argument("--display-name", help="Human-readable name (default: the agentId)")
    r.add_argument("--source", default="claude-md",
                   choices=["claude-md", "package-json", "git-repo", "manual"],
                   help="Identity discovery source per agent-protocol (default: claude-md)")
    r.add_argument("--message", help="Optional status message")
    _add_project_dir_arg(r)
    r.set_defaults(func=cmd_register)

    u = sub.add_parser("unregister", help="Unregister an agent")
    # CR-CRU-054 §S2b — the same runtime hard stop `register` uses: --agent is
    # NOT argparse-required, so the refusal arrives as the §S5 structured
    # envelope. Lineage lives here rather than in the help line, which every
    # project's users read (CR-CRU-097 §S2/AC2).
    u.add_argument("--agent",
                   help="Agent id — REQUIRED, but enforced at RUNTIME by the §S5 "
                        "hard stop so a missing id yields "
                        "the ok:false AXI envelope, not a bare argparse "
                        "usage error.")
    _add_project_dir_arg(u)
    u.set_defaults(func=cmd_unregister)

    t = sub.add_parser(
        "test", help=("Targeted/whole-suite `bun test`, or the declared script: "
                      "the `crucible.targets` entry marked `\"test\": true` → junit → ingest."),
        description="Run a targeted test (file/path, optionally filtered by --name) or "
                    "the whole suite, then ingest the junit result. A project whose "
                    "`crucible.targets` table in package.json marks one entry "
                    "`\"test\": true` runs `test` through that script (`bun run "
                    "<script>`, with the files and the --name filter passed on); "
                    "without it the run is `bun test`. For `bun test` the --tests "
                    "entries are paths relative to the package directory, and "
                    "the run is refused when an entry is missing or names a file "
                    "that is not a test; a declared script receives the entries "
                    "unchanged, as its runner's filters.")
    t.add_argument("--tests", nargs="+",
                   help="Test file/path target(s) (e.g. src/example.test.ts). Omit "
                        "for all. For `bun test`: paths relative to the package "
                        "directory; a missing entry or a file that is not a test "
                        "is refused. A declared script receives them unchanged, "
                        "as its runner's filters.")
    t.add_argument("--name", metavar="PATTERN",
                   help="Run only the tests whose name matches this regular "
                        "expression (passed unchanged as `-t PATTERN`, or as "
                        "`--grep PATTERN` to a playwright or playwright-bdd "
                        "entry).")
    t.add_argument("--agent", help="If set, ingest the junit result after the run")
    _add_gate_cycle_arg(t)
    _add_run_release_arg(t)
    _add_reports_arg(t)
    _add_bun_arg(t)
    _add_package_dir_arg(t)
    _add_project_dir_arg(t)
    _add_log_arg(t)
    _add_no_lifecycle_arg(t)
    _axi().add_hermetic_arg(t)
    t.set_defaults(func=cmd_test)

    # ── CR-CRU-111 §S1 — the SIX tier verbs, from the fleet's own registrar ─
    #
    # `regression` migrates onto it and keeps its handler, its flags and its
    # behaviour; `bun test` splits no tiers of its own, so the other five
    # cells answer their help and refuse until this project declares a target
    # for them. A `dict(...)` rather than a `{...}` literal, deliberately: the
    # six values live in ONE place (the shared module's mirror) and a client
    # dict keyed by tier NAMES would be the second copy that is forbidden.
    tier_verb = _axi().TierVerb
    _axi().add_tier_verbs(
        sub,
        # pi-lens-ignore: C408 — the keyword form keeps the tier names out of a string-keyed literal, so the shared module holds the one copy of the tier vocabulary
        dict(regression=tier_verb(  # noqa: C408
            cmd_regression,
            "Runs the entry marked `\"test\": true` when one is marked, else "
            "the full-suite `bun test`, and ingests it; --coverage adds "
            "lcov (a `bun-test` flag run's: an entry with `junit: flag`, or "
            "no entry).",
            (_add_regression_tier_args, _add_gate_cycle_arg,
             _add_run_release_arg, _add_reports_arg, _add_bun_arg,
             _add_package_dir_arg, _add_log_arg, _add_no_lifecycle_arg))),
        declares=_TIER_DECLARATION_SURFACE,
        add_args=(_add_project_dir_arg,))

    a = sub.add_parser("auto-ingest", help="Ingest an already-produced junit file.")
    a.add_argument("--agent", required=True,
                   help="Agent id to ingest under — REQUIRED. A free-form identifier that "
                        "must already be registered (`register --agent <id> --role <role>`); "
                        "a cycle-bound agent's ingests are server-stamped with its registered "
                        "cycle.")
    _add_reports_arg(a)
    _axi().add_filing_cycle_arg(a)
    _add_package_dir_arg(a)
    _add_project_dir_arg(a)
    a.set_defaults(func=cmd_auto_ingest)

    c = sub.add_parser("check", help="`tsc --noEmit` typecheck gate; ingest errors on failure.")
    c.add_argument("--agent", help="If set, ingest type errors on failure")
    _axi().add_filing_cycle_arg(c)
    _add_bun_arg(c)
    _add_package_dir_arg(c)
    _add_project_dir_arg(c)
    c.set_defaults(func=cmd_check)
    _axi().add_lint_verb(sub, cmd_lint,
                         add_args=(_add_package_dir_arg, _add_project_dir_arg))

    stages, stages_description = _axi().gate_stages_help(
        check="tsc check", tests=_axi().GATE_TESTS_WHOLE_SUITE,
        regression="regression WITH coverage",
        notes="Lint and unit-check run in the package directory, where check "
              "runs. The whole-suite regression is skipped when every declared "
              "bun suite runs under a framework of its own and none is marked "
              "the whole-suite run. --skip-check skips the check stage only, "
              "never lint.")
    pmg = sub.add_parser("pre-merge-gate",
                         help=f"ORCHESTRATOR pre-merge: {stages}. Coverage is "
                              "measured for a `bun-test` flag whole-suite run "
                              "(regression --coverage measures it too); a marked "
                              "whole-suite run of another framework, or any other marked "
                              "run bun's coverage flags do not reach, carries a "
                              "`coverage-not-measured` warning instead.",
                         description=stages_description)
    pmg.add_argument("--agent", required=True, help="Agent id (typically the orchestrator)")
    pmg.add_argument("--skip-check", action="store_true", help="Bypass the fail-fast tsc check")
    _axi().add_skip_lint_arg(pmg)
    _axi().add_skip_unit_check_arg(pmg)
    _add_gate_cycle_arg(pmg)
    _add_run_release_arg(pmg)
    _axi().add_gate_suites_arg(pmg)
    _add_reports_arg(pmg)
    _add_bun_arg(pmg)
    _add_package_dir_arg(pmg)
    _add_project_dir_arg(pmg)
    _add_log_arg(pmg)
    _add_no_lifecycle_arg(pmg)
    _axi().add_hermetic_arg(pmg)
    pmg.set_defaults(func=cmd_pre_merge_gate)
    _axi().add_scope_verb(sub, cmd_scope,
                          add_args=(_add_project_dir_arg, _add_package_dir_arg))

    pf = sub.add_parser("plan-file",
                        help="File a cycle plan; prints the ASSIGNED numeric cycle ids. "
                             "Requires --agent <registered id> (§S2b).")
    pf.add_argument("--cr", required=True,
                    help="CR id — caller-owned free text, e.g. CR-<PROJECT>-<n>.")
    pf.add_argument("--title", help="Optional plan title.")
    pf.add_argument("--cycle", action="append",
                    help="One cycle label, never split; repeat --cycle per cycle.")
    _axi().add_plan_file_cycle_kind_arg(pf)
    pf.add_argument(
        "--cycles",
        help='Legacy comma-split form, REFUSED for filing: a filed '
             'cycle declares its kind, so repeat --cycle with its own '
             '--cycle-kind instead.')
    _add_workflow_agent_arg(
        pf, extra=" The registered id is also stored as the plan's orchestrator "
                  "(the free-text --orchestrator label is retired).")
    pf.add_argument("--wave",
                    help="Wave number (§S3). Resolution: --wave > $WORKFLOW_WAVE; "
                         "neither -> filed wave-less (no hard block).")
    _axi().add_plan_file_release_arg(pf)
    _add_project_dir_arg(pf)
    pf.set_defaults(func=cmd_plan_file)

    pb = sub.add_parser("plan-backfill",
                        help="Backfill a plan's wave (PATCH wave-only; open OR closed). "
                             "Requires --agent <registered id> (§S2b).")
    pb.add_argument("--wave", required=True, help="Wave number to assign.")
    pb.add_argument("--cr", help="Disambiguate when multiple plans exist.")
    _add_workflow_agent_arg(pb)
    _add_project_dir_arg(pb)
    pb.set_defaults(func=cmd_plan_backfill)

    ca = sub.add_parser("cycle-activate",
                        help="Transition a plan cycle to active. "
                             "Requires --agent <registered id> (§S2b).")
    ca.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
    _add_workflow_agent_arg(ca)
    _add_project_dir_arg(ca)
    ca.set_defaults(func=cmd_cycle_activate)

    cdn = sub.add_parser("cycle-done",
                         help="Transition an ACTIVE plan cycle to done. "
                              "Requires --agent <registered id> (§S2b).")
    cdn.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
    _add_workflow_agent_arg(cdn)
    _add_project_dir_arg(cdn)
    cdn.set_defaults(func=cmd_cycle_done)

    # S2 -- the shared registrar builds the subparser once.
    _axi().add_cycle_skip_verb(sub, cmd_cycle_skip,
                               add_args=(_add_workflow_agent_arg, _add_project_dir_arg))

    cc = sub.add_parser("cr-close",
                        help="Close the single OPEN plan (PATCH status=closed + merge.commit). "
                             "Requires --agent <registered id> (§S2b).")
    cc.add_argument("--commit", required=True, help="Merge commit sha.")
    cc.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_cr_close_gate_arg(cc)
    _add_workflow_agent_arg(
        cc, extra=" The same id posts the closing cr-merged milestone (§S5).")
    _add_project_dir_arg(cc)
    cc.set_defaults(func=cmd_cr_close)

    # ── CR-CRU-030 §S4/§S7 — append-cycle + CR-024 workflow verbs ──
    cad = sub.add_parser("cycle-add",
                         help="Append a cycle to a plan (POST …/plans/<id>/cycles); "
                              "prints the ASSIGNED numeric id. "
                              "Requires --agent <registered id> (§S2b).")
    cad.add_argument("label", help="Label for the new cycle.")
    cad.add_argument("--cr", help="Disambiguate when multiple plans exist.")
    _axi().add_cycle_add_target_args(cad)
    _add_workflow_agent_arg(cad)
    _add_project_dir_arg(cad)
    cad.set_defaults(func=cmd_cycle_add)

    cp = sub.add_parser("checkpoint",
                        help="Checkpoint the resolved OPEN plan (POST …/plans/<id>/checkpoint). "
                             "Requires --agent <registered id> (§S2b).")
    cp.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _add_workflow_agent_arg(cp)
    _add_project_dir_arg(cp)
    cp.set_defaults(func=cmd_checkpoint)

    st = sub.add_parser("stop",
                        help="Stop the project — checkpoint every open plan "
                             "(POST …/projects/<key>/stop). "
                             "Requires --agent <registered id> (§S2b).")
    _add_workflow_agent_arg(st)
    _add_project_dir_arg(st)
    st.set_defaults(func=cmd_stop)

    ab = sub.add_parser("abort",
                        help="Abort the resolved OPEN plan (POST …/plans/<id>/abort). "
                             "Requires --user-approved to pass the server's 409 gate "
                             "and --agent <registered id> (§S2b).")
    ab.add_argument("--user-approved", action="store_true",
                    help="Map to body userApproved:true (the server refuses without it).")
    ab.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_change_record_args(ab)  # S2b: abort is recorded
    _add_workflow_agent_arg(ab)
    _add_project_dir_arg(ab)
    ab.set_defaults(func=cmd_abort)

    # ── CR-CRU-030 §S6 — the plan/status READ verb (alias `plans`, no --agent) ──
    for _name in ("status", "plans"):
        sv = sub.add_parser(_name, help=_axi().STATUS_HELP)
        sv.add_argument("--fields",
                        help="Comma-separated EXTRA columns to add to the minimal "
                             "cr,wave,status,activeCycleId set (§S10), e.g. "
                             "activeCycleLabel,mergeCommit.")
        _add_project_dir_arg(sv)
        _axi().add_status_format_arg(sv)
        sv.set_defaults(func=cmd_status)

    # ── CR-CRU-081 §S2 — the landing-record READ verb (no --agent) ──
    qv = sub.add_parser("queue", help=_axi().QUEUE_HELP)
    _add_project_dir_arg(qv)
    _axi().add_queue_view_args(qv)
    qv.set_defaults(func=cmd_queue)

    # §S9 — the closed plans' landing commits READ verb (no --agent)
    lv = sub.add_parser("landings", help=_axi().LANDINGS_HELP)
    _add_project_dir_arg(lv)
    _axi().add_status_format_arg(lv)
    lv.set_defaults(func=cmd_landings)

    # §S4 — a project's release history READ verb (no --agent)
    hv = sub.add_parser("history", help=_axi().HISTORY_HELP)
    _add_project_dir_arg(hv)
    _axi().add_history_args(hv)
    hv.set_defaults(func=cmd_history)

    # §S4 — the project metadata map: read, or write with --set/--unset
    pmv = sub.add_parser("project-meta", help=_axi().PROJECT_META_HELP)
    _axi().add_project_meta_args(pmv)
    pmv.add_argument("--agent", help=_axi().PROJECT_META_AGENT_HELP)
    _add_project_dir_arg(pmv)
    pmv.set_defaults(func=cmd_project_meta)

    # An agent's session: its start, state, spend and end.
    _axi().add_session_verbs(sub, cmd_session, _add_project_dir_arg)

    # A project registers itself on the board, under its own required root.
    pcv = sub.add_parser("project-create",
                         help="Create this project on the board, or find it, by its "
                              "token; print its key (`--write-env` writes it to .env).")
    _axi().add_project_create_args(pcv)
    pcv.set_defaults(func=cmd_project_create)

    # ── CR-CRU-091 §S3 — roadmap registration (ORCHESTRATOR only). The five
    # subparsers are built by the SHARED registrar so the five clients cannot
    # drift into five different flag surfaces for one verb.
    _axi().add_roadmap_verbs(
        sub,
        {"release-propose": cmd_release_propose, "cr-plan": cmd_cr_plan,
          "wave-sequence": cmd_wave_sequence, "cr-supersede": cmd_cr_supersede,
          "cr-void": cmd_cr_void},
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))

    # ── CR-CRU-106 §S1 — the DEPENDENCY axis, its own verb and its own
    # registrar (`add_roadmap_verbs`' contract is CR-CRU-091's frozen five).
    _axi().add_cr_depends_verb(
        sub, cmd_cr_depends,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    # The stray-release-record removal verb, built by its module's shared
    # registrar.
    _axi().add_release_remove_verb(
        sub, cmd_release_remove,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    _axi().add_release_start_verb(
        sub, cmd_release_start,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))
    _axi().add_release_gate_verb(
        sub, cmd_release_gate,
        add_args=(_add_workflow_agent_arg, _add_project_dir_arg))

    # ── CR-CRU-092 §S6 — the roadmap READ verb. Its subparser is built by the
    # SHARED registrar for the same reason; only `--project-dir` is this
    # client's own. No --agent: `next` is read-only (§S4).
    _axi().add_next_verb(sub, cmd_next, add_args=(_add_project_dir_arg,))

    # The stored-run READ verbs, built by the shared registrar; only this
    # client's project-dir argument is its own. No --agent: both are read-only.
    _axi().add_run_read_verbs(sub, {"runs": cmd_runs, "run": cmd_run},
                              add_args=(_add_project_dir_arg,))
    # The indices READ verb, built by its module's shared registrar.
    _axi().add_activity_verb(sub, cmd_activity, add_args=(_add_project_dir_arg,))
    # The release-notes READ verb, built by its module's shared registrar.
    _axi().add_release_notes_verb(sub, {"release-notes": cmd_release_notes},
                                  add_args=(_add_project_dir_arg,))

    # ── CR-CRU-013 §S5 — fleet gate / milestone verbs ──
    gr = sub.add_parser("gate-run",
                        help="axi PROXY: run `no-mistakes axi run`, post throttled interim "
                             "+ final gates, relay the axi detail to the caller.")
    gr.add_argument("--intent", required=True, help="The intent/goal passed down to `axi run`.")
    gr.add_argument("--agent", help="Agent id for the gate events — REQUIRED (§S5): the "
                          "identity is declared or the verb fails; there is "
                          "no fallback.")
    gr.add_argument("--skip", help="Pipeline steps to skip, forwarded VERBATIM to "
                          "`no-mistakes axi run --skip` (pure passthrough — the "
                          "client never validates or rewrites the value). Exists "
                          "because no-mistakes' `ci` step is PR-based, and a "
                          "git-flow project that merges directly has no PR for it "
                          "to watch — skipping nothing, the gate blocks until "
                          "ci_timeout. Omitted, the project's declared "
                          "`[gate] skip` (crucible.toml) applies; a value "
                          "REPLACES it, and --skip \"\" skips nothing.")
    _axi().add_gate_release_arg(gr)
    _add_project_dir_arg(gr)
    gr.set_defaults(func=cmd_gate_run)

    # §S1 — the gate DECISION verb, through the shared registrar so five
    # clients cannot fork its flag surface; it drives the run through the
    # same runner as gate-run.
    _axi().add_gate_respond_verb(sub, cmd_gate_respond,
                                 add_args=(_add_workflow_agent_arg, _add_project_dir_arg))

    grp = sub.add_parser("gate-report",
                         help="Report a single already-run gate → POST /api/v2/gates.")
    grp.add_argument("--outcome", required=True,
                     help="Gate outcome (checks-passed|passed|failed|cancelled).")
    grp.add_argument("--commit", help="The pushed commit sha (gate.push.commit).")
    grp.add_argument("--steps", help='Comma-separated "name:status" step results.')
    grp.add_argument("--intent", help="Gate intent (default: derived from --outcome).")
    grp.add_argument("--agent", help="Agent id — REQUIRED (§S5): the identity is declared or "
                         "the verb fails; there is no fallback.")
    grp.add_argument("--full", action="store_true",
                     help="Emit large text fields (e.g. a server error detail) untruncated (§S11).")
    _axi().add_gate_release_arg(grp)
    _add_project_dir_arg(grp)
    grp.set_defaults(func=cmd_gate_report)

    ms = sub.add_parser("milestone", help="POST a workflow milestone → /api/v2/milestones.")
    ms.add_argument("--type", required=True,
                    help="Milestone type. The vocabulary is this project's own, not this "
                         "CLI's: PATCH /api/v2/projects/<key> {milestoneTypes: [...]} "
                         "declares it, GET /api/v2/projects reads back what this project "
                         "declared, and a refused milestone names the live accepted set "
                         "back to you.")
    ms.add_argument("--label", help="Human-readable milestone label.")
    ms.add_argument("--cr", help="CR id (rides context.cr).")
    ms.add_argument("--commit", help=_axi().MILESTONE_COMMIT_HELP)
    # CR-CRU-080 §S4 — a release's provenance, computed by the ceremony (the
    # only actor standing in the repo with git in reach).
    ms.add_argument("--released-at", dest="released_at", type=int,
                    help="Release SHIP date: the tag's own commit date in epoch "
                         "SECONDS (`git log -1 --format=%%ct <tag>`), which is "
                         "when the release shipped rather than when it was "
                         "recorded (§S4).")
    ms.add_argument("--crs",
                    help="Optional cross-check: comma-separated CR ids the "
                         "ceremony found in the tag range. The board derives "
                         "the release's CRs itself and never stores this list; "
                         "a difference is answered with a crs-differ warning.")
    # CR-CRU-084 §S1 — WHAT the release delivered, declared by the ceremony:
    # Crucible never verifies a publish, so the pair is a DECLARATION (§S1
    # Non-goals). Absent means "this ceremony said nothing" and the key never
    # reaches the wire; on a RECORDING, `--packages ""` means "this release
    # delivered none", which is a different and recordable fact (§S3/AC4). On
    # `--repair-provenance` the empty value writes NOTHING instead: an empty
    # derivation never overwrites a stored set, and a repair left with nothing
    # to write is REFUSED (CR-CRU-086 §S2).
    ms.add_argument("--packages",
                    help="Comma-separated `registry:name:version` entries the "
                         "release DELIVERED, e.g. `pypi:crucible-axi:0.4.0,"
                         "npm:@anthill-tec/crucible-server:0.4.0`. Pass an "
                         "empty string to record that it delivered none "
                         "(§S1/§S3) — on a recording only: with "
                         "--repair-provenance an empty value writes nothing "
                         "(it never overwrites a stored set) and the repair is "
                         "REFUSED.")
    # CR-CRU-081 §S3 — the OPT-IN correction path: without this flag a
    # re-post of an already-recorded release is the server's dedup replay
    # (CR-CRU-080 §S3), which is what keeps an ordinary run unable to
    # rewrite release history by accident.
    ms.add_argument("--repair-provenance", dest="repair_provenance",
                    action="store_true",
                    help="RE-DERIVE a recorded release's provenance from this "
                         "post's --released-at/--packages instead of replaying it. "
                         "Opt-in and non-default. The repair names the release "
                         "it corrects by --commit <sha>, and changes only that "
                         "record's provenance: its version, commit and row are "
                         "kept. A repair matching no recorded release (no "
                         "--commit, or one the label does not hold) is refused "
                         "with nothing written.")
    ms.add_argument("--agent", help="Agent id — REQUIRED (§S5): the identity is declared or "
                         "the verb fails; there is no fallback.")
    _add_project_dir_arg(ms)
    ms.set_defaults(func=cmd_milestone)

    args = p.parse_args()
    # §S14 — no subcommand: run the no-arg live dashboard, not argparse usage.
    if getattr(args, "func", None) is None:
        sys.exit(_axi().run_dashboard(
            cmd_dashboard,
            lambda a: _project_key(_resolve_project_dir(getattr(a, "project_dir", None)))))
    # CR-CRU-044 §S5 — dispatch through the shared `run_verb`, which turns an
    # UNDECLARED agent identity into the ok:false hard-stop envelope + a
    # non-zero exit (POSTing nothing) instead of an unhandled traceback.
    # `project-create` reads no key of its own: its hard stop or escaped
    # failure carries an empty context.
    project_key_fn = (None if args.cmd == _axi().PROJECT_CREATE_VERB else
                      lambda a: _project_key(_resolve_project_dir(getattr(a, "project_dir", None))))
    try:
        code = _axi().run_verb(
            args.func, args, project_key_fn,
            ops_fn=_ops,
            project_dir_fn=lambda a: _resolve_project_dir(getattr(a, "project_dir", None)))
    except PackageDirRefused as refusal:
        code = _emit_package_dir_refused(args, refusal)
    sys.exit(code)


def _emit_package_dir_refused(args, refusal):
    """The `ok:false` envelope for a package dir that cannot be run in, and
    the exit code. Nothing was run and nothing was posted; the context is
    best-effort, since a project without a key must still be told why."""
    project_dir = _resolve_project_dir(getattr(args, "project_dir", None))
    agent = getattr(args, "agent", None)
    context = (_axi_context(project_dir, agent_id=agent)
               if _read_env(project_dir).get("CRUCIBLE_PROJECT_KEY", "").strip()
               else {})
    _emit_axi(args.cmd, False,
              {"error": str(refusal),
               "help": [("correct the package dir this error names, then "
                         "re-run the verb")]},
              context, [], legacy_line=f"error: package-dir-refused \u2014 {refusal}")
    return 1


if __name__ == "__main__":
    main()
