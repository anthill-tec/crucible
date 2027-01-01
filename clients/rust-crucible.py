#!/usr/bin/env python3
# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Rust + Cargo Crucible CLI — single entry point for orchestrator + rust-{red,
green,fix,verify} agent lifecycle ops AND for running Cargo targets (nextest,
check, clippy, llvm-cov). Replaces inline python / loose shell so each
invocation has a stable command signature.

This script is tool-specific (Cargo / Nextest / llvm-cov / Clippy),
not project-specific — the project path is parameterizable.

Subcommands:
  register, unregister  Agent lifecycle.
  test                  cargo nextest run -p <crate> -P <profile> [--features ...]
                        [--filter EXPR]. If --agent passed, streams the run.
  check                 cargo check -p <crate> [--features ...]. If --agent passed,
                        ingests stderr to /api/v2/runs/compile.
  clippy                cargo clippy -p <crate> [--features ...] [--deny-warnings].
                        If --agent passed, ingests stderr to /api/v2/runs/compile.
  auto-ingest           Ingest only: if JUnit XML exists fresh, ingest as junit;
                        otherwise run `cargo check` and ingest as compile.
                        For when caller has already run `cargo nextest` separately.
  regression-ingest     cargo clean -p ... → the run streamed through nextest under
                        llvm-cov, its lcov filed with it. Per-crate scope.
  workspace-regression  cargo clean → cargo llvm-cov nextest --workspace
                        --all-features -P <profile> → ingest. ORCHESTRATOR
                        pre-merge gate path (no docker).
  smoke-test            cargo nextest run --workspace [--all-features|--features X]
                        -P <profile> --no-fail-fast → streamed (no
                        coverage). Faster than workspace-regression — used for
                        the raw smoke pass that rust-orchestration.md (Pre-merge gate, smoke×2)
                        prescribes BEFORE the llvm-cov pass. Less prone to
                        instrumentation-induced timing flakes.
  docker-up             docker compose up -d --wait. Compose file + services from
                        flags / env / .env (nothing hardcoded; see Project section).
                        Pre-cleans stale bind-mounts per rust-orchestration.md (Disk hygiene — bind-mounts).
  docker-down           docker compose down -v. Always runs even on error so the
                        stack doesn't leak between gates.
  pre-merge-gate        ORCHESTRATOR pre-merge, docker-FREE: fail-fast lint →
                        unit-check → workspace-regression --all-features -P ci
                        with coverage, plus each of the declared suites it does
                        not run, as a run of its own. The docker-infra tests
                        run via docker-e2e-gate.
  regression            The regression tier: cargo nextest run --workspace,
                        coverage-free; --coverage runs the workspace-regression
                        llvm-cov pass instead.

Project + Crucible endpoint:
  Reads CRUCIBLE_PROJECT_KEY from <project-dir>/.env.
  Project path resolution: --project-dir > $RUST_CRUCIBLE_PROJECT_DIR > the git repo
  containing the current directory. No project is hardcoded — works in ANY Cargo repo.
  Posts to the first `[client] url` declared by the project's crucible.toml,
  then the install's (with neither declaring one, a verb that must reach the
  board refuses); v2 endpoints ONLY:
  /api/v2/agents/register|unregister, /api/v2/runs/start, the run's
  /tests list and /stream (codec nextest), /api/v2/runs (the stream's close,
  coverage codec lcov; `auto-ingest`'s codec junit), /api/v2/runs/compile.
  Every report travels as its text; the client parses none of them.

Examples:
  # Run targeted tests + ingest in one call
  rust-crucible.py test --crate nai_runtime --features test-support --agent CR-NAI-203-C5-RED

  # Run targeted tests without ingest (just see if they pass)
  rust-crucible.py test --crate nai_ast

  # Check compile + ingest as rustc compile errors
  rust-crucible.py check --crate nai_runtime --features test-support --agent CR-NAI-203-C5-RED

  # Clippy with warnings as errors + ingest
  rust-crucible.py clippy --crate nai_runtime --deny-warnings --agent CR-NAI-203-VERIFY

  # Full workspace coverage regression (orchestrator pre-merge gate)
  rust-crucible.py workspace-regression --agent vidushi --features all-features

  # Override project path
  rust-crucible.py register --project-dir /path/to/other/rust/repo --agent foo --role RED
  RUST_CRUCIBLE_PROJECT_DIR=/path/to/other/rust/repo rust-crucible.py register --agent foo --role RED
"""

# pi-lens-ignore: I001 — pi-lens lints with its own ruff configuration, which sets no target version, so ruff files `tomllib` as third-party whatever the declared floor
import argparse  # noqa: I001
import atexit
import contextlib
import glob
import importlib.util
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import time
import tomllib

STALE_THRESHOLD_S = 60
# The STACK this client's runs belong to — the name its sibling clients address
# it by (`rust-crucible.py`), which is what a gate composes declared suites over
# (CR-CRU-112 §S1).
_STACK = "rust"

# Parallel rustc cap for the FULL-workspace `--all-features` compiles (smoke-test,
# workspace-regression, pre-merge-gate, workspace clippy gate). Per-crate / `-p`-scoped
# commands keep the "12" cap — they compile one crate + cached deps and are light.
#
# ROOT CAUSE (measured 2026-07-03 — SUPERSEDES the earlier systemd-oomd theory):
# the full `--all-features` workspace gate that got reaped mid-compile was NOT an OOM
# kill of any kind. Live diagnostics proved it: user.slice `memory.events` oom_kill=0,
# systemd-oomd monitoring ZERO cgroups (ManagedOOMMemoryPressure=auto, limit 0), no
# kernel oom-killer entries. The real mechanism: UNCAPPED cargo (24 cores → 24 parallel
# rustc) spikes memory → aggressive zram thrash (vm.swappiness=150; ~11Gi zram used at
# rest) → the session-COUPLED background gate process is reaped under thrash. Capping
# COMPILE parallelism removes the spike. Capping TEST threads never helped — the death
# was in the COMPILE phase, before tests ran.
#
# MEASURED SAFE BAND (decoupled systemd units, min-free-RAM sampled; 24-core/31Gi box):
#   warm  j8 → 14.3Gi free /850s | j10 → 12.6Gi /490s | j12 → 11.9Gi /329s   (all success)
#   COLD  j10 (full clean, deps+tests recompiled) → 14.0Gi free /578s        (success; cold ≈ warm)
# Only uncapped j24 ever reaped. j10 chosen: cold-validated, ~8-10min gates, ~14Gi
# headroom, wide margin below j24. j12 is also proven-safe-warm (faster) — cold-validate
# before adopting. setdefault → override via CARGO_BUILD_JOBS env for a one-off.
WORKSPACE_BUILD_JOBS = "10"

# The workspace clippy the gate's lint step runs, and `lint`'s default: its
# format and its lint marker are both `clippy`.
_WORKSPACE_CLIPPY_CMD = ("cargo", "clippy", "--workspace", "--all-targets",
                         "--all-features", "--", "-D", "warnings")
_CLIPPY_LINT = "clippy"

# A gate lock older than this is treated as ABANDONED and reclaimed regardless of the
# holder pid — the portable backstop for an uncatchable SIGKILL/oomd whose pid was
# later recycled (see _acquire_gate_lock). No legit gate run approaches 2h.
STALE_LOCK_MAX_AGE_S = 7200


def _resolve_project_dir(arg_value):
    """Resolution order: --project-dir > $RUST_CRUCIBLE_PROJECT_DIR > git repo of CWD > CWD.

    No project is hardcoded — this script works in ANY Cargo project. The default is the
    git repository containing the current directory (`git rev-parse --show-toplevel`),
    falling back to the current directory when not inside a git repo. The `.env` holding
    CRUCIBLE_PROJECT_KEY must live at that resolved root.

    CR-CRU-131 §S1b — the resolved root is BOUND into the shared module, which reads
    this project's `crucible.toml` beside that `.env` for the three display limits.
    Bound HERE, on the client's own boot path, because project-dir resolution stays
    client-specific and the shared module takes it ALREADY RESOLVED.
    """
    if arg_value:
        root = arg_value
    elif (env_value := os.environ.get("RUST_CRUCIBLE_PROJECT_DIR")):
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


def _read_env(project_dir):
    """Parse <project-dir>/.env into a dict (ignores blanks/comments). Empty if absent."""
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


def _resolve_compose_file(arg_value, project_dir):
    """--compose-file > $RUST_CRUCIBLE_COMPOSE_FILE > CRUCIBLE_COMPOSE_FILE in .env > None.

    No compose path is hardcoded. None means: don't pass -f and let `docker compose`
    auto-discover compose.yaml / docker-compose.yml in the project root.
    """
    if arg_value:
        return arg_value
    env = os.environ.get("RUST_CRUCIBLE_COMPOSE_FILE")
    if env:
        return env
    return _read_env(project_dir).get("CRUCIBLE_COMPOSE_FILE")


def _resolve_services(arg_value, project_dir):
    """--services list > CRUCIBLE_DOCKER_SERVICES in .env (comma/space-separated) > None.

    No service set is hardcoded. None means: bring up ALL services in the compose file.
    """
    if arg_value:
        return arg_value
    raw = _read_env(project_dir).get("CRUCIBLE_DOCKER_SERVICES", "")
    parsed = [s for s in raw.replace(",", " ").split() if s]
    return parsed or None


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


def _post(path, payload, timeout=None):
    return _request("POST", path, payload, timeout=timeout)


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


# ── §S1 shared TOON-AXI envelope module + toon codec (loaded by file path) ──

_TOON_MOD = None
_AXI_MOD = None

# §S2b cadence (CR-CRU-008) reused by gate-run's interim poll.


def _toon():
    """Lazily load the sibling clients/toon.py TOON codec by file path (the
    hyphen-named client is itself loaded by path, so toon.py is not on sys.path)."""
    global _TOON_MOD
    if _TOON_MOD is None:
        toon_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "toon.py")
        spec = importlib.util.spec_from_file_location(f"{__name__}_toon", toon_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"could not load TOON codec at {toon_path}")
        _TOON_MOD = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_TOON_MOD)
    return _TOON_MOD


def _axi():
    """Lazily load the shared clients/_crucible_axi.py envelope module (§S1) by path."""
    global _AXI_MOD
    if _AXI_MOD is None:
        axi_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_crucible_axi.py")
        spec = importlib.util.spec_from_file_location(f"{__name__}_axi_shared", axi_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"could not load shared AXI module at {axi_path}")
        _AXI_MOD = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_AXI_MOD)
    return _AXI_MOD


_AXI_UNSET = _axi().AXI_UNSET


def _axi_context(project_dir, agent_id=None, cr=None, cycle_id=_AXI_UNSET):
    """§S1 envelope context: { projectKey, agentId?, cycleId?, wave, cr, track? }.
    Resolves the project_key from `.env`, then delegates to the shared
    _crucible_axi.axi_context so the output is byte-identical across clients."""
    return _axi().axi_context(
        _project_key(project_dir), agent_id=agent_id, cr=cr, cycle_id=cycle_id)


def _emit_axi(verb, ok, result_fields, context, warnings, legacy_line=None):
    """Write the §S1 TOON-AXI envelope (delegates to the shared module)."""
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


def _run_context():
    """CR-CRU-008 §S2 — env + git → run context for declared cycle linkage.

    CR-CRU-054 §S2 — a thin delegator to `_crucible_axi.run_context`, which
    documents the full contract (WORKFLOW_CYCLE/WAVE/ROLE, tolerant git
    provenance, and None — never a bare `{}` — when no workflow env is set).
    The local name is kept deliberately: the CR-CRU-030 delegation pattern,
    addressed unqualified by every call site here and by the client test
    harnesses."""
    return _axi().run_context()


# ── plans path + ingest envelopes ────────────────────────────────────────────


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


def _emit_run_axi(verb, resp, project_dir, agent, *, ok=None, help_steps=None,
                  warnings=(), coverage=False):
    """Emit the envelope of a run this client filed through the shared run
    emitter, `emit_run_axi`: its `run:` block (each figure null when the run
    was not filed), `help`, the answer's `error` and `warnings[]` after the
    caller's `warnings`. The context echoes the cycle the board attached the
    run to.

    `coverage` asks for the envelope's `coverage:` field, the answer's
    `run.coverage` lines and functions percents; it is absent when the board
    kept none (it discards a red run's coverage).

    `ok` overrides the envelope's verdict (default: the answer's `ok`);
    `help_steps` is a state-derived next step (`run_help`) in place of the
    canned per-verb `HELP_STEPS` entry."""
    return _axi().emit_run_axi(
        verb, resp,
        _axi_context(project_dir, agent_id=agent,
                     cycle_id=_axi().echoed_cycle_id(resp)),
        _emit_axi, ok=ok, help_steps=help_steps, warnings=warnings,
        fields={}, coverage=coverage)


def _clippy_help(ok, errors, lints, scope):
    """CR-CRU-058 §S2 (CR-CRU-048's rule) — the next step for the clippy state
    ACTUALLY reached, never a canned per-verb string: a clean lint run points at
    the next verb, a failing one names the concrete lint count to fix first."""
    if ok:
        return ["test --agent <agentId>", "status"]
    if errors:
        return [f"fix the {errors} clippy error(s) reported for {scope}, "
                f"then re-run", "status"]
    return [f"fix the {lints} clippy warning(s) reported for {scope} "
            f"(-D warnings makes them hard errors), then re-run", "status"]


def _docker_help(action, ok):
    """CR-CRU-058 §S2 — state-derived next step for a compose action."""
    if action == "up":
        if ok:
            return ["smoke-test --with-docker --agent <agentId>", "docker-down"]
        return ["inspect `docker compose logs` for the service that failed to "
                "start / become healthy, then re-run docker-up",
                "docker-down"]
    if ok:
        return ["status"]
    return ["the stack did not tear down cleanly — remove it by hand with "
            "`docker compose down -v`, then re-check",
            "status"]


def _gate_locked_help(verb):
    """CR-CRU-058 §S2 — the run never started because another gate holds the
    lock: the next action is to wait for the holder, not to re-run blindly."""
    return [f"wait for the in-flight gate to finish (gate-lock.sh wait-free), "
            f"then re-run {verb} --agent <agentId>",
            "status"]


def _gate_locked_warning(verb):
    return {
        "code": "gate-locked",
        "detail": (f"{verb} did not start — a gate lock is already held by "
                   f"another regression/smoke run; nothing was built, run or "
                   f"ingested"),
    }


def _disk_abort_help(verb, need_free_g):
    """CR-CRU-058 §S2 — the disk guard hard-aborted BEFORE any cargo work: the
    concrete next action is reclaiming space (or lowering the floor), never the
    verb's normal successor, which would walk straight back into the abort."""
    return [f"reclaim disk on /home (`cargo sweep --time 3`, "
            f"`cargo cache --autoclean`) to clear the {need_free_g}G floor, or "
            f"lower it with --min-free-g N, then re-run {verb}",
            "status"]


def _disk_abort_warning(verb):
    return {
        "code": "disk-guard-abort",
        "detail": (f"{verb} hard-aborted at the pre-run disk guard (CR-245 "
                   f"ENOSPC guard) — no cargo build, no test run and no ingest "
                   f"happened"),
    }


def _docker_up_failed_warning(verb):
    return {
        "code": "docker-up-failed",
        "detail": (f"{verb} aborted: the compose stack never came up, so no "
                   f"tests were run and nothing was ingested"),
    }


def _gate_lock_path(project_dir):
    """The STANDARD gate-lock path — the MAIN repo ROOT (parent of the common
    git dir), NOT inside .git, SHARED across all worktrees. Matches
    gate-lock.sh's lock_path() with ONE difference: outside a git repository
    (or when git cannot be run) this returns None — the run takes no lock —
    where lock_path() falls back to /tmp/nai-gate.lock. git's answer is taken
    only when the call exits 0 and prints ONE line that is an absolute path —
    a git older than 2.31 echoes `--path-format=absolute` back (a relative or
    two-line answer), and that too returns None. Self-contained (only `os` and
    `subprocess`): Model B's derivation-equality gate runs this body alone."""
    try:
        proc = subprocess.run(
            ["git", "-C", project_dir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True,
        )
    except OSError:
        return None
    gcd = proc.stdout.strip() if proc.returncode == 0 else ""
    if not gcd or "\n" in gcd or not os.path.isabs(gcd):
        return None
    return os.path.join(os.path.dirname(gcd), "nai-gate.lock")


# ── Gate-lock lifecycle (crucible OWNS the lock file) ─────────────────────────
# crucible CREATES the gate lock (with its own pid) at the start of a gated run
# and REMOVES it on finish AND on a catchable kill (SIGTERM/SIGINT/SIGHUP) +
# atexit. The ORCHESTRATOR still does the check/wait/escalate (gate-lock.sh
# wait-free) before firing us — this owns only the lock FILE's lifecycle.
# SIGKILL/oomd can't be caught → in-process self-cleanup is IMPOSSIBLE; the NEXT run
# reclaims a stale lock (holder pid dead, OR pid recycled to a non-cargo process, OR
# lock age > STALE_LOCK_MAX_AGE_S). So an oomd-killed run never permanently wedges it.
_HELD_GATE_LOCK = None  # path of a gate lock THIS process created (to clean up)


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
    # pi-lens-ignore: unreachable-except — ProcessLookupError is caught before its base OSError, so every clause is reached
    except ProcessLookupError:
        return False
    # pi-lens-ignore: unreachable-except — PermissionError is caught before its base OSError, so every clause is reached
    except PermissionError:
        return True   # exists, just not ours to signal
    except OSError:
        return False
    return True


def _pid_is_gate_runner(pid):
    """True only if `pid` is alive AND looks like a cargo/nextest/crucible process.
    Guards against PID REUSE: after an uncatchable SIGKILL/oomd the holder pid is
    dead, but the OS may recycle it to an unrelated process that `_pid_alive` would
    see as 'live' → a false REFUSE that wedges the gate. Linux /proc; on non-Linux
    (or if /proc is unreadable) it falls back to plain liveness."""
    if not _pid_alive(pid):
        return False
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\0", b" ").decode("utf-8", "replace").lower()
    except OSError:
        return True   # can't introspect (non-Linux / perms) → trust liveness
    if not cmd.strip():
        return True   # kernel thread / empty cmdline → don't second-guess liveness
    return any(tok in cmd for tok in ("cargo", "nextest", "rust-crucible", "llvm-cov"))


def _lock_field(path, key):
    try:
        with open(path) as f:
            for ln in f:
                if ln.startswith(key + "="):
                    return ln.split("=", 1)[1].strip()
    except OSError:
        return None
    return None


def _release_gate_lock(*_a):
    """Remove the gate lock THIS process created. Idempotent + signal-safe."""
    global _HELD_GATE_LOCK
    path, _HELD_GATE_LOCK = _HELD_GATE_LOCK, None
    if path:
        with contextlib.suppress(OSError):
            os.remove(path)


def _gate_lock_signal(signum, _frame):
    _release_gate_lock()
    signal.signal(signum, signal.SIG_DFL)
    os.kill(os.getpid(), signum)   # re-raise so the exit status reflects the kill


def _acquire_gate_lock(project_dir, agent):
    """ATOMICALLY create the gate lock with OUR pid at the start of a gated run;
    register cleanup (atexit + SIGTERM/SIGINT/SIGHUP) so it is removed on exit or a
    catchable kill. If a lock is ALREADY present with a LIVE holder, REFUSE — do
    NOT start a second concurrent regression/smoke run (guards against two
    instances in the same CR/track). A stale lock (holder pid dead) is reclaimed.
    The orchestrator's wait-free does the waiting/escalation; crucible is the hard
    atomic guard. Returns True to PROCEED, False if REFUSED (caller MUST abort)."""
    global _HELD_GATE_LOCK
    path = _gate_lock_path(project_dir)
    if not path:
        # No git repository resolved → run unlocked (degraded, don't block), and say so.
        print(f"[crucible] this run takes no gate lock: no git repository was resolved "
              f"for the project directory {project_dir}", file=sys.stderr)
        return True
    if os.path.exists(path):
        hp = _lock_field(path, "pid")
        ep = _lock_field(path, "epoch")
        age = (int(time.time()) - int(ep)) if (ep and ep.isdigit()) else None
        holder_live = bool(hp and hp.isdigit() and _pid_is_gate_runner(int(hp)))
        too_old = age is not None and age > STALE_LOCK_MAX_AGE_S
        if holder_live and not too_old:
            print(f"[crucible] REFUSING to start — a gate lock is already present at "
                  f"{path} (owner={_lock_field(path,'owner') or '?'}, "
                  f"cr={_lock_field(path,'cr') or '?'}, pid={hp} alive). Another "
                  f"regression/smoke run is in progress — the orchestrator should "
                  f"wait-free and retry. Not starting a second concurrent instance.",
                  file=sys.stderr)
            return False
        why = (f"holder pid {hp} dead or recycled (not a cargo/nextest process)"
               if not holder_live else
               f"lock age {age}s exceeds max {STALE_LOCK_MAX_AGE_S}s — abandoned")
        print(f"[crucible] reclaiming stale gate lock ({why})", file=sys.stderr)
        with contextlib.suppress(OSError):
            os.remove(path)
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
    except FileExistsError:
        print("[crucible] REFUSING to start — lost the create race; another run just started.",
              file=sys.stderr)
        return False
    except OSError as e:
        print(f"[crucible] WARNING: could not create gate lock ({e}); running unlocked.",
              file=sys.stderr)
        return True   # degraded — a lock-fs error must not hard-block the run
    cr = re.search(r"CR-NAI-\d+", agent or "")
    with os.fdopen(fd, "w") as f:
        f.write(f"owner={agent}\ncr={cr.group(0) if cr else ''}\n"
                f"pid={os.getpid()}\nepoch={int(time.time())}\n"
                f"started={time.strftime('%Y-%m-%d %H:%M:%S')}\nrunner={agent}\n")
    _HELD_GATE_LOCK = path
    atexit.register(_release_gate_lock)
    for _sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        with contextlib.suppress(OSError, ValueError, RuntimeError):
            signal.signal(_sig, _gate_lock_signal)
    print(f"[crucible] gate lock created at {path} (owner={agent}, pid={os.getpid()})",
          file=sys.stderr)
    return True


def _run_logged(cmd, cwd, env, log_path, capture=False, stdout_path=None):
    """Run `cmd` on the shared run path (`run_streamed`): the combined
    stdout+stderr streams live to STDERR and to `log_path` while cargo works,
    and the returned capture is byte-identical to a capture-after-exit.
    Returns the `CompletedProcess`.
    With `stdout_path` the runner's stdout goes to that file instead, and
    only its stderr is echoed, logged and captured.

    CR-CRU-058 §S3 — the echo goes to STDERR, matching the rest of the fleet: a
    cargo/nextest run's own output on stdout would put megabytes of prose in
    front of the verb's envelope. `capture` keeps a run that does not log off
    stdout too (the gate bodies, whose stdout is the envelope alone). With
    neither of the two, the runner inherits stdio.
    """
    return _axi().run_streamed(cmd, cwd, env, log_path, None, capture=capture,
                               stdout_path=stdout_path)


def _start_run(project_dir, agent_id, tier=None, context=None, release=None):
    """Open the run BEFORE cargo is spawned, through the shared `open_run`,
    stating its framework, nextest. Returns `(run_id, warnings)`."""
    return _axi().open_run(_post, _project_key(project_dir), agent_id, _STACK,
                           tier=tier, context=context, release=release,
                           framework=NEXTEST_CODEC)


# ── the streamed run: nextest's own stream is the run's record ──────────────
#
# With an agent, every test-running verb lists its tests, posts the list to
# the open run, then runs `cargo nextest run --no-fail-fast` with nextest's
# `libtest-json-plus` stream on its stdout, which the shared relay sends to the
# open run; the run is closed from that stream. A coverage verb lists and runs
# under `cargo llvm-cov show-env`'s environment in its own target directory and
# files the lcov `cargo llvm-cov report` writes.

#: The stream codec, and the framework every streamed run states.
NEXTEST_CODEC = "nextest"
#: The codec a run's test list is posted under.
NEXTEST_LIST_CODEC = "nextest-list"
#: The oldest cargo-nextest whose stream the board's decoder is proven on.
MIN_NEXTEST = (0, 9, 130)
MIN_NEXTEST_TEXT = ".".join(map(str, MIN_NEXTEST))
_NEXTEST_VERSION = re.compile(r"cargo-nextest (\d+)\.(\d+)\.(\d+)")
#: The variable that turns nextest's experimental stream on, and its flags.
_STREAM_SWITCH = "NEXTEST_EXPERIMENTAL_LIBTEST_JSON"
_STREAM_FLAGS = ("--message-format", "libtest-json-plus",
                 "--message-format-version", "0.1")
#: Where a run keeps its stream and its list, in its own reports directory.
_STREAM_FILE = "nextest-stream.jsonl"
_LIST_FILE = "nextest-list.json"
#: Where the list that decides an ignored test's place in a selection is
#: kept: beside the run's own list, never posted in its place.
_RUN_IGNORED_LIST_FILE = "nextest-list-run-ignored.json"
#: Where a scoped gate keeps the list that decides whether a suite narrowed
#: to the crates its change reaches still holds a test.
_SCOPE_LIST_FILE = "nextest-list-scope.json"
#: The instrumented build's own target directory, under the target root.
_COVERAGE_TARGET_DIR = "llvm-cov-target"
#: How long the relay's `finish` may take once the runner exited, and once a
#: signal interrupted the run.
_STREAM_FINISH_SECONDS = 60.0
_INTERRUPTED_FINISH_SECONDS = 5.0
#: A project's `[targets.<profile>]` entry for a rust run, field by field, and
#: the fields a rust entry may not declare (its record is its stream, and its
#: coverage follows the verb).
_TARGETS_FRAMEWORK = NEXTEST_CODEC
_TARGETS_STREAM = {"codec": NEXTEST_CODEC, "path": "stdout"}
_TARGETS_REFUSED_FIELDS = ("junit", "console", "coverage")
#: The frameworks other stacks declare in the same `[targets.*]` table: an
#: entry naming one is another stack's, skipped rather than refused. An entry
#: with no framework is still the rust entry.
_OTHER_STACKS_FRAMEWORKS = _axi().other_stacks_frameworks("rust")


def _nextest_refusal(args, verb, project_dir, profile, coverage=False, gate=False):
    """The checks a streamed run makes before anything else runs: the
    cargo-nextest version, the project's `[targets.<profile>]` entry and the
    board's health. A refused run emits ONE `ok: false` envelope naming why
    (a `gate` naming its whole suite unreported too) and answers its exit;
    otherwise None, and the health read is kept on `args` for the run's relay,
    so a body run on behalf of an already-checked verb checks nothing again.
    A health that cannot be read refuses nothing here: the run goes on
    unfiled (`_nextest_run`). Without an agent nothing is checked: such a
    run streams nothing."""
    if not getattr(args, "agent", None) or getattr(args, "nextest_health", None):
        return None
    refusal = (_nextest_version_refusal(project_dir)
               or _targets_refusal(project_dir, profile))
    if refusal is None:
        health = _get(_axi().INGEST_HEALTH_PATH)
        refusal = _stream_health_refusal(health, coverage)
        if refusal is None:
            args.nextest_health = health
            return None
    print(f"[crucible] ERROR: {refusal}", file=sys.stderr)
    warnings = (_axi().whole_suite_unreported_warnings(
        _STACK, {"ok": False, "error": refusal}) if gate else [])
    _emit_axi(verb, False,
              {"run": _axi().UNFILED_RUN, "error": refusal,
               "help": [f"fix what the error names, then re-run {verb} "
                        f"--agent <agentId>", "status"]},
              _axi_context(project_dir, agent_id=args.agent), warnings,
              f"{verb}: ok=False — {refusal}")
    return 1


def _health_unreadable(health):
    """(PURE) Whether a health answer could not be read at all."""
    return not isinstance(health, dict) or health.get("ok") is False


def _nextest_version_refusal(project_dir):
    """Why the cargo-nextest here cannot stream a run (older than
    `MIN_NEXTEST`, or no version read from `cargo nextest --version`), or None."""
    try:
        read = subprocess.run(["cargo", "nextest", "--version"], cwd=project_dir,
                              capture_output=True, text=True, check=False)
        said = read.stdout if read.returncode == 0 else ""
    except OSError as error:
        said = ""
        print(f"[crucible] WARN: `cargo nextest --version` could not run ({error})",
              file=sys.stderr)
    found = _NEXTEST_VERSION.search(said or "")
    version = tuple(int(part) for part in found.groups()) if found else None
    if version is not None and version >= MIN_NEXTEST:
        return None
    seen = ("version " + ".".join(map(str, version)) if version
            else "no version `cargo nextest --version` could read")
    return (f"a rust run streams its tests through cargo-nextest "
            f"{MIN_NEXTEST_TEXT} or later, and the cargo-nextest here reports "
            f"{seen}; nothing was run — install cargo-nextest "
            f"{MIN_NEXTEST_TEXT} or later")


def _targets_refusal(project_dir, profile):
    """Why the project's own `crucible.toml` refuses a run of `profile` (it
    does not parse, or its `[targets.<profile>]` entry is not the rust
    entry), or None. A project with no file, or no entry for the profile,
    runs as if it declared the rust entry, and an entry naming another
    stack's framework is skipped the same way; the install's file never
    declares."""
    path = os.path.join(project_dir, "crucible.toml")
    try:
        with open(path, "rb") as handle:
            declared = tomllib.load(handle)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        return (f"the project's crucible.toml ({path}) does not parse ({error}), "
                f"so its `[targets.{profile}]` entry cannot be read; nothing "
                f"was run — fix crucible.toml")
    targets = declared.get("targets")
    entry = targets.get(profile) if isinstance(targets, dict) else None
    if isinstance(entry, dict) and entry.get("framework") in _OTHER_STACKS_FRAMEWORKS:
        return None
    fault = None if entry is None else _targets_fault(entry)
    if fault is None:
        return None
    field, value = fault
    return (f"`[targets.{profile}]` in {path} declares `{field}` = {value!r}, "
            f"which a rust run cannot take: a rust run is declared framework = "
            f"\"{_TARGETS_FRAMEWORK}\" with stream = {{ codec = "
            f"\"{_TARGETS_STREAM['codec']}\", path = \"{_TARGETS_STREAM['path']}\" "
            f"}} and nothing else; nothing was run")


def _targets_fault(entry):
    """(PURE) The first field of a `[targets.<profile>]` entry a rust run
    cannot take, as `(field, value)`, or None. A field left out takes the
    rust entry's value."""
    if not isinstance(entry, dict):
        return "targets", entry
    for field in _TARGETS_REFUSED_FIELDS:
        if field in entry:
            return field, entry[field]
    framework = entry.get("framework", _TARGETS_FRAMEWORK)
    if framework != _TARGETS_FRAMEWORK:
        return "framework", framework
    stream = entry.get("stream", _TARGETS_STREAM)
    if not isinstance(stream, dict):
        return "stream", stream
    for key, wanted in _TARGETS_STREAM.items():
        if stream.get(key, wanted) != wanted:
            return f"stream.{key}", stream.get(key)
    return None


def _stream_health_refusal(health, coverage):
    """(PURE) Why the board whose health is `health` cannot take a streamed
    rust run (no `nextest` under `codecs.stream`, or, for a `coverage` run,
    no `lcov` coverage codec), or None. A health that cannot be read is no
    refusal (`_health_unreadable`)."""
    if _health_unreadable(health):
        return None
    version = health.get("version") or "an unstated version"
    floor = _axi().INGEST_CODEC_VERSION_FLOOR
    codecs = health.get("codecs")
    codecs = codecs if isinstance(codecs, dict) else {}
    streams = codecs.get("stream")
    if not isinstance(streams, list) or NEXTEST_CODEC not in streams:
        return (f"the board (version {version}) lists no `{NEXTEST_CODEC}` under "
                f"`codecs.stream`, so it takes no nextest stream: a rust run "
                f"streams its tests, which needs a board of version {floor} or "
                f"later; nothing was run")
    kept = codecs.get("coverage")
    if coverage and not (isinstance(kept, list) and LCOV_CODEC in kept):
        return (f"the board (version {version}) does not decode `{LCOV_CODEC}` "
                f"reports: a coverage run files its lcov, which needs a board of "
                f"version {floor} or later; nothing was run")
    return None


def _open_streamed_run(project_dir, agent, tier, context, release):
    """Open the streamed run: `(run_id, None, warnings)`, or `(None, why,
    warnings)` naming the board when it opened none, the run then made
    unfiled."""
    run_id, warnings = _start_run(project_dir, agent, tier=tier, context=context,
                                  release=release)
    if run_id:
        return run_id, None, warnings
    cause = (warnings[0].get("detail") if warnings and isinstance(warnings[0], dict)
             else None) or "it answered no runId"
    return None, (f"the board at {_base_url()} opened no run ({cause}); the "
                  f"tests ran with no stream relayed and nothing was filed"), warnings


def _coverage_env(project_dir, env, target):
    """`env` with `cargo llvm-cov show-env`'s environment laid over it, the
    instrumented build in `target`, and the old profiles there cleared."""
    env = {**env, "CARGO_TARGET_DIR": target}
    shown = subprocess.run(["cargo", "llvm-cov", "show-env"], cwd=project_dir,
                           env=env, capture_output=True, text=True, check=False)
    if shown.stderr:
        sys.stderr.write(shown.stderr)
    for line in (shown.stdout or "").splitlines():
        key, sep, value = line.strip().removeprefix("export ").partition("=")
        if sep and key:
            env[key] = "".join(shlex.split(value)) if value else ""
    env["CARGO_TARGET_DIR"] = target
    for stale in glob.glob(os.path.join(target, "**", "*.profraw"), recursive=True):
        os.remove(stale)
    return env


def _post_test_list(project_dir, agent, run_id, list_text):
    """Post the run's test list as nextest wrote it: `(total, warnings)`, the
    board's listed total (None when it took no list) and the warning naming a
    list it did not take, and why."""
    resp = _post(f"/api/v2/runs/{run_id}/tests",
                 {"projectKey": _project_key(project_dir), "agentId": agent,
                  "codec": NEXTEST_LIST_CODEC, "data": list_text})
    total = resp.get("total") if isinstance(resp, dict) and resp.get("ok") else None
    if isinstance(total, int) and not isinstance(total, bool):
        return total, []
    error = (resp.get("error") if isinstance(resp, dict) else None) or "no answer"
    print(f"[crucible] WARN: the board did not take the test list ({error})",
          file=sys.stderr)
    return None, [{"code": "test-list-not-taken",
                   "detail": (f"the board did not take the run's test list "
                              f"({error}); the run streamed on, with no "
                              f"completeness check against it")}]


def _finish_relay(relay, deadline_seconds):
    """Stop the relay (when one runs) within `deadline_seconds`; answer the
    `held` the board confirmed (0 when no relay ran)."""
    if relay is None:
        return 0
    held, _stopped = relay.finish(deadline_seconds)
    return held


def _streamed_envelope(verb, project_dir, agent, *, run_help=True,
                       exit_verdict=False, coverage=False):
    """A body's envelope for its streamed run's close: `emit(resp,
    help_steps, warnings, ok, exit_code)`. With `run_help` the next step is
    derived from the run state and an unfiled close carries the
    `ingest-failed` warning; `exit_verdict` makes the verb's exit the
    verdict; `coverage` states the board's kept coverage."""
    def emit(resp, help_steps, warnings, ok, exit_code):
        found = list(warnings)
        if run_help:
            help_steps = help_steps or _axi().run_help(
                verb, exit_code == 0, _axi().filed_run(resp).get("failed"),
                _base_url())
            if not resp.get("ok"):
                found.append(_axi().ingest_failed_warning(verb, _base_url()))
        if ok is None and exit_verdict:
            ok = exit_code == 0
        return _emit_run_axi(verb, resp, project_dir, agent, ok=ok,
                             help_steps=help_steps, warnings=found,
                             coverage=coverage)
    return emit


def _nextest_run(verb, args, project_dir, identity, *, selection, env, tier,
                 context, release, warnings, envelope, coverage_output=None,
                 log_path=None, gate=False, measure_wall=False, listed=None,
                 list_timing=None):
    """A streamed run with an agent: list, post the list, run with the stream
    relayed, close from the stream. `selection` is the run's profile, crates,
    targets, features and filter; `coverage_output` the lcov path of a
    coverage run; `envelope` the body's `_streamed_envelope`. A list that
    exits non-zero is a build failure filed as one, closing the run, and no
    run follows. A body that already listed the selection hands its list on
    (`listed`, written to the run's own list file) with the bracket it was
    timed in (`list_timing`), and the crate is not listed again. Returns the
    verb's exit code."""
    agent = args.agent
    key = _project_key(project_dir)
    warnings = list(warnings)
    own_dir = _run_reports_dir(args, project_dir) or os.path.join(project_dir, "target")
    os.makedirs(own_dir, exist_ok=True)
    stream_path = os.path.join(own_dir, _STREAM_FILE)
    target = env.get("CARGO_TARGET_DIR") or os.path.join(project_dir, "target")
    run_env = dict(env)
    if coverage_output is not None:
        target = os.path.join(target, _COVERAGE_TARGET_DIR)
        run_env = _coverage_env(project_dir, run_env, target)
    health = getattr(args, "nextest_health", None)
    if _health_unreadable(health):
        # Nothing shows the board takes the stream: no run is opened, the
        # tests run with the stream on, and nothing is filed.
        run_id, unfiled = None, _axi()._ingest_health_refusal(
            health, NEXTEST_CODEC, None)
    else:
        run_id, unfiled, opened = _open_streamed_run(project_dir, agent, tier,
                                                     context, release)
        warnings += opened
    list_cmd = ["cargo", "nextest", "list", "--message-format", "json", *selection]
    run_cmd = ["cargo", "nextest", "run", *selection, "--no-fail-fast", *_STREAM_FLAGS]
    relay, narrator, listed_total = None, None, None
    started = time.time()
    # CR-CRU-111 §S4/AC6b — the child that runs the tests, bracketed: a `unit`
    # run that spends its wall clock waiting says so in its own envelope. The
    # other tiers run this same body and are left alone, because the shared
    # check is scoped to `unit` by the tier it is handed. The bracket opens
    # before the `cargo nextest list` that precedes the run, so that second
    # child's wall clock and CPU are inside the figures too.
    # A signal while the run is open is trapped and the open run disclosed.
    try:
        with _axi().ChildRunTiming() as timing, _axi().abandon_trap(run_id):
            if listed is None:
                print(f"[crucible] listing: {' '.join(list_cmd)}", file=sys.stderr)
                listed = _run_logged(list_cmd, project_dir, run_env, None, capture=True,
                                     stdout_path=os.path.join(own_dir, _LIST_FILE))
            if listed.returncode != 0:
                return _list_build_failure(verb, project_dir, agent, listed,
                                           run_id, release, warnings, unfiled)
            if run_id:
                with open(os.path.join(own_dir, _LIST_FILE), encoding="utf-8") as handle:
                    listed_total, refused = _post_test_list(project_dir, agent, run_id,
                                                            handle.read())
                warnings += refused
                relay, narrator = _axi().start_stream_relay(
                    _post, _axi().narration_poster(_post, key, agent, identity), key,
                    agent, run_id, stream_path, NEXTEST_CODEC,
                    _axi()._ingest_body_limit(health), listed_total)
            print(f"[crucible] running: {' '.join(run_cmd)}", file=sys.stderr)
            with _axi().hermetic_wrap(run_cmd, {**run_env, _STREAM_SWITCH: "1"},
                                      enabled=bool(getattr(args, "hermetic", False)),
                                      project_dir=project_dir) as wrapped:
                result = _run_logged(wrapped.cmd, project_dir, wrapped.env,
                                     log_path, capture=True, stdout_path=stream_path)
    except _axi().RunAbandoned as abandoned:
        # What the run streamed before the signal reaches the board first.
        _finish_relay(relay, _INTERRUPTED_FINISH_SECONDS)
        return _axi().emit_run_abandoned(verb, key, agent, run_id, abandoned,
                                         warnings, post_fn=_post)
    except BaseException:
        _finish_relay(relay, 0)
        raise
    held = _finish_relay(relay, _STREAM_FINISH_SECONDS)
    if list_timing is not None:
        # The list this run was handed was its own first child, timed in its
        # own bracket: its figures are the run's too.
        timing.wall += list_timing.wall
        timing.cpu += list_timing.cpu
    print(f"[crucible] cargo nextest exit={result.returncode}", file=sys.stderr)
    _claim_leftover_junit(project_dir, target, selection, own_dir, started)
    runner_exit = _axi().runner_exit_code(result.returncode)

    def collect_coverage():
        return _write_lcov(project_dir, run_env, coverage_output, own_dir)
    return _axi().close_streamed_run(
        verb, result, run_id=run_id, held=held, stream_path=stream_path,
        stack=_STACK, framework=NEXTEST_CODEC, post_fn=_post, project_key=key,
        agent_id=agent, tier=tier, context=context, release=release,
        warnings=warnings,
        emit=lambda ok, fields, found, line: _emit_axi(
            verb, ok, {"run": _axi().UNFILED_RUN, **fields},
            _axi_context(project_dir, agent_id=agent), found, line),
        emit_ingest=lambda resp, help_steps, found, ok: envelope(
            resp, help_steps, found, ok, _axi().verb_exit(runner_exit, resp)),
        ingest_compile=None,
        no_report_warning=lambda ran: _axi().no_report_warning(
            verb, _STREAM_FILE, ran.returncode, ran.stdout or ""),
        collect_coverage=collect_coverage if coverage_output is not None else None,
        narrator=narrator, unfiled=unfiled, gate=gate, codec=NEXTEST_CODEC,
        coverage_codec=LCOV_CODEC, base_url=_base_url(),
        close_warnings=(_axi().unit_run_wall_vs_cpu_warnings(tier, "rust", timing)
                        if measure_wall else ()),
        listed_total=listed_total)


def _list_build_failure(verb, project_dir, agent, listed, run_id, release,
                        warnings, unfiled):
    """The exit of a list that did not build: its rustc errors are filed as
    a compile failure closing the open run (nothing is filed for a run the
    board did not open), and ONE `ok: false` envelope says so."""
    print(f"[crucible] cargo nextest list exit={listed.returncode} — the tests "
          f"did not build; no run follows", file=sys.stderr)
    fields = {"run": _axi().UNFILED_RUN,
              "help": _axi().no_report_help(
                  verb, _STREAM_FILE,
                  remedy="fix the build errors `cargo nextest list` reported")}
    echoed = _AXI_UNSET
    if run_id:
        echoed = _axi().echoed_cycle_id(_ingest_rustc_stderr(
            project_dir, agent, listed.stdout or "", kind="test-compile",
            run_id=run_id, release=release))
    else:
        fields["error"] = unfiled
    _emit_axi(verb, False, fields,
              _axi_context(project_dir, agent_id=agent, cycle_id=echoed),
              warnings, f"{verb}: ok=False — the tests did not build")
    return listed.returncode or 1


def _claim_leftover_junit(project_dir, target, selection, own_dir, started):
    """Move a JUnit report the run's profile still wrote out of
    `target/nextest/<profile>/` into the run's own directory, so
    `auto-ingest` never files a run already streamed. Only a report written
    since `started` (a `time.time()` taken before the run, compared to the
    whole second) is this run's; another run's is left where it lies."""
    profile = next((selection[i + 1] for i, flag in enumerate(selection[:-1])
                    if flag in ("-P", "--profile")), "default")
    for root in dict.fromkeys((target, os.path.join(project_dir, "target"))):
        written = os.path.join(root, "nextest", profile, _OWN_JUNIT_FILE)
        try:
            own = os.path.getmtime(written) >= int(started)
        except OSError:
            own = False
        if own:
            _claim_output(written, own_dir, _OWN_JUNIT_FILE)


def _write_lcov(project_dir, env, lcov_output, own_dir):
    """`cargo llvm-cov report --failure-mode all --lcov` over the run's
    profiles, written to `lcov_output` and claimed into the run's own
    directory: `([lcov_path], [])`, or `([], [warning])` when no lcov was
    written."""
    cmd = ["cargo", "llvm-cov", "report", "--failure-mode", "all", "--lcov",
           "--output-path", lcov_output]
    print(f"[crucible] running: {' '.join(cmd)}", file=sys.stderr)
    report = _run_logged(cmd, project_dir, env, None, capture=True)
    lcov = _claim_output(os.path.join(project_dir, lcov_output), own_dir, _OWN_LCOV_FILE)
    if report.returncode == 0 and lcov and os.path.exists(lcov):
        return [lcov], []
    return [], [_axi().coverage_not_measured_warning(
        f"`cargo llvm-cov report` exited {report.returncode} and wrote no lcov "
        f"at {lcov_output}")]


def cmd_register(args):
    """Register / heartbeat. CR-CRU-056 §S1/§S2 — `--cycle` binds the agent to
    an ACTIVE cycle of an OPEN plan; the server validates the binding and
    REQUIRES it for TDD roles (RED/GREEN/FIX/VERIFY) — a refused registration
    surfaces the server's 409 envelope (error + help) and exits non-zero.
    ORCHESTRATOR/report may register unbound.

    CR-CRU-054 §S2b — delegates to the shared implementation, which owns the
    §S5 runtime identity hard stop (DN §4 finding #3) and the documented-enum
    `--source` strategy (finding #5)."""
    return _axi().cmd_register(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_unregister(args):
    """Remove this agent's row (journals an 'unregistered' lifecycle event).

    CR-CRU-054 §S2b — delegates to the shared implementation, whose §S5 runtime
    identity hard stop replaced argparse `required=True` (DN §4 finding #3)."""
    return _axi().cmd_unregister(args, _resolve_project_dir(args.project_dir), _ops())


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


def _clean_stale_junit(project_dir):
    now = time.time()
    paths = [
        f"{project_dir}/target/nextest/ci/junit.xml",
        f"{project_dir}/target/nextest/default/junit.xml",
    ]
    for p in paths:
        if os.path.exists(p):
            age = now - os.path.getmtime(p)
            if age > STALE_THRESHOLD_S:
                print(f"[crucible] removed stale junit ({int(age)}s): {p}",
                      file=sys.stderr)
                os.remove(p)


# nextest writes its JUnit, and llvm-cov its lcov, at paths the tool fixes
# under `target/`; a run with its own reports directory moves them there right
# after the tool exits and reads them only from there.
_OWN_JUNIT_FILE = "junit.xml"
_OWN_LCOV_FILE = "lcov.info"


def _run_reports_dir(args, project_dir):
    """The run's own reports directory by the shared rule (`run_reports_dir`):
    an explicit `--reports` as given, else the agent's own directory. None for
    a run with neither, which reads the tool's fixed paths as before. The
    directory is created and the junit/lcov a previous run moved there cleared,
    so only this run's outputs are read from it."""
    reports_arg = getattr(args, "reports", None)
    agent = getattr(args, "agent", None)
    if not reports_arg and not agent:
        return None
    own_dir = _axi().run_reports_dir(project_dir, reports_arg, agent)
    os.makedirs(own_dir, exist_ok=True)
    for name in (_OWN_JUNIT_FILE, _OWN_LCOV_FILE):
        stale = os.path.join(own_dir, name)
        if os.path.exists(stale):
            os.remove(stale)
    return own_dir


def _claim_output(written_path, own_dir, name):
    """Move a tool-written output into the run's own directory and return the
    path to read it from. Without an own directory, or when the tool wrote
    nothing, the path is returned as it was."""
    if own_dir is None or not written_path or not os.path.exists(written_path):
        return written_path
    claimed = os.path.join(own_dir, name)
    shutil.move(written_path, claimed)
    return claimed


def cmd_auto_ingest(args):
    """Detect: junit XML present → ingest tests. Absent → cargo check stderr → ingest compile.
    With `--reports <folder>`, the shared verb files the folder alone: no
    cargo, no `--crate`, nothing in the folder moved."""
    project_dir = _resolve_project_dir(args.project_dir)
    if args.reports:
        return _auto_ingest_folder(args, project_dir)
    return _auto_ingest_target(args, project_dir)


def _auto_ingest_target(args, project_dir):
    """`auto-ingest` without `--reports`: nextest's junit under `target/`,
    else `cargo check` (of `--crate` when given, else the workspace) filed
    as a compile run."""
    # The run context both branches file under, carrying `--cycle` when given.
    filing_context = _axi().cycle_context(_run_context(), getattr(args, "cycle", None))
    # CR-CRU-094 §S3 — this verb's ingest is the furthest of any from the run
    # that produced the report, so an unattributed store here is the hardest to
    # notice. Before either ingest branch below POSTs.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=filing_context)
    _clean_stale_junit(project_dir)
    ci = f"{project_dir}/target/nextest/ci/junit.xml"
    default = f"{project_dir}/target/nextest/default/junit.xml"
    junit_path = ci if os.path.exists(ci) else (default if os.path.exists(default) else None)

    if junit_path:
        # CR-CRU-111 §S2/AC3 — this verb runs NO tests: it ingests whatever junit
        # an earlier run left in `target/nextest/<profile>/`, so it cannot know
        # that run's tier by construction and states none. It ran no runner
        # either, so it sends neither `raw` nor `runnerExit`.
        resp = _file_reports(project_dir, args.agent, [junit_path],
                             context=filing_context)
        _emit_run_axi("auto-ingest", resp, project_dir, args.agent,
                      warnings=preflight_warnings)
        failed = _axi().filed_run(resp).get("failed")
        return 0 if (resp.get("ok") and not failed) else 1

    # No junit — compile failure path
    cmd = ["cargo", "check", *(["-p", args.crate] if args.crate else [])]
    if args.features:
        cmd += ["--features", args.features]
    print(f"[crucible] no junit — running: {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, capture_output=True, text=True, cwd=project_dir)
    err_count = result.stderr.count("error[E")
    warn_count = result.stderr.count("warning:")
    payload = {
        "projectKey": _project_key(project_dir),
        "format": "rustc",
        "errors": result.stderr,
        "agentId": args.agent,
    }
    if filing_context:
        payload["context"] = filing_context
    resp = _axi().post_ingest(_post, "/api/v2/runs/compile", payload, stack=_STACK)
    # CR-CRU-058 §S1/§S3 — this branch used to end in TWO unguarded stdout
    # prints and no emitter at all: the last path in the fleet putting a
    # `[crucible] …` human line on the machine channel, and the only outcome of
    # `auto-ingest` with no envelope behind it. Both human lines are stderr now
    # (the second rides `_emit_axi`'s own legacy_line, so it is printed ONCE),
    # and the branch carries the envelope its junit sibling already emitted.
    #
    # `ok` means the same thing on BOTH branches of this one verb — did the
    # evidence reach the board — matching `_emit_run_axi` above and this
    # function's own return code; the BUILD outcome rides `exit`, the shape
    # `cmd_check` and `mvn cmd_compile` already use for a compile envelope.
    # `help[]` is derived from the state ACTUALLY reached (CR-CRU-048's rule),
    # mirroring the shared `run_help`: an unrecorded run points at the server
    # first, a broken build at the errors just ingested, and a clean build with
    # no report at the verb that would produce one.
    ok = bool(resp.get("ok"))
    if not ok:
        help_steps = _axi().server_unreachable_help("auto-ingest", _base_url())
    elif result.returncode != 0:
        help_steps = [f"fix the {err_count} compile error(s) just ingested to "
                      f"Crucible, then re-run auto-ingest --agent <agentId>",
                      "status"]
    else:
        help_steps = ["no junit report was present and `cargo check` is clean "
                      "— run test --agent <agentId> to produce one", "status"]
    result_fields = {"exit": result.returncode, "help": help_steps}
    err = resp.get("error")
    if err is not None:
        result_fields["error"] = err
    _emit_axi("auto-ingest", ok, result_fields,
              _axi_context(project_dir, agent_id=args.agent,
                           cycle_id=_axi().echoed_cycle_id(resp)),
              preflight_warnings if ok
              else preflight_warnings
              + [_axi().ingest_failed_warning("auto-ingest", _base_url())],
              f"ingest compile: ok={resp.get('ok')} errors={err_count} "
              f"warnings={warn_count} cargo_exit={result.returncode}")
    return 0 if ok else 1



def _auto_ingest_folder(args, project_dir):
    """`auto-ingest --reports <folder>`: the shared verb files the folder's
    `junit.xml` and every `TEST-*.xml` as one run, exiting 0 once it is
    filed, with no cargo and no compile fallback."""
    reports_dir = args.reports
    if not os.path.isabs(reports_dir):
        reports_dir = os.path.join(project_dir, reports_dir)
    verb = _axi().AUTO_INGEST_VERB
    return _axi().auto_ingest(
        reports_dir, get_fn=_get, project_key=_project_key(project_dir),
        agent_id=args.agent, cycle_id=getattr(args, "cycle", None),
        run_context=_run_context(),
        file_reports=lambda paths, context: _file_reports(
            project_dir, args.agent, paths, context=context),
        emit=lambda ok, fields, warnings, line: _emit_axi(
            verb, ok, fields, _axi_context(project_dir, agent_id=args.agent),
            warnings, line),
        emit_run=lambda resp, warnings: _emit_run_axi(
            verb, resp, project_dir, args.agent, warnings=warnings))


def cmd_regression_ingest(args):
    """Gated regression run — an opening heartbeat DECLARES the run's identity
    (binding it when `--cycle` is given), and the ingest body is wrapped in an
    anti-ghost silent cleanup (CR-CRU-008 §S4): even a failed/raising run tears
    the identity down, and never touches the retired /api/agents/remove shim.
    CR-CRU-056 — the cleanup fires ONLY for an identity this run created; a
    caller who registered BEFORE the run keeps its registration and binding."""
    project_dir = _resolve_project_dir(args.project_dir)
    refused = _nextest_refusal(args, "regression-ingest", project_dir, "ci",
                               coverage=True)
    if refused is not None:
        return refused
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          "gated regression run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        preflight_warnings = []
        if getattr(args, "agent", None):
            # CR-CRU-094 §S3 — the pre-flight attribution check, before this
            # (far longer) coverage sweep burns its minutes and while `--cycle`
            # can still be supplied. Best-effort; never delays the run.
            preflight_warnings = _axi().preflight_cycle_warnings(
                _get, _project_key(project_dir), args.agent,
                cycle_id=getattr(args, "cycle", None),
                context=_run_context(), release=getattr(args, "release", None))
        return _regression_ingest_run(args, preflight_warnings, identity)


def _regression_ingest_run(args, preflight_warnings=(), identity=None):
    """Per-crate coverage regression: cargo clean -p → list, run and close
    the run from its nextest stream under llvm-cov's environment
    (`_nextest_run`), the lcov `cargo llvm-cov report` writes filed with it.
    The lcov is sent on a red run as on a green one; the board discards a red
    run's coverage.

    CR-CRU-094 §S3 — `preflight_warnings` is the caller's pre-flight finding,
    decided BEFORE the sweep started; it rides every envelope this body can
    emit, ahead of whatever the run itself discovers. `identity` is the gated
    run's identity, observing every narration tick."""
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    project_dir = _resolve_project_dir(args.project_dir)
    crates = [c.strip() for c in args.crates.split(",") if c.strip()]

    for c in crates:
        subprocess.run(["cargo", "clean", "-p", c], cwd=project_dir, capture_output=True)
    # §S3 — human narration on stderr; stdout carries the §S1 envelope alone.
    print(f"[crucible] cleaned: {', '.join(crates)}", file=sys.stderr)

    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", "12")  # dev machine cap, per rust-orchestration.md
    selection = [flag for c in crates for flag in ("-p", c)] + ["-P", "ci"]
    if args.features:
        selection += ["--features", args.features]
    return _nextest_run(
        "regression-ingest", args, project_dir, identity, selection=selection,
        env=env, tier="regression", context=_run_context(), release=release,
        warnings=preflight_warnings, coverage_output="target/lcov.info",
        envelope=_streamed_envelope("regression-ingest", project_dir, args.agent,
                                    coverage=True))


JUNIT_CODEC = "junit"
LCOV_CODEC = "lcov"


def _file_reports(project_dir, agent_id, report_paths, *, raw=None,
                  coverage_paths=(), tier=None, context=None, run_id=None,
                  release=None, runner_exit=None):
    """Send a run's nextest JUnit report to the board for it to decode: the
    shared `ingest_reports`, which reads the board's health first and, unless
    it refuses, makes ONE `POST /api/v2/runs` carrying `codec: "junit"`, the
    report's text inline, llvm-cov's lcov as `coverage` when any is given,
    `raw` and `runnerExit`. This client parses none of them. Returns the
    board's answer. The stack rides on the body through the shared ingest."""
    return _axi().ingest_reports(
        _post, _get, stack=_STACK, project_key=_project_key(project_dir),
        agent_id=agent_id, codec=JUNIT_CODEC, report_paths=report_paths,
        raw=raw, coverage_codec=LCOV_CODEC if coverage_paths else None,
        coverage_paths=coverage_paths, tier=tier, context=context,
        run_id=run_id, release=release, runner_exit=runner_exit)


def _ingest_rustc_stderr(project_dir, agent_id, stderr_text, kind="check", run_id=None,
                         release=None, cycle_id=None, runner_exit=None):
    """Helper: ingest rustc / clippy stderr to /api/v2/runs/compile. `run_id` is
    the OPEN run a test verb's compile fallback closes; `cycle_id` a `--cycle`
    the result is filed under. A `clippy` kind is a lint record: it carries
    the `clippy` format, the lint marker and clippy's exit (`runner_exit`).
    Returns the board's answer, `{}` when there was none."""
    err_count = stderr_text.count("error[E") + stderr_text.count("error: ")
    warn_count = stderr_text.count("warning:")
    payload = {
        "projectKey": _project_key(project_dir),
        "format": "rustc",
        "errors": stderr_text,
        "agentId": agent_id,
    }
    if kind == _CLIPPY_LINT:
        payload.update({"format": _CLIPPY_LINT, "lint": _CLIPPY_LINT,
                        "runnerExit": runner_exit})
    context = _axi().cycle_context(_run_context(), cycle_id)
    if context:
        payload["context"] = context
    if run_id:
        payload["runId"] = run_id
    resp = _axi().post_ingest(_post, "/api/v2/runs/compile", payload, stack=_STACK,
                              release=release)
    print(
        f"ingest compile ({kind}): ok={resp.get('ok')} "
        f"errors={err_count} warnings={warn_count}",
        file=sys.stderr,
    )
    return resp or {}


def cmd_test(args, tier=None, kinds=None, profile=None):
    """cargo nextest run -p <crate> [--features ...] [-E EXPR] -P <profile>.
    With --agent the run streams through nextest and is closed from its
    stream (`_nextest_run`).

    §S6 — `profile` is a DECLARED nextest profile detected for a tier verb; it
    overrides `--profile` because on a declared cell the profile IS the
    declaration (`.config/nextest.toml`), not a call-site choice.

    CR-CRU-111 §S2/AC3 — `tier` is the tier the CALLER stated, and the only caller
    that can state one is a §S1 tier VERB, which passes it here as a parameter the
    way mvn's `unit`/`module` pass theirs to `_run_surefire_tier`. There is no
    `--tier` flag (AC11 retires the one CR-CRU-008's contract named). A crate, a
    filter expression and a nextest profile say nothing about the dependency the
    selected tests take, so absent a stated tier this run claims none and the
    server applies its own documented default.

    `kinds` is the nextest kind filter of a split tier (`unit`,
    `integration`), passed by the tier verb rather than flagged here: which
    binaries a tier means is a property of the tier, not of the call. With
    `kinds`, the profile the run takes is resolved here, before anything
    runs and on both paths (`_resolve_tier_profile`): a declared
    `[profile.<tier>]` replaces the kind filter, and an undeclared tier runs
    an explicit `--profile`, else a declared `ci`, else nextest's `default`.
    `--crate` stays OPTIONAL for those verbs — absent one the run is
    `--workspace`, cargo's own way to say "every crate" — so a tier verb never
    fails on argparse where cargo itself would have run."""
    project_dir = _resolve_project_dir(args.project_dir)
    if kinds is not None:
        profile, kinds, refusal = _resolve_tier_profile(args, tier, kinds,
                                                        project_dir)
        if refusal is not None:
            return _axi().refuse_tier_run(
                _emit_axi, tier,
                _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
                refusal)
    profile = profile or args.profile
    refused = _nextest_refusal(args, tier or "test", project_dir, profile)
    if refused is not None:
        return refused
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          "gated test run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        return _test_run(args, tier, kinds, profile, project_dir, identity)


def _test_run(args, tier, kinds, profile, project_dir, identity):
    """`cmd_test`'s run body, inside its gated-identity bracket. With an
    agent the run streams (`_nextest_run`); without one it runs `cargo
    nextest run` with nextest's human output on the terminal and files
    nothing.

    A kind-filter selection (`kinds`) is listed first, on both paths and
    before any run is opened: a list naming no test it selects is refused
    (`tier-selection-empty`), and the list is handed on to the streamed run,
    so the crate is listed once. Only a list whose sole tests are ignored is
    followed by a second, deciding one (`_selection_empty`). A list that
    fails is never an empty selection: the run goes on as before."""
    # §S1's one-document rule, as `_smoke_test` already applies it: a tier verb
    # runs THIS body, so the envelope must carry the verb the caller actually
    # invoked (`unit`, `integration`, `e2e`) and not the body's own name.
    verb = tier or "test"
    crate_selection = ["-p", args.crate] if args.crate else ["--workspace"]
    selection = crate_selection + ["-P", profile]
    if args.features:
        selection += ["--features", args.features]
    if getattr(args, "test", None):
        selection += ["--test", args.test]
    expression = _selection_expression(kinds, args.filter)
    if expression:
        selection += ["-E", expression]
    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", "12")
    listed, list_timing = None, None
    if kinds is not None:
        own_dir = _run_reports_dir(args, project_dir) or os.path.join(project_dir, "target")
        os.makedirs(own_dir, exist_ok=True)
        try:
            with _axi().abandon_trap(None):
                listed, list_timing = _list_selection(project_dir, selection, env,
                                                      own_dir)
                empty = (listed.returncode == 0
                         and _selection_empty(project_dir, selection, env,
                                              own_dir, list_timing))
        except _axi().RunAbandoned as abandoned:
            return _axi().emit_run_abandoned(verb, _project_key(project_dir),
                                             args.agent, None, abandoned, [],
                                             post_fn=_post)
        if empty:
            return _axi().refuse_tier_run(
                _emit_axi, verb, _axi_context(project_dir, agent_id=args.agent),
                _empty_selection_refusal(tier, kinds, args.filter),
                code=_axi().TIER_SELECTION_EMPTY_CODE)
    if not args.agent:
        cmd = (["cargo", "nextest", "run"] + selection
               + (["--no-fail-fast"] if args.no_fail_fast else []))
        print(f"[crucible] running: {' '.join(cmd)}", file=sys.stderr)
        try:
            with (_axi().abandon_trap(None),
                  _axi().hermetic_wrap(cmd, env,
                                       enabled=bool(getattr(args, "hermetic", False)),
                                       project_dir=project_dir) as wrapped):
                result = _run_logged(wrapped.cmd, project_dir, wrapped.env,
                                     getattr(args, "log", None))
        except _axi().RunAbandoned as abandoned:
            return _axi().emit_run_abandoned(verb, _project_key(project_dir), None,
                                             None, abandoned, [], post_fn=_post)
        print(f"[crucible] cargo nextest exit={result.returncode}", file=sys.stderr)
        return result.returncode
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    # CR-CRU-094 §S3 — PRE-FLIGHT, before nextest spawns and while `--cycle`
    # can still be supplied: ask the board whether this agent is bound and say
    # so on both channels if it is not. Best-effort — a failed lookup warns
    # about nothing and never delays the run. One implementation, shared.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=_run_context(), release=release)
    # A `unit` run that spends its wall clock waiting
    # says so in its own envelope; the shared check is scoped to `unit` by the
    # tier it is handed.
    return _nextest_run(
        verb, args, project_dir, identity, selection=selection, env=env,
        tier=tier, context=_run_context(), release=release,
        warnings=preflight_warnings,
        envelope=_streamed_envelope(verb, project_dir, args.agent, run_help=False),
        log_path=getattr(args, "log", None), measure_wall=True,
        listed=listed, list_timing=list_timing)


# ── cargo's own tier split, reachable from a tier verb ──────────────────────
#
# Nextest names the kind of every test binary: `lib`, `bin` and `proc-macro`
# hold a crate's in-crate `#[test]` functions, and `test` is a `tests/*.rs`
# integration target. A split tier selects its kinds with ONE `-E` element,
# composed `&` with the user's `--filter` (a second `-E` would widen the run,
# since nextest unions them). Cargo's target flags are not used: `--tests`
# also builds the lib and bins in test mode, and `--lib` misses bin and
# proc-macro tests. A project that declares `[profile.<tier>]` in
# `.config/nextest.toml` replaces the kind filter with its own declaration.

#: The kind filter of each split tier, one `-E` element each.
UNIT_KINDS = "kind(lib) | kind(bin) | kind(proc-macro)"
INTEGRATION_KINDS = "kind(test)"
#: The profile an undeclared tier runs when the project declares it, and
#: nextest's own profiles, which need no declaration (the first is the one an
#: undeclared tier falls back to).
_CI_PROFILE = "ci"
_NEXTEST_BUILTIN_PROFILES = ("default", "default-miri")


def cmd_unit(args):
    """UNIT tier — the crate's in-crate tests: its lib, bin and proc-macro
    binaries, unless `[profile.unit]` declares the tier."""
    return cmd_test(args, tier="unit", kinds=UNIT_KINDS)


def cmd_integration(args):
    """INTEGRATION tier — the crate's `tests/` targets, unless
    `[profile.integration]` declares the tier. `--test <name>` narrows the
    run to ONE of them."""
    return cmd_test(args, tier="integration", kinds=INTEGRATION_KINDS)


def _nextest_config(project_dir):
    """(PURE) Where a project declares its nextest profiles."""
    return os.path.join(project_dir, ".config", "nextest.toml")


def _declared_nextest_profiles(project_dir):
    """The profiles `.config/nextest.toml` declares, as `(names, None)`, or
    `(None, why)` when the file cannot be read, does not parse, or holds a
    `profile` key that is not a table. A project with no file declares
    none."""
    config = _nextest_config(project_dir)
    try:
        with open(config, "rb") as handle:
            profiles = tomllib.load(handle).get("profile", {})
    except FileNotFoundError:
        return set(), None
    except OSError as error:
        return None, (f"{config} cannot be read ({error}), so the profile this "
                      f"run takes cannot be resolved; nothing was run — fix "
                      f"{config}")
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as error:
        return None, (f"{config} does not parse ({error}), so the profile this "
                      f"run takes cannot be resolved; nothing was run — fix "
                      f"{config}")
    if not isinstance(profiles, dict):
        return None, (f"{config} sets `profile` to a {type(profiles).__name__}, "
                      f"not the `[profile]` table nextest reads its profiles "
                      f"from, so the profile this run takes cannot be "
                      f"resolved; nothing was run — fix {config}")
    return {name for name, body in profiles.items() if isinstance(body, dict)}, None


def _resolve_tier_profile(args, tier, kinds, project_dir):
    """The profile a split tier's run takes and the kind filter it keeps, as
    `(profile, kinds, None)`, or `(None, None, why)` when the run is refused.

    A declared `[profile.<tier>]` is the selection: the run takes `-P <tier>`
    and no kind filter, and an explicit `--profile` against it is refused. An
    undeclared tier keeps its kind filter and takes an explicit `--profile`
    the project declares or nextest builds in, else a declared `ci`, else
    nextest's `default`, always passed explicitly so a `NEXTEST_PROFILE` in
    the environment changes nothing."""
    declared, unreadable = _declared_nextest_profiles(project_dir)
    if declared is None:
        return None, None, unreadable
    config = _nextest_config(project_dir)
    explicit = getattr(args, "profile", None)
    if tier in declared:
        if explicit is not None:
            return None, None, (
                f"`{tier}` is declared by `[profile.{tier}]` in {config}, and a "
                f"declared tier always runs its declaration, so `--profile "
                f"{explicit}` is refused; nothing was run — drop --profile, or "
                f"remove `[profile.{tier}]`")
        return tier, None, None
    if explicit is None:
        fallback = _CI_PROFILE if _CI_PROFILE in declared else _NEXTEST_BUILTIN_PROFILES[0]
        return fallback, kinds, None
    if explicit in declared or explicit in _NEXTEST_BUILTIN_PROFILES:
        return explicit, kinds, None
    return None, None, (
        f"`--profile {explicit}` names a profile the project does not declare "
        f"and nextest does not build in; nothing was run — add "
        f"`[profile.{explicit}]` to {config}, or pass one of nextest's own: "
        f"{', '.join(_NEXTEST_BUILTIN_PROFILES)}")


def _selection_expression(kinds, user_filter):
    """(PURE) The run's one `-E` element: the kind filter narrowed by the
    user's `--filter`, either alone, or None for neither."""
    if kinds and user_filter:
        return f"({kinds}) & ({user_filter})"
    return kinds or user_filter or None


def _list_selection(project_dir, selection, env, own_dir, list_file=_LIST_FILE):
    """`cargo nextest list` over `selection`, its JSON written to
    `list_file` in the run's own directory (by default the run's own list
    file), inside a `ChildRunTiming` bracket whose figures the run folds into
    its own: `(listed, timing)`."""
    list_cmd = ["cargo", "nextest", "list", "--message-format", "json", *selection]
    with _axi().ChildRunTiming() as timing:
        print(f"[crucible] listing: {' '.join(list_cmd)}", file=sys.stderr)
        listed = _run_logged(list_cmd, project_dir, env, None, capture=True,
                             stdout_path=os.path.join(own_dir, list_file))
    return listed, timing


def _selection_empty(project_dir, selection, env, own_dir, list_timing):
    """Whether the run's own list (already written, and built) names no
    test its selection holds.

    nextest lists an ignored test as `ignored` before it reads the
    selection's expression, so a list with no match but an ignored test
    cannot say whether the selection holds it. Only then the selection is
    listed once more with `--run-ignored all`, which lists every test by the
    selection alone. That list only decides: it is kept in its own file and
    never handed on, and its time is folded into `list_timing`. A list that
    fails or cannot be read is never an empty selection."""
    named = _listed_tests(os.path.join(own_dir, _LIST_FILE))
    if named != (False, True):
        return named == (False, False)
    again, timing = _list_selection(project_dir, [*selection, "--run-ignored", "all"],
                                    env, own_dir, _RUN_IGNORED_LIST_FILE)
    list_timing.wall += timing.wall
    list_timing.cpu += timing.cpu
    if again.returncode != 0:
        return False
    named = _listed_tests(os.path.join(own_dir, _RUN_IGNORED_LIST_FILE))
    return named is not None and not named[0]


def _listed_tests(list_path):
    """What the nextest list at `list_path` names, as `(matching, ignored)`:
    whether a testcase's `filter-match` is `matches`, and whether one is a
    mismatch for its `#[ignore]` alone. None when the list cannot be read."""
    try:
        with open(list_path, encoding="utf-8") as handle:
            listed = json.load(handle)
    except (OSError, ValueError) as error:
        print(f"[crucible] WARN: the test list {list_path} could not be read "
              f"({error}); the selection is not checked for emptiness",
              file=sys.stderr)
        return None
    matches = list(_filter_matches(listed))
    return (any(m.get("status") == "matches" for m in matches),
            any(m.get("status") == "mismatch" and m.get("reason") == "ignored"
                for m in matches))


def _filter_matches(listed):
    """(PURE) Each testcase's `filter-match` in a parsed nextest list, `{}`
    for one that carries none."""
    suites = listed.get("rust-suites") if isinstance(listed, dict) else None
    for suite in suites.values() if isinstance(suites, dict) else ():
        cases = suite.get("testcases") if isinstance(suite, dict) else None
        for case in cases.values() if isinstance(cases, dict) else ():
            match = case.get("filter-match") if isinstance(case, dict) else None
            yield match if isinstance(match, dict) else {}


def _empty_selection_refusal(tier, kinds, user_filter):
    """(PURE) What a kind-filter selection that lists no test says."""
    narrowed = f", narrowed by --filter `{user_filter}`," if user_filter else ""
    return (f"`{tier}` selects its tests with the kind filter `{kinds}`"
            f"{narrowed} and `cargo nextest list` names no test it selects; "
            f"nothing was run — declare `[profile.{tier}]` in "
            f".config/nextest.toml to state this tier's tests yourself")


def cmd_check(args):
    """cargo check -p <crate> [--features ...]. If --agent passed, ingest stderr."""
    project_dir = _resolve_project_dir(args.project_dir)
    cmd = ["cargo", "check", "-p", args.crate]
    if args.tests:
        cmd += ["--tests"]
    if args.features:
        cmd += ["--features", args.features]
    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", "12")
    # CR-CRU-094 §S3 — `check` INGESTS the rustc errors on a failing compile,
    # so it is one of the five ingesting verbs the pre-flight covers; asked
    # before cargo spawns, while `--cycle` can still be supplied.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=_run_context())
    print(f"[crucible] running: {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, capture_output=True, text=True, cwd=project_dir, env=env)
    err_count = result.stderr.count("error[E") + result.stderr.count("error: ")
    warn_count = result.stderr.count("warning:")
    print(f"[crucible] cargo check exit={result.returncode} "
          f"errors={err_count} warnings={warn_count}", file=sys.stderr)
    ok = result.returncode == 0
    # §S2/§S13/§S15 — the compile gate returns the §S1 envelope on BOTH clean and
    # error compile; a failing check ingests the rustc errors (with run context)
    # and states the cycle the board answered them with.
    echoed = _AXI_UNSET
    if args.agent and not ok:
        echoed = _axi().echoed_cycle_id(_ingest_rustc_stderr(
            project_dir, args.agent, result.stderr, kind="check",
            cycle_id=getattr(args, "cycle", None)))
    legacy = f"check: ok={ok} exit={result.returncode}"
    _emit_axi("check", ok,
              {"exit": result.returncode, "help": _axi().HELP_STEPS["check"]},
              _axi_context(project_dir, agent_id=args.agent, cycle_id=echoed),
              preflight_warnings, legacy)
    return 0 if ok else (result.returncode or 1)


def cmd_clippy(args):
    """cargo clippy -p <crate> [--features ...] [--deny-warnings]. If --agent, ingest stderr."""
    project_dir = _resolve_project_dir(args.project_dir)
    cmd = ["cargo", "clippy", "-p", args.crate]
    if args.tests:
        cmd += ["--tests"]
    if args.features:
        cmd += ["--features", args.features]
    if args.deny_warnings:
        cmd += ["--", "-D", "warnings"]
    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", "12")
    # `clippy` files a lint result, so it makes the pre-flight every filing
    # verb makes, before cargo spawns.
    cycle = getattr(args, "cycle", None)
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent, cycle_id=cycle,
        context=_run_context())
    # §S3 — the human narration is interactive-only (stderr); stdout carries the
    # §S1 envelope ALONE (this is the CR-CRU-046 deferral, now closed).
    print(f"[crucible] running: {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, capture_output=True, text=True, cwd=project_dir, env=env)
    err_count = result.stderr.count("error[E") + result.stderr.count("error: ")
    warn_count = result.stderr.count("warning:")
    print(f"[crucible] cargo clippy exit={result.returncode} "
          f"errors={err_count} warnings={warn_count}", file=sys.stderr)
    ok = result.returncode == 0
    warnings = list(preflight_warnings)
    # A cargo killed by a signal exits, posts and reports `128 + <signal>`.
    rc = _axi().lint_exit_code(result.returncode)
    echoed = _AXI_UNSET
    if args.agent:
        resp = _ingest_rustc_stderr(
            project_dir, args.agent, result.stderr, kind="clippy", cycle_id=cycle,
            runner_exit=rc)
        echoed = _axi().echoed_cycle_id(resp)
        if not resp.get("ok"):
            warnings.append(_axi().ingest_failed_warning("clippy", _base_url()))
    # §S1 — the lint WARNING count is `lints`, never `warnings`: `emit_axi`
    # unconditionally overwrites `axi["warnings"]` with the STRUCTURED warnings
    # list, so a result field of that name would be clobbered by it.
    _emit_axi("clippy", ok,
              {"exit": rc, "errors": err_count, "lints": warn_count,
               "help": _clippy_help(ok, err_count, warn_count, args.crate)},
              _axi_context(project_dir, agent_id=args.agent, cycle_id=echoed), warnings,
              f"clippy: ok={ok} exit={rc} "
              f"errors={err_count} warnings={warn_count}")
    return rc


def cmd_workspace_clippy(args):
    """Standalone workspace clippy — the pre-merge gate's fail-fast step 1, runnable
    on its own (one-pass debt discovery / hotfix verification without the coverage
    run). Same invocation, same ingest."""
    project_dir = _resolve_project_dir(args.project_dir)
    # It files a lint result, so it makes the pre-flight before cargo spawns.
    cycle = getattr(args, "cycle", None)
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent, cycle_id=cycle,
        context=_run_context())
    gate = _clippy_workspace_gate(project_dir, args.agent, cycle_id=cycle)
    ok = gate["exit"] == 0
    _emit_axi("workspace-clippy", ok,
              {"exit": gate["exit"], "errors": gate["errors"], "lints": gate["lints"],
               "help": _clippy_help(ok, gate["errors"], gate["lints"], "the workspace")},
              _axi_context(project_dir, agent_id=args.agent, cycle_id=gate["cycleId"]),
              list(preflight_warnings) + gate["warnings"],
              f"workspace-clippy: ok={ok} exit={gate['exit']} "
              f"errors={gate['errors']} warnings={gate['lints']}")
    return gate["exit"]


def _clippy_workspace_gate(project_dir, agent, cycle_id=None):
    """Workspace `cargo clippy --all-targets --all-features -- -D warnings` gate step.

    Runs as the FIRST, fail-fast step of the pre-merge gate (before the expensive
    llvm-cov coverage run). With `-D warnings` every clippy lint becomes a hard
    error, so a non-zero return aborts the gate. This closes the gap that let
    CR-NAI-297 ship a `needless_return` (CR-200 geo) + `nonminimal_bool` / unused
    imports through a green gate: nextest + llvm-cov never enforce clippy lints, so
    a crate could be test-green yet fail `clippy -D warnings` (and break any
    downstream crate built with `-D warnings`). Ingests stderr to Crucible if `agent`.

    CR-CRU-058 §S1 — this helper NEVER emits: it is a STEP of two envelope-owning
    verbs (`workspace-clippy` standalone, and `pre-merge-gate`'s fail-fast step 0),
    and each must put exactly ONE document on stdout. It returns the measured
    state — `{exit, errors, lints, warnings, cycleId}`, `cycleId` the cycle
    the board answered the filing with — and its caller emits.
    `cycle_id` is a `--cycle` the lint result is filed under.
    """
    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", WORKSPACE_BUILD_JOBS)  # full-workspace compile — see constant
    cmd = list(_WORKSPACE_CLIPPY_CMD)
    # §S3 — every human line here is interactive-only; stdout is the envelope's.
    print(f"[crucible:clippy-gate] running: {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, capture_output=True, text=True, cwd=project_dir, env=env)
    err_count = result.stderr.count("error[E") + result.stderr.count("error: ")
    warn_count = result.stderr.count("warning:")
    print(f"[crucible:clippy-gate] cargo clippy exit={result.returncode} "
          f"errors={err_count} warnings={warn_count}", file=sys.stderr)
    warnings = []
    # A cargo killed by a signal is `128 + <signal>` in the post and the exit.
    exit_code = _axi().lint_exit_code(result.returncode)
    echoed = _AXI_UNSET
    if agent:
        resp = _ingest_rustc_stderr(project_dir, agent, result.stderr, kind="clippy",
                                    cycle_id=cycle_id, runner_exit=exit_code)
        echoed = _axi().echoed_cycle_id(resp)
        if not resp.get("ok"):
            warnings.append(_axi().ingest_failed_warning("workspace clippy",
                                                         _base_url()))
    if result.returncode != 0:
        tail = "\n".join(result.stderr.strip().splitlines()[-25:])
        print(f"[crucible:clippy-gate] ⛔ ABORT — clippy -D warnings failed:\n{tail}",
              file=sys.stderr)
    return {"exit": exit_code, "errors": err_count, "lints": warn_count,
            "warnings": warnings, "cycleId": echoed}


def _disk_free_g(mount="/home"):
    """Free GB on `mount` as an int, or None if undeterminable."""
    try:
        df = subprocess.run(["df", "-BG", mount], capture_output=True, text=True)
        parts = df.stdout.strip().splitlines()[-1].split()
        v = parts[3].rstrip("G")
        return int(v) if v.isdigit() else None
    except Exception:
        return None


def _disk_guard(label, project_dir, need_free_g):
    """Pre-heavy-run disk DECISION (user-directed 2026-05-31). Call AFTER the caller's
    `cargo clean`, so the measurement reflects real post-clean headroom rather than a
    false alarm from a full target/ that is about to be wiped. If free < need_free_g,
    attempt best-effort reclaim (cargo cache registry hygiene) and re-measure; if STILL
    short, return False so the caller HARD-ABORTS before ENOSPC wastes a long build
    (CR-245). Returns True when it is safe to proceed.

    btrfs/snapper note: on a snapshotted /home, `cargo clean` frees extents that stay
    pinned by snapshots until they roll/are deleted (root-only), so df can under-report
    reclaimable space. The guard keys on df free (the true ENOSPC constraint) and points
    at snapper in its abort message.
    """
    free = _disk_free_g()
    if free is None:
        print(f"[crucible:{label}] disk check unavailable — proceeding", file=sys.stderr)
        return True
    print(f"[crucible:{label}] free /home: {free}G (need >= {need_free_g}G)", file=sys.stderr)
    if free >= need_free_g:
        return True
    print(f"[crucible:{label}] low disk — best-effort reclaim (cargo cache --autoclean)",
          file=sys.stderr)
    subprocess.run(["cargo", "cache", "--autoclean"], cwd=project_dir, capture_output=True)
    free2 = _disk_free_g()
    print(f"[crucible:{label}] free after reclaim: {free2}G", file=sys.stderr)
    if free2 is not None and free2 >= need_free_g:
        return True
    print(
        f"[crucible:{label}] ⛔ ABORT — {free2}G free on /home < {need_free_g}G needed for a full\n"
        f"  --all-features coverage / e2e run (CR-245 ENOSPC guard). Reclaim FIRST, then re-run:\n"
        f"    cargo sweep --time 3        # drop stale target artifacts\n"
        f"    cargo cache --autoclean     # ~/.cargo registry hygiene\n"
        f"    sudo snapper -c home list   # btrfs snapshots pin freed extents (root-only)\n"
        f"  (lower the floor with --min-free-g N on a smaller disk.)",
        file=sys.stderr,
    )
    return False


def _reclaim_disk(project_dir, label):
    """Post-heavy-run reclaim (user-directed 2026-05-31): `cargo clean` to release the
    freshly-built --all-features + llvm-cov target/ (~100-200G) on completion of a full
    regression / e2e gate. On btrfs/snapper the files are removed immediately (and won't
    be re-snapshotted), though df may lag until snapshots roll."""
    before = _disk_free_g()
    print(f"[crucible:{label}] post-run reclaim: cargo clean", file=sys.stderr)
    subprocess.run(["cargo", "clean"], cwd=project_dir, capture_output=True)
    after = _disk_free_g()
    if before is not None and after is not None:
        delta = after - before
        if delta > 0:
            print(f"[crucible:{label}] reclaimed ~{delta}G — free now {after}G",
                  file=sys.stderr)
        else:
            print(f"[crucible:{label}] target/ cleaned; df free {after}G "
                  f"(btrfs/snapper may pin freed extents until snapshots roll)",
                  file=sys.stderr)


def cmd_smoke_test(args):
    """Raw workspace nextest run (no llvm-cov). Per rust-orchestration.md (Pre-merge gate, smoke×2).

    Steps: (optional cargo clean) → (optional docker-up) → cargo nextest run
    --workspace [--all-features|--features X] -P <profile> --no-fail-fast,
    streamed to the board and filed from its nextest stream. NO coverage.
    """
    project_dir = _resolve_project_dir(args.project_dir)
    _refuse_unattributed(args, project_dir)
    # The gate-lock and disk-guard refusals come FIRST, outside the identity
    # bracket, as `cmd_workspace_regression` orders them: a run refused
    # before it starts opens no identity, so it posts nothing. The streamed
    # run's own checks come before them.
    refused = (_nextest_refusal(args, "smoke-test", project_dir, args.profile)
               or _smoke_refusal(args, "smoke-test", project_dir))
    if refused is not None:
        return refused
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          "gated smoke-test run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        return _smoke_run(args, "smoke-test", project_dir, identity)


def _smoke_run_tier(verb, profile):
    """CR-CRU-111 §S3/AC12 (PURE) — the tier a smoke drive of this client ran,
    from the two facts that decide it: which verb drove it, and which nextest
    profile it ran under.

    `docker-e2e-gate` brings a compose stack up and runs the docker-infra
    profile against it, and `smoke-test --profile e2e` is that same run — the
    profile's name, the verb's name and a live service all agree, so both are
    `e2e`. The default drive (`-P ci`) is `cargo nextest run --workspace`,
    which covers every crate's `tests/` integration targets: it takes real
    dependencies, so it is `integration` and on no reading a `unit` run. Before
    this these bodies sent no tier at all and the server's `?? unit` default
    recorded the docker e2e gate as a unit run."""
    return "e2e" if verb == "docker-e2e-gate" or profile == "e2e" else "integration"


def _smoke_test(args, verb):
    """The smoke run, refusals then body, for `docker-e2e-gate` (CR-CRU-058
    §S1): `verb` names the envelope this run belongs to, so the wrapper's stdout
    carries ONE document under its OWN verb rather than the inner verb's. As
    `cmd_smoke_test` does, it opens its gated identity only after the
    refusals, so a refused run posts nothing; `--cycle` binds that identity,
    and its narration observes it. The identity is removed at the end only
    when this run's heartbeat created the agent row."""
    project_dir = _resolve_project_dir(args.project_dir)
    _refuse_unattributed(args, project_dir)
    refused = (_nextest_refusal(args, verb, project_dir, args.profile)
               or _smoke_refusal(args, verb, project_dir))
    if refused is not None:
        return refused
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          f"gated {verb} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        return _smoke_run(args, verb, project_dir, identity)


def _refuse_unattributed(args, project_dir):
    """The run-attribution refusal, before anything a run does: the gate lock,
    `cargo clean`, the docker bring-up and the runner itself."""
    _axi().refuse_unattributed_run(
        _get, _project_key(project_dir), getattr(args, "agent", None),
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=_run_context())


def _smoke_refusal(args, verb, project_dir):
    """The smoke run's pre-run checks, shared by `smoke-test` and
    `docker-e2e-gate`: the gate lock, the optional `cargo clean`, then the disk
    guard. Returns the refused run's exit code after emitting its envelope, or
    None to proceed. Nothing here touches the board."""
    # crucible OWNS the gate-lock FILE: refuse to start if one is already present
    # (no double-runs in a CR/track), else create it + auto-remove on exit/kill.
    if not _acquire_gate_lock(project_dir, getattr(args, "agent", None)):
        _emit_axi(verb, False, {"help": _gate_locked_help(verb)},
                  _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
                  [_gate_locked_warning(verb)],
                  f"{verb}: ok=False — gate-locked")
        return 75  # gate-locked — another regression/smoke run is in progress (retry)

    if args.clean:
        print("[smoke-test] cargo clean (workspace)", file=sys.stderr)
        subprocess.run(["cargo", "clean"], cwd=project_dir, capture_output=True)

    # Disk DECISION before the heavy --all-features e2e/smoke run (user-directed
    # 2026-05-31): measured AFTER any clean. Hard-abort (rc 2) if a full run can't
    # fit, rather than ENOSPC mid-build. No post-run reclaim here — smoke / docker-
    # e2e deliberately reuses the --all-features build across runs (unless --clean).
    if args.all_features and not _disk_guard("smoke-test", project_dir,
                                             getattr(args, "min_free_g", 80)):
        _emit_axi(verb, False,
                  {"help": _disk_abort_help(verb,
                                            getattr(args, "min_free_g", 80))},
                  _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
                  [_disk_abort_warning(verb)],
                  f"{verb}: ok=False — aborted by the disk guard")
        return 2
    return None


def _smoke_run(args, verb, project_dir, identity=None):
    """The smoke run body after `_smoke_refusal` let it proceed, shared by
    `smoke-test` and `docker-e2e-gate`. `identity` is the caller's gated-run
    identity when it opened one, observed by every narration tick."""
    docker_brought_up = False
    if args.with_docker:
        up_args = argparse.Namespace(
            project_dir=args.project_dir,
            compose_file=args.compose_file,
            no_wait=True,
            # threaded from the caller so a non-kafka compose (qdrant/postgis e2e)
            # can bring up ITS services instead of the .env kafka CRUCIBLE_DOCKER_SERVICES.
            services=getattr(args, "services", None),
            all_services=getattr(args, "all_services", False),
        )
        # The STEP form (no envelope of its own) — this gate owns stdout.
        rc = _docker_up(up_args, project_dir)
        if rc != 0:
            print("[smoke-test] docker-up failed — aborting.", file=sys.stderr)
            _emit_axi(verb, False,
                      {"action": "up", "exit": rc, "help": _docker_help("up", False)},
                      _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
                      [_docker_up_failed_warning(verb)],
                      f"{verb}: ok=False exit={rc} — docker-up failed")
            return rc
        docker_brought_up = True

    smoke_rc = 1
    try:
        env = os.environ.copy()
        env.setdefault("CARGO_BUILD_JOBS", WORKSPACE_BUILD_JOBS)  # full-workspace compile — see constant
        if args.with_docker:
            # docker-e2e: hand the e2e tests the project's `.env` service environment
            # (REDIS_URL, broker/DB URLs, etc.) so container-dependent tests find the
            # compose-published services this gate just brought up. The docker-FREE
            # `-P ci` gate does NOT do this → service-dependent tests skip cleanly.
            # Real process env still wins (setdefault). General pattern, not redis-specific.
            for _k, _v in _read_env(project_dir).items():
                env.setdefault(_k, _v)
        selection = ["--workspace"]
        if args.all_features:
            selection += ["--all-features"]
        elif args.features:
            selection += ["--features", args.features]
        selection += ["-P", args.profile]
        # This run EARNS its tier: it is stated by the verb the caller drove
        # and the profile it ran under, never assumed from a path.
        tier = _smoke_run_tier(verb, args.profile)
        # §S1 — the release this run is filed under (None: a cycle's run).
        release = getattr(args, "release", None)
        # A gated identity carries `--cycle` as its binding; without one the
        # run's own context carries it.
        context = _axi().cycle_context(
            _run_context(), None if identity is not None else getattr(args, "cycle", None))
        # This body makes no pre-flight, so a release run's note rides
        # ahead of the run's own warnings, where the pre-flight's would.
        warnings = [_axi().release_run_note(release)] if release else []
        # The exit carries the runner's verdict and the filed run's, and a
        # refused ingest is never green.
        smoke_rc = _nextest_run(
            verb, args, project_dir, identity, selection=selection, env=env,
            tier=tier, context=context, release=release, warnings=warnings,
            envelope=_streamed_envelope(verb, project_dir, args.agent,
                                        exit_verdict=True))
    finally:
        if docker_brought_up:
            down_args = argparse.Namespace(
                project_dir=args.project_dir,
                compose_file=args.compose_file,
            )
            # STEP form — the teardown must not put a second document on stdout.
            _docker_down(down_args, project_dir)

    return smoke_rc


def cmd_workspace_regression(args, verb="workspace-regression", coverage=True,
                             name_unfiled=False):
    """Full workspace coverage regression — orchestrator pre-merge gate path.

    Steps: cargo clean → DISK GUARD (decide/abort) → the workspace listed and
    run under `cargo llvm-cov show-env`, streamed to the board through nextest
    → `cargo llvm-cov report --lcov --output-path <lcov-output>`, filed with
    the run (the lcov on a red run as on a green one; the board discards a red
    run's coverage) → POST-RUN RECLAIM.

    Disk hygiene (user-directed 2026-05-31): clean FIRST, then `_disk_guard` measures
    real post-clean headroom and HARD-ABORTS (rc 2) if a full coverage run can't fit —
    failing fast instead of ENOSPC mid-build (CR-245). On completion (any path) the
    fresh target/ is reclaimed via `cargo clean` unless --keep-target is passed.

    CR-CRU-058 §S1 — `verb` names the envelope this run belongs to: `pre-merge-gate`
    runs this body AS its regression step, so the gate's stdout must carry ONE
    document under the GATE's own verb, not the inner one's.

    With `coverage` off (a `regression` run without `--coverage`) the same run
    is coverage-free: no `cargo clean`, no llvm-cov and no post-run reclaim;
    the disk guard applies only to an `--all-features` build. The gate lock,
    the pre-flight, the gated identity and the ingest are the same.

    `name_unfiled` is set when this run IS the gate's whole answer (a gate
    that composes no declared suites): its envelope then names the run
    unreported when it was not filed. A composing gate names it itself.
    """
    retired = _refuse_retired_ignore_run_fail(args, verb)
    if retired is not None:
        return retired
    project_dir = _resolve_project_dir(args.project_dir)
    _refuse_unattributed(args, project_dir)
    refused = _nextest_refusal(args, verb, project_dir, args.profile,
                               coverage=coverage, gate=name_unfiled)
    if refused is not None:
        return refused
    # crucible OWNS the gate-lock FILE: refuse to start if one is already present
    # (no double-runs), else create it + auto-remove on exit/kill.
    if not _acquire_gate_lock(project_dir, getattr(args, "agent", None)):
        _emit_axi(verb, False, {"help": _gate_locked_help(verb)},
                  _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
                  [_gate_locked_warning(verb)],
                  f"{verb}: ok=False — gate-locked")
        return 75  # gate-locked — another regression/smoke run is in progress (retry)

    if coverage:
        print("[crucible] cargo clean (workspace)", file=sys.stderr)
        subprocess.run(["cargo", "clean"], cwd=project_dir, capture_output=True)

    min_free_g = getattr(args, "min_free_g", 80)
    # A coverage-free build is disk-heavy only with --all-features, as the
    # smoke run's guard treats it; the coverage build always is.
    guarded = coverage or args.all_features
    if guarded and not _disk_guard("workspace-regression", project_dir,
                                   min_free_g):
        # §S2 — a hard-abort BEFORE any cargo/network work is a genuinely
        # different state from a run that proceeded: its help[] points at
        # reclaiming disk, never at the regression's own successor verb.
        _emit_axi(verb, False, {"help": _disk_abort_help(verb, min_free_g)},
                  _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
                  [_disk_abort_warning(verb)],
                  f"{verb}: ok=False — aborted by the disk guard")
        return 2

    try:
        with _axi().gated_run(project_dir, getattr(args, "agent", None),
                              getattr(args, "cycle", None),
                              "gated workspace-regression run starting",
                              open_fn=_open_gate_identity,
                              close_fn=_close_gate_identity) as identity:
            return _workspace_regression_run(args, project_dir, verb, identity,
                                             coverage=coverage,
                                             name_unfiled=name_unfiled)
    finally:
        if coverage and not getattr(args, "keep_target", False):
            _reclaim_disk(project_dir, "workspace-regression")


#: The help of the retired `--ignore-run-fail`, on every verb that took it.
_IGNORE_RUN_FAIL_RETIRED_HELP = (
    "Retired: refused. A coverage run now always writes its lcov (`cargo "
    "llvm-cov report --failure-mode all`), whether or not a test failed.")


def _refuse_retired_ignore_run_fail(args, verb):
    """Refuse the retired `--ignore-run-fail`, before the board, the gate
    lock or cargo: a coverage run now always writes its lcov. Emits ONE
    `ok: false` envelope and answers its exit, or None when it was not given."""
    if not getattr(args, "ignore_run_fail", None):
        return None
    error = ("--ignore-run-fail is retired and refused: a coverage run now always "
             "writes its lcov (`cargo llvm-cov report --failure-mode all`), "
             "whether or not a test failed; nothing was run")
    _emit_axi(verb, False, {"error": error,
                            "help": [f"drop --ignore-run-fail and re-run {verb}",
                                     "status"]},
              _axi_context(_resolve_project_dir(args.project_dir),
                           agent_id=getattr(args, "agent", None)),
              [], f"{verb}: ok=False — {error}")
    return 1


def _workspace_selection(args):
    """The workspace run's selection: every crate, its features, its profile."""
    selection = ["--workspace"]
    if args.all_features:
        selection += ["--all-features"]
    elif args.features:
        selection += ["--features", args.features]
    return selection + ["-P", args.profile]


def _workspace_regression_run(args, project_dir, verb="workspace-regression",
                              identity=None, coverage=True, name_unfiled=False):
    """Build + run + close body (wrapped by cmd_workspace_regression's disk
    guard + post-run reclaim): the workspace listed, run and closed from its
    nextest stream (`_nextest_run`). With `coverage` on it assumes the
    workspace was already `cargo clean`ed, and lists and runs under
    llvm-cov's environment, filing the lcov `cargo llvm-cov report` writes at
    `--lcov-output`, passing or failing (the board discards a red run's
    coverage)."""
    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", WORKSPACE_BUILD_JOBS)  # full-workspace compile — see constant
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    # The pre-flight attribution check every other run verb makes, before the
    # run: an unbound run while the project has an active cycle is refused
    # here, and with no active cycle it carries `no-cycle`. A release run
    # keeps its own note instead and is never refused.
    warnings = ([_axi().release_run_note(release)] if release
                else _axi().preflight_cycle_warnings(
                    _get, _project_key(project_dir), args.agent,
                    cycle_id=getattr(args, "cycle", None), context=_run_context()))
    # This body runs the WHOLE workspace under nextest, which is what
    # `regression` means: classification is by the tier of the RUN, never by
    # the enclosing verb's name, so a gate verb that drives this body files a
    # regression too. A gate whose one whole-suite run was not filed names
    # that suite unreported (`name_unfiled`), as a composed gate does.
    return _nextest_run(
        verb, args, project_dir, identity, selection=_workspace_selection(args),
        env=env, tier="regression", context=_run_context(), release=release,
        warnings=warnings, gate=name_unfiled,
        coverage_output=args.lcov_output if coverage else None,
        log_path=getattr(args, "log", None),
        envelope=_streamed_envelope(verb, project_dir, args.agent,
                                    coverage=True))


def _clean_stale_bind_mounts(project_dir):
    """Remove host bind-mount files left from prior compose runs that may have
    non-UID-1000 ownership (per rust-orchestration.md (Disk hygiene — bind-mounts)). Paths are read from
    CRUCIBLE_BIND_MOUNT_PATHS in .env (comma/space-separated); no-op if unset, so
    this is harmless for projects that don't use bind mounts."""
    raw = _read_env(project_dir).get("CRUCIBLE_BIND_MOUNT_PATHS", "")
    candidates = [p for p in raw.replace(",", " ").split() if p]
    for path in candidates:
        if not os.path.exists(path):
            continue
        try:
            for entry in os.listdir(path):
                full = os.path.join(path, entry)
                try:
                    if os.path.isfile(full):
                        os.remove(full)
                except PermissionError:
                    # File owned by a prior container UID; use a throwaway
                    # alpine container to chmod + delete.
                    subprocess.run(
                        ["docker", "run", "--rm", "-v", f"{path}:/data", "alpine",
                         "sh", "-c", "chmod -R 0777 /data && rm -rf /data/*"],
                        capture_output=True,
                    )
                    break
        except PermissionError:
            # pi-lens-ignore: python-empty-except — best-effort hygiene: a bind-mount dir this user cannot list is left as it is and the run goes on
            pass


def _compose_args(arg_value, project_dir, missing_ok):
    """Build the `-f <path>` prefix (or [] for docker auto-discovery). Returns
    (compose_args, error_rc): error_rc is None on success, an int to return on failure."""
    compose_file = _resolve_compose_file(arg_value, project_dir)
    if not compose_file:
        return [], None  # no -f → docker compose auto-discovers compose.yaml in project_dir
    compose_path = compose_file if os.path.isabs(compose_file) else os.path.join(project_dir, compose_file)
    if not os.path.exists(compose_path):
        if missing_ok:
            print(f"[crucible] compose file absent, skipping: {compose_path}",
                  file=sys.stderr)
            return [], 0
        print(f"[crucible] ERROR: compose file not found: {compose_path}", file=sys.stderr)
        return [], 1
    return ["-f", compose_path], None


def cmd_docker_up(args):
    """`docker compose up -d --wait` + the §S1 envelope (action + outcome)."""
    project_dir = _resolve_project_dir(args.project_dir)
    rc = _docker_up(args, project_dir)
    ok = rc == 0
    _emit_axi("docker-up", ok,
              {"action": "up", "exit": rc, "help": _docker_help("up", ok)},
              _axi_context(project_dir), [],
              f"docker-up: ok={ok} exit={rc}")
    return rc


def _docker_up(args, project_dir):
    """The compose bring-up itself — NO envelope, so the gate verbs that use it
    as a STEP (`smoke-test --with-docker`, `docker-e2e-gate`) keep exactly one
    document on stdout (CR-CRU-058 §S1/§S3). `cmd_docker_up` emits."""
    compose_args, err = _compose_args(args.compose_file, project_dir, missing_ok=False)
    if err is not None:
        return err
    _clean_stale_bind_mounts(project_dir)
    env = os.environ.copy()
    env.setdefault("UID", str(os.getuid()))
    env.setdefault("GID", str(os.getgid()))

    # Resolve which services to bring up: --services > CRUCIBLE_DOCKER_SERVICES in
    # .env > all services. `--all-services` forces "all", overriding any .env subset.
    cmd = ["docker", "compose", *compose_args, "up", "-d"]
    if not args.no_wait:
        cmd += ["--wait"]
    if not args.all_services:
        services = _resolve_services(args.services, project_dir)
        if services:
            cmd += services
    # §S3 — the compose narration AND the compose child's own stdout are
    # interactive-only; stdout belongs to the envelope alone.
    print(f"[docker] {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, cwd=project_dir, env=env, stdout=sys.stderr)
    if result.returncode != 0:
        print(f"[docker] up failed: exit={result.returncode}", file=sys.stderr)
        return result.returncode
    print("[docker] up OK", file=sys.stderr)
    return 0


def cmd_docker_down(args):
    """`docker compose down -v` + the §S1 envelope (action + outcome)."""
    project_dir = _resolve_project_dir(args.project_dir)
    rc = _docker_down(args, project_dir)
    ok = rc == 0
    _emit_axi("docker-down", ok,
              {"action": "down", "exit": rc, "help": _docker_help("down", ok)},
              _axi_context(project_dir), [],
              f"docker-down: ok={ok} exit={rc}")
    return rc


def _docker_down(args, project_dir):
    """The compose teardown itself — NO envelope (same step-vs-verb split as
    `_docker_up`); `cmd_docker_down` emits."""
    compose_args, err = _compose_args(args.compose_file, project_dir, missing_ok=True)
    if err is not None:
        return err
    cmd = ["docker", "compose", *compose_args, "down", "-v"]
    print(f"[docker] {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, cwd=project_dir, stdout=sys.stderr)
    print(f"[docker] down exit={result.returncode}", file=sys.stderr)
    return result.returncode


def _gate_scope_inputs(args):
    """What this client's gate scopes by, handed both to `pre-merge-gate`
    and to `scope`, so the two answer from one place: the workspace's
    crates scope a `--scope` gate, with or without a map."""
    return {"surface": _TIER_DECLARATION_SURFACE, "stack": _STACK,
            "project_dir": lambda: _resolve_project_dir(args.project_dir),
            "graph": lambda: _cargo_crate_graph(
                _resolve_project_dir(args.project_dir))}


def cmd_scope(args):
    """What `pre-merge-gate --scope` would select for the current change,
    with nothing run and nothing filed: each narrowed suite decided by the
    gate's own listing check. Delegates to the shared implementation."""
    return _axi().answer_gate_scope(
        args, project_key_fn=lambda a: _project_key(
            _resolve_project_dir(getattr(a, "project_dir", None))),
        ran_whole=lambda suite, crates: _listed_ran_whole(
            args, suite.target, crates),
        **_gate_scope_inputs(args))


def _default_agent(p):
    """No `--agent` on `scope`: its listing is written where a run with no
    agent writes it."""
    p.set_defaults(agent=None)


def cmd_pre_merge_gate(args):
    """ORCHESTRATOR pre-merge gate — docker-FREE.

    Runs workspace-regression --all-features under -P ci. The ci profile's
    default-filter (.config/nextest.toml) excludes the docker-infra tier
    (E2E_SET) so this gate needs NO docker and is deterministic, while STILL
    running every in-process full-boot e2e test (NaiApp/DevApp boot tests — the
    wiring-gap detectors are docker-free and are NOT in E2E_SET).

    Docker-dependent connector/build tests run separately via `docker-e2e-gate`
    — mandatory for CRs whose gap-analysis flags boot/connector/Bridge/provider
    wiring, and at pre-release. See rust-orchestration.md (Pre-merge gate / E2E gate).

    Step 0 (default-on, fail-fast): the shared lint stage runs BEFORE the coverage
    regression — the project's declared `[lint]`, else the workspace `clippy
    --all-targets --all-features -- -D warnings` — so a lint failure aborts the
    gate without paying for the full llvm-cov build. The workspace was cleaned to
    zero `-D warnings` by CR-NAI-305 (2026-06-05), so this is enforced by default;
    pass `--skip-lint` (or its older name `--skip-clippy`) only for a deliberate
    bypass.
    """
    # A gate scoped to named suites that cannot run as asked is refused before
    # anything else.
    _axi().refuse_unrunnable_scoped_gate(
        args, get=_get,
        project_key=lambda: _project_key(_resolve_project_dir(args.project_dir)),
        **_gate_scope_inputs(args))
    project_dir = _resolve_project_dir(args.project_dir)
    # The gate files from its first step on (lint files a lint result), so an
    # unattributed gate is refused before that step.
    _axi().refuse_unattributed_run(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=_run_context())
    # The streamed run's checks come before the lint stage: a gate that
    # cannot stream runs nothing, and so records nothing.
    refused = _nextest_refusal(args, "pre-merge-gate", project_dir, args.profile,
                               coverage=True, gate=True)
    if refused is not None:
        return _axi().refuse_before_suites(refused)
    stopped = _axi().gate_lint_stage(args, project_dir, _ops(), stack=_STACK,
                                     agent_id=args.agent, verb="pre-merge-gate",
                                     default=_workspace_lint_default())
    if stopped is None:
        # The declared unit-check stage follows lint, in lint's directory.
        stopped = _axi().gate_unit_check_stage(
            args, project_dir, _ops(), agent_id=args.agent,
            verb="pre-merge-gate")
    if stopped is not None:
        return stopped

    ws_args = argparse.Namespace(
        project_dir=args.project_dir,
        agent=args.agent,
        all_features=True,
        features=None,
        profile=args.profile,
        lcov_output=args.lcov_output,
        nextest_health=getattr(args, "nextest_health", None),
        min_free_g=getattr(args, "min_free_g", 80),
        keep_target=getattr(args, "keep_target", False),
        release=getattr(args, "release", None),
        cycle=getattr(args, "cycle", None),
        # The gate's own suite runs hermetically when the gate was asked to.
        hermetic=bool(getattr(args, "hermetic", False)),
    )
    # CR-CRU-112 §S1/§S2 — ADDITIVE: this client's own workspace regression
    # always runs, and every declared profile it covers is a SUBSET of that run
    # rather than a replacement for it, so the gate's `suites[]` names them
    # beside it.
    # §S1 (CR-CRU-058) — that body emits under THIS gate's verb, so the gate
    # puts exactly one envelope on stdout under the name the caller invoked.
    return _axi().gate_regression(
        args, surface=_TIER_DECLARATION_SURFACE, stack=_STACK,
        verb="pre-merge-gate",
        # A `.config/nextest.toml` profile declaration is a NAME and carries no
        # command, so it can name no other stack: every suite declared here is
        # this client's own, and there is nothing to dispatch.
        dispatch=None,
        whole_suite=lambda: cmd_workspace_regression(ws_args,
                                                     verb="pre-merge-gate"),
        # With no declared suite that run IS the gate: its envelope names it
        # unreported when it was not filed (the composition names it itself).
        whole_suite_alone=lambda: cmd_workspace_regression(
            ws_args, verb="pre-merge-gate", name_unfiled=True),
        # A profile a gate scoped by its change selected runs on its own, as
        # its tier verb runs it: `cargo nextest run -P <profile>`, filed under
        # its tier, without coverage, narrowed to the crates the change
        # reaches.
        run_suite=lambda suite: _run_declared_nextest_profile(
            _gate_suite_args(args, _narrowed_suite_crates(args, suite.target)),
            suite.tier, suite.target),
        context=_axi_context(project_dir, agent_id=args.agent),
        crucible_url=_base_url)


def _gate_suite_args(args, crates=None):
    """The arguments one declared profile's run takes inside the gate: the
    gate's agent, cycle, release, reports and checked board health, over the
    whole workspace, narrowed by `-E` to `crates` and every crate depending
    on them when the gate's change placed any."""
    return argparse.Namespace(
        project_dir=args.project_dir, agent=args.agent, crate=None,
        features=None, filter=_rdeps_filter(crates), test=None,
        no_fail_fast=False, log=None,
        profile=None, reports=getattr(args, "reports", None),
        nextest_health=getattr(args, "nextest_health", None),
        cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
        hermetic=bool(getattr(args, "hermetic", False)))


def _narrowed_suite_crates(args, profile):
    """The crates a scoped gate narrows the suite run by `profile` to, or
    None when it runs whole.

    A narrowing is listed first (`cargo nextest list -E <rdeps> -P
    <profile>`): when nextest names no test it would run there, the suite
    runs whole rather than fail on nextest's "no tests to run", and the
    gate's scope statement says why. A list that fails or cannot be read
    keeps the narrowing, so the run itself reports what went wrong."""
    crates = _axi().gate_scope_units(profile)
    if _rdeps_filter(crates) is None:
        return None
    why = _listed_ran_whole(args, profile, crates)
    if why is None:
        return crates
    _axi().gate_scope_ran_whole(profile, why)
    return None


def _listed_ran_whole(args, profile, crates):
    """Why the suite run by `profile`, narrowed to `crates` and every crate
    depending on them, runs whole instead, or None when it runs narrowed:
    `cargo nextest list -E <rdeps> -P <profile>` names no test it would run
    there. A list that fails or cannot be read keeps the narrowing. The one
    check both the scoped gate and `scope` make; it lists tests and runs
    none."""
    expression = _rdeps_filter(crates)
    project_dir = _resolve_project_dir(args.project_dir)
    own_dir = (_run_reports_dir(_gate_suite_args(args), project_dir)
               or os.path.join(project_dir, "target"))
    os.makedirs(own_dir, exist_ok=True)
    selection = ["--workspace", "-P", profile, "-E", expression]
    env = os.environ.copy()
    env.setdefault("CARGO_BUILD_JOBS", "12")
    listed, _timing = _list_selection(project_dir, selection, env, own_dir,
                                      _SCOPE_LIST_FILE)
    if listed.returncode != 0:
        return None
    named = _listed_tests(os.path.join(own_dir, _SCOPE_LIST_FILE))
    if named is None or named[0]:
        return None
    return (f"ran whole: the crates the change reaches ({', '.join(crates)}) "
            f"and their dependents hold no test this suite runs, since `cargo "
            f"nextest list -E '{expression}' -P {profile}` names none, so "
            f"narrowing it would fail on nextest's \"no tests to run\"")


def _rdeps_filter(crates):
    """(PURE) The filterset selecting the tests of `crates` and of every
    crate depending on them, or None for none."""
    if not crates:
        return None
    return " | ".join(f"rdeps({crate})" for crate in crates)


def _cargo_crate_graph(project_dir):
    """The workspace's crates as a scoped gate's graph: each member's name
    mapped to its directory and the members it depends on, read from
    `cargo metadata --format-version 1 --no-deps`. A crate at the workspace
    root holds only its own sources (`_ROOT_CRATE_SOURCES`), so the root
    `Cargo.toml`, `Cargo.lock`, `.cargo/`, toolchain files, READMEs and CI
    files lie in no crate. Raises the core's `DeclarationRefused` when cargo
    cannot answer it."""
    cmd = ["cargo", "metadata", "--format-version", "1", "--no-deps",
           "--manifest-path", os.path.join(project_dir, "Cargo.toml")]
    unreadable = ["run the gate in a cargo workspace cargo can read",
                  "or drop --scope to run the full gate"]
    try:
        done = subprocess.run(cmd, cwd=project_dir, capture_output=True,
                              text=True, check=False)
    except OSError as error:
        raise _axi().DeclarationRefused(
            f"cargo could not be run ({error}), so the workspace's crates "
            f"cannot be read", unreadable) from error
    if done.returncode != 0:
        raise _axi().DeclarationRefused(
            f"`{' '.join(cmd)}` failed: {done.stderr.strip()[-500:]}",
            unreadable)
    try:
        metadata = json.loads(done.stdout)
        members = set(metadata["workspace_members"])
        packages = [p for p in metadata["packages"] if p["id"] in members]
        root = os.path.realpath(metadata.get("workspace_root") or project_dir)
    except (ValueError, KeyError, TypeError) as error:
        raise _axi().DeclarationRefused(
            f"`{' '.join(cmd)}` answered no workspace cargo describes "
            f"({error})", unreadable) from error
    names = {package["name"] for package in packages}
    graph = {}
    for package in packages:
        directory = os.path.dirname(package["manifest_path"])
        graph[package["name"]] = {
            "dir": directory,
            "deps": sorted({dep["name"] for dep in package.get("dependencies") or ()
                            if dep.get("name") in names and dep.get("source") is None}),
        }
        if os.path.realpath(directory) == root:
            graph[package["name"]]["holds"] = _root_crate_holds
    return graph


#: The directories and file a crate at the workspace root holds: its own
#: sources, never the workspace's files beside them.
_ROOT_CRATE_SOURCES = ("src", "tests", "benches", "examples")


def _root_crate_holds(relative):
    """(PURE) Whether the crate at the workspace root holds `relative`, a
    path relative to the root: one under `src/`, `tests/`, `benches/` or
    `examples/`, or `build.rs`."""
    parts = relative.split("/")
    if len(parts) == 1:
        return parts[0] == "build.rs"
    return parts[0] in _ROOT_CRATE_SOURCES


def cmd_docker_e2e_gate(args):
    """ORCHESTRATOR docker-e2e gate.

    Brings docker up, runs ONLY the docker-infra tier (-P e2e default-filter in
    .config/nextest.toml) as a RAW nextest run (no llvm-cov — e2e runs connector
    subprocesses that instrumentation can't reach, so coverage signal is ~0 and
    instrumentation only masks timing races), brings docker down (always), and
    streams the run to the board. Thin wrapper over smoke-test with profile=e2e + docker forced on.

    NOT part of the per-cycle or default pre-merge gate. Run it when the gap analysis
    flags NaiApp boot / connector registration / Bridge / provider wiring (only
    real infra surfaces those wiring gaps), and at pre-release as the catch-all.
    Reuses the pre-merge-gate --all-features build unless --clean is passed.
    """
    smoke_args = argparse.Namespace(
        project_dir=args.project_dir,
        agent=args.agent,
        all_features=True,
        features=None,
        clean=args.clean,
        with_docker=True,
        compose_file=args.compose_file,
        profile="e2e",
        # let a non-kafka compose (qdrant/postgis) override the .env kafka service subset
        services=getattr(args, "services", None),
        all_services=getattr(args, "all_services", False),
        # CR-CRU-064 §S6 — thread the caller's disk-guard floor through; without
        # this `_smoke_test` fell back to an unconditional 80 for this verb.
        min_free_g=getattr(args, "min_free_g", 80),
        cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
    )
    # §S1 — same one-document rule as pre-merge-gate: the shared smoke body
    # emits under `docker-e2e-gate`, the verb the caller actually invoked.
    return _smoke_test(smoke_args, "docker-e2e-gate")


# ── CR-CRU-030 §S2/§S4/§S6/§S7 — plan / cycle / status verbs ────────────────


def cmd_plan_file(args):
    """§S4 — file a workflow plan (CR + its cycles). CR-CRU-054 §S2b — delegates
    to the shared implementation, which owns the §S5 identity hard stop, the
    wave/title warnings and `context.cr` on BOTH the success and failure
    envelopes (DN §4 finding #2)."""
    return _axi().cmd_plan_file(args, _resolve_project_dir(args.project_dir), _ops())


def cmd_plan_backfill(args):
    """§S2 — resolve the target plan (single, or --cr) and PATCH its wave (wave-only
    body is closed-plan-safe, so the resolver considers ALL plans).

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
    patch_resp = _patch(f"{_plans_path(project_dir)}/{plan['planId']}",
                        {"wave": args.wave, "agentId": agent_id})
    ok = patch_resp.get("ok", False)
    cr_label = plan.get("cr")
    legacy = (f"plan-backfill: ok={ok} plan={plan['planId']} cr={cr_label} wave={args.wave}"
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


def cmd_goal(args):
    """A project's goals: listed, one read, registered, changed or
    withdrawn. Delegates to the shared implementation."""
    return _axi().cmd_goal(args, _resolve_project_dir(args.project_dir), _ops())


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
    """Run the project's declared linter, else the workspace clippy the gate
    runs, and, with --agent, file it as a lint record. Delegates to the
    shared lint runner."""
    return _axi().cmd_lint(args, _resolve_project_dir(args.project_dir), _ops(),
                           stack=_STACK, default=_workspace_lint_default())

def _workspace_lint_default():
    """The rust default linter: the workspace clippy, with its build-job
    cap."""
    return _axi().lint_default(_WORKSPACE_CLIPPY_CMD, _CLIPPY_LINT,
                               env={"CARGO_BUILD_JOBS": WORKSPACE_BUILD_JOBS})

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


# ── CR-CRU-013 §S5 — fleet gate / milestone verbs ───────────────────────────


def _agent_id(args):
    """CR-CRU-044 §S5 — the agentId for a fleet event: the identity is
    DECLARED (`--agent`) or the verb FAILS. Delegates to the shared fleet
    resolver so all five clients cannot drift apart again.

    There is no fallback: the old filename-derived default
    (`"rust-crucible"`) fabricated an identity from this script's own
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


_DASHBOARD_PURPOSE_LINE = (
    "rust-crucible.py -- Rust/Cargo Crucible CLI "
    "(agent lifecycle, test/ingest, plan/cycle verbs)."
)


def _abbrev_home(path):
    """Render an absolute path with `~` for the home dir (§S14) — CR-CRU-054 §S2
    delegator to `_crucible_axi.abbrev_home`."""
    return _axi().abbrev_home(path)


def cmd_dashboard():
    """§S14 — a bare invocation (no args) returns the LIVE board: the §S6 status
    dashboard on stdout, plus a one-line tool purpose + the executable path on stderr."""
    print(_DASHBOARD_PURPOSE_LINE, file=sys.stderr)
    print(_abbrev_home(os.path.abspath(__file__)), file=sys.stderr)
    return cmd_status(_axi().status_namespace())


def _add_project_dir_arg(p):
    p.add_argument(
        "--project-dir",
        help="Override project root (default: $RUST_CRUCIBLE_PROJECT_DIR, else the git "
             "repo containing the current directory). The .env at the project root must "
             "contain CRUCIBLE_PROJECT_KEY.",
    )


def _add_gate_cycle_arg(p):
    """CR-CRU-056 — bind `--cycle` on a GATED verb (CR-CRU-054 §S2 — delegates
    to the shared binding so all five clients document it identically)."""
    return _axi().add_gate_cycle_arg(p)


def _add_run_release_arg(p):
    """§S1 — `--release` on a test-run verb, beside `--cycle` where it has one
    (delegates to the shared declaration so all five clients document it
    identically)."""
    return _axi().add_run_release_arg(p)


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


def _add_log_arg(p):
    p.add_argument(
        "--log",
        help="Write the FULL run output (combined stdout+stderr, in order) to this file "
             "path in addition to streaming it. Lets an agent read the run back for "
             "debugging — nextest's streamed output is otherwise lost.",
    )


_REPORTS_HELP = (_axi().REPORTS_HELP
                 + " A run keeps its nextest stream and list here. The junit a "
                   "profile still writes and llvm-cov's lcov are written by the "
                   "tool to its fixed target/ paths and moved here right after "
                   "the run, before they are read: the window between the tool "
                   "writing and the client moving is narrowed, not closed.")


def _add_reports_arg(p):
    p.add_argument("--reports", help=_REPORTS_HELP)


# CR-CRU-111 §S3/AC6a — WHERE this stack declares a tier, in one line, carried
# by every refusal the shared registrar builds here. Cargo's own split covers
# `unit`/`integration`/`e2e`; nothing in cargo describes a MODULE boundary or a
# BDD form, so those cells are DECLARED, and the surface a cargo project has
# for naming a run of its own is a nextest profile.
def _add_declared_tier_args(p):
    """§S6 ruling 4 — a DECLARED cell's flag surface: the cargo run flags its
    test-running siblings (`unit`/`integration`) take, so the instruction a
    refusal gives can actually be typed (AC14b).

    It takes no `--profile`: on a declared cell the profile IS the
    declaration, read from `.config/nextest.toml` by the tier's own name, and
    a flag that could point somewhere else would be a second source of truth
    for the one fact this cell exists to detect."""
    _add_cargo_tier_run_args(p)


def _read_declared_nextest_profile(args, target):
    """§S6, cargo's READ — a profile in `.config/nextest.toml` whose name IS
    the tier. Parsed as TOML rather than pattern-matched, so a profile named
    in a comment is not a declaration. The profile is the whole declaration:
    a streamed run's record is its nextest stream, so a profile with no
    `junit` table declares its tier as fully as one with."""
    project_dir = _resolve_project_dir(args.project_dir)
    config = os.path.join(project_dir, ".config", "nextest.toml")
    try:
        with open(config, "rb") as handle:
            profiles = (tomllib.load(handle) or {}).get("profile") or {}
    except OSError:
        return None
    except tomllib.TOMLDecodeError as error:
        print(f"[crucible] WARN: {config} does not parse ({error}) — no "
              f"declared tier profile can be read from it", file=sys.stderr)
        return None
    return target if isinstance(profiles.get(target), dict) else None


def _run_declared_nextest_profile(args, tier, profile):
    """§S6, cargo's RUN — nextest under that profile, ingested under the tier of
    the VERB that asked for it. The profile is the selection: it is where a
    project states which tests a tier means, and `-P` is how nextest is told."""
    return cmd_test(args, tier=tier, profile=profile)


def cmd_regression(args):
    """§S6 ruling 3 — REGRESSION tier: this client's own workspace regression.

    It is not a declared cell and never was: the target exists in the client
    already (`cargo nextest run --workspace`, gate-locked exactly as the
    orchestrator's own verb runs it), so refusing the cell was the client
    declining work it demonstrably does. The tier verb reports `regression`
    whichever of this client's two regression bodies runs it.

    Coverage is opt-in. Without `--coverage` the workspace runs under plain
    nextest, coverage-free; with it, the workspace-regression coverage run.
    A coverage-only flag given without `--coverage` is refused first, before
    the board, the gate lock, the disk guard or cargo."""
    retired = _refuse_retired_ignore_run_fail(args, "regression")
    if retired is not None:
        return retired
    _axi().refuse_coverage_only_flags(args, _REGRESSION_COVERAGE_ONLY_FLAGS)
    if not getattr(args, "coverage", False):
        return cmd_workspace_regression(args, verb="regression", coverage=False)
    # The coverage run's effective values for the flags left unset.
    if args.lcov_output is None:
        args.lcov_output = "target/lcov.info"
    if args.keep_target is None:
        args.keep_target = False
    return cmd_workspace_regression(args, verb="regression")


# `regression`'s flags that only a coverage run reads, by argparse dest. Each
# defaults to None on `regression`, so a given flag is detectable.
_REGRESSION_COVERAGE_ONLY_FLAGS = {
    "lcov_output": "--lcov-output",
    "keep_target": "--keep-target",
}


def _add_regression_tier_args(p):
    """§S1/AC5 — `regression`'s own flags: the `workspace-regression` flags,
    the coverage-only ones (`--lcov-output`, `--keep-target`) applying only
    with the `--coverage` switch, the retired `--ignore-run-fail`, minus the
    project-dir flag the shared registration already applies to all six. The
    coverage-only flags default to None so a given one is detectable without
    `--coverage`."""
    p.add_argument("--agent", required=True, help="Agent id (typically the orchestrator's)")
    p.add_argument("--all-features", action="store_true",
                   help="Pass --all-features (recommended for the canonical pre-merge gate)")
    p.add_argument("--features",
                   help="Specific --features set (mutually exclusive with --all-features)")
    p.add_argument("--profile", default="ci", help="Nextest profile (default: ci)")
    _axi().add_regression_coverage_arg(p, "llvm-cov")
    p.add_argument("--lcov-output", default=None,
                   help="lcov output path relative to project root (default: "
                        "target/lcov.info). Applies only with --coverage.")
    p.add_argument("--ignore-run-fail", action="store_true", default=None,
                   help=_IGNORE_RUN_FAIL_RETIRED_HELP)
    p.add_argument("--min-free-g", type=int, default=80,
                   help="Disk-guard floor in GB: hard-abort if free /home is below "
                        "this before a coverage run (after its pre-run clean) or a "
                        "coverage-free --all-features run (default: 80).")
    p.add_argument("--keep-target", action="store_true", default=None,
                   help="Skip the post-run `cargo clean` reclaim (keep target/ "
                        "artifacts). Applies only with --coverage.")
    _add_gate_cycle_arg(p)
    _add_run_release_arg(p)
    _add_log_arg(p)
    _add_reports_arg(p)


_TIER_DECLARATION_SURFACE = _axi().DeclaredTierSurface(
    target="<tier>",
    names=("a profile for it in `.config/nextest.toml`: `[profile.<target>]`, "
           "run by `cargo nextest run -P <target>`"),
    read=_read_declared_nextest_profile,
    run=_run_declared_nextest_profile,
    add_args=(_add_declared_tier_args,),
    # CR-CRU-112 §S1 — this stack's declarable target NAMES are the tier
    # vocabulary itself, so the enumeration is the lookup above asked for each
    # tier: the same parse, without the single-name filter.
    suites=_axi().template_declared_suites,
)


# ── CR-CRU-111 §S3/AC6 — the tier verbs' own flags ────────────────────────
#
# What a run of a tier needs, minus the target selection: that is the TIER's
# property and the verb supplies it (`--lib`, `--tests`, `-P <profile>`), never
# a flag. `--crate` is OPTIONAL here where the untiered `test` verb requires it
# — absent one the run is the workspace, which is what a tier means when the
# caller names no crate.
def _add_cargo_tier_run_args(p):
    p.add_argument("--crate", help="Cargo package to scope to (`-p`); default: the whole workspace")
    p.add_argument("--features", help="Comma-separated feature flags")
    p.add_argument("--filter", help="Nextest -E filter expression")
    p.add_argument("--no-fail-fast", action="store_true", help="Pass --no-fail-fast to nextest")
    p.add_argument("--agent", help="If set, stream the run to Crucible through nextest and file it")
    _add_gate_cycle_arg(p)
    _add_run_release_arg(p)
    _add_log_arg(p)
    _add_reports_arg(p)


_SPLIT_TIER_PROFILE_HELP = (
    "Nextest profile for an undeclared tier: one `.config/nextest.toml` "
    "declares, or nextest's built-in `default`/`default-miri` (default: a "
    "declared `ci`, else `default`). Refused when the tier declares its own "
    "`[profile.<tier>]`.")


def _add_unit_tier_args(p):
    _add_cargo_tier_run_args(p)
    p.add_argument("--profile", default=None, help=_SPLIT_TIER_PROFILE_HELP)


def _add_integration_tier_args(p):
    _add_cargo_tier_run_args(p)
    p.add_argument("--profile", default=None, help=_SPLIT_TIER_PROFILE_HELP)
    p.add_argument("--test",
                   help="A single `tests/<name>.rs` integration target (cargo --test <name>); "
                        "default: every integration target")


# CR-CRU-097 §S2/AC2 — the ROOT help's description, and deliberately NOT
# `__doc__`. The module docstring is this client's design record: it cites the
# CRs that shaped it, and argparse printed all of it to every user of every
# project. The docstring stays exactly as it is (AC8 — provenance intact);
# what the CLI RENDERS states the tool's behaviour and names no backlog.
_CLI_DESCRIPTION = (
    "Rust + Cargo Crucible CLI — one entry point for the orchestrator and for the "
    "rust-{red,green,fix,verify} agent lifecycle, and for running Cargo targets "
    "(nextest, check, clippy, llvm-cov) with the result ingested to Crucible.\n\n"
    "Tool-specific (Cargo / Nextest / llvm-cov / Clippy), never "
    "project-specific: the project path is parameterizable. Run `<verb> --help` "
    "for a verb's own flags.\n\n"
    "With --agent, every test-running verb streams its run through "
    f"cargo-nextest {MIN_NEXTEST_TEXT} or later (an older one is refused): it "
    "lists its tests, runs them with nextest's libtest-json-plus stream on, "
    "and the board files the run from that stream. A project declares its runs "
    "in its own crucible.toml as [targets.<profile>], keyed by nextest profile: "
    'framework = "nextest", stream = { codec = "nextest", path = "stdout" }. '
    "A profile with no entry runs as if it declared that entry; any other "
    "entry is refused before anything runs.\n\n"
    + _axi().BOARD_CONFIGURATION_HELP
)


def main():
    p = _axi().UsageParser(prog="rust-crucible", description=_CLI_DESCRIPTION)
    # §S14 — subcommand is OPTIONAL: a bare invocation falls through to the
    # no-arg live dashboard (below), never argparse's required-subcommand error.
    sub = p.add_subparsers(dest="cmd", required=False)
    # The commands only this client has, where their caller is (`_crucible_next.py`).
    _axi().add_next_steps({
        "check": ("clippy --crate <crate> — one crate's clippy",),
        "lint": ("workspace-clippy — the workspace's clippy, as the gate runs it",),
        "e2e": ("docker-up — the e2e services up",),
        "docker-up": ("docker-e2e-gate --agent <agentId> — the docker-infra tier, "
                      "for a CR that touches it",
                      "docker-down — the services down"),
        "docker-e2e-gate": ("docker-down — the services down",),
        "clippy": ("smoke-test --agent <agentId> — the workspace, without coverage",),
        "regression": ("workspace-regression --agent <agentId> — the workspace, "
                       "with coverage",),
        "smoke-test": ("regression-ingest --agent <agentId> --crates <crates> — "
                       "per-crate coverage",
                       "clippy --crate <crate> — one crate's clippy"),
        "workspace-regression": ("regression-ingest --agent <agentId> --crates <crates> — "
                                 "per-crate coverage",),
        "regression-ingest": ("workspace-clippy — the workspace's clippy, as the "
                              "gate runs it",),
    })

    r = sub.add_parser("register",
                       help="Register / heartbeat an agent. TDD roles must bind a "
                            "cycle with --cycle.")
    # CR-CRU-054 §S2b (DN §4 finding #3) — NOT argparse-required: the §S5
    # runtime hard stop owns the refusal so it arrives as a structured envelope.
    r.add_argument(
        "--agent",
        help="Agent id — a free-form identifier. REQUIRED, but enforced at RUNTIME "
             "by the §S5 hard stop so a missing id yields the "
             "ok:false AXI envelope, not a bare argparse usage error. "
             "The role is declared by --role and "
             "is never inferred from the agentId's shape; any CR-<PROJ>-NNN-<cycle>-<ROLE> "
             "convention is a naming habit only.",
    )
    # CR-CRU-044 §S3 — role is first-class DATA: --role is REQUIRED and
    # enum-constrained (this supersedes CR-CRU-008's `default="report"`
    # ergonomics; pass `--role report` for a non-TDD registration).
    r.add_argument(
        "--role",
        choices=["RED", "GREEN", "FIX", "VERIFY", "ORCHESTRATOR", "report"],
        required=True,
        help="Declared role — the ONLY role channel. Use `report` for a registration "
             "that is not exercising a TDD role.",
    )
    # CR-CRU-056 §S1/§S2 — cycle binding. Optional at the CLI; the SERVER
    # enforces the per-role requirement.
    r.add_argument(
        "--cycle", type=int,
        help="Cycle id to BIND this agent to (an ACTIVE cycle of an OPEN plan). "
             "TDD roles (RED/GREEN/FIX/VERIFY) MUST bind — the server refuses an "
             "unbound TDD registration (409). ORCHESTRATOR/report may register "
             "unbound. A bound agent's ingests are server-stamped with this cycle.",
    )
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

    a = sub.add_parser(
        "auto-ingest",
        help="Ingest only: junit if present, else `cargo check` stderr as compile errors.",
    )
    a.add_argument("--agent", required=True, help=_axi().AUTO_INGEST_AGENT_HELP)
    _axi().add_auto_ingest_reports_arg(
        a, "target/nextest/ci/junit.xml, else target/nextest/default/junit.xml "
           "(a filed run that holds a failed test exits 1); with neither, "
           "`cargo check` is filed as a compile run.")
    a.add_argument("--crate",
                   help="Crate name for the compile fallback without --reports "
                        "(default: the whole workspace); not used with it.")
    a.add_argument(
        "--features",
        help="Comma-separated feature flags (e.g. test-support)",
    )
    _axi().add_filing_cycle_arg(a)
    _add_project_dir_arg(a)
    a.set_defaults(func=cmd_auto_ingest)

    g = sub.add_parser(
        "regression-ingest",
        help="Per-crate coverage regression: clean + the run streamed through "
             "nextest under llvm-cov, its lcov filed with it.",
    )
    g.add_argument("--agent", required=True,
                   help="Agent id to ingest under — REQUIRED. A free-form identifier that "
                        "must already be registered (`register --agent <id> --role <role>`); "
                        "a cycle-bound agent's ingests are server-stamped with its registered "
                        "cycle.")
    g.add_argument(
        "--crates",
        required=True,
        help="Comma-separated crate names, e.g. nai_ast,nai_runtime",
    )
    g.add_argument("--features", help="Optional --features flag")
    _add_gate_cycle_arg(g)
    _add_run_release_arg(g)
    _add_project_dir_arg(g)
    _add_reports_arg(g)
    g.set_defaults(func=cmd_regression_ingest)

    # --- New subcommands ---

    t = sub.add_parser(
        "test",
        help="cargo nextest run -p <crate>. With --agent: the run is streamed to the board.",
    )
    t.add_argument("--crate", required=True,
                   help="Cargo package to run (`-p`); required — this verb never falls back "
                        "to the whole workspace")
    t.add_argument("--features", help="Comma-separated feature flags")
    t.add_argument("--profile", default="ci", help="Nextest profile (default: ci)")
    t.add_argument("--test", help="Single test binary, e.g. window_pipeline_e2e")
    t.add_argument("--filter", help="Nextest -E filter expression")
    t.add_argument("--no-fail-fast", action="store_true", help="Pass --no-fail-fast to nextest")
    t.add_argument("--agent", help="If set, stream the run to Crucible through nextest and file it")
    _add_gate_cycle_arg(t)
    _add_run_release_arg(t)
    _add_project_dir_arg(t)
    _add_log_arg(t)
    _add_reports_arg(t)
    _axi().add_hermetic_arg(t)
    t.set_defaults(func=cmd_test)

    c = sub.add_parser(
        "check",
        help="cargo check -p <crate>. With --agent: ingest stderr as rustc compile errors.",
    )
    c.add_argument("--crate", required=True,
                   help="Cargo package to check (`-p`); required — this verb never falls back "
                        "to the whole workspace")
    c.add_argument("--features", help="Comma-separated feature flags")
    c.add_argument("--tests", action="store_true", help="Add --tests flag (check tests too)")
    c.add_argument("--agent", help="If set, ingest stderr as compile errors")
    _axi().add_filing_cycle_arg(c)
    _add_project_dir_arg(c)
    c.set_defaults(func=cmd_check)
    _axi().add_lint_verb(sub, cmd_lint, add_args=(_add_project_dir_arg,))

    cl = sub.add_parser(
        "clippy",
        help="cargo clippy -p <crate>. With --agent: ingest stderr as compile errors.",
    )
    cl.add_argument("--crate", required=True,
                    help="Cargo package to lint (`-p`); required — this verb never falls back "
                         "to the whole workspace")
    cl.add_argument("--features", help="Comma-separated feature flags")
    cl.add_argument("--tests", action="store_true", help="Add --tests flag (lint tests too)")
    cl.add_argument(
        "--deny-warnings",
        action="store_true",
        help="Append -- -D warnings (turn warnings into errors)",
    )
    cl.add_argument("--agent", help="If set, ingest stderr as compile errors")
    _axi().add_filing_cycle_arg(cl)
    _add_project_dir_arg(cl)
    cl.set_defaults(func=cmd_clippy)

    wcl = sub.add_parser(
        "workspace-clippy",
        help="Workspace clippy --all-targets --all-features -- -D warnings — the "
             "pre-merge gate's default lint command, standalone. With --agent: ingest.",
    )
    wcl.add_argument("--agent", help="If set, ingest stderr as compile errors")
    _axi().add_filing_cycle_arg(wcl)
    _add_project_dir_arg(wcl)
    wcl.set_defaults(func=cmd_workspace_clippy)

    w = sub.add_parser(
        "workspace-regression",
        help="Full workspace coverage regression (orchestrator pre-merge gate).",
    )
    w.add_argument("--agent", required=True, help="Agent id (typically the orchestrator's)")
    w.add_argument(
        "--all-features",
        action="store_true",
        help="Pass --all-features (recommended for the canonical pre-merge gate)",
    )
    w.add_argument(
        "--features",
        help="Specific --features set (mutually exclusive with --all-features)",
    )
    w.add_argument("--profile", default="ci", help="Nextest profile (default: ci)")
    w.add_argument(
        "--lcov-output",
        default="target/lcov.info",
        help="lcov output path relative to project root (default: target/lcov.info)",
    )
    w.add_argument(
        "--ignore-run-fail",
        action="store_true",
        default=False,
        help=_IGNORE_RUN_FAIL_RETIRED_HELP,
    )
    w.add_argument(
        "--min-free-g", type=int, default=80,
        help="Disk-guard floor in GB: after the pre-run clean, hard-abort if free /home "
             "is still below this (default: 80). Lower on a smaller disk.",
    )
    w.add_argument(
        "--keep-target", action="store_true",
        help="Skip the post-run `cargo clean` reclaim (keep target/ artifacts).",
    )
    _add_gate_cycle_arg(w)
    _add_run_release_arg(w)
    _add_project_dir_arg(w)
    _add_reports_arg(w)
    w.set_defaults(func=cmd_workspace_regression)

    st = sub.add_parser(
        "smoke-test",
        help="Raw workspace nextest (no llvm-cov) per rust-orchestration.md (Pre-merge gate, smoke×2). "
             "Faster than workspace-regression; less prone to instrumentation-induced flakes.",
    )
    st.add_argument("--agent", required=True, help="Agent id (typically vidushi)")
    st.add_argument(
        "--all-features",
        action="store_true",
        help="Pass --all-features to nextest (canonical pre-merge smoke)",
    )
    st.add_argument(
        "--features",
        help="Specific --features set (mutually exclusive with --all-features)",
    )
    st.add_argument("--profile", default="ci", help="Nextest profile (default: ci)")
    st.add_argument(
        "--clean",
        action="store_true",
        help="Run `cargo clean` before nextest (canonical pre-merge step 1)",
    )
    st.add_argument(
        "--with-docker",
        action="store_true",
        help="Bring up the e2e docker stack (compose-file) before tests; tear down after",
    )
    st.add_argument(
        "--compose-file",
        default=None,
        help="Compose file path (rel to project root). Default: $RUST_CRUCIBLE_COMPOSE_FILE "
             "or CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery (compose.yaml).",
    )
    _add_gate_cycle_arg(st)
    _add_run_release_arg(st)
    _add_project_dir_arg(st)
    _add_reports_arg(st)
    st.set_defaults(func=cmd_smoke_test)

    du = sub.add_parser(
        "docker-up",
        help="docker compose up -d. Services default to CRUCIBLE_DOCKER_SERVICES in .env "
             "(else all). Pre-cleans stale bind-mounts listed in CRUCIBLE_BIND_MOUNT_PATHS.",
    )
    du.add_argument(
        "--compose-file",
        default=None,
        help="Compose file path (rel to project root). Default: $RUST_CRUCIBLE_COMPOSE_FILE "
             "or CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery (compose.yaml).",
    )
    du.add_argument(
        "--no-wait",
        action="store_true",
        help="Skip the --wait flag (don't block on healthchecks)",
    )
    du.add_argument(
        "--services",
        nargs="+",
        help="Specific services to bring up. Default: CRUCIBLE_DOCKER_SERVICES in .env, "
             "else all services in the compose file.",
    )
    du.add_argument(
        "--all-services",
        action="store_true",
        help="Force ALL services in the compose file, overriding any CRUCIBLE_DOCKER_SERVICES "
             "subset in .env.",
    )
    _add_project_dir_arg(du)
    du.set_defaults(func=cmd_docker_up)

    dd = sub.add_parser(
        "docker-down",
        help="docker compose down -v for the e2e compose file.",
    )
    dd.add_argument(
        "--compose-file",
        default=None,
        help="Compose file path (rel to project root). Default: $RUST_CRUCIBLE_COMPOSE_FILE "
             "or CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery (compose.yaml).",
    )
    _add_project_dir_arg(dd)
    dd.set_defaults(func=cmd_docker_down)

    stages, stages_description = _axi().gate_stages_help(
        tests=_axi().GATE_TESTS_WHOLE_SUITE,
        regression="workspace-regression --all-features -P ci with coverage",
        lint_default="rust's default, cargo clippy --workspace --all-targets "
                     "--all-features -- -D warnings with CARGO_BUILD_JOBS",
        notes="The lint stage was formerly the gate's clippy stage, and "
              "--skip-clippy is an alias of --skip-lint.")
    pmg = sub.add_parser(
        "pre-merge-gate",
        help=f"ORCHESTRATOR pre-merge (docker-FREE): {stages}. The workspace-regression "
             "excludes the docker-infra tier and keeps in-process full-boot e2e; "
             "docker-infra tests run via docker-e2e-gate.",
        description=stages_description,
    )
    pmg.add_argument("--agent", required=True, help="Agent id (typically vidushi)")
    pmg.add_argument("--profile", default="ci", help="Nextest profile (default: ci)")
    pmg.add_argument(
        "--lcov-output",
        default="target/lcov.info",
        help="lcov output path relative to project root (default: target/lcov.info)",
    )
    pmg.add_argument(
        "--min-free-g", type=int, default=80,
        help="Disk-guard floor in GB before the gate (default: 80).",
    )
    pmg.add_argument(
        "--keep-target", action="store_true",
        help="Skip the post-run `cargo clean` reclaim (keep target/ artifacts).",
    )
    # The zero-warning baseline this gate defends was established by
    # CR-NAI-305 (2026-06-05) on the workspace this client was written
    # against. That is lineage for a maintainer; it moved out of the printed
    # help (CR-CRU-097 §S2/AC2) because a help line naming another project's
    # backlog teaches every user of this client the wrong thing. The gate's
    # clippy step is its lint stage, so its old flag names it too.
    _axi().add_skip_lint_arg(pmg, "--skip-clippy")
    _axi().add_skip_unit_check_arg(pmg)
    _add_gate_cycle_arg(pmg)
    _add_run_release_arg(pmg)
    _axi().add_gate_suites_arg(pmg)
    _add_project_dir_arg(pmg)
    _add_log_arg(pmg)
    _axi().add_hermetic_arg(pmg)
    pmg.set_defaults(func=cmd_pre_merge_gate)
    _axi().add_scope_verb(sub, cmd_scope,
                          add_args=(_add_project_dir_arg, _default_agent))

    e2e = sub.add_parser(
        "docker-e2e-gate",
        help="ORCHESTRATOR docker-e2e gate: docker-up + raw `nextest run --all-features -P e2e` "
             "(docker-infra tier ONLY) + docker-down + ingest. Mandatory for CRs touching "
             "boot/connector/Bridge/provider wiring, and at pre-release.",
    )
    e2e.add_argument("--agent", required=True, help="Agent id (typically vidushi)")
    e2e.add_argument(
        "--compose-file",
        default=None,
        help="Compose file path (rel to project root). Default: $RUST_CRUCIBLE_COMPOSE_FILE "
             "or CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery (compose.yaml).",
    )
    e2e.add_argument(
        "--clean",
        action="store_true",
        help="cargo clean before building (default: reuse the pre-merge-gate --all-features build).",
    )
    e2e.add_argument(
        "--services",
        nargs="+",
        default=None,
        help="Specific compose services to bring up (overrides the .env CRUCIBLE_DOCKER_SERVICES "
             "kafka subset). Use for a non-kafka stack, e.g. --services qdrant.",
    )
    e2e.add_argument(
        "--all-services",
        action="store_true",
        help="Bring up ALL services in the given compose file, overriding the .env "
             "CRUCIBLE_DOCKER_SERVICES kafka subset. Use for single-sidecar composes "
             "(qdrant-e2e / postgis-e2e).",
    )
    e2e.add_argument(
        "--min-free-g", type=int, default=80,
        help="Disk-guard floor in GB before the gate (default: 80).",
    )
    _add_gate_cycle_arg(e2e)
    _add_run_release_arg(e2e)
    _add_project_dir_arg(e2e)
    e2e.set_defaults(func=cmd_docker_e2e_gate)

    # ── CR-CRU-030 §S2/§S4/§S6/§S7 — plan / cycle / status / gate verbs ──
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
                    help="Wave number (§S3). Resolution: --wave > $WORKFLOW_WAVE.")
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

    stp = sub.add_parser("stop",
                         help="Stop the project — checkpoint every open plan "
                              "(POST …/projects/<key>/stop). "
                              "Requires --agent <registered id> (§S2b).")
    _add_workflow_agent_arg(stp)
    _add_project_dir_arg(stp)
    stp.set_defaults(func=cmd_stop)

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

    for _name in ("status", "plans"):
        sv = sub.add_parser(_name, help=_axi().STATUS_HELP)
        sv.add_argument("--fields",
                        help="Comma-separated EXTRA columns to add to the minimal "
                             "cr,wave,status,activeCycleId set (§S10).")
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
    _axi().add_goal_verb(sub, cmd_goal, add_args=(_add_project_dir_arg,))
    # The release-notes READ verb, built by its module's shared registrar.
    _axi().add_release_notes_verb(sub, {"release-notes": cmd_release_notes},
                                  add_args=(_add_project_dir_arg,))

    # ── CR-CRU-111 §S1/§S3 — the SIX tier verbs, from the fleet's own
    # registrar. rust is the one client with no pre-existing tier-named verb,
    # so nothing migrates here. Nextest's binary kinds split two of them
    # (`unit`, `integration`) and those two RUN; `regression` runs the
    # workspace regression this client already ships (§S6 ruling 3); `module`,
    # `bdd` and `e2e` are cells cargo describes no distinction for, so they
    # DETECT a declared nextest profile and refuse only while there is none. A `dict(...)`
    # rather than a `{...}` literal, deliberately: a client dict keyed by tier
    # NAMES would be the second copy of the vocabulary AC10 forbids.
    tier_verb = _axi().TierVerb
    _axi().add_tier_verbs(
        sub,
        # pi-lens-ignore: C408 — the keyword form keeps the tier names out of a string-keyed literal, so the shared module holds the one copy of the tier vocabulary
        dict(unit=tier_verb(  # noqa: C408
                 cmd_unit,
                 "Runs the crate's in-crate tests (`-E 'kind(lib) | kind(bin) | "
                 "kind(proc-macro)'`, narrowed by --filter), or a declared "
                 "`[profile.unit]` instead, and streams the run. An undeclared "
                 "tier runs --profile, else a declared `ci`, else `default`; a "
                 "selection that lists no test is refused (tier-selection-empty).",
                 (_add_unit_tier_args,)),
             integration=tier_verb(
                 cmd_integration,
                 "Runs the crate's `tests/` targets (`-E 'kind(test)'`, "
                 "narrowed by --filter and --test), or a declared "
                 "`[profile.integration]` instead, and streams the run. An "
                 "undeclared tier runs --profile, else a declared `ci`, else "
                 "`default`; a selection that lists no test is refused "
                 "(tier-selection-empty).",
                 (_add_integration_tier_args,)),
             regression=tier_verb(
                 cmd_regression,
                 "Runs the workspace regression (`cargo nextest run "
                 "--workspace`), coverage-free unless --coverage adds "
                 "llvm-cov, and ingests it.",
                 (_add_regression_tier_args,))),
        declares=_TIER_DECLARATION_SURFACE,
        add_args=(_add_project_dir_arg,))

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
    sys.exit(_axi().run_verb(
        args.func, args, project_key_fn,
        ops_fn=_ops,
        project_dir_fn=lambda a: _resolve_project_dir(getattr(a, "project_dir", None))))


if __name__ == "__main__":
    main()
