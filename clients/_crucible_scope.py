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

No client loads this module. The core, `_crucible_axi.py`, loads it by file
path from its own directory, under a name derived from its own, and
re-exports every name it defines, so a client reaches
`_axi().resolve_gate_scope_declaration`. Every core name used here is read
through `_core`, a live view of the core's namespace bound at load time.

It imports only the standard library.
"""

import pathlib
import re
import subprocess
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
    otherwise, its `unmapped` naming the paths that match no suite and no
    `ignore` glob. An ignored path selects nothing and forces nothing."""
    full = []
    suites = {}
    unmapped = []
    considered = 0
    for path in changed_paths:
        for glob in _matching(declaration["full"], path):
            if glob not in full:
                full.append(glob)
        if _matching(declaration["ignore"], path):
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
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True,
                          check=False)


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
