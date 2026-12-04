"""A gate's scope map the client fleet shares: the `[gate.scope]` table of a
project's `crucible.toml`, read and validated, the suites a change selects
from it, and the paths a change touches, measured by git.

The table is read through the one configuration walk the core reads `[gate]`
by: the project's own file first, then the install's, the first file that
parses winning. Its fields, each optional:

- `suites`, a table mapping each suite name to a list of non-blank path
  globs, default `{}`;
- `full`, a list of non-blank path globs that force the full gate, default
  `[]`;
- `ignore`, a list of non-blank path globs of paths that affect no suite,
  default `[]`;
- `base`, the non-blank git ref a change is measured from, default
  `develop`.

An invalid table -- an unknown key, a field of the wrong shape, a blank glob,
a scope that is not a table -- is refused with the core's
`DeclarationRefused`, naming the table and the entry.

Globs are git-style and anchored at the repository root: `*` matches within
one path segment, `**` any number of whole segments (none included), and a
glob with no wildcard names exactly one path (`PurePosixPath.full_match`).
So `*.md` matches top-level files only, and `**/*.md` every markdown file.
An absolute glob (`/src/**`) or one ending in `/` (`docs/`) could never
match a path, and is refused as malformed.

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, under a name derived from its own, and
re-exports every name it defines, so a client reaches
`_axi().resolve_gate_scope_declaration`. Every core name used here is read
through `_core`, a live view of the core's namespace bound at load time.

A gate states its scope from here too. `pre-merge-gate --scope` resolves the
table, measures the change from its `base`, selects, and checks every suite
the map names against the suites the project declares: a scoped answer runs
only the selected suites, each on its own, and a full answer runs the full
gate. Either way the gate's envelope and milestone carry the answer as
`scopeSelection`. A gate run without `--scope` on a project that declares
the table runs in full and carries the same answer as `wouldScope`.

It imports only the standard library.
"""

import pathlib
import re
import subprocess
import sys
import typing

#: The core this module is bound to: a live view of `_crucible_axi.py`'s
#: namespace, set by the core's loader once this module has run.
_core: typing.Any = None

GATE_SCOPE_FIELD = "scope"
GATE_SCOPE_TABLE = "[gate.scope]"
GATE_SCOPE_DEFAULT_BASE = "develop"
GATE_SCOPE_FIELDS = ("suites", "full", "ignore", "base")

#: A suite name: non-blank, holding no whitespace (`unit`,
#: `integration/fleet`, `test:unit`, `tests/native/unit`).
GATE_SCOPE_SUITE_NAME = re.compile(r"\S+")

#: The answer's `scope` values, and a full answer's `reason`.
GATE_SCOPE_SCOPED = "scoped"
GATE_SCOPE_FULL = "full"
GATE_SCOPE_REASON_FULL_GLOB = "full-glob"
GATE_SCOPE_REASON_UNMAPPED = "unmapped"

_GATE_SCOPE_HELP = (
    "write it as [gate.scope] with optional `suites` (a table of suite names "
    "to lists of path globs), `full` and `ignore` (lists of path globs) and "
    "`base` (a git ref)")


def _scope_refusal(path, detail):
    return _core.DeclarationRefused(
        f"{path} declares a {GATE_SCOPE_TABLE} table whose {detail}",
        [_GATE_SCOPE_HELP])


def _is_glob(value):
    return isinstance(value, str) and bool(value.strip())


def _glob_list(path, entry, value):
    """`value` as a list of non-blank globs, or a refusal naming `entry`."""
    if not isinstance(value, list):
        raise _scope_refusal(path, f"{entry} is {value!r}, not a list of path globs")
    if not all(_is_glob(glob) for glob in value):
        raise _scope_refusal(path, f"{entry} {value!r} holds a blank or non-string glob")
    for glob in value:
        if glob.startswith("/") or glob.endswith("/"):
            raise _scope_refusal(
                path, f"{entry} holds the malformed glob {glob!r}: globs are "
                      f"anchored at the repository root, and one that is "
                      f"absolute or ends in `/` could never match a path")
    return list(value)


def _suites(path, value):
    if not isinstance(value, dict):
        raise _scope_refusal(path, f"`suites` is {value!r}, not a table of suite names")
    suites = {}
    for name, globs in value.items():
        if not GATE_SCOPE_SUITE_NAME.fullmatch(name):
            raise _scope_refusal(path, f"`suites` names the suite {name!r}, which is "
                                       f"blank or holds whitespace")
        suites[name] = _glob_list(path, f"`suites` suite `{name}`", globs)
    return suites


def resolve_gate_scope_declaration():
    """The project's `[gate.scope]` table, read: None when it declares none,
    else `{"suites", "full", "ignore", "base"}`, each field the table leaves
    out at its default. Raises `DeclarationRefused`, naming the table and the
    entry, for an invalid table."""
    path, gate = _core._read_project_config(_core.GATE_TABLE)
    if not gate or GATE_SCOPE_FIELD not in gate:
        return None
    table = gate[GATE_SCOPE_FIELD]
    if not isinstance(table, dict):
        raise _core.DeclarationRefused(
            f"{path} declares `[gate] scope = {table!r}`, but {GATE_SCOPE_TABLE} "
            f"must be a table", [_GATE_SCOPE_HELP])
    unknown = sorted(set(table) - set(GATE_SCOPE_FIELDS))
    if unknown:
        raise _scope_refusal(path, f"keys {', '.join(unknown)} are not "
                                   f"{', '.join(GATE_SCOPE_FIELDS)}")
    base = table.get("base", GATE_SCOPE_DEFAULT_BASE)
    if not _is_glob(base):
        raise _scope_refusal(path, f"`base` is {base!r}, not a non-blank git ref")
    return {
        "suites": _suites(path, table.get("suites", {})),
        "full": _glob_list(path, "`full`", table.get("full", [])),
        "ignore": _glob_list(path, "`ignore`", table.get("ignore", [])),
        "base": base,
    }


def _matching(globs, path):
    """The globs of `globs` that match the repository-relative `path`."""
    posix = pathlib.PurePosixPath(path)
    return [glob for glob in globs if posix.full_match(glob)]


def select_gate_scope(declaration, changed_paths):
    """The suites a change selects from the declaration (PURE).

    The answer's `scope` is `scoped` when every changed path outside
    `ignore` selects a suite, at least one does, and no path matches a
    `full` glob; `full` otherwise. `suites` maps each selected suite to the
    globs that selected it, `full` lists the `full` globs a path matched, and
    a full answer's `reason` is `full-glob` when one did and `unmapped`
    otherwise. Either full answer's `unmapped` names the paths that match no
    `full` glob, no suite and no `ignore` glob, so a `full-glob` answer still
    shows the map's gaps. An ignored path selects nothing and forces nothing, unless a `full`
    glob also matches it: a `full` glob wins over `ignore`."""
    full = []
    suites = {}
    unmapped = []
    considered = 0
    for path in changed_paths:
        forcing = _matching(declaration["full"], path)
        for glob in forcing:
            if glob not in full:
                full.append(glob)
        if forcing or _matching(declaration["ignore"], path):
            continue
        considered += 1
        mapped = False
        for name, globs in declaration["suites"].items():
            matched = _matching(globs, path)
            if matched:
                mapped = True
                selected = suites.setdefault(name, [])
                selected.extend(g for g in matched if g not in selected)
        if not mapped:
            unmapped.append(path)
    if full:
        return {"scope": GATE_SCOPE_FULL, "reason": GATE_SCOPE_REASON_FULL_GLOB,
                "suites": {}, "full": full, "unmapped": unmapped}
    if unmapped or not considered:
        return {"scope": GATE_SCOPE_FULL, "reason": GATE_SCOPE_REASON_UNMAPPED,
                "suites": {}, "full": [], "unmapped": unmapped}
    return {"scope": GATE_SCOPE_SCOPED, "reason": None, "suites": suites,
            "full": [], "unmapped": []}


def _git(args, cwd):
    """`git <args>` run in `cwd`. Raises `DeclarationRefused`, naming git,
    when git cannot be run at all (not on PATH, say), so a change that
    cannot be measured refuses a `--scope` gate and leaves a full gate
    stating no `wouldScope`."""
    try:
        return subprocess.run(["git", *args], cwd=cwd, capture_output=True,
                              text=True, check=False)
    except OSError as error:
        raise _core.DeclarationRefused(
            f"git could not be run ({error}), so a change cannot be measured "
            f"for {GATE_SCOPE_TABLE}",
            ["put git on PATH, then re-run",
             f"or drop {GATE_SCOPE_FLAG} to run the full gate"]) from error


def _git_paths(args, cwd):
    """The NUL-separated paths `git <args>` prints; a failure raises."""
    done = _git(args, cwd)
    if done.returncode != 0:
        raise _core.DeclarationRefused(
            f"`git {' '.join(args)}` failed in {cwd}: {done.stderr.strip()}",
            ["run the gate inside the project's git repository"])
    return [p for p in done.stdout.split("\0") if p]


def gate_scope_changed_paths(base, project_dir):
    """Each path a change touches, once, relative to the repository root and
    `/` separated: those between the merge base of `base` and `HEAD` and the
    working tree (staged and unstaged), and the untracked files git does not
    ignore. Raises `DeclarationRefused`, naming `base`, when git knows no such
    ref."""
    top = _git(["rev-parse", "--show-toplevel"], project_dir)
    if top.returncode != 0:
        raise _core.DeclarationRefused(
            f"{project_dir} is not inside a git repository, so a change cannot be "
            f"measured from {GATE_SCOPE_TABLE} base {base!r}",
            ["run the gate inside the project's git repository"])
    root = top.stdout.strip()
    known = _git(["rev-parse", "--verify", "--quiet", "--end-of-options",
                  f"{base}^{{commit}}"], root)
    if known.returncode != 0:
        raise _core.DeclarationRefused(
            f"{GATE_SCOPE_TABLE} base {base!r} is not a git ref this repository "
            f"knows",
            [f"declare `base` in {GATE_SCOPE_TABLE} as a branch, tag or commit "
             f"that exists, or fetch {base!r}"])
    merge_base = _git(["merge-base", base, "HEAD"], root)
    if merge_base.returncode != 0:
        raise _core.DeclarationRefused(
            f"{GATE_SCOPE_TABLE} base {base!r} shares no merge base with HEAD",
            [f"declare `base` in {GATE_SCOPE_TABLE} as a ref HEAD forked from"])
    changed = _git_paths(["diff", "--name-only", "--no-renames", "--no-relative",
                          "--no-ext-diff", "-z", merge_base.stdout.strip(), "--"], root)
    changed += _git_paths(["ls-files", "--others", "--exclude-standard", "-z"], root)
    return sorted(set(changed))


# ── the gate's scope: asked for with --scope, stated either way ─────────────

GATE_SCOPE_FLAG = "--scope"
#: The envelope and milestone fields a gate states its scope answer under.
GATE_SCOPE_SELECTION_FIELD = "scopeSelection"
GATE_WOULD_SCOPE_FIELD = "wouldScope"

#: The ONE `--scope` help text for `pre-merge-gate`, so every client
#: documents the flag identically.
GATE_SCOPE_HELP = (
    f"Scope this gate by the project's {GATE_SCOPE_TABLE} map: the change is "
    f"measured from the map's `base`, and only the suites its changed paths "
    f"select run, each on its own and without coverage. A changed path "
    f"matching a `full` glob, a changed path no suite and no `ignore` glob "
    f"maps, or a change with no path outside `ignore` runs the full gate. "
    f"Globs are anchored at the repository root: `*.md` matches top-level "
    f"files only, `**/*.md` every markdown file. "
    f"The envelope and milestone state the answer as "
    f"`{GATE_SCOPE_SELECTION_FIELD}`. Refused before anything runs beside "
    f"--suites or --release, with no {GATE_SCOPE_TABLE} table, with an "
    f"invalid one, with a map naming a suite the project does not declare, "
    f"and on a board that does not state that it records a gate's scope. "
    f"Without it the "
    f"gate runs in full, stating what it would select as "
    f"`{GATE_WOULD_SCOPE_FIELD}` when the project declares the map.")

#: This invocation's scope answer: `field` (the envelope and milestone field
#: it is stated under), `statement` (the answer) and `selected` (the suites a
#: scoped answer runs; None for a gate that runs in full). Empty for a gate
#: that states none, and cleared once per verb dispatch.
_gate_scope: dict = {}


def add_gate_scope_arg(p):
    """Declare `--scope` on `pre-merge-gate`, with the fleet's one help
    text."""
    p.add_argument(GATE_SCOPE_FLAG, dest="scope", action="store_true",
                   help=GATE_SCOPE_HELP)


def forget_gate_scope():
    """Drop the scope answer an earlier verb stated."""
    _gate_scope.clear()


def gate_scope_selected():
    """The suites this gate's scoped answer runs, or None when it runs in
    full (or was not asked to scope)."""
    return _gate_scope.get("selected")


def gate_scope_fields():
    """The scope statement a gate's envelope and milestone carry:
    `{scopeSelection: ...}`, `{wouldScope: ...}` or `{}`."""
    if not _gate_scope:
        return {}
    return {_gate_scope["field"]: dict(_gate_scope["statement"])}


def carry_gate_scope(axi):
    """A gate's envelope with its scope statement added. Returns it."""
    if axi.get("verb") == _core.GATE_VERB:
        for field, statement in gate_scope_fields().items():
            axi.setdefault(field, statement)
    return axi


def _checked_suite_names(declaration, declared):
    """Refuse a map naming a suite the gate cannot run: one the project does
    not declare, or declares excluded from the gate."""
    gated = [suite.target for suite in declared if suite.gated]
    excluded = {suite.target for suite in declared if not suite.gated}
    named = ", ".join(f"`{name}`" for name in gated) or "none"
    for name in declaration["suites"]:
        if name in excluded:
            raise _core.DeclarationRefused(
                f"{GATE_SCOPE_TABLE} maps the suite `{name}`, which the project "
                f"declares excluded from the gate; refused before anything ran",
                [f"map only the declared gated suites: {named}"])
        if name not in gated:
            raise _core.DeclarationRefused(
                f"{GATE_SCOPE_TABLE} maps the suite `{name}`, which the project "
                f"does not declare; refused before anything ran",
                [f"map only the declared gated suites: {named}"])


def _scope_statement(declaration, declared, project_dir):
    """The scope answer for the change at `project_dir`, its suite names
    checked against `declared`."""
    _checked_suite_names(declaration, declared())
    changed = gate_scope_changed_paths(declaration["base"], project_dir)
    answer = select_gate_scope(declaration, changed)
    return {"scope": answer["scope"], "reason": answer["reason"],
            "base": declaration["base"], "changedPaths": len(changed),
            "suites": answer["suites"], "full": answer["full"],
            "unmapped": answer["unmapped"]}


def resolve_gate_scope(args, *, declared, project_dir):
    """Settle this gate's scope before anything runs or posts.

    With `--scope` the gate is refused beside `--suites`
    (`ScopedGateRefused`), and with no `[gate.scope]` table, an invalid one
    or a map naming a suite it cannot run (`DeclarationRefused`); otherwise
    its answer is kept as `scopeSelection`, a scoped one with the suites it
    runs. Without `--scope`, a project declaring the table has its answer
    kept as `wouldScope`; one that cannot be stated is named on stderr and
    the gate runs in full, as it would with no table. A gate scoped by
    `--suites` states neither.

    `declared` is a zero-argument callable answering the project's declared
    gate suites; `project_dir` the directory the change is measured in."""
    forget_gate_scope()
    asked = bool(getattr(args, "scope", False))
    if asked and getattr(args, "suites", None) is not None:
        raise _core.ScopedGateRefused(
            f"{GATE_SCOPE_FLAG} and --suites are refused together: "
            f"{GATE_SCOPE_FLAG} selects the suites from the {GATE_SCOPE_TABLE} "
            f"map, --suites names them; refused before anything ran",
            [f"drop --suites to scope the gate by {GATE_SCOPE_TABLE}",
             f"or drop {GATE_SCOPE_FLAG} to run the named suites"])
    if not asked:
        if getattr(args, "suites", None) is not None:
            return
        try:
            declaration = resolve_gate_scope_declaration()
            statement = (None if declaration is None else
                         _scope_statement(declaration, declared, project_dir))
        except _core.DeclarationRefused as refusal:
            print(f"[crucible] {_core.GATE_VERB}: no {GATE_WOULD_SCOPE_FIELD} "
                  f"is stated: {refusal.detail}", file=sys.stderr)
            return
        if statement is not None:
            _gate_scope.update(field=GATE_WOULD_SCOPE_FIELD,
                               statement=statement, selected=None)
        return
    declaration = resolve_gate_scope_declaration()
    if declaration is None:
        raise _core.ScopedGateRefused(
            f"{GATE_SCOPE_FLAG} asks the gate to scope itself by the project's "
            f"{GATE_SCOPE_TABLE} table, and it declares none; refused before "
            f"anything ran",
            [f"declare {GATE_SCOPE_TABLE} in the project's crucible.toml",
             f"or drop {GATE_SCOPE_FLAG} to run the full gate"])
    statement = _scope_statement(declaration, declared, project_dir)
    selected = (tuple(statement["suites"])
                if statement["scope"] == GATE_SCOPE_SCOPED else None)
    _gate_scope.update(field=GATE_SCOPE_SELECTION_FIELD, statement=statement,
                       selected=selected)
