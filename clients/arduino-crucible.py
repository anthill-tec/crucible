#!/usr/bin/env python3
# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""arduino-crucible.py — Arduino-firmware stack script (global, like bun/rust-crucible.py).

Runs native host tests / firmware compile and reports to Crucible via the v2 API
(the first `[client] url` declared by the project's crucible.toml, then the
install's; with neither declaring one, a verb that must reach the board
refuses). Mirrors the bun/rust/python/mvn
`.env` + /api/v2/* ingest pattern: identity from the SUBPROJECT's .env
(CRUCIBLE_PROJECT_KEY only, as the other four clients read it). The client never
registers a project: a key the board does not hold is refused by the board, and
that refusal is reported with the board's own help[].

CR-CRU-030 §S1/§S2: every AXI verb prints a clients/toon.py-encoded envelope
`{"axi": {verb, ok, <result fields>, context, warnings}}` on STDOUT (the machine
channel); human-readable lines move to STDERR (interactive only). The envelope
machinery is factored into the shared clients/_crucible_axi.py module so every
client emits a byte-identical §S1 envelope. Cycle attachment (CR-CRU-056 §S3):
agents register BOUND to a cycle (`register --cycle` with an ACTIVE cycle id —
REQUIRED by the server for TDD roles RED/GREEN/FIX/VERIFY; ORCHESTRATOR/report
may register unbound). A bound agent's ingests are stamped with that cycle
SERVER-side — the client resolves and sends no cycle; an unbound agent's runs
attach only via an explicit `context.cycleId`.

The subproject dir (holding `.env` + `tests/native/`) is resolved:
  --project-dir  >  $ARDUINO_CRUCIBLE_PROJECT_DIR  >  CWD
It must contain a `.env`. Examples:
  arduino-crucible.py test    --project-dir /path/to/sheetal-firmware --agent <id>
  (cd sheetal-firmware && arduino-crucible.py check --agent <id>)

Run context (CR-CRU-008 §S2): when any WORKFLOW_* env var is set
(WORKFLOW_CYCLE / WORKFLOW_WAVE / WORKFLOW_ROLE — no cycle-id env read), ingests
carry a `context` object {cycle, wave, orchestrator, git:{branch,commit}}; the
attach cycle is stamped SERVER-side from the agent's registered binding.

Env overrides: ARDUINO_CLI, ARDUINO_FQBN. The board is NOT one of them any
more (CR-CRU-139 §S2): it is declared in the project's `crucible.toml`.

CR-CRU-044 §S5 — the agent identity comes from `--agent` ONLY: no env var supplies
one, and there is no fallback. A verb that would POST under an agentId without a
declared identity HARD-STOPS (ok:false, non-zero exit) rather than inventing one.
$AGENT_ID is handed FROM `--agent` to the child processes this client spawns, in
their own environment; it is never exported into this process's environment and
never read as an identity source, and neither is $WORKFLOW_ROLE (that is the
track lane, reported as context.track).

Subcommands:
  register, unregister  Agent lifecycle (TDD roles bind a cycle with --cycle).
  test                  Run native host tests (`make junit`) → /api/v2/runs, its
                        TEST-*.xml sent inline for the board to decode.
                        The RED/GREEN workhorse for this stack.
  check                 arduino-cli compile → /api/v2/runs/compile on failure. Gate.
  plan-file             File a cycle plan → the assigned NUMERIC cycle ids.
  cycle-activate <id>   Transition a cycle to active.
  cycle-done <id>       Transition an ACTIVE cycle to done.
  cr-close --commit <sha> [--cr <CR>]
                        Close the single OPEN plan.
  cycle-add <label>     Append a cycle to a plan (§S4).
  status / plans        Read the plan queue (§S6) as a TOON-AXI table.
  checkpoint / stop / abort
                        CR-024 workflow verbs (§S7).
  gate-run / gate-report / milestone
                        Fleet gate + milestone verbs (§S8).
"""
# pi-lens-ignore: I001 — pi-lens lints with its own ruff configuration, which sets no target version, so ruff files `tomllib` as third-party whatever the declared floor
import argparse  # noqa: I001
import glob
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib

ARDUINO_CLI = os.environ.get(
    "ARDUINO_CLI", "/opt/arduino-ide/resources/app/lib/backend/resources/arduino-cli")
FQBN = os.environ.get("ARDUINO_FQBN", "arduino:renesas_uno:minima")
# The STACK this client's runs belong to — the name its sibling clients address
# it by (`arduino-crucible.py`), which is what a gate composes declared suites
# over (CR-CRU-112 §S1).
_STACK = "arduino"


# ── project dir / .env / agent resolution ────────────────────────────────────


def _project_dir(args):
    """CR-CRU-131 §S1b — the resolved root is BOUND into the shared module,
    which reads this project's `crucible.toml` beside the `.env` checked below
    for the three display limits. Bound HERE, on this client's own boot path,
    because project-dir resolution stays client-specific and the shared module
    takes it ALREADY RESOLVED."""
    d = (getattr(args, "project_dir", None)
         or os.environ.get("ARDUINO_CRUCIBLE_PROJECT_DIR") or os.getcwd())
    d = os.path.abspath(d)
    if not os.path.exists(os.path.join(d, ".env")):
        sys.exit(f"[crucible] no .env at {d} — pass --project-dir <subproject> "
                 f"(the dir holding .env + tests/native, e.g. sheetal-firmware)")
    _axi().bind_project_dir(d)
    return d


def _load_env(pd):
    """The project key from the SUBPROJECT's `.env`. Only CRUCIBLE_PROJECT_KEY
    is read, as the other four clients read it; a `.env` that still carries
    CRUCIBLE_PROJECT_NAME keeps working, and that line is ignored."""
    path = os.path.join(pd, ".env")
    env = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    # The SUBPROJECT's .env is authoritative for the key (matches the rest of
    # the fleet — python/rust/bun/mvn read only the project .env): an empty or
    # absent .env key is a missing one, never filled from the ambient env.
    key = env.get("CRUCIBLE_PROJECT_KEY", "").strip()
    if not key:
        sys.exit(f"[crucible] CRUCIBLE_PROJECT_KEY not set in {path}")
    return key


def _project_key(pd):
    return _load_env(pd)


# ── HTTP transport seam (mocked in-process by the client test harnesses) ─────


def _base_url():
    """CR-CRU-139 §S2 — the BOARD this client posts to, read at the POINT OF
    USE from the fleet's ONE resolver: the project's own `crucible.toml`
    (`[client] url`), else the install's; with neither declaring one it
    refuses.

    A call rather than the module constant this line used to hold — and this
    client held the worst of the five, a constant with a SECOND environment
    name behind it, so the board could be aimed from either of two channels
    and a reader had to know both. `resolve_base_url()` in `_crucible_board.py`
    documents the resolution and the environment channels it retired."""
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
    """§S1 envelope context; resolves the project_key from `.env`, then delegates
    to the shared _crucible_axi.axi_context (byte-identical across clients)."""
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


# ── run context (declared cycle linkage) ─────────────────────────────────────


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
                  warnings=()):
    """Emit the envelope of a run this client filed through the shared run
    emitter, `emit_run_axi`: its `run:` block (each figure null when the run
    was not filed), `help`, the answer's `error` and `warnings[]` after the
    caller's `warnings`. The context echoes the cycle the board attached the
    run to.

    `ok` overrides the envelope's verdict (default: the answer's `ok`);
    `help_steps` is a state-derived next step (`run_help`) in place of the
    canned per-verb `HELP_STEPS` entry."""
    return _axi().emit_run_axi(
        verb, resp,
        _axi_context(project_dir, agent_id=agent,
                     cycle_id=_axi().echoed_cycle_id(resp)),
        _emit_axi, ok=ok, help_steps=help_steps, warnings=warnings,
        fields={}, coverage=True)


# ── the run's reports, sent for the board to decode ──────────────────────────

JUNIT_CODEC = "junit"
LCOV_CODEC = "lcov"


def _file_reports(project_dir, agent_id, report_paths, *, raw=None,
                  coverage_paths=(), tier=None, context=None, run_id=None,
                  release=None, runner_exit=None):
    """Send a run's native JUnit reports to the board for it to decode: the
    shared `ingest_reports`, which reads the board's health first and, unless
    it refuses, makes ONE `POST /api/v2/runs` carrying `codec: "junit"`, each
    report's text inline, the lcov as `coverage` when any is given, `raw` and
    `runnerExit`. This client parses none of them. Returns the board's answer.
    The stack rides on the body through the shared ingest."""
    return _axi().ingest_reports(
        _post, _get, stack=_STACK, project_key=_project_key(project_dir),
        agent_id=agent_id, codec=JUNIT_CODEC, report_paths=report_paths,
        raw=raw, coverage_codec=LCOV_CODEC if coverage_paths else None,
        coverage_paths=coverage_paths, tier=tier, context=context,
        run_id=run_id, release=release, runner_exit=runner_exit)


def _ingest_compile(project_dir, key, agent_id, errors, context=None):
    """Ingest an arduino-cli compile failure to /api/v2/runs/compile (with run context).

    arduino-cli's build output is GCC's diagnostics, so the payload names its
    format `gcc` rather than leaving the board to guess."""
    payload = {"projectKey": key, "agentId": agent_id, "format": "gcc",
               "errors": errors}
    ctx = context if context is not None else _run_context()
    if ctx:
        payload["context"] = ctx
    resp = _axi().post_ingest(_post, "/api/v2/runs/compile", payload, stack=_STACK)
    print(f"[crucible] compile FAILED -> /api/v2/runs/compile (ok={resp.get('ok')})",
          file=sys.stderr)
    return resp


# ── Agent lifecycle ──────────────────────────────────────────────────────────


def _register_message(args, role):
    """arduino's own register message convention, a per-client PARAMETER of the
    shared `cmd_register` (the other four send `Starting <role> phase`)."""
    return f"{role} phase" if role else "online"


# CR-CRU-054 §S2b — arduino's own interactive legacy lines. Kept per-client
# PARAMETERS of the shared verbs rather than flattened into fleet constants:
# unifying the wording would be a silent output change in four other clients.
REGISTER_LEGACY_FORMAT = "[crucible] register: {agent_id} online — {message}"
UNREGISTER_LEGACY_FORMAT = "[crucible] unregister: {agent_id} removed (ok={ok})"


def cmd_register(args):
    """Register / heartbeat. CR-CRU-056 §S1/§S2 — `--cycle` binds the agent to
    an ACTIVE cycle of an OPEN plan; the server validates the binding and
    REQUIRES it for TDD roles (RED/GREEN/FIX/VERIFY) — a refused registration
    surfaces the server's 409 envelope (error + help) and exits non-zero.
    ORCHESTRATOR/report may register unbound.

    CR-CRU-054 §S2b — delegates to the shared implementation, which owns the
    §S5 runtime identity hard stop (DN §4 finding #3) and the documented-enum
    `--source` strategy (finding #5).
    arduino's `report` role floor (a defensive floor for a hand-built
    Namespace — §S3 makes `--role` REQUIRED on the subparser), its message
    convention and its legacy line stay per-client PARAMETERS."""
    return _axi().cmd_register(args, _project_dir(args), _ops(),
                               role_default="report",
                               message_fn=_register_message,
                               legacy_format=REGISTER_LEGACY_FORMAT)


def cmd_unregister(args):
    """Remove this agent's row (journals an 'unregistered' lifecycle event).

    CR-CRU-054 §S2b — delegates to the shared implementation, whose §S5 runtime
    identity hard stop replaced argparse `required=True` (DN §4 finding #3).
    arduino's own legacy line stays a per-client PARAMETER."""
    return _axi().cmd_unregister(args, _project_dir(args), _ops(),
                                 legacy_format=UNREGISTER_LEGACY_FORMAT)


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


# ── The declared stream: a `[targets."<dir>/<target>"]` entry ───────────────


#: A project's `[targets."<dir>/<target>"]` entry for an arduino run, field
#: by field, and the fields an arduino entry may not declare (its record is
#: its stream, and its coverage follows the verb).
_STREAM_FRAMEWORK = "arduino-native"
_STREAM_CODEC = "crucible-events"
_TARGETS_STREAM = {"codec": _STREAM_CODEC, "path": "env:CRUCIBLE_STREAM"}
_TARGETS_REFUSED_FIELDS = ("junit", "console", "coverage")
#: The frameworks other stacks declare in the same `[targets.*]` table: an
#: entry naming one is another stack's, skipped rather than refused.
_OTHER_STACKS_FRAMEWORKS = _axi().other_stacks_frameworks("arduino")
#: The stream file `make` is handed in CRUCIBLE_STREAM, in the run's own
#: reports dir, and how long the relay may take to finish once `make` exited
#: and once a signal interrupted the run.
_STREAM_FILE = "crucible-events.ndjson"
_STREAM_FINISH_SECONDS = 60.0
_INTERRUPTED_FINISH_SECONDS = 5.0


def _declared_key(args, target):
    """(PURE) The run's `[targets.*]` key: the native dir (`--dir`, relative to
    the project dir) joined by `/` to the make target."""
    sub = (getattr(args, "dir", None) or "tests/native").replace("\\", "/").strip("/")
    return f"{sub}/{target}"


def _check_stream_declaration(args, target, coverage):
    """Read the run's `[targets.*]` entry from the project's own
    `crucible.toml` and, for a declared run with an agent, the board's health,
    before any board call, compile or `make`. A refusal raises the shared
    `DeclarationRefused` hard stop. Otherwise the run's key (None when it is
    undeclared) and the health read are kept on `args`, so a body run on
    behalf of an already-checked verb checks nothing again."""
    if getattr(args, "stream_checked", False):
        return
    pd = _project_dir(args)
    key = _declared_key(args, target)
    path = os.path.join(pd, "crucible.toml")
    declared = _declared_entry(path, key)
    health = None
    if declared and getattr(args, "agent", None):
        health = _get(_axi().INGEST_HEALTH_PATH)
        refusal = _stream_health_refusal(health, coverage)
        if refusal is not None:
            raise _axi().DeclarationRefused(
                refusal, ["run against a board that takes the stream", "status"])
    args.stream_checked = True
    args.stream_key = key if declared else None
    args.stream_health = health


def _declared_entry(path, key):
    """Whether the project's `crucible.toml` at `path` declares the arduino
    entry under `key`. No file, no entry, or another stack's entry is
    undeclared; a file that does not parse, or an entry at fault, raises the
    `DeclarationRefused` hard stop naming the table and the field."""
    table = f'[targets."{key}"]'
    help_steps = [f"fix {table} in {path}, then re-run", "status"]
    try:
        with open(path, "rb") as handle:
            declared = tomllib.load(handle)
    except FileNotFoundError:
        return False
    except (OSError, ValueError) as error:
        raise _axi().DeclarationRefused(
            f"the project's crucible.toml ({path}) does not parse ({error}), so "
            f"its {table} entry cannot be read; nothing was run", help_steps) from error
    targets = declared.get("targets")
    entry = targets.get(key) if isinstance(targets, dict) else None
    if entry is None or (isinstance(entry, dict)
                         and entry.get("framework") in _OTHER_STACKS_FRAMEWORKS):
        return False
    fault = _targets_fault(entry)
    if fault is None:
        return True
    field, value = fault
    raise _axi().DeclarationRefused(
        f"{table} in {path} declares `{field}` = {value!r}, which an arduino "
        f"run cannot take: an arduino run is declared framework = "
        f"\"{_STREAM_FRAMEWORK}\" with stream = {{ codec = "
        f"\"{_TARGETS_STREAM['codec']}\", path = \"{_TARGETS_STREAM['path']}\" }} "
        f"and nothing else; nothing was run", help_steps)


def _targets_fault(entry):
    """(PURE) The first field of an arduino `[targets.*]` entry a run cannot
    take, as `(field, value)`, or None. Every field is required."""
    if not isinstance(entry, dict):
        return "targets", entry
    for field in _TARGETS_REFUSED_FIELDS:
        if field in entry:
            return field, entry[field]
    if entry.get("framework") != _STREAM_FRAMEWORK:
        return "framework", entry.get("framework")
    stream = entry.get("stream")
    if not isinstance(stream, dict):
        return "stream", stream
    for field, wanted in _TARGETS_STREAM.items():
        if stream.get(field) != wanted:
            return f"stream.{field}", stream.get(field)
    return None


def _stream_health_refusal(health, coverage):
    """(PURE) Why the board whose health is `health` cannot take a declared
    arduino run (no `crucible-events` under `codecs.stream`, or, for a
    `coverage` run, no `lcov` coverage codec), or None. A health that cannot
    be read is no refusal."""
    if not isinstance(health, dict) or health.get("ok") is False:
        return None
    version = health.get("version") or "an unstated version"
    codecs = health.get("codecs")
    codecs = codecs if isinstance(codecs, dict) else {}
    streams = codecs.get("stream")
    if not isinstance(streams, list) or _STREAM_CODEC not in streams:
        return (f"the board (version {version}) lists no `{_STREAM_CODEC}` under "
                f"`codecs.stream`, so it takes no declared arduino stream; "
                f"nothing was run")
    kept = codecs.get("coverage")
    if coverage and not (isinstance(kept, list) and "lcov" in kept):
        return (f"the board (version {version}) does not decode `lcov` reports: "
                f"a declared coverage run files its lcov with its stream; "
                f"nothing was run")
    return None


def _stream_env(make_env, own_dir, agent_id):
    """The declared run's stream file, emptied, set as CRUCIBLE_STREAM in
    `make_env`; with no agent the variable is removed and None answered, so
    the harness writes nothing."""
    if not agent_id:
        make_env.pop("CRUCIBLE_STREAM", None)
        return None
    stream_path = os.path.join(own_dir, _STREAM_FILE)
    with open(stream_path, "w", encoding="utf-8"):
        pass
    make_env["CRUCIBLE_STREAM"] = stream_path
    return stream_path


def _finish_relay(relay, deadline_seconds):
    """Finish a declared run's relay within `deadline_seconds`, answering the
    bytes of the stream the board holds; no relay holds nothing."""
    if relay is None:
        return 0
    held, _stopped = relay.finish(deadline_seconds)
    return held


def _stream_not_held_warning(key):
    """The one warning of a declared run the board holds no `test-end` of,
    filed from its TEST-*.xml instead."""
    detail = (f"the declared target `{key}` streamed no test-end the board holds "
              f"(its {_STREAM_FILE} is empty, or the relay stopped); the run is "
              f"filed from its TEST-*.xml")
    print(f"[crucible] WARN: {detail}", file=sys.stderr)
    return {"code": "declared-stream-not-held", "detail": detail}


def _append_run_end(stream_path, reports):
    """Append the client's `run-end` to a stream that holds a `test-end`,
    stating the totals of the run's own `TEST-*.xml`. A stream holding none,
    or a run that wrote no readable report, gets no `run-end`."""
    if not reports or not _axi().stream_counts(stream_path)[0]:
        return
    totals = _axi().junit_totals(reports)
    if totals is None:
        return
    total, passed, failed, pending = totals
    with open(stream_path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps({"event": "run-end", "total": total, "passed": passed,
                                 "failed": failed, "pending": pending}) + "\n")


# ── Toolchain: native host tests + arduino-cli compile ───────────────────────


# Unity's own verdict line for one finished test: `<file>:<line>:<name>:PASS`,
# `...:FAIL[: <message>]`, or `...:IGNORE[: <message>]` (an ignored test was
# reached and reported, so it is a completion too).
_UNITY_VERDICT_LINE = re.compile(
    r"^[^:\s]+:\d+:[^:]+:(?:PASS|FAIL|IGNORE)(?::|\s*$)")


def _recognise_completion(line):
    """arduino's half of the shared narration: one Unity PASS/FAIL/IGNORE
    verdict line is one completed test. Unity states its total only in its closing summary,
    so the narration carries no denominator."""
    return _UNITY_VERDICT_LINE.match(line.rstrip("\r\n")) is not None


def _narrator(pd, agent_id, identity=None):
    """This client's `RunNarrator`: Unity's recogniser, an unknown total
    (`running N`, then `ran N/N`), and the shared role-optional heartbeat
    tick (`narration_poster`), observed by a gated `identity` when there is one."""
    return _axi().RunNarrator(
        _axi().narration_poster(_post, _project_key(pd), agent_id, identity),
        _recognise_completion)


def _start_run(pd, agent_id, tier=None, context=None, release=None, framework=None):
    """Open the run BEFORE `make` is spawned, through the shared `open_run`,
    stating the declared `framework` when there is one.
    Returns `(run_id, warnings)`; a refusal degrades to a single-shot ingest
    with a warning naming the fallback."""
    return _axi().open_run(_post, _project_key(pd), agent_id, _STACK,
                           tier=tier, context=context, release=release,
                           framework=framework)


def _run_native_tests(args, verb, tier, want_coverage, target="junit",
                      name_unfiled=False, refuse_empty=False):
    """§S2/§S3 fleet-uniform native-test workhorse — run native host tests
    (`make <target>`) → their TEST-*.xml sent to /api/v2/runs, for the board
    to decode, under the given `tier`; a
    bound agent's run is server-stamped with its registered cycle (CR-CRU-056
    §S3). `unit`/`test` ride tier `unit`; `regression` rides tier `regression`
    and, with `want_coverage`, sends the lcov from
    `<native_dir>/coverage/lcov.info` as its coverage report. A gated run (agent set) opens with a
    heartbeat that DECLARES the run's identity (binding it when `--cycle` is
    given) and wraps the body in an anti-ghost silent cleanup (CR-CRU-008 §S4):
    even a failed/raising run tears that identity down via the v2 silent
    unregister, and never touches the retired /api/agents/remove shim.
    CR-CRU-056 — the cleanup fires ONLY for an identity this run created; a
    caller who registered BEFORE the run keeps its registration and binding.

    Ill-formed narrowing input is refused first, before the registration
    heartbeat and run start, so a refused run reaches the board not at all.

    `name_unfiled` is set when this run IS the gate's whole answer (a gate
    that composes no declared suites): its envelope then names the run
    unreported when it was not filed. A composing gate names it itself.

    `refuse_empty` is set by the place-run tier verbs (`unit`, `integration`,
    `e2e`): a run whose reports hold no case that ran is refused
    (`tier-selection-empty`) rather than filed.

    The run's `[targets.*]` declaration is checked next, before any board
    call (`_check_stream_declaration`)."""
    _refuse_ill_formed_narrowing(args)
    _check_stream_declaration(args, target, want_coverage)
    pd = _project_dir(args)
    preflight_warnings = []
    # Open under the SAME id the run will ingest under. The body
    # resolves via `_agent_id(args)`, the CR-CRU-044 §S5
    # declared-identity resolver: the explicit `--agent` value or a hard
    # stop. There is no $WORKFLOW_ROLE branch and no
    # `"arduino-crucible"` filename default — both were deleted, and
    # neither may be reinstated. Resolve the bracket id through that
    # identical call so a run can never drift from the registered row
    # and orphan a ghost.
    with _axi().gated_run(pd, (_agent_id(args) if getattr(args, "agent", None)
                               else None),
                          getattr(args, "cycle", None),
                          f"gated {verb} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        if getattr(args, "agent", None):
            # CR-CRU-094 §S3 — PRE-FLIGHT, before `make junit` spawns and while
            # `--cycle` can still be supplied: ask the board whether this agent
            # is bound and say so on both channels if it is not. Best-effort —
            # a failed lookup warns about nothing and never delays the run.
            preflight_warnings = _axi().preflight_cycle_warnings(
                _get, _project_key(pd), _agent_id(args),
                cycle_id=getattr(args, "cycle", None),
                context=_run_context(), release=getattr(args, "release", None))
        return _run_native_tests_body(args, verb, tier, want_coverage, pd,
                                      preflight_warnings, target, identity,
                                      name_unfiled=name_unfiled,
                                      refuse_empty=refuse_empty)


def _run_reports_dir(args, pd):
    """Where this run's native reports go and are read from, by the shared rule
    (`run_reports_dir`): an explicit `--reports` as given, else the agent's own
    directory. None for a run with neither, which keeps the Makefile's own
    `<native_dir>/reports` and `<native_dir>/coverage` exactly as before."""
    reports_arg = getattr(args, "reports", None)
    agent = getattr(args, "agent", None)
    if not reports_arg and not agent:
        return None
    return _axi().run_reports_dir(pd, reports_arg, agent)


def _coverage_dir(native_dir, own_dir):
    """The run's lcov dir: `coverage/` inside its own directory when it has one,
    else the Makefile's own `<native_dir>/coverage`."""
    return os.path.join(own_dir or native_dir, "coverage")


# A test-file stem: no path, no extension.
_STEM_RE = re.compile(r"[A-Za-z0-9_-]+")
# One comma-separated test-name fragment, optionally ending in `*`.
_NAME_ELEMENT_RE = re.compile(r"[A-Za-z0-9_]+\*?")
_STEM_HINT = ("give a stem, not a path or file name: `--tests test_motor "
              "test_pid`, each matching [A-Za-z0-9_-]+")
_NAME_HINT = ("`--name` takes comma-separated test-name fragments: "
              "`--name stall,limit`, each matching [A-Za-z0-9_]+ with an "
              "optional trailing *")
_TESTS_HELP = ("run only these test files, by stem (test_motor), resolved "
               "against the Makefile under --dir; handed to `make` as TESTS "
               "(see the make contract in --help)")
_NAME_HELP = ("run only the tests whose name or file contains one of these "
              "comma-separated fragments; handed to `make` as TEST_NAME "
              "(Unity's -f; see the make contract in --help)")


def _add_narrowing_args(p):
    """The two flags that narrow a native run: `--tests` (the files) and
    `--name` (Unity's name filter). Only `test` and `unit` take them."""
    p.add_argument("--tests", nargs="+", help=_TESTS_HELP)
    p.add_argument("--name", help=_NAME_HELP)


def _refuse_ill_formed_narrowing(args):
    """Raise the typed `narrowing-refused` hard stop for a stem outside
    [A-Za-z0-9_-]+ (a path or an extension), an empty `--name`, or a `--name`
    element outside [A-Za-z0-9_]+ with an optional trailing `*`. A verb
    without the flags is never refused here."""
    for stem in getattr(args, "tests", None) or ():
        if not _STEM_RE.fullmatch(stem):
            raise _axi().NarrowingRefused(
                f"--tests {stem!r} is not a test-file stem; nothing ran and "
                f"nothing was filed", [_STEM_HINT])
    name = getattr(args, "name", None)
    if name is None:
        return
    for element in name.split(","):
        if not _NAME_ELEMENT_RE.fullmatch(element):
            raise _axi().NarrowingRefused(
                f"--name {name!r} holds the fragment {element!r}, which is not "
                f"a test-name fragment; nothing ran and nothing was filed",
                [_NAME_HINT])


def _make_reports_env(own_dir, want_coverage, args=None):
    """The environment every native `make` run gets. The client owns TESTS
    and TEST_NAME: both are removed, then set only from this run's own
    `--tests` (the stems, space-separated) and `--name` (verbatim), so a
    variable exported in the shell never narrows a run.

    The documented `make` contract: REPORTS_DIR (and, on a coverage run,
    COVERAGE_DIR) point at the run's own directory, overriding any ambient
    value. That directory is created and its previous TEST-*.xml / lcov.info
    cleared first. Without an own directory neither is set and `make` keeps
    its own `reports/` and `coverage/`, as before."""
    env = os.environ.copy()
    env.pop("TESTS", None)
    env.pop("TEST_NAME", None)
    tests = getattr(args, "tests", None)
    if tests:
        env["TESTS"] = " ".join(tests)
    name = getattr(args, "name", None)
    if name is not None:
        env["TEST_NAME"] = name
    if own_dir is None:
        return env
    os.makedirs(own_dir, exist_ok=True)
    stale = glob.glob(os.path.join(own_dir, "TEST-*.xml"))
    stale += glob.glob(os.path.join(_coverage_dir(None, own_dir), "lcov.info"))
    for path in stale:
        os.remove(path)
    env["REPORTS_DIR"] = own_dir
    if want_coverage:
        env["COVERAGE_DIR"] = _coverage_dir(None, own_dir)
    return env


def _child_env(args, env=None):
    """The environment for a child this client spawns: `env` (else a copy of
    this process's), with AGENT_ID set to `--agent` when one was given. This
    process's own environment is never written. None when there is neither a
    base env nor an `--agent`, so the child simply inherits."""
    agent = getattr(args, "agent", None)
    if not agent:
        return env
    child = dict(env) if env is not None else os.environ.copy()
    child["AGENT_ID"] = agent
    return child


def _move_ignored_outputs(native_dir, own_dir, want_coverage):
    """A Makefile that ignored REPORTS_DIR/COVERAGE_DIR wrote to its own fixed
    `reports/`/`coverage/`: move that output into the run's own directory and
    return one warning per variable ignored. Nothing to do without an own
    directory, or when the Makefile honoured the contract."""
    if own_dir is None:
        return []
    warnings = []
    if not glob.glob(os.path.join(own_dir, "TEST-*.xml")):
        written = glob.glob(os.path.join(native_dir, "reports", "TEST-*.xml"))
        for path in written:
            shutil.move(path, os.path.join(own_dir, os.path.basename(path)))
        if written:
            warnings.append(_ignored_contract_warning("REPORTS_DIR", native_dir,
                                                      "reports", own_dir))
    if want_coverage:
        own_cov = _coverage_dir(None, own_dir)
        written_lcov = os.path.join(_coverage_dir(native_dir, None), "lcov.info")
        if (not os.path.exists(os.path.join(own_cov, "lcov.info"))
                and os.path.exists(written_lcov)):
            os.makedirs(own_cov, exist_ok=True)
            shutil.move(written_lcov, os.path.join(own_cov, "lcov.info"))
            warnings.append(_ignored_contract_warning("COVERAGE_DIR", native_dir,
                                                      "coverage", own_cov))
    return warnings


def _ignored_contract_warning(variable, native_dir, fixed, moved_to):
    """The warning for a Makefile that ignored one of the `make` contract's
    variables: what it ignored, where it wrote, and where the client moved it."""
    print(f"[crucible] WARN: the Makefile ignored {variable} and wrote to "
          f"{native_dir}/{fixed}; moved into {moved_to}", file=sys.stderr)
    return {"code": "makefile-ignored-reports-dir",
            "detail": f"the Makefile under {native_dir} ignored {variable} and "
                      f"wrote to its own {fixed}/; the client moved it into "
                      f"{moved_to}. Honour {variable} in the Makefile so the "
                      f"run writes there directly."}


#: The extensions of a native test source, whose stem a case's `classname`
#: must name before the case is judged against `--tests`.
_TEST_SOURCE_EXTENSIONS = (".c", ".cpp", ".ino")


def _test_source_stems(native_dir):
    """The stems of every test source (`.c`, `.cpp`, `.ino`) in the directory
    tree under `native_dir`."""
    stems = set()
    for _root, _dirs, files in os.walk(native_dir):
        for filename in files:
            stem, extension = os.path.splitext(filename)
            if extension in _TEST_SOURCE_EXTENSIONS:
                stems.add(stem)
    return stems


def _ignored_narrowing_warnings(args, cases, native_dir):
    """Judge the cases a narrowed run produced against the flags it was given,
    and return one warning per narrowing variable the Makefile ignored, each
    also printed to stderr so a run that emits no envelope still shows it.

    TESTS (from `--tests`) was ignored when a case's file stem names a test
    source (`<stem>.c`, `.cpp` or `.ino`) under `native_dir` and is not among
    the stems. A case with no readable file stem, or whose stem names no test
    source there (a constant `classname` such as `native`), is not judged.
    TEST_NAME (from `--name`) was ignored when a case's name and file stem
    contain no element's part before `*` — Unity's `-f` also matches the
    source file's path, so a whole file run because its stem matched is
    honoured; an element that is just `*` matches every case.

    `cases` is the shared reader's (`junit_case_sources`): `None` when a
    report could not be read, and then nothing is judged."""
    if cases is None:
        return []
    warnings = []
    stems = getattr(args, "tests", None)
    if stems:
        sources = _test_source_stems(native_dir)
        unasked = []
        for _name, stem in cases:
            if (stem is not None and stem in sources and stem not in stems
                    and stem not in unasked):
                unasked.append(stem)
        if unasked:
            print(f"[crucible] WARN: the Makefile ignored TESTS ({' '.join(stems)}): "
                  f"it ran cases of {', '.join(unasked)}", file=sys.stderr)
            warnings.append({
                "code": "makefile-ignored-tests",
                "detail": f"the Makefile ignored TESTS={' '.join(stems)!r}: it ran "
                          f"cases of {', '.join(unasked)}, which were not asked "
                          f"for. Honour TESTS in the Makefile (`TESTS ?=`) so a "
                          f"narrowed run builds only those test files."})
    name = getattr(args, "name", None)
    if name is not None:
        elements = name.split(",")
        prefixes = [element.split("*", 1)[0] for element in elements]
        unmatched = next(
            (case for case, stem in cases
             if not any(prefix in case or (stem is not None and prefix in stem)
                        for prefix in prefixes)),
            None)
        if unmatched is not None:
            print(f"[crucible] WARN: the Makefile ignored TEST_NAME "
                  f"({', '.join(elements)}): it ran {unmatched}, which matches "
                  f"none of them", file=sys.stderr)
            warnings.append({
                "code": "makefile-ignored-test-name",
                "detail": f"the Makefile ignored TEST_NAME={name!r}: it ran "
                          f"{unmatched}, whose name and file stem contain none "
                          f"of {', '.join(elements)}. Hand TEST_NAME to the "
                          f"Unity runner as -f \"$(TEST_NAME)\" so a narrowed "
                          f"run runs only the matching tests."})
    return warnings


def _run_native_tests_body(args, verb, tier, want_coverage, pd,
                           preflight_warnings=(), target="junit", identity=None,
                           *, name_unfiled=False, refuse_empty=False):
    """CR-CRU-094 §S3 — `preflight_warnings` is the caller's pre-flight
    finding, decided BEFORE the runner spawned; it rides every envelope this
    body can emit, ahead of whatever the run itself discovers.

    §S6 — `target` is the native-host make target to run: `junit`, the one this
    stack's own split already has, or the one a DECLARED cell detected in the
    Makefile under `--dir`. Which target a tier means is the project's
    decision; this body only runs the one it is handed.

    The shared run path: with an agent, the run is opened BEFORE `make` is
    spawned and narrated per Unity verdict line; `make`'s output streams live
    to stderr and `--log` either way. `identity` is the gated run's identity,
    so a narration tick that re-creates a pruned row is this run's to clean."""
    preflight_warnings = list(preflight_warnings)
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    # The project key is checked before `make` spawns.
    _load_env(pd)
    # CR-CRU-044 §S5 — a run with no `--agent` INGESTS NOTHING (see the
    # no-ingest early return below), so it needs no declared identity; the id is
    # REQUIRED only on the POSTing path, resolved there. Never fabricated either way.
    agent_id = _axi().optional_agent_id(args)
    sub = (getattr(args, "dir", None) or "tests/native").replace("\\", "/")
    native_dir = os.path.join(pd, *sub.split("/"))
    own_dir = _run_reports_dir(args, pd)
    make_env = _child_env(args, _make_reports_env(own_dir, want_coverage, args))
    narrowed = bool(getattr(args, "tests", None)) or getattr(args, "name", None) is not None
    # A declared target's stream file is emptied and handed to `make`; the run
    # states the declared framework, and the relay's stream-counted heartbeat
    # stands in for Unity's narrator.
    stream_key = getattr(args, "stream_key", None)
    stream_path = _stream_env(make_env, own_dir, agent_id) if stream_key else None
    narrator, run_id, relay = None, None, None
    if agent_id:
        if stream_key is None:
            narrator = _narrator(pd, agent_id, identity)
        run_id, run_warnings = _start_run(
            pd, agent_id, tier=tier, context=_run_context(), release=release,
            framework=_STREAM_FRAMEWORK if stream_key else None)
        preflight_warnings += run_warnings
        if stream_path and run_id:
            key = _project_key(pd)
            relay, narrator = _axi().start_stream_relay(
                _post, _axi().narration_poster(_post, key, agent_id, identity), key,
                agent_id, run_id, stream_path, _STREAM_CODEC,
                _axi()._ingest_body_limit(getattr(args, "stream_health", None)))
    # CR-CRU-111 §S4/AC6b — the ONE child this body spawns, bracketed: a `unit`
    # run that spends its wall clock waiting says so in its own envelope. The
    # untiered `test` verb and `regression` run this same body and are left
    # alone, because the shared check is scoped to `unit` by the tier it is
    # handed. The output is always captured: the no-report envelope and the
    # ingest's `raw` read it.
    # A signal while the run is open is trapped and the open run disclosed.
    try:
        with (_axi().ChildRunTiming() as timing, _axi().abandon_trap(run_id),
              _axi().hermetic_wrap(["make", target], make_env,
                                   enabled=bool(getattr(args, "hermetic", False)),
                                   project_dir=pd) as wrapped):
            run = _axi().run_streamed(wrapped.cmd, native_dir, wrapped.env,
                                      getattr(args, "log", None), narrator,
                                      capture=True)
    except _axi().RunAbandoned as abandoned:
        # The tests the harness wrote before the signal reach the board
        # before the run is aborted.
        _finish_relay(relay, _INTERRUPTED_FINISH_SECONDS)
        return _axi().emit_run_abandoned(verb, _project_key(pd), agent_id, run_id,
                                         abandoned, preflight_warnings,
                                         post_fn=_post)
    except BaseException:
        _finish_relay(relay, 0)
        raise
    # A Makefile that ignored REPORTS_DIR/COVERAGE_DIR wrote to its own fixed
    # dirs: its output is moved into the run's own directory, and said so.
    preflight_warnings += _move_ignored_outputs(native_dir, own_dir, want_coverage)
    reports_dir = own_dir or os.path.join(native_dir, "reports")
    reports = sorted(glob.glob(os.path.join(reports_dir, "TEST-*.xml")))
    # A declared run's `run-end` is appended before the relay's last flush.
    # A run whose stream the board holds is closed from it; one whose board
    # holds no `test-end` is filed from its TEST-*.xml, and said so.
    held = 0
    if relay is not None:
        _append_run_end(stream_path, reports)
        held = _finish_relay(relay, _STREAM_FINISH_SECONDS)
        if not held:
            narrator = None
            if reports and not narrowed:
                preflight_warnings.append(_stream_not_held_warning(stream_key))
    # A run that caught a tripwire hit is filed whatever it wrote: its reports
    # when it wrote any, else the hits alone.
    leaked = bool(_axi().pending_hermetic_run_leaks())
    if leaked and agent_id and not reports and not held:
        return _axi().emit_leaked_run(
            run, post_fn=_post, stack=_STACK, project_key=_project_key(pd),
            agent_id=agent_id,
            run_id=run_id, tier=tier, context=_run_context(), release=release,
            framework=_STREAM_FRAMEWORK if stream_key else None,
            warnings=preflight_warnings,
            no_report=_axi().no_report_warning(verb, "TEST-*.xml",
                                               run.returncode, run.stdout or ""),
            emit_ingest=lambda resp, found: _emit_run_axi(
                verb, resp, pd, agent_id, ok=False, warnings=found))
    if not reports and not held:
        # CR-CRU-064 §S4 — was `sys.exit(<message>)`, which wrote the message to
        # stderr and exited 1 with EMPTY stdout. The runner's own output already
        # reached stderr live, and the message and exit code are preserved
        # (AC5); the envelope is what is added, and it carries the CALLER's
        # `verb` (this body backs test AND regression).
        message = f"[crucible] no JUnit (TEST-*.xml) under {reports_dir}"
        sys.stderr.write(message + "\n")
        _emit_axi(verb, False,
                  {"help": _axi().no_report_help(verb, "TEST-*.xml")},
                  _axi_context(pd, agent_id=agent_id),
                  preflight_warnings
                  + [_axi().no_report_warning(verb, "TEST-*.xml", run.returncode,
                                              run.stdout or "")]
                  + _axi().no_report_left_open_warnings(
                      run_id, "TEST-*.xml", post_fn=_post,
                      project_key=_project_key(pd), agent_id=agent_id),
                  message)
        return 1
    # A Makefile that ignored TESTS or TEST_NAME is named, before the
    # ran-nothing check so the warning rides every envelope this run emits.
    # Its cases are read through the shared reader; unreadable, none is judged.
    if narrowed and reports:
        preflight_warnings += _ignored_narrowing_warnings(
            args, _axi().junit_case_sources(reports), native_dir)
    total = _axi().junit_testcase_count(reports)
    # A place-run tier verb whose reports hold no case that ran (none, or only
    # skipped ones) is refused before the ran-nothing check, narrowed or not.
    # A report that could not be counted is never an empty run.
    if not leaked and refuse_empty and _ran_no_case(reports, total):
        return _refuse_no_case_run(verb, pd, agent_id, run_id, preflight_warnings)
    # A narrowed run whose reports hold zero cases ran nothing whatever
    # `make`'s exit: Unity with a `-f` that matches nothing exits 0. So does a
    # narrowed declared run whose stream the board holds no `test-end` of.
    if not held and not leaked and (
            _axi().ran_nothing(run.returncode, total)
            or (narrowed and (total == 0 or relay is not None))):
        return _axi().emit_ran_nothing(
            verb, "TEST-*.xml", run.returncode, run.stdout or "", run_id,
            preflight_warnings, post_fn=_post, project_key=_project_key(pd),
            agent_id=agent_id)

    # The lcov is sent passing or failing: the board discards a red run's
    # coverage. A coverage run that left none is filed with no coverage, and
    # says so.
    coverage_paths = []
    lcov = os.path.join(_coverage_dir(native_dir, own_dir), "lcov.info")
    if want_coverage:
        if os.path.exists(lcov):
            coverage_paths = [lcov]
        else:
            preflight_warnings.append(_axi().coverage_not_measured_warning(
                f"the native run wrote no lcov at {lcov}"))

    runner_exit = _axi().runner_exit_code(run.returncode)
    if not args.agent:
        # No ingest requested: the run says how many testcases it ran and
        # exits with the runner's exit, which the make contract requires to be
        # non-zero when a test binary fails. A report that could not be read
        # was already warned about by the count above, so it is not read
        # again, and the count is said to be unknown.
        if total is None:
            ran = "an unknown number of testcases (a report could not be counted)"
        else:
            ran = (f"{total} testcases "
                   f"({_axi().junit_non_skipped_count(reports)} not skipped)")
        print(f"[crucible] ran {ran}; runner exit {runner_exit}", file=sys.stderr)
        # With no envelope, `coverage-not-measured` reaches no one: a coverage
        # run that found no lcov says so here, naming where it looked.
        if want_coverage and not coverage_paths:
            print(f"[crucible] WARN: --coverage set but no lcov at {lcov} "
                  f"\u2014 the run measured no coverage", file=sys.stderr)
        return runner_exit

    # §S5 — past this point the run IS ingested under an agentId, so the
    # identity must be DECLARED (hard stop when it is not).
    agent_id = _agent_id(args)
    # The captured `make` output rides as `raw`, and `make`'s exit as
    # `runnerExit`, so the board files a runner that failed over a clean
    # report as failed. The tier rides only when the caller stated one.
    if held:
        # The stream-counted final count, then `ingesting…`, then the close.
        count, end_total, stated, _ran = _axi().stream_counts(stream_path)
        if narrator is not None:
            narrator.say(f"ran {count}/{_axi()._narrated_total(count, end_total, stated)}")
            narrator.say(_axi().INGESTING_MESSAGE)
        resp = _axi().close_stream(
            _post, stack=_STACK, project_key=_project_key(pd), agent_id=agent_id,
            run_id=run_id, codec=_STREAM_CODEC, raw=run.stdout or None,
            coverage_codec=LCOV_CODEC if coverage_paths else None,
            coverage_paths=coverage_paths, tier=tier, context=_run_context(),
            release=release, runner_exit=runner_exit, framework=_STREAM_FRAMEWORK)
    else:
        # The final count, then `ingesting…`, both ahead of the ingest below.
        _axi().close_narration(narrator)
        resp = _file_reports(pd, agent_id, reports, raw=run.stdout or None,
                             coverage_paths=coverage_paths, tier=tier,
                             context=_run_context(), run_id=run_id,
                             release=release, runner_exit=runner_exit)
    # The exit carries the runner's verdict and the filed run's, and a refused
    # ingest is never green. A run that was not filed has no failure count.
    exit_code = _axi().verb_exit(runner_exit, resp)
    # A GATE run's next step is derived from the run state it reached
    # (unrecorded / red / green); the plain test verbs keep their canned
    # HELP_STEPS entry.
    help_steps = (_axi().run_help(verb, exit_code == 0,
                                  _axi().filed_run(resp).get("failed"),
                                  _base_url())
                  if verb == "pre-merge-gate" else None)
    warnings = (preflight_warnings
                + _axi().unit_run_wall_vs_cpu_warnings(tier, "arduino", timing))
    if not resp.get("ok"):
        warnings.append(_axi().ingest_failed_warning(verb, _base_url()))
    # A gate whose one whole-suite run was not filed cannot say what it
    # covered: it names that suite unreported, as a composed gate does.
    if name_unfiled:
        warnings += _axi().whole_suite_unreported_warnings(_STACK, resp)
    _emit_run_axi(verb, resp, pd, agent_id, help_steps=help_steps,
                  warnings=warnings)
    return exit_code


def cmd_test(args):
    """§S2 fleet-uniform test verb — native host tests (`make junit`), under NO
    stated tier. Retained (byte-compatible verb + envelope) alongside the
    `unit` alias.

    CR-CRU-111 §S2/AC3/AC13 — this verb's name is not a tier, so it earns none:
    it ran the native host build over whatever `--dir` pointed at, which says
    nothing about the dependency those tests take. It once stated `unit`
    here while its printed help claimed no tier at all — help and wire now
    agree, in both directions. A caller who knows the tier says so with the `unit` verb
    beside it; absent that the run carries none and the server's own documented
    default applies."""
    return _run_native_tests(args, "test", None, False)


def _ran_no_case(reports, total):
    """Whether a run's `reports` (holding `total` cases) hold no case that
    ran: none, or only skipped ones. An uncounted report (`total` None) and
    a run with no report are never this shape."""
    if not reports or total is None:
        return False
    return total == 0 or _axi().junit_non_skipped_count(reports) == 0


def _refuse_no_case_run(verb, pd, agent_id, run_id, warnings):
    """A place-run tier run in which no case ran: the run this verb opened (if
    any) aborted, and ONE `ok: false` envelope carrying
    `tier-selection-empty`. Nothing is filed. Returns the exit, 1."""
    closing = []
    if run_id:
        closing = [_axi().abort_run(_post, _project_key(pd), agent_id, run_id,
                                    f"the {verb} run ran no case")]
    refusal = (f"no case ran in the `{verb}` run: its reports hold no case, or "
               f"only skipped ones, so no board or simulator may have answered; "
               f"nothing was filed \u2014 check the rig answers, or widen the "
               f"selection")
    return _axi().refuse_tier_run(
        _emit_axi, verb, _axi_context(pd, agent_id=agent_id), refusal,
        code=_axi().TIER_SELECTION_EMPTY_CODE, warnings=list(warnings) + closing)


# Where each place-run tier verb runs `make junit` when no `junit-<tier>` is
# declared: the native host tests, the tests under a simulator, the tests on
# the board.
_NATIVE_PLACE = "tests/native"
_TIER_PLACES = {"unit": _NATIVE_PLACE, "integration": "tests/sim",
                "e2e": "tests/hil"}


def _resolve_tier_place(args, tier):
    """`(dir, target)` a place-run tier verb runs, or None when neither is
    found. With `--dir`, only that directory's Makefile is read: its
    `junit-<tier>` when declared, else `make junit` there. Without it,
    `junit-<tier>` declared in `tests/native/Makefile` runs there, else
    `make junit` runs in the tier's place: always for `unit` (the native host
    tests), and for `integration`/`e2e` only when the place has a Makefile."""
    pd = _project_dir(args)
    declared = _axi().declared_target_name(_TIER_DECLARATION_SURFACE, tier)
    given = getattr(args, "dir", None)
    if given:
        sub = given.replace("\\", "/")
        return sub, (declared if _makefile_declares(pd, sub, declared) else "junit")
    if _makefile_declares(pd, _NATIVE_PLACE, declared):
        return _NATIVE_PLACE, declared
    place = _TIER_PLACES[tier]
    if tier == "unit" or _makefile_declares(pd, place, "junit") is not None:
        return place, "junit"
    return None


def _runnable_tiers(args):
    """The tier verbs that run on this project: `unit` and `regression`,
    `integration`/`e2e` when their place or declaration is found, and
    `module`/`bdd` when declared under `tests/native`."""
    pd = _project_dir(args)
    runnable = []
    for tier in _axi().TIER_MEANINGS:
        declared = _axi().declared_target_name(_TIER_DECLARATION_SURFACE, tier)
        if (tier in ("unit", "regression")
                or _makefile_declares(pd, _NATIVE_PLACE, declared)
                or (tier in _TIER_PLACES
                    and _makefile_declares(pd, _TIER_PLACES[tier], "junit")
                    is not None)):
            runnable.append(tier)
    return runnable


def _run_tier_place(args, tier):
    """The place-run tier verbs' one body: resolve the place and target
    (`_resolve_tier_place`), run them under the verb's tier, and refuse a run
    in which no case ran. Neither found is `tier-run-undeclared`, its help
    naming both ways out: the `junit-<tier>` declaration in the Makefile the
    client reads (`--dir`'s, else `tests/native/Makefile`), and the place's
    Makefile."""
    resolved = _resolve_tier_place(args, tier)
    if resolved is None:
        read_from = (getattr(args, "dir", None) or _NATIVE_PLACE).replace("\\", "/")
        surface = _TIER_DECLARATION_SURFACE._replace(
            names=f"a native-host `make` target for it in {read_from}/Makefile "
                  f"(e.g. `make <target>`)")
        refusal = _axi().TierRunUndeclared(
            tier, _runnable_tiers(args),
            _axi().declared_tier_surface_line(surface, tier))
        refusal.help.insert(
            1, f"or add {_TIER_PLACES[tier]}/Makefile with a `junit` target, "
               f"the {tier} tests' own place, then re-run `{tier}`; or name "
               f"another directory with --dir")
        raise refusal
    # The run's stream key is `<dir>/<target>`, so the resolved place rides
    # as the run's --dir.
    args.dir, target = resolved
    return _run_native_tests(args, tier, tier, False, target=target,
                             refuse_empty=True)


def cmd_unit(args):
    """§S3 fleet-uniform `unit` verb — the native host tests (`make junit` in
    tests/native, or a declared `junit-unit`) → tier `unit`. The RED/GREEN
    workhorse; a run in which no case ran is refused."""
    return _run_tier_place(args, "unit")


def cmd_integration(args):
    """`integration` — the tests under a simulator (`make junit` in
    tests/sim, or a declared `junit-integration`) → tier `integration`."""
    return _run_tier_place(args, "integration")


def cmd_e2e(args):
    """`e2e` — the tests on the board (`make junit` in tests/hil, or a
    declared `junit-e2e`) → tier `e2e`."""
    return _run_tier_place(args, "e2e")


def cmd_regression(args):
    """§S3 fleet-uniform `regression` verb — full native suite → tier
    `regression`; with `--coverage`, send the lcov at
    `<native_dir>/coverage/lcov.info` as its coverage report (uniform with
    bun/python/mvn/rust)."""
    return _run_native_tests(args, "regression", "regression", bool(getattr(args, "coverage", False)))


def _compile_gate(args, verb):
    """§S2/§S3 shared arduino-cli compile gate — compile; on failure ingest the
    build output to /api/v2/runs/compile. Returns the §S1 envelope under `verb`
    (`check` and `compile` expose the SAME gate under fleet-uniform names)."""
    pd = _project_dir(args)
    # CR-CRU-094 §S3 — this gate INGESTS the build output on a failing compile,
    # so `check` is one of the five ingesting verbs the pre-flight covers. The
    # seam is HERE, in the envelope-owning caller, and not in `_compile_run`:
    # that helper is also `pre-merge-gate`'s step 0, whose regression step
    # already makes this check and whose step form must stay emit-free
    # (CR-CRU-058 §S1). Asked before arduino-cli spawns.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(pd), _axi().optional_agent_id(args),
        cycle_id=getattr(args, "cycle", None),
        context=_run_context())
    state = _compile_run(args, pd)
    legacy = f"{verb}: ok={state['ok']} exit={state['exit']}"
    _emit_axi(verb, state["ok"],
              {"exit": state["exit"], "help": _axi().HELP_STEPS.get(verb, ["status"])},
              _axi_context(pd, agent_id=state["agent_id"], cycle_id=state["cycleId"]),
              preflight_warnings, legacy)
    return 0 if state["ok"] else (state["exit"] or 1)


def _compile_run(args, pd):
    """The arduino-cli compile itself — CR-CRU-058 §S1: this helper NEVER emits,
    so the envelope-owning verbs that run it (`check`/`compile` via
    `_compile_gate`, and `pre-merge-gate`'s fail-fast step 0) each put exactly
    ONE document on stdout. Returns `{exit, ok, agent_id, cycleId}`, `cycleId`
    the cycle the board answered a filed compile record with (`AXI_UNSET`
    when nothing was filed); its caller emits."""
    key = _load_env(pd)
    # CR-CRU-044 §S5 — the gate only INGESTS when an identity was declared, so
    # the id is optional here (omitted from the envelope context when absent)
    # and REQUIRED only on the ingest branch below. Never fabricated either way.
    agent_id = _axi().optional_agent_id(args)
    run = subprocess.run(
        [ARDUINO_CLI, "compile", "--fqbn", FQBN,
         "--build-path", os.path.join(pd, "build"), pd],
        capture_output=True, text=True, env=_child_env(args))
    ok = run.returncode == 0
    echoed = _AXI_UNSET
    if ok or args.agent:
        # What the console is not shown reaches a gate's log alone.
        _axi().gate_log_note(run.stdout + run.stderr)
    if not ok:
        errors = re.sub(r"\x1b\[[0-9;]*m", "", (run.stdout + run.stderr).strip())
        if args.agent:
            agent_id = _agent_id(args)
            echoed = _axi().echoed_cycle_id(_ingest_compile(
                pd, key, agent_id, errors,
                context=_axi().cycle_context(
                    _run_context(), getattr(args, "cycle", None))))
        else:
            sys.stderr.write(errors + "\n")
    else:
        print("[crucible] compile OK", file=sys.stderr)
    return {"exit": run.returncode, "ok": ok, "agent_id": agent_id, "cycleId": echoed}


def cmd_check(args):
    """§S2 fleet-uniform compile gate — arduino-cli compile; on failure ingest the
    build output to /api/v2/runs/compile. Returns the §S1 envelope."""
    return _compile_gate(args, "check")


def cmd_compile(args):
    """§S3 fleet-uniform `compile` verb — arduino-cli compile; on failure ingest
    the captured build output to /api/v2/runs/compile (never the v1 shim). The
    firmware-compile counterpart of the fleet's `compile`/`check` gate."""
    return _compile_gate(args, "compile")


def cmd_auto_ingest(args):
    """§S3 fleet-uniform `auto-ingest` verb — ingest a PRE-EXISTING native reports
    dir (default `<native_dir>/reports`) with NO toolchain invocation; a bound
    agent's run is server-stamped with its registered cycle. Uniform with
    bun/python/mvn/rust."""
    pd = _project_dir(args)
    key = _load_env(pd)
    agent_id = _agent_id(args)
    sub = (getattr(args, "dir", None) or "tests/native").replace("\\", "/")
    native_dir = os.path.join(pd, *sub.split("/"))
    reports_dir = args.reports or os.path.join(native_dir, "reports")
    if not os.path.isabs(reports_dir):
        reports_dir = os.path.join(pd, reports_dir)
    reports = sorted(glob.glob(os.path.join(reports_dir, "TEST-*.xml")))
    if not reports:
        # CR-CRU-064 §S4 — same `sys.exit(<message>)` → emit + return 1 swap.
        # This verb invokes NO toolchain, so there is no capture to carry and
        # the helper's blank-capture detail is the honest one.
        message = (f"[crucible] no JUnit (TEST-*.xml) under {reports_dir} "
                   f"— nothing to ingest")
        sys.stderr.write(message + "\n")
        _emit_axi("auto-ingest", False,
                  {"help": _axi().no_report_help("auto-ingest", "TEST-*.xml")},
                  _axi_context(pd, agent_id=agent_id),
                  [_axi().no_report_warning("auto-ingest", "TEST-*.xml", 1, "")],
                  message)
        return 1
    # CR-CRU-111 §S2/AC3 — NO tier: this verb runs no tests at all. It ingests
    # TEST-*.xml files it merely FOUND under `--reports`, so it cannot know
    # what dependency that run took — the DICT-KEY spelling of the unearned
    # stamp, and AC3's own named worse case. AC13's "every test ingest carries
    # a tier" governs the runs this client RUNS, never the reports it finds.
    # It ran no runner either, so it sends neither `raw` nor `runnerExit`.
    context = _axi().cycle_context(_run_context(), getattr(args, "cycle", None))
    # CR-CRU-094 §S3 — this verb invokes no toolchain and offers no `--cycle`,
    # so its ingest is the furthest from the run that produced the reports and
    # an unattributed store here is the hardest to notice; before the POST.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, key, agent_id, cycle_id=getattr(args, "cycle", None),
        context=context)
    resp = _file_reports(pd, agent_id, reports, context=context or None)
    _emit_run_axi("auto-ingest", resp, pd, agent_id,
                  warnings=preflight_warnings + (
                      [] if resp.get("ok") else [_axi().ingest_failed_warning(
                          "auto-ingest", _base_url())]))
    failed = _axi().filed_run(resp).get("failed")
    return 0 if (resp.get("ok") and not failed) else 1


def _gate_scope_inputs(args):
    """What this client's gate scopes by, handed both to `pre-merge-gate`
    and to `scope`, so the two answer from one place."""
    return {"surface": _TIER_DECLARATION_SURFACE, "stack": _STACK,
            "project_dir": lambda: _project_dir(args)}


def cmd_scope(args):
    """What `pre-merge-gate --scope` would select for the current change,
    with nothing run and nothing filed. Delegates to the shared
    implementation."""
    return _axi().answer_gate_scope(
        args, project_key_fn=lambda a: _project_key(_project_dir(a)),
        **_gate_scope_inputs(args))


def cmd_pre_merge_gate(args):
    """§S3 ORCHESTRATOR pre-merge gate — fail-fast arduino-cli `compile` →
    `regression --coverage`. On compile failure the compile-failure event is
    posted and regression is SKIPPED (non-zero exit); on compile success the
    regression run posts the tier:'regression' event with coverage attached."""
    # The regression's `[targets.*]` declaration is checked before anything
    # else, the compile included; then a gate scoped to named suites that
    # cannot run as asked is refused.
    _check_stream_declaration(args, "junit", True)
    _axi().refuse_unrunnable_scoped_gate(
        args, get=_get, project_key=lambda: _project_key(_project_dir(args)),
        **_gate_scope_inputs(args))
    pd = _project_dir(args)
    # The gate files from its first step on (a failing compile files a compile
    # result), so an unattributed gate is refused before that step.
    _axi().refuse_unattributed_run(
        _get, _project_key(pd), _axi().optional_agent_id(args),
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=_run_context())
    if not getattr(args, "skip_check", False):
        check_args = argparse.Namespace(agent=args.agent, project_dir=args.project_dir,
                                        cycle=getattr(args, "cycle", None))
        # The STEP form (no envelope of its own) — this gate owns stdout.
        _axi().gate_log_stage("compile")
        state = _compile_run(check_args, pd)
        if not state["ok"]:
            print("[crucible] pre-merge gate FAILED at the arduino-cli compile step — "
                  "skipped the regression. Fix the compile first (or --skip-check to bypass).",
                  file=sys.stderr)
            # §S2 — the state reached is "aborted at step 0, the regression
            # never ran": the next action is the compile error, never the
            # gate's own successor. A passing gate falls through to the
            # regression envelope, whose help[] is derived from the RUN state.
            _emit_axi("pre-merge-gate", False,
                      {"stage": "compile", "exit": state["exit"],
                       "help": _axi().gate_step_abort_help(
                           "pre-merge-gate",
                           "fix the arduino-cli compile error(s) reported on "
                           "stderr (or --skip-check to bypass)")},
                      _axi_context(pd, agent_id=state["agent_id"],
                                   cycle_id=state["cycleId"]),
                      [_axi().gate_step_abort_warning(
                          "pre-merge-gate", "arduino-cli compile",
                          "the firmware does not compile")],
                      f"pre-merge-gate: ok=False exit={state['exit']} — "
                      f"aborted at the arduino-cli compile step")
            return state["exit"] or 1
    # The lint stage follows compile: a failing linter stops the gate here.
    stopped = _axi().gate_lint_stage(args, pd, _ops(), stack=_STACK,
                                     agent_id=_axi().optional_agent_id(args),
                                     verb="pre-merge-gate")
    if stopped is None:
        # The declared unit-check stage follows lint, in lint's directory.
        stopped = _axi().gate_unit_check_stage(
            args, pd, _ops(), agent_id=_axi().optional_agent_id(args),
            verb="pre-merge-gate")
    if stopped is not None:
        return stopped
    reg_args = argparse.Namespace(
        agent=args.agent, project_dir=args.project_dir,
        dir=getattr(args, "dir", None), coverage=True,
        cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
        stream_checked=True, stream_key=args.stream_key,
        stream_health=args.stream_health,
        # The gate's own suite runs hermetically when the gate was asked to.
        hermetic=bool(getattr(args, "hermetic", False)))
    # CR-CRU-112 §S1/§S2 — ADDITIVE: this client's own native regression always
    # runs, and every declared target it covers is a SUBSET of that run rather
    # than a replacement for it, so the gate's `suites[]` names them beside it.
    # §S1 (CR-CRU-058) — that body emits under THIS gate's verb, so the gate
    # puts exactly one envelope on stdout under the name the caller invoked.
    return _axi().gate_regression(
        args, surface=_TIER_DECLARATION_SURFACE, stack=_STACK,
        verb="pre-merge-gate",
        # A native `make` target declaration is a NAME and carries no command,
        # so it can name no other stack: every suite declared here is this
        # client's own, and there is nothing to dispatch.
        dispatch=None,
        whole_suite=lambda: _run_native_tests(reg_args, "pre-merge-gate",
                                              "regression", True),
        # With no declared suite that run IS the gate: its envelope names it
        # unreported when it was not filed (the composition names it itself).
        whole_suite_alone=lambda: _run_native_tests(
            reg_args, "pre-merge-gate", "regression", True, name_unfiled=True),
        # A target a gate scoped by its change selected runs on its own, as
        # its tier verb runs it: `make junit-<tier>`, filed under its tier,
        # without coverage.
        run_suite=lambda suite: _run_declared_make_target(
            _gate_suite_args(args), suite.tier, suite.target),
        context=_axi_context(pd, agent_id=args.agent),
        crucible_url=_base_url)


def _gate_suite_args(args):
    """The arguments one declared target's run takes inside the gate: the
    gate's agent, cycle, release and native directory, with no narrowing and
    no coverage. The target's own `[targets.*]` entry is checked by its run."""
    return argparse.Namespace(
        agent=args.agent, project_dir=args.project_dir,
        dir=getattr(args, "dir", None), coverage=False,
        cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
        # The gate's own suite runs hermetically when the gate was asked to.
        hermetic=bool(getattr(args, "hermetic", False)))


# ── CR-CRU-030 §S4/§S6/§S7/§S8 — plan / cycle / status / gate verbs ──────────


def cmd_plan_file(args):
    """§S4 — file a workflow plan (CR + its cycles). CR-CRU-054 §S2b — delegates
    to the shared implementation, which owns the §S5 identity hard stop, the
    wave/title warnings and `context.cr` on BOTH the success and failure
    envelopes (DN §4 finding #2)."""
    return _axi().cmd_plan_file(args, _project_dir(args), _ops())


def _cycle_transition(args, status):
    """§S4 — transition a cycle to `status`, resolving its owning OPEN plan
    first. CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cycle_transition(args, _project_dir(args), _ops(), status)


def cmd_cycle_activate(args):
    return _cycle_transition(args, "active")


def cmd_cycle_done(args):
    return _cycle_transition(args, "done")


def cmd_cycle_skip(args):
    """S2 -- mark a PENDING cycle skipped (exceptional; recorded
    with reason, cause and spec reference). Delegates to the shared
    implementation."""
    return _axi().cmd_cycle_skip(args, _project_dir(args), _ops())


def cmd_cr_close(args):
    """§S4c — close the resolved OPEN plan and post the cr-merged milestone,
    requiring a live registered caller. CR-CRU-054 §S2 — delegates to the
    shared implementation."""
    return _axi().cmd_cr_close(args, _project_dir(args), _ops(),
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
    return _axi().cmd_cycle_add(args, _project_dir(args), _ops())


def cmd_checkpoint(args):
    """§S7 — checkpoint the resolved OPEN plan, requiring a live registered
    caller. CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_checkpoint(args, _project_dir(args), _ops())


def cmd_stop(args):
    """§S7 — project-level stop (POST …/projects/<key>/stop), requiring a live
    registered caller. CR-CRU-054 §S2 — delegates to the shared
    implementation."""
    return _axi().cmd_stop(args, _project_dir(args), _ops())


def cmd_abort(args):
    """§S7 — abort the resolved OPEN plan, requiring a live registered caller.
    CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_abort(args, _project_dir(args), _ops())


def cmd_status(args):
    """§S6 — the work-in-flight READ verb (alias `plans`, no --agent): GET
    …/plans?status=open and return the open plans as a uniform-table §S1
    envelope plus the server's lastClosedCr and filed, encoded per --format
    (toon, the default, or json — one JSON object).
    CR-CRU-054 §S2 — delegates to the shared implementation."""
    return _axi().cmd_status(args, _project_dir(args), _ops())


def cmd_queue(args):
    """CR-CRU-081 §S2 — the queue READ verb (no --agent): the registered CR
    queue (GET …/queue) plus the CR ids a `cr-merged` milestone covers, the two
    landing-record sources the release ceremony's provenance needs. Delegates
    to the shared implementation."""
    return _axi().cmd_queue(args, _project_dir(args), _ops())


def cmd_landings(args):
    """§S9 — the closed plans and the merge commit each recorded, for programs
    such as the release ceremony (read-only, no --agent): GET
    …/plans?status=closed, one {cr, mergeCommit} row per closed plan, encoded
    per --format. Delegates to the shared implementation."""
    return _axi().cmd_landings(args, _project_dir(args), _ops())


def cmd_history(args):
    """§S4 — a project's releases through its client (read-only,
    no --agent): GET …/history as one TOON-AXI table — the default seven
    columns, --fields/--full extras, or --release <label>'s gate runs.
    Delegates to the shared implementation."""
    return _axi().cmd_history(args, _project_dir(args), _ops())


def cmd_release_notes(args):
    """Draft one release's CHANGELOG section from the board (read-only, no
    --agent). Delegates to the shared implementation."""
    return _axi().cmd_release_notes(args, _project_dir(args), _ops())


def cmd_runs(args):
    """List a cycle's or a release's stored test and compile runs
    (read-only, no --agent). Delegates to the shared implementation."""
    return _axi().cmd_runs(args, _project_dir(args), _ops())


def cmd_run(args):
    """Show one stored test or compile run of this project (read-only, no
    --agent). Delegates to the shared implementation."""
    return _axi().cmd_run(args, _project_dir(args), _ops())

def cmd_project_meta(args):
    """§S4 — a project's metadata map: a read (GET …/metadata, no
    --agent) or, with --set/--unset, a write (PATCH …/metadata, --agent
    required). Delegates to the shared implementation."""
    return _axi().cmd_project_meta(args, _project_dir(args), _ops())

def cmd_lint(args):
    """Run the project's declared linter in the project dir and, with
    --agent, file it as a lint record. Delegates to the shared lint runner."""
    return _axi().cmd_lint(args, _project_dir(args), _ops(), stack=_STACK)

def cmd_project_create(args):
    """Create this project on the board, or find it, by its token. The root
    is `--project-dir` made absolute: `_project_dir`, which exits on a
    missing `.env`, is never called. Delegates to the shared implementation."""
    return _axi().cmd_project_create(args, os.path.abspath(args.project_dir), _ops())

# ── CR-CRU-091 §S3/§S9 — roadmap registration: five thin delegators ────────
#
# The verbs land ONCE in `clients/_crucible_axi.py` (the CR-CRU-054 DRY rule);
# what lives here is the `queue-file` shape and nothing more. §S9: the client
# half owns argument parsing, the asking, exit codes and the envelope — never
# a business rule, so every one of these bodies is a single delegating call.


def cmd_release_propose(args):
    """§S3 — record or REVISE a proposed release → POST …/release-proposals.
    Delegates to the shared implementation."""
    return _axi().cmd_release_propose(args, _project_dir(args), _ops())


def cmd_cr_plan(args):
    """§S3/§S6 — declare one CR's release, wave and title → POST …/queue/plan;
    with either undeclared the client ASKS instead of guessing. Delegates to
    the shared implementation."""
    return _axi().cmd_cr_plan(args, _project_dir(args), _ops())


def cmd_wave_sequence(args):
    """§S4 — author a whole wave's order in ONE call → POST …/queue/sequence.
    Delegates to the shared implementation."""
    return _axi().cmd_wave_sequence(args, _project_dir(args), _ops())


def cmd_cr_depends(args):
    """CR-CRU-106 §S1 — declare one CR's COMPLETE dependency set → POST
    …/queue/depends; with `--on` undeclared the client ASKS instead of
    guessing. Delegates to the shared implementation."""
    return _axi().cmd_cr_depends(args, _project_dir(args), _ops())


def cmd_release_remove(args):
    """List one label's release records, or remove a stray one behind the
    run-deletion gate. Delegates to the shared implementation."""
    return _axi().cmd_release_remove(args, _project_dir(args), _ops())


def cmd_release_start(args):
    """Record that a proposed release has started: its branch was cut.
    Delegates to the shared implementation."""
    return _axi().cmd_release_start(args, _project_dir(args), _ops())


def cmd_release_gate(args):
    """Review the whole release with no-mistakes, measured from the
    production branch. Delegates to the shared implementation."""
    return _axi().cmd_release_gate(args, _project_dir(args), _ops(),
                                    client_main=main)


def cmd_cr_supersede(args):
    """§S3 — record that a CR's work moves to a successor → POST
    …/queue/<cr>/supersede. Delegates to the shared implementation."""
    return _axi().cmd_cr_supersede(args, _project_dir(args), _ops())


def cmd_cr_void(args):
    """§S3 — record that a CR's work is not happening → POST
    …/queue/<cr>/void. Delegates to the shared implementation."""
    return _axi().cmd_cr_void(args, _project_dir(args), _ops())


# ── CR-CRU-092 §S6/§S9 — `next`: one thin delegator ────────────────────────


def cmd_next(args):
    """§S2 — ask the DECLARED roadmap what is actionable now → GET …/next,
    answering NEXT | HOLD | DRAINED. Read-only (§S4): no --agent, no write.
    Delegates to the shared implementation."""
    return _axi().cmd_next(args, _project_dir(args), _ops())


# ── CR-CRU-075 §S1 — `queue-file`: one thin delegator ──────────────────────


def cmd_queue_file(args):
    """§S2 — parse docs/changes/README.md (or --from-file) into queue entries
    and POST the full set to /api/v2/projects/<key>/queue. Delegates to the
    shared implementation."""
    return _axi().cmd_queue_file(args, _project_dir(args), _ops())


def _add_project_dir_arg(p):
    """§S4/AC10 — the project-dir flag ALONE, named exactly as the other four
    clients name theirs. This client's `common` parent bundles `--agent` with
    `--project-dir`, and `next` must declare no identity flag at all, so the
    read-only verbs get the one flag they do need without the one they must
    not have."""
    p.add_argument("--project-dir",
                   help="Override project root (default: "
                        "$ARDUINO_CRUCIBLE_PROJECT_DIR, else CWD). The .env "
                        "there must hold CRUCIBLE_PROJECT_KEY.")


# ── CR-CRU-013 §S5 / §S8 — fleet gate / milestone verbs ─────────────────────


def _agent_id(args):
    """CR-CRU-044 §S5 — the agentId for a fleet event: the identity is
    DECLARED (`--agent`) or the verb FAILS. Delegates to the shared fleet
    resolver so all five clients cannot drift apart again.

    There is no fallback: the old filename-derived default
    (`"arduino-crucible"`) fabricated an identity from this script's own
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
    return _axi().cmd_gate_report(args, _project_dir(args), _ops())


def cmd_gate_run(args):
    """§S8 — axi PROXY wrapper around `no-mistakes axi run`. CR-CRU-054 §S2 —
    delegates to the shared implementation; tool discovery stays HERE (this
    module's own `shutil`) so each client's harness keeps its patch seam."""
    return _axi().cmd_gate_run(
        args, _project_dir(args), shutil.which("no-mistakes"), _ops())


def cmd_gate_respond(args):
    """§S1 — axi PROXY wrapper around `no-mistakes axi respond`: delegates to
    the shared implementation, which records the decision and drives the run
    through the runner `gate-run` uses; tool discovery stays HERE (this
    module's own `shutil`) so each client's harness keeps its patch seam."""
    return _axi().cmd_gate_respond(
        args, _project_dir(args), shutil.which("no-mistakes"), _ops())


def cmd_milestone(args):
    """POST a workflow milestone. §S4b — CR-CRU-054 §S2b delegator to the shared
    implementation, which writes the legacy line to STDERR so it can never
    corrupt the §S1 envelope stream (DN §4 finding #1)."""
    return _axi().cmd_milestone(args, _project_dir(args), _ops())


# ── §S14 — no-arg live dashboard ─────────────────────────────────────────────

_DASHBOARD_PURPOSE_LINE = (
    "arduino-crucible.py -- Arduino-firmware Crucible CLI "
    "(agent lifecycle, native-test/compile ingest, plan/cycle verbs)."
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


def _add_gate_cycle_arg(p):
    """CR-CRU-056 — bind `--cycle` on a GATED verb (CR-CRU-054 §S2 — delegates
    to the shared binding so all five clients document it identically)."""
    return _axi().add_gate_cycle_arg(p)


def _add_run_release_arg(p):
    """§S1 — `--release` on a test-run verb, beside `--cycle` (delegates to the
    shared declaration so all five clients document it identically)."""
    return _axi().add_run_release_arg(p)


# The native target-dir help, at module scope because the tier verbs' flag
# adders below are module-level functions the shared registrar calls.
_DIR_HELP = ("test-target subdir under the project (default tests/native; "
             "e.g. tests/native-mock for the ArduinoFake L2 tier)")


# ── CR-CRU-111 §S1/AC5 — the flags each tier-named verb OWNS ─────────────
#
# `unit` and `regression` pre-date the shared tier registration and keep every
# flag they had: the registrar supplies the name, the help and the tier
# binding, each verb's own surface rides its `TierVerb.add_args`.


def _add_native_dir_arg(p):
    p.add_argument("--dir", default="tests/native", help=_DIR_HELP)


_PLACE_DIR_HELP = ("run in this test-target subdir under the project instead of "
                   "the tier's place; only its Makefile is read: its "
                   "`junit-<tier>` runs when declared, else `make junit`")


def _add_place_dir_arg(p):
    """A place-run tier verb's `--dir`: no default, so a run that names no
    directory is resolved to the tier's place (`_resolve_tier_place`)."""
    p.add_argument("--dir", default=None, help=_PLACE_DIR_HELP)


def _place_tier_verb(func, tier, *extra_adders):
    """The `TierVerb` of a place-run tier: its help names the place, `--dir`
    and the `junit-<tier>` override."""
    place = _TIER_PLACES[tier]
    return _axi().TierVerb(
        func,
        f"Runs `make junit` in {place} -> /api/v2/runs; a `junit-{tier}` "
        f"target declared in tests/native/Makefile runs instead, and --dir "
        f"names another directory, whose Makefile alone is read. A run in "
        f"which no case ran is refused (tier-selection-empty).",
        (_add_place_dir_arg, _add_gate_cycle_arg, _add_run_release_arg,
         _add_reports_arg, _add_log_arg, *extra_adders))


def _add_native_coverage_arg(p):
    _axi().add_regression_coverage_arg(p, "lcov")


# CR-CRU-111 §S3/AC6a — WHERE this stack declares a tier, in one line, carried
# by every refusal the shared registrar builds here. This client's tiers run
# by PLACE: `unit` in tests/native, `integration` in tests/sim and `e2e` in
# tests/hil (`_TIER_PLACES`), `regression` the native suite under --dir;
# `module` and `bdd` are DECLARED cells, and the surface that carries a
# declaration is the native Makefile's own target list.
def _add_declared_tier_args(p):
    """§S6 ruling 4 — a DECLARED cell's flag surface: the one its test-running
    siblings (`unit`/`regression`) already take, so the instruction a refusal
    gives can actually be typed (AC14b — the refusal names `--dir`, and the
    verb that printed it had no `--dir` to accept). `--agent` and
    `--project-dir` ride the `common` parent, as they do for every verb here."""
    _add_native_dir_arg(p)
    _add_gate_cycle_arg(p)
    _add_run_release_arg(p)
    _add_reports_arg(p)
    _add_log_arg(p)


_REPORTS_HELP = _axi().REPORTS_HELP


def _add_reports_arg(p):
    """The run's reports dir, handed to `make` as REPORTS_DIR (COVERAGE_DIR
    beneath it) and read back from there (the shared rule)."""
    p.add_argument("--reports", help=_REPORTS_HELP)


def _add_log_arg(p):
    """CR-CRU-157 §S0 — a suite-running verb streams its runner's output to
    `--log` as it is produced, as it does to stderr."""
    p.add_argument(
        "--log",
        help="Write the FULL run output (combined stdout+stderr) to this path in addition "
             "to streaming it, so an agent can read the run back for debugging.",
    )


def _read_declared_make_target(args, target):
    """§S6, arduino's READ — a rule named for the tier in the native-host
    Makefile under `--dir`. A make RULE is a line beginning with the target
    name and a colon, so a target merely mentioned in a recipe or a comment is
    not a declaration."""
    sub = (getattr(args, "dir", None) or "tests/native").replace("\\", "/")
    return target if _makefile_declares(_project_dir(args), sub, target) else None


def _makefile_declares(pd, sub, target):
    """Whether the Makefile in `sub` (relative to `pd`) declares a `target`
    rule: None when there is no Makefile there to read."""
    makefile = os.path.join(pd, *sub.strip("/").split("/"), "Makefile")
    try:
        with open(makefile, encoding="utf-8") as handle:
            text = handle.read()
    except OSError:
        return None
    return re.search(rf"^{re.escape(target)}\s*:", text, re.M) is not None


def _run_declared_make_target(args, tier, target):
    """§S6, arduino's RUN — that native-host target, ingested under the tier of
    the VERB that asked for it."""
    return _run_native_tests(args, tier, tier,
                             bool(getattr(args, "coverage", False)),
                             target=target)


_TIER_DECLARATION_SURFACE = _axi().DeclaredTierSurface(
    target="junit-<tier>",
    names="a native-host `make` target for it in the Makefile under --dir "
          "(e.g. `make <target>`)",
    read=_read_declared_make_target,
    run=_run_declared_make_target,
    add_args=(_add_declared_tier_args,),
    # CR-CRU-112 §S1 — this stack's declarable target NAMES are the tier
    # vocabulary itself (`junit-<tier>`), so the enumeration is the lookup
    # above asked for each tier: the same Makefile read, without the
    # single-name filter.
    suites=_axi().template_declared_suites,
    # A `module`/`bdd` refusal names the tier verbs that run on this
    # project, as the place verbs' refusal does.
    runnable=_runnable_tiers,
)


# The ROOT help's description, printed as written (RawDescriptionHelpFormatter)
# so the make contract keeps one variable per line and its Makefile snippet
# keeps its shape.
_CLI_DESCRIPTION = (
    "Arduino-firmware Crucible stack script: runs a project's tests through its\n"
    "own Makefile (`make junit`) and ingests the JUnit result to Crucible;\n"
    "`check` compiles the sketch with arduino-cli.\n"
    "Each tier verb runs in its own place: `unit` in tests/native (the native\n"
    "host tests), `integration` in tests/sim (under a simulator), `e2e` in\n"
    "tests/hil (on the board). A `junit-<tier>` target declared in\n"
    "tests/native/Makefile runs instead, and --dir names another directory.\n"
    "Run `<verb> --help` for a verb's own flags.\n"
    "\n"
    "The make contract: the variables a native run hands the Makefile under --dir.\n"
    "REPORTS_DIR   set only when the run has its own reports directory (--agent\n"
    "              or --reports): write the JUnit TEST-*.xml there. Unset, the\n"
    "              Makefile's own default applies. A Makefile that ignores it\n"
    "              writes to its own reports/; the client moves that output in\n"
    "              and warns.\n"
    "COVERAGE_DIR  set only on a coverage run with its own reports directory: the\n"
    "              directory to write lcov.info to; ignored, it is moved in and\n"
    "              warned about the same way.\n"
    "TESTS         the space-separated test-file stems given to --tests: build and\n"
    "              run only those test binaries. Declare it with `TESTS ?=`, so the\n"
    "              value from the environment wins over the Makefile's default (a\n"
    "              plain `TESTS =` would override it).\n"
    "TEST_NAME     the comma-separated names given to --name: hand it to each test\n"
    "              binary, quoted, as Unity's -f, which runs the tests whose name\n"
    "              or file contains one of them. The binaries must be built with\n"
    "              UNITY_USE_COMMAND_LINE_ARGS and from a runner that parses its\n"
    "              options (the Unity runner generator's cmdline_args option).\n"
    "TESTS and TEST_NAME are never inherited from the shell: the client sets each\n"
    "from its own flag or removes it.\n"
    "`make <target>` exits non-zero when a test binary fails, as the loop below\n"
    "does: a run without --agent exits with make's exit. For example:\n"
    "\n"
    "    REPORTS_DIR ?= reports\n"
    "    COVERAGE_DIR ?= coverage\n"
    "    TESTS ?= $(basename $(notdir $(wildcard test_*.c)))\n"
    "    for t in $(TESTS); do \\\n"
    "      ./build/$$t $(if $(TEST_NAME),-f \"$(TEST_NAME)\") || exit 1; done\n"
    "\n"
    "One JUnit report per test file, named TEST-<stem>.xml, is recommended; a\n"
    "combined report also works, as the client reads each case's classname.\n"
    "A Makefile that ignores TESTS or TEST_NAME is named in a warning. A case's\n"
    "classname is judged against --tests only when it names a test source\n"
    "(<stem>.c, .cpp or .ino) under --dir; any other classname is not judged.\n"
    "\n"
    "A declared target streams its tests. The project's crucible.toml declares\n"
    "it under its native dir (--dir, relative to --project-dir) joined by / to\n"
    "the make target:\n"
    "\n"
    "    [targets.\"tests/native/junit\"]\n"
    "    framework = \"arduino-native\"\n"
    "    stream = { codec = \"crucible-events\", path = \"env:CRUCIBLE_STREAM\" }\n"
    "\n"
    "CRUCIBLE_STREAM  set for a declared target on a run with --agent: the absolute\n"
    "              path of <REPORTS_DIR>/crucible-events.ndjson, emptied before\n"
    "              make spawns. The harness opens it in append mode and, as each\n"
    "              test ends, writes its line in one write and flushes after it\n"
    "              (several binaries, possibly under make -j, append to it):\n"
    "    {\"event\":\"test-end\",\"suite\":\"…\",\"name\":\"…\",\"status\":\"pass|fail|pending\",\n"
    "     \"duration_ms\":…,\"failure\":{\"message\":\"…\"}}\n"
    "              status is pass, fail or pending (Unity's IGNORE is pending).\n"
    "              The harness writes no run-start and no run-end: the client\n"
    "              appends the run-end from the run's TEST-*.xml, which the\n"
    "              harness still writes. When the variable is unset, the harness\n"
    "              writes nothing to it.\n"
    "\n" + _axi().BOARD_CONFIGURATION_HELP
)


def main():
    common = _axi().UsageParser(add_help=False)
    common.add_argument("--agent",
                        help="Agent id — a free-form identifier. Nothing derives one: "
                             "there is no filename default and no env fallback, so any "
                             "verb that POSTs under an agentId hard-stops without it. "
                             "The role is declared by --role and is never inferred "
                             "from the agentId's shape.")
    common.add_argument("--project-dir",
                        help="subproject dir with .env + tests/native "
                             "(default: $ARDUINO_CRUCIBLE_PROJECT_DIR or CWD)")
    p = _axi().UsageParser(
        description=_CLI_DESCRIPTION,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    # §S14 — subcommand is OPTIONAL: a bare invocation falls through to the
    # no-arg live dashboard, never argparse's required-subcommand error.
    sub = p.add_subparsers(dest="cmd", required=False)

    t = sub.add_parser("test", parents=[common],
                       help="run native host tests (make junit) -> /api/v2/runs (§S2)")
    t.add_argument("--dir", default="tests/native", help=_DIR_HELP)
    _add_gate_cycle_arg(t)
    _add_run_release_arg(t)
    _add_reports_arg(t)
    _add_log_arg(t)
    _add_narrowing_args(t)
    _axi().add_hermetic_arg(t)
    t.set_defaults(func=cmd_test)

    # ── CR-CRU-111 §S1 — the SIX tier verbs, from the fleet's own registrar ─
    #
    # `unit`, `integration` and `e2e` run in their own place; `regression`
    # keeps its handler, flags and behaviour; `module` and `bdd` run a
    # declared target or refuse. The help each verb prints says what it
    # RUNS and no longer what tier the run claims — this client sends no tier
    # yet, and help that says otherwise contradicts the board. `common` is the
    # parent for the reason the other registrars take it: these verbs write,
    # so they carry --agent.
    tier_verb = _axi().TierVerb
    _axi().add_tier_verbs(
        sub,
        # pi-lens-ignore: C408 — the keyword form keeps the tier names out of a string-keyed literal, so the shared module holds the one copy of the tier vocabulary
        dict(unit=_place_tier_verb(cmd_unit, "unit",  # noqa: C408
                                   _add_narrowing_args),
             integration=_place_tier_verb(cmd_integration, "integration"),
             e2e=_place_tier_verb(cmd_e2e, "e2e"),
             regression=tier_verb(
                 cmd_regression,
                 "Runs the full native suite under --dir -> "
                 "/api/v2/runs; --coverage sends the lcov.",
                 (_add_native_dir_arg, _add_native_coverage_arg,
                  _add_gate_cycle_arg, _add_run_release_arg, _add_reports_arg,
                  _add_log_arg))),
        declares=_TIER_DECLARATION_SURFACE,
        parents=[common])

    ai = sub.add_parser("auto-ingest", parents=[common],
                        help="ingest a PRE-EXISTING native reports dir (no toolchain) (§S3)")
    ai.add_argument("--dir", default="tests/native", help=_DIR_HELP)
    ai.add_argument("--reports",
                    help="reports dir holding TEST-*.xml (default <native_dir>/reports)")
    _axi().add_filing_cycle_arg(ai)
    ai.set_defaults(func=cmd_auto_ingest)

    ck = sub.add_parser("check", parents=[common],
                        help="arduino-cli compile -> /api/v2/runs/compile on failure")
    _axi().add_filing_cycle_arg(ck)
    ck.set_defaults(func=cmd_check)
    _axi().add_lint_verb(sub, cmd_lint, add_args=(_add_project_dir_arg,))

    cpl = sub.add_parser("compile", parents=[common],
                         help="arduino-cli compile -> /api/v2/runs/compile on failure (§S3)")
    _axi().add_filing_cycle_arg(cpl)
    cpl.set_defaults(func=cmd_compile)

    stages, stages_description = _axi().gate_stages_help(
        check="arduino-cli compile", tests=_axi().GATE_TESTS_WHOLE_SUITE,
        regression="regression --coverage over the native host tests",
        notes="The [lint] table runs clang-tidy, say. --skip-check skips the "
              "compile stage only, never lint.")
    pmg = sub.add_parser("pre-merge-gate", parents=[common],
                         help=stages, description=stages_description)
    pmg.add_argument("--dir", default="tests/native", help=_DIR_HELP)
    pmg.add_argument("--skip-check", action="store_true",
                     help="skip the fail-fast arduino-cli compile step")
    _axi().add_skip_lint_arg(pmg)
    _axi().add_skip_unit_check_arg(pmg)
    _add_gate_cycle_arg(pmg)
    _add_run_release_arg(pmg)
    _axi().add_gate_suites_arg(pmg)
    _add_log_arg(pmg)
    _axi().add_hermetic_arg(pmg)
    pmg.set_defaults(func=cmd_pre_merge_gate)
    _axi().add_scope_verb(sub, cmd_scope, add_args=(_add_project_dir_arg,))

    r = sub.add_parser("register", parents=[common],
                       help="register/heartbeat the agent (TDD roles must bind a "
                            "cycle with --cycle)")
    # CR-CRU-044 §S3 — role is first-class DATA: --role is REQUIRED and
    # enum-constrained (it was unconstrained free text before).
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
    r.add_argument("--source", default="claude-md",
                   choices=["claude-md", "package-json", "git-repo", "manual"],
                   help="Identity discovery source per agent-protocol (default: claude-md)")
    r.set_defaults(func=cmd_register)

    u = sub.add_parser("unregister", parents=[common], help="remove the agent")
    u.set_defaults(func=cmd_unregister)

    pf = sub.add_parser("plan-file", parents=[common],
                        help="File a cycle plan; prints the ASSIGNED numeric cycle ids. "
                             "Requires --agent <registered id> (§S2b) — the registered id is "
                             "also stored as the plan's orchestrator (the free-text "
                             "--orchestrator label is retired).")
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
    pf.add_argument("--wave", help="Wave number (§S3). Resolution: --wave > $WORKFLOW_WAVE.")
    _axi().add_plan_file_release_arg(pf)
    pf.set_defaults(func=cmd_plan_file)

    ca = sub.add_parser("cycle-activate", parents=[common],
                        help="Transition a plan cycle to active. "
                             "Requires --agent <registered id> (§S2b).")
    ca.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
    ca.set_defaults(func=cmd_cycle_activate)

    cdn = sub.add_parser("cycle-done", parents=[common],
                         help="Transition an ACTIVE plan cycle to done. "
                              "Requires --agent <registered id> (§S2b).")
    cdn.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
    cdn.set_defaults(func=cmd_cycle_done)

    # S2 -- the shared registrar builds the subparser once.
    _axi().add_cycle_skip_verb(sub, cmd_cycle_skip, parents=[common])

    cc = sub.add_parser("cr-close", parents=[common],
                        help="Close the single OPEN plan (PATCH status=closed + merge.commit). "
                             "Requires --agent <registered id> (§S2b).")
    cc.add_argument("--commit", required=True, help="Merge commit sha.")
    cc.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_cr_close_gate_arg(cc)
    cc.set_defaults(func=cmd_cr_close)

    cad = sub.add_parser("cycle-add", parents=[common],
                         help="Append a cycle to a plan (POST …/plans/<id>/cycles). "
                              "Requires --agent <registered id> (§S2b).")
    cad.add_argument("label", help="Label for the new cycle.")
    cad.add_argument("--cr", help="Disambiguate when multiple plans exist.")
    _axi().add_cycle_add_target_args(cad)
    cad.set_defaults(func=cmd_cycle_add)

    cp = sub.add_parser("checkpoint", parents=[common],
                        help="Checkpoint the resolved OPEN plan (POST …/plans/<id>/checkpoint). "
                             "Requires --agent <registered id> (§S2b).")
    cp.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    cp.set_defaults(func=cmd_checkpoint)

    stp = sub.add_parser("stop", parents=[common],
                         help="Stop the project — checkpoint every open plan. "
                              "Requires --agent <registered id> (§S2b).")
    stp.set_defaults(func=cmd_stop)

    ab = sub.add_parser("abort", parents=[common],
                        help="Abort the resolved OPEN plan. Requires --user-approved "
                             "and --agent <registered id> (§S2b).")
    ab.add_argument("--user-approved", action="store_true",
                    help="Map to body userApproved:true (the server refuses without it).")
    ab.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_change_record_args(ab)  # S2b: abort is recorded
    ab.set_defaults(func=cmd_abort)

    for _name in ("status", "plans"):
        sv = sub.add_parser(_name, parents=[common], help=_axi().STATUS_HELP)
        sv.add_argument("--fields",
                        help="Comma-separated EXTRA columns to add to the minimal "
                             "cr,wave,status,activeCycleId set (§S10).")
        _axi().add_status_format_arg(sv)
        sv.set_defaults(func=cmd_status)

    # ── CR-CRU-081 §S2 — the landing-record READ verb (no --agent) ──
    qv = sub.add_parser("queue", parents=[common], help=_axi().QUEUE_HELP)
    _axi().add_queue_view_args(qv)
    qv.set_defaults(func=cmd_queue)

    # §S9 — the closed plans' landing commits READ verb (no --agent)
    lv = sub.add_parser("landings", parents=[common], help=_axi().LANDINGS_HELP)
    _axi().add_status_format_arg(lv)
    lv.set_defaults(func=cmd_landings)

    # §S4 — a project's release history READ verb (no --agent)
    hv = sub.add_parser("history", parents=[common], help=_axi().HISTORY_HELP)
    _axi().add_history_args(hv)
    hv.set_defaults(func=cmd_history)

    # §S4 — the project metadata map: read, or write with --set/--unset.
    # Not `common`'s child: its `--agent` is required only for a write, so the
    # verb declares its own, beside the project-dir flag alone.
    pmv = sub.add_parser("project-meta", help=_axi().PROJECT_META_HELP)
    _axi().add_project_meta_args(pmv)
    pmv.add_argument("--agent", help=_axi().PROJECT_META_AGENT_HELP)
    _add_project_dir_arg(pmv)
    pmv.set_defaults(func=cmd_project_meta)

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
        parents=[common])

    # ── CR-CRU-106 §S1 — the DEPENDENCY axis, its own verb and its own
    # registrar (`add_roadmap_verbs`' contract is CR-CRU-091's frozen five).
    # `common` is the parent for the same reason it is above: the verb
    # writes, so it carries --agent.
    _axi().add_cr_depends_verb(sub, cmd_cr_depends, parents=[common])
    # The stray-release-record removal verb, built by its module's shared
    # registrar.
    _axi().add_release_remove_verb(sub, cmd_release_remove, parents=[common])
    _axi().add_release_start_verb(sub, cmd_release_start, parents=[common])
    _axi().add_release_gate_verb(sub, cmd_release_gate, parents=[common])

    # ── CR-CRU-092 §S6 — the roadmap READ verb. Its subparser is built by the
    # SHARED registrar for the same reason; only `--project-dir` is this
    # client's own. No --agent: `next` is read-only (§S4), so `common` (which
    # bundles --agent) is deliberately NOT the parent here.
    _axi().add_next_verb(sub, cmd_next, add_args=(_add_project_dir_arg,))

    # The stored-run READ verbs, built by the shared registrar; only this
    # client's project-dir argument is its own. No --agent: both are read-only.
    _axi().add_run_read_verbs(sub, {"runs": cmd_runs, "run": cmd_run},
                              add_args=(_add_project_dir_arg,))
    # The release-notes READ verb, built by its module's shared registrar; no
    # --agent, so `common` is not its parent.
    _axi().add_release_notes_verb(sub, {"release-notes": cmd_release_notes},
                                  add_args=(_add_project_dir_arg,))

    # ── CR-CRU-075 §S1 — the queue REGISTRATION verb, shared registrar for the
    # same reason: one verb, one flag surface across five clients. Like `next`
    # it declares no identity, so `common` is not the parent here; only this
    # client's own project-dir convention is injected.
    _axi().add_queue_file_verb(sub, cmd_queue_file,
                               add_args=(_add_project_dir_arg,))

    gr = sub.add_parser("gate-run", parents=[common],
                        help="axi PROXY: run `no-mistakes axi run`, post throttled interim + final gates.")
    gr.add_argument("--intent", required=True, help="The intent/goal passed down to `axi run`.")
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
    gr.set_defaults(func=cmd_gate_run)

    # §S1 — the gate DECISION verb, through the shared registrar so five
    # clients cannot fork its flag surface; it drives the run through the
    # same runner as gate-run.
    _axi().add_gate_respond_verb(sub, cmd_gate_respond,
                                 parents=[common])

    grp = sub.add_parser("gate-report", parents=[common],
                         help="Report a single already-run gate → POST /api/v2/gates.")
    grp.add_argument("--outcome", required=True, help="Gate outcome (checks-passed|passed|failed|cancelled).")
    grp.add_argument("--commit", help="The pushed commit sha (gate.push.commit).")
    grp.add_argument("--steps", help='Comma-separated "name:status" step results.')
    grp.add_argument("--intent", help="Gate intent (default: derived from --outcome).")
    grp.add_argument("--full", action="store_true",
                     help="Emit large text fields untruncated (§S11).")
    _axi().add_gate_release_arg(grp)
    grp.set_defaults(func=cmd_gate_report)

    ms = sub.add_parser("milestone", parents=[common],
                        help="POST a workflow milestone → /api/v2/milestones.")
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
    ms.set_defaults(func=cmd_milestone)

    args = p.parse_args()
    # §S14 — no subcommand: run the no-arg live dashboard, not argparse usage.
    if getattr(args, "func", None) is None:
        sys.exit(_axi().run_dashboard(
            cmd_dashboard, lambda a: _project_key(_project_dir(a))))
    # CR-CRU-044 §S5 — dispatch through the shared `run_verb`, which turns an
    # UNDECLARED agent identity into the ok:false hard-stop envelope + a
    # non-zero exit (POSTing nothing) instead of an unhandled traceback.
    # `project-create` reads no key of its own: its hard stop or escaped
    # failure carries an empty context.
    project_key_fn = (None if args.cmd == _axi().PROJECT_CREATE_VERB else
                      lambda a: _project_key(_project_dir(a)))
    sys.exit(_axi().run_verb(
        args.func, args, project_key_fn,
        ops_fn=_ops, project_dir_fn=_project_dir) or 0)


if __name__ == "__main__":
    main()
