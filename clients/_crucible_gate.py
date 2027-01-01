"""The gate's composition the client fleet shares: the sibling client a
declared suite dispatches to, the suites a project declares for its gate,
`run_gate_suites`, which runs each and composes their results into the gate's
envelope, and the refusals a scoped gate meets before anything runs.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, under a name derived from its own, and
re-exports every name it defines, so a client reaches
`_axi().run_gate_suites`. Every core name used here is read through `_core`,
a live view of the core's namespace bound at load time. The gate's
regression step, `gate_regression`, stays in the core and reaches the names
here through the core's namespace, so a patch of the core reaches it. The
per-suite results a composition reports stay core state, recorded through
`_core.remember_gate_suite_results`.

It imports only the standard library.
"""

import collections
import contextlib
import functools
import io
import os
import re
import shlex
import subprocess
import sys
import typing

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run.
_core: typing.Any = None


# ── CR-CRU-112 §S1/§S2 — THE GATE COVERS EVERY DECLARED SUITE ─────────────
#
# §S1: "the gate's scope becomes the project's declared suites rather than one
# runner's discovery … each suite ingests through THAT stack's client … No
# client learns to run another language's tests." §S2: "`regression` is the
# union of the declared targets."
#
# The composition lives HERE, once, for the reason `add_tier_verbs` does: all
# five clients own a `cmd_pre_merge_gate` (`check` then `regression`), and a
# per-suite gate written five times would diverge five ways. What stays
# per-client is what only that client knows — how to RUN one of its own
# declared targets, and WHERE a declared command of its project runs.
#
# The declaration is CR-CRU-111's extended by ONE field (`DeclaredTierSurface.
# suites`): the targets a project declares, each with the command that declares
# it where the surface has one. Which STACK owns a target is then read off that
# command by ONE shared rule, so five surfaces cannot answer it five ways.

SIBLING_CLIENT = "<stack>-crucible.py"

_SIBLING_CLIENT_RE = re.compile(
    SIBLING_CLIENT.replace(".", r"\.").replace("<stack>", r"([a-z][a-z0-9_]*)"))

# The INTERPRETER a stack's suite is driven by, for a declaration that spells
# the suite out instead of naming that stack's client. Cycle 388 ruling 3: a
# project's test script must stay runnable with no agent and no ingest, so this
# repo declares `test:client-unit` and `test:client-integration` as `python3
# -m unittest discover -s tests/client/<tier> -t .` — the FIRST TOKEN names
# the stack, the flags the paths, and the GATE does the client dispatch. One
# entry per stack whose declarations take that form; a head not here names no
# stack, and a target that names no stack is the reading client's own.
STACK_INTERPRETERS = {"python": ("python",)}


def sibling_client(stack):
    """§S1 — the file name of the client that OWNS `stack`. The fleet's one
    naming of a sibling client, so a gate's dispatch and a declaration's
    ownership read the same string."""
    return SIBLING_CLIENT.replace("<stack>", stack)


def clients_dir():
    """The directory this shared module lives in — where every sibling client
    sits beside it, which is how a gate finds the one it must dispatch to."""
    return os.path.dirname(os.path.abspath(__file__))


def declaring_stack(command):
    """§S1 — the stack a declared target's COMMAND names, or None when it names
    none (→ the reading client's own stack).

    Two spellings and no third: the command INVOKES that stack's client
    (`…/python-crucible.py regression …`), or its first token is that stack's
    INTERPRETER (`python3 -m unittest …`). Both are read off the command the
    project already wrote, so neither invents the second declaration format
    §S1 forbids."""
    if not command:
        return None
    match = _SIBLING_CLIENT_RE.search(command)
    if match:
        return match.group(1)
    try:
        tokens = shlex.split(command)
    except ValueError:
        return None
    head = os.path.basename(tokens[0]) if tokens else ""
    for stack, heads in STACK_INTERPRETERS.items():
        if any(head.startswith(prefix) for prefix in heads):
            return stack
    return None


def _python_suite_argv(tokens):
    """`python -m unittest discover -s <dir> [-p <pattern>]` → the python
    client's own run over that SAME discovery, under the tier its start
    directory names: a last path component naming a tier the gate covers (one
    of `TIER_MEANINGS`, neither `regression` nor in `GATE_UNCOVERED_TIERS`)
    runs that tier's verb, and any other directory runs `regression`.

    Nothing is invented: the flags that client takes are the discovery's own
    (CR-CRU-111 ruling 1 — on that stack the declaration IS the invocation), so
    the gate reads the declared paths and hands them to the client that can
    ingest them. `-t` has no client flag and is dropped, and the python client
    passes none, so the dispatched run has NO top-level directory: unittest
    takes the start directory as the top level. None when the command declares
    no discovery this gate can read, which the gate REPORTS against the suite
    rather than skipping."""
    if "unittest" not in tokens:
        return None
    flags = {"-s": "--start-dir", "--start-dir": "--start-dir",
             "-p": "--pattern", "--pattern": "--pattern"}
    argv = [tokens[0], os.path.join(clients_dir(), sibling_client("python")),
            "regression"]
    start_dir = False
    for index, token in enumerate(tokens[:-1]):
        flag = flags.get(token)
        if flag is None:
            continue
        argv += [flag, tokens[index + 1]]
        if flag == "--start-dir":
            start_dir = True
            tier = os.path.basename(os.path.normpath(tokens[index + 1]))
            covered = set(_core.TIER_MEANINGS) - {"regression"}
            if tier in covered - set(_core.GATE_UNCOVERED_TIERS):
                argv[2] = tier
    return argv if start_dir else None


_SUITE_ARGV_BY_STACK = {"python": _python_suite_argv}


def sibling_client_argv(stack, command, agent=None, *, release=None, cycle=None,
                        hermetic=False):
    """§S1's DISPATCH — the invocation of `stack`'s OWN client that runs what
    `command` declares, or None when this declaration cannot be dispatched.

    A command that already invokes that client IS the invocation and runs as
    declared. One that spells its suite out is translated by the one rule that
    stack's declarations take (`_SUITE_ARGV_BY_STACK`) — the gate reading the
    declared paths, never a re-implementation of the suite: what runs the tests
    is that stack's client, in its own process, ingesting under its own stack,
    which is §S1's "no client learns another language's tests" enforced by
    construction.

    The gate's `--agent` rides last so the dispatched run is attributed to the
    gate that asked for it; a client handed the flag twice takes the last,
    which is this one.

    §S1 — a gate given `--release` passes it on the same way, and only then,
    so a release's gate is filed under the release whole.

    A gate given `--cycle` passes it on the same way, and only then: the
    dispatched client runs as its own process, after the gate's own bracket
    removed the identity it bound, so without the flag its run would carry no
    cycle, and be refused while that cycle is active."""
    try:
        tokens = shlex.split(command or "")
    except ValueError:
        return None
    if not tokens:
        return None
    if any(os.path.basename(token) == sibling_client(stack) for token in tokens):
        argv = list(tokens)
    else:
        builder = _SUITE_ARGV_BY_STACK.get(stack)
        argv = builder(tokens) if builder else None
    if argv and agent:
        argv += ["--agent", agent]
    if argv and release:
        argv += ["--release", release]
    if argv and cycle is not None:
        argv += ["--cycle", str(cycle)]
    if argv and hermetic:
        argv += [_core.HERMETIC_FLAG]
    return argv


# One declared suite of a project: the target, the stack that owns it, the tier
# it names (None when it names none of the vocabulary — `test:client` is a
# declared target and not a tier), the command it was declared with, and
# whether the GATE covers it. `framework` is the runner a suite declares, set
# only by a stack whose suites name one (None: the stack's whole-suite run).
GateSuite = collections.namedtuple(
    "GateSuite",
    ("target", "stack", "tier", "command", "gated", "excluded", "framework"),
    defaults=(None,))

GATE_SUITE_FAILED_CODE = "gate-suite-failed"
GATE_SUITE_UNREPORTED_CODE = "gate-suite-unreported"
GATE_SUITE_UNDISPATCHABLE_CODE = "gate-suite-undispatchable"
# AC3 — a suite whose RUNNER is not there: the run never happened, so it has no
# exit code and no envelope of its own, and the gate NAMES it instead of dying
# with it.
GATE_SUITE_UNRUNNABLE_CODE = "gate-suite-unrunnable"

# The OSError shapes a PROCESS LAUNCH raises, and the ONLY ones AC3's "the
# runner is not there" produces: `Popen` re-raises the child's failed `exec` as
# one of these three, and a run that never started is the whole content of
# `gate-suite-unrunnable`.
#
# It is a closed list rather than a bare `OSError` because `OSError` is not the
# spawn's alone. `urllib.error.URLError` is an `OSError` SUBCLASS, and so is
# `TimeoutError`: a board that goes unreachable during a run's INGEST raises
# one of those out of the run body, LONG after the suite has run to completion.
# Reading that as "could NOT be run" would have the gate tell a reader a suite
# that ran and passed never ran at all — the one misreport a gate must not
# make, because a reader cannot tell it from a real one.
SPAWN_FAILURES = (FileNotFoundError, NotADirectoryError, PermissionError)


def declared_target_tier(surface, target):
    """The `<tier>` slot's value in a declared target's NAME, or None when the
    name does not fit this stack's template at all.

    It is not necessarily a TIER: `test:client` fits `test:<tier>` and names no
    tier of the vocabulary, which is why every caller checks the answer against
    `TIER_MEANINGS` rather than assuming it.

    A labelled surface's slot holds `<tier>/<label>`, and its tier is the
    part before the first `/`."""
    head, _, tail = surface.target.partition("<tier>")
    if not target.startswith(head) or not target.endswith(tail):
        return None
    slot = target[len(head):len(target) - len(tail) if tail else None]
    return slot.partition("/")[0] if surface.labelled else slot


def template_declared_suites(args, surface):
    """The DEFAULT enumeration, for a stack whose declarable target NAMES are
    the tier vocabulary itself (`<tier>` for a maven / nextest profile,
    `junit-<tier>` for a native make target): every tier whose target this
    surface can READ.

    It is CR-CRU-111's own lookup asked six times instead of once — the same
    parse, without the single-name filter — so enumeration and lookup cannot
    disagree about what a project declared. Such a target carries no command,
    so it names no stack and belongs to the client reading it."""
    return tuple((_core.declared_target_name(surface, tier), None)
                 for tier in _core.TIER_MEANINGS
                 if surface.read(args, _core.declared_target_name(surface, tier)))


def declared_gate_suites(args, surface, stack):
    """§S1/§S2 — the SUITES this project declares: every declared target, the
    stack that owns it, and whether the gate covers it.

    EMPTY when this stack's surface cannot enumerate a project's declaration
    (`suites=None`) or the project declares nothing; the gate then keeps its
    own single-runner regression, which is the one suite such a project has
    (§S2: "where a project declares one suite, behaviour is unchanged").

    `regression` is never a MEMBER: §S2 makes it the UNION of the declared
    targets, and a union is not an element of itself."""
    reader = surface.suites
    if reader is None:
        return ()
    suites = []
    for target, command, *framework in reader(args, surface) or ():
        named = declared_target_tier(surface, target)
        tier = named if named in _core.TIER_MEANINGS else None
        if tier == "regression":
            continue
        excluded = _core.GATE_UNCOVERED_TIERS.get(tier) if tier is not None else None
        suites.append(GateSuite(target=target, tier=tier, command=command,
                                stack=declaring_stack(command) or stack,
                                gated=excluded is None, excluded=excluded,
                                framework=(framework or [None])[0]))
    return tuple(suites)


def _captured_suite_run(call):
    """Run one suite in THIS process and take the envelope it emits, as
    `(exit code, stdout, error)`.

    The gate puts exactly ONE document on stdout (CR-CRU-058 §S1) and it is now
    composing N runs, so a locally-run suite's own envelope is READ here
    instead of printed. Nothing else about the run changes: it ingests,
    narrates on stderr and returns its exit code exactly as a standalone run
    does — only the destination of the document it emits differs.

    AC3, the LOCAL half of the guard: a runner that is not there raises out of
    the client's own run body (`bun-crucible.py`'s `Popen`), and a gate that
    lets that propagate reports NOTHING — no envelope, no verdict, and not a
    word about the suites it could have run. The `OSError` is caught and
    handed back so the gate can name the suite and the reason; there is then no
    exit code and no document, which is what `code=None` says.

    The catch stays WIDE and the reading is narrow. It has to stay wide: an
    error the gate does not catch here kills the composition, which is the very
    defect AC3 exists to close. But `call()` is a whole run — spawn, collect,
    ingest — so an `OSError` out of it is not evidence the suite failed to
    START; the board going unreachable at the ingest raises one too. Deciding
    WHICH failure this was belongs to `_run_outcome`, once, for this path and
    the dispatched one alike (`SPAWN_FAILURES`)."""
    buffer = io.StringIO()
    try:
        with contextlib.redirect_stdout(buffer):
            code = call()
    except OSError as error:
        return None, buffer.getvalue(), error
    return code, buffer.getvalue(), None


def _suite_envelope(stdout_text):
    """The AXI envelope a suite's run put on stdout — the LAST decodable
    document, because a DISPATCHED client's stdout carries whatever its own
    children printed before it."""
    for match in reversed(list(re.finditer(r"(?m)^axi:", stdout_text or ""))):
        decoded = _core._decode_axi_snapshot(stdout_text[match.start():])
        axi = decoded.get("axi") if isinstance(decoded, dict) else None
        if isinstance(axi, dict):
            return axi
    return None


# Everything a run's own envelope counts, `files` INCLUDED. CR-CRU-051 §S2
# carries that count "so a suite that silently shrinks is visible in the gate
# output itself", which is this CR's own thesis — a composition that dropped it
# would hide precisely what the gate exists to show (AC4).
SUITE_COUNT_KEYS = ("passed", "failed", "pending", "total", "files")


def _suite_counts(envelope):
    """The run counts a suite's own envelope reports, or None when it reported
    none — a suite that never said what it ran is not a suite the gate can
    claim it covered."""
    run = (envelope or {}).get("run")
    if not isinstance(run, dict):
        return None
    counts = {key: run[key] for key in SUITE_COUNT_KEYS
              if isinstance(run.get(key), int)}
    return counts or None


def _gate_suite_warning(code, suite, detail):
    return {"code": code,
            "detail": f"declared suite `{suite.target}` ({suite.stack}) {detail}"}


def whole_suite_label(stack):
    """§S2 rule 1 — what the invoking stack's own regression IS, named once so
    the `suites[]` row that points at it and the warning that reports it read
    alike."""
    return f"the whole {stack} suite this gate ran"


def _whole_suite_warning(code, stack, covered, detail):
    """The same finding, for the run that is no declared suite but COVERS them:
    §S2 rule 3 makes an own-stack declared target a subset of the whole-suite
    run, so that run's outcome is reported against every declared target it
    covered — which is how AC2's `warnings[]` still NAMES the suite whose
    caller has somewhere to look."""
    covers = (" covering " + ", ".join(f"`{target}`" for target in covered)
              if covered else "")
    return {"code": code,
            "detail": f"{whole_suite_label(stack)}{covers} {detail}"}


def whole_suite_unreported_warnings(stack, response):
    """The gate's finding on its ONE whole-suite run when that run was not
    filed, for a gate that composes no declared suites and so emits that
    run's own envelope: `[]` when the ingest `response` is `ok` and carries
    the run's counts, else one `gate-suite-unreported` warning, worded as the
    composed gate words it (`_run_outcome`), so the gate is not green and
    says it cannot state what it covered."""
    response = response if isinstance(response, dict) else {}
    counts = _suite_counts(response)
    if response.get("ok") and counts is not None:
        return []
    error = response.get("error")
    cause = f": {error}" if error else ""
    return [_whole_suite_warning(
        GATE_SUITE_UNREPORTED_CODE, stack, (),
        f"RAN, and was not filed, so the gate cannot say what it "
        f"covered{cause}")]


def _run_outcome(code, counts, error):
    """What the gate has to SAY about ONE run it made: `(ok, warning code,
    warning detail)`, the detail None for a run that simply passed.

    One reading for the whole-suite run and for a dispatched suite, so the two
    cannot report the same condition differently.

    A raised error is CLASSIFIED and never taken at face value. Only a
    `SPAWN_FAILURES` shape means the run never happened; every other `OSError`
    that reaches here — an unreachable board during the INGEST above all — was
    raised by a suite that HAD already run, and it is reported as the thing it
    actually is: a run with no counts to show for it."""
    if isinstance(error, SPAWN_FAILURES):
        return False, GATE_SUITE_UNRUNNABLE_CODE, f"could NOT be run: {error}"
    if error is not None:
        return False, GATE_SUITE_UNREPORTED_CODE, (
            f"RAN, and then failed before it could report what it ran, so the "
            f"gate cannot say what it covered: {error}")
    if counts is None:
        return False, GATE_SUITE_UNREPORTED_CODE, (
            f"reported no run counts (exit {code}), so the gate cannot say "
            f"what it covered")
    if counts.get("failed") or code != 0:
        return False, GATE_SUITE_FAILED_CODE, (
            f"FAILED: {counts.get('failed', 0)} of {counts.get('total', 0)} "
            f"test(s) failed (exit {code})")
    return True, None, None


def _adopt_suite_warnings(gate_warnings, envelope):
    """A run's own findings are the gate's: the document they rode on is not
    printed any more, so they ride this one. The warning of silence is
    the gate's own: it counts the silence before the gate, once."""
    for warning in (envelope or {}).get("warnings") or []:
        if isinstance(warning, dict) and warning not in gate_warnings \
                and warning.get("code") != _core._CALLER.SILENCE_WARNING_CODE:
            gate_warnings.append(warning)


def run_gate_suites(suites, *, stack, verb, whole_suite, dispatch, context,
                    crucible_url, warnings=(), named=None, run_suite=None,
                    whole_framework=None, whole_script=None, covered_by=None,
                    alone=False):
    """§S2 — the ADDITIVE composition: this stack's OWN whole-suite regression,
    plus one dispatched run for every declared suite another stack owns, in ONE
    envelope naming them all.

    Three rules, and only the second adds a run to a project that already had a
    gate:

    1. the invoking stack's whole-suite regression runs (`whole_suite`)
       unless rule 4 skips it, and runs unchanged — same argv, same
       `regression` tier, same `run` block INCLUDING `files`. It is the gate's
       union BASE, so the union is never smaller than what the gate covered
       before this CR (AC4);
    2. a declared suite owned by ANOTHER stack is ADDED — one dispatched run
       each, run and ingested by that stack's own client, under its own stack;
    3. a declared target owned by THIS stack is NOT re-run. The whole-suite run
       already collected it — there is no discovery exclusion (AC6/§S3), so an
       own-stack target is a SUBSET of a run that has already happened — and
       its `suites[]` row records which run covered it rather than running it
       twice.

    Each row's counts are attributed to the suite that produced them (AC1),
    never pooled into one total. A run that FAILED, that could not be RUN at
    all, that could not be dispatched, or that reported no counts makes the
    gate NOT ok and is NAMED in `warnings[]`: "a gate that ran a subset reports
    as a gate that ran a subset".

    `named` scopes the gate to those declared targets (`--suites`): only they
    run. Naming an own-stack target runs the whole-suite run, which covers
    every own-stack target, so all of them are recorded; naming only
    dispatched targets skips it. Excluded targets are not listed.

    A fourth rule: an own-stack suite whose `framework` is not
    `whole_framework` (the whole-suite run's) is not collected by that run, so
    it runs in this process through `run_suite(suite)`, as a suite of its own.
    When the project declares at least one own-stack suite and every one of
    them, excluded ones included, is such a suite, the whole-suite run is
    skipped, and the envelope says so. When `whole_script` names the script
    the whole-suite run is, that run is never skipped, only that script's
    suite is covered by it, and every other own-stack suite is `run_suite`'s.

    `covered_by`, when given, is `(suite) -> text`: what a rule-3 row's
    `coveredBy` says, for a stack whose whole-suite run does not run a
    declared target the way that target declares it. Unset, the row names
    the whole-suite run (`whole_suite_label`).

    `alone` (a gate scoped by its change) runs every named own-stack suite
    through `run_suite`, on its own, in place of rule 3's whole-suite run."""
    rows, gate_warnings = [], list(warnings)
    ok, worst = True, 0
    scope = _core.GATE_SCOPE_FULL if named is None else _core.GATE_SCOPE_SCOPED

    def own_run(suite):
        if run_suite is None or suite.stack != stack:
            return False
        if alone:
            return True
        if whole_script is not None:
            return suite.target != whole_script
        return (suite.framework is not None
                and suite.framework != whole_framework)

    own = [suite for suite in suites if suite.stack == stack]
    run_whole = whole_script is not None or not (
        own and all(own_run(suite) for suite in own))
    extra = {} if run_whole or alone else {"wholeSuite": (
        f"the whole {stack} suite was skipped: every declared {stack} suite "
        f"runs under a framework of its own")}
    if named is not None:
        run_whole = any(suite.gated and suite.stack == stack
                        and not own_run(suite)
                        and suite.target in named for suite in suites)
        suites = tuple(suite for suite in suites if suite.gated and (
            suite.target in named or (run_whole and suite.stack == stack
                                      and not own_run(suite))))
    # What each gated suite did, in declaration order, for the outcome
    # milestone: its target, outcome, counts and the events its run filed.
    results = []

    # Rule 1, and FIRST: every own-stack declared target is reported against
    # this run, so its outcome has to be known before they are named.
    covered = tuple(suite.target for suite in suites
                    if suite.gated and suite.stack == stack
                    and not own_run(suite))
    totals = {"passed": 0, "failed": 0, "pending": 0, "total": 0}
    whole_counts, whole_outcome, whole_events = None, None, []
    # What each run's envelope stated, in run order: its coverage and tier.
    runs = _core._SCOPE.GateRuns()
    if run_whole:
        _core._LINT.gate_log_stage(whole_suite_label(stack), *covered)
        code, out, error = _captured_suite_run(whole_suite)
        envelope = _suite_envelope(out)
        runs.ran(whole_suite_label(stack), stack, envelope, whole=True)
        whole_counts = _suite_counts(envelope)
        _adopt_suite_warnings(gate_warnings, envelope)
        totals.update(whole_counts or {})
        whole_ok, warning_code, detail = _run_outcome(code, whole_counts,
                                                      error)
        if not whole_ok:
            gate_warnings.append(
                _whole_suite_warning(warning_code, stack, covered, detail))
            ok, worst = False, worst or (code or 0)
        whole_outcome = _core.GATE_OUTCOME_PASS if whole_ok else _core.GATE_OUTCOME_FAIL
        whole_events = _core.filed_run_events()
    events = list(whole_events)
    if run_whole and not covered:
        # The whole-suite run covered no declared target, and it still ran:
        # it is represented under the stack's own whole-suite label.
        results.append(_gate_suite_result(whole_suite_label(stack),
                                          whole_outcome, whole_counts,
                                          whole_events))

    for suite in suites:
        row = runs.row(suite)
        if not suite.gated:
            # §S1 — declared and OUT, with the reason, so an omission by
            # silence cannot pass for a decision.
            row["excluded"] = suite.excluded
            rows.append(row)
            continue
        if suite.stack == stack and not own_run(suite):
            # Rule 3 — covered by the run that already happened, and SAYING so
            # rather than collecting the same files a second time. The counts
            # are that run's, and they are NOT added to the union again.
            row["coveredBy"] = (covered_by(suite) if covered_by is not None
                                else whole_suite_label(stack))
            row.update(whole_counts or {})
            runs.covered(row)
            row["outcome"] = whole_outcome
            rows.append(row)
            results.append(_gate_suite_result(suite.target, whole_outcome,
                                              whole_counts, whole_events))
            continue
        row["client"] = sibling_client(suite.stack)
        runner = run_suite if own_run(suite) else None
        argv, cwd = ((None, None) if runner is not None or not dispatch
                     else dispatch(suite))
        filed_before = len(_core.filed_run_events())
        _core._LINT.gate_log_stage(suite.target)
        if runner is not None:
            # Rule 4 — run here, captured as the whole-suite run is.
            code, out, error = _captured_suite_run(
                functools.partial(runner, suite))
        elif not argv:
            row["outcome"] = _core.GATE_OUTCOME_FAIL
            rows.append(row)
            results.append(_gate_suite_result(suite.target, _core.GATE_OUTCOME_FAIL,
                                              None, []))
            gate_warnings.append(_gate_suite_warning(
                GATE_SUITE_UNDISPATCHABLE_CODE, suite,
                f"declares no invocation this gate can dispatch to "
                f"{sibling_client(suite.stack)}, so it did NOT run"))
            ok, worst = False, worst or 1
            continue
        else:
            print(f"[crucible] {verb}: dispatching `{suite.target}` to "
                  f"{' '.join(argv)}  (cwd={cwd})", file=sys.stderr)
            try:
                result = subprocess.run(argv, cwd=cwd, capture_output=True,
                                        text=True)
            except OSError as spawn_error:
                # AC3, the DISPATCHED half of the guard: a declared command
                # whose first token is not there would otherwise kill the gate
                # mid-composition, taking the suites that DID run with it.
                code, out, error = None, "", spawn_error
            else:
                sys.stderr.write(result.stderr or "")
                code, out, error = result.returncode, result.stdout or "", None
        envelope = _suite_envelope(out)
        runs.ran(suite.target, suite.stack, envelope, row)
        counts = _suite_counts(envelope)
        if counts:
            row.update(counts)
            for key, value in counts.items():
                totals[key] = totals.get(key, 0) + value
        _adopt_suite_warnings(gate_warnings, envelope)
        suite_ok, warning_code, detail = _run_outcome(code, counts, error)
        suite_outcome = _core.GATE_OUTCOME_PASS if suite_ok else _core.GATE_OUTCOME_FAIL
        row["outcome"] = suite_outcome
        rows.append(row)
        suite_events = (_core.filed_run_events()[filed_before:] if runner is not None
                        else _envelope_events(envelope))
        events.extend(suite_events)
        results.append(_gate_suite_result(suite.target, suite_outcome,
                                          counts, suite_events))
        if not suite_ok:
            gate_warnings.append(
                _gate_suite_warning(warning_code, suite, detail))
            ok = False
        worst = worst or (code or 0)
    _core.remember_gate_suite_results(results)
    # The cycle the board answered this process's last filed run with.
    echoed = _core.echoed_cycle_id({"context": _core._filed_runs[-1]} if _core._filed_runs else None)
    if echoed is not _core.AXI_UNSET:
        context = {**context, "cycleId": echoed}
    _core.emit_axi(verb, ok,
                   {"run": totals, "suites": rows, "events": events, "scope": scope,
                    **extra, **runs.fields(scope == _core.GATE_SCOPE_FULL),
                    "help": _core.run_help(verb, ok, totals["failed"], crucible_url)},
                   context, gate_warnings,
                   f"{verb}: ok={ok} suites={len(rows)} passed={totals['passed']} "
                   f"failed={totals['failed']} total={totals['total']}")
    return 0 if ok else (worst or 1)


def _envelope_events(envelope):
    """The event ids a suite's own envelope says its run filed, `[]` when it
    states none."""
    events = (envelope or {}).get("events")
    if not isinstance(events, list):
        return []
    return [event for event in events
            if isinstance(event, (int, str)) and not isinstance(event, bool)]


def _gate_suite_result(target, outcome, counts, events):
    """One gated suite's result as the composition saw it: its target, its
    outcome, its passed/failed counts (None when the run reported none) and
    the events its run filed, through which its failing tests are read."""
    if counts is not None:
        counts = {"passed": int(counts.get("passed") or 0),
                  "failed": int(counts.get("failed") or 0)}
    return {"target": target, "outcome": outcome, "counts": counts,
            "events": list(events)}


# The health answer that says a board records a gate's scope and suites: its
# `milestones.gate` names both.
GATE_RECORD_CAPABILITY = ("scope", "suites")
FULL_GATE_HELP = "or run the full gate: pre-merge-gate without --suites"


def scoped_gate_targets(args):
    """The targets `--suites` names, in the order given, or None for a full
    gate."""
    raw = getattr(args, "suites", None)
    return None if raw is None else tuple(raw.split(","))


def _backticked(targets):
    return ", ".join(f"`{target}`" for target in targets)


def _refuse_a_scoped_release(args, flag, purpose):
    """Refuse a gate scoped by `flag` (`--suites` or `--scope`) beside
    `--release`: a release gate runs in full. `purpose` is what the gate is
    for without `--release`."""
    if getattr(args, "release", None):
        raise _core.ScopedGateRefused(
            f"{flag} is refused beside --release: a release gate runs in "
            f"full; refused before anything ran",
            [f"drop {flag} to gate the release in full",
             f"or drop --release to {purpose}"])


def _refuse_a_board_that_records_no_scope(get, full_gate_help):
    """Refuse a scoped gate on a board whose `/api/health` could not be
    read, or does not state that it records a gate's scope and suites, so
    that a scoped gate is never recorded as a full one."""
    health = get("/api/health")
    if isinstance(health, dict) and health.get("ok") is False:
        raise _core.ScopedGateRefused(
            f"the board's /api/health could not be read "
            f"({health.get('error') or 'no error was given'}), so nothing "
            f"shows that it records a gate's scope and suites; refused before "
            f"anything ran",
            ["check that the board is reachable and answers /api/health, "
             "then re-run", full_gate_help])
    milestones = health.get("milestones") if isinstance(health, dict) else None
    recorded = milestones.get("gate") if isinstance(milestones, dict) else None
    if not (isinstance(recorded, list)
            and all(field in recorded for field in GATE_RECORD_CAPABILITY)):
        raise _core.ScopedGateRefused(
            "the board does not state that it records a gate's scope and "
            "suites (its /api/health names no milestones.gate with both), so "
            "a scoped gate would be recorded as a full one; refused before "
            "anything ran",
            ["upgrade the board to one whose /api/health states "
             "milestones.gate, then re-run", full_gate_help])


def _scoped_project_dir(args, project_dir):
    """The directory a change is measured in: the client's resolved project
    directory (`project_dir`, a zero-argument callable), else the bound one,
    the one asked for, or the working directory."""
    if project_dir is not None:
        return project_dir()
    return (_core._PROJECT_DIR or getattr(args, "project_dir", None)
            or os.getcwd())


def refuse_unrunnable_scoped_gate(args, *, surface, stack, get, project_key,
                                  project_dir=None, graph=None, upstream=False):
    """The first act of every client's `pre-merge-gate`: a gate scoped to
    named suites (`--suites`) that cannot run as asked raises
    `ScopedGateRefused`, before the unattributed-run refusal and before the
    gate's first step, so it runs nothing and files nothing. A gate without
    `--suites` is not checked.

    Refused, each naming its cause: a project that declares no suites (a
    surface that cannot enumerate a declaration declares none, so that client
    refuses every `--suites`); a list with an empty, padded or repeated item;
    `--suites` beside `--release`; a target the project does not declare, or
    declares excluded; a board whose health could not be read, or does not
    state that it records a gate's scope and suites; and a gate no cycle resolves for (no `--cycle`,
    and the agent bound to none). `project_key` is a zero-argument callable,
    asked only once the board has to be.

    First of all, the gate's scope is settled (`resolve_gate_scope`): a
    `--scope` gate is refused here too when it cannot scope, and its answer,
    or a full gate's `wouldScope`, is kept for its envelope and milestone.
    A `--scope` gate is refused, as a `--suites` one is, beside `--release`
    and on a board that does not state that it records a gate's scope.
    `project_dir` is a zero-argument callable answering the client's
    resolved project directory, the one the change is measured in; `graph`
    the stack's dependency graph reader, for a stack that reports one, and
    `upstream` whether its narrowed run builds the units they depend on."""
    scope_asked = bool(getattr(args, "scope", False))
    if scope_asked:
        _refuse_a_scoped_release(
            args, _core._SCOPE.GATE_SCOPE_FLAG, "scope a cycle's gate by its change")
    board_help = f"or run the full gate: pre-merge-gate without {_core._SCOPE.GATE_SCOPE_FLAG}"
    _core._SCOPE.resolve_gate_scope(
        args, declared=lambda: declared_gate_suites(args, surface, stack),
        project_dir=_scoped_project_dir(args, project_dir), graph=graph,
        stack=stack, upstream=upstream,
        board_check=lambda: _refuse_a_board_that_records_no_scope(get, board_help))
    targets = scoped_gate_targets(args)
    if targets is None:
        return
    suites = declared_gate_suites(args, surface, stack)
    if not suites:
        raise _core.ScopedGateRefused(
            "this project declares no suites this client can enumerate, so a "
            "gate scoped with --suites has nothing to name; refused before "
            "anything ran",
            ["run the full gate: pre-merge-gate without --suites",
             f"declare the project's suites \u2014 "
             f"{_core.declared_tier_surface_line(surface, 'unit')}"
             if surface.suites is not None else
             "this client's declaration is its invocation, which names no "
             "suite to scope to"])
    gated = tuple(suite.target for suite in suites if suite.gated)
    excluded = {suite.target for suite in suites if not suite.gated}
    name_help = (f"name one or more of the declared gated targets: "
                 f"{_backticked(gated)} \u2014 comma-separated, no spaces")
    if any(not item.strip() for item in targets):
        raise _core.ScopedGateRefused(
            "--suites has an empty item; refused before anything ran",
            [name_help, FULL_GATE_HELP])
    padded = [item for item in targets if item != item.strip()]
    if padded:
        raise _core.ScopedGateRefused(
            f"--suites has an item padded with whitespace "
            f"({', '.join(repr(item) for item in padded)}); refused before "
            f"anything ran",
            [name_help, FULL_GATE_HELP])
    repeated = sorted({item for item in targets if targets.count(item) > 1})
    if repeated:
        raise _core.ScopedGateRefused(
            f"--suites repeats {_backticked(repeated)}: name each suite once; "
            f"refused before anything ran",
            [name_help, FULL_GATE_HELP])
    _refuse_a_scoped_release(
        args, "--suites", "re-run named suites of a cycle's gate")
    for item in targets:
        if item in excluded:
            raise _core.ScopedGateRefused(
                f"the project declares `{item}` excluded from the gate, so a "
                f"gate cannot be scoped to it; refused before anything ran",
                [name_help, FULL_GATE_HELP])
        if item not in gated:
            raise _core.ScopedGateRefused(
                f"the project does not declare `{item}`, so a gate cannot be "
                f"scoped to it; refused before anything ran",
                [name_help, FULL_GATE_HELP])
    _refuse_a_board_that_records_no_scope(get, FULL_GATE_HELP)
    if getattr(args, "cycle", None) is not None:
        return
    agent_id = getattr(args, "agent", None)
    bound = None
    if agent_id:
        _known, bound = _core._bound_cycle_id(
            get(f"/api/v2/agents?project={project_key()}"), agent_id)
    if bound is None:
        raise _core.ScopedGateRefused(
            "no cycle resolves for this gate: no --cycle was given and the "
            "agent is bound to none, so its scoped result belongs to no CR; "
            "refused before anything ran",
            ["re-run with --cycle <id> naming the cycle this gate belongs to",
             "or register the agent bound to that cycle first "
             "(register --agent <agentId> --cycle <id>), then re-run"])


# ── the `scope` verb: what a `--scope` gate would select, with nothing run ──

SCOPE_VERB = "scope"

#: The ONE `scope` help text, so every client documents the verb identically.
SCOPE_VERB_HELP = (
    "Answer what pre-merge-gate --scope would select for the current change, "
    "running nothing: no test, lint, check or unit-check runs, and nothing is "
    "filed or sent to the board, so no --agent and no cycle are needed. It "
    "reads the same [gate.scope] table and dependency graph the gate reads, "
    "measures the change the same way (the map's `base`, the working tree "
    "and untracked files), and states the gate's own `scopeSelection`. "
    "Reading the dependency graph and the stack's own test listing is "
    "reading, not running: on rust and go it may compile to list tests, and "
    "on maven it reads the reactor. Maven decides whether a narrowed suite "
    "runs whole only by running it, so its answer states no `ranWhole` and "
    "warns `ran-whole-undecided` once for each suite it narrows. "
    "Refused, with the gate's own error and help, wherever a --scope gate is "
    "refused before it runs: no table (on a stack whose build knows no "
    "dependency graph), an invalid table, a map naming a suite the project "
    "cannot run, an unreadable graph.")


def add_scope_verb(sub, func, *, parents=(), add_args=()):
    """Register the ONE `scope` subparser on `sub`: `func` is the client's
    own delegator, `add_args` its project-dir convention. No `--agent` and
    no cycle: the verb files nothing."""
    p = sub.add_parser(SCOPE_VERB, parents=list(parents), help=SCOPE_VERB_HELP,
                       description=SCOPE_VERB_HELP)
    for adder in add_args:
        adder(p)
    p.set_defaults(func=func)
    return p


#: The warning code a `scope` answer carries for each suite it narrows on a
#: stack that decides whether a narrowed suite runs whole only by running it.
RAN_WHOLE_UNDECIDED = "ran-whole-undecided"


def answer_gate_scope(args, *, surface, stack, project_key_fn, project_dir=None,
                      graph=None, upstream=False, ran_whole=None,
                      undecided_by=None):
    """The `scope` verb's body: the `scopeSelection` a `--scope` gate over
    the current change would state, through the gate's own path
    (`asked_gate_scope_statement`), with the arguments the client's
    `pre-merge-gate` hands `refuse_unrunnable_scoped_gate`. A refusal
    escapes as the gate's own (`ScopedGateRefused`, `DeclarationRefused`),
    for `run_verb` to write. Runs no test and sends the board nothing.
    `project_key_fn(args)` is the client's `.env` key resolver, read only
    for the envelope's context. Returns the exit code.

    Each suite the change narrows is then decided as the gate decides it:
    `ran_whole(suite, units)`, the client's own listing check, answers why
    the declared `suite`, narrowed to the `units` the change placed, runs
    whole, or None when it runs narrowed; the answer states each why under
    `ranWhole`. A stack that decides that only by running the suite names
    itself as `undecided_by`: the answer states no `ranWhole` and warns,
    once per narrowed suite, that it is undecided."""
    scope = _core._SCOPE
    read = {}

    def declared():
        if "suites" not in read:
            read["suites"] = declared_gate_suites(args, surface, stack)
        return read["suites"]

    statement, narrowed = scope.asked_gate_scope_statement(
        declared=declared,
        project_dir=_scoped_project_dir(args, project_dir), graph=graph,
        stack=stack, upstream=upstream)
    warnings = []
    for target, units in narrowed.items():
        if not units:
            continue
        if undecided_by is not None:
            warnings.append({
                "code": RAN_WHOLE_UNDECIDED,
                "detail": (f"the suite `{target}` is narrowed to "
                           f"{', '.join(units)}; {undecided_by} decides whether "
                           f"a narrowed suite runs whole only by running it, "
                           f"so this answer states no "
                           f"{scope.GATE_SCOPE_RAN_WHOLE_FIELD} for it")})
            continue
        if ran_whole is None:
            continue
        suite = next(suite for suite in declared() if suite.target == target)
        why = ran_whole(suite, units)
        if why is not None:
            statement.setdefault(scope.GATE_SCOPE_RAN_WHOLE_FIELD, {})[target] = why
    _core.emit_axi(
        SCOPE_VERB, True,
        {scope.GATE_SCOPE_SELECTION_FIELD: statement,
         "help": [f"run the selection: pre-merge-gate "
                  f"{scope.GATE_SCOPE_FLAG} --agent <agentId>"]},
        _core._hard_stop_context(args, project_key_fn), warnings)
    return 0
