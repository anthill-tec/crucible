"""Shared seams for the declaration-schema tests: the shipped descriptor, the
seven clients loaded by file path, a temporary project dir, and a small
interpreter of the descriptor's vocabulary.

The descriptor (`clients/crucible-declaration.schema.json`) is plain JSON:

    version             an integer, 1 or more
    description         says it is a plain descriptor, not a JSON Schema
    writer              the writer rule (see the content tests)
    skip_rule           {readers, decided_on, description}
    reserved_frameworks {<stack or "go">: [framework, ...]}
    stacks              {<stack>: {location, entry, package?, stack_table?}}

An `entry` (null for python and go, which read no `[targets]` entry) carries `key`,
`open`, `other_stacks` ("skipped" | "refused"), `refused` (field names),
`requires` (entry level: `{"one_of": [field, ...]}`), `fields` and `shape`,
and optionally `frameworkless` ("skipped": the reader skips an entry with no
`framework`; a stack that omits it keeps the older meaning, that such an
entry is rust's). A `key` may carry `tiers` (the allowed first segment) and
`label: "non-empty"` (the `/<label>` part, when present, is non-empty).

A field descriptor carries `default`, `required`, and either nested `fields`
(an object field) or `values` in one of these forms:

    [v, ...]                          a list
    {"pattern": [template, ...]}      `<NAME>` stands for a non-blank name
    {"board-listed": "codecs.<kind>"} an open codec name, checked at run time
    {"path": {"holds": "<file>"}}     a directory holding <file>, at run time
    {"list": {"min": n, "items": F}}  a list of at least n items, each of form F
    {"path": {"exists": true,         a path relative to the project dir that
              "node_id": "::"}}       exists, optionally followed by ::<node id>
                                      (the part before :: must exist)
    {"path": {"is": "executable"}}    a path relative to the project dir naming
                                      an executable file
    {"path": {"is": "file",           a path relative to the project dir (or
              "suffix": ".py"}}       absolute) naming an existing file whose
                                      name ends in the suffix
    {"path": {"is": "directory",      a path relative to the project dir (or
              "exists": "optional"}}  absolute) naming a directory that may
                                      not exist yet
    {"number": {"above": 0}}          a finite number (an integer or a float,
                                      never a boolean) greater than `above`
    {"number": {"finite": true}}      a finite number of any sign (an integer
                                      or a float, never a boolean, nan or an
                                      infinity)
    {"mapping": {"names": "<regex>",  a table mapping names to strings: each
                 "protected": [p, ...], name matches the regex whole and is no
                 "values": "string"}}  `protected` entry (an exact name, or a
                                      prefix followed by `*`); each value is a
                                      string, read literally (empty allowed)
    {"mapping": {"names": "<regex>",  a table mapping names to bounds: each
                 "reserved": [n, ...], name matches the regex whole, is no
                 "distinct":           `reserved` name in any case, and no two
                   "lowercased",       names are equal once lowercased; each
                 "values": B}}         value is of the bounds form B
    {"bounds": {"keys": [lo, hi],     a table holding at least one of `lo`
                "items": F}}           and `hi` and no other key, each of the
                                      `items` form F; with both present, the
                                      value of `lo` is at most that of `hi`

A path value is judged against the path fixture (`write_path_fixture`): the
files and directories it lays down are the ones that exist. Every path form
judges by one rule (`_judged`): a relative path, or an absolute path inside a
project dir `new_project` made, by the project-relative path it names in the
fixture; an absolute path outside every one by what exists there. A directory
that may not exist is any path that does not name an existing file. Given the
project dir, the executable and the must-exist forms are also sampled (and
probed) with absolute paths inside it.

and optionally the cross-field rules `requires` (`{field: true}` for "must be
present", `{field: [v, ...]}` for "must hold one of"), `excludes` ([field,
...]) and `when` (`{value: {"requires": {...}, "excludes": [...],
"refused": [...]}}`, a rule for one value: with the field at that value, the
fields `requires` names must hold, and no field `excludes` or `refused` names
may appear).

An object field (`stream`) is open the way an entry is (`"open": true`): a
subfield it does not list is kept, so the generated entries carry one.

Where an entry's `framework` field states a `when` rule for each of its
values (eda), the generated entries cross each framework with the fields its
rule leaves allowed, and add each field its rule forbids one at a time: a
full cross of every field of every framework would run to millions.

A `stack_table` (eda's) may also carry:

    closed              true: the table refuses a key it does not list,
                        naming the keys it accepts (its fields and tables)
    tables              {<name>: table descriptor}, each a sub-table written
                        `[<table>.<name>]` in crucible.toml
    retired             {<field>: {table, field, trait}}, a field the table
                        no longer reads, refused naming its new home (the
                        sub-table `table`'s `field`, written
                        `[<stack table>.<table>] <field>`) and the trait
                        (`{<capability>: <tool>}`) to add

A sub-table descriptor carries `closed`, and either `map` (a capability map:
`{<capability>: [<tool>, ...]}`, its keys the capabilities and each value one
of its tools) or `fields` (as a stack table's), and optionally `named_by`
(`{<capability>: <tool>}`, the agreement: the table is declared exactly when
the map names that pair) and `requires` (`{"one_of": [field, ...]}`: at least
one of the listed fields is declared, a list only when non-empty, so a table
declaring none of them is refused naming each). A sub-table with `array` (`"boards"`) is an array
of tables: written `[[<table>.<name>.<array>]]` once per element, each
element holding the sub-table's `fields`; `closed` closes each element, and
the table is declared empty when it holds no element. An array sub-table
may also carry `table_fields` (`{<field>: field descriptor}`): the fields
the sub-table itself holds beside its array, written in
`[<table>.<name>]`; `closed` closes the sub-table itself to its array and
those fields. An element's field whose value is a table (a mapping form) is
written as a sub-table of that element, `[<table>.<name>.<array>.<field>]`,
right after the element's other fields.

An entry's `framework` field may carry `retired` (`{<value>: {table,
trait}}`): a framework the stack no longer reads from `[targets]`, still
reserved so every other reader skips it, refused naming its new home (the
sub-table `table`) and the trait (`{<capability>: <tool>}`) to add.
"""

import itertools
import json
import math
import os
import re
import shutil
import tempfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from tests.client import CLIENT_SOURCE_DIR, load_client

SCHEMA_PATH = CLIENT_SOURCE_DIR / "crucible-declaration.schema.json"

STACKS = ("bun", "rust", "arduino", "maven", "python", "go", "eda")
TARGETS_READERS = ("rust", "arduino", "maven", "eda")

ACCEPTED, REFUSED, SKIPPED, UNDECLARED = "accepted", "refused", "skipped", "undeclared"

# A value no stack reserves or accepts, and a field no stack lists.
WRONG_VALUE = "not-a-declared-value"
UNLISTED_FIELD = "x_writer_note"
SAMPLE_CODEC = "sample-codec"
SAMPLE_NAME = "CRUCIBLE_SAMPLE_NAME"
SAMPLE_LABEL = "board"

# The path fixture: what exists in a project dir a path value is judged in.
FIXTURE_DIR = "tests/unit"
FIXTURE_FILE = "tests/unit/test_sample.py"
FIXTURE_NODE = "test_sample"
FIXTURE_EXECUTABLE = "tools/python"
# A Perfboard Studio document (a copy of the committed perfboard fixture), and
# a results directory beside it that the path fixture never lays down.
FIXTURE_PERF = "layout/led_board.perf"
FIXTURE_RESULTS = "layout/results"
PERFBOARD_DOCUMENT = (CLIENT_SOURCE_DIR.parent / "tests" / "fixtures" / "perfboard"
                      / "led_board.perf")
# A KiCad netlist beside the document (a copy of the committed SKiDL LED
# board netlist): what a `.net` path form is sampled with.
FIXTURE_NET = "layout/led_board.net"
NETLIST_SOURCE = (CLIENT_SOURCE_DIR.parent / "tests" / "fixtures" / "skidl-netlists"
                  / "led_board.net")
# A KiCad board and its schematic (placeholder bodies: a reader judges only
# that each exists and its suffix).
FIXTURE_KICAD_PCB = "kicad/main.kicad_pcb"
FIXTURE_KICAD_SCH = "kicad/main.kicad_sch"
# An ngspice deck (a placeholder body: a reader judges only that it exists
# and its suffix).
FIXTURE_CIR = "sim/rc.cir"
MISSING_PATH = "tests/absent/test_absent.py"
NOT_A_PATH = 7
# The positive numbers a number form is sampled with (an integer and a
# float), and the values it refuses: zero, a negative integer and float, a
# numeric string and a boolean.
SAMPLE_NUMBERS = (20, 13.5)
WRONG_NUMBERS = (0, -5, -0.5, "20", True, float("inf"), float("nan"))
# The numbers a finite-number form is sampled with (any sign, an integer or
# a float, zero among them), and the values it refuses: a numeric string, a
# boolean, each infinity and NaN.
SAMPLE_FINITE_NUMBERS = (20, 13.5, 0, -5, -0.5, 2.5e-3)
WRONG_FINITE_NUMBERS = ("20", True, False, float("inf"), float("-inf"), float("nan"))
# The measurement names a bounds mapping is sampled under, and the names it
# refuses besides each `reserved` name in three cases: one holding a space,
# one holding a tab and one holding `=`.
SAMPLE_MEAS_NAMES = ("vmax", "trise")
WRONG_MEAS_NAMES = ("v out", "v\tout", "v=out")
# The name a mapping form is sampled under (one no form protects), the value
# it is given, and the literal values a mapping must keep as declared.
SAMPLE_ENV_NAME = "KICAD8_SYMBOL_DIR"
SAMPLE_ENV_VALUE = "/usr/share/kicad/symbols"
LITERAL_ENV_VALUES = {"SYMBOLS_UNDER_TILDE": "~/kicad/symbols",
                      "SYMBOLS_UNDER_HOME_VAR": "$HOME/kicad/symbols",
                      "symbols_relative": "kicad/symbols",
                      "_SYMBOLS_EMPTY": ""}
# Names off a mapping's name pattern: empty, holding `=`, starting with a
# digit, holding `-`.
WRONG_ENV_NAMES = ("", "KICAD=DIR", "8KICAD_DIR", "KICAD-DIR")
# Values that are not a string: a number, a boolean, a table and a list.
WRONG_ENV_VALUES = (8, True, {"dir": SAMPLE_ENV_VALUE}, [SAMPLE_ENV_VALUE])
_FIXTURE_EXISTING = frozenset({"tests", FIXTURE_DIR, FIXTURE_FILE, "tools",
                               FIXTURE_EXECUTABLE, "layout", FIXTURE_PERF,
                               FIXTURE_NET, "kicad", FIXTURE_KICAD_PCB,
                               FIXTURE_KICAD_SCH, "sim", FIXTURE_CIR})
_FIXTURE_EXECUTABLES = frozenset({FIXTURE_EXECUTABLE})
_FIXTURE_FILES = frozenset({FIXTURE_FILE, FIXTURE_EXECUTABLE, FIXTURE_PERF,
                            FIXTURE_NET, FIXTURE_KICAD_PCB, FIXTURE_KICAD_SCH,
                            FIXTURE_CIR})
# The files a file form's samples and wrong values are drawn from.
_FIXTURE_FILE_CANDIDATES = (FIXTURE_FILE, FIXTURE_EXECUTABLE, FIXTURE_PERF,
                            FIXTURE_NET, FIXTURE_KICAD_PCB, FIXTURE_KICAD_SCH,
                            FIXTURE_CIR)

# The key each `[targets]` reader is driven under.
READER_KEYS = {"rust": "ci", "arduino": "tests/native/unit", "maven": "e2e",
               "eda": "unit"}

_CLIENT_FILES = {"bun": "bun-crucible.py", "rust": "rust-crucible.py",
                 "arduino": "arduino-crucible.py", "maven": "mvn-crucible.py",
                 "python": "python-crucible.py", "go": "go-crucible.py",
                 "eda": "eda-crucible.py"}
_LOADED = {}


def load_schema(case) -> dict:
    """The shipped descriptor, parsed; the test fails (never errors) naming the
    path when it is absent, is not JSON, or is not a JSON object."""
    case.assertTrue(SCHEMA_PATH.is_file(),
                    f"the declaration schema is not shipped at {SCHEMA_PATH}")
    try:
        parsed = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    except ValueError as error:
        raise case.failureException(f"{SCHEMA_PATH} is not JSON: {error}") from error
    if not isinstance(parsed, dict):
        raise case.failureException(f"{SCHEMA_PATH} is not a JSON object")
    return parsed


def client(stack):
    """The stack's client module, loaded once from the suite's test install."""
    if stack not in _LOADED:
        _LOADED[stack] = load_client(_CLIENT_FILES[stack],
                                     f"declaration_schema_{stack}_client")
    return _LOADED[stack]


def declaration_refused(stack):
    return client(stack)._axi().DeclarationRefused


# --------------------------------------------------------------------------- #
# A temporary project dir
# --------------------------------------------------------------------------- #
def new_project(case):
    """A temporary project dir, removed after the test. The shared cores'
    bindings are restored to what they were before it, for every core: a
    client function that resolves its project binds the core it shares
    with every other test."""
    path = tempfile.mkdtemp(prefix="declaration-schema-")
    case.addCleanup(_remove_tree, path)
    case.addCleanup(_restore_bindings, _bindings())
    _PROJECT_ROOTS.add(path)
    case.addCleanup(_PROJECT_ROOTS.discard, path)
    return path


# The project dirs `new_project` has made and not yet removed: an absolute
# path inside one names the fixture path it is relative to.
_PROJECT_ROOTS: set[str] = set()
_OUTSIDE = object()


def _fixture_name(value):
    """The project-relative name a path value is judged by: a relative path as
    given, an absolute path inside a live project dir as the path relative to
    it, and `_OUTSIDE` for an absolute path outside every project dir."""
    if not os.path.isabs(value):
        return value
    real = os.path.realpath(value)
    for root in _PROJECT_ROOTS:
        base = os.path.realpath(root)
        if os.path.commonpath([base, real]) == base:
            return Path(os.path.relpath(real, base)).as_posix()
    return _OUTSIDE


def _bindings():
    """Each loaded client's shared-core binding, by stack."""
    return {stack: module._axi()._PROJECT_DIR for stack, module in _LOADED.items()}


def _restore_bindings(found):
    """Bind every loaded core back to what `found` holds for it; a core
    loaded since started unbound."""
    for stack, module in _LOADED.items():
        module._axi().bind_project_dir(found.get(stack))


def _remove_tree(path):
    shutil.rmtree(path, ignore_errors=True)


def toml_value(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return json.dumps(value)
    if isinstance(value, dict):
        inner = ", ".join(f"{toml_key(k)} = {toml_value(v)}" for k, v in value.items())
        return "{ " + inner + " }" if inner else "{}"
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(v) for v in value) + "]"
    raise TypeError(f"no TOML form for {value!r}")


def toml_key(key):
    return key if re.fullmatch(r"[A-Za-z0-9_-]+", key) else json.dumps(key)


def write_targets_toml(project_dir, key, entry):
    """`crucible.toml` holding one `[targets]` entry under `key`."""
    if isinstance(entry, dict):
        body = f"[targets.{toml_key(key)}]\n" + "".join(
            f"{toml_key(k)} = {toml_value(v)}\n" for k, v in entry.items())
    else:
        body = f"[targets]\n{toml_key(key)} = {toml_value(entry)}\n"
    Path(project_dir, "crucible.toml").write_text(body, encoding="utf-8")


def write_toml(project_dir, text):
    Path(project_dir, "crucible.toml").write_text(text, encoding="utf-8")


UNPARSEABLE_TOML = "[targets.ci\nframework = nextest\n"


def write_package(project_dir, manifest):
    Path(project_dir, "package.json").write_text(json.dumps(manifest), encoding="utf-8")


def write_targets_entries(project_dir, entries):
    """`crucible.toml` holding one `[targets]` entry per `{key: entry}`: an
    entry that is not a table is written under a leading `[targets]`."""
    scalars = {k: v for k, v in entries.items() if not isinstance(v, dict)}
    entries = {k: v for k, v in entries.items() if isinstance(v, dict)}
    head = "[targets]\n" + "".join(
        f"{toml_key(k)} = {toml_value(v)}\n" for k, v in scalars.items()) + "\n"
    body = (head if scalars else "") + "".join(
        f"[targets.{toml_key(key)}]\n" + "".join(
            f"{toml_key(k)} = {toml_value(v)}\n" for k, v in entry.items()) + "\n"
        for key, entry in entries.items())
    Path(project_dir, "crucible.toml").write_text(body, encoding="utf-8")


def write_path_fixture(project_dir):
    """Lay down the path fixture under `project_dir`: a test directory, a
    test file in it (not executable), an executable file, a `.perf`
    document (never its results directory), a `.net` netlist beside it, a
    KiCad `.kicad_pcb` and `.kicad_sch`, and an ngspice `.cir` deck."""
    Path(project_dir, FIXTURE_DIR).mkdir(parents=True, exist_ok=True)
    test_file = Path(project_dir, FIXTURE_FILE)
    test_file.write_text(f"def {FIXTURE_NODE}():\n    pass\n", encoding="utf-8")
    test_file.chmod(0o644)
    executable = Path(project_dir, FIXTURE_EXECUTABLE)
    executable.parent.mkdir(parents=True, exist_ok=True)
    executable.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    executable.chmod(0o755)
    document = Path(project_dir, FIXTURE_PERF)
    document.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(PERFBOARD_DOCUMENT, document)
    shutil.copyfile(NETLIST_SOURCE, Path(project_dir, FIXTURE_NET))
    for kicad_file in (FIXTURE_KICAD_PCB, FIXTURE_KICAD_SCH):
        placeholder = Path(project_dir, kicad_file)
        placeholder.parent.mkdir(parents=True, exist_ok=True)
        placeholder.write_text("(kicad placeholder)\n", encoding="utf-8")
    deck = Path(project_dir, FIXTURE_CIR)
    deck.parent.mkdir(parents=True, exist_ok=True)
    deck.write_text("* placeholder deck\n.end\n", encoding="utf-8")


# --------------------------------------------------------------------------- #
# What each client does with an entry
# --------------------------------------------------------------------------- #
def reader_verdict(stack, project_dir, key):
    """What a `[targets]` reader makes of the project's crucible.toml for `key`:
    rust answers ACCEPTED for no refusal (it cannot tell a skipped entry from
    its own), arduino and maven ACCEPTED / SKIPPED-or-UNDECLARED / REFUSED;
    eda reads the whole declaration, and answers ACCEPTED when it holds an
    entry under `key`, UNDECLARED when it holds none (skipped or absent), and
    REFUSED when the declaration is refused."""
    module = client(stack)
    if stack == "rust":
        refusal = module._targets_refusal(project_dir, key)
        return ACCEPTED if refusal is None else REFUSED
    if stack == "eda":
        try:
            declaration = module._read_declaration(project_dir)
        except declaration_refused(stack):
            return REFUSED
        return ACCEPTED if any(e.key == key for e in declaration.entries) else UNDECLARED
    path = os.path.join(project_dir, "crucible.toml")
    try:
        declared = module._declared_entry(path, key)
    except declaration_refused(stack):
        return REFUSED
    return ACCEPTED if declared is True else UNDECLARED


def entry_verdict(stack, project_dir, entry, key=None):
    """The client's verdict on one entry, written to a fresh crucible.toml
    under `key` (the reader's own key by default), or read directly, for bun's
    pure entry check. An eda entry is judged beside the path fixture."""
    if stack == "bun":
        _target, refusal = client("bun")._read_target_entry("crucible.targets.k", entry)
        return ACCEPTED if refusal is None else REFUSED
    key = READER_KEYS[stack] if key is None else key
    if stack == "eda":
        write_path_fixture(project_dir)
    write_targets_toml(project_dir, key, entry)
    return reader_verdict(stack, project_dir, key)


def no_python_args(**overrides):
    return SimpleNamespace(**{"runner": None, "python": None, **overrides})


# --------------------------------------------------------------------------- #
# The descriptor's vocabulary, interpreted
# --------------------------------------------------------------------------- #
def _template_regex(template):
    parts = re.split(r"<[A-Za-z_]+>", template)
    return re.compile(r"(?:\s*\S.*?)".join(re.escape(p) for p in parts) + r"\Z", re.S)


def value_ok(desc, value):
    """Whether `value` is one the field descriptor `desc` allows."""
    if "fields" in desc:
        if not isinstance(value, dict):
            return False
        for name, sub in desc["fields"].items():
            if name not in value:
                if sub.get("required"):
                    return False
                continue
            if not value_ok(sub, value[name]):
                return False
        return True
    return values_ok(desc["values"], value)


def values_ok(values, value):
    """Whether `value` is one the `values` form allows."""
    if isinstance(values, list):
        return value in values
    if "pattern" in values:
        templates = values["pattern"]
        templates = [templates] if isinstance(templates, str) else templates
        return isinstance(value, str) and any(
            _template_regex(t).match(value) for t in templates)
    if "board-listed" in values:
        return isinstance(value, str) and bool(value.strip())
    if "list" in values:
        form = values["list"]
        return (isinstance(value, list) and len(value) >= form["min"]
                and all(values_ok(form["items"], item) for item in value))
    if "path" in values:
        return _path_ok(values["path"], value)
    if "number" in values:
        form = values["number"]
        if not (_is_number(value) and math.isfinite(value)):
            return False
        if form.get("finite") is True and "above" not in form:
            return True
        return value > form["above"]
    if "mapping" in values:
        return _mapping_ok(values["mapping"], value)
    if "bounds" in values:
        return _bounds_ok(values["bounds"], value)
    raise AssertionError(f"no entry-level check for values {values!r}")


def protected_name(pattern, name):
    """Whether `name` is the mapping's protected `pattern`: the exact name,
    or, for a pattern ending in `*`, any name starting with what precedes
    it."""
    if pattern.endswith("*"):
        return name.startswith(pattern[:-1])
    return name == pattern


def protected_sample(pattern):
    """A name the protected `pattern` covers: the name itself, or its prefix
    followed by `SAMPLE`."""
    return pattern[:-1] + "SAMPLE" if pattern.endswith("*") else pattern


def _mapping_ok(form, value):
    """Whether `value` is a table the mapping form allows: each name matches
    `names` whole, no `protected` pattern and no `reserved` name in any
    case; with `distinct: "lowercased"` no two names are equal once
    lowercased; each value is a string (`values: "string"`) or of the
    `values` form (a bounds form)."""
    items = form.get("values")
    if items != "string" and not (isinstance(items, dict) and "bounds" in items):
        raise AssertionError(f"no check for the mapping's values {items!r}")
    if not isinstance(value, dict):
        return False
    names = re.compile(form["names"])
    reserved = {n.lower() for n in form.get("reserved") or ()}
    for name, item in value.items():
        if not (isinstance(name, str) and names.fullmatch(name)):
            return False
        if any(protected_name(p, name) for p in form.get("protected") or ()):
            return False
        if name.lower() in reserved:
            return False
        if items == "string":
            if not isinstance(item, str):
                return False
        elif not values_ok(items, item):
            return False
    if form.get("distinct") == "lowercased":
        lowered = [name.lower() for name in value]
        if len(set(lowered)) != len(lowered):
            return False
    return True


def _bounds_ok(form, value):
    """Whether `value` is a bounds table the form allows: at least one of its
    two `keys` and no other key, each value of the `items` form, and, both
    present, the first at most the second."""
    low, high = form["keys"]
    if not isinstance(value, dict) or not value:
        return False
    if set(value) - {low, high}:
        return False
    if not all(values_ok(form["items"], item) for item in value.values()):
        return False
    return not (low in value and high in value and value[low] > value[high])


def _is_number(value):
    """An integer or a float, never a boolean (which Python counts an int)."""
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _path_ok(form, value):
    """Whether `value` names what the path form asks for, in the path fixture."""
    if not (isinstance(value, str) and value):
        return False
    if form.get("is") == "executable":
        return _judged(value, _FIXTURE_EXECUTABLES.__contains__, _is_executable)
    if form.get("is") == "file":
        return (_judged(value, _FIXTURE_FILES.__contains__, os.path.isfile)
                and value.endswith(form.get("suffix", "")))
    if form.get("is") == "directory" and form.get("exists") == "optional":
        return _judged(value, lambda name: name not in _FIXTURE_FILES,
                       lambda path: os.path.isdir(path) or not os.path.exists(path))
    if form.get("exists") is True:
        separator = form.get("node_id")
        named = value.split(separator, 1)[0] if separator else value
        return _judged(named, _FIXTURE_EXISTING.__contains__, os.path.exists)
    raise AssertionError(f"no entry-level check for the path form {form!r}")


def _judged(value, in_fixture, outside):
    """The one rule every path form judges by: `in_fixture(name)` for a
    relative path, or an absolute path inside a live project dir, named by
    its project-relative path; `outside(value)` for an absolute path outside
    every project dir, judged by what exists there."""
    name = _fixture_name(value)
    return outside(value) if name is _OUTSIDE else in_fixture(name)


def _is_executable(path):
    return os.path.isfile(path) and os.access(path, os.X_OK)


def _inside(project_dir, *names):
    """Each of `names` as an absolute path inside `project_dir`; none when
    no project dir is given."""
    return [os.path.join(project_dir, n) for n in names] if project_dir else []


def key_ok(key_desc, key):
    """Whether `key` is one the key descriptor allows: any key, unless it
    states `tiers` (the first segment must be one) and `label: non-empty`
    (a `/<label>` part, when present, must be non-empty)."""
    tiers = key_desc.get("tiers")
    if tiers is None:
        return True
    tier, slash, label = key.partition("/")
    if tier not in tiers:
        return False
    return not (slash and key_desc.get("label") == "non-empty" and not label)


def sample_keys(key_desc):
    """Every key form the key descriptor allows: each tier bare, and each tier
    with a sample label when the descriptor states a label."""
    tiers = list(key_desc["tiers"])
    labelled = [f"{t}/{SAMPLE_LABEL}" for t in tiers] if "label" in key_desc else []
    return tiers + labelled


def wrong_keys(key_desc):
    """Keys generated to probe the key descriptor's edges: a tier it does not
    list (bare and labelled), and an empty label under its first tier."""
    wrong = [WRONG_VALUE, f"{WRONG_VALUE}/{SAMPLE_LABEL}"]
    if key_desc.get("label") == "non-empty":
        wrong.append(f"{key_desc['tiers'][0]}/")
    return wrong


def _holds(entry, fields, name, wanted):
    present = name in entry
    if wanted is True:
        return present
    value = entry[name] if present else fields.get(name, {}).get("default")
    return value in wanted


def when_forbidden(rule):
    """The fields a `when` rule forbids beside its value: those it
    `excludes` and those it `refused`."""
    rule = rule or {}
    return [*(rule.get("excludes") or []), *(rule.get("refused") or [])]


def when_rules(desc):
    """Every `when` rule of an entry descriptor's fields, as
    `(field, value, rule)`."""
    return [(name, value, rule) for name, fdesc in desc["fields"].items()
            for value, rule in (fdesc.get("when") or {}).items()]


def other_frameworks(schema, stack):
    return {fw for owner, fws in schema["reserved_frameworks"].items()
            if owner != stack for fw in fws}


def schema_verdict(schema, stack, entry, key=None):
    """What the descriptor says `stack`'s client makes of `entry` (under
    `key`, when one is given and the key descriptor constrains it)."""
    desc = schema["stacks"][stack]["entry"]
    if not isinstance(entry, dict):
        return desc["shape"]["entry_not_a_table"]
    if "framework" not in entry and desc.get("frameworkless") == SKIPPED:
        return SKIPPED
    if entry.get("framework") in other_frameworks(schema, stack):
        return desc["other_stacks"]
    if key is not None and not key_ok(desc["key"], key):
        return REFUSED
    fields = desc["fields"]
    if any(f in entry for f in desc.get("refused", [])):
        return REFUSED
    for name, fdesc in fields.items():
        if name not in entry:
            if fdesc.get("required"):
                return REFUSED
            continue
        value = entry[name]
        if not value_ok(fdesc, value):
            return REFUSED
        for other, wanted in (fdesc.get("requires") or {}).items():
            if not _holds(entry, fields, other, wanted):
                return REFUSED
        if any(other in entry for other in fdesc.get("excludes") or []):
            return REFUSED
        rule = (fdesc.get("when") or {}).get(value) if isinstance(value, str) else None
        for other, wanted in ((rule or {}).get("requires") or {}).items():
            if not _holds(entry, fields, other, wanted):
                return REFUSED
        if any(other in entry for other in when_forbidden(rule)):
            return REFUSED
    one_of = (desc.get("requires") or {}).get("one_of")
    if one_of and not any(f in entry for f in one_of):
        return REFUSED
    return ACCEPTED


def sample_values(desc, project_dir=None) -> list[Any]:
    """Every value a field allows, a sample standing in for a pattern or an
    open codec name; given `project_dir`, the absolute path samples inside
    it too (`values_samples`)."""
    if "fields" in desc:
        return [complete_value(desc)]
    found = values_samples(desc["values"], project_dir)
    return found + [v for v in (desc.get("when") or {}) if v not in found]


def values_samples(values, project_dir=None) -> list[Any]:
    """Every value a `values` form allows, a sample standing in for a pattern,
    an open codec name or a path (one from the path fixture, and given
    `project_dir` for an executable or a must-exist path, the same named
    absolutely inside it); for a list form, each item sample alone and the
    relative ones together."""
    if isinstance(values, list):
        return list(values)
    if "pattern" in values:
        templates = values["pattern"]
        templates = [templates] if isinstance(templates, str) else templates
        return [re.sub(r"<[A-Za-z_]+>", SAMPLE_NAME, t) for t in templates]
    if "board-listed" in values:
        return [SAMPLE_CODEC]
    if "list" in values:
        form = values["list"]
        items = values_samples(form["items"])
        alone = values_samples(form["items"], project_dir)
        found = [[item] * max(form["min"], 1) for item in alone]
        if len(items) > 1 and len(items) >= form["min"]:
            found.append(list(items))
        return found
    if "path" in values and values["path"].get("is") == "executable":
        return [FIXTURE_EXECUTABLE, *_inside(project_dir, FIXTURE_EXECUTABLE)]
    if "path" in values and values["path"].get("is") == "file":
        suffix = values["path"].get("suffix", "")
        return [f for f in _FIXTURE_FILE_CANDIDATES if f.endswith(suffix)]
    if "path" in values and values["path"].get("is") == "directory":
        # One the path fixture never lays down, and one it does.
        return [FIXTURE_RESULTS, FIXTURE_DIR]
    if "path" in values and values["path"].get("exists") is True:
        separator = values["path"].get("node_id")
        node = [f"{FIXTURE_FILE}{separator}{FIXTURE_NODE}"] if separator else []
        relative = [FIXTURE_FILE, FIXTURE_DIR] + node
        return relative + _inside(project_dir, *relative)
    if "number" in values and values["number"].get("finite") is True:
        return list(SAMPLE_FINITE_NUMBERS)
    if "number" in values:
        return list(SAMPLE_NUMBERS)
    if "mapping" in values and isinstance(values["mapping"].get("values"), dict):
        return _bounds_mapping_samples(values["mapping"])
    if "mapping" in values:
        return [{SAMPLE_ENV_NAME: SAMPLE_ENV_VALUE}, {SAMPLE_ENV_NAME: ""},
                dict(LITERAL_ENV_VALUES), {}]
    if "bounds" in values:
        return _bounds_samples(values["bounds"])
    raise AssertionError(f"no sample for values {values!r}")


def _bounds_samples(form):
    """Bounds tables the form allows: each side alone at each sample of its
    `items` form, both sides at two samples in order, and both sides equal."""
    low, high = form["keys"]
    numbers = sorted(values_samples(form["items"]))
    found = [{low: n} for n in numbers] + [{high: n} for n in numbers]
    found.append({low: numbers[0], high: numbers[-1]})
    found.append({low: numbers[1], high: numbers[2]})
    found.append({low: numbers[0], high: numbers[0]})
    return found


def _bounds_mapping_samples(form):
    """Mappings of names to bounds the form allows: an empty one, the first
    sample name at each bounds sample, two names together, and a name in
    mixed case alone."""
    bounds = values_samples(form["values"])
    first, second = SAMPLE_MEAS_NAMES
    found = [{}]
    found += [{first: bound} for bound in bounds]
    found.append({first: bounds[0], second: bounds[-1]})
    found.append({first.upper(): bounds[0]})
    return found


def wrong_values(desc, project_dir=None):
    """Values generated from a field's form to probe its edges: values it
    refuses, and for an object field each subfield left out or wrong (which
    the descriptor may still allow, where a subfield has a default) and the
    complete value with one subfield it does not list (which an open object
    field keeps)."""
    if "fields" in desc:
        base = complete_value(desc)
        probes: list[object] = ["not-a-table", {**base, UNLISTED_FIELD: "kept"}]
        for name, sub in desc["fields"].items():
            probes.append({k: v for k, v in base.items() if k != name})
            probes.extend({**base, name: w} for w in wrong_values(sub))
        return probes
    return values_wrong(desc["values"], project_dir)


def values_wrong(values, project_dir=None):
    """Values a `values` form refuses. For a list form: a value that is not a
    list, a list shorter than its minimum, a list of each wrong item, and a
    sample item beside a wrong one. For a path that must exist: a missing
    path (with a node id, when the form allows one) and a non-string. For an
    executable file: a file that is not executable, a directory, a missing
    path, an empty string and a non-string. Given `project_dir`, each of
    those two forms' wrong paths named absolutely inside it too. For a
    directory that may not exist: an existing file, relative and (given
    `project_dir`) absolute inside it, an existing file outside every project
    dir, and a non-string. For a number: zero, a negative integer and float,
    a numeric string, a boolean, infinity and NaN."""
    if isinstance(values, list):
        return [WRONG_VALUE]
    if "pattern" in values:
        templates = values["pattern"]
        templates = [templates] if isinstance(templates, str) else templates
        return [WRONG_VALUE] + [re.sub(r"<[A-Za-z_]+>", "", t) for t in templates
                                if re.search(r"<[A-Za-z_]+>", t)]
    if "board-listed" in values:
        return ["", 7]
    if "list" in values:
        form = values["list"]
        wrong_items = values_wrong(form["items"])
        short = [[]] if form["min"] >= 1 else []
        mixed = [[values_samples(form["items"])[0], wrong_items[0]]]
        alone = values_wrong(form["items"], project_dir)
        return [WRONG_VALUE] + short + [[w] for w in alone] + mixed
    if "path" in values and values["path"].get("is") == "executable":
        return ([FIXTURE_FILE, FIXTURE_DIR, MISSING_PATH, "", NOT_A_PATH]
                + _inside(project_dir, FIXTURE_FILE, MISSING_PATH))
    if "path" in values and values["path"].get("is") == "file":
        suffix = values["path"].get("suffix", "")
        other = [f for f in _FIXTURE_FILE_CANDIDATES if not f.endswith(suffix)]
        return other + [FIXTURE_DIR, MISSING_PATH, "", NOT_A_PATH]
    if "path" in values and values["path"].get("is") == "directory":
        return ([FIXTURE_FILE, *_inside(project_dir, FIXTURE_FILE), str(PERFBOARD_DOCUMENT),
                 NOT_A_PATH])
    if "number" in values and values["number"].get("finite") is True:
        return list(WRONG_FINITE_NUMBERS)
    if "number" in values:
        return list(WRONG_NUMBERS)
    if "mapping" in values and isinstance(values["mapping"].get("values"), dict):
        return _bounds_mapping_wrong(values["mapping"])
    if "bounds" in values:
        return _bounds_wrong(values["bounds"])
    if "mapping" in values:
        form = values["mapping"]
        return ([WRONG_VALUE, [SAMPLE_ENV_NAME], 7]
                + [{name: SAMPLE_ENV_VALUE} for name in WRONG_ENV_NAMES]
                + [{SAMPLE_ENV_NAME: item} for item in WRONG_ENV_VALUES]
                + [{protected_sample(p): SAMPLE_ENV_VALUE}
                   for p in form.get("protected") or ()])
    if "path" in values and values["path"].get("exists") is True:
        separator = values["path"].get("node_id")
        node = [f"{MISSING_PATH}{separator}{FIXTURE_NODE}"] if separator else []
        return [MISSING_PATH] + node + [NOT_A_PATH] + _inside(project_dir, MISSING_PATH, *node)
    return [WRONG_VALUE]


def _bounds_wrong(form):
    """Values a bounds form refuses: a value that is not a table, an empty
    table (neither side), each side at each wrong value of its `items` form,
    the first side above the second, and a key it does not list, alone and
    beside a side."""
    low, high = form["keys"]
    wrong_items = values_wrong(form["items"])
    numbers = sorted(values_samples(form["items"]))
    found: list[Any] = [WRONG_VALUE, 7, {}]
    found += [{low: w} for w in wrong_items] + [{high: w} for w in wrong_items]
    found.append({low: numbers[-1], high: numbers[0]})
    found += [{UNLISTED_KEY: numbers[0]}, {low: numbers[0], UNLISTED_KEY: numbers[-1]}]
    return found


def _bounds_mapping_wrong(form):
    """Values a mapping of names to bounds refuses: a value that is not a
    table, a sample name at each wrong bound, each `reserved` name in its
    own, upper and capitalised case, each wrong name, and (with `distinct:
    "lowercased"`) two names equal once lowercased."""
    bound = values_samples(form["values"])[0]
    first = SAMPLE_MEAS_NAMES[0]
    found: list[Any] = [WRONG_VALUE, [first], 7]
    found += [{first: w} for w in values_wrong(form["values"])]
    for name in form.get("reserved") or ():
        found += [{case: bound} for case in (name, name.upper(), name.capitalize())]
    found += [{name: bound} for name in WRONG_MEAS_NAMES]
    if form.get("distinct") == "lowercased":
        found.append({first: bound, first.capitalize(): bound})
    return found


def complete_value(desc):
    """An object field with every subfield at its first allowed value."""
    return {name: sample_values(sub)[0] for name, sub in desc["fields"].items()}


def complete_entries(schema, stack, framework=None):
    """`stack`'s complete valid entries, generated from its descriptor: the
    entries it accepts whose fields no other accepted entry extends (bun's
    fullest `junit` entry and its `stream` entry alike), so a skip is tested on
    a full entry, never a bare framework."""
    listed = set(schema["stacks"][stack]["entry"]["fields"])
    candidates = [c for c in candidate_entries(schema, stack)
                  if isinstance(c, dict) and not carries_unlisted(c)
                  and set(c) <= listed
                  and schema_verdict(schema, stack, c) == ACCEPTED
                  and (framework is None or c.get("framework", framework) == framework)]
    if framework is not None:
        candidates = [{**c, "framework": framework} for c in candidates]
    shapes = {frozenset(c) for c in candidates}
    out = []
    for c in candidates:
        if not any(frozenset(c) < shape for shape in shapes) and c not in out:
            out.append(c)
    return out


def carries_unlisted(entry):
    """Whether a generated entry carries the unlisted field, at entry level or
    inside an object field."""
    return UNLISTED_FIELD in entry or any(
        isinstance(v, dict) and UNLISTED_FIELD in v for v in entry.values())


_ABSENT = object()


def _crossed(desc, names, fixed=(), project_dir=None):
    """Every entry holding `fixed` and each of `names` absent, at each allowed
    value and at each wrong value (given `project_dir`, its absolute paths
    too), crossed."""
    options = []
    for name in names:
        fdesc = desc["fields"][name]
        opts = [_ABSENT] + sample_values(fdesc, project_dir) + wrong_values(fdesc, project_dir)
        options.append([(name, o) for o in opts])
    for combo in itertools.product(*options):
        yield {**dict(fixed), **{n: v for n, v in combo if v is not _ABSENT}}


def framework_groups(desc):
    """For an entry whose `framework` field states `when` rules, one
    `(value, allowed, forbidden)` per framework value: the listed fields its
    rule leaves allowed beside it, and the listed fields its rule forbids (a
    value with no rule allows every field). None for an entry whose
    `framework` states no `when` rule."""
    fields = desc["fields"]
    framework = fields.get("framework") or {}
    when = framework.get("when") or {}
    if not when or not isinstance(framework.get("values"), list):
        return None
    groups = []
    for value in framework["values"]:
        forbidden = set(when_forbidden(when.get(value)))
        groups.append((value,
                       [n for n in fields if n != "framework" and n not in forbidden],
                       [n for n in fields if n in forbidden]))
    return groups


def _base_entries(desc, project_dir=None):
    """The crossed entries, each with the listed fields to add to it one at a
    time: for a framework with `when` rules, each framework value (and the
    framework absent or wrong) crossed with the fields its rule allows, its
    forbidden fields to add; otherwise every field crossed, none to add."""
    groups = framework_groups(desc)
    if groups is None:
        return [(entry, []) for entry in _crossed(desc, list(desc["fields"]), (), project_dir)]
    out = []
    others = [_ABSENT] + wrong_values(desc["fields"]["framework"])
    for value, allowed, forbidden in groups:
        for framework in [value, *others]:
            fixed = () if framework is _ABSENT else (("framework", framework),)
            out += [(entry, forbidden) for entry in _crossed(desc, allowed, fixed, project_dir)]
    return out


def candidate_entries(schema, stack, project_dir=None):
    """Entries generated from `stack`'s descriptor: every field absent, at each
    allowed value and at each wrong value (given `project_dir`, the path
    values named absolutely inside it too), crossed (per framework value, where
    its `framework` states `when` rules: `_base_entries`); then added to each,
    one at a time: each listed field its framework's rule forbids (at its
    first allowed value), each field it refuses, each field another stack
    lists or refuses (so a refusal the schema leaves out is caught), and one
    unlisted field. Each entry is generated once."""
    desc = schema["stacks"][stack]["entry"]
    base = _base_entries(desc, project_dir)
    elsewhere = []
    for other, other_stack in schema["stacks"].items():
        other_desc = other_stack.get("entry")
        if other == stack or other_desc is None:
            continue
        for name in [*other_desc["fields"], *other_desc.get("refused", [])]:
            if name not in desc["fields"] and name not in elsewhere:
                elsewhere.append(name)
    for _name, _value, rule in when_rules(desc):
        for name in when_forbidden(rule):
            if name not in desc["fields"] and name not in elsewhere:
                elsewhere.append(name)
    refused = list(desc.get("refused", []))
    extras = [(f, "flag") for f in refused + [n for n in elsewhere if n not in refused]]
    extras.append((UNLISTED_FIELD, "kept"))
    out, seen = [], set()

    def add(entry):
        token = json.dumps(entry, sort_keys=True)
        if token not in seen:
            seen.add(token)
            out.append(entry)

    for entry, _forbidden in base:
        add(entry)
    for entry, forbidden in base:
        own = [(name, sample_values(desc["fields"][name])[0]) for name in forbidden]
        for field, value in own + extras:
            add({**entry, field: value})
    return out


# --------------------------------------------------------------------------- #
# A stack table's own tables: the capability map, the tool tables it names,
# the retired fields and the closed tables
# --------------------------------------------------------------------------- #
# A capability no stack's map lists, and a key no closed table lists.
UNLISTED_CAPABILITY = "x_unlisted_capability"
UNLISTED_KEY = "x_unlisted_key"


def sub_tables(stack_table):
    """The sub-tables a stack table states under `tables`, by name ({} when it
    states none)."""
    return dict(stack_table.get("tables") or {})


def table_words(stack_table, *names):
    """How crucible.toml writes the stack table or one of its sub-tables:
    `[eda]`, `[eda.skidl]`."""
    return "[" + ".".join((stack_table["table"], *names)) + "]"


def capability_map(stack_table):
    """`(name, {capability: [tool, ...]})` of the sub-table that is a
    capability map, or `(None, {})` when the stack table states none."""
    for name, desc in sub_tables(stack_table).items():
        if "map" in desc:
            return name, dict(desc["map"])
    return None, {}


def vocabulary_words(capabilities):
    """How a refusal names a capability map's vocabulary: each capability
    followed by its tools in brackets, in the map's order, joined by `, `
    (`netlist (skidl), layout (perfboard), drc (kicad), sim (ngspice)`)."""
    return ", ".join(f"{capability} ({', '.join(tools)})"
                     for capability, tools in capabilities.items())


def trait_words(capability, tool):
    """How a refusal names a trait to add: `<capability> = "<tool>"`."""
    return f'{capability} = "{tool}"'


def map_samples(capabilities):
    """Every `{capability: tool}` pair a capability map allows, one pair
    each."""
    return [{capability: tool} for capability, tools in capabilities.items()
            for tool in tools]


def map_wrong(capabilities):
    """`{capability: value}` pairs a capability map refuses: an unlisted
    capability at each listed tool, and each capability at a value it does
    not list -- a wrong value, a non-string, and every other capability's
    tool."""
    every_tool = list(dict.fromkeys(t for tools in capabilities.values() for t in tools))
    wrong = [{UNLISTED_CAPABILITY: tool} for tool in every_tool]
    for capability, tools in capabilities.items():
        wrong += [{capability: value} for value in (WRONG_VALUE, NOT_A_PATH)]
        wrong += [{capability: tool} for tool in every_tool if tool not in tools]
    return wrong


def named_tables(stack_table):
    """`{sub-table name: (capability, tool)}` for every sub-table a
    capability -> tool pair names (`named_by`)."""
    named = {}
    for name, desc in sub_tables(stack_table).items():
        for capability, tool in (desc.get("named_by") or {}).items():
            named[name] = (capability, tool)
    return named


def required_fields(desc):
    """The fields a table descriptor requires, in its order."""
    return [name for name, sub in desc.get("fields", {}).items() if sub.get("required")]


def one_of_fields(desc):
    """The fields a table descriptor's `requires` names in `one_of`, at
    least one of which it declares (`[]` when it states none)."""
    return list((desc.get("requires") or {}).get("one_of") or [])


def complete_element(desc, project_dir=None):
    """One table (or one element of an array of tables) holding every field
    it requires at its first allowed value; a table that requires no field
    on its own (`[eda.kicad]`: at least one of its lists) holds every field
    it lists."""
    names = required_fields(desc) or list(desc.get("fields", {}))
    return {name: sample_values(desc["fields"][name], project_dir)[0]
            for name in names}


def complete_table(desc, project_dir=None):
    """A sub-table holding every field it requires at its first allowed
    value; an array of tables holds one such element."""
    element = complete_element(desc, project_dir)
    if desc.get("array"):
        return {desc["array"]: [element]}
    return element


def array_words(stack_table, name, desc):
    """How crucible.toml writes one element of an array of tables:
    `[[eda.perfboard.boards]]`."""
    return "[" + table_words(stack_table, name, desc["array"]) + "]"


def declare_words(stack_table, name, desc):
    """What a refusal names for a trait whose table is missing or empty: the
    array of tables to declare (`[[eda.perfboard.boards]]`), or the table's
    first required field (`[eda.skidl] scripts`), or, for a table that
    requires no field on its own, the table (`[eda.kicad]`), whose fields a
    refusal also names."""
    if desc.get("array"):
        return array_words(stack_table, name, desc)
    if not required_fields(desc):
        return table_words(stack_table, name)
    return f"{table_words(stack_table, name)} {required_fields(desc)[0]}"


def accepted_keys(desc):
    """The keys a closed table accepts: a capability map's capabilities, or
    a table's fields then its sub-tables (an array of tables: each element's
    fields)."""
    if "map" in desc:
        return list(desc["map"])
    return [*desc.get("fields", {}), *desc.get("tables", {})]


def table_keys(desc):
    """The keys an array sub-table itself accepts (not its elements): its
    array, then its `table_fields`."""
    return [desc["array"], *(desc.get("table_fields") or {})]


def table_fields(desc):
    """The fields an array sub-table itself holds beside its array, by name
    ({} when it states none)."""
    return dict(desc.get("table_fields") or {})


def retired_fields(stack_table):
    """`{field: {table, field, trait}}`: the fields a stack table no longer
    reads, each with its new home and the trait that names it."""
    return dict(stack_table.get("retired") or {})


def retired_frameworks(entry_desc):
    """`{framework: {table, trait}}`: the frameworks an entry's `framework`
    field no longer reads, each with its new home and the trait that names
    it ({} when it states none)."""
    framework = (entry_desc or {}).get("fields", {}).get("framework") or {}
    return dict(framework.get("retired") or {})


def _is_table_array(value):
    return (isinstance(value, list) and bool(value)
            and all(isinstance(item, dict) for item in value))


def stack_table_toml(stack_table, own=None, tables=None):
    """crucible.toml text declaring the stack table's own `own` ({key:
    value}) and each of `tables` ({sub-table name: {key: value}}) as
    `[<table>.<name>]`; a sub-table at {} is declared empty. A value that is
    a non-empty list of tables is written as an array of tables, one
    `[[<table>.<name>.<key>]]` per element; an element's value that is a
    table is written as that element's sub-table,
    `[<table>.<name>.<key>.<field>]`, after its other fields."""
    lines = []
    if own:
        lines.append(table_words(stack_table))
        lines += [f"{toml_key(k)} = {toml_value(v)}" for k, v in own.items()]
        lines.append("")
    for name, body in (tables or {}).items():
        plain = {k: v for k, v in body.items() if not _is_table_array(v)}
        arrays = {k: v for k, v in body.items() if _is_table_array(v)}
        if plain or not arrays:
            lines.append(table_words(stack_table, name))
            lines += [f"{toml_key(k)} = {toml_value(v)}" for k, v in plain.items()]
            lines.append("")
        for key, elements in arrays.items():
            for element in elements:
                lines.append("[" + table_words(stack_table, name, key) + "]")
                lines += [f"{toml_key(k)} = {toml_value(v)}" for k, v in element.items()
                          if not isinstance(v, dict)]
                lines.append("")
                for field, sub in element.items():
                    if isinstance(sub, dict):
                        lines.append(table_words(stack_table, name, key, field))
                        lines += [f"{toml_key(k)} = {toml_value(v)}" for k, v in sub.items()]
                        lines.append("")
    return "\n".join(lines)
