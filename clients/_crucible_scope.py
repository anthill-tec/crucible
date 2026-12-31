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
#: A full answer's `reason` when the change has paths and every one of them
#: matches an `ignore` glob.
GATE_SCOPE_REASON_ALL_IGNORED = "all-ignored"
#: A full answer's `reason` when a stack's graph scopes alone and the project
#: declares no gated suite of that stack to narrow.
GATE_SCOPE_REASON_NO_NARROWABLE_SUITE = "no-narrowable-suite"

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
    a full answer's `reason` is `full-glob` when one did, `all-ignored` when
    the change has paths and every one is ignored, and `unmapped` otherwise.
    Any full answer's `unmapped` names the paths that match no
    `full` glob, no suite and no `ignore` glob, so a `full-glob` answer still
    shows the map's gaps. An ignored path selects nothing and forces nothing, unless a `full`
    glob also matches it: a `full` glob wins over `ignore`."""
    answer = _select(declaration, changed_paths)
    del answer["placed"]
    return answer


def _select(declaration, changed_paths, placed=None, every_suite=None):
    """`select_gate_scope`'s answer, with `placed` added: each selected
    suite mapped to the units its changed paths were placed in, each unit to
    those paths.

    `placed`, when given, maps each changed path to the unit a stack's graph
    places it in (None for none): a path outside `full` and `ignore` that no
    unit holds is unmapped. `every_suite`, when given, names the suites every
    placed path selects, with no glob, in place of the map's; when it names
    none, the answer is full with reason `no-narrowable-suite`, unless every
    changed path is ignored, and only the paths no unit holds are
    unmapped."""
    full = []
    suites = {}
    unmapped = []
    reached = {}
    considered = 0
    for path in changed_paths:
        forcing = _matching(declaration["full"], path)
        for glob in forcing:
            if glob not in full:
                full.append(glob)
        if forcing or _matching(declaration["ignore"], path):
            continue
        considered += 1
        unit = None if placed is None else placed.get(path)
        if placed is not None and unit is None:
            unmapped.append(path)
            continue
        matches = _suites_selected(declaration, path, every_suite)
        if not matches:
            if every_suite is None:
                unmapped.append(path)
            continue
        for name, matched in matches.items():
            selected = suites.setdefault(name, [])
            selected.extend(g for g in matched if g not in selected)
            if unit is not None:
                reached.setdefault(name, {}).setdefault(unit, []).append(path)
    nothing_to_narrow = every_suite is not None and not every_suite
    return _answer(full, unmapped, (len(changed_paths), considered),
                   nothing_to_narrow, suites, reached)


def _answer(full, unmapped, counted, nothing_to_narrow, suites, reached):
    """(PURE) `_select`'s answer from what it found over the changed paths:
    the `full` globs they matched, the paths it left `unmapped`, how many
    paths changed and how many of them it considered (`counted`), whether
    there was `nothing_to_narrow`, and the `suites` selected with the units
    `reached` for each."""
    if full:
        return {"scope": GATE_SCOPE_FULL, "reason": GATE_SCOPE_REASON_FULL_GLOB,
                "suites": {}, "full": full, "unmapped": unmapped, "placed": {}}
    changed, considered = counted
    if changed and not considered:
        return {"scope": GATE_SCOPE_FULL, "reason": GATE_SCOPE_REASON_ALL_IGNORED,
                "suites": {}, "full": [], "unmapped": [], "placed": {}}
    if nothing_to_narrow:
        return {"scope": GATE_SCOPE_FULL,
                "reason": GATE_SCOPE_REASON_NO_NARROWABLE_SUITE,
                "suites": {}, "full": [], "unmapped": unmapped, "placed": {}}
    if unmapped or not considered:
        return {"scope": GATE_SCOPE_FULL, "reason": GATE_SCOPE_REASON_UNMAPPED,
                "suites": {}, "full": [], "unmapped": unmapped, "placed": {}}
    return {"scope": GATE_SCOPE_SCOPED, "reason": None, "suites": suites,
            "full": [], "unmapped": [], "placed": reached}


def _suites_selected(declaration, path, every_suite):
    """The suites `path` selects, each with the globs that selected it:
    every suite of `every_suite`, with none, when it is given."""
    if every_suite is not None:
        return {name: [] for name in every_suite}
    matches = {name: _matching(globs, path)
               for name, globs in declaration["suites"].items()}
    return {name: matched for name, matched in matches.items() if matched}


# ── a stack's own dependency graph ──────────────────────────────────────────
#
# A stack whose build already declares its units and their dependency edges
# (rust's crates) reports them as a graph: a zero-argument callable answering
# `{unit: {"dir": <absolute directory>, "deps": [<unit>, ...]}}`, each unit's
# workspace dependencies by name. It raises `DeclarationRefused` when the
# graph cannot be read. The client hands it to `resolve_gate_scope`; a
# changed path is placed in the unit whose directory holds it, the deepest
# when units nest. A unit may also carry `"holds"`, a predicate over a path
# relative to its directory: a path it answers False for is not that unit's
# (go's packages hold only their own directory's files).

def place_changed_paths(units, root, changed_paths):
    """(PURE) Each repository-relative changed path mapped to the unit of
    `units` whose directory holds it, or None when none does. `root` is the
    repository's top directory; a unit outside it holds nothing. A unit
    carrying a `holds` predicate holds only the paths, relative to its
    directory, the predicate accepts."""
    homes = []
    top = pathlib.Path(root).resolve()
    for name, unit in units.items():
        try:
            home = pathlib.Path(unit["dir"]).resolve().relative_to(top).as_posix()
        except ValueError:
            continue
        homes.append(("" if home == "." else home, name, unit.get("holds")))
    homes.sort(key=lambda entry: len(entry[0]), reverse=True)
    placed = {}
    for path in changed_paths:
        placed[path] = next((name for home, name, holds in homes
                             if _unit_holds(home, holds, path)), None)
    return placed


def _unit_holds(home, holds, path):
    """(PURE) Whether the unit at repository-relative `home` holds `path`:
    it lies under `home`, and `holds`, when given, accepts it relative to
    `home`."""
    if home and path != home and not path.startswith(home + "/"):
        return False
    return holds is None or holds(path[len(home) + 1:] if home else path)


def reached_units(direct, units):
    """(PURE) The units `direct` (`{unit: [changed paths]}`) reaches: each of
    them and every unit depending on it, directly or not, each mapped to the
    sorted changed paths that led to it."""
    dependents = {}
    for name, unit in units.items():
        for dep in unit.get("deps", ()):
            dependents.setdefault(dep, set()).add(name)
    reached = {}
    for start, paths in direct.items():
        queue, seen = [start], {start}
        while queue:
            unit = queue.pop()
            reached.setdefault(unit, set()).update(paths)
            for dependent in dependents.get(unit, ()):
                if dependent not in seen:
                    seen.add(dependent)
                    queue.append(dependent)
    return {unit: sorted(paths) for unit, paths in sorted(reached.items())}


def upstream_units(reached, units):
    """(PURE) The units the `reached` units (`{unit: [changed paths]}`)
    depend on, directly or not, that are not reached themselves: what a
    stack that builds and tests a unit's dependencies with it (Maven's
    `-am`) also runs. Each is mapped to the sorted changed paths of the
    reached units depending on it."""
    found = {}
    for start, paths in reached.items():
        queue, seen = list(units.get(start, {}).get("deps", ())), set()
        while queue:
            unit = queue.pop()
            if unit in seen:
                continue
            seen.add(unit)
            if unit not in reached:
                found.setdefault(unit, set()).update(paths)
            queue.extend(units.get(unit, {}).get("deps", ()))
    return {unit: sorted(paths) for unit, paths in sorted(found.items())}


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


def _repo_root(base, project_dir):
    """The top directory of the git repository holding `project_dir`.
    Raises `DeclarationRefused` outside one."""
    top = _git(["rev-parse", "--show-toplevel"], project_dir)
    if top.returncode != 0:
        raise _core.DeclarationRefused(
            f"{project_dir} is not inside a git repository, so a change cannot be "
            f"measured from {GATE_SCOPE_TABLE} base {base!r}",
            ["run the gate inside the project's git repository"])
    return top.stdout.strip()


def gate_scope_changed_paths(base, project_dir):
    """Each path a change touches, once, relative to the repository root and
    `/` separated: those between the merge base of `base` and `HEAD` and the
    working tree (staged and unstaged), and the untracked files git does not
    ignore. Raises `DeclarationRefused`, naming `base`, when git knows no such
    ref."""
    root = _repo_root(base, project_dir)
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
    f"--suites or --release, with an invalid {GATE_SCOPE_TABLE} table, with "
    f"a map naming a suite the project does not declare, on a board that "
    f"does not state that it records a gate's scope, and, on a stack whose "
    f"build knows no dependency graph, with no table. "
    f"On a stack whose build knows its dependency graph (rust crates, Maven "
    f"modules, go packages), no table is needed: each suite runs narrowed to "
    f"the units the change reaches and the units depending on them, and a "
    f"changed path no unit holds runs the full gate unless `ignore` matches "
    f"it. The graph cannot see a test that spawns another unit's binary, "
    f"fixtures read across units, `build.rs`, `go:embed`, Maven resources, "
    f"or config and CI files, so `full` globs in {GATE_SCOPE_TABLE} cover "
    f"them. Without {GATE_SCOPE_FLAG} the gate runs in full, stating what it "
    f"would select as `{GATE_WOULD_SCOPE_FIELD}` when the project declares "
    f"the table.")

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


#: The tier a gate states when it ran in full, or when the runs it was
#: scoped to were filed under different tiers.
GATE_TIER_MIXED = "regression"


def gate_row_tier(declared, stated):
    """(PURE) The tier a gate's `suites` row states: the tier its declared
    target names first, else the tier its run's envelope stated.

    Declared first because the row states its SUITE's tier: what the
    project named the suite, which holds whether or not its run happened.
    The gate's own `tier` reads the other way (`GateRuns`), so a target
    whose name gives one tier but whose command runs another states the
    name's tier on its row while the gate counts the run's."""
    return declared if declared is not None else stated


def gate_run_tier(envelope):
    """(PURE) The tier a run's `envelope` stated, or None when the run
    printed no envelope or its envelope states none."""
    tier = envelope.get("tier") if isinstance(envelope, dict) else None
    return tier if isinstance(tier, str) and tier else None


def gate_tier_field(full, run_tiers):
    """(PURE) The top-level `tier` a gate's envelope states over the tiers its
    runs stated, in run order: `regression` for a `full` gate, else the tier
    every run shares, else `regression`. `{}` when no run stated one, so the
    envelope keeps the tier it would state without a run."""
    if not run_tiers:
        return {}
    if full or len(set(run_tiers)) > 1:
        return {"tier": GATE_TIER_MIXED}
    return {"tier": run_tiers[0]}


class GateRuns:
    """What the runs one gate drove stated in their envelopes, in run order:
    the `coverageRuns` row of each that carried a coverage block, and the
    tier of each that stated one; and the tier each `suites` row states.

    The gate's `tier` takes each run's STATED tier, and only that: it says
    what the gate ran, so a run counts with the tier it was filed under,
    through whichever client filed it, whatever its target is named. A run
    that never started, or printed no envelope, filed nothing and adds no
    tier, so a gate none of whose runs stated one keeps the tier it states
    with no run, scoped or full, never `null` and never a `regression` that
    did not run. A row takes its DECLARED tier first (`gate_row_tier`)."""

    def __init__(self):
        self.coverage, self.tiers, self.whole = [], [], None

    @staticmethod
    def row(suite):
        """The `suites` row of a declared `suite`, stating its declared
        tier."""
        return {"suite": suite.target, "stack": suite.stack,
                "gated": suite.gated, "tier": suite.tier}

    def ran(self, label, stack, envelope, row=None, whole=False):
        """Note one run by the `envelope` it printed (None for none): its
        coverage row under `label` and `stack`, and its tier when it stated
        one. A `row` the run made, whose suite declares no tier, states the
        run's; the `whole`-suite run's tier is kept for the rows it
        covered."""
        _core.add_coverage_run(self.coverage, label, stack, envelope)
        tier = gate_run_tier(envelope)
        if tier is not None:
            self.tiers.append(tier)
        if whole:
            self.whole = tier
        if row is not None:
            row["tier"] = gate_row_tier(row["tier"], tier)

    def covered(self, row):
        """A `row` the whole-suite run covered, whose suite declares no
        tier, states that run's."""
        row["tier"] = gate_row_tier(row["tier"], self.whole)

    def fields(self, full):
        """The gate envelope's fields from its runs: its `tier`
        (`gate_tier_field`), then `coverageRuns` when a run carried a
        coverage block."""
        return {**gate_tier_field(full, self.tiers),
                **({"coverageRuns": self.coverage} if self.coverage else {})}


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


def _scope_statement(declaration, declared, project_dir, graph=None,
                     stack=None, upstream=False):
    """The scope answer for the change at `project_dir`, and the units the
    change placed for each suite it narrows (`{suite: [unit, ...]}`).

    With a declaration its suite names are checked against `declared`.
    With none, `graph` scopes alone: every gated suite of `stack` the
    project declares is selected by every path the graph places. With a
    graph the answer states `units`: each narrowed suite mapped to the units
    the change reaches, each naming the changed paths that led to it. A
    stack whose narrowed run also builds and tests the units those depend
    on (`upstream`) states them beside it, as `upstream`, in the same shape.
    With no declaration, the change is measured before the suites are enumerated,
    since enumerating them may run the stack's toolchain (go's)."""
    every_suite = None
    graph_alone = declaration is None
    if graph_alone:
        declaration = {"suites": {}, "full": [], "ignore": [],
                       "base": GATE_SCOPE_DEFAULT_BASE}
    else:
        _checked_suite_names(declaration, declared())
    changed = gate_scope_changed_paths(declaration["base"], project_dir)
    if graph_alone:
        every_suite = [suite.target for suite in declared()
                       if suite.gated and (stack is None or suite.stack == stack)]
    units = None if graph is None else graph()
    if units is None:
        answer = _select(declaration, changed)
    else:
        placed = place_changed_paths(
            units, _repo_root(declaration["base"], project_dir), changed)
        answer = _select(declaration, changed, placed, every_suite)
    statement = {"scope": answer["scope"], "reason": answer["reason"],
                 "base": declaration["base"], "changedPaths": len(changed),
                 "suites": answer["suites"], "full": answer["full"],
                 "unmapped": answer["unmapped"]}
    if units is not None:
        statement["units"] = {suite: reached_units(direct, units)
                              for suite, direct in answer["placed"].items()}
        if upstream:
            statement[GATE_SCOPE_UPSTREAM_FIELD] = {
                suite: upstream_units(reached, units)
                for suite, reached in statement["units"].items()}
    narrowed = {suite: sorted(direct)
                for suite, direct in answer["placed"].items()}
    return statement, narrowed


def gate_scope_units(suite):
    """The units the change placed that this scoped gate narrows `suite`
    to, each to be run with every unit depending on it, or None when it
    narrows nothing."""
    return (_gate_scope.get("narrowed") or {}).get(suite)


#: The field of a scoped answer naming each suite that ran whole though the
#: change narrowed it, beside `units`, with why.
GATE_SCOPE_RAN_WHOLE_FIELD = "ranWhole"

#: The field of a scope answer, beside `units`, naming the units a narrowed
#: run also builds and tests because the reached units depend on them.
GATE_SCOPE_UPSTREAM_FIELD = "upstream"


def gate_scope_ran_whole(suite, why):
    """State that `suite`, narrowed by this scoped gate, runs whole
    instead, and `why`: the stack found that the units the change reaches
    hold no test of the suite's kind. A gate stating no scope states
    nothing."""
    statement = _gate_scope.get("statement")
    if statement is None:
        return
    statement.setdefault(GATE_SCOPE_RAN_WHOLE_FIELD, {})[suite] = why


def _checked_first(check, read):
    """`read`, called only once `check` has run without raising."""
    def checked():
        check()
        return read()
    return checked


def asked_gate_scope_statement(*, declared, project_dir, graph=None,
                               stack=None, upstream=False):
    """The scope answer a `--scope` gate states for the change at
    `project_dir`, and the units it narrows each suite to: the one path both
    the gate and the `scope` verb take. Raises `ScopedGateRefused` when the
    project declares no `[gate.scope]` table and the stack reads no `graph`,
    and `DeclarationRefused` for an invalid table or a map naming a suite the
    gate cannot run. The arguments are `resolve_gate_scope`'s."""
    declaration = resolve_gate_scope_declaration()
    if declaration is None and graph is None:
        raise _core.ScopedGateRefused(
            f"{GATE_SCOPE_FLAG} asks the gate to scope itself by the project's "
            f"{GATE_SCOPE_TABLE} table, and it declares none; refused before "
            f"anything ran",
            [f"declare {GATE_SCOPE_TABLE} in the project's crucible.toml",
             f"or drop {GATE_SCOPE_FLAG} to run the full gate: pre-merge-gate --agent "
             f"<agentId>"])
    return _scope_statement(declaration, declared, project_dir, graph, stack,
                            upstream)


def resolve_gate_scope(args, *, declared, project_dir, graph=None, stack=None,
                       upstream=False, board_check=None):
    """Settle this gate's scope before anything runs or posts.

    With `--scope` the gate is refused beside `--suites`
    (`ScopedGateRefused`), and with no `[gate.scope]` table, an invalid one
    or a map naming a suite it cannot run (`DeclarationRefused`); otherwise
    its answer is kept as `scopeSelection`, a scoped one with the suites it
    runs. Without `--scope`, a project declaring the table has its answer
    kept as `wouldScope`; one that cannot be stated is named on stderr and
    the gate runs in full, as it would with no table. A gate scoped by
    `--suites` states neither.

    A stack reporting its dependency `graph` (see `place_changed_paths`) is
    not refused `--scope` without the table: the graph scopes alone. A full
    gate with no table reads no graph and states no `wouldScope`. With or
    without the table, a changed path the graph places in no unit is
    unmapped, and each suite run is narrowed to the units the change
    reaches.

    `declared` is a zero-argument callable answering the project's declared
    gate suites; `project_dir` the directory the change is measured in;
    `stack` the client's own stack, whose suites the graph narrows;
    `upstream` whether its narrowed run also builds and tests the units the
    reached ones depend on, which the answer then names; `board_check` a
    zero-argument callable refusing a `--scope` gate on a board that cannot
    record it, run before the graph is read (reading it runs the
    toolchain), else once the answer is settled."""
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
            if declaration is None:
                return
            statement, _narrowed = _scope_statement(
                declaration, declared, project_dir, graph, stack, upstream)
        except _core.DeclarationRefused as refusal:
            print(f"[crucible] {_core.GATE_VERB}: no {GATE_WOULD_SCOPE_FIELD} "
                  f"is stated: {refusal.detail}", file=sys.stderr)
            return
        _gate_scope.update(field=GATE_WOULD_SCOPE_FIELD,
                           statement=statement, selected=None)
        return
    if board_check is not None and graph is not None:
        graph, board_check = _checked_first(board_check, graph), None
    statement, narrowed = asked_gate_scope_statement(
        declared=declared, project_dir=project_dir, graph=graph, stack=stack,
        upstream=upstream)
    selected = (tuple(statement["suites"])
                if statement["scope"] == GATE_SCOPE_SCOPED else None)
    _gate_scope.update(field=GATE_SCOPE_SELECTION_FIELD, statement=statement,
                       selected=selected, narrowed=narrowed)
    if board_check is not None:
        board_check()
