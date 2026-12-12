"""The `lint` verb the client fleet shares: a project's declared linter (or its
stack's default) run in the project, and its output filed on the board's
compile route as a lint record.

The declaration is a `[lint]` table of `crucible.toml`, read through the one
configuration walk the core reads `[gate]` by: the project's own file first,
then the install's, the first file that parses winning. Its fields:

- `command`, a non-empty list of non-empty strings, required;
- `format`, the board's decoder for the output, optional;
- `name`, the linter's name, optional.

A malformed table is refused, naming its file, before anything runs. A
declared `command` replaces the stack's default (`lint_default`); with neither
the run is skipped (`skipped: not-declared`), never refused.

The marker -- the `lint` value posted, and the envelope's `linter` -- is the
declared `name`, else the declared `format`, else the basename of the
command's first word.

The command runs in the run directory the client names (the project dir, or
bun's package dir). A first word holding no `/` is looked up on PATH; one
holding a `/` is resolved against the run directory. A command that is not
found is refused, naming it, and nothing is posted. stdout and stderr are
captured as one ordered stream, in text mode, and posted whole, a clean run
that printed nothing included. The linter's exit is the verdict, whether or
not the board took the post.

The clients' `runs` and `run` read a lint record back through `lint_brief`,
`lint_run_row` and `compile_run_line`: it stays `kind: "compile"`, carries
`lint`, and its line names `lint` and the tool, never `compile`.

Every client's `pre-merge-gate` help names its gate's stages through
`gate_stages_help`, the one stage list, in run order, built here beside the
gate's lint and unit-check stages.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, under a name derived from its own, and
re-exports every name it defines, so a client reaches `_axi().cmd_lint`. Every
core name used here is read through `_core`, a live view of the core's
namespace bound at load time.

It imports only the standard library.
"""

import contextlib
import os
import shutil
import subprocess
import sys
import threading
import typing

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run.
_core: typing.Any = None

LINT_VERB = "lint"
LINT_TABLE = "lint"

#: The envelope's `skipped` value when nothing is declared and the stack has
#: no default.
LINT_SKIPPED_NOT_DECLARED = "not-declared"

#: The envelope's `declared` value of a stack default.
LINT_DECLARED_DEFAULT = "default"

LINT_VERB_HELP = (
    "Run the project's linter -- the `[lint]` table of its crucible.toml, else "
    "the stack's default -- and, with --agent, file its output on the board "
    "as a lint record. The linter's exit is the verdict; nothing declared is "
    "a skip.")

_AGENT_HELP = ("Agent id to file the lint result under. Without it the "
               "linter runs and nothing is posted.")


class LintRefused(ValueError):
    """A lint run refused before its linter ran: a malformed `[lint]` table,
    or a command that is not found. The message names the file or the
    command."""


def add_lint_verb(sub, func, add_args=()):
    """Register `lint [--agent ID] [--cycle N]` on a client's subparsers, with
    `add_args` (the client's own project-dir flag) after, so the six clients
    cannot drift into six flag surfaces."""
    parser = sub.add_parser(LINT_VERB, help=LINT_VERB_HELP)
    parser.add_argument("--agent", help=_AGENT_HELP)
    _core.add_filing_cycle_arg(parser)
    for adder in add_args:
        adder(parser)
    parser.set_defaults(func=func)
    return parser


def lint_default(command, fmt, *, env=None, run_dirs=None):
    """A stack's default linter: `command` run with `env` laid under the
    caller's environment (a variable already set is kept), once in each of
    `run_dirs` (the run directory alone when None), formatted as `fmt`."""
    return {"command": list(command), "format": fmt, "env": dict(env or {}),
            "run_dirs": list(run_dirs) if run_dirs else None}


def _field_refusal(path, detail):
    return LintRefused(
        f"{path} declares a [{LINT_TABLE}] table whose {detail} -- write it as "
        f"`command = [\"ruff\", \"check\", \".\"]`, with an optional string "
        f"`format` and `name`")


def resolve_lint_declaration(default=None):
    """`(spec, declared)` -- what `lint` runs, and where it came from:
    `declared:<file>` for a `[lint]` table, `default` for the stack default,
    or `(None, None)` when there is neither. Raises `LintRefused`, naming the
    file, for a malformed table."""
    path, table = _core._read_project_config(LINT_TABLE)
    if not table:
        if default is None:
            return None, None
        return default, LINT_DECLARED_DEFAULT
    command = table.get("command")
    if not isinstance(command, list):
        raise _field_refusal(path, f"`command` is {command!r}, not a list")
    if not command:
        raise _field_refusal(path, "`command` is an empty list")
    if not all(isinstance(word, str) and word for word in command):
        raise _field_refusal(path, f"`command` {command!r} holds an empty or "
                                   f"non-string entry")
    for field in ("format", "name"):
        if field in table and not (isinstance(table[field], str) and table[field]):
            raise _field_refusal(path, f"`{field}` is {table[field]!r}, not a "
                                       f"non-empty string")
    spec = {"command": list(command), "format": table.get("format"),
            "name": table.get("name"), "env": {}, "run_dirs": None}
    return spec, _core.gate_skip_declared_source(path)


def lint_marker(spec):
    """The marker: the declared `name`, else the `format`, else the basename
    of the command's first word."""
    return (spec.get("name") or spec.get("format")
            or os.path.basename(spec["command"][0]))


def resolve_lint_command(word, run_dir, path_variable):
    """The executable `word` names: looked up on `path_variable` when it holds
    no `/`, else resolved against `run_dir`. Raises `LintRefused`, naming it,
    when it is not found."""
    if "/" in word:
        candidate = os.path.normpath(os.path.join(run_dir, word))
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return os.path.abspath(candidate)
        raise LintRefused(f"the lint command {word!r} was not found: no "
                          f"executable at {candidate}")
    found = shutil.which(word, path=path_variable)
    if found is None:
        raise LintRefused(f"the lint command {word!r} was not found on PATH")
    return found


def run_lint_command(spec, run_dir):
    """Run `spec` in each of its run directories (`run_dir` alone when it
    names none), stdout and stderr captured as one ordered stream. Returns
    `(output, exit)`: the outputs joined in order, and the first non-zero
    exit as a shell reports it (a signal's is `128 + <signal>`), or 0."""
    env = os.environ.copy()
    for key, value in spec.get("env", {}).items():
        env.setdefault(key, value)
    dirs = spec.get("run_dirs") or [run_dir]
    executable = resolve_lint_command(spec["command"][0], run_dir, env.get("PATH"))
    outputs, exit_code = [], 0
    for directory in dirs:
        try:
            result = subprocess.run(
                [executable, *spec["command"][1:]], cwd=directory, env=env,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                check=False)
        except OSError as error:
            raise LintRefused(f"the lint command {spec['command'][0]!r} could "
                              f"not be run: {error}") from error
        outputs.append(result.stdout or "")
        if exit_code == 0:
            exit_code = lint_exit_code(result.returncode)
    return "".join(outputs), exit_code


def lint_exit_code(returncode):
    """A linter's exit as the board takes it, by the clients' runner exit
    convention: a signal's kill is `128 + <signal>`, any other is unchanged."""
    return _core.runner_exit_code(returncode)


def _file_lint(ops, project_dir, agent_id, cycle_id, stack, spec, marker,
               output, exit_code):
    """Post one lint run on the compile route. Returns the board's answer."""
    payload = {"projectKey": ops.project_key(project_dir), "agentId": agent_id,
               "errors": output, "lint": marker, "runnerExit": exit_code}
    if spec.get("format"):
        payload["format"] = spec["format"]
    context = _core.cycle_context(_core.run_context(), cycle_id)
    if context:
        payload["context"] = context
    return _core.post_ingest(ops.post, _core.COMPILE_INGEST_PATH, payload,
                             stack=stack) or {}


def _lint_help(ok):
    """The next step: the tests after a clean lint, else lint again."""
    return ["test --agent <agentId>" if ok else f"{LINT_VERB} --agent <agentId>"]


def _emit_lint_refusal(ops, project_dir, agent_id, warnings, refusal):
    error = str(refusal)
    ops.emit(LINT_VERB, False,
             {"error": error,
              "help": [f"correct the [{LINT_TABLE}] declaration or the "
                       f"command this error names, then re-run {LINT_VERB}"]},
             ops.context(project_dir, agent_id=agent_id), warnings,
             f"{LINT_VERB}: ok=False error={error}")
    return 1


def cmd_lint(args, project_dir, ops, *, stack, run_dir=None, default=None):
    """`lint`: the gated-run pre-flight, then the declared linter (or
    `default`) in `run_dir` (the project dir when None), then -- with
    `--agent` -- one post of its output on the compile route.

    The envelope names the `linter`, where it was `declared`, its `exit`, the
    board's `errors` and `lints` counts and the filed `event`, which `events`
    names (null and `[]` when nothing was filed), or `skipped: not-declared`.
    A board that refused the post, or never answered, adds the ingest-failed
    warning; the verdict is the linter's exit either way."""
    agent_id = getattr(args, "agent", None)
    cycle_id = getattr(args, "cycle", None)
    warnings = list(_core.preflight_cycle_warnings(
        ops.get, ops.project_key(project_dir) if agent_id else None, agent_id,
        cycle_id=cycle_id, context=_core.run_context()))
    run_dir = run_dir or project_dir
    try:
        spec, declared = resolve_lint_declaration(default)
        if spec is None:
            ops.emit(LINT_VERB, True,
                     {"skipped": LINT_SKIPPED_NOT_DECLARED,
                      "help": [f"declare the project's linter in a "
                               f"[{LINT_TABLE}] table of its crucible.toml"]},
                     ops.context(project_dir, agent_id=agent_id), warnings,
                     f"{LINT_VERB}: ok=True skipped={LINT_SKIPPED_NOT_DECLARED}")
            return 0
        output, exit_code = run_lint_command(spec, run_dir)
    except LintRefused as refusal:
        return _emit_lint_refusal(ops, project_dir, agent_id, warnings, refusal)
    marker = lint_marker(spec)
    errors = lints = event = None
    echoed = _core.AXI_UNSET
    if agent_id:
        resp = _file_lint(ops, project_dir, agent_id, cycle_id, stack, spec,
                          marker, output, exit_code)
        echoed = _core.echoed_cycle_id(resp)
        if resp.get("ok"):
            errors, lints, event = (resp.get("errors"), resp.get("warnings"),
                                    resp.get("event"))
        else:
            warnings.append(_core.ingest_failed_warning(LINT_VERB, ops.base_url))
    ok = exit_code == 0
    ops.emit(LINT_VERB, ok,
             {"linter": marker, "declared": declared, "exit": exit_code,
              "errors": errors, "lints": lints, "event": event,
              "events": [event] if event else [], "help": _lint_help(ok)},
             ops.context(project_dir, agent_id=agent_id, cycle_id=echoed), warnings,
             f"{LINT_VERB}: ok={ok} linter={marker} exit={exit_code}")
    return 0 if ok else 1


# ── the gate's lint stage ───────────────────────────────────────────────────

LINT_GATE_STAGE = "lint"
LINT_GATE_ABORT = "lint-gate-abort"
LINT_NOT_DECLARED = "lint-not-declared"

_SKIP_LINT_HELP = "Skip the gate's lint stage."

#: What a gate's lint stage that let the gate go on hands to the gate's own
#: envelope: the lint event it filed, and its warnings. Cleared once per verb
#: dispatch, beside the core's record of what the invocation ingested.
_gate_carry = {"events": [], "warnings": []}


def add_skip_lint_arg(parser, *aliases):
    """Register `--skip-lint` (and any older name for it) on a gate."""
    parser.add_argument("--skip-lint", *aliases, dest="skip_lint",
                        action="store_true", help=_SKIP_LINT_HELP)


def forget_gate_lint():
    """Drop what an earlier verb's lint stage carried."""
    _gate_carry["events"].clear()
    _gate_carry["warnings"].clear()


def carry_gate_lint(axi):
    """An envelope with the gate's lint event at the head of its `events` and
    the lint stage's warnings after its own, each at most once. Returns it."""
    events = list(axi.get("events") or [])
    axi["events"] = [e for e in _gate_carry["events"] if e not in events] + events
    axi["warnings"] = axi["warnings"] + [
        w for w in _gate_carry["warnings"] if w not in axi["warnings"]]
    return axi


def gate_lint_stage(args, project_dir, ops, *, stack, agent_id, verb,
                    run_dir=None, default=None, carried_warnings=()):
    """A gate's fail-fast lint stage, run after the gate's refusals and
    pre-flight. Returns None when the gate goes on -- lint passed, was skipped
    by `--skip-lint`, or has nothing declared and no default (warned
    `lint-not-declared`) -- else emits the gate's one envelope, stopped at
    `stage: lint` with an earlier stage's `carried_warnings` and
    `lint-gate-abort`, and returns its exit. A `--release` beside `--cycle`,
    which the board refuses at the run's start, is refused here first by the
    release hard stop: no linter runs and nothing is posted.

    The lint run is filed as `lint` files it; its event joins the gate
    envelope's `events` either way."""
    if getattr(args, "skip_lint", False):
        return None
    release, cycle_id = getattr(args, "release", None), getattr(args, "cycle", None)
    if release and cycle_id is not None:
        refusal = _core.ReleaseRunRefused(release, "a release run takes no --cycle")
        refusal.detail = (f"{verb} refused --release {release} beside --cycle "
                          f"{cycle_id} before its lint stage: a release run takes "
                          f"no cycle, so nothing ran and nothing was posted")
        return _core.emit_release_run_refused_hard_stop(
            verb, refusal, ops.context(project_dir, agent_id=agent_id))
    marker, errors, lints, echoed = None, None, None, _core.AXI_UNSET
    try:
        spec, _declared = resolve_lint_declaration(default)
        if spec is None:
            _gate_carry["warnings"].append({
                "code": LINT_NOT_DECLARED,
                "detail": (f"{verb} skipped its lint stage: nothing is declared "
                           f"in a [{LINT_TABLE}] table and the stack has no "
                           f"default linter")})
            return None
        marker = lint_marker(spec)
        gate_log_stage(LINT_GATE_STAGE)
        output, exit_code = run_lint_command(spec, run_dir or project_dir)
    except LintRefused as refusal:
        return _emit_gate_lint_abort(
            ops, project_dir, agent_id, verb, marker or LINT_VERB, 1,
            {"error": str(refusal)}, carried_warnings, echoed)
    print(f"[crucible] {verb}: lint stage {marker} exit={exit_code}",
          file=sys.stderr)
    if agent_id:
        resp = _file_lint(ops, project_dir, agent_id, cycle_id,
                          stack, spec, marker, output, exit_code)
        echoed = _core.echoed_cycle_id(resp)
        if resp.get("ok"):
            errors, lints = resp.get("errors"), resp.get("warnings")
            if resp.get("event"):
                _gate_carry["events"].append(resp["event"])
        else:
            _gate_carry["warnings"].append(
                _core.ingest_failed_warning(f"{verb} {LINT_VERB}", ops.base_url))
    if exit_code == 0:
        gate_log_note(output)
        return None
    sys.stderr.write(output)
    return _emit_gate_lint_abort(ops, project_dir, agent_id, verb, marker, exit_code,
                                 {"errors": errors, "lints": lints}, carried_warnings,
                                 echoed)


def _emit_gate_lint_abort(ops, project_dir, agent_id, verb, marker, exit_code,
                          fields, carried_warnings, echoed):
    """The gate's one envelope, stopped at its lint stage; its context states
    `echoed`, the cycle the board answered the lint run with."""
    ops.emit(verb, False,
             {"stage": LINT_GATE_STAGE, "exit": exit_code, "linter": marker,
              **fields,
              "help": _core.gate_step_abort_help(
                  verb, f"fix what {marker} reported (or --skip-lint to bypass)")},
             ops.context(project_dir, agent_id=agent_id, cycle_id=echoed),
             [*carried_warnings,
              {"code": LINT_GATE_ABORT,
               "detail": (f"{verb} stopped at its fail-fast lint stage -- "
                          f"{marker} failed; the tests never ran, so this gate "
                          f"says NOTHING about the test suite")}],
             f"{verb}: ok=False exit={exit_code} -- aborted at the lint stage")
    return exit_code or 1


# ── the gate's unit-check stage ─────────────────────────────────────────────
#
# A project's declared check of its unit tiers, run by every gate after its
# lint stage, in the directory lint ran in. The `[unit-check]` table of
# crucible.toml, read by the same configuration walk as `[lint]`:
#
# - `command`, a non-empty list of non-empty strings, required;
# - `name`, the stage's name in the envelope, optional; the basename of the
#   command's first word when absent.
#
# The command runs with the gate process's environment as it is: the client
# adds no variable and loads no hook. Its exit is the verdict; nothing is
# filed on the board.

UNIT_CHECK_TABLE = "unit-check"
UNIT_CHECK_GATE_STAGE = "unit-check"
UNIT_CHECK_GATE_ABORT = "unit-check-gate-abort"
UNIT_CHECK_NOT_DECLARED = "unit-check-not-declared"

_SKIP_UNIT_CHECK_HELP = "Skip the gate's unit-check stage."


def add_skip_unit_check_arg(parser):
    """Register `--skip-unit-check` on a gate."""
    parser.add_argument("--skip-unit-check", dest="skip_unit_check",
                        action="store_true", help=_SKIP_UNIT_CHECK_HELP)


def _unit_check_refusal(path, detail):
    return LintRefused(
        f"{path} declares a [{UNIT_CHECK_TABLE}] table whose {detail} -- write "
        f"it as `command = [\"scripts/unit-check.sh\"]`, with an optional "
        f"string `name`")


def resolve_unit_check_declaration():
    """The declared unit-check as `{"command", "name"}`, or None when no
    `unit-check` key is declared at all. Raises `LintRefused`, naming the
    file and the field, for a malformed table -- an empty table, or a
    `unit-check` key that is not a table, is declared and so refused."""
    path, table = _core._read_project_config(UNIT_CHECK_TABLE, raw=True)
    if table is None:
        return None
    if not isinstance(table, dict):
        raise LintRefused(
            f"in {path}, `{UNIT_CHECK_TABLE}` is {table!r}, not a table "
            f"-- write it as a [{UNIT_CHECK_TABLE}] table with `command = "
            f"[\"scripts/unit-check.sh\"]`, and an optional string `name`")
    command = table.get("command")
    if not isinstance(command, list):
        raise _unit_check_refusal(path, f"`command` is {command!r}, not a list")
    if not command:
        raise _unit_check_refusal(path, "`command` is an empty list")
    if not all(isinstance(word, str) and word for word in command):
        raise _unit_check_refusal(path, f"`command` {command!r} holds an empty "
                                        f"or non-string entry")
    name = table.get("name")
    if "name" in table and not (isinstance(name, str) and name):
        raise _unit_check_refusal(path, f"`name` is {name!r}, not a non-empty "
                                        f"string")
    return {"command": list(command),
            "name": name or os.path.basename(command[0])}


def run_unit_check_command(spec, run_dir):
    """Run the declared command in `run_dir` with this process's environment
    unchanged, stdout and stderr captured as one ordered stream. Returns
    `(output, exit)`, the exit by the clients' runner exit convention."""
    word = spec["command"][0]
    try:
        executable = resolve_lint_command(word, run_dir, os.environ.get("PATH"))
    except LintRefused as refusal:
        raise LintRefused(f"the unit-check command {word!r} was not found "
                          f"-- {refusal}") from refusal
    try:
        result = subprocess.run(
            [executable, *spec["command"][1:]], cwd=run_dir,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            check=False)
    except OSError as error:
        raise LintRefused(f"the unit-check command {word!r} could not be "
                          f"run: {error}") from error
    return result.stdout or "", lint_exit_code(result.returncode)


def _run_unit_check_hermetic(spec, run_dir, project_dir):
    """Run the declared unit-check command inside the hermetic namespace and
    tripwire, returning `(output, exit_code, leaks)`."""
    word = spec["command"][0]
    try:
        executable = resolve_lint_command(word, run_dir, os.environ.get("PATH"))
    except LintRefused as refusal:
        raise LintRefused(f"the unit-check command {word!r} was not found "
                          f"-- {refusal}") from refusal
    cmd = [executable, *spec["command"][1:]]
    with _core.hermetic_wrap(cmd, os.environ, enabled=True,
                             project_dir=project_dir, record=False) as wrapped:
        try:
            result = subprocess.run(
                wrapped.cmd, cwd=run_dir, env=wrapped.env,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                check=False)
        except OSError as error:
            raise LintRefused(f"the unit-check command {word!r} could not be "
                              f"run: {error}") from error
    return result.stdout or "", lint_exit_code(result.returncode), wrapped.leaks


def gate_unit_check_stage(args, project_dir, ops, *, agent_id, verb,
                          run_dir=None, carried_warnings=()):
    """A gate's fail-fast unit-check stage, run right after its lint stage in
    the same `run_dir`. Returns None when the gate goes on -- the command
    exited 0, the stage was skipped by `--skip-unit-check`, or no table is
    declared (warned `unit-check-not-declared`) -- else emits the gate's one
    envelope, stopped at `stage: unit-check` with `unit-check-gate-abort`,
    and returns its exit. A malformed table or a command not found stops the
    gate the same way, with the `error` naming it; nothing runs."""
    if getattr(args, "skip_unit_check", False):
        return None
    hermetic = bool(getattr(args, "hermetic", False))
    spec = None
    leaks = []
    try:
        spec = resolve_unit_check_declaration()
        if spec is None:
            _gate_carry["warnings"].append({
                "code": UNIT_CHECK_NOT_DECLARED,
                "detail": (f"{verb} skipped its unit-check stage: nothing is "
                           f"declared in a [{UNIT_CHECK_TABLE}] table")})
            return None
        gate_log_stage(UNIT_CHECK_GATE_STAGE)
        if hermetic:
            output, exit_code, leaks = _run_unit_check_hermetic(
                spec, run_dir or project_dir, project_dir)
        else:
            output, exit_code = run_unit_check_command(
                spec, run_dir or project_dir)
    except LintRefused as refusal:
        return _emit_gate_unit_check_abort(
            ops, project_dir, agent_id, verb, spec, 1,
            {"error": str(refusal)}, carried_warnings)
    print(f"[crucible] {verb}: unit-check stage {spec['name']} exit={exit_code}",
          file=sys.stderr)
    if exit_code == 0 and not leaks:
        gate_log_note(output)
        return None
    sys.stderr.write(output)
    extra_fields = {"leaks": leaks} if leaks else {}
    return _emit_gate_unit_check_abort(ops, project_dir, agent_id, verb,
                                       spec, exit_code or _core.HERMETIC_EXIT_HIT,
                                       extra_fields, carried_warnings)


def _unit_check_remedy(spec):
    """The abort's first `help` line: what to fix, naming the stage and its
    command. A stage named by the command's basename already names it; a
    declared `name` has the command's first word beside it. A declaration
    refused before it named a command names the table."""
    if spec is None:
        named = UNIT_CHECK_TABLE
    else:
        word = spec["command"][0]
        named = spec["name"]
        if named != os.path.basename(word):
            named = f"{named} (`{word}`)"
    return f"fix what {named} reported, or pass --skip-unit-check"


def _emit_gate_unit_check_abort(ops, project_dir, agent_id, verb, spec,
                                exit_code, fields, carried_warnings):
    name = spec["name"] if spec else UNIT_CHECK_TABLE
    ops.emit(verb, False,
             {"stage": UNIT_CHECK_GATE_STAGE, "exit": exit_code,
              "unitCheck": name, **fields,
              "help": _core.gate_step_abort_help(verb, _unit_check_remedy(spec))},
             ops.context(project_dir, agent_id=agent_id),
             [*carried_warnings,
              {"code": UNIT_CHECK_GATE_ABORT,
               "detail": (f"{verb} stopped at its fail-fast unit-check stage "
                          f"-- {name} failed; the tests never ran, so this "
                          f"gate says NOTHING about the test suite")}],
             f"{verb}: ok=False exit={exit_code} -- aborted at the unit-check "
             f"stage")
    return exit_code or 1


# ── a gate's stages, as its `pre-merge-gate` help names them ────────────────
#
# The stage list is built here once, in run order, from what every gate runs:
# its check stage, where it has one, then lint and unit-check, then any stage
# of the stack's own before the tests, then the tests, then any stage after
# them. A client supplies only its own stack's terms. How the tests run is one
# of four shapes, each the shape `gate_regression` gives that client's gate.

#: The whole-suite regression always runs, and each declared suite it does
#: not run is a run of its own.
GATE_TESTS_WHOLE_SUITE = "whole-suite"
#: The whole-suite regression runs first, then every declared suite.
GATE_TESTS_REGRESSION_FIRST = "regression-first"
#: The declared suites run, each on its own; the whole-suite regression runs
#: only when no suite is declared.
GATE_TESTS_SUITES_ELSE_REGRESSION = "suites-else-regression"
#: Only the declared suites run: the stack has no whole-suite regression.
GATE_TESTS_SUITES_ONLY = "suites-only"

_GATE_TESTS = {
    GATE_TESTS_WHOLE_SUITE: "{regression}, plus each of the declared suites "
                            "it does not run, as a run of its own",
    GATE_TESTS_REGRESSION_FIRST: "{regression} → the declared suites, each "
                                 "its own run",
    GATE_TESTS_SUITES_ELSE_REGRESSION: "the declared suites, each its own "
                                       "run, or {regression} when none is "
                                       "declared",
    GATE_TESTS_SUITES_ONLY: "the declared suites, each its own run",
}

_GATE_SCOPE_NOTE = ("With --scope, only the declared suites the change's "
                    "scope map selects run, each on its own.")


def gate_stages_help(*, tests, regression=None, check=None, lint=True,
                     unit_check=True, before_tests=(), after_tests=(),
                     lint_default=None, notes=""):
    """A gate's stages, in run order, as `(line, description)`: `line` the
    stages alone, for the verb's one-line help, and `description` the verb's
    description, opening with that line.

    `tests` is one of the `GATE_TESTS_*` shapes and `regression` the stack's
    whole-suite regression, in its own terms. `check` names the stack's check
    stage, where it has one; `lint` and `unit_check` say whether the gate runs
    those stages. `before_tests` and `after_tests` are the stack's own stages
    around the tests. `lint_default` is what lint runs when no `[lint]` table
    is declared, else the stage is skipped. `notes` closes the description."""
    stages = [check] if check else []
    if lint:
        stages.append(LINT_GATE_STAGE)
    if unit_check:
        stages.append(UNIT_CHECK_GATE_STAGE)
    stages.extend(before_tests)
    stages.append(_GATE_TESTS[tests].format(regression=regression))
    stages.extend(after_tests)
    line = "fail-fast " + " → ".join(stages)
    sentences = [f"The gate's stages, in order: {line}."]
    if lint:
        sentences.append(
            f"The {LINT_GATE_STAGE} stage runs the project's [lint] table, "
            f"else {lint_default}." if lint_default else
            f"The {LINT_GATE_STAGE} stage runs the project's [lint] table; "
            f"with none it is skipped with a {LINT_NOT_DECLARED} warning.")
    if unit_check:
        sentences.append(
            f"The {UNIT_CHECK_GATE_STAGE} stage runs the project's "
            f"[{UNIT_CHECK_TABLE}] command; with none it is skipped with a "
            f"{UNIT_CHECK_NOT_DECLARED} warning.")
    sentences.append("A failing stage before the tests stops the gate there.")
    sentences.append(_GATE_SCOPE_NOTE)
    if notes:
        sentences.append(notes)
    return line, " ".join(sentences)


# ── a gate's log ────────────────────────────────────────────────────────────
#
# A gate given `--log <path>` keeps its whole run there: `gate_log` turns the
# gate's stderr (fd 2) into a tee for as long as the gate runs, so everything
# the gate prints, and everything a process it starts prints there, reaches
# the console as before and the log as well, in the order it was written. A
# stage heads its output with `gate_log_stage`, and puts the output it kept
# off the console in the log alone with `gate_log_note`. Both are no-ops
# without a gate log, so a gate run without `--log` is unchanged.

#: Opens a line the gate's log takes and its console does not.
_LOG_ONLY = b"\x00crucible-gate-log\x00"

#: How long a closing gate log waits for what its pipe still holds.
_GATE_LOG_DRAIN_SECONDS = 5.0

#: The gate log of the gate now running, if it was given one.
_gate_log: dict[str, typing.Any] = {"tee": None}


def _write_all(fd, data):
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]


def _held_back(data):
    """How many bytes ending `data` could open a log-only line."""
    for size in range(min(len(_LOG_ONLY) - 1, len(data)), 0, -1):
        if data.endswith(_LOG_ONLY[:size]):
            return size
    return 0


class _GateLogTee:
    """fd 2 while a gate runs with a log: a pipe whose reader writes every
    byte to the console fd 2 was and to the log, and a line opened by
    `_LOG_ONLY` to the log alone. Opening the log raises `OSError`."""

    def __init__(self, path):
        self._log = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
        self._log_mid_line = False
        self._echo = True
        sys.stderr.flush()
        self._console = os.dup(2)
        read_end, write_end = os.pipe()
        os.dup2(write_end, 2)
        os.close(write_end)
        self._read_end = read_end
        self._thread = threading.Thread(target=self._pump, daemon=True)
        self._thread.start()

    def _write(self, data, console):
        if not data:
            return
        if console and self._echo:
            try:
                _write_all(self._console, data)
            except OSError:
                # A closed console ends the echo, never the log.
                self._echo = False
        if not console and self._log_mid_line:
            data = b"\n" + data
        _write_all(self._log, data)
        self._log_mid_line = not data.endswith(b"\n")

    def _route(self, data):
        """Write `data` where it goes; return the bytes held back."""
        while data:
            at = data.find(_LOG_ONLY)
            if at < 0:
                cut = len(data) - _held_back(data)
                self._write(data[:cut], console=True)
                return data[cut:]
            self._write(data[:at], console=True)
            end = data.find(b"\n", at)
            if end < 0:
                return data[at:]
            self._write(data[at + len(_LOG_ONLY):end + 1], console=False)
            data = data[end + 1:]
        return b""

    def _pump(self):
        held = b""
        try:
            while True:
                chunk = os.read(self._read_end, 65536)
                if not chunk:
                    break
                held = self._route(held + chunk)
            if held.startswith(_LOG_ONLY):
                self._write(held[len(_LOG_ONLY):], console=False)
            else:
                self._write(held, console=True)
        finally:
            os.close(self._read_end)
            os.close(self._log)

    def close(self):
        """Give fd 2 back to the console and wait for the log to drain."""
        sys.stderr.flush()
        os.dup2(self._console, 2)
        self._thread.join(_GATE_LOG_DRAIN_SECONDS)
        if not self._thread.is_alive():
            os.close(self._console)


@contextlib.contextmanager
def gate_log(args):
    """While a gate given `--log <path>` runs, everything it writes to its
    stderr, and everything the processes it starts write there, reaches
    `<path>` too, in order. The gate's own runs are handed no log of their
    own (they would truncate it), so each stage reaches the log through it.
    A log that cannot be opened is warned about and the gate runs without
    one. Without `--log`, nothing changes."""
    path = getattr(args, "log", None)
    if not path or _gate_log["tee"] is not None:
        yield
        return
    try:
        tee = _GateLogTee(path)
    except OSError as error:
        print(f"[crucible] WARN: could not write gate log to {path}: {error}",
              file=sys.stderr)
        yield
        return
    _gate_log["tee"], args.log = tee, None
    try:
        yield
    finally:
        _gate_log["tee"], args.log = None, path
        tee.close()
        print(f"[crucible] gate log \u2192 {path}", file=sys.stderr)


def _log_only(text):
    sys.stderr.flush()
    _write_all(2, b"".join(_LOG_ONLY + line.encode("utf-8", "replace") + b"\n"
                           for line in text.splitlines()))


def gate_log_stage(*names):
    """Head the next stage's output in the gate's log with a line naming
    it, by each of `names`."""
    if _gate_log["tee"] is not None:
        _log_only("\u2500\u2500 " + " \u00b7 ".join(str(name) for name in names if name)
                  + " \u2500\u2500")


def gate_log_note(text):
    """Put a stage's output that did not reach the console in the gate's
    log."""
    if _gate_log["tee"] is not None and text:
        _log_only(text)


# ── a lint record read back by `runs` and `run` ─────────────────────────────

def lint_brief(brief, event):
    """A stored run's brief with the record's `lint` beside its `kind`, when
    a linter filed it; a compile record's brief is returned unchanged."""
    if event.get("lint"):
        brief["lint"] = event["lint"]
    return brief


def lint_run_row(row, event):
    """A `runs` row with the record's `lint`, when a linter filed it; every
    other row keeps its columns."""
    return lint_brief(row, event)


def compile_run_line(event_id, brief):
    """`run`'s line for a compile-kind record: `lint <tool>` for a lint
    record, else `compile`, then its two counts."""
    words = f"{LINT_VERB} {brief['lint']}" if brief.get("lint") else "compile"
    return (f"run: ok=True {event_id} {words} errors={brief.get('errors')} "
            f"warnings={brief.get('warnings')}")
