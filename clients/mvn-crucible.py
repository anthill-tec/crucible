#!/usr/bin/env python3
# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Maven + Quarkus Crucible CLI — single entry point for orchestrator + the
java RED/GREEN/FIX/VERIFY agent lifecycle ops AND for running Maven test tiers
(surefire unit, module reactor, failsafe e2e, full regression — JaCoCo
coverage opt-in with --coverage).
Replaces inline python / loose curl so each invocation has a stable command
signature (one-time permission approval per signature, not per run).

Java sibling of rust-crucible.py. Tool-specific (Maven / Surefire / Failsafe /
JUnit-XML / JaCoCo), NOT project-specific — the project path + maven dir are
parameterizable, nothing is hardcoded.

The test tiers (the differentiation this script encodes). A `pom.xml` profile
whose id is the tier takes its verb over: `mvn clean test -P<tier>` for unit
and module, `mvn clean verify -P<tier>` for the rest, filing every surefire
and failsafe report the run wrote. None takes coverage.
  unit        Surefire's tests — the RED/GREEN cycle level. `mvn clean test`,
              with `-Dtest=<pattern>` only under --test.
  module      One reactor module's surefire suite, `mvn clean test -pl
              <module> [-am]`. With neither --module nor a declared `module`
              profile it refuses (tier-run-undeclared).
  integration Failsafe's integration tests alone: `mvn clean verify
              -Dtest='!*' -Dsurefire.failIfNoSpecifiedTests=false`, filing only
              failsafe's reports.
  e2e, bdd    Declared-only: the tier's profile runs, `mvn clean verify
              -P<tier>`, and with none the verb refuses (tier-run-undeclared).
              `e2e --failsafe-only` runs `failsafe:integration-test
              failsafe:verify -Pe2e` against a prebuilt package, filing only
              the failsafe reports that run wrote.
  regression  Full reactor suite, coverage-free unless --coverage adds JaCoCo.
              `mvn clean verify` → surefire + failsafe reports (+ jacoco.csv
              with --coverage) sent to /api/v2/runs for the board to decode.
              pre-merge-gate always runs it with coverage.

On unit, module, integration, e2e and bdd, `--profile` is refused before maven
runs on a tier with a declared profile, and for an id that no pom.xml under
the maven dir and no ~/.m2/settings.xml declares. A selection that ran no test
is refused (tier-selection-empty) after maven exits, and nothing is filed.

Subcommands:
  register, unregister  Agent lifecycle (heartbeat / remove).
  unit                  mvn clean test [-Dtest=<pattern>] [-pl m]. Surefire
                        ingest. Compile-fail → mvn test-compile →
                        /api/v2/runs/compile.
  module                mvn clean test -pl <module> [-am]. Surefire ingest.
  integration           mvn clean verify -Dtest='!*'
                        -Dsurefire.failIfNoSpecifiedTests=false. Failsafe ingest.
  compile               mvn clean test-compile [-pl m]. Ingest output to
                        /api/v2/runs/compile (RED-as-compile-fail path).
  e2e                   The declared `e2e` profile: mvn clean verify -Pe2e
                        [-Dnative] [-pl m] (or, with --failsafe-only, mvn
                        failsafe:integration-test failsafe:verify -Pe2e).
                        Ingests failsafe and surefire results. Optional docker.
  bdd                   The declared `bdd` profile: mvn clean verify -Pbdd.
  regression            mvn clean verify (whole reactor) → surefire + failsafe
                        (+ jacoco coverage only with --coverage) →
                        /api/v2/runs.
  auto-ingest           Ingest EXISTING surefire/failsafe reports without running
                        maven (when the caller already ran mvn). Compile fallback.
  docker-up/docker-down docker compose up -d --wait / down -v (compose + services
                        from flags / env / .env; nothing hardcoded).
  pre-merge-gate        fail-fast lint → unit-check → docker-up → regression, plus
                        each of the declared suites it does not run, as a run of
                        its own → docker-down (always, once docker-up has run).
                        One-shot.

Project + Crucible endpoint:
  Reads CRUCIBLE_PROJECT_KEY (a UUID) from <project-dir>/.env.
  Project path: --project-dir > $MVN_CRUCIBLE_PROJECT_DIR > git repo of CWD > CWD.
  Maven dir (where mvnw + target live; e.g. a `backend` subdir):
    --maven-dir > $MVN_CRUCIBLE_MAVEN_DIR > CRUCIBLE_MAVEN_DIR in .env > project dir.
  Optional .env keys: CRUCIBLE_MAVEN_DIR, CRUCIBLE_COMPOSE_FILE,
    CRUCIBLE_DOCKER_SERVICES, CRUCIBLE_BIND_MOUNT_PATHS, CRUCIBLE_COVERAGE_PROFILE
    (read only with regression --coverage, and by pre-merge-gate).
  Posts to the first `[client] url` declared by the project's crucible.toml,
  then the install's (with neither declaring one, a verb that must reach the
  board refuses); v2 endpoints ONLY:
  /api/v2/agents/register|unregister, /api/v2/runs (codec junit, coverage
  codec jacoco), /api/v2/runs/compile. Every report travels inline, as its
  text; the client parses none of them.

Examples:
  # UNIT (targeted RED/GREEN) — one class + ingest
  mvn-crucible.py unit --test BusinessEntityServiceTest --agent CR-ES-12-C1-RED

  # MODULE (whole module suite in a reactor)
  mvn-crucible.py module --module runtime --also-make --agent CR-SU-8-C2-GREEN

  # Compile-only (ingest RED compile failure)
  mvn-crucible.py compile --module runtime --agent CR-SU-8-C1-RED

  # E2E (the pom.xml's `e2e` profile: failsafe / @QuarkusIntegrationTest, JVM)
  mvn-crucible.py e2e --agent CR-ES-12-VERIFY --system-prop api.version=1.4.2
  # E2E native (package already built): just run failsafe
  mvn-crucible.py e2e --failsafe-only --native --agent CR-ES-12-VERIFY

  # REGRESSION (orchestrator pre-merge gate, full suite + coverage)
  mvn-crucible.py regression --agent maya

  # Override maven dir (monorepo backend) / project
  mvn-crucible.py unit --maven-dir backend --test FooTest --agent X
  MVN_CRUCIBLE_PROJECT_DIR=/path/to/repo mvn-crucible.py module --module runtime --agent X
"""

# pi-lens-ignore: I001 — pi-lens lints with its own ruff configuration, which sets no target version, so ruff files `tomllib` as third-party whatever the declared floor
import argparse  # noqa: I001
import contextlib
import glob
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import time
import tomllib
import xml.etree.ElementTree as ET

STALE_THRESHOLD_S = 120
# The STACK this client's runs belong to — the name its sibling clients address
# it by (`mvn-crucible.py`), which is what a gate composes declared suites over
# (CR-CRU-112 §S1).
_STACK = "mvn"

# §S2b cadence (CR-CRU-008; the shared RunNarrator's default) reused by gate-run's interim poll.


# --------------------------------------------------------------------------- #
# Resolution helpers (project dir, maven dir, .env, project key)
# --------------------------------------------------------------------------- #
def _resolve_project_dir(arg_value):
    """--project-dir > $MVN_CRUCIBLE_PROJECT_DIR > git repo of CWD > CWD.

    No project is hardcoded. The `.env` holding CRUCIBLE_PROJECT_KEY must live
    at this resolved root.

    CR-CRU-131 §S1b — the resolved root is BOUND into the shared module, which
    reads this project's `crucible.toml` beside that `.env` for the three
    display limits. Bound HERE, on the client's own boot path, because
    project-dir resolution stays client-specific and the shared module takes it
    ALREADY RESOLVED.
    """
    if arg_value:
        root = arg_value
    elif (env_value := os.environ.get("MVN_CRUCIBLE_PROJECT_DIR")):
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
    path = os.path.join(project_dir, ".env")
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


def _resolve_maven_dir(arg_value, project_dir):
    """Where mvnw + target live. --maven-dir > $MVN_CRUCIBLE_MAVEN_DIR >
    CRUCIBLE_MAVEN_DIR in .env > project_dir. Relative values are joined to the
    project root (e.g. `backend` for a monorepo). Nothing hardcoded.
    """
    sub = (
        arg_value
        or os.environ.get("MVN_CRUCIBLE_MAVEN_DIR")
        or _read_env(project_dir).get("CRUCIBLE_MAVEN_DIR")
    )
    if not sub:
        return project_dir
    return sub if os.path.isabs(sub) else os.path.join(project_dir, sub)


def _mvn_base(maven_dir):
    """Prefer the project's `./mvnw` wrapper (all CI uses it); fall back to `mvn`."""
    wrapper = os.path.join(maven_dir, "mvnw")
    if os.path.exists(wrapper) and os.access(wrapper, os.X_OK):
        return ["./mvnw"]
    return ["mvn"]


def _common_mvn_flags(args):
    """Translate the shared CLI knobs into Maven args (order-independent for mvn).

    CR-CRU-049 §S2 — `-B` (batch mode) leads every invocation. It pins Maven's
    console output to the plain, non-ANSI, non-interactive layout the §S2b
    narrator parses, instead of leaving that mode an implicit consequence of
    Maven's own pipe detection in `_run_logged`. Placed on the SHARED flags
    rather than at the two narrated call sites because the console-text readers
    it also reaches are provably indifferent to it: the compile-output path
    (`_compile_fallback`, `cmd_compile`, `cmd_check` → `_file_compile`) keys
    on `[ERROR]` prefixes, which batch mode preserves verbatim, and the only
    other `stdout.splitlines()` reader (`_docker_clean_check`) parses
    `docker ps`, not Maven. Measured inert on the report-file side.
    """
    flags = ["-B"]
    module = getattr(args, "module", None)
    if module:
        flags += ["-pl", module]
        if getattr(args, "also_make", False):
            flags += ["-am"]
    # A scoped gate's suite run: the modules its change reaches (those it
    # placed and every module depending on them), and every module they
    # depend on, so the reactor builds offline and never against a stale
    # published copy.
    narrowed = getattr(args, "narrowed_modules", None)
    if narrowed:
        flags += ["-pl", ",".join(narrowed), "-am"]
    if getattr(args, "update_snapshots", False):
        flags += ["-U"]
    if getattr(args, "native", False):
        flags += ["-Dnative"]
    for prof in getattr(args, "profile", None) or []:
        flags += ["-P", prof]
    for sp in getattr(args, "system_prop", None) or []:
        flags += [f"-D{sp}"]
    return flags


# --------------------------------------------------------------------------- #
# HTTP + process helpers
# --------------------------------------------------------------------------- #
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


# ── §S2b (CR-CRU-008) — in-run progress narration (class granularity) ──────

# surefire/failsafe class-start line, e.g. `[INFO] Running com.acme.AlphaTest`.
#
# CR-CRU-049 §S3 — version pin. This regex was VERIFIED against real Maven
# output on surefire 3.2.5 and 3.5.4 ONLY (2026-08-03, offline, real `mvnw`
# wrappers + the local ~/.m2 cache). Both emit exactly:
#     [INFO] Running <FQCN>
# and the leading `(?:^|\s)` is what accepts the space after the `[INFO] `
# prefix. Granularity is per CLASS — surefire's contract, not a defect.
# NOT verified: 3.0.0-M7 (its surefire-junit-platform provider jar is absent
# from the local repo and the probe was offline) and 2.22.1 (unexercised).
# Treat those two as unknown, not as covered by a range.
_MVN_RUNNING_LINE = re.compile(r"(?:^|\s)Running ([A-Za-z_][\w.$]*)\s*$")


def _narrate_heartbeat(project_dir, agent_id, message):
    """§S2b — one narration heartbeat via the v2 register/heartbeat verb (no
    new API; a heartbeat against an already-existing agent journals no
    lifecycle event server-side). Best-effort and silent: never raises, never
    prints — the stdout data pipe stays pure and the run can never fail on a
    narration hiccup.

    Returns the server's response dict (or None when the ping was swallowed),
    so a gated run's `GatedRunIdentity` can read its `changed` flag: a tick
    that RE-CREATES a pruned row makes that row this run's to clean up."""
    try:
        # CR-CRU-044 §S1(a) — narration is a liveness ping, not a
        # re-registration: it goes to the role-optional heartbeat verb so it
        # never has to re-declare (nor can it blank) the registered role.
        return _post("/api/v2/agents/heartbeat", {
            "agentId": agent_id,
            "projectKey": _project_key(project_dir),
            "status": "online",
            "message": message,
            # CR-CRU-054 §S2b — `source` must be a member of the documented
            # enum {claude-md, package-json, git-repo, manual}; the historical
            # "openclaw" was outside it and only survived because the server
            # never validated the field.
            "identity": {"displayName": agent_id, "source": "claude-md"},
        })
    except (Exception, SystemExit):
        return None


def _recognise_class_start(line):
    """mvn's half of the shared narration: one surefire/failsafe `Running
    <class>` line is one completion (class granularity is surefire's contract).
    It returns a plain bool, so no class name is carried after the count."""
    return _MVN_RUNNING_LINE.search(line.rstrip("\r\n")) is not None


def _narrator(project_dir, agent_id, xml_total, identity=None, poster=None):
    """This client's `RunNarrator`: mvn's recogniser, M as the larger of the
    classes seen and the TEST-*.xml reports on disk (`xml_total`, re-read at
    every post, so M ratchets toward the true total), and a tick through
    `_narrate_heartbeat`. CR-CRU-056 — under a gated identity a tick that
    RE-CREATES a pruned row makes that row this run's to clean up.

    M never reads below the classes already seen (they are a floor on the
    total before a single report is on disk). The count is of test CLASSES,
    and the narration says so: `running N/M classes`, then `ran N/M classes`.

    On a relayed run (`poster` is its relay's `LandingPoster`) the in-run
    ticks are not posted while the relay's batches land; the closing count
    and `ingesting…` are posted either way."""
    def _tick(message):
        resp = _narrate_heartbeat(project_dir, agent_id, message)
        if identity is not None:
            identity.observe(resp)

    def _total():
        return max(xml_total(), narrator.count)

    tick = _tick if poster is None else poster.withhold_ticks(_tick)
    narrator = _axi().RunNarrator(tick, _recognise_class_start, total=_total,
                                  unit="classes")
    return narrator


def _start_run(project_dir, agent_id, tier=None, context=None, release=None,
               framework=None):
    """Open the run BEFORE maven is spawned, through the shared `open_run`.
    Returns `(run_id, warnings)`; a refusal degrades to a single-shot ingest
    with a warning naming the fallback. A declared run states its
    `framework`."""
    return _axi().open_run(_post, _project_key(project_dir), agent_id, _STACK,
                           tier=tier, context=context, release=release,
                           framework=framework)


def _xml_total_for(maven_dir, module, kinds, reports_dir):
    """A zero-arg count of the TEST-*.xml reports this run's dirs hold — the
    narration's best-known total."""
    def _xml_total():
        return sum(len(glob.glob(os.path.join(d, "TEST-*.xml")))
                   for d in _run_read_dirs(maven_dir, module, kinds, reports_dir))
    return _xml_total


def _run_logged(cmd, cwd, env, log_path, narrator=None, capture=False):
    """Run `cmd` on the shared run path (`run_streamed`): the combined output
    streams live to stderr and `log_path` while maven works, the optional
    `narrator` observes every line, and the returned capture stays
    byte-identical to a capture-after-exit (lets an agent read a long mvn run
    back from a file instead of re-running it). `capture` tees and captures
    the console even with neither a log nor a narrator."""
    return _axi().run_streamed(cmd, cwd, env, log_path, narrator,
                               capture=capture)


# --------------------------------------------------------------------------- #
# Agent lifecycle
# --------------------------------------------------------------------------- #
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


# --------------------------------------------------------------------------- #
# Report discovery (surefire / failsafe JUnit XML, JaCoCo CSV): paths only
# --------------------------------------------------------------------------- #
def _report_dirs(maven_dir, module, kind):
    """Resolve the `<kind>-reports` dirs to read. `kind` is 'surefire' or
    'failsafe'. With --module → just that module's dir. Otherwise the reactor:
    the maven_dir's own target + every nested module target (multi-module libs).
    """
    name = f"{kind}-reports"
    if module:
        return [os.path.join(maven_dir, module, "target", name)]
    dirs = {os.path.join(maven_dir, "target", name)}
    for p in glob.glob(os.path.join(maven_dir, "**", "target", name), recursive=True):
        dirs.add(p)
    return sorted(dirs)


def _dirs_with_xml(dirs):
    return [d for d in dirs if os.path.isdir(d) and glob.glob(os.path.join(d, "TEST-*.xml"))]


def _ran_nothing(result, dirs):
    """Whether the runner exited non-zero while the reports in `dirs` hold no
    results — the shared `ran_nothing` over every `TEST-*.xml` the run wrote.
    `dirs` holding no report at all is the compile fallback's case, not this."""
    return _reports_ran_nothing(result, sorted(
        path for d in dirs for path in glob.glob(os.path.join(d, "TEST-*.xml"))))


def _reports_ran_nothing(result, reports):
    """`_ran_nothing` over the report paths `reports` themselves."""
    return bool(reports) and _axi().ran_nothing(
        result.returncode, _axi().junit_testcase_count(reports))


def _warn_if_stale(dirs):
    now = time.time()
    for d in dirs:
        for x in glob.glob(os.path.join(d, "TEST-*.xml")):
            age = now - os.path.getmtime(x)
            if age > STALE_THRESHOLD_S:
                print(f"[crucible] WARN: report looks stale ({int(age)}s old): {x} "
                      "— did the run actually re-write it? (use `clean` to be sure)",
                      file=sys.stderr)
                return


def _run_reports_dir(args, project_dir):
    """The directory this run's surefire/failsafe reports go to and are read
    from, by the shared rule (`run_reports_dir`): an explicit `--reports` as
    given, else the agent's own directory. None for a run with neither, which
    keeps Maven's own `target/{surefire,failsafe}-reports` exactly as before."""
    reports_arg = getattr(args, "reports", None)
    agent = getattr(args, "agent", None)
    if not reports_arg and not agent:
        return None
    return _axi().run_reports_dir(project_dir, reports_arg, agent)


def _prepare_reports_dir(reports_dir):
    """Create the run's own reports dir and clear the TEST-*.xml and the
    console a previous run left there, so only this run's results are read and
    only this run's console is relayed. Nothing else is touched."""
    if reports_dir is None:
        return
    os.makedirs(reports_dir, exist_ok=True)
    for stale in glob.glob(os.path.join(reports_dir, "TEST-*.xml")):
        os.remove(stale)
    console = os.path.join(reports_dir, _CONSOLE_FILE)
    if os.path.exists(console):
        with contextlib.suppress(OSError):
            os.remove(console)


def _reports_dir_flags(reports_dir, kinds):
    """`-D<kind>.reportsDirectory=<dir>` for each plugin in `kinds` ('surefire',
    'failsafe'), pointing Maven at the run's own directory; none without one."""
    if reports_dir is None:
        return []
    return [f"-D{kind}.reportsDirectory={reports_dir}" for kind in kinds]


def _run_read_dirs(maven_dir, module, kinds, reports_dir):
    """The dirs holding this run's reports: the run's own directory when it has
    one (both plugins write there), else Maven's per-kind `target` dirs."""
    if reports_dir is not None:
        return [reports_dir]
    dirs = []
    for kind in kinds:
        dirs += _report_dirs(maven_dir, module, kind)
    return dirs


def _claim_pinned_reports(maven_dir, module, kinds, reports_dir, since=None):
    """A POM that pins surefire's/failsafe's own `reportsDirectory` in its
    plugin configuration overrides the `-D` location, so Maven wrote to its
    `target/<kind>-reports` instead. When the run's own directory holds no
    TEST-*.xml after the run but those dirs do, move them in and return one
    warning per plugin that was overridden; nothing to do otherwise. With
    `since`, only the reports written at or after it are this run's."""
    if reports_dir is None or glob.glob(os.path.join(reports_dir, "TEST-*.xml")):
        return []
    warnings = []
    for kind in kinds:
        written = []
        for d in _report_dirs(maven_dir, module, kind):
            written += glob.glob(os.path.join(d, "TEST-*.xml"))
        written = _fresh(written, since)
        for path in written:
            shutil.move(path, os.path.join(reports_dir, os.path.basename(path)))
        if written:
            print(f"[crucible] WARN: the POM's own {kind} reportsDirectory "
                  f"overrode -D{kind}.reportsDirectory; moved "
                  f"{len(written)} report(s) into {reports_dir}", file=sys.stderr)
            warnings.append({
                "code": "pom-reports-directory-overrode",
                "detail": f"the POM's own {kind} reportsDirectory overrode "
                          f"-D{kind}.reportsDirectory: Maven wrote to "
                          f"target/{kind}-reports, and the client moved "
                          f"{len(written)} report(s) into {reports_dir}. Drop "
                          f"the pinned reportsDirectory (or set it from "
                          f"${{{kind}.reportsDirectory}}) so the run writes "
                          f"there directly."})
    return warnings


def _report_paths(dirs):
    """Every `TEST-*.xml` in `dirs`: in the order of `dirs`, each directory's
    reports sorted. These are the reports a run sends, as their text, for the
    board to decode; the client reads none of them."""
    return [path for d in dirs
            for path in sorted(glob.glob(os.path.join(d, "TEST-*.xml")))]


# Where a build leaves its JaCoCo CSV, in preference order: the quarkus-jacoco
# extension's output, then the maven plugin's.
_JACOCO_CSVS = ("jacoco-report/jacoco.csv", "site/jacoco/jacoco.csv")


def _jacoco_paths(maven_dir):
    """The JaCoCo CSVs a coverage run sends: the first of `_JACOCO_CSVS` that
    exists under any `target/` at or below `maven_dir` (hidden directories
    excepted, as `glob` excludes them), then every CSV of that name,
    deduplicated and sorted. The board sums several texts as one; `[]` when
    the build left none."""
    for rel in _JACOCO_CSVS:
        paths = sorted(set(
            glob.glob(os.path.join(maven_dir, "target", rel))
            + glob.glob(os.path.join(maven_dir, "**", "target", rel), recursive=True)
        ))
        if paths:
            return paths
    return []


# --------------------------------------------------------------------------- #
# Ingest helpers
# --------------------------------------------------------------------------- #
JUNIT_CODEC = "junit"
JACOCO_CODEC = "jacoco"


def _file_reports(project_dir, agent_id, report_paths, *, raw=None,
                  coverage_paths=(), tier=None, context=None, run_id=None,
                  release=None, runner_exit=None, framework=None):
    """Send a run's surefire/failsafe reports to the board for it to decode:
    the shared `ingest_reports`, which reads the board's health first and,
    unless it refuses, makes ONE `POST /api/v2/runs` carrying `codec:
    "junit"`, every report's text inline, the JaCoCo CSVs as `coverage` when
    any are given, `raw` and `runnerExit`. This client parses none of them.
    Returns the board's answer. The stack rides on the body through the
    shared ingest, and a declared run's `framework` with it."""
    return _axi().ingest_reports(
        _post, _get, stack=_STACK, project_key=_project_key(project_dir),
        agent_id=agent_id, codec=JUNIT_CODEC, report_paths=report_paths,
        raw=raw, coverage_codec=JACOCO_CODEC if coverage_paths else None,
        coverage_paths=coverage_paths, tier=tier, context=context,
        run_id=run_id, release=release, runner_exit=runner_exit,
        framework=framework)


def _ingest_compile(project_dir, agent, output, context=None, run_id=None,
                    release=None):
    """Ingest Maven/javac build output (`_file_compile`); 0 when the board
    took it, else 1."""
    resp = _file_compile(project_dir, agent, output, context=context,
                         run_id=run_id, release=release)
    return 0 if resp.get("ok") else 1


def _file_compile(project_dir, agent, output, context=None, run_id=None,
                  release=None):
    """Ingest Maven/javac build output. Crucible parses `[ERROR] /path/File.java:
    [line,col] message` into structured per-file errors; raw output kept as fallback.
    Returns the board's answer, `{}` when there was none.
    """
    err_count = output.count("[ERROR]")
    payload = {
        "projectKey": _project_key(project_dir),
        "agentId": agent,
        "errors": output,
    }
    ctx = context if context is not None else _run_context()
    if ctx:
        payload["context"] = ctx
    if run_id:
        payload["runId"] = run_id
    resp = _axi().post_ingest(_post, "/api/v2/runs/compile", payload, stack=_STACK,
                              release=release)
    print(f"ingest compile: ok={resp.get('ok')} error_lines={err_count}", file=sys.stderr)
    return resp or {}


def _compile_fallback(maven_dir, project_dir, agent, common_flags, run_id=None,
                      release=None, context=None):
    """No test reports → tests didn't compile. Run `mvn clean test-compile` and
    ingest the build output as a compile failure (the RED-as-compile path).

    CR-CRU-064 §S1/AC2 — returns `(rc, output)`: the captured build output is
    the ONLY cause this path has, and discarding it left the no-report
    warning's `detail` prefix-only. A third element follows them: the cycle
    the board answered the compile record with (`echoed_cycle_id`), which the
    envelope states. Callers that need just the exit code unpack and drop
    the rest."""
    base = _mvn_base(maven_dir)
    cmd = base + ["clean", "test-compile"] + common_flags
    print(f"[crucible] no reports — capturing compile: {' '.join(cmd)}",
          file=sys.stderr)
    result = subprocess.run(cmd, cwd=maven_dir, capture_output=True, text=True)
    output = (result.stdout or "") + (result.stderr or "")
    resp = _file_compile(project_dir, agent, output, context=context,
                         run_id=run_id, release=release)
    return (0 if resp.get("ok") else 1), output, _axi().echoed_cycle_id(resp)


# --------------------------------------------------------------------------- #
# The declared console: a `[targets.<tier>]` entry
# --------------------------------------------------------------------------- #
#: A project's `[targets.<tier>]` entry for a maven run, field by field, and
#: the fields a maven entry may not declare (its record is its JUnit reports,
#: and its coverage follows the verb).
_CONSOLE_FRAMEWORK = "surefire"
_CONSOLE_CODEC = "surefire-console"
_TARGETS_REFUSED_FIELDS = ("junit", "stream", "coverage")
#: The frameworks other stacks declare in the same `[targets.*]` table: an
#: entry naming one is another stack's, skipped rather than refused.
_OTHER_STACKS_FRAMEWORKS = _axi().other_stacks_frameworks("maven")


def _check_console_declaration(args, key):
    """Read the run's `[targets.<key>]` entry from the project's own
    `crucible.toml` and, for a declared run with an agent, the board's health,
    before any board call, `docker-up` or maven. A refusal raises the shared
    `DeclarationRefused` hard stop. A key already checked on `args` is not
    checked again, so a body run on behalf of a checked verb reads nothing
    twice. The health a declared run read is kept on `args`
    (`console_health`, by key) for the run body's relay."""
    checked = getattr(args, "console_checked", None) or set()
    if key in checked:
        return
    path = os.path.join(_resolve_project_dir(args.project_dir), "crucible.toml")
    if _declared_entry(path, key) and getattr(args, "agent", None):
        health = _get(_axi().INGEST_HEALTH_PATH)
        refusal = _console_health_refusal(health, key)
        if refusal is not None:
            raise _axi().DeclarationRefused(
                refusal, ["run against a board that reads the console", "status"])
        args.console_health = {**(getattr(args, "console_health", None) or {}),
                               key: health}
    args.console_checked = checked | {key}


def _declared_entry(path, key):
    """Whether the project's `crucible.toml` at `path` declares the maven
    entry under `key`. No file, no entry, or another stack's entry is
    undeclared; a file that does not parse, or an entry at fault, raises the
    `DeclarationRefused` hard stop naming the table and the field."""
    table = f"[targets.{key}]"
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
        f"{table} in {path} declares `{field}` = {value!r}, which a maven run "
        f"cannot take: a maven run is declared framework = \"{_CONSOLE_FRAMEWORK}\" "
        f"with console = \"{_CONSOLE_CODEC}\" and nothing else; nothing was run",
        help_steps)


def _targets_fault(entry):
    """(PURE) The first field of a maven `[targets.*]` entry a run cannot
    take, as `(field, value)`, or None. Every field is required."""
    if not isinstance(entry, dict):
        return "targets", entry
    for field in _TARGETS_REFUSED_FIELDS:
        if field in entry:
            return field, entry[field]
    if entry.get("framework") != _CONSOLE_FRAMEWORK:
        return "framework", entry.get("framework")
    if entry.get("console") != _CONSOLE_CODEC:
        return "console", entry.get("console")
    return None


def _console_health_refusal(health, key):
    """(PURE) Why the board whose health is `health` cannot take the console
    `[targets.<key>]` declares (no `surefire-console` under `codecs.view`), or
    None. A health that cannot be read is no refusal."""
    if not isinstance(health, dict) or health.get("ok") is False:
        return None
    if _board_reads_console(health):
        return None
    version = health.get("version") or "an unstated version"
    return (f"[targets.{key}] declares console = \"{_CONSOLE_CODEC}\", but the "
            f"board (version {version}) lists no `{_CONSOLE_CODEC}` under "
            f"`codecs.view`, so it cannot read the declared console; nothing "
            f"was run")


def _board_reads_console(health):
    """(PURE) True only when the board's `health` answer lists
    `surefire-console` in its `codecs.view` list."""
    codecs = health.get("codecs") if isinstance(health, dict) else None
    views = codecs.get("view") if isinstance(codecs, dict) else None
    return isinstance(views, list) and _CONSOLE_CODEC in views


# --------------------------------------------------------------------------- #
# The console relay: a declared run's console, followed to the open run
# --------------------------------------------------------------------------- #
#: The file a relayed run's console is written to, in its reports dir, and how
#: long the relay's `finish` may take once maven exited, and once a signal
#: interrupted the run.
_CONSOLE_FILE = "surefire-console.log"
_CONSOLE_FINISH_SECONDS = 60.0
_INTERRUPTED_FINISH_SECONDS = 5.0


def _relay_post(path, payload, timeout=None):
    """The relay's poster: one POST bounded by the relay's own `timeout`."""
    return _request("POST", path, payload, timeout)


class _RunConsole:
    """A run's console, as its `[targets.<key>]` declaration and the health
    `_check_console_declaration` read decide. A declared run states
    `framework` (`surefire`); one whose board lists `surefire-console` under
    `codecs.view` also relays maven's console, written to
    `<reports dir>/surefire-console.log`, to its open run. An undeclared run,
    or one with no agent or no open run, is exactly as before."""

    def __init__(self, args, key, reports_dir):
        healths = getattr(args, "console_health", None) or {}
        self._health = healths.get(key)
        self.framework = _CONSOLE_FRAMEWORK if key in healths else None
        self._path = (os.path.join(reports_dir, _CONSOLE_FILE)
                      if reports_dir is not None else None)
        self.poster = None
        self._relay = None

    def start(self, project_dir, agent_id, run_id):
        """Start the relay to the open run `run_id`, when this run relays."""
        if (not run_id or self._path is None or self.framework is None
                or not _board_reads_console(self._health)):
            return
        self.poster = _axi().LandingPoster(_relay_post)
        self._relay = _axi().StreamRelay(
            self.poster, _project_key(project_dir), agent_id, run_id,
            self._path, _CONSOLE_CODEC, _axi()._ingest_body_limit(self._health))
        self._relay.start()

    def observer(self, narrator):
        """The shared `console_observer`: the narrator when nothing relays,
        otherwise a tee writing the console file the relay follows."""
        return _axi().console_observer(self._relay, self._path, narrator)

    def finish(self, deadline_seconds):
        """Finish the relay (when one runs) within `deadline_seconds`; a
        failure is the relay's to say on stderr and never changes the run."""
        if self._relay is not None:
            self._relay.finish(deadline_seconds)


# --------------------------------------------------------------------------- #
# Test-tier commands
# --------------------------------------------------------------------------- #
#: The plugins whose reports a tier run reads: surefire's (`*Test`), failsafe's
#: (`*IT`), or both; and the two `reportsDirectory` flags a failsafe run passes.
_SUREFIRE = ("surefire",)
_FAILSAFE = ("failsafe",)
_BOTH_PLUGINS = ("failsafe", "surefire")
_BOTH_PLUGINS_FLAGS = ("surefire", "failsafe")
#: The lifecycle a tier verb hands maven: surefire's `test` phase, or the
#: `verify` phase failsafe's own verification is bound to.
_TEST_PHASE = ("clean", "test")
_VERIFY_PHASE = ("clean", "verify")
#: What an undeclared `integration` adds to `clean verify`, so surefire selects
#: no test and failsafe runs alone.
_SKIP_SUREFIRE = ("-Dtest=!*", "-Dsurefire.failIfNoSpecifiedTests=false")
#: The console line surefire and failsafe fail with when a pattern selects
#: nothing.
_NO_TESTS_MATCHING = "No tests matching pattern"


def _run_surefire_tier(args, goal_extra, label, kinds=None):
    """Shared body for `unit` and `module`: `mvn clean test [...]`, then the
    run's `kinds` reports filed under `label`: surefire's by default, or every
    surefire and failsafe report a declared profile's run wrote. NEVER
    coverage. The run's `[targets.<label>]` declaration is checked first."""
    _check_console_declaration(args, label)
    project_dir = _resolve_project_dir(args.project_dir)
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          f"gated {label} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        return _tier_run(args, [*_TEST_PHASE, *goal_extra], label,
                         kinds or _SUREFIRE, project_dir, identity)


def _tier_run(args, goals, label, kinds, project_dir, identity,
              fresh_only=False):
    """The run body every tier verb but `regression` shares, inside its
    gated-identity bracket: maven handed `goals`, then the `kinds` reports
    this run wrote filed under `label`.

    A selection that ran no test is refused after maven exits and before
    anything is filed, on both paths (`_selection_is_empty`): the opened run
    is aborted, no compile record is filed and maven is not run again. A run
    with no report that is not such a selection is a build failure and takes
    the compile fallback. `fresh_only` reads only the reports written after
    the run started, for a run made without `clean`."""
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    module = getattr(args, "module", None)
    common = _common_mvn_flags(args)
    reports_dir = _run_reports_dir(args, project_dir)
    _prepare_reports_dir(reports_dir)
    flag_kinds = _BOTH_PLUGINS_FLAGS if "failsafe" in kinds else _SUREFIRE
    cmd = (_mvn_base(maven_dir) + list(goals) + common
           + _reports_dir_flags(reports_dir, flag_kinds))
    env = os.environ.copy()
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    # The pre-flight every run verb makes, before maven spawns: an unbound run
    # while the project has an active cycle is refused here. A release run
    # keeps its own note below and is never refused.
    preflight_warnings = [] if release else _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None), context=_run_context())
    # §S3 — human narration on stderr; stdout carries the §S1 envelope alone.
    print(f"[{label}] running: {' '.join(cmd)}  (cwd={maven_dir})", file=sys.stderr)
    narrator, run_id, run_warnings = None, None, []
    console = _RunConsole(args, label, reports_dir)
    # Reports older than this were not written by this run. Whole seconds,
    # rounded down, so a report written in the second before the run started
    # can still count: real surefire and failsafe ignore the `-D` reports
    # directory, so this check decides freshness, and a run without `clean`
    # (`--failsafe-only`) follows a packaging step, not a test run in that
    # same second.
    # A narrowed reactor cleans only the modules it builds, so a report left
    # in another module's `target` by an earlier build is not this run's.
    fresh_only = fresh_only or bool(getattr(args, "narrowed_modules", None))
    since = int(time.time()) if fresh_only else None
    # CR-CRU-111 §S4/AC6b — the ONE child this verb spawns, bracketed: a `unit`
    # run that spends its wall clock waiting is measured here and says so in its
    # own envelope; the shared check is scoped to `unit` by the tier it is
    # handed. A signal while the run is open is trapped and the open run
    # disclosed. The run opens before the `try`, so a signal during its opening
    # reaches the gated bracket; the relay starts inside it, so any exception
    # after the relay starts finishes it.
    if args.agent:
        # The shared run path: open the run BEFORE maven is spawned so the
        # board shows it running, relay a declared console to it, and
        # narrate class-level progress.
        run_id, run_warnings = _start_run(project_dir, args.agent, tier=label,
                                          context=_run_context(),
                                          release=release,
                                          framework=console.framework)
    try:
        if args.agent:
            console.start(project_dir, args.agent, run_id)
            narrator = _narrator(project_dir, args.agent,
                                 _xml_total_for(maven_dir, module, kinds,
                                                reports_dir),
                                 identity, console.poster)
            run_warnings = list(preflight_warnings) + run_warnings
            # §S1 — a release run's note rides ahead of the run's own
            # warnings, where the pre-flight's would.
            if release:
                run_warnings = [_axi().release_run_note(release)] + run_warnings
        with (_axi().ChildRunTiming() as timing, _axi().abandon_trap(run_id),
              _axi().hermetic_wrap(cmd, env,
                                   enabled=bool(getattr(args, "hermetic", False)),
                                   project_dir=project_dir) as wrapped,
              console.observer(narrator) as observer):
            # The console is captured on both paths: an empty selection is
            # read from it, and stdout carries the envelope alone.
            result = _run_logged(wrapped.cmd, maven_dir, wrapped.env,
                                 getattr(args, "log", None),
                                 observer, capture=True)
    except _axi().RunAbandoned as abandoned:
        # What maven wrote before the signal reaches the board before the run
        # is aborted.
        console.finish(_INTERRUPTED_FINISH_SECONDS)
        return _axi().emit_run_abandoned(label, _project_key(project_dir),
                                         args.agent, run_id, abandoned,
                                         run_warnings,
                                         post_fn=_post)
    except BaseException:
        console.finish(0)
        raise
    # Every exit below closes the run, so the relay is finished first.
    console.finish(_CONSOLE_FINISH_SECONDS)
    print(f"[{label}] mvn exit={result.returncode}", file=sys.stderr)
    if not args.agent:
        if _selection_is_empty(result, _written_reports(maven_dir, module, kinds,
                                                        reports_dir, since)):
            return _refuse_empty_selection(label, kinds, args, project_dir,
                                           None, [])
        return result.returncode
    runner_exit = _axi().runner_exit_code(result.returncode)
    # The final count, then `ingesting…`, both ahead of the ingest below.
    _axi().close_narration(narrator)
    pinned_warnings = run_warnings + _claim_pinned_reports(
        maven_dir, module, kinds, reports_dir, since)
    dirs = _dirs_with_xml(_run_read_dirs(maven_dir, module, kinds, reports_dir))
    paths = _fresh(_report_paths(dirs), since)
    # A run that caught a tripwire hit is filed whatever it wrote: its reports
    # when it wrote any, else the hits alone.
    leaked = bool(_axi().pending_hermetic_run_leaks())
    if leaked and not paths:
        return _leaked_run_exit(label, result, project_dir, args.agent, run_id,
                                tier=label, release=release,
                                framework=console.framework,
                                warnings=pinned_warnings)
    if not leaked and _selection_is_empty(result, paths):
        return _refuse_empty_selection(label, kinds, args, project_dir, run_id,
                                       pinned_warnings)
    if not paths:
        rc, build_output, echoed = _compile_fallback(
            maven_dir, project_dir, args.agent, common, run_id=run_id,
            release=release)
        _emit_compile_fallback_axi(label, rc, build_output, project_dir,
                                   args.agent, run_warnings, cycle_id=echoed)
        # No report: a runner that exited non-zero exits non-zero whatever
        # the compile ingest answered.
        return _axi().verb_exit(runner_exit, {"ok": rc == 0})
    _warn_if_stale(dirs)
    if not leaked and _reports_ran_nothing(result, paths):
        return _axi().emit_ran_nothing(
            label, "surefire reports", result.returncode,
            getattr(result, "stdout", None) or "", run_id, pinned_warnings,
            post_fn=_post, project_key=_project_key(project_dir),
            agent_id=args.agent)
    # No client-side cycle resolution: a bound agent's run is server-stamped
    # with its registered cycle. The subcommand name IS the tier.
    resp = _file_reports(project_dir, args.agent, paths,
                         raw=getattr(result, "stdout", None), tier=label,
                         context=_run_context(), run_id=run_id,
                         release=release, runner_exit=runner_exit,
                         framework=console.framework)
    # The run this body measured rides a real envelope, emitted HERE (the
    # verb), never inside the shared ingest.
    _emit_tier_run_axi(label, resp, project_dir, args.agent,
                       warnings=pinned_warnings
                       + _axi().unit_run_wall_vs_cpu_warnings(
                           label, "mvn", timing))
    # The exit carries the runner's verdict and the filed run's, and a
    # refused ingest is never green.
    return _axi().verb_exit(runner_exit, resp)


def _leaked_run_exit(verb, result, project_dir, agent, run_id, *, tier, release,
                     framework, warnings, artifact="surefire reports"):
    """The exit of a run whose runner wrote no report this client can file:
    when its hermetic run caught a tripwire hit, the run is filed with its
    leaks through the shared `emit_leaked_run` and its envelope written, so
    the leak is never lost. None when it caught none (nothing is sent)."""
    return _axi().emit_leaked_run(
        result, post_fn=_post, stack=_STACK,
        project_key=_project_key(project_dir),
        agent_id=agent, run_id=run_id, tier=tier, context=_run_context(),
        release=release, framework=framework, warnings=warnings,
        no_report=_axi().no_report_warning(
            verb, artifact, result.returncode,
            getattr(result, "stdout", None) or ""),
        emit_ingest=lambda resp, found: _emit_run_axi(
            verb, resp, project_dir, agent, ok=False, warnings=found))


def _fresh(paths, since):
    """The reports in `paths` written at or after `since`; all of them when
    `since` is None."""
    if since is None:
        return list(paths)
    return [path for path in paths if os.path.getmtime(path) >= since]


def _written_reports(maven_dir, module, kinds, reports_dir, since):
    """The `kinds` reports a run with no agent wrote, read where they lie and
    moved nowhere: the run's own directory, else maven's `target` dirs."""
    paths = _report_paths(_dirs_with_xml(_run_read_dirs(maven_dir, module, kinds,
                                                        reports_dir)))
    if not paths and reports_dir is not None:
        paths = _report_paths(_dirs_with_xml(_run_read_dirs(maven_dir, module,
                                                            kinds, None)))
    return _fresh(paths, since)


def _selection_is_empty(result, paths):
    """Whether a tier run's selection ran no test: the reports the verb reads
    (`paths`) hold no test case, and either maven exited 0 or it failed with
    surefire's or failsafe's "No tests matching pattern". A reactor whose one
    module matches nothing fails with that message after another module ran
    its tests, so the message alone never makes a run empty. A report whose
    count cannot be read is never an empty selection."""
    if _axi().junit_testcase_count(paths) != 0:
        return False
    return (result.returncode == 0
            or _NO_TESTS_MATCHING in (getattr(result, "stdout", None) or ""))


def _refuse_empty_selection(label, kinds, args, project_dir, run_id, warnings):
    """An empty selection's answer: the run this verb opened (if any) aborted,
    and ONE `ok: false` envelope carrying `tier-selection-empty`. Nothing is
    filed and maven is not run again. Returns the exit, 1.

    A scoped gate's narrowed suite run is not refused: its run is aborted and
    `_NarrowedSelectionEmpty` raised, so the gate runs that suite whole."""
    if getattr(args, "narrowed_modules", None):
        if run_id:
            _axi().abort_run(_post, _project_key(project_dir), args.agent,
                             run_id, f"the narrowed {label} selection ran no "
                                     f"test; the suite runs whole")
        raise _NarrowedSelectionEmpty(label)
    refusal = _empty_selection_refusal(label, kinds, getattr(args, "test", None),
                                       _read_declared_profile(args, label))
    closing = []
    if run_id:
        closing = [_axi().abort_run(_post, _project_key(project_dir), args.agent,
                                    run_id, f"the {label} selection ran no test")]
    return _axi().refuse_tier_run(
        _emit_axi, label,
        _axi_context(project_dir, agent_id=getattr(args, "agent", None)),
        refusal, code=_axi().TIER_SELECTION_EMPTY_CODE,
        warnings=list(warnings) + closing)


def _empty_selection_refusal(label, kinds, test_pattern, declared=None):
    """(PURE) What a selection that ran no test says. Declaring the tier's
    profile is advised only when the tier has no `declared` profile."""
    declare = "" if declared else f", or declare a `{label}` profile in pom.xml"
    if kinds == _FAILSAFE:
        return (f"`{label}` runs failsafe's integration tests and this run's "
                f"failsafe reports hold no test: the project binds no "
                f"failsafe, or failsafe found no test to run; nothing was "
                f"filed — bind maven-failsafe-plugin and add an `*IT` "
                f"test{declare}")
    narrowed = f" `-Dtest={test_pattern}`" if test_pattern else ""
    return (f"the `{label}` run's selection{narrowed} ran no test; nothing "
            f"was filed — widen the selection{declare}")


def _emit_tier_run_axi(verb, resp, project_dir, agent, warnings=()):
    """The `run:` envelope for a test-tier verb, from the board's answer
    (`_emit_run_axi`). `help[]` is derived from the state actually reached
    (unrecorded run / red run / green run), never a canned per-verb string,
    and a run that was not filed says so (`ingest_failed_warning`) beside the
    answer's own `error`.

    `warnings` carries what the caller found ABOUT THE RUN (the wall-vs-CPU
    reading it took around its own child) ahead of what this envelope
    discovers about the ingest, the order `preflight_cycle_warnings`
    established."""
    failed = _axi().filed_run(resp).get("failed") or 0
    ok = bool(resp.get("ok")) and failed == 0
    _emit_run_axi(verb, resp, project_dir, agent, ok=ok,
                  help_steps=_axi().run_help(verb, ok, failed, _base_url()),
                  warnings=(list(warnings)
                            + ([] if resp.get("ok")
                               else [_axi().ingest_failed_warning(
                                   verb, _base_url())])))


_MVN_CAUSE_JOINER = " · "
_MVN_LOCATION_RE = re.compile(r":\[\d+,\d+\]")
_MVN_CONTINUATION_PREFIXES = ("symbol:", "location:", "required:", "found:")
_MVN_EPILOGUE_RE = re.compile(
    r"-> \[Help \d+\]|Re-run Maven|For more information about the errors|"
    r"BUILD FAILURE")


def _select_maven_no_report_cause(output: str) -> str | None:
    """CR-CRU-065 §S2 (PURE) — pick maven's actionable compile cause from a
    build capture, or None when there is none. The FIRST `[ERROR] <path>:
    [line,col] <message>` line is the head; its immediate continuation lines
    (indented, or beginning `symbol:`/`location:`/`required:`/`found:`) follow.
    The fragment is capped at 3 lines joined by ` · `. Maven's epilogue
    (`-> [Help N]`, `Re-run Maven`, `For more information about the errors`,
    `BUILD FAILURE`, a bare `[ERROR]` separator) is never a cause. This client
    only SELECTS a plain string; the shared helper owns the envelope."""
    lines = output.splitlines()
    for i, line in enumerate(lines):
        if not line.startswith("[ERROR]"):
            continue
        rest = line[len("[ERROR]"):]
        stripped = rest.strip()
        if not stripped or _MVN_EPILOGUE_RE.search(stripped):
            continue
        if not _MVN_LOCATION_RE.search(rest):
            continue
        fragment = [stripped]
        for nxt in lines[i + 1:]:
            if len(fragment) >= 3 or not nxt.startswith("[ERROR]"):
                break
            nrest = nxt[len("[ERROR]"):]
            nstripped = nrest.strip()
            if not nstripped or _MVN_EPILOGUE_RE.search(nstripped):
                break
            indented = nrest[1:2].isspace()
            if indented or nstripped.startswith(_MVN_CONTINUATION_PREFIXES):
                fragment.append(nstripped)
            else:
                break
        return _MVN_CAUSE_JOINER.join(fragment)
    return None


def _emit_compile_fallback_axi(verb, rc, build_output, project_dir, agent,
                               warnings=None, cycle_id=_AXI_UNSET):
    """CR-CRU-058 §S1 — the envelope for the RED-as-compile path: the run
    produced no reports at all, so there is no `run:` block to carry and the
    §S2 next step is the build error, never the verb's successor.

    CR-CRU-064 §S1 — a thin caller: the `help[]` and the no-report warning are
    BUILT by the shared pair (this client no longer spells either),
    with the compile-fallback's own remedy ordered ahead of the re-run. The
    build output itself was already ingested as a compile failure, so the
    warning carries the fallback's exit code as the machine-readable cause.

    CR-CRU-064 AC2 — and its CAPTURED OUTPUT: `_compile_fallback` threads its
    `mvn clean test-compile` capture out to here, so the shared helper can
    compose the real cause into the detail rather than the prefix alone. The
    helper owns the composition; this site never pre-composes a detail.

    CR-CRU-094 §S3 — `warnings` carries the caller's pre-flight finding ahead
    of the no-report one, so this exit says what every other exit says.
    `cycle_id` is the cycle the board answered the compile record with."""
    _emit_axi(verb, False,
              {"stage": "compile",
               "help": _axi().no_report_help(
                   verb, "surefire reports",
                   "fix the build/test-compile errors ingested to Crucible "
                   "(and echoed on stderr)")},
              _axi_context(project_dir, agent_id=agent, cycle_id=cycle_id),
              list(warnings or [])
              + [_axi().no_report_warning(
                  verb, "surefire reports", rc, build_output,
                  cause=_select_maven_no_report_cause(build_output))],
              f"{verb}: ok=False — no reports, ingested as compile (rc={rc})")


def cmd_unit(args):
    """UNIT tier — surefire's tests, `mvn clean test [-Dtest=<pattern>]`
    (RED/GREEN cycle level). A declared `unit` profile takes the verb over."""
    declared = _read_declared_profile(args, "unit")
    if declared:
        return _run_declared_profile(args, "unit", declared)
    refused = _refuse_profile_flag(args, "unit", None)
    if refused is not None:
        return refused
    extra = [f"-Dtest={args.test}"] if args.test else []
    return _run_surefire_tier(args, extra, "unit")


def cmd_module(args):
    """MODULE tier — one reactor module's surefire suite (`-pl <module>`). A
    declared `module` profile takes the verb over; with neither, the verb has
    nothing to run and refuses (`tier-run-undeclared`)."""
    declared = _read_declared_profile(args, "module")
    if declared:
        return _run_declared_profile(args, "module", declared)
    if not getattr(args, "module", None):
        raise _undeclared_tier(
            args, "module",
            "`module --module <m>` runs one reactor module's surefire "
            "tests (`mvn clean test -pl <m>`), or declare a `module` profile "
            "in pom.xml")
    refused = _refuse_profile_flag(args, "module", None)
    if refused is not None:
        return refused
    return _run_surefire_tier(args, [], "module")


def _run_failsafe_tier(args, goals, label, kinds=None, fresh_only=False):
    """The shared body for the cells maven's FAILSAFE
    half serves, exactly as `_run_surefire_tier` is the shared body for the
    two its surefire half serves: maven handed `goals`, then the run's `kinds`
    reports (failsafe's and surefire's by default) filed under `label`, the
    verb's own name. `fresh_only` files only the reports written after the run
    started. The run's `[targets.<label>]` declaration is checked first."""
    _check_console_declaration(args, label)
    project_dir = _resolve_project_dir(args.project_dir)
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          f"gated {label} run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        return _tier_run(args, goals, label, kinds or _BOTH_PLUGINS,
                         project_dir, identity, fresh_only=fresh_only)


def cmd_integration(args):
    """INTEGRATION tier — failsafe's integration tests alone: `mvn clean
    verify -Dtest='!*' -Dsurefire.failIfNoSpecifiedTests=false`, so surefire
    selects nothing, failsafe runs the `*IT` suites and its own `verify`
    decides the verdict. Only failsafe's reports are filed. A declared
    `integration` profile takes the verb over."""
    declared = _read_declared_profile(args, "integration")
    if declared:
        return _run_declared_profile(args, "integration", declared)
    refused = _refuse_profile_flag(args, "integration", None)
    if refused is None:
        refused = _refuse_test_property(args)
    if refused is not None:
        return refused
    return _run_failsafe_tier(args, [*_VERIFY_PHASE, *_SKIP_SUREFIRE],
                              "integration", _FAILSAFE)


def _refuse_test_property(args):
    """An undeclared `integration` owns surefire's `-Dtest`: a
    `--system-prop` setting `test` is refused before anything runs. Returns
    the exit, or None when there is none."""
    for prop in getattr(args, "system_prop", None) or []:
        if prop.split("=", 1)[0].strip() != "test":
            continue
        return _axi().refuse_tier_run(
            _emit_axi, "integration",
            _axi_context(_resolve_project_dir(args.project_dir),
                         agent_id=getattr(args, "agent", None)),
            f"`integration` hands surefire `-Dtest=!*` so that failsafe runs "
            f"alone, and `--system-prop {prop}` would replace that selection; "
            f"nothing was run — select integration tests with failsafe's own "
            f"`--system-prop it.test=<pattern>`, or run `unit --test <pattern>`")
    return None


#: The `--profile` ids maven resolves itself: optional (`?id`), deactivated
#: (`!id`, or maven's older `-id`) and activated (`+id`) ones are passed
#: through unchecked.
_UNCHECKED_PROFILE_PREFIXES = ("?", "!", "-", "+")


def _refuse_profile_flag(args, tier, declared):
    """`--profile`, checked before anything runs: refused on a tier with a
    `declared` profile, and refused for an id no pom.xml under the maven
    directory and no `~/.m2/settings.xml` declares. Returns the exit of the
    refusal, or None when there is none."""
    refusal = _profile_flag_refusal(args, tier, declared)
    if refusal is None:
        return None
    return _axi().refuse_tier_run(
        _emit_axi, tier,
        _axi_context(_resolve_project_dir(args.project_dir),
                     agent_id=getattr(args, "agent", None)),
        refusal)


def _profile_flag_refusal(args, tier, declared):
    """What a refused `--profile` says, or None when it is accepted."""
    requested = getattr(args, "profile", None) or []
    if not requested:
        return None
    project_dir = _resolve_project_dir(args.project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    if declared:
        return (f"`{tier}` is declared by the `{declared}` profile in "
                f"{os.path.join(maven_dir, 'pom.xml')}, and a declared tier "
                f"always runs its own profile, so `--profile "
                f"{','.join(requested)}` is refused; nothing was run — drop "
                f"--profile, or remove the `{declared}` profile")
    known = _declared_profile_ids(maven_dir)
    for wanted in (part.strip() for value in requested for part in value.split(",")):
        if not wanted or wanted.startswith(_UNCHECKED_PROFILE_PREFIXES) \
                or wanted in known:
            continue
        return (f"`--profile {wanted}` names a profile that no pom.xml under "
                f"{maven_dir} and no ~/.m2/settings.xml declares; nothing was "
                f"run — declare the `{wanted}` profile, or pass `?{wanted}` to "
                f"let maven skip it when it is missing")
    return None


def _undeclared_tier(args, tier, *first_steps):
    """The shared `tier-run-undeclared` refusal for a maven tier with nothing
    to run, its help led by `first_steps`."""
    refusal = _axi().TierRunUndeclared(
        tier, _runnable_tiers(args),
        _axi().declared_tier_surface_line(_TIER_DECLARATION_SURFACE, tier))
    refusal.help = [*first_steps, *refusal.help]
    return refusal


#: The tiers maven's own lifecycle runs with no declared profile.
_LIFECYCLE_TIERS = ("unit", "integration", "regression")


def _runnable_tiers(args):
    """The tier verbs that run on this project: the lifecycle's, and every
    tier whose profile the project declares."""
    return [tier for tier in _axi().TIER_MEANINGS
            if tier in _LIFECYCLE_TIERS or _read_declared_profile(args, tier)]


def cmd_compile(args):
    """Compile-only: mvn clean test-compile → ingest /api/v2/runs/compile."""
    project_dir = _resolve_project_dir(args.project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    common = _common_mvn_flags(args)
    cmd = _mvn_base(maven_dir) + ["clean", "test-compile"] + common
    # `compile` INGESTS the build output, so it makes the pre-flight every
    # filing verb makes, before maven spawns.
    cycle = getattr(args, "cycle", None)
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent, cycle_id=cycle,
        context=_run_context())
    print(f"[compile] running: {' '.join(cmd)}  (cwd={maven_dir})", file=sys.stderr)
    result = subprocess.run(cmd, cwd=maven_dir, capture_output=True, text=True)
    output = (result.stdout or "") + (result.stderr or "")
    # §S3 — the raw captured build log is interactive-only: it used to be
    # dumped verbatim to STDOUT, the strongest purity violation in this client.
    sys.stderr.write(output)
    print(f"[compile] mvn exit={result.returncode}", file=sys.stderr)
    if not args.agent:
        # Nothing is filed without an agent; the build's outcome still
        # answers in an envelope, as every verb does.
        ok = result.returncode == 0
        _emit_axi("compile", ok,
                  {"exit": result.returncode,
                   "help": ["compile --agent <agentId> — the build filed on the board"]},
                  _axi_context(project_dir), list(preflight_warnings),
                  f"compile: ok={ok} exit={result.returncode}")
        return result.returncode
    resp = _file_compile(project_dir, args.agent, output,
                         context=_axi().cycle_context(_run_context(), cycle))
    rc = 0 if resp.get("ok") else 1
    ok = result.returncode == 0
    # CR-CRU-058 §S1/§S2 — the compile verb reached only a plain-print ingest
    # helper before this; its envelope names the build outcome, and its help[]
    # the state actually reached (a clean build points at the next verb, a
    # broken one at the errors just ingested).
    warnings = list(preflight_warnings) + (
        [] if rc == 0 else [_axi().ingest_failed_warning("compile", _base_url())])
    _emit_axi("compile", ok,
              {"exit": result.returncode,
               "help": (_axi().HELP_STEPS["check"] if ok else
                        ["fix the compile error(s) ingested to Crucible (and "
                         "echoed on stderr), then re-run compile "
                         "--agent <agentId>", "status"])},
              _axi_context(project_dir, agent_id=args.agent,
                           cycle_id=_axi().echoed_cycle_id(resp)), warnings,
              f"compile: ok={ok} exit={result.returncode}")
    return rc


def _docker_clean_check(maven_dir):
    """Global rule: docker should be clean before native/jvm e2e cycles.
    Informational — list running containers so leftovers from a prior run are
    visible before TestContainers/compose spins up more."""
    try:
        r = subprocess.run(["docker", "ps", "--format", "{{.Names}} ({{.Image}})"],
                           capture_output=True, text=True)
        running = [line for line in r.stdout.splitlines() if line.strip()]
        if running:
            print(f"[crucible] ⚠ {len(running)} docker container(s) already running before e2e:",
                  file=sys.stderr)
            for name in running[:15]:
                print(f"    {name}", file=sys.stderr)
            print("    Confirm these are expected; stale e2e containers can poison the run.",
                  file=sys.stderr)
    except Exception:  # noqa: S110
        # pi-lens-ignore: python-empty-except, S110 — the docker listing is informational; an absent or failing docker must never stop the e2e run
        pass


def cmd_e2e(args):
    """E2E tier — the project's declared `e2e` profile, `mvn clean verify
    -Pe2e` (failsafe IT / @QuarkusIntegrationTest), optionally native. No
    coverage. Optional docker compose lifecycle. With no declared profile the
    verb has nothing to run and refuses (`tier-run-undeclared`)."""
    # Also refused at dispatch (`run_verb`); repeated here for a direct call.
    _axi().refuse_hermetic_with_docker(args)
    declared = _read_declared_profile(args, "e2e")
    if not declared:
        raise _undeclared_tier(args, "e2e")
    refused = _refuse_profile_flag(args, "e2e", declared)
    if refused is not None:
        return refused
    # The `[targets.e2e]` declaration is checked before any board call or
    # docker.
    _check_console_declaration(args, "e2e")
    project_dir = _resolve_project_dir(args.project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    # Refused before docker is touched; the tier body's own pre-flight carries
    # the warnings.
    _axi().refuse_unattributed_run(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=_run_context())
    _docker_clean_check(maven_dir)

    docker_up = False
    if args.with_docker:
        # The STEP form (no envelope of its own) — this verb owns stdout.
        rc = _docker_up(argparse.Namespace(
            project_dir=args.project_dir, compose_file=args.compose_file,
            no_wait=args.no_wait, services=None, all_services=False,
            maven_dir=args.maven_dir), project_dir)
        if rc != 0:
            print("[e2e] docker-up failed — aborting.", file=sys.stderr)
            _emit_axi("e2e", False,
                      {"action": "up", "exit": rc,
                       "help": _axi().gate_step_abort_help(
                           "e2e",
                           "inspect `docker compose logs` for the service that "
                           "failed to start / become healthy, then re-run")},
                      _axi_context(project_dir, agent_id=args.agent),
                      [_axi().gate_step_abort_warning(
                          "e2e", "docker-up",
                          "the compose stack never came up")],
                      f"e2e: ok=False exit={rc} — docker-up failed")
            return rc
        docker_up = True

    e2e_rc = 1
    try:
        if args.failsafe_only:
            # Package assumed already built (e.g. native package step done in
            # CI): no `clean`, so only failsafe's reports this run wrote are
            # filed.
            e2e_rc = _run_failsafe_tier(
                args, ["failsafe:integration-test", "failsafe:verify",
                       f"-P{declared}"],
                "e2e", _FAILSAFE, fresh_only=True)
        else:
            e2e_rc = _run_failsafe_tier(args, [*_VERIFY_PHASE, f"-P{declared}"],
                                        "e2e")
    finally:
        if docker_up:
            # STEP form — the teardown must not put a second document on stdout.
            _docker_down(argparse.Namespace(
                project_dir=args.project_dir, compose_file=args.compose_file,
                maven_dir=args.maven_dir), project_dir)
    return e2e_rc


def cmd_regression(args, verb="regression", name_unfiled=False):
    """Gated regression run — an opening heartbeat DECLARES the run's identity
    (binding it when `--cycle` is given), and the ingest body is wrapped in an
    anti-ghost silent cleanup (CR-CRU-008 §S4): even a failed/raising run tears
    the identity down, and never touches the retired /api/agents/remove shim.
    CR-CRU-056 — the cleanup fires ONLY for an identity this run created; a
    caller who registered BEFORE the run keeps its registration and binding.

    CR-CRU-058 §S1 — `verb` names the envelope this run belongs to:
    `pre-merge-gate` runs this body AS its regression step, so the gate's stdout
    must carry ONE document under the GATE's own verb, not the inner one's.

    `name_unfiled` is set only by a gate whose whole answer is this run: an
    unfiled run then names its suite unreported, as a composed gate does."""
    # A coverage-only flag on a coverage-free run is refused first, before the
    # project, the board, a lock, docker or maven is touched.
    _axi().refuse_coverage_only_flags(
        args, {"coverage_profile": "--coverage-profile"})
    _check_console_declaration(args, "regression")
    project_dir = _resolve_project_dir(args.project_dir)
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          "gated regression run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        preflight_warnings = []
        if getattr(args, "agent", None):
            # CR-CRU-094 §S3 — the same pre-flight attribution check `cmd_test`
            # makes, before this (far longer) reactor sweep burns its minutes.
            preflight_warnings = _axi().preflight_cycle_warnings(
                _get, _project_key(project_dir), args.agent,
                cycle_id=getattr(args, "cycle", None),
                context=_run_context(), release=getattr(args, "release", None))
        return _regression_run(args, identity, verb, preflight_warnings,
                               name_unfiled)


def _regression_run(args, identity=None, verb="regression",
                    preflight_warnings=(), name_unfiled=False):
    """REGRESSION tier — full reactor suite, coverage-free unless `--coverage`
    adds JaCoCo (the pre-merge gate always asks for it). Sends the surefire +
    failsafe reports (+ every jacoco.csv with coverage) to /api/v2/runs for
    the board to decode. A coverage run sends its JaCoCo whether or not it
    passed; the board discards a red run's.

    `identity` is the caller's `GatedRunIdentity` (CR-CRU-056): the narration
    ticks report through it, so a tick that re-creates a pruned row hands this
    run ownership of that row. `verb` (CR-CRU-058 §S1) names the envelope — see
    `cmd_regression`. `preflight_warnings` (CR-CRU-094 §S3) is the caller's
    pre-flight finding, decided BEFORE the sweep started; it rides every
    envelope this body can emit, ahead of whatever the run itself discovers.
    """
    preflight_warnings = list(preflight_warnings)
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    project_dir = _resolve_project_dir(args.project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    common = _common_mvn_flags(args)
    # Coverage is opt-in: without `--coverage` no coverage profile is applied
    # and no JaCoCo is collected. With it, the profile is --coverage-profile,
    # else CRUCIBLE_COVERAGE_PROFILE in .env, else none (the build's own
    # JaCoCo, if any, is collected).
    with_coverage = getattr(args, "coverage", False)
    if with_coverage:
        cov_profile = (args.coverage_profile
                       or _read_env(project_dir).get("CRUCIBLE_COVERAGE_PROFILE"))
        if cov_profile:
            common = common + ["-P", cov_profile]

    cmd = _mvn_base(maven_dir) + ["clean", args.goal] + common
    reports_dir = _run_reports_dir(args, project_dir)
    _prepare_reports_dir(reports_dir)
    cmd += _reports_dir_flags(reports_dir, ("surefire", "failsafe"))
    env = os.environ.copy()
    # §S3 (§S0b's named finding) — this unguarded print landed on stdout AHEAD
    # of the envelope, leaving the stream prose-then-envelope, never a clean
    # single document. Interactive-only now, like `test`/`check`'s equivalents.
    print(f"[regression] running: {' '.join(cmd)}  (cwd={maven_dir})", file=sys.stderr)
    narrator, run_id, run_warnings = None, None, []
    console = _RunConsole(args, "regression", reports_dir)
    # The run opens before the `try`, so a signal during its opening reaches
    # the gated bracket; the relay starts inside it, so any exception after
    # the relay starts finishes it.
    if args.agent:
        # The shared run path: open the run BEFORE maven is spawned, relay
        # a declared console to it, and narrate class-level progress (which
        # also forces the streaming capture, so result.stdout is populated
        # for a bare `regression --agent X` and rides along as `raw`).
        run_id, run_warnings = _start_run(project_dir, args.agent,
                                          tier="regression",
                                          context=_run_context(),
                                          release=release,
                                          framework=console.framework)
    try:
        if args.agent:
            console.start(project_dir, args.agent, run_id)
            narrator = _narrator(project_dir, args.agent,
                                 _xml_total_for(maven_dir, None,
                                                ("surefire", "failsafe"),
                                                reports_dir),
                                 identity, console.poster)
            preflight_warnings += run_warnings
        with (_axi().abandon_trap(run_id),
              _axi().hermetic_wrap(cmd, env,
                                   enabled=bool(getattr(args, "hermetic", False)),
                                   project_dir=project_dir) as wrapped,
              console.observer(narrator) as observer):
            result = _run_logged(wrapped.cmd, maven_dir, wrapped.env,
                                 getattr(args, "log", None), observer)
    except _axi().RunAbandoned as abandoned:
        console.finish(_INTERRUPTED_FINISH_SECONDS)
        return _axi().emit_run_abandoned(verb, _project_key(project_dir),
                                         args.agent, run_id, abandoned,
                                         preflight_warnings,
                                         post_fn=_post)
    except BaseException:
        console.finish(0)
        raise
    console.finish(_CONSOLE_FINISH_SECONDS)
    print(f"[regression] mvn exit={result.returncode}", file=sys.stderr)
    runner_exit = _axi().runner_exit_code(result.returncode)
    _axi().close_narration(narrator)

    preflight_warnings += _claim_pinned_reports(maven_dir, None, ("surefire", "failsafe"),
                                                reports_dir)
    dirs = _dirs_with_xml(_run_read_dirs(maven_dir, None, ("surefire", "failsafe"),
                                         reports_dir))
    # A run that caught a tripwire hit is filed whatever it wrote: its reports
    # when it wrote any, else the hits alone.
    leaked = bool(_axi().pending_hermetic_run_leaks())
    if leaked and not dirs:
        return _leaked_run_exit(verb, result, project_dir, args.agent, run_id,
                                tier="regression", release=release,
                                framework=console.framework,
                                warnings=preflight_warnings)
    if not dirs:
        print("[regression] no surefire/failsafe reports — capturing compile output",
              file=sys.stderr)
        rc, build_output, echoed = _compile_fallback(
            maven_dir, project_dir, args.agent, common, run_id=run_id,
            release=release)
        _emit_compile_fallback_axi(verb, rc, build_output, project_dir,
                                   args.agent, preflight_warnings,
                                   cycle_id=echoed)
        # No report: the runner's exit decides, never the compile ingest's 0.
        return _axi().verb_exit(runner_exit, {"ok": rc == 0})

    _warn_if_stale(dirs)
    if not leaked and _ran_nothing(result, dirs):
        return _axi().emit_ran_nothing(
            verb, "surefire reports", result.returncode,
            getattr(result, "stdout", None) or "", run_id, preflight_warnings,
            post_fn=_post, project_key=_project_key(project_dir),
            agent_id=args.agent)
    report_paths = _report_paths(dirs)
    # A coverage run sends every JaCoCo CSV the build left, passing or
    # failing: the board discards a red run's coverage.
    coverage_paths = _jacoco_paths(maven_dir) if with_coverage else []
    if with_coverage and not coverage_paths:
        preflight_warnings.append(_axi().coverage_not_measured_warning(
            "the build left no jacoco.csv under any target/ (check the "
            "quarkus-jacoco extension / --coverage-profile)"))
    resp = _file_reports(project_dir, args.agent, report_paths,
                         raw=getattr(result, "stdout", None),
                         coverage_paths=coverage_paths, tier="regression",
                         context=_run_context(), run_id=run_id,
                         release=release, runner_exit=runner_exit,
                         framework=console.framework)
    exit_code = _axi().verb_exit(runner_exit, resp)
    ok = exit_code == 0
    # §S2 — a GATE run's next step is derived from the run state it reached
    # (unrecorded / red / green); the plain `regression` verb keeps its canned
    # HELP_STEPS entry, unchanged. A run that was not filed has no failure
    # count, so none is read.
    gate = verb != "regression"
    help_steps = (_axi().run_help(verb, ok, _axi().filed_run(resp).get("failed"),
                                  _base_url())
                  if gate else None)
    # A gate whose one whole-suite run was not filed cannot say what it
    # covered: it names that suite unreported, as a composed gate does. A
    # composed gate's whole-suite run leaves that to the composition.
    if name_unfiled:
        preflight_warnings += _axi().whole_suite_unreported_warnings(_STACK, resp)
    _emit_run_axi(verb, resp, project_dir, args.agent, help_steps=help_steps,
                  warnings=preflight_warnings)
    return exit_code


def cmd_test(args, tier=None):
    """§S2 fleet-uniform test verb — `mvn clean test [-Dtest=…]` → surefire
    reports sent to /api/v2/runs. With --agent the result is ingested; a bound
    agent's run is server-stamped with its registered cycle.

    CR-CRU-111 §S2/AC3 — `tier` is the tier the CALLER stated, and the only caller
    that can state one is a §S1 tier VERB, which passes it here as a parameter
    exactly as `unit`/`module` pass theirs to `_run_surefire_tier`. There is no
    `--tier` flag (AC11 retires the one CR-CRU-008's contract named). A `-Dtest=`
    pattern says nothing about the dependency the matched tests take, so absent a
    stated tier this run claims none, and the server applies its own default.

    An ingesting run always has an agent, so its reports sit in ONE directory
    (the run's own; every module writes there), and every report in it is
    sent inline for the board to decode. `test` reads the `[targets.unit]`
    declaration, checked first."""
    _check_console_declaration(args, "unit")
    project_dir = _resolve_project_dir(args.project_dir)
    with _axi().gated_run(project_dir, getattr(args, "agent", None),
                          getattr(args, "cycle", None),
                          "gated test run starting",
                          open_fn=_open_gate_identity,
                          close_fn=_close_gate_identity) as identity:
        return _test_run(args, tier, project_dir, identity)


def _test_run(args, tier, project_dir, identity):
    """`cmd_test`'s run body, inside its gated-identity bracket."""
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    common = _common_mvn_flags(args)
    extra = [f"-Dtest={args.test}"] if getattr(args, "test", None) else []
    reports_dir = _run_reports_dir(args, project_dir)
    _prepare_reports_dir(reports_dir)
    cmd = (_mvn_base(maven_dir) + ["clean", "test"] + extra + common
           + _reports_dir_flags(reports_dir, ("surefire",)))
    env = os.environ.copy()
    # §S1 — the release this run is filed under (None: a cycle's run).
    release = getattr(args, "release", None)
    # CR-CRU-094 §S3 — PRE-FLIGHT, before maven spawns and while `--cycle` can
    # still be supplied: ask the board whether this agent is bound and say so
    # on both channels if it is not. Best-effort — a failed lookup warns about
    # nothing and never delays the run. One implementation, shared.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=_run_context(), release=release)
    print(f"[test] running: {' '.join(cmd)}  (cwd={maven_dir})", file=sys.stderr)
    narrator, run_id, run_warnings = None, None, []
    console = _RunConsole(args, "unit", reports_dir)
    # The run opens before the `try`, so a signal during its opening reaches
    # the gated bracket; the relay starts inside it, so any exception after
    # the relay starts finishes it.
    if args.agent:
        # The shared run path, as `_run_surefire_tier` walks it.
        run_id, run_warnings = _start_run(project_dir, args.agent, tier=tier,
                                          context=_run_context(),
                                          release=release,
                                          framework=console.framework)
    try:
        if args.agent:
            console.start(project_dir, args.agent, run_id)
            narrator = _narrator(project_dir, args.agent,
                                 _xml_total_for(maven_dir,
                                                getattr(args, "module", None),
                                                ("surefire",), reports_dir),
                                 identity, console.poster)
            preflight_warnings = list(preflight_warnings) + run_warnings
        with (_axi().abandon_trap(run_id),
              _axi().hermetic_wrap(cmd, env,
                                   enabled=bool(getattr(args, "hermetic", False)),
                                   project_dir=project_dir) as wrapped,
              console.observer(narrator) as observer):
            result = _run_logged(wrapped.cmd, maven_dir, wrapped.env,
                                 getattr(args, "log", None), observer)
    except _axi().RunAbandoned as abandoned:
        console.finish(_INTERRUPTED_FINISH_SECONDS)
        return _axi().emit_run_abandoned("test", _project_key(project_dir),
                                         args.agent, run_id, abandoned,
                                         preflight_warnings,
                                         post_fn=_post)
    except BaseException:
        console.finish(0)
        raise
    console.finish(_CONSOLE_FINISH_SECONDS)
    print(f"[test] mvn exit={result.returncode}", file=sys.stderr)
    if not args.agent:
        return result.returncode
    runner_exit = _axi().runner_exit_code(result.returncode)
    _axi().close_narration(narrator)
    preflight_warnings = list(preflight_warnings) + _claim_pinned_reports(
        maven_dir, getattr(args, "module", None), ("surefire",), reports_dir)
    dirs = _dirs_with_xml(_run_read_dirs(maven_dir, getattr(args, "module", None),
                                         ("surefire",), reports_dir))
    # A run that caught a tripwire hit is filed whatever it wrote: its reports
    # when it wrote any, else the hits alone.
    leaked = bool(_axi().pending_hermetic_run_leaks())
    if leaked and not dirs:
        return _leaked_run_exit("test", result, project_dir, args.agent, run_id,
                                tier=tier, release=release,
                                framework=console.framework,
                                warnings=preflight_warnings)
    if not dirs:
        # No reports → tests didn't compile. Ingest the build output as
        # compile, and say so in the no-report envelope the tier verbs print.
        rc, build_output, echoed = _compile_fallback(
            maven_dir, project_dir, args.agent, common, run_id=run_id,
            release=release)
        _emit_compile_fallback_axi("test", rc, build_output, project_dir,
                                   args.agent, preflight_warnings,
                                   cycle_id=echoed)
        # The runner's exit decides, never the compile ingest's 0.
        return _axi().verb_exit(runner_exit, {"ok": rc == 0})
    _warn_if_stale(dirs)
    if not leaked and _ran_nothing(result, dirs):
        return _axi().emit_ran_nothing(
            "test", "surefire reports", result.returncode,
            getattr(result, "stdout", None) or "", run_id,
            preflight_warnings, post_fn=_post,
            project_key=_project_key(project_dir), agent_id=args.agent)
    resp = _file_reports(project_dir, args.agent, _report_paths(dirs),
                         raw=getattr(result, "stdout", None), tier=tier,
                         context=_run_context(), run_id=run_id,
                         release=release, runner_exit=runner_exit,
                         framework=console.framework)
    # The envelope states the run as the board filed it.
    _emit_run_axi("test", resp, project_dir, args.agent,
                  warnings=preflight_warnings)
    # The exit carries the runner's verdict and the filed run's, and a
    # refused ingest is never green.
    return _axi().verb_exit(runner_exit, resp)


def cmd_check(args):
    """§S2 fleet-uniform compile gate — `mvn clean test-compile`; on failure ingest
    the build output to /api/v2/runs/compile. Returns the §S1 envelope."""
    project_dir = _resolve_project_dir(args.project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    common = _common_mvn_flags(args)
    cmd = _mvn_base(maven_dir) + ["clean", "test-compile"] + common
    # CR-CRU-094 §S3 — `check` INGESTS on a failing test-compile, so it is one
    # of the five ingesting verbs the pre-flight covers; asked before maven
    # spawns, while `--cycle` can still be supplied.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        context=_run_context())
    print(f"[check] running: {' '.join(cmd)}  (cwd={maven_dir})", file=sys.stderr)
    result = subprocess.run(cmd, cwd=maven_dir, capture_output=True, text=True)
    output = (result.stdout or "") + (result.stderr or "")
    sys.stderr.write(output)
    print(f"[check] mvn exit={result.returncode}", file=sys.stderr)
    ok = result.returncode == 0
    echoed = _AXI_UNSET
    if not ok and args.agent:
        echoed = _axi().echoed_cycle_id(_file_compile(
            project_dir, args.agent, output,
            context=_axi().cycle_context(
                _run_context(), getattr(args, "cycle", None))))
    legacy = f"check: ok={ok} exit={result.returncode}"
    _emit_axi("check", ok,
              {"exit": result.returncode, "help": _axi().HELP_STEPS["check"]},
              _axi_context(project_dir, agent_id=args.agent, cycle_id=echoed),
              preflight_warnings, legacy)
    return 0 if ok else (result.returncode or 1)


def cmd_auto_ingest(args):
    """Ingest EXISTING surefire/failsafe reports without running maven: every
    module's surefire reports, then every module's failsafe reports, are sent
    to /api/v2/runs for the board to decode. A bound agent's run is
    server-stamped with its registered cycle. Compile fallback if no reports
    exist."""
    project_dir = _resolve_project_dir(args.project_dir)
    if args.reports:
        return _auto_ingest_folder(args, project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    ctx = _axi().cycle_context(_run_context(), getattr(args, "cycle", None))
    # CR-CRU-094 §S3 — this verb's ingest is the furthest from the run that
    # produced the reports, so an unattributed store here is the hardest to
    # notice; checked before EITHER branch files — the no-report branch runs
    # maven and files its compile result.
    preflight_warnings = _axi().preflight_cycle_warnings(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None), context=ctx)
    su = _dirs_with_xml(_report_dirs(maven_dir, getattr(args, "module", None), "surefire"))
    fs = _dirs_with_xml(_report_dirs(maven_dir, getattr(args, "module", None), "failsafe"))
    dirs = su + fs
    if not dirs:
        print("[auto-ingest] no reports found", file=sys.stderr)
        rc, build_output, echoed = _compile_fallback(
            maven_dir, project_dir, args.agent, _common_mvn_flags(args), context=ctx)
        # The verb's answer, as every other no-report exit gives one.
        _emit_compile_fallback_axi("auto-ingest", rc, build_output, project_dir,
                                   args.agent, preflight_warnings, cycle_id=echoed)
        return rc
    _warn_if_stale(dirs)
    # CR-CRU-111 §S2/AC3 — this verb runs NO maven: it ingests surefire/failsafe
    # reports it merely discovered, so it cannot know their tier by construction
    # and states none. It ran no runner either, so it sends neither `raw` nor
    # `runnerExit`. `--coverage` sends the JaCoCo CSVs the build left, passing
    # or failing: the board discards a red run's.
    warnings = list(preflight_warnings)
    coverage_paths = _jacoco_paths(maven_dir) if args.coverage else []
    if args.coverage and not coverage_paths:
        warnings.append(_axi().coverage_not_measured_warning(
            "the build left no jacoco.csv under any target/"))
    resp = _file_reports(project_dir, args.agent, _report_paths(dirs),
                         coverage_paths=coverage_paths, context=ctx)
    _emit_run_axi("auto-ingest", resp, project_dir, args.agent,
                  warnings=warnings)
    return 0 if resp.get("ok") else 1


def _auto_ingest_folder(args, project_dir):
    """`auto-ingest --reports <folder>`: the shared verb files the folder's
    `junit.xml` and every `TEST-*.xml` as one run, with no maven, no module
    and no compile fallback."""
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


# --------------------------------------------------------------------------- #
# Docker (parity with rust-crucible.py; for compose-based e2e, NOT DevServices)
# --------------------------------------------------------------------------- #
def _resolve_compose_file(arg_value, project_dir):
    if arg_value:
        return arg_value
    env = os.environ.get("MVN_CRUCIBLE_COMPOSE_FILE")
    if env:
        return env
    return _read_env(project_dir).get("CRUCIBLE_COMPOSE_FILE")


def _resolve_services(arg_value, project_dir):
    if arg_value:
        return arg_value
    raw = _read_env(project_dir).get("CRUCIBLE_DOCKER_SERVICES", "")
    parsed = [s for s in raw.replace(",", " ").split() if s]
    return parsed or None


def _clean_stale_bind_mounts(project_dir):
    raw = _read_env(project_dir).get("CRUCIBLE_BIND_MOUNT_PATHS", "")
    for path in [p for p in raw.replace(",", " ").split() if p]:
        if not os.path.exists(path):
            continue
        try:
            for entry in os.listdir(path):
                full = os.path.join(path, entry)
                try:
                    if os.path.isfile(full):
                        os.remove(full)
                except PermissionError:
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
    compose_file = _resolve_compose_file(arg_value, project_dir)
    if not compose_file:
        return [], None
    compose_path = compose_file if os.path.isabs(compose_file) else os.path.join(project_dir, compose_file)
    if not os.path.exists(compose_path):
        if missing_ok:
            print(f"[crucible] compose file absent, skipping: {compose_path}",
                  file=sys.stderr)
            return [], 0
        print(f"[crucible] ERROR: compose file not found: {compose_path}", file=sys.stderr)
        return [], 1
    return ["-f", compose_path], None


def _docker_help(action, ok):
    """CR-CRU-058 §S2 — state-derived next step for a compose action."""
    if action == "up":
        if ok:
            return ["e2e --with-docker --agent <agentId>", "docker-down"]
        return ["inspect `docker compose logs` for the service that failed to "
                "start / become healthy, then re-run docker-up",
                "docker-down"]
    if ok:
        return ["status"]
    return ["the stack did not tear down cleanly — remove it by hand with "
            "`docker compose down -v`, then re-check",
            "status"]


def cmd_docker_up(args):
    """`docker compose up -d [--wait]` + the §S1 envelope (action + outcome)."""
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
    as a STEP (`e2e --with-docker`, `pre-merge-gate`) keep exactly one document
    on stdout (CR-CRU-058 §S1/§S3). `cmd_docker_up` emits."""
    compose_args, err = _compose_args(args.compose_file, project_dir, missing_ok=False)
    if err is not None:
        return err
    _clean_stale_bind_mounts(project_dir)
    env = os.environ.copy()
    env.setdefault("UID", str(os.getuid()))
    env.setdefault("GID", str(os.getgid()))
    cmd = ["docker", "compose", *compose_args, "up", "-d"]
    if not args.no_wait:
        cmd += ["--wait"]
    if not getattr(args, "all_services", False):
        services = _resolve_services(getattr(args, "services", None), project_dir)
        if services:
            cmd += services
    # §S3 — the compose narration AND the compose child's own stdout are
    # interactive-only; stdout belongs to the envelope alone.
    print(f"[docker] {' '.join(cmd)}", file=sys.stderr)
    result = subprocess.run(cmd, cwd=project_dir, env=env, stdout=sys.stderr)
    print(f"[docker] up exit={result.returncode}", file=sys.stderr)
    return result.returncode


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
    and to `scope`, so the two answer from one place: the reactor's modules
    scope a `--scope` gate, with or without a map, the graph read once;
    `-am` builds and tests the modules they depend on too."""
    read = {}

    def graph():
        if "graph" not in read:
            read["graph"] = _maven_reactor_graph(_resolve_maven_dir(
                args.maven_dir, _resolve_project_dir(args.project_dir)))
        return read["graph"]

    return {"surface": _TIER_DECLARATION_SURFACE, "stack": _STACK,
            "project_dir": lambda: _resolve_project_dir(args.project_dir),
            "graph": graph, "upstream": True}


def cmd_scope(args):
    """What `pre-merge-gate --scope` would select for the current change,
    with nothing run and nothing filed. Maven decides whether a narrowed
    suite runs whole only by running it, so the answer states no
    `ranWhole` and warns for each narrowed suite instead. Delegates to the
    shared implementation."""
    return _axi().answer_gate_scope(
        args, project_key_fn=lambda a: _project_key(
            _resolve_project_dir(getattr(a, "project_dir", None))),
        undecided_by="maven", **_gate_scope_inputs(args))


def cmd_pre_merge_gate(args):
    """ORCHESTRATOR one-shot: fail-fast lint → unit-check → docker-up →
    regression, plus each of the declared suites it does not run, as a run of
    its own → docker-down (always, once docker-up has run)."""
    # The regression's `[targets.regression]` declaration is checked before
    # anything else: any board call, docker or maven.
    _check_console_declaration(args, "regression")
    inputs = _gate_scope_inputs(args)
    graph = inputs["graph"]
    # A gate scoped to named suites that cannot run as asked is refused before
    # anything else.
    _axi().refuse_unrunnable_scoped_gate(
        args, get=_get,
        project_key=lambda: _project_key(_resolve_project_dir(args.project_dir)),
        **inputs)
    project_dir = _resolve_project_dir(args.project_dir)
    # An unattributed gate is refused before its first step brings the stack up.
    _axi().refuse_unattributed_run(
        _get, _project_key(project_dir), args.agent,
        cycle_id=getattr(args, "cycle", None),
        release=getattr(args, "release", None), context=_run_context())
    # The lint stage comes first: a failing linter starts no container.
    stopped = _axi().gate_lint_stage(args, project_dir, _ops(), stack=_STACK,
                                     agent_id=args.agent, verb="pre-merge-gate")
    if stopped is None:
        # The declared unit-check stage follows lint, in lint's directory,
        # before any container starts.
        stopped = _axi().gate_unit_check_stage(
            args, project_dir, _ops(), agent_id=args.agent,
            verb="pre-merge-gate")
    if stopped is not None:
        return stopped
    up_args = argparse.Namespace(
        project_dir=args.project_dir, compose_file=args.compose_file,
        no_wait=True, services=None, all_services=False, maven_dir=args.maven_dir)
    # The STEP form (no envelope of its own) — this gate owns stdout.
    _axi().gate_log_stage("docker-up")
    rc = _docker_up(up_args, project_dir)
    if rc != 0:
        print("[pre-merge-gate] docker-up failed — aborting.", file=sys.stderr)
        # §S2 — the state reached is "aborted at step 0, the regression never
        # ran": the next action is the stack that would not come up, never the
        # gate's own successor. A passing gate falls through to the regression
        # envelope below, whose help[] is derived from the RUN state.
        _emit_axi("pre-merge-gate", False,
                  {"stage": "docker-up", "action": "up", "exit": rc,
                   "help": _axi().gate_step_abort_help(
                       "pre-merge-gate",
                       "inspect `docker compose logs` for the service that "
                       "failed to start / become healthy, then re-run")},
                  _axi_context(project_dir, agent_id=args.agent),
                  [_axi().gate_step_abort_warning(
                      "pre-merge-gate", "docker-up",
                      "the compose stack never came up")],
                  f"pre-merge-gate: ok=False exit={rc} — aborted at the "
                  f"docker-up step")
        return rc
    reg_rc = 1
    try:
        # CR-CRU-112 §S1/§S2 — ADDITIVE: this client's own regression always
        # runs, and every declared profile it covers is a SUBSET of that run
        # rather than a replacement for it, so the gate's `suites[]` names them
        # beside it.
        # §S1 (CR-CRU-058) — that body emits under THIS gate's verb, so the
        # gate puts exactly one envelope on stdout under the name the caller
        # invoked.
        reg_rc = _axi().gate_regression(
            args, surface=_TIER_DECLARATION_SURFACE, stack=_STACK,
            verb="pre-merge-gate",
            # A `pom.xml` profile declaration is a NAME and carries no command,
            # so it can name no other stack: every suite declared here is this
            # client's own, and there is nothing to dispatch.
            dispatch=None,
            whole_suite=lambda: cmd_regression(_gate_regression_args(args),
                                               verb="pre-merge-gate"),
            whole_suite_alone=lambda: cmd_regression(
                _gate_regression_args(args), verb="pre-merge-gate",
                name_unfiled=True),
            # A profile a gate scoped by its change selected runs on its own,
            # as its tier verb runs it: `mvn clean test|verify -P<profile>`,
            # filed under its tier, without coverage.
            run_suite=lambda suite: _run_gate_suite(args, suite, graph),
            context=_axi_context(project_dir, agent_id=args.agent),
            crucible_url=_base_url,
            # The whole-suite run activates no profile, so a declared
            # profile's row says so rather than claiming the profile ran.
            covered_by=_gate_covered_by)
    finally:
        # STEP form — the teardown must not put a second document on stdout.
        _docker_down(argparse.Namespace(
            project_dir=args.project_dir, compose_file=args.compose_file,
            maven_dir=args.maven_dir), project_dir)
    return reg_rc


def _gate_covered_by(suite):
    """What the gate's row for a declared profile says covered it: the
    whole-suite run, which activated no profile."""
    return (f"{_axi().whole_suite_label(_STACK)}, with no profile activated: "
            f"the `{suite.target}` profile was not activated")


class _NarrowedSelectionEmpty(Exception):
    """A scoped gate's narrowed suite run ran no test: the modules the
    change reaches hold none of the suite's kind."""


def _run_gate_suite(args, suite, graph):
    """One declared profile's run inside the gate, narrowed when the gate's
    change placed modules for it: `-pl <reached> -am`, where the reached
    modules are those placed and every module depending on them, directly
    or not, read from the reactor's `graph`, and `-am` builds and tests
    every module they depend on. A narrowed run that runs no test is
    aborted, and the suite runs whole instead, the gate's scope statement
    saying why."""
    placed = _axi().gate_scope_units(suite.target)
    if placed:
        modules = sorted(_axi().reached_units({name: [] for name in placed},
                                              graph()))
        try:
            return _run_declared_profile(_gate_suite_args(args, modules),
                                         suite.tier, suite.target)
        except _NarrowedSelectionEmpty:
            _axi().gate_scope_ran_whole(
                suite.target,
                f"ran whole: the modules the change reaches "
                f"({', '.join(modules)}), with the modules they depend on, "
                f"hold no test this suite runs, since "
                f"`mvn -P{suite.target} -pl {','.join(modules)} -am` "
                f"ran no tests")
    return _run_declared_profile(_gate_suite_args(args), suite.tier,
                                 suite.target)


def _gate_suite_args(args, modules=None):
    """The arguments one declared profile's run takes inside the gate: the
    gate's agent, cycle, release and maven directory, over the whole build,
    with no profile of its own, narrowed to `modules` and the modules they
    depend on when the gate's change placed any."""
    return argparse.Namespace(
        project_dir=args.project_dir, maven_dir=args.maven_dir, agent=args.agent,
        narrowed_modules=modules,
        module=None, also_make=False, update_snapshots=False, native=False,
        profile=None, system_prop=None, test=None, log=None,
        reports=getattr(args, "reports", None),
        cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
        # The gate's own suite runs hermetically when the gate was asked to.
        hermetic=bool(getattr(args, "hermetic", False)))


def _maven_reactor_graph(maven_dir):
    """The reactor's modules as a scoped gate's graph: each module, named by
    its directory relative to `maven_dir` (the form `-pl` takes), mapped to
    that directory and the reactor modules it depends on or inherits from.
    Read from the root `pom.xml`'s `<modules>`, nested aggregators followed,
    with no Maven run; the root aggregator itself is no module, so a path
    only it holds is placed in none. Raises the core's `DeclarationRefused`
    when a pom cannot be read."""
    found = {}
    pending = [(os.path.abspath(maven_dir), _read_reactor_pom(maven_dir))]
    while pending:
        directory, pom = pending.pop()
        for entry in pom.findall("modules/module"):
            child = os.path.normpath(os.path.join(directory,
                                                  (entry.text or "").strip()))
            if os.path.isfile(child):
                child = os.path.dirname(child)
            name = os.path.relpath(child, maven_dir).replace(os.sep, "/")
            if name in found:
                continue
            child_pom = _read_reactor_pom(child)
            found[name] = (child, child_pom)
            pending.append((child, child_pom))
    by_coordinates = {_pom_coordinates(pom): name
                      for name, (_dir, pom) in found.items()}
    graph = {}
    for name, (directory, pom) in found.items():
        refs = [_pom_reference(pom, ref) for ref in
                [*pom.findall("dependencies/dependency"), *pom.findall("parent")]]
        graph[name] = {"dir": directory, "deps": sorted(
            {by_coordinates[ref] for ref in refs
             if ref in by_coordinates and by_coordinates[ref] != name})}
    return graph


def _read_reactor_pom(directory):
    """The `pom.xml` in `directory`, parsed, its namespace dropped from every
    tag. Raises the core's `DeclarationRefused` when it cannot be read."""
    path = os.path.join(directory, "pom.xml")
    try:
        # pi-lens-ignore: opengrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse, Semgrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse — parses the project's own pom.xml files; the clients are stdlib-only
        root = ET.parse(path).getroot()  # noqa: S314
    except (OSError, ET.ParseError) as error:
        raise _axi().DeclarationRefused(
            f"{path} could not be read ({error}), so the reactor's modules "
            f"cannot be placed",
            ["run the gate in a maven reactor whose pom.xml files parse",
             "or drop --scope to run the full gate"]) from error
    for element in root.iter():
        if isinstance(element.tag, str) and "}" in element.tag:
            element.tag = element.tag.split("}", 1)[1]
    return root


def _pom_coordinates(pom):
    """(PURE) A parsed pom's own `(groupId, artifactId)`, the groupId
    inherited from its parent when it declares none."""
    group = (pom.findtext("groupId") or pom.findtext("parent/groupId") or "")
    return group.strip(), (pom.findtext("artifactId") or "").strip()


#: The properties a pom's dependency names its own groupId by.
_OWN_GROUP_PROPERTIES = ("${project.groupId}", "${pom.groupId}", "${groupId}")


def _pom_reference(pom, ref):
    """(PURE) The `(groupId, artifactId)` a dependency or parent element of
    `pom` names, its own-groupId properties resolved."""
    group = (ref.findtext("groupId") or "").strip()
    if group in _OWN_GROUP_PROPERTIES:
        group = _pom_coordinates(pom)[0]
    elif group == "${project.parent.groupId}":
        group = (pom.findtext("parent/groupId") or "").strip()
    return group, (ref.findtext("artifactId") or "").strip()


def _gate_regression_args(args):
    """CR-CRU-058 §S1 / CR-CRU-112 §S2 — the regression step's own Namespace:
    the flags the gate's ALWAYS-RUN whole-suite regression takes, so the run
    that covers every own-stack declared target cannot run under different
    flags from the gate that asked for it."""
    return argparse.Namespace(
        project_dir=args.project_dir, maven_dir=args.maven_dir, agent=args.agent,
        module=None, also_make=False, update_snapshots=False, native=False,
        profile=None, system_prop=None, goal=args.goal,
        coverage=True, coverage_profile=args.coverage_profile, log=None,
        cycle=getattr(args, "cycle", None),
        release=getattr(args, "release", None),
        # The gate's declaration check, and the health it read, carry over:
        # the regression it runs reads neither again.
        console_checked=getattr(args, "console_checked", None),
        console_health=getattr(args, "console_health", None),
        # The gate's own suite runs hermetically when the gate was asked to.
        hermetic=bool(getattr(args, "hermetic", False)))


# --------------------------------------------------------------------------- #
# CR-CRU-030 §S4/§S6/§S7/§S8 — plan / cycle / status / gate verbs
# --------------------------------------------------------------------------- #
def cmd_plan_file(args):
    """§S4 — file a workflow plan (CR + its cycles). CR-CRU-054 §S2b — delegates
    to the shared implementation, which owns the §S5 identity hard stop, the
    wave/title warnings and `context.cr` on BOTH the success and failure
    envelopes (DN §4 finding #2)."""
    return _axi().cmd_plan_file(args, _resolve_project_dir(args.project_dir), _ops())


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
    """Run the project's declared linter in the project dir and, with
    --agent, file it as a lint record. Delegates to the shared lint runner."""
    return _axi().cmd_lint(args, _resolve_project_dir(args.project_dir), _ops(),
                           stack=_STACK)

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


# ── CR-CRU-013 §S5 / §S8 — fleet gate / milestone verbs ─────────────────────


def _agent_id(args):
    """CR-CRU-044 §S5 — the agentId for a fleet event: the identity is
    DECLARED (`--agent`) or the verb FAILS. Delegates to the shared fleet
    resolver so all five clients cannot drift apart again.

    There is no fallback: the old filename-derived default
    (`"mvn-crucible"`) fabricated an identity from this script's own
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


# --------------------------------------------------------------------------- #
# §S14 — no-arg live dashboard
# --------------------------------------------------------------------------- #
_DASHBOARD_PURPOSE_LINE = (
    "mvn-crucible.py -- Maven/Quarkus Crucible CLI "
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
    return cmd_status(_axi().status_namespace(maven_dir=None))


# --------------------------------------------------------------------------- #
# argparse wiring
# --------------------------------------------------------------------------- #
def _add_project_args(p):
    p.add_argument("--project-dir",
                   help="Override project root (default: $MVN_CRUCIBLE_PROJECT_DIR, else "
                        "the git repo of CWD). The .env there must hold CRUCIBLE_PROJECT_KEY.")
    p.add_argument("--maven-dir",
                   help="Dir holding mvnw + target, relative to project root (e.g. `backend`). "
                        "Default: $MVN_CRUCIBLE_MAVEN_DIR, else CRUCIBLE_MAVEN_DIR in .env, else root.")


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


def _add_mvn_flags(p, profile_help="Maven profile -P<P> (repeatable)"):
    p.add_argument("--module", help="Reactor module to scope to (mvn -pl <module>)")
    p.add_argument("--also-make", action="store_true", help="Add -am (build required upstream modules)")
    p.add_argument("--update-snapshots", action="store_true", help="Add -U (force snapshot update)")
    p.add_argument("--native", action="store_true", help="Add -Dnative (GraalVM native build path)")
    p.add_argument("--profile", action="append", help=profile_help)
    p.add_argument("--system-prop", action="append", metavar="K=V",
                   help="System property -DK=V (repeatable), e.g. api.version=1.4.2")


#: What `--profile` says on a tier verb, where it is checked before maven runs.
_TIER_PROFILE_HELP = (
    "Maven profile -P<P> (repeatable; a comma list is checked id by id). "
    "It is refused before maven runs on a tier with a declared profile, "
    "and for an id that no pom.xml under the maven dir and no "
    "~/.m2/settings.xml declares; ?id, !id, -id and +id pass through "
    "unchecked.")


def _add_tier_mvn_flags(p):
    """Maven's own flags on a test tier verb, its `--profile` help naming
    when the flag is refused."""
    _add_mvn_flags(p, profile_help=_TIER_PROFILE_HELP)


#: The test tier verbs whose own help says what they run.
_TEST_TIER_VERBS = ("unit", "module", "integration", "e2e")


def _add_log_arg(p):
    p.add_argument("--log", help="Write FULL combined stdout+stderr to this file (also streamed). "
                                 "Lets an agent read a long run back instead of re-running.")


_REPORTS_HELP = _axi().REPORTS_HELP


def _add_reports_arg(p):
    """The run's reports dir, handed to surefire/failsafe as their
    `reportsDirectory` and read back from there (the shared rule)."""
    p.add_argument("--reports", help=_REPORTS_HELP)


# ── CR-CRU-111 §S1/AC5 — the flags each tier-named verb OWNS ─────────────
#
# These four verbs pre-date the shared tier registration and keep every flag
# they had: the registrar supplies the name, the help and the tier binding,
# and each verb's own surface rides its `TierVerb.add_args`. A flag lost in
# the migration would be a silent capability regression on a verb agents
# already drive, which is why they are lifted into named adders rather than
# re-typed at the call site.


def _add_unit_tier_args(p):
    p.add_argument("--test", help="Surefire -Dtest pattern, e.g. FooTest or FooTest#method or 'Foo*'")
    p.add_argument("--agent", help="If set, ingest surefire (compile-fail → /api/v2/runs/compile)")


def _add_module_tier_args(p):
    p.add_argument("--agent", help="If set, ingest surefire (compile-fail → /api/v2/runs/compile)")


def _add_integration_tier_args(p):
    """CR-CRU-111 §S3/AC6 — `integration`'s own flags: the failsafe half of
    maven's lifecycle, without `e2e`'s packaging/docker options (this cell runs
    the ITs; it does not stand the assembled system up)."""
    p.add_argument("--agent", help="If set, send the failsafe reports to the board (no coverage)")


def _add_e2e_tier_args(p):
    p.add_argument("--agent", help="If set, send the failsafe+surefire reports to the board (no coverage)")
    p.add_argument("--failsafe-only", action="store_true",
                   help="Run only failsafe:integration-test+verify -Pe2e (package assumed already "
                        "built, e.g. native); only the failsafe reports this run wrote are sent")
    p.add_argument("--with-docker", action="store_true", help="docker compose up/down around the run")
    p.add_argument("--compose-file", default=None, help="Compose file (rel to project root); else .env/auto-discovery")
    p.add_argument("--no-wait", action="store_true", help="docker-up without --wait")


# CR-CRU-111 §S3/AC6a — WHERE this stack declares a tier, in one line, carried
# by every refusal the shared registrar builds here. Maven's lifecycle already
# splits four of the six (surefire unscoped, surefire scoped by `-pl`, failsafe
# under `integration-test`, failsafe under `verify`), so only the cells its
# lifecycle says nothing about — `bdd` above all — are DECLARED cells, and
# maven's own way to declare a run that its lifecycle does not name is a
# profile.
def _add_declared_tier_args(p):
    """§S6 ruling 4 — a DECLARED cell's flag surface: the one its test-running
    siblings already take (`--agent`, maven's own flags, `--log`), so the
    instruction a refusal gives can actually be typed (AC14b)."""
    p.add_argument("--agent", help="If set, ingest the surefire+failsafe reports "
                                    "(compile-fail → /api/v2/runs/compile)")
    _add_gate_cycle_arg(p)
    _add_run_release_arg(p)
    _add_tier_mvn_flags(p)
    _add_log_arg(p)


def _read_declared_profile(args, target):
    """§S6, maven's READ — a profile in the maven directory's `pom.xml` whose
    id IS the tier (`_profile_ids`)."""
    project_dir = _resolve_project_dir(args.project_dir)
    maven_dir = _resolve_maven_dir(args.maven_dir, project_dir)
    return target if target in _profile_ids(os.path.join(maven_dir, "pom.xml")) else None


def _profile_ids(path):
    """Every `<profile><id>` declared in the POM or `settings.xml` at `path`;
    empty when there is no such file. Parsed rather than pattern-matched, and
    namespace-agnostic (a POM's default namespace decorates every tag), so
    what is read is a real profile declaration and never the word appearing
    in a comment."""
    try:
        # pi-lens-ignore: opengrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse, Semgrep:python.lang.security.use-defused-xml-parse.use-defused-xml-parse — parses the project's own pom.xml or the user's settings.xml; the clients are stdlib-only
        root = ET.parse(path).getroot()  # noqa: S314
    except OSError:
        return set()
    except ET.ParseError as error:
        print(f"[crucible] WARN: {path} does not parse ({error}) — no profile "
              f"can be read from it", file=sys.stderr)
        return set()

    def local(tag):
        return tag.rsplit("}", 1)[-1]

    return {(child.text or "").strip()
            for element in root.iter() if local(element.tag) == "profile"
            for child in element if local(child.tag) == "id"}


def _declared_profile_ids(maven_dir):
    """Every profile id a `--profile` may name: one declared in any pom.xml
    under `maven_dir` (nothing under a `target`, `node_modules` or hidden
    directory counts), or in the user's `~/.m2/settings.xml`. A parent POM
    outside the project is not read."""
    ids = set()
    for root, dirs, files in os.walk(maven_dir):
        dirs[:] = sorted(d for d in dirs if d not in _UNREAD_POM_DIRS
                         and not d.startswith("."))
        if "pom.xml" in files:
            ids |= _profile_ids(os.path.join(root, "pom.xml"))
    return ids | _profile_ids(os.path.join(os.path.expanduser("~"), ".m2",
                                           "settings.xml"))


#: The directories whose pom.xml files declare no `--profile` id: build
#: output and vendored packages (hidden directories are skipped as well).
_UNREAD_POM_DIRS = ("target", "node_modules")


def _run_declared_profile(args, tier, profile):
    """§S5/§S6, maven's RUN — maven under the tier's declared profile, filed
    under the tier of the VERB that asked for it: `clean test -P<tier>` for
    `unit` and `module`, `clean verify -P<tier>` for the rest. The profile
    decides what runs, so every surefire and failsafe report the run wrote is
    filed, and a `--profile` beside it is refused."""
    refused = _refuse_profile_flag(args, tier, profile)
    if refused is not None:
        return refused
    if tier in _SUREFIRE_PHASE_TIERS:
        extra = [f"-Dtest={args.test}"] if getattr(args, "test", None) else []
        return _run_surefire_tier(args, [*extra, f"-P{profile}"], tier,
                                  _BOTH_PLUGINS)
    return _run_failsafe_tier(args, [*_VERIFY_PHASE, f"-P{profile}"], tier)


#: The tiers whose declared profile runs maven's `test` phase.
_SUREFIRE_PHASE_TIERS = ("unit", "module")


_TIER_DECLARATION_SURFACE = _axi().DeclaredTierSurface(
    target="<tier>",
    names="a profile in `pom.xml` binding that tier's executions "
          "(`mvn -P<target>`)",
    read=_read_declared_profile,
    run=_run_declared_profile,
    add_args=(_add_declared_tier_args, _add_reports_arg),
    # CR-CRU-112 §S1 — this stack's declarable target NAMES are the tier
    # vocabulary itself, so the enumeration is the lookup above asked for each
    # tier: the same parse, without the single-name filter.
    suites=_axi().template_declared_suites,
    # Only `bdd` is a declared cell here (the other five verbs are wired), and
    # its declared profile runs maven's `verify` phase.
    runs="Runs the project's declared `<target>` profile, `mvn clean verify "
         "-P<target>`, and files every surefire and failsafe report the run "
         "wrote under `<target>`. With no `<target>` profile in pom.xml it "
         "refuses (tier-run-undeclared).",
    runnable=_runnable_tiers,
)


def _add_regression_tier_args(p):
    p.add_argument("--agent", required=True, help="Agent id (typically the orchestrator's)")
    p.add_argument("--goal", default="verify", help="Maven goal (default: verify; use test for libs without IT)")
    p.add_argument("--coverage-profile",
                   help="Maven profile that activates JaCoCo (else CRUCIBLE_COVERAGE_PROFILE). "
                        "Applies only with --coverage.")
    _axi().add_regression_coverage_arg(p, "JaCoCo")
    _add_gate_cycle_arg(p)
    _add_run_release_arg(p)


# CR-CRU-097 §S2/AC2 — the ROOT help's description, and deliberately NOT
# `__doc__`. The module docstring is this client's design record: it cites the
# CRs that shaped it, and argparse printed all of it to every user of every
# project. The docstring stays exactly as it is (AC8 — provenance intact);
# what the CLI RENDERS states the tool's behaviour and names no backlog.
_CLI_DESCRIPTION = (
    "Maven + Quarkus Crucible CLI — one entry point for the orchestrator and for the\n"
    "java RED/GREEN/FIX/VERIFY agent lifecycle, and for running Maven test tiers\n"
    "(surefire unit, module reactor, failsafe integration, declared e2e and bdd\n"
    "profiles, full regression) with the result ingested to Crucible. Regression\n"
    "coverage is opt-in: --coverage adds JaCoCo.\n"
    "\n"
    "Tool-specific (Maven / Surefire / Failsafe / JUnit-XML / JaCoCo), never\n"
    "project-specific: the project path and the maven dir are parameterizable,\n"
    "nothing is hardcoded. Run `<verb> --help` for a verb's own flags.\n"
    "\n"
    "A tier's console is declared in the project's own crucible.toml, one\n"
    "[targets.<tier>] table per tier (unit, module, integration, e2e, bdd,\n"
    "regression; `test` reads unit):\n"
    "\n"
    "    [targets.regression]\n"
    "    framework = \"surefire\"\n"
    "    console = \"surefire-console\"\n"
    "\n"
    "Both fields are required; junit, stream and coverage are refused, as is a\n"
    "project file that does not parse, and so is a declared run on a board whose\n"
    "health lists no surefire-console under codecs.view. Another stack's entry is\n"
    "skipped. A tier with no entry runs as before.\n"
    "\n" + _axi().BOARD_CONFIGURATION_HELP
)


def main():
    p = _axi().UsageParser(prog="mvn-crucible", description=_CLI_DESCRIPTION,
                           formatter_class=argparse.RawDescriptionHelpFormatter)
    # §S14 — subcommand is OPTIONAL: a bare invocation falls through to the
    # no-arg live dashboard, never argparse's required-subcommand error.
    sub = p.add_subparsers(dest="cmd", required=False)
    # The commands only this client has, where their caller is (`_crucible_next.py`).
    _axi().add_next_steps({
        "check": ("compile — the test sources compiled",),
        "e2e": ("docker-up — the e2e services up",),
        "docker-up": ("e2e --agent <agentId> — the end-to-end tier, the services up",
                      "docker-down — the services down"),
    })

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
                        "CR-<PROJ>-NNN-<cycle>-<ROLE> convention is a naming habit only.")
    # CR-CRU-044 §S3 — role is first-class DATA: --role is REQUIRED and
    # enum-constrained (supersedes CR-CRU-008's `default="report"`; pass
    # `--role report` for a non-TDD registration).
    r.add_argument("--role",
                   choices=["RED", "GREEN", "FIX", "VERIFY", "ORCHESTRATOR", "report"],
                   required=True,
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
    r.add_argument("--message", help="Optional status message")
    _add_project_args(r)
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
    _add_project_args(u)
    u.set_defaults(func=cmd_unregister)

    # ── CR-CRU-111 §S1 — the SIX tier verbs, from the fleet's own registrar ─
    #
    # maven's four pre-existing tier-named verbs migrate onto it and keep
    # their handlers, their flags and their behaviour (the module tier is
    # maven's reactor scoping, as its shipped help has always said); the two
    # cells maven declares no target for answer their help and refuse. A
    # `dict(...)` rather than a `{...}` literal, deliberately: the six values
    # live in ONE place (the shared module's mirror) and a client dict keyed
    # by tier NAMES would be the second copy that is forbidden.
    tier_verb = _axi().TierVerb
    # pi-lens-ignore: C408 — the keyword form keeps the tier names out of a string-keyed literal, so the shared module holds the one copy of the tier vocabulary
    wired = dict(unit=tier_verb(  # noqa: C408
                 cmd_unit,
                 "Runs `mvn clean test` (with `-Dtest=<pattern>` only under "
                 "--test) and ingests surefire; a declared `unit` profile "
                 "runs `mvn clean test -Punit` instead.",
                 (_add_unit_tier_args, _add_gate_cycle_arg, _add_run_release_arg,
                  _add_tier_mvn_flags, _add_log_arg, _add_reports_arg)),
             module=tier_verb(
                 cmd_module,
                 "Runs `mvn clean test -pl <module> [-am]` — maven's own "
                 "reactor scoping — and ingests surefire; a declared "
                 "`module` profile runs `mvn clean test -Pmodule` instead. "
                 "With neither --module nor the profile it refuses.",
                 (_add_module_tier_args, _add_gate_cycle_arg, _add_run_release_arg,
                  _add_tier_mvn_flags, _add_log_arg, _add_reports_arg)),
             integration=tier_verb(
                 cmd_integration,
                 "Runs `mvn clean verify -Dtest='!*' "
                 "-Dsurefire.failIfNoSpecifiedTests=false` — failsafe's "
                 "integration tests alone — and ingests failsafe; a declared "
                 "`integration` profile runs `mvn clean verify -Pintegration` "
                 "instead.",
                 (_add_integration_tier_args, _add_gate_cycle_arg,
                  _add_run_release_arg, _add_tier_mvn_flags, _add_log_arg,
                  _add_reports_arg)),
             e2e=tier_verb(
                 cmd_e2e,
                 "Runs the declared `e2e` profile, `mvn clean verify -Pe2e` "
                 "(failsafe IT / @QuarkusIntegrationTest), and refuses with "
                 "none. No coverage.",
                 (_add_e2e_tier_args, _add_gate_cycle_arg, _add_run_release_arg,
                  _add_tier_mvn_flags, _add_log_arg, _add_reports_arg)),
             regression=tier_verb(
                 cmd_regression,
                 "Runs the full reactor `mvn clean verify`, reports sent; "
                 "coverage-free unless --coverage adds JaCoCo.",
                 (_add_regression_tier_args, _add_mvn_flags, _add_log_arg,
                  _add_reports_arg)))
    _axi().add_tier_verbs(sub, wired, declares=_TIER_DECLARATION_SURFACE,
                          add_args=(_add_project_args,))
    # Each test tier verb's own help says what it runs, as its line in the
    # root listing does; `bdd`, maven's one declared-only cell, says what its
    # declaration runs.
    for tier in _TEST_TIER_VERBS:
        sub.choices[tier].description = wired[tier].runs
    sub.choices["bdd"].description = _axi().declared_tier_runs_line(
        _TIER_DECLARATION_SURFACE, "bdd")

    co = sub.add_parser("compile", help="mvn clean test-compile → ingest /api/v2/runs/compile (RED compile path).")
    co.add_argument("--agent", help="If set, ingest the build output as a compile result")
    _axi().add_filing_cycle_arg(co)
    _add_mvn_flags(co)
    _add_project_args(co)
    co.set_defaults(func=cmd_compile)

    ai = sub.add_parser("auto-ingest", help="Ingest EXISTING surefire/failsafe reports (no mvn run).")
    ai.add_argument("--agent", required=True, help=_axi().AUTO_INGEST_AGENT_HELP)
    _axi().add_auto_ingest_reports_arg(
        ai, "every module's surefire, then failsafe, reports; with none, "
            "the compile result is filed.")
    ai.add_argument("--coverage", action="store_true",
                    help="Also send the build's JaCoCo CSVs (sent on a red run as on a "
                         "green one; the board discards a red run's coverage)")
    _axi().add_filing_cycle_arg(ai)
    _add_mvn_flags(ai)
    _add_project_args(ai)
    ai.set_defaults(func=cmd_auto_ingest)

    du = sub.add_parser("docker-up", help="docker compose up -d [--wait]. Services from .env or --services.")
    du.add_argument("--compose-file", default=None,
                    help="Compose file (rel to project root); else $MVN_CRUCIBLE_COMPOSE_FILE, "
                         "else CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery")
    du.add_argument("--no-wait", action="store_true",
                    help="Skip compose's --wait: return once the containers are created "
                         "instead of blocking on their healthchecks")
    du.add_argument("--services", nargs="+",
                    help="Services to bring up; else CRUCIBLE_DOCKER_SERVICES in .env, else "
                         "every service in the compose file")
    du.add_argument("--all-services", action="store_true",
                    help="Bring up ALL services in the compose file, overriding any "
                         "CRUCIBLE_DOCKER_SERVICES subset in .env")
    _add_project_args(du)
    du.set_defaults(func=cmd_docker_up)

    dd = sub.add_parser("docker-down", help="docker compose down -v.")
    dd.add_argument("--compose-file", default=None,
                    help="Compose file (rel to project root); else $MVN_CRUCIBLE_COMPOSE_FILE, "
                         "else CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery. "
                         "A named file that is absent is skipped, not an error — teardown is "
                         "never the step that fails the run")
    _add_project_args(dd)
    dd.set_defaults(func=cmd_docker_down)

    stages, stages_description = _axi().gate_stages_help(
        tests=_axi().GATE_TESTS_WHOLE_SUITE, regression="regression",
        before_tests=("docker-up",), after_tests=("docker-down",),
        notes="The [lint] table runs mvn checkstyle:check, say; a failing lint or "
              "unit-check stops the gate before docker-up, so it starts no "
              "container, and docker-down runs once docker-up has.")
    pmg = sub.add_parser(
        "pre-merge-gate",
        help=f"ORCHESTRATOR: {stages}.",
        description=stages_description)
    pmg.add_argument("--agent", required=True,
                     help="Agent id to ingest under — REQUIRED. A free-form identifier that "
                          "must already be registered (`register --agent <id> --role <role>`); "
                          "a cycle-bound agent's ingests are server-stamped with its registered "
                          "cycle.")
    pmg.add_argument("--compose-file", default=None,
                     help="Compose file (rel to project root); else $MVN_CRUCIBLE_COMPOSE_FILE, "
                          "else CRUCIBLE_COMPOSE_FILE in .env, else docker auto-discovery")
    pmg.add_argument("--goal", default="verify",
                     help="Maven goal (default: verify; use test for libs without IT)")
    pmg.add_argument("--coverage-profile",
                     help="Maven profile that activates JaCoCo (else CRUCIBLE_COVERAGE_PROFILE). "
                          "The gate always measures coverage, so it always applies here; "
                          "on regression it applies only with --coverage.")
    _axi().add_skip_lint_arg(pmg)
    _axi().add_skip_unit_check_arg(pmg)
    _add_gate_cycle_arg(pmg)
    _add_run_release_arg(pmg)
    _axi().add_gate_suites_arg(pmg)
    _add_project_args(pmg)
    _add_log_arg(pmg)
    _axi().add_hermetic_arg(pmg)
    pmg.set_defaults(func=cmd_pre_merge_gate)
    _axi().add_scope_verb(sub, cmd_scope, add_args=(_add_project_args,))

    # ── CR-CRU-030 fleet-uniform verbs ──────────────────────────────────────
    te = sub.add_parser("test", help="TEST tier: mvn clean test [-Dtest=<pattern>] → surefire ingest (§S2).")
    te.add_argument("--test", help="Surefire -Dtest pattern, e.g. FooTest or FooTest#method")
    te.add_argument("--agent", help="If set, ingest surefire (bound agents are "
                                    "server-stamped with their registered cycle)")
    _add_gate_cycle_arg(te)
    _add_run_release_arg(te)
    _add_mvn_flags(te)
    _add_project_args(te)
    _add_log_arg(te)
    _add_reports_arg(te)
    _axi().add_hermetic_arg(te)
    te.set_defaults(func=cmd_test)

    ck = sub.add_parser("check", help="CHECK gate: mvn clean test-compile → ingest /api/v2/runs/compile on failure (§S2).")
    ck.add_argument("--agent", help="If set, ingest the build output as a compile result")
    _axi().add_filing_cycle_arg(ck)
    _add_mvn_flags(ck)
    _add_project_args(ck)
    ck.set_defaults(func=cmd_check)
    _axi().add_lint_verb(sub, cmd_lint, add_args=(_add_project_args,))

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
    pf.add_argument("--wave", help="Wave number (§S3). Resolution: --wave > $WORKFLOW_WAVE.")
    _axi().add_plan_file_release_arg(pf)
    _add_project_args(pf)
    pf.set_defaults(func=cmd_plan_file)

    ca = sub.add_parser("cycle-activate",
                        help="Transition a plan cycle to active. "
                             "Requires --agent <registered id> (§S2b).")
    ca.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
    _add_workflow_agent_arg(ca)
    _add_project_args(ca)
    ca.set_defaults(func=cmd_cycle_activate)

    cdn = sub.add_parser("cycle-done",
                         help="Transition an ACTIVE plan cycle to done. "
                              "Requires --agent <registered id> (§S2b).")
    cdn.add_argument("cycle_id", type=int, help="Numeric cycle id (unique per project).")
    _add_workflow_agent_arg(cdn)
    _add_project_args(cdn)
    cdn.set_defaults(func=cmd_cycle_done)

    # S2 -- the shared registrar builds the subparser once.
    _axi().add_cycle_skip_verb(sub, cmd_cycle_skip,
                               add_args=(_add_workflow_agent_arg, _add_project_args))

    cc = sub.add_parser("cr-close",
                        help="Close the single OPEN plan (PATCH status=closed + merge.commit). "
                             "Requires --agent <registered id> (§S2b).")
    cc.add_argument("--commit", required=True, help="Merge commit sha.")
    cc.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_cr_close_gate_arg(cc)
    _add_workflow_agent_arg(
        cc, extra=" The same id posts the closing cr-merged milestone (§S5).")
    _add_project_args(cc)
    cc.set_defaults(func=cmd_cr_close)

    cad = sub.add_parser("cycle-add",
                         help="Append a cycle to a plan (POST …/plans/<id>/cycles); prints the "
                              "ASSIGNED id. Requires --agent <registered id> (§S2b).")
    cad.add_argument("label", help="Label for the new cycle.")
    cad.add_argument("--cr", help="Disambiguate when multiple plans exist.")
    _axi().add_cycle_add_target_args(cad)
    _add_workflow_agent_arg(cad)
    _add_project_args(cad)
    cad.set_defaults(func=cmd_cycle_add)

    cp = sub.add_parser("checkpoint",
                        help="Checkpoint the resolved OPEN plan (POST …/plans/<id>/checkpoint). "
                             "Requires --agent <registered id> (§S2b).")
    cp.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _add_workflow_agent_arg(cp)
    _add_project_args(cp)
    cp.set_defaults(func=cmd_checkpoint)

    stp = sub.add_parser("stop",
                         help="Stop the project — checkpoint every open plan "
                              "(POST …/projects/<key>/stop). "
                              "Requires --agent <registered id> (§S2b).")
    _add_workflow_agent_arg(stp)
    _add_project_args(stp)
    stp.set_defaults(func=cmd_stop)

    ab = sub.add_parser("abort",
                        help="Abort the resolved OPEN plan (POST …/plans/<id>/abort). Requires "
                             "--user-approved and --agent <registered id> (§S2b).")
    ab.add_argument("--user-approved", action="store_true",
                    help="Map to body userApproved:true (the server refuses without it).")
    ab.add_argument("--cr", help="Disambiguate when multiple plans are open.")
    _axi().add_change_record_args(ab)  # S2b: abort is recorded
    _add_workflow_agent_arg(ab)
    _add_project_args(ab)
    ab.set_defaults(func=cmd_abort)

    for _name in ("status", "plans"):
        sv = sub.add_parser(_name, help=_axi().STATUS_HELP)
        sv.add_argument("--fields",
                        help="Comma-separated EXTRA columns to add to the minimal "
                             "cr,wave,status,activeCycleId set (§S10).")
        _add_project_args(sv)
        _axi().add_status_format_arg(sv)
        sv.set_defaults(func=cmd_status)

    # ── CR-CRU-081 §S2 — the landing-record READ verb (no --agent) ──
    qv = sub.add_parser("queue", help=_axi().QUEUE_HELP)
    _add_project_args(qv)
    _axi().add_queue_view_args(qv)
    qv.set_defaults(func=cmd_queue)

    # §S9 — the closed plans' landing commits READ verb (no --agent)
    lv = sub.add_parser("landings", help=_axi().LANDINGS_HELP)
    _add_project_args(lv)
    _axi().add_status_format_arg(lv)
    lv.set_defaults(func=cmd_landings)

    # §S4 — a project's release history READ verb (no --agent)
    hv = sub.add_parser("history", help=_axi().HISTORY_HELP)
    _add_project_args(hv)
    _axi().add_history_args(hv)
    hv.set_defaults(func=cmd_history)

    # §S4 — the project metadata map: read, or write with --set/--unset
    pmv = sub.add_parser("project-meta", help=_axi().PROJECT_META_HELP)
    _axi().add_project_meta_args(pmv)
    pmv.add_argument("--agent", help=_axi().PROJECT_META_AGENT_HELP)
    _add_project_args(pmv)
    pmv.set_defaults(func=cmd_project_meta)

    # An agent's session: its start, state, spend and end.
    _axi().add_session_verbs(sub, cmd_session, _add_project_args)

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
        add_args=(_add_workflow_agent_arg, _add_project_args))

    # ── CR-CRU-106 §S1 — the DEPENDENCY axis, its own verb and its own
    # registrar (`add_roadmap_verbs`' contract is CR-CRU-091's frozen five).
    _axi().add_cr_depends_verb(
        sub, cmd_cr_depends,
        add_args=(_add_workflow_agent_arg, _add_project_args))
    # The stray-release-record removal verb, built by its module's shared
    # registrar.
    _axi().add_release_remove_verb(
        sub, cmd_release_remove,
        add_args=(_add_workflow_agent_arg, _add_project_args))
    _axi().add_release_start_verb(
        sub, cmd_release_start,
        add_args=(_add_workflow_agent_arg, _add_project_args))
    _axi().add_release_gate_verb(
        sub, cmd_release_gate,
        add_args=(_add_workflow_agent_arg, _add_project_args))

    # ── CR-CRU-092 §S6 — the roadmap READ verb. Its subparser is built by the
    # SHARED registrar for the same reason; only this client's project-dir
    # convention is its own. No --agent: `next` is read-only (§S4).
    _axi().add_next_verb(sub, cmd_next, add_args=(_add_project_args,))

    # The stored-run READ verbs, built by the shared registrar; only this
    # client's project-dir argument is its own. No --agent: both are read-only.
    _axi().add_run_read_verbs(sub, {"runs": cmd_runs, "run": cmd_run},
                              add_args=(_add_project_args,))
    # The indices READ verb, built by its module's shared registrar.
    _axi().add_activity_verb(sub, cmd_activity, add_args=(_add_project_args,))
    _axi().add_goal_verb(sub, cmd_goal, add_args=(_add_project_args,))
    # The release-notes READ verb, built by its module's shared registrar.
    _axi().add_release_notes_verb(sub, {"release-notes": cmd_release_notes},
                                  add_args=(_add_project_args,))

    gr = sub.add_parser("gate-run", help="axi PROXY: run `no-mistakes axi run`, post throttled interim + final gates.")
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
    _add_project_args(gr)
    gr.set_defaults(func=cmd_gate_run)

    # §S1 — the gate DECISION verb, through the shared registrar so five
    # clients cannot fork its flag surface; it drives the run through the
    # same runner as gate-run.
    _axi().add_gate_respond_verb(sub, cmd_gate_respond,
                                 add_args=(_add_workflow_agent_arg, _add_project_args))

    grp = sub.add_parser("gate-report", help="Report a single already-run gate → POST /api/v2/gates.")
    grp.add_argument("--outcome", required=True, help="Gate outcome (checks-passed|passed|failed|cancelled).")
    grp.add_argument("--commit", help="The pushed commit sha (gate.push.commit).")
    grp.add_argument("--steps", help='Comma-separated "name:status" step results.')
    grp.add_argument("--intent", help="Gate intent (default: derived from --outcome).")
    grp.add_argument("--agent", help="Agent id — REQUIRED (§S5): the identity is declared or "
                         "the verb fails; there is no fallback.")
    grp.add_argument("--full", action="store_true",
                     help="Emit large text fields untruncated (§S11).")
    _axi().add_gate_release_arg(grp)
    _add_project_args(grp)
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
    _add_project_args(ms)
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
